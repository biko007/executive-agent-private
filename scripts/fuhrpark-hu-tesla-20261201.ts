import { sicherungFuerSchalter } from '../src/shared/sicherung.js';
sicherungFuerSchalter(); // C2: Schreiben nur mit geprüfter Sicherung (cc-pre-backup.sh), Owner 16.12.2026
// NUR JSON-ZEIT — NICHT MEHR AUSFÜHREN (03.12.2026): Die Sekretariat-Akte liegt seit der Migration
// sekretariat/001 in Postgres; vorgaenge.json ist nur noch Abbild. Direktes Schreiben dorthin geht
// beim nächsten Lauf verloren. Änderungen über src/modules/sekretariat/speicher.ts (aendereVorgang).
/**
 * Datenskript 01.12.2026: HU Tesla Model 3 TUT-ZZ 59E (DEKRA Rosenheim, 24.11.2026) übernehmen.
 * Owner-Auftrag 01.12.2026 01:01 („Im Austausch liegt TÜV-Bericht Model 3. Berücksichtigen.“),
 * C2 für diese Stammdaten freigegeben (Audit + Sicherung).
 *
 *   bun run scripts/fuhrpark-hu-tesla-20261201.ts --probe | --ausfuehren | --rueckweg
 *
 * Fakten aus dem Scan selbst gelesen (nicht nur aus der Chat-Zusammenfassung):
 * FIN 5YJ3E7EB8KF198073, EZ 08.03.2019, km 94.268, Ergebnis „geringe Mängel“
 * (5.2.3h RDKS Fehlfunktion, Plakette zugeteilt), nächste HU November 2028,
 * Quittung Nr. 8985100000001238 über 115,00 € inkl. MwSt.
 *
 * Schreibt:
 *   1. vehicles FZG-TESLA-M3: EZ 2019-03-08 (vorher Platzhalter 2019-01-01), Halter, km, Notiz
 *   2. vehicle_tuev_records #6: ersetzt die überholte Import-Fälligkeit 28.10.2026 durch die HU vom
 *      24.11.2026, nächste Fälligkeit 30.11.2028 (Fuhrpark warnt ab 90 Tagen, Briefing ab 60)
 *   3. fleet_documents: HU-Bericht (Dropbox-Link), doc_type tuev_report
 *   4. vehicle_service_records: Kosten 115,00 € laut Quittung, Zahlung auf Owner-Konten nicht gefunden
 *   5. Sekretariat: Vorgang „Tesla-ZZ59E-RDKS-Fehler“ (Wiedervorlage 15.01.2027), Eingangsvorgang
 *      „Privat-HU-TUTZZ59E“ erledigt
 * Fuhrpark-Schreibwege sind die Store-Funktionen des Moduls (jede mit Audit-Zeile).
 * Vorher `bash scripts/cc-pre-backup.sh` (Dump 01.12.2026 01:20: openclaw-20261201-012028.dump).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { closePool, query } from '../src/shared/db/index.js';
import * as audit from '../src/shared/audit/index.js';
import { sperre } from '../src/modules/neuheiten/bericht.js';
import {
  updateVehicle, updateTuevRecord, addDocument, addServiceRecord, deleteDocument, deleteServiceRecord,
} from '../src/modules/fleet/index.js';

const AKTOR = 'cc';
const QUELLE = 'Owner-Auftrag 01.12.2026 01:01 (HU-Bericht Model 3), C2 freigegeben';
const VERWEIS = 'bikosoc-spec/report-fuhrpark-hu-tesla-20261201.md';
const CODE = 'FZG-TESLA-M3';
const TUEV_ID = 6;
const DOK_PFAD = '/Austausch/privat/Fuhrpark/2026-11-24_JB HU-Bericht DEKRA Tesla Model 3 TUT-ZZ59E.pdf';
const DOK_URL = 'https://www.dropbox.com/preview' + DOK_PFAD.split('/').map(encodeURIComponent).join('/');
const ORDNER = path.join(os.homedir(), 'backups/fuhrpark-hu-tesla-20261201');
const SEK = path.join(os.homedir(), '.openclaw/workspace/artifacts/personal/sekretariat/vorgaenge.json');
const SPERRE = path.join(os.homedir(), '.openclaw/workspace/artifacts/personal/neuheiten/stunde.lock');
const ALT_VORGANG = 'v-e8d20ef7'; // Privat-HU-TUTZZ59E (Eingang des Berichts am 24.11.2026)

const MANGEL = '5.2.3h (GM) Reifendruckkontrollsystem signalisiert Fehlfunktion';
const zeit = new Date().toISOString();
const kennung = (kurz: string) => 'v-' + createHash('sha1').update(kurz).digest('hex').slice(0, 8);

const FAHRZEUG = {
  first_registration: '2019-03-08',
  holder: 'Jürgen Bickel',
  current_mileage_km: 94268,
  notes: `Offen: RDKS-Fehlfunktion (geringer Mangel HU 24.11.2026) – Vorgang Tesla-ZZ59E-RDKS-Fehler, Wiedervorlage 15.01.2027.`,
};
const TUEV = {
  inspection_date: '2026-11-24',
  result: 'pass',
  next_due_date: '2028-11-30',
  mileage_km: 94268,
  notes: `DEKRA Rosenheim (Westerndorfer Str. 113), Bericht P089851001259, 24.11.2026 14:51, Prüfingenieur Dipl.-Ing. (FH) J. Garnreiter. `
    + `Ergebnis: geringe Mängel – ${MANGEL}; keine Wiedervorführung, Plakette zugeteilt. Betriebsbremswirkung ohne Beanstandung. `
    + `Letzte HU 11/2024. Nächste HU fällig November 2028 (als 30.11.2028; Fuhrpark-Warnung ab 90 Tagen = 01.09.2028, Briefing ab 60 Tagen). `
    + `Ersetzt die Import-Fälligkeit 28.10.2026 (überholt).`,
  document_url: DOK_URL,
};
const DOKUMENT = {
  doc_type: 'tuev_report', url: DOK_URL,
  title: 'HU-Bericht DEKRA 24.11.2026 (Nr. P089851001259) mit Quittung',
  notes: `Dropbox ${DOK_PFAD}. Bytegleiches Duplikat daneben („… (Duplikat).pdf“, gleicher Inhalts-Hash). Scan ohne Textebene.`,
};
const KOSTEN = {
  service_date: '2026-11-24', service_type: 'HU (DEKRA)', mileage_km: 94268, workshop: 'DEKRA Automobil GmbH, Prüfort Rosenheim',
  cost: 115.0,
  notes: 'Betrag laut Quittung Nr. 8985100000001238 auf dem HU-Bericht: HU 103,81 + Vorgaben 1,19 + Vergütung 10,00 = 115,00 € brutto (96,64 netto + 18,36 MwSt). '
    + 'Zahlungsnachweis offen: keine Abbuchung DEKRA/115,00 € auf Owner-Konten (Datenstand KSK …9268 30.11., VR-Giro …0028 27.11., Visa …6047 26.11., Mastercard …7303 25.11.).',
  document_url: DOK_URL,
};
const NEU_VORGANG = {
  kennung: kennung('Tesla-ZZ59E-RDKS-Fehler'),
  kurz: 'Tesla-ZZ59E-RDKS-Fehler',
  titel: 'Tesla Model 3 TUT-ZZ 59E: Reifendruckkontrollsystem meldet Fehlfunktion (geringer Mangel HU 24.11.2026) – beheben lassen',
  objekt: 'privat',
  status: 'wartet',
  erstellt: zeit,
  aktualisiert: zeit,
  frist: '2027-01-15',
  vorschlag: 'd',
  naechsterSchritt: 'Fehlfunktion des Reifendruckkontrollsystems bei Tesla Service oder einer Werkstatt beheben lassen (z. B. beim nächsten Reifenwechsel); Termin vereinbart der Owner. Keine Mail.',
  begruendung: `HU DEKRA 24.11.2026 (Bericht P089851001259): ${MANGEL}. Geringer Mangel, keine Wiedervorführung. Priorität normal.`,
  elemente: [] as string[],
  fristAbgelaufen: null,
  wartetAuf: 'Owner',
  verweis: VERWEIS,
  fristen: [{ termin: '2027-01-15', was: 'Wiedervorlage: RDKS-Fehler Tesla Model 3 TUT-ZZ 59E behoben?', vorlaufTage: 7, angelegt: zeit }],
};

function schreibeAtomar(inhalt: unknown): void {
  const tmp = `${SEK}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(inhalt, null, 2));
  fs.renameSync(tmp, SEK);
}

async function fahrzeugStand() {
  const v = (await query(`SELECT id, first_registration::text, holder, current_mileage_km, notes FROM vehicles WHERE vehicle_code=$1`, [CODE])).rows[0];
  const t = (await query(`SELECT id, inspection_date::text, result, next_due_date::text, mileage_km, notes, document_url FROM vehicle_tuev_records WHERE vehicle_id=$1 ORDER BY id`, [v.id])).rows;
  const d = (await query(`SELECT id, doc_type, title, url FROM fleet_documents WHERE vehicle_id=$1 ORDER BY id`, [v.id])).rows;
  const s = (await query(`SELECT id, service_date::text, service_type, cost::float, notes FROM vehicle_service_records WHERE vehicle_id=$1 ORDER BY id`, [v.id])).rows;
  return { fahrzeug: v, hu: t, dokumente: d, kosten: s };
}

async function main(): Promise<void> {
  const probe = process.argv.includes('--probe');
  const ausfuehren = process.argv.includes('--ausfuehren');
  const rueckweg = process.argv.includes('--rueckweg');
  if (!probe && !ausfuehren && !rueckweg) throw new Error('--probe | --ausfuehren | --rueckweg');
  const freigeben = probe ? () => {} : sperre(SPERRE);
  if (!freigeben) throw new Error('Stundenlauf läuft gerade (Sperre belegt) — später erneut versuchen');
  try { await mitSperre(probe, rueckweg); } finally { freigeben(); }
}

async function mitSperre(probe: boolean, rueckweg: boolean): Promise<void> {
  const vorher = await fahrzeugStand();
  const sek = JSON.parse(fs.readFileSync(SEK, 'utf-8')) as { vorgaenge: any[] };

  if (rueckweg) {
    const s = JSON.parse(fs.readFileSync(path.join(ORDNER, 'vorher.json'), 'utf-8'));
    const ids = JSON.parse(fs.readFileSync(path.join(ORDNER, 'angelegt.json'), 'utf-8'));
    const f = s.fahrzeug.fahrzeug;
    await updateVehicle(CODE, { first_registration: f.first_registration, holder: f.holder, current_mileage_km: f.current_mileage_km, notes: f.notes }, AKTOR);
    const t = s.fahrzeug.hu.find((x: any) => x.id === TUEV_ID);
    await updateTuevRecord(TUEV_ID, { inspection_date: t.inspection_date, result: t.result, next_due_date: t.next_due_date, mileage_km: t.mileage_km, notes: t.notes, document_url: t.document_url }, AKTOR);
    if (ids.dokument) await deleteDocument(ids.dokument, AKTOR);
    if (ids.kosten) await deleteServiceRecord(ids.kosten, AKTOR);
    sek.vorgaenge = sek.vorgaenge.filter((v) => v.kennung !== NEU_VORGANG.kennung).map((v) => (v.kennung === ALT_VORGANG ? s.altVorgang : v));
    schreibeAtomar(sek);
    await audit.log({ actor: AKTOR, module: 'sekretariat', action: 'vorgang.rueckweg', entityType: 'sekretariat_vorgang', entityId: NEU_VORGANG.kennung, before: null, after: null, source: QUELLE });
    console.log(JSON.stringify({ rueckweg: 'ok', nachher: await fahrzeugStand() }, null, 1));
    return;
  }

  const alt = sek.vorgaenge.find((v) => v.kennung === ALT_VORGANG);
  const konflikt = sek.vorgaenge.some((v) => v.kennung === NEU_VORGANG.kennung || v.kurz === NEU_VORGANG.kurz);
  const dokSchonDa = vorher.dokumente.some((d: any) => d.url === DOK_URL);
  console.log(JSON.stringify({ vorher, altVorgang: alt && { kurz: alt.kurz, status: alt.status }, neuVorgang: NEU_VORGANG.kennung, konflikt, dokSchonDa, dokUrl: DOK_URL }, null, 1));
  if (konflikt || dokSchonDa) throw new Error('bereits übernommen — abgebrochen (kein Doppeleintrag)');
  if (!alt) throw new Error(`Eingangsvorgang ${ALT_VORGANG} fehlt — abgebrochen`);
  if (probe) return;

  fs.mkdirSync(ORDNER, { recursive: true });
  fs.writeFileSync(path.join(ORDNER, 'vorher.json'), JSON.stringify({ fahrzeug: vorher, altVorgang: alt }, null, 2));
  fs.copyFileSync(SEK, path.join(ORDNER, 'vorgaenge.json.vorher'));

  await updateVehicle(CODE, FAHRZEUG, AKTOR);
  await updateTuevRecord(TUEV_ID, TUEV, AKTOR);
  await addDocument(CODE, DOKUMENT, AKTOR);
  await addServiceRecord(CODE, KOSTEN, AKTOR);
  const zwischen = await fahrzeugStand();
  const dokument = zwischen.dokumente.find((d: any) => d.url === DOK_URL)?.id ?? null;
  const kosten = zwischen.kosten.find((k: any) => k.service_type === KOSTEN.service_type && k.service_date === KOSTEN.service_date)?.id ?? null;
  fs.writeFileSync(path.join(ORDNER, 'angelegt.json'), JSON.stringify({ dokument, kosten, vorgang: NEU_VORGANG.kennung }, null, 2));

  // Sekretariat: neuer Vorgang + Eingangsvorgang erledigt
  const erledigt = {
    ...alt, status: 'erledigt', aktualisiert: zeit, verweis: VERWEIS,
    naechsterSchritt: `Erledigt 01.12.2026: HU-Bericht (inzwischen ${DOK_PFAD}) im Fuhrpark FZG-TESLA-M3 verknüpft, nächste HU 11/2028 als Fälligkeit eingetragen, RDKS-Mangel als Vorgang Tesla-ZZ59E-RDKS-Fehler.`,
  };
  sek.vorgaenge = sek.vorgaenge.map((v) => (v.kennung === ALT_VORGANG ? erledigt : v));
  sek.vorgaenge.push(NEU_VORGANG);
  schreibeAtomar(sek);
  await audit.log({ actor: AKTOR, module: 'sekretariat', action: 'vorgang.angelegt', entityType: 'sekretariat_vorgang', entityId: NEU_VORGANG.kennung, before: null, after: NEU_VORGANG as any, source: QUELLE });
  await audit.log({ actor: AKTOR, module: 'sekretariat', action: 'vorgang.erledigt', entityType: 'sekretariat_vorgang', entityId: ALT_VORGANG, before: alt, after: erledigt, source: QUELLE });

  const nach = JSON.parse(fs.readFileSync(SEK, 'utf-8')) as { vorgaenge: any[] };
  console.log(JSON.stringify({
    nachher: await fahrzeugStand(), angelegt: { dokument, kosten },
    vorgaenge: nach.vorgaenge.filter((v) => [ALT_VORGANG, NEU_VORGANG.kennung].includes(v.kennung)).map((v) => ({ kennung: v.kennung, kurz: v.kurz, status: v.status, frist: v.frist })),
  }, null, 1));
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => closePool());
