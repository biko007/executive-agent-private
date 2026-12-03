/**
 * Übernahme der Sekretariat-Akte aus JSON nach Postgres (Migration sekretariat/001).
 * Owner-Entscheidung 03.12.2026 (Zielbild Sekretariat, Pilot im Dashboard).
 *
 *   bun run scripts/migrate-sekretariat-json.ts            Probelauf: zählt, schreibt nichts
 *   bun run scripts/migrate-sekretariat-json.ts --apply    schreibt (rote Zone, nur nach /arm)
 *
 * Was geschieht (in EINER Transaktion):
 *   1. Alle Vorgänge und Elemente aus vorgaenge.json/elemente.json werden in
 *      sek_vorgaenge/sek_elemente geschrieben (vollständiger Datensatz).
 *   2. Owner-Entscheidung 5: Vorgänge mit Status offen/wartet, ohne Frist (auch
 *      ohne offene eigene Frist) und seit über 30 Tagen unverändert werden
 *      „ruhend“; je Vorgang ein Ereignis „statuswechsel“ mit Grund.
 *   3. Pilot (Owner-Entscheidung 2): Für jeden danach noch offenen oder
 *      wartenden Vorgang mit Vorschlag c (Antwortentwurf) ein Schritt
 *      „freigabe“ mit dem freizugebenden Inhalt.
 * Danach Abgleich: Anzahl, kanonische Prüfsumme je Datensatz, Stichprobe.
 *
 * Voraussetzungen: frischer Dump (cc-pre-backup.sh), JSON-Archiv
 * archiv-vor-db-20261203/. Läuft unter der Sperre des Stundenlaufs, damit
 * kein Lauf zwischen Lesen und Schreiben die Dateien ändert. Verweigert, wenn
 * sek_vorgaenge schon Zeilen hat (kein Doppelimport).
 *
 * Rückweg: scripts/rollback-sekretariat-001.ts (leert die Tabellen; danach
 * arbeitet alles wieder auf den Dateien, die unverändert geblieben sind —
 * nur die Ruhend-Änderung steht nach dem Abbild-Schreiben auch dort, ein
 * Zurückkopieren aus archiv-vor-db-20261203/ stellt den Stand ganz her).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { getClient, closePool, runMigrations, query } from '../src/shared/db/index.js';
import { canonicalHash } from '../src/util/canonical.js';
import { sperre } from '../src/modules/neuheiten/bericht.js';
import type { ElementStand, Vorgang } from '../src/modules/sekretariat/lauf.js';
import { schreibeAlles, schreibeAbbild } from '../src/modules/sekretariat/speicher.js';

const HIER = path.dirname(fileURLToPath(import.meta.url));
const PERSONAL = path.join(os.homedir(), '.openclaw', 'workspace', 'artifacts', 'personal');
const ZUSTAND = path.join(PERSONAL, 'sekretariat');
const SPERRE = path.join(PERSONAL, 'neuheiten', 'stunde.lock');
const RUHEND_TAGE = 30;

const anwenden = process.argv.includes('--apply');

/** Owner-Entscheidung 5: ohne Frist und seit über 30 Tagen unverändert. */
export function wirdRuhend(v: Vorgang, jetzt: Date): boolean {
  if (v.status !== 'offen' && v.status !== 'wartet') return false;
  if (v.frist) return false;
  if ((v.fristen ?? []).some((f) => !f.erledigt)) return false;
  return Date.parse(v.aktualisiert) < jetzt.getTime() - RUHEND_TAGE * 86_400_000;
}

/** Was im Pilot freigegeben wird: genau dieser Inhalt wird gehasht und angezeigt. */
export function freigabeInhalt(v: Vorgang) {
  return {
    vorgang: v.kennung,
    kurz: v.kurz ?? null,
    titel: v.titel,
    vorschlag: v.vorschlag,
    naechsterSchritt: v.naechsterSchritt,
    absender: v.absender ?? null,
  };
}

async function main(): Promise<number> {
  const jetzt = new Date();
  const vorgaenge: Vorgang[] = JSON.parse(fs.readFileSync(path.join(ZUSTAND, 'vorgaenge.json'), 'utf-8')).vorgaenge;
  const elemente: Record<string, ElementStand> = JSON.parse(fs.readFileSync(path.join(ZUSTAND, 'elemente.json'), 'utf-8'));

  const ruhend = vorgaenge.filter((v) => wirdRuhend(v, jetzt));
  const ruhendKennungen = new Set(ruhend.map((v) => v.kennung));
  const pilot = vorgaenge.filter((v) => v.vorschlag === 'c' && !ruhendKennungen.has(v.kennung)
    && (v.status === 'offen' || v.status === 'wartet'));
  const zusammenfassung = {
    modus: anwenden ? 'apply' : 'probe',
    vorgaenge: vorgaenge.length,
    elemente: Object.keys(elemente).length,
    ruhend: ruhend.length,
    pilotFreigabeschritte: pilot.length,
  };
  if (!anwenden) {
    console.log(JSON.stringify({ ...zusammenfassung,
      ruhendBeispiele: ruhend.slice(0, 5).map((v) => `${v.kurz ?? v.kennung} (zuletzt ${v.aktualisiert.slice(0, 10)})`),
      pilot: pilot.map((v) => v.kurz ?? v.kennung) }, null, 1));
    return 0;
  }

  const frei = sperre(SPERRE);
  if (!frei) { console.error('Stundenlauf aktiv — später erneut starten.'); return 3; }
  try {
    await runMigrations(path.join(HIER, '..', 'src', 'modules', 'sekretariat', 'migrations'), 'sekretariat');
    const { rows: vorhanden } = await query<{ n: string }>('SELECT count(*)::text AS n FROM sek_vorgaenge');
    if (Number(vorhanden[0].n) > 0) { console.error(`sek_vorgaenge hat schon ${vorhanden[0].n} Zeilen — kein Doppelimport.`); return 4; }

    /* Dateien unter der Sperre noch einmal lesen: Was oben gezählt wurde, kann älter sein. */
    const vj: Vorgang[] = JSON.parse(fs.readFileSync(path.join(ZUSTAND, 'vorgaenge.json'), 'utf-8')).vorgaenge;
    const ej: Record<string, ElementStand> = JSON.parse(fs.readFileSync(path.join(ZUSTAND, 'elemente.json'), 'utf-8'));
    const zeit = jetzt.toISOString();
    const ruhendJetzt: Vorgang[] = [];
    for (const v of vj) if (wirdRuhend(v, jetzt)) { v.status = 'ruhend'; ruhendJetzt.push(v); }
    const pilotJetzt = vj.filter((v) => v.vorschlag === 'c' && (v.status === 'offen' || v.status === 'wartet'));

    const c = await getClient();
    try {
      await c.query('BEGIN');
      await schreibeAlles(c as any, { vorgaenge: vj, elemente: ej });
      for (const v of ruhendJetzt) {
        await c.query(
          `INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit)
           VALUES ($1, 'statuswechsel', 'system', 'migration', $2, $3::jsonb, $4)`,
          [v.kennung, `ruhend: ohne Frist, seit ${v.aktualisiert.slice(0, 10)} unverändert (Owner-Entscheidung 5 vom 03.12.2026)`,
            JSON.stringify({ von: 'offen/wartet', nach: 'ruhend' }), zeit]);
      }
      for (const v of pilotJetzt) {
        const inhalt = freigabeInhalt(v);
        await c.query(
          `INSERT INTO sek_schritte (vorgang, art, inhalt, inhalt_hash) VALUES ($1, 'freigabe', $2::jsonb, $3)`,
          [v.kennung, JSON.stringify(inhalt), canonicalHash(inhalt)]);
      }
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      throw e;
    } finally { c.release(); }

    // Abgleich: Anzahl und kanonische Prüfsumme je Datensatz
    const { rows: dv } = await query<{ daten: Vorgang }>('SELECT daten FROM sek_vorgaenge');
    const { rows: de } = await query<{ daten: ElementStand }>('SELECT daten FROM sek_elemente');
    const quelleV = new Map(vj.map((v) => [v.kennung, canonicalHash(v)]));
    const quelleE = new Map(Object.values(ej).map((e) => [e.kennung, canonicalHash(e)]));
    const abweichendV = dv.filter((r) => quelleV.get(r.daten.kennung) !== canonicalHash(r.daten)).map((r) => r.daten.kennung);
    const abweichendE = de.filter((r) => quelleE.get(r.daten.kennung) !== canonicalHash(r.daten)).map((r) => r.daten.kennung);
    const stichprobe = dv.slice().sort(() => Math.random() - 0.5).slice(0, 10)
      .map((r) => `${r.daten.kurz ?? r.daten.kennung} | ${r.daten.status} | ${r.daten.elemente.length} Elemente`);
    const ok = dv.length === vj.length && de.length === Object.keys(ej).length && !abweichendV.length && !abweichendE.length;

    if (ok) await schreibeAbbild(ZUSTAND);
    console.log(JSON.stringify({
      ...zusammenfassung, vorgaenge: vj.length, elemente: Object.keys(ej).length,
      ruhend: ruhendJetzt.length, pilotFreigabeschritte: pilotJetzt.length,
      db: { vorgaenge: dv.length, elemente: de.length }, abweichendV, abweichendE, stichprobe, abgleich: ok ? 'ok' : 'FEHLER',
    }, null, 1));
    return ok ? 0 : 5;
  } finally {
    frei();
    await closePool();
  }
}

if (import.meta.main) process.exit(await main());
