/**
 * Vertrags-Zuordnungen ohne Nummer im Vorgang entfernen (Owner-Auftrag 27.12.2026, sekretariat-nachtpruefung-aktenpruefung).
 *
 * Regel (seit diesem Auftrag auch im Code, `bezug.ts` vorschlagAufloesen, `aktenpruefung.ts` vertragBelegt): Ein
 * Vertragsschlüssel mit Nummer gilt für einen Vorgang nur, wenn eine seiner Nummern im Vorgang steht (Titel,
 * Kurzbezeichnung, Belegtitel, Absender, Nummern der Belege; Kfz-Verträge auch Kennzeichen/FIN des Fahrzeugs).
 * Dieses Skript zieht den Bestand nach: Zuordnungen der Automatik (regel, ki, nachzug), die das nicht erfüllen, bekommen
 * `entfernt_at` wie eine Owner-Entfernung (die Automatik legt sie dann nicht wieder an) und einen Vermerk im Verlauf.
 * Owner-Zuordnungen und Verträge ohne Nummer bleiben unberührt. Nichts wird gelöscht.
 * Umfang: nur Verträge, deren Zuordnungen Vorgänge verschiedener Objekte verbinden (leer und privat zählen als eigenes
 * Objekt) — dort entstehen falsche Doppel. Bei Verträgen innerhalb eines Objekts kann die Nummer allein im Mailtext
 * stehen, der nicht in der Akte liegt; diese Zuordnungen bleiben.

 *
 *   bun run scripts/vertrag-zuordnungen-bereinigen.ts                  # Probe: nur auflisten
 *   bun run scripts/vertrag-zuordnungen-bereinigen.ts --anwenden       # nach cc-pre-backup.sh; schreibt Rückweg-Datei
 *   bun run scripts/vertrag-zuordnungen-bereinigen.ts --rueckweg <datei>  # entfernt_at wieder leeren
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { query, getClient } from '../src/shared/db/index.js';
import { vorgangText, vertragsNummern, nummerImText } from '../src/modules/sekretariat/bezug.js';
import { sicherungFuerSchalter } from '../src/shared/sicherung.js';
sicherungFuerSchalter(); // C2: Schreiben (--anwenden, --rueckweg) nur mit geprüfter Sicherung (cc-pre-backup.sh)

const ABLAGE = path.join(os.homedir(), '.openclaw/workspace/artifacts/personal/sekretariat/bezuege');
const AKTEUR = 'cc (Auftrag sekretariat-nachtpruefung-aktenpruefung)';

async function kandidaten() {
  const { rows: bz } = await query<{ id: string; nummern: string[] }>(
    `SELECT b.id, coalesce(b.merkmale, '{}') || coalesce((SELECT o.merkmale FROM sek_bezuege o WHERE o.id = b.oberbezug AND o.art = 'fahrzeug'), '{}') nummern
       FROM sek_bezuege b WHERE b.art = 'vertrag' AND b.status = 'aktiv'`);
  const nummernVon = new Map(bz.map((b) => [b.id, vertragsNummern(b.nummern)]).filter(([, n]) => (n as string[]).length) as Array<[string, string[]]>);
  const { rows: links } = await query<{ vorgang: string; bezug: string; quelle: string; grund: string | null; objekt: string | null; daten: any }>(
    `SELECT vb.vorgang, vb.bezug, vb.quelle, vb.grund, v.objekt, v.daten FROM sek_vorgang_bezuege vb JOIN sek_vorgaenge v ON v.id = vb.vorgang
      WHERE vb.entfernt_at IS NULL AND vb.quelle <> 'owner' AND vb.bezug = ANY($1)`, [[...nummernVon.keys()]]);
  const objekteVon = new Map<string, Set<string>>();
  for (const l of links) (objekteVon.get(l.bezug) ?? objekteVon.set(l.bezug, new Set()).get(l.bezug)!).add(l.objekt ?? 'leer');
  const { rows: owner } = await query<{ bezug: string; objekt: string | null }>(
    `SELECT vb.bezug, v.objekt FROM sek_vorgang_bezuege vb JOIN sek_vorgaenge v ON v.id = vb.vorgang WHERE vb.entfernt_at IS NULL AND vb.quelle = 'owner'`);
  for (const o of owner) objekteVon.get(o.bezug)?.add(o.objekt ?? 'leer');
  const ids = [...new Set(links.flatMap((l) => l.daten.elemente ?? []))];
  const { rows: el } = await query<{ daten: any }>('SELECT daten FROM sek_elemente WHERE id = ANY($1::text[])', [ids]);
  const E = new Map(el.map((r) => [r.daten.kennung, r.daten]));
  return links.filter((l) => (objekteVon.get(l.bezug)?.size ?? 0) >= 2).filter((l) => !nummerImText(nummernVon.get(l.bezug)!, vorgangText(l.daten, (l.daten.elemente ?? []).map((k: string) => E.get(k)).filter(Boolean))))
    .map((l) => ({ vorgang: l.vorgang, bezug: l.bezug, quelle: l.quelle, grund: l.grund, objekt: l.objekt, titel: String(l.daten.titel ?? '') }));
}

async function main() {
  const rw = process.argv.indexOf('--rueckweg');
  if (rw > 0) {
    const liste: Array<{ vorgang: string; bezug: string }> = JSON.parse(fs.readFileSync(process.argv[rw + 1], 'utf-8')).zuordnungen;
    let n = 0;
    for (const z of liste) n += (await query(`UPDATE sek_vorgang_bezuege SET entfernt_at = NULL WHERE vorgang = $1 AND bezug = $2 AND entfernt_at IS NOT NULL`, [z.vorgang, z.bezug])).rowCount ?? 0;
    console.log(`Rückweg: ${n} Zuordnungen wiederhergestellt`);
    return;
  }
  const liste = await kandidaten();
  for (const z of liste) console.log(`${z.vorgang} ${z.objekt ?? 'leer'} ${z.quelle.padEnd(7)} ${z.bezug} | ${z.titel.slice(0, 70)}`);
  console.log(`${liste.length} Zuordnungen ohne Vertragsnummer im Vorgang`);
  if (!process.argv.includes('--anwenden')) return;
  fs.mkdirSync(ABLAGE, { recursive: true });
  const datei = path.join(ABLAGE, `rueckweg-vertrag-zuordnungen-${new Date().toISOString().slice(0, 16).replace(/[-:]/g, '')}.json`);
  fs.writeFileSync(datei, JSON.stringify({ zeit: new Date().toISOString(), akteur: AKTEUR, zuordnungen: liste }, null, 1));
  const c = await getClient();
  try {
    await c.query('BEGIN');
    for (const z of liste) {
      await c.query(`UPDATE sek_vorgang_bezuege SET entfernt_at = now() WHERE vorgang = $1 AND bezug = $2 AND entfernt_at IS NULL`, [z.vorgang, z.bezug]);
      await c.query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten) VALUES ($1,'bezug','dashboard',$2,$3,$4::jsonb)`,
        [z.vorgang, AKTEUR, `Bezug entfernt: ${z.bezug} (Vertragsnummer steht nicht im Vorgang)`, JSON.stringify({ bezug: z.bezug, aktion: 'entfernen', vorher: z.quelle })]);
    }
    await c.query('COMMIT');
  } catch (err) { await c.query('ROLLBACK').catch(() => {}); throw err; } finally { c.release(); }
  console.log(`entfernt: ${liste.length}; Rückweg: bun run scripts/vertrag-zuordnungen-bereinigen.ts --rueckweg ${datei}`);
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
