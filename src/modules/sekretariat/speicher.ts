/**
 * sekretariat/speicher — die Vorgangsakte: Postgres, mit JSON als Lese-Abbild.
 *
 * Owner-Entscheidung 03.12.2026 (Zielbild Sekretariat, Pilot im Dashboard).
 * Bis hierher lagen Vorgänge und Elemente nur in vorgaenge.json und
 * elemente.json. Ab der Migration sekretariat/001 ist die Datenbank die Akte:
 * Der Stundenlauf, der Fristen-Abgleich, die Korrekturskripte und das
 * Dashboard schreiben dorthin.
 *
 * WARUM DIE JSON-DATEIEN BLEIBEN: Briefing, Freigabewort-Auflösung und
 * mehrere Skripte lesen vorgaenge.json. Statt sie alle umzubauen, wird die
 * Datei nach jedem Schreiben aus der Datenbank neu erzeugt. Sie ist damit
 * ein Abbild — wer dort hineinschreibt, verliert seine Änderung beim
 * nächsten Lauf. Geschrieben wird nur über dieses Modul.
 *
 * WARUM ZUSAMMENFÜHREN: Der Stundenlauf hält den Stand mehrere Minuten im
 * Speicher (KI-Bewertung), während im Dashboard derselbe Vorgang bearbeitet
 * werden kann. Ein blindes Zurückschreiben würde die Dashboard-Änderung
 * löschen. Deshalb wird jede Zeile nur geschrieben, wenn sie in der Datenbank
 * noch so aussieht wie beim Laden; sonst werden die Felder, die der Lauf
 * geändert hat, auf den aktuellen Datenbankstand gelegt (Feldebene).
 *
 * UMSCHALTUNG: SEKRETARIAT_SPEICHER=json erzwingt den alten Dateispeicher
 * (Rückweg ohne Deployment). Ohne Angabe gilt die Datenbank — aber erst, wenn
 * die Übernahme gelaufen ist (sek_vorgaenge nicht leer). Vorher arbeitet alles
 * weiter auf den Dateien, damit kein Lauf auf leeren Tabellen beginnt und das
 * Abbild leer überschreibt. In Tests (OPENCLAW_TEST=1) gilt ohne Angabe json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { query, getClient } from '../../shared/db/index.js';
import { ladeJson, schreibeJson } from '../neuheiten/bericht.js';
import type { ElementStand, Vorgang } from './lauf.js';
import { pruefeVorSchreiben, stelleStatusWiederHer, type Akteur, type VonStatus } from './uebergaenge.js';

export interface Stand {
  elemente: Record<string, ElementStand>;
  vorgaenge: Vorgang[];
  /** Woher dieser Stand kommt — bestimmt, wohin gesichert wird. */
  quelle: 'db' | 'json';
  /** Serialisierte Fassung je Kennung beim Laden (nur db): Grundlage für Änderungserkennung und Zusammenführen. */
  geladen?: { v: Map<string, string>; e: Map<string, string> };
}

const datei = (zustand: string) => ({
  elemente: path.join(zustand, 'elemente.json'),
  vorgaenge: path.join(zustand, 'vorgaenge.json'),
});

/** Gewünschter Speicher laut Umgebung. */
export function speicherWunsch(): 'db' | 'json' {
  const w = (process.env.SEKRETARIAT_SPEICHER || '').trim().toLowerCase();
  if (w === 'json' || w === 'db') return w;
  return process.env.OPENCLAW_TEST === '1' ? 'json' : 'db';
}

/** Ist die Datenbank-Akte befüllt? Fehlt die Tabelle oder ist sie leer: nein. */
export async function dbAkteBereit(): Promise<boolean> {
  try {
    const { rows } = await query<{ n: string }>('SELECT count(*)::text AS n FROM (SELECT 1 FROM sek_vorgaenge LIMIT 1) x');
    return Number(rows[0]?.n ?? 0) > 0;
  } catch {
    return false;
  }
}

/** Welcher Speicher gilt jetzt tatsächlich. */
export async function aktiverSpeicher(): Promise<'db' | 'json'> {
  if (speicherWunsch() === 'json') return 'json';
  return (await dbAkteBereit()) ? 'db' : 'json';
}

// ── Abbildung Datensatz ↔ Zeile ─────────────────────────────────────────

/** Abgeleitete Spalten eines Vorgangs (für Filter und Sortierung). */
export function vorgangSpalten(v: Vorgang) {
  return {
    id: v.kennung,
    kurz: v.kurz ?? null,
    status: v.status,
    objekt: v.objekt ?? null,
    mandant: v.mandant ?? null,
    vorschlag: v.vorschlag ?? null,
    frist: v.frist && /^\d{4}-\d{2}-\d{2}/.test(v.frist) ? v.frist.slice(0, 10) : null,
    erstellt_at: v.erstellt,
  };
}

function elementSpalten(e: ElementStand) {
  return { id: e.kennung, vorgang: e.vorgang ?? null, status: e.status, datum: e.datum ?? null };
}

async function schreibeVorgangZeile(c: { query: typeof query }, v: Vorgang): Promise<void> {
  const s = vorgangSpalten(v);
  await c.query(
    `INSERT INTO sek_vorgaenge (id, kurz, status, objekt, mandant, vorschlag, frist, daten, erstellt_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9, now())
     ON CONFLICT (id) DO UPDATE SET kurz=EXCLUDED.kurz, status=EXCLUDED.status, objekt=EXCLUDED.objekt,
       mandant=EXCLUDED.mandant, vorschlag=EXCLUDED.vorschlag, frist=EXCLUDED.frist, daten=EXCLUDED.daten, updated_at=now()`,
    [s.id, s.kurz, s.status, s.objekt, s.mandant, s.vorschlag, s.frist, JSON.stringify(v), s.erstellt_at]);
}

async function schreibeElementZeile(c: { query: typeof query }, e: ElementStand): Promise<void> {
  const s = elementSpalten(e);
  await c.query(
    `INSERT INTO sek_elemente (id, vorgang, status, datum, daten, updated_at)
     VALUES ($1,$2,$3,$4,$5::jsonb, now())
     ON CONFLICT (id) DO UPDATE SET vorgang=EXCLUDED.vorgang, status=EXCLUDED.status, datum=EXCLUDED.datum,
       daten=EXCLUDED.daten, updated_at=now()`,
    [s.id, s.vorgang, s.status, s.datum, JSON.stringify(e)]);
}

// ── Laden ───────────────────────────────────────────────────────────────

export async function ladeStand(zustand: string): Promise<Stand> {
  if ((await aktiverSpeicher()) === 'json') {
    const p = datei(zustand);
    return {
      quelle: 'json',
      elemente: ladeJson<Record<string, ElementStand>>(p.elemente, {}),
      vorgaenge: ladeJson<{ vorgaenge: Vorgang[] }>(p.vorgaenge, { vorgaenge: [] }).vorgaenge,
    };
  }
  const [vr, er] = await Promise.all([
    query<{ daten: Vorgang }>('SELECT daten FROM sek_vorgaenge ORDER BY erstellt_at, id'),
    query<{ daten: ElementStand }>('SELECT daten FROM sek_elemente ORDER BY id'),
  ]);
  const vorgaenge = vr.rows.map((r) => r.daten);
  const elemente: Record<string, ElementStand> = {};
  for (const r of er.rows) elemente[r.daten.kennung] = r.daten;
  return {
    quelle: 'db', vorgaenge, elemente,
    geladen: {
      v: new Map(vorgaenge.map((v) => [v.kennung, JSON.stringify(v)])),
      e: new Map(Object.values(elemente).map((e) => [e.kennung, JSON.stringify(e)])),
    },
  };
}

// ── Sichern ─────────────────────────────────────────────────────────────

/**
 * Feldweise Zusammenführung: Felder, die der Lauf gegenüber dem geladenen
 * Stand geändert hat, gewinnen; alles andere kommt aus der Datenbank.
 */
export function fuehreZusammen<T extends object>(alt: T, neu: T, db: T): T {
  const ergebnis: any = { ...db };
  const schluessel = new Set([...Object.keys(alt), ...Object.keys(neu)]);
  for (const k of schluessel) {
    const a = JSON.stringify((alt as any)[k]);
    const n = JSON.stringify((neu as any)[k]);
    if (a !== n) {
      if ((neu as any)[k] === undefined) delete ergebnis[k];
      else ergebnis[k] = (neu as any)[k];
    }
  }
  return ergebnis as T;
}

/**
 * Wurde ein automatisches Wecken/Wiederöffnen NUR wegen des Vorrangs (Owner < 24 h) abgewiesen, merken wir es
 * uns am Vorgang; `zurueckgestellt.ts` holt es nach Ablauf der Sperre nach (Umbau Stufe 2: keine Post geht verloren).
 */
function merkeZurueck(v: Vorgang, verstoesse: string[], opt: { akteur?: Akteur; quelle?: string }): void {
  if (v.status !== 'offen' || !verstoesse.length || !verstoesse.every((x) => x.startsWith('Vorrang'))) return;
  v.zurueckgestellt = { nach: 'offen', zeit: new Date().toISOString(), quelle: opt.quelle ?? '?', akteur: opt.akteur ?? 'unbekannt',
    grund: String((v as any).geweckt?.grund ?? v.wiedereroeffnet?.element ?? 'automatisch geweckt').slice(0, 160) };
}

/**
 * Geänderte Zeilen schreiben. Gibt die Kennungen zurück, bei denen
 * zusammengeführt werden musste (zur Protokollierung).
 */
export async function sichereStand(zustand: string, s: Stand,
  /** Wer schreibt (Übergangsbeobachtung, Umbauplan Stufe 1); fehlt er, wird nur der Wechsel selbst geprüft. */
  opt: { akteur?: Akteur; quelle?: string } = {},
): Promise<{ geschrieben: number; zusammengefuehrt: string[]; abgewiesen: string[] }> {
  if (s.quelle === 'json') {
    const p = datei(zustand);
    fs.mkdirSync(zustand, { recursive: true });
    schreibeJson(p.elemente, s.elemente);
    schreibeJson(p.vorgaenge, { vorgaenge: s.vorgaenge });
    return { geschrieben: -1, zusammengefuehrt: [], abgewiesen: [] };
  }
  const geladen = s.geladen ?? { v: new Map(), e: new Map() };
  const zusammengefuehrt: string[] = [];
  const abgewiesen: string[] = [];
  let geschrieben = 0;
  const c = await getClient();
  try {
    await c.query('BEGIN');
    for (let i = 0; i < s.vorgaenge.length; i++) {
      const v = s.vorgaenge[i];
      const jetzt = JSON.stringify(v);
      const alt = geladen.v.get(v.kennung);
      if (alt === jetzt) continue;
      /* Status vor dem Schreiben: aus der Datenbank, wenn die Zeile dort steht — sonst ist der Vorgang neu. */
      let vorher: VonStatus = 'neu';
      let basis: Vorgang | undefined;
      if (alt !== undefined) {
        const { rows } = await c.query('SELECT daten FROM sek_vorgaenge WHERE id = $1 FOR UPDATE', [v.kennung]);
        const db = rows[0]?.daten as Vorgang | undefined;
        if (db) { vorher = db.status; basis = db; }
        if (db && JSON.stringify(db) !== alt) {
          const ziel = fuehreZusammen(JSON.parse(alt) as Vorgang, v, db);
          /* Im selben Objekt zusammenführen, nicht ersetzen: Der Lauf hält
             Verweise auf seine Vorgänge und ändert sie später weiter. */
          for (const k of Object.keys(v)) if (!(k in ziel)) delete (v as any)[k];
          Object.assign(v, ziel);
          zusammengefuehrt.push(v.kennung);
        }
      }
      /* Übergangstabelle (Stufe 2): verbindliche Schreiber werden abgewiesen, die übrigen nur protokolliert. */
      const r = await pruefeVorSchreiben(c as any, { kennung: v.kennung, von: vorher, nach: v.status, akteur: opt.akteur ?? 'unbekannt',
        quelle: opt.quelle ?? 'sichereStand', v, inTransaktion: true });
      if (r?.abgewiesen && basis) { merkeZurueck(v, r.pruefung.verstoesse, opt); stelleStatusWiederHer(v, basis); abgewiesen.push(v.kennung); }
      await schreibeVorgangZeile(c as any, v);
      await r?.protokolliere();
      geladen.v.set(v.kennung, JSON.stringify(v));
      geschrieben++;
    }
    for (const e of Object.values(s.elemente)) {
      const jetzt = JSON.stringify(e);
      if (geladen.e.get(e.kennung) === jetzt) continue;
      // Elemente schreibt nur der Lauf selbst; das Dashboard ändert sie nicht.
      await schreibeElementZeile(c as any, e);
      geladen.e.set(e.kennung, jetzt);
      geschrieben++;
    }
    /* Entfernte Elemente: nur das Korrekturskript nimmt Elemente heraus
       („nachbewerten“ — der nächste Lauf erfasst sie neu). */
    for (const kennung of [...geladen.e.keys()]) {
      if (s.elemente[kennung]) continue;
      await c.query('DELETE FROM sek_elemente WHERE id = $1', [kennung]);
      geladen.e.delete(kennung);
      geschrieben++;
    }
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    c.release();
  }
  s.geladen = geladen;
  if (geschrieben) await schreibeAbbild(zustand);
  return { geschrieben, zusammengefuehrt, abgewiesen };
}

/**
 * Einen einzelnen Vorgang ändern (Fristen-Abgleich, Korrektur, Dashboard).
 * Liest die Zeile gesperrt, wendet `fn` an und schreibt zurück. `fn` darf
 * `false` liefern, dann bleibt alles unverändert. Liefert den neuen Stand,
 * oder null, wenn der Vorgang fehlt oder nicht geändert wurde.
 */
export async function aendereVorgang(
  zustand: string, kennung: string, fn: (v: Vorgang) => boolean | void,
  /** abbild=false: Abbild nicht je Vorgang neu schreiben — der Aufrufer schreibt es einmal am Ende (Sammelläufe).
      akteur/quelle: für die Übergangsbeobachtung (Umbauplan Stufe 1). */
  opt: { abbild?: boolean; akteur?: Akteur; quelle?: string;
    /** Stufe 2: aufgerufen, wenn die Tabelle den Statuswechsel abgewiesen hat (Status blieb, übrige Änderungen gelten). */
    beiAbweisung?: (verstoesse: string[]) => void } = {},
): Promise<Vorgang | null> {
  if ((await aktiverSpeicher()) === 'json') {
    const p = datei(zustand);
    const d = ladeJson<{ vorgaenge: Vorgang[] }>(p.vorgaenge, { vorgaenge: [] });
    const v = d.vorgaenge.find((x) => x.kennung === kennung);
    if (!v || fn(v) === false) return null;
    schreibeJson(p.vorgaenge, d);
    return v;
  }
  const c = await getClient();
  let ergebnis: Vorgang | null = null;
  try {
    await c.query('BEGIN');
    const { rows } = await c.query('SELECT daten FROM sek_vorgaenge WHERE id = $1 FOR UPDATE', [kennung]);
    const v = rows[0]?.daten as Vorgang | undefined;
    const vorher = v?.status;
    const basis = v ? structuredClone(v) : undefined;
    if (v && fn(v) !== false) {
      const r = await pruefeVorSchreiben(c as any, { kennung, von: vorher!, nach: v.status, akteur: opt.akteur ?? 'unbekannt',
        quelle: opt.quelle ?? 'aendereVorgang', v, inTransaktion: true });
      if (r?.abgewiesen) { merkeZurueck(v, r.pruefung.verstoesse, opt); stelleStatusWiederHer(v, basis!); opt.beiAbweisung?.(r.pruefung.verstoesse); }
      await schreibeVorgangZeile(c as any, v);
      await r?.protokolliere();
      ergebnis = v;
    }
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    c.release();
  }
  if (ergebnis && opt.abbild !== false) await schreibeAbbild(zustand);
  return ergebnis;
}

/** Abbild neu schreiben: vorgaenge.json und elemente.json aus der Datenbank. */
export async function schreibeAbbild(zustand: string): Promise<void> {
  if ((await aktiverSpeicher()) !== 'db') return;
  const [vr, er] = await Promise.all([
    query<{ daten: Vorgang }>('SELECT daten FROM sek_vorgaenge ORDER BY erstellt_at, id'),
    query<{ daten: ElementStand }>('SELECT daten FROM sek_elemente ORDER BY id'),
  ]);
  const elemente: Record<string, ElementStand> = {};
  for (const r of er.rows) elemente[r.daten.kennung] = r.daten;
  const p = datei(zustand);
  fs.mkdirSync(zustand, { recursive: true });
  schreibeJson(p.elemente, elemente);
  schreibeJson(p.vorgaenge, { vorgaenge: vr.rows.map((r) => r.daten) });
}

/** Übernahme: alle Datensätze schreiben (migrate-sekretariat-json.ts). */
export async function schreibeAlles(c: { query: typeof query }, s: Pick<Stand, 'vorgaenge' | 'elemente'>): Promise<void> {
  for (const v of s.vorgaenge) await schreibeVorgangZeile(c, v);
  for (const e of Object.values(s.elemente)) await schreibeElementZeile(c, e);
}
