import { sicherungFuerSchalter } from '../src/shared/sicherung.js';
sicherungFuerSchalter(); // C2: Schreiben nur mit geprüfter Sicherung (cc-pre-backup.sh), Owner 16.12.2026
// NUR JSON-ZEIT — NICHT MEHR AUSFÜHREN (03.12.2026): Die Sekretariat-Akte liegt seit der Migration
// sekretariat/001 in Postgres; vorgaenge.json ist nur noch Abbild. Direktes Schreiben dorthin geht
// beim nächsten Lauf verloren. Änderungen über src/modules/sekretariat/speicher.ts (aendereVorgang).
/**
 * Datenskript 29.11.2026: drei Familien-Vorgänge (Hinweise/Fristen aus der Bankübersicht),
 * Owner-Auftrag 18:13 („ja, außerdem go bikosoc“), Punkt 3 — nur Vorgänge, keine Mails.
 *
 *   bun run scripts/familie-vorgaenge-20261129.ts --probe | --ausfuehren | --rueckweg
 *
 * Gleicher Ablauf wie scripts/beteiligung-fristen-20261129.ts (Sperre wie der Stundenlauf,
 * Sicherung, Audit, idempotenter Rückweg). Wiedervorlagen 15.12.2026 sind eine Arbeitsannahme
 * von cc (die Übersicht nennt dafür kein Datum); der Merker 30.09.2028 folgt der Restlaufzeit.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { closePool } from '../src/shared/db/index.js';
import * as audit from '../src/shared/audit/index.js';
import { sperre } from '../src/modules/neuheiten/bericht.js';

const QUELLE = 'Owner-Auftrag 29.11.2026 18:13 („ja, außerdem go bikosoc“), Bereich Familie';
const AKTOR = 'cc';
const VERWEIS = 'bikosoc-spec/report-fints-familienkonten-20261129.md';
const DATEI = path.join(os.homedir(), '.openclaw/workspace/artifacts/personal/sekretariat/vorgaenge.json');
const ORDNER = path.join(os.homedir(), 'backups/familie-vorgaenge-20261129');
/* Dieselbe Sperre wie der Stundenlauf (scripts/neuheiten-stunde.ts): Der Lauf liest vorgaenge.json
   einmal und schreibt sie nach jedem Element ganz zurück — ein paralleles Schreiben ginge verloren. */
const SPERRE = path.join(os.homedir(), '.openclaw/workspace/artifacts/personal/neuheiten/stunde.lock');

/** Kennung wie die übrigen (v-<8 hex>), aber aus der Kurzbezeichnung abgeleitet: wiederholbar und prüfbar. */
const kennung = (kurz: string) => 'v-' + createHash('sha1').update(kurz).digest('hex').slice(0, 8);

const zeit = new Date().toISOString();
const NEU = [
  {
    kurz: 'Familie-Klaus-Umschreibung-Volksbank',
    titel: 'Familie Klaus Bickel: Kontoumschreibung auf Waltraud Bickel, DRV, Daueraufträge, Depot',
    termin: '2026-12-15', vorlaufTage: 3,
    naechsterSchritt: '1) Kontoumschreibung …6009/…6807 auf Waltraud Bickel (Erbnachweis/Vollmacht bei der Volksbank einreichen). 2) DRV-Rückforderung vom 15.10.2026 (2.318,70 €) mit den Vorschüssen 16./20.10. abgleichen; Witwenrente Waltraud beantragt? 3) Nach Umschreibung DA-3 (50 € „KABEL BW“ an JB) und DA-5 (Miete N24 an La Perla 1.360 €) prüfen. 4) Depot …6742 (42.474,61 €): Übertrag/Erbauseinandersetzung.',
    begruendung: 'Klaus Bickel verstorben (Okt. 2026); Konten laufen weiter unter seinem Namen. Quelle: Bankübersicht 29.11.2026.',
  },
  {
    kurz: 'Familie-Weinhold-VWBank-BusinessSmart',
    titel: 'Familie Weinhold: VW-Bank TUT-H 704 Laufzeitende klären; Business-Smart-Gebühren prüfen',
    termin: '2026-12-15', vorlaufTage: 3,
    naechsterSchritt: '1) VW-Bank-Vertrag TUT-H 704 (300 €/Monat, Rate 34–36 von ?): Laufzeitende und Restwert klären. 2) Haushaltskonto …2010 läuft als VR-Business-Smart (Geschäftskontomodell, 24–28 €/Monat Kontoführung) – prüfen, ob ein Privatkonto günstiger ist.',
    begruendung: 'Hinweise aus der Bankübersicht 29.11.2026 (Konten Hans-Jürgen Weinhold).',
  },
  {
    kurz: 'Familie-Claudia-Darlehen-Tilgung',
    titel: 'Familie Claudia: Darlehen …4228 voraussichtlich getilgt (Merker)',
    termin: '2028-09-30', vorlaufTage: 30,
    naechsterSchritt: 'Prüfen, ob das Darlehen (Rest 24.322,37 € am 29.11.2026, Rate 1.149,38 €, 0,75 % fest bis 30.11.2030) getilgt ist; danach Lastschrift vom KSK-Konto …1147 beenden lassen.',
    begruendung: 'Restlaufzeit ca. 21 Monate ab 11/2026 laut Bankübersicht 29.11.2026; Tilgung voraussichtlich 08–09/2028.',
  },
].map((n) => ({
  kennung: kennung(n.kurz),
  kurz: n.kurz,
  titel: n.titel,
  objekt: 'privat',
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
