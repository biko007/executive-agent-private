import { sicherungFuerSchalter } from '../src/shared/sicherung.js';
sicherungFuerSchalter(); // C2: Schreiben nur mit geprüfter Sicherung (cc-pre-backup.sh), Owner 16.12.2026
// NUR JSON-ZEIT — NICHT MEHR AUSFÜHREN (03.12.2026): Die Sekretariat-Akte liegt seit der Migration
// sekretariat/001 in Postgres; vorgaenge.json ist nur noch Abbild. Direktes Schreiben dorthin geht
// beim nächsten Lauf verloren. Änderungen über src/modules/sekretariat/speicher.ts (aendereVorgang).
/**
 * Datenskript 29.11.2026: zwei Owner-Fristen zur Beteiligungsstruktur als Sekretariat-Vorgänge.
 * Owner-Freigabe 29.11.2026 16:12 („Freigabe Beteiligungsstruktur Schritt 2“, „erinnere mich in 14 Wochen“).
 *
 *   bun run scripts/beteiligung-fristen-20261129.ts --probe | --ausfuehren | --rueckweg
 *
 * WARUM Sekretariat und nicht objekt_fristen: objekt_fristen.property_id ist NOT NULL —
 * Fristen ohne Objekt (Gesellschaften, Steuer) hängen seit dem Owner-Auftrag vom 29.10.2026
 * an Sekretariat-Vorgängen (`fristen: [{termin, was, vorlaufTage}]`); das Briefing zeigt sie
 * ab dem Vorlauf (briefing/quellen.ts leseSekretariatFristen).
 *
 * Ausführen: Sicherung von vorgaenge.json nach ~/backups/beteiligung-fristen-20261129/, beide
 * Vorgänge anhängen (atomar über eine Temp-Datei), Audit „vorgang.angelegt“ je Vorgang.
 * Rückweg: entfernt genau diese zwei Kennungen wieder, solange sie unverändert sind.
 * Vorher `bash scripts/cc-pre-backup.sh` (Dump, wegen der Audit-Zeilen).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { closePool } from '../src/shared/db/index.js';
import * as audit from '../src/shared/audit/index.js';
import { sperre } from '../src/modules/neuheiten/bericht.js';

const QUELLE = 'Owner-Freigabe 29.11.2026 16:12 („Freigabe Beteiligungsstruktur Schritt 2“)';
const AKTOR = 'cc';
const VERWEIS = 'bikosoc-spec/report-beteiligungsstruktur-schritt2-20261129.md';
const DATEI = path.join(os.homedir(), '.openclaw/workspace/artifacts/personal/sekretariat/vorgaenge.json');
const ORDNER = path.join(os.homedir(), 'backups/beteiligung-fristen-20261129');
/* Dieselbe Sperre wie der Stundenlauf (scripts/neuheiten-stunde.ts): Der Lauf liest vorgaenge.json
   einmal und schreibt sie nach jedem Element ganz zurück — ein paralleles Schreiben ginge verloren. */
const SPERRE = path.join(os.homedir(), '.openclaw/workspace/artifacts/personal/neuheiten/stunde.lock');

/** Kennung wie die übrigen (v-<8 hex>), aber aus der Kurzbezeichnung abgeleitet: wiederholbar und prüfbar. */
const kennung = (kurz: string) => 'v-' + createHash('sha1').update(kurz).digest('hex').slice(0, 8);

const zeit = new Date().toISOString();
const NEU = [
  {
    kurz: 'Firmen-TobaGrown-Aktionaersregister',
    titel: 'Firmen TobaGrown: Aktionärsregister / Gesamtzahl Aktien prüfen (51,3 % B)',
    termin: '2027-03-07', vorlaufTage: 7,
    naechsterSchritt: 'Owner prüft bei TobaGrown das Aktionärsregister bzw. die Gesamtzahl ausgegebener B-Aktien; Ergebnis per Freigabe in investments.json (Beteiligung b4) übernehmen.',
    begruendung: 'Lt. Owner 51,3 % B-Aktien (Vertrag 50 %, letzte Ausgabe nicht voll gezeichnet); kein Register vorhanden. Owner: „erinnere mich in 14 Wochen“.',
  },
  {
    kurz: 'Firmen-Gesellschafterlisten-scannen',
    titel: 'Firmen Gesellschafterlisten Sängerheim + La Perla einscannen (Ordner Neuhausen) → SharePoint 1-Unternehmensdaten',
    termin: '2027-01-31', vorlaufTage: 7,
    naechsterSchritt: 'Owner scannt Gesellschafterlisten/Gründungsurkunden Sängerheim Holding und La Perla aus dem Papierordner in Neuhausen und legt sie in SharePoint 1-Unternehmensdaten ab. Nicht dringend.',
    begruendung: 'La Perla 100 % Sängerheim ist vom Owner bestätigt, aber nicht belegt (keine Gesellschafterliste im SharePoint gefunden).',
  },
].map((n) => ({
  kennung: kennung(n.kurz),
  kurz: n.kurz,
  titel: n.titel,
  objekt: null,
  status: 'wartet',
  erstellt: zeit,
  aktualisiert: zeit,
  frist: n.termin,
  vorschlag: 'd',
  naechsterSchritt: n.naechsterSchritt,
  begruendung: n.begruendung,
  elemente: [] as string[],
  fristAbgelaufen: null,
  wartetAuf: 'Owner',
  verweis: VERWEIS,
  fristen: [{ termin: n.termin, was: n.titel, vorlaufTage: n.vorlaufTage, angelegt: zeit }],
}));

function schreibeAtomar(inhalt: unknown): void {
  const tmp = `${DATEI}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(inhalt, null, 2));
  fs.renameSync(tmp, DATEI);
}

async function main(): Promise<void> {
  const probe = process.argv.includes('--probe');
  const ausfuehren = process.argv.includes('--ausfuehren');
  const rueckweg = process.argv.includes('--rueckweg');
  if (!probe && !ausfuehren && !rueckweg) throw new Error('--probe | --ausfuehren | --rueckweg');
  const freigeben = probe ? () => {} : sperre(SPERRE);
  if (!freigeben) throw new Error('Stundenlauf läuft gerade (Sperre belegt) — später erneut versuchen');
  try { await ausfuehrenMitSperre(probe, rueckweg); } finally { freigeben(); }
}

async function ausfuehrenMitSperre(probe: boolean, rueckweg: boolean): Promise<void> {
  const daten = JSON.parse(fs.readFileSync(DATEI, 'utf-8')) as { vorgaenge: any[] };
  const ids = new Set(NEU.map((v) => v.kennung));
  const kurzBelegt = new Set(daten.vorgaenge.map((v) => v.kurz).filter(Boolean));

  if (rueckweg) {
    const sicherung = JSON.parse(fs.readFileSync(path.join(ORDNER, 'angelegt.json'), 'utf-8')) as any[];
    for (const alt of sicherung) {
      const jetzt = daten.vorgaenge.find((v) => v.kennung === alt.kennung);
      if (!jetzt) continue;
      if (JSON.stringify(jetzt) !== JSON.stringify(alt)) throw new Error(`${alt.kennung} seither verändert — Rückweg abgebrochen`);
    }
    /* Nur entfernen und protokollieren, was noch da ist — ein zweiter Rückweg schreibt nichts. */
    const vorhanden = sicherung.filter((a) => daten.vorgaenge.some((v) => v.kennung === a.kennung));
    if (!vorhanden.length) { console.log(JSON.stringify({ rueckweg: [], hinweis: 'nichts mehr vorhanden' })); return; }
    daten.vorgaenge = daten.vorgaenge.filter((v) => !vorhanden.some((a) => a.kennung === v.kennung));
    schreibeAtomar(daten);
    for (const a of vorhanden) {
      await audit.log({ actor: AKTOR, module: 'sekretariat', action: 'vorgang.angelegt.rueckweg', entityType: 'sekretariat_vorgang',
        entityId: a.kennung, before: a, after: null, source: QUELLE });
    }
    console.log(JSON.stringify({ rueckweg: vorhanden.map((a) => a.kennung) }));
    return;
  }

  const schonDa = daten.vorgaenge.filter((v) => ids.has(v.kennung)).map((v) => v.kennung);
  const kurzKonflikt = NEU.filter((v) => kurzBelegt.has(v.kurz)).map((v) => v.kurz);
  console.log(JSON.stringify({ vorgaenge_vorher: daten.vorgaenge.length, neu: NEU.map((v) => [v.kennung, v.kurz, v.frist]), schonDa, kurzKonflikt }));
  if (schonDa.length || kurzKonflikt.length) throw new Error('Vorgang oder Kurzbezeichnung existiert schon — abgebrochen');
  if (probe) return;

  fs.mkdirSync(ORDNER, { recursive: true });
  fs.copyFileSync(DATEI, path.join(ORDNER, 'vorgaenge.json.vorher'));
  fs.writeFileSync(path.join(ORDNER, 'angelegt.json'), JSON.stringify(NEU, null, 2));
  daten.vorgaenge.push(...NEU);
  schreibeAtomar(daten);
  for (const v of NEU) {
    await audit.log({ actor: AKTOR, module: 'sekretariat', action: 'vorgang.angelegt', entityType: 'sekretariat_vorgang',
      entityId: v.kennung, before: null, after: { ...v, quelle: QUELLE }, source: QUELLE });
  }
  const nach = JSON.parse(fs.readFileSync(DATEI, 'utf-8')) as { vorgaenge: any[] };
  console.log(JSON.stringify({ vorgaenge_nachher: nach.vorgaenge.length, gefunden: nach.vorgaenge.filter((v) => ids.has(v.kennung)).map((v) => v.kennung) }));
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => closePool());
