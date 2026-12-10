/**
 * Punkt 3 (Owner-Freigabe 10.12.2026): Quellenregister, 14-Tage-Aufforderung, Bankordner-Lauf.
 * Reine Regeln + Lauf gegen eine frische Test-Datenbank (C1) mit nachgebautem Dropbox-Adapter.
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { setupTestDb } from '../../sekretariat/__tests__/test-db-setup.js';
import { bewerte, quellenZeile, formatErkennen, QUELLEN, EINFUEHRUNG, type QuelleStand } from '../quellen.js';
import { holePaypalUmsaetze, PAYPAL_API_AKTIV } from '../paypal-connector.js';

const def = (k: string) => QUELLEN.find((q) => q.kennung === k)!;
const KOPF = 'sep=;\nKontonummer;Kartennummer;Konto-/Karteninhaber;Einkaufsdatum;Buchungstext;Branche;Betrag;Originalwährung;Kurs;Währung;Belastung;Gutschrift;Buchung\n';
const P = '1111 2222 1642;5102 07XX XXXX 3125;MAX MUSTER;';
const DUBAI = `${P}04.11.2025;FIVE HOTEL DUBAI ARE;Hotel;100.0;AED;0.25;EUR;25.0;;05.11.2025`;
const DATEI = KOPF + [DUBAI, DUBAI, DUBAI, DUBAI, `${P}28.07.2026;2002 LSV-ZAHLUNG;;33205.52;EUR;;EUR;;33205.52;29.07.2026`, ''].join('\n');

describe('Register und Fälligkeit', () => {
  test('Register enthält die vom Owner genannten Quellen; Karte …3125 dauerhaft manuell', () => {
    expect(QUELLEN.map((q) => q.kennung)).toEqual(expect.arrayContaining(['volksbank', 'mc3125', 'paypal', 'revolut', 'amazon']));
    expect(def('mc3125').art).toBe('manuell');
    expect(def('volksbank').art).toBe('automatisch');
  });
  test('manuell: 14 Tage nach Lieferung fällig, vorher ok', () => {
    expect(bewerte(def('mc3125'), '2026-12-10T20:38:00Z', '2026-12-10', [], '2026-12-23').status).toBe('ok');
    const f = bewerte(def('mc3125'), '2026-12-10T20:38:00Z', '2026-12-10', [], '2026-12-24');
    expect(f).toMatchObject({ status: 'faellig', faelligAb: '2026-12-24' });
  });
  test('nie geliefert: Lücke bis zur Einführung, danach fällig', () => {
    expect(bewerte(def('revolut'), null, null, [], '2026-12-10').status).toBe('luecke');
    expect(bewerte(def('revolut'), null, null, [], EINFUEHRUNG)).toMatchObject({ status: 'faellig', faelligAb: EINFUEHRUNG });
  });
  test('Datei ohne Importer geliefert: „Format offen“, nicht fällig', () => {
    expect(bewerte(def('paypal'), '2026-12-12T08:00:00Z', null, ['/Austausch/privat/Bank/paypal.csv'], '2026-12-13').status).toBe('format-offen');
  });
  test('automatisch: über 7 Tage alt = veraltet', () => {
    expect(bewerte(def('volksbank'), '2026-12-01T08:00:00Z', '2026-12-01', [], '2026-12-10').status).toBe('veraltet');
    expect(bewerte(def('volksbank'), '2026-12-09T08:00:00Z', '2026-12-09', [], '2026-12-10').status).toBe('ok');
  });
  test('Briefingzeile: am Fälligkeitstag und montags, sonst keine; automatische Quellen nie', () => {
    const q = [bewerte(def('mc3125'), '2026-12-10T20:00:00Z', null, [], '2026-12-24'), bewerte(def('volksbank'), '2026-11-01T08:00:00Z', null, [], '2026-12-24')] as QuelleStand[];
    expect(quellenZeile(q, '2026-12-24', 4, 'L')).toBe('🏦 Umsätze liefern: Mastercard …3125 → L');
    expect(quellenZeile(q, '2026-12-25', 5, 'L')).toBeNull();
    expect(quellenZeile(q, '2026-12-28', 1, 'L')).toContain('Mastercard');
    expect(quellenZeile([q[1]], '2026-12-28', 1, 'L')).toBeNull();
  });
});

describe('Formaterkennung und PayPal-Stub', () => {
  test('Mastercard-Kopf erkannt, fremder Kopf unbekannt (kein Raten)', () => {
    expect(formatErkennen(DATEI)).toBe('mc3125');
    expect(formatErkennen('"Datum","Uhrzeit","Zeitzone","Name","Typ","Status","Währung","Brutto"\n')).toBeNull();
  });
  test('anderes Kartenkonto ist nicht …3125', () => {
    expect(formatErkennen(DATEI.replace(/1642;/g, '9999;'))).toBeNull();
  });
  test('PayPal-API ist aus und ruft nichts ab', async () => {
    expect(PAYPAL_API_AKTIV).toBe(false);
    await expect(holePaypalUmsaetze('2026-12-01', '2026-12-10')).rejects.toMatchObject({ code: 'PAYPAL_NICHT_AKTIV' });
  });
});

let cleanup: () => Promise<void>;
let q: typeof import('../quellen.js');
let db: typeof import('../../../shared/db/index.js');
const ablage = fs.mkdtempSync(path.join(os.tmpdir(), 'bank-quellen-'));
const repo = path.join(import.meta.dir, '../../../..');
const migration = (rel: string) => fs.readFileSync(path.join(repo, 'src', rel), 'utf-8');

/** Nachgebauter Dropbox-Ordner: nur list + download; Löschen/Verschieben gibt es nicht. */
function ordner(dateien: Record<string, { inhalt: string; geaendert: string }>) {
  const geladen: string[] = [];
  return {
    geladen,
    adapter: {
      async listFolder() { return Object.entries(dateien).map(([n, d]) => ({ tag: 'file', name: n, pathDisplay: `/Austausch/privat/Bank/${n}`, size: d.inhalt.length, serverModified: d.geaendert })); },
      async downloadFile(p: string) { geladen.push(p); return Buffer.from(dateien[path.basename(p)].inhalt, 'latin1'); },
    },
  };
}

beforeAll(async () => {
  const setup = await setupTestDb();
  cleanup = setup.cleanup;
  const p = new pg.Pool({ connectionString: process.env.POSTGRES_URL });
  await p.query(migration('shared/migrations/001_core_tables.sql'));
  await p.query(migration('modules/banking/migrations/V027__banking_tables.sql'));
  await p.query(`ALTER TABLE banking_transactions ADD COLUMN IF NOT EXISTS duplicate_of bigint, ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'fints', ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
    ALTER TABLE banking_accounts ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active', ADD COLUMN IF NOT EXISTS owner_name text;`);
  await p.end();
  q = await import('../quellen.js');
  db = await import('../../../shared/db/index.js');
}, 60000);
afterAll(async () => { await db?.closePool?.(); await cleanup?.(); fs.rmSync(ablage, { recursive: true, force: true }); });

describe('Bankordner-Lauf', () => {
  test('neue Karten-CSV: 4× FIVE HOTEL Dubai bleiben 4 Umsätze; LSV ist Kartenausgleich', async () => {
    const o = ordner({ 'transactions.csv': { inhalt: DATEI, geaendert: '2026-12-11T08:00:00Z' } });
    const r = await q.bankOrdnerLauf({ adapter: o.adapter, ablage, jetzt: new Date('2026-12-11T09:07:00Z') });
    expect(r.neu[0]).toMatchObject({ quelle: 'mc3125', status: 'importiert', gelesen: 5, neu: 5 });
    const dubai = await db.query<{ n: string }>(`SELECT count(*) AS n FROM banking_transactions WHERE counterparty_name LIKE 'FIVE HOTEL%'`);
    expect(Number(dubai.rows[0].n)).toBe(4);
    const lsv = await db.query<{ c: string }>(`SELECT transaction_code AS c FROM banking_transactions WHERE counterparty_name LIKE '2002 LSV%'`);
    expect(lsv.rows[0].c).toBe('KARTENABRECHNUNG');
  });
  test('gleiche Datei unverändert: nicht erneut geladen; neu hochgeladen: nur vermerkt, nichts doppelt', async () => {
    const gleich = ordner({ 'transactions.csv': { inhalt: DATEI, geaendert: '2026-12-11T08:00:00Z' } });
    expect((await q.bankOrdnerLauf({ adapter: gleich.adapter, ablage })).neu).toHaveLength(0);
    expect(gleich.geladen).toHaveLength(0);
    const kopie = ordner({ 'transactions (1).csv': { inhalt: DATEI, geaendert: '2026-12-12T08:00:00Z' } });
    const r = await q.bankOrdnerLauf({ adapter: kopie.adapter, ablage });
    expect(r.neu[0]).toMatchObject({ status: 'bereits-importiert', neu: 0 });
    const n = await db.query<{ n: string }>(`SELECT count(*) AS n FROM banking_transactions`);
    expect(Number(n.rows[0].n)).toBe(5);
  });
  test('überlappender Export mit einem neuen Umsatz: nur der neue kommt dazu', async () => {
    const mehr = DATEI.replace('\n\n', '\n') + `${P}09.12.2026;HAGEBAUMARKT TUTTLINGEN;Baumarkt;209.0;EUR;;EUR;209.0;;10.12.2026\n`;
    const o = ordner({ 'transactions-12.csv': { inhalt: mehr, geaendert: '2026-12-13T08:00:00Z' } });
    const r = await q.bankOrdnerLauf({ adapter: o.adapter, ablage });
    expect(r.neu[0]).toMatchObject({ status: 'importiert', neu: 1, vorhanden: 5 });
  });
  test('unbekanntes Format: kein Import, Quelle nach Dateiname, Register zeigt „Format offen“', async () => {
    const o = ordner({ 'paypal-dezember.csv': { inhalt: '"Datum","Name","Brutto"\n"01.12.2026","X","-10,00"\n', geaendert: '2026-12-13T09:00:00Z' } });
    const r = await q.bankOrdnerLauf({ adapter: o.adapter, ablage });
    expect(r.neu[0]).toMatchObject({ quelle: 'paypal', status: 'format-unbekannt' }); // Name passt, Kopf nicht
    const st = await q.quellenStand(new Date('2026-12-13T10:00:00Z'), ablage);
    expect(st.quellen.find((x) => x.kennung === 'paypal')!.status).toBe('format-offen');
    expect(st.quellen.find((x) => x.kennung === 'revolut')!.status).toBe('faellig');
    expect(st.quellen.find((x) => x.kennung === 'mc3125')!).toMatchObject({ status: 'ok', abgedecktBis: '2026-12-10' });
  });
  test('Kopf passt, Inhalt kaputt: Fehler vermerkt, nicht importiert', async () => {
    const o = ordner({ 'kaputt.csv': { inhalt: KOPF + `${P}99.99.2026;X;;1;EUR;;EUR;1;;\n`, geaendert: '2026-12-13T10:00:00Z' } });
    const r = await q.bankOrdnerLauf({ adapter: o.adapter, ablage });
    expect(r.neu[0].status).toBe('fehler');
  });
});

describe('Bankordner-Lauf PayPal/Revolut (Owner-Lieferung 10.12.2026)', () => {
  test('PayPal und Revolut werden importiert, Saldenabgleich nur vermerkt; zweiter Lauf legt nichts doppelt an', async () => {
    const { PP_DATEI, RV_DATEI } = await import('./fremd-csv-beispiele.js');
    const dateien = {
      'DAEHQ-CSR-20260101000000-20261210195959-20261210124636.CSV': { inhalt: PP_DATEI, geaendert: '2026-12-14T08:00:00Z' },
      'account-statement_2026-01-01_2026-12-10_de-de_x.csv': { inhalt: RV_DATEI, geaendert: '2026-12-14T08:00:00Z' },
      'DAEHQ-BALANCE_RECONCILIATION_REPORT-1.CSV': { inhalt: '"RH","Name des Berichts","Berichtstatus"\n"RF","x"\n', geaendert: '2026-12-14T08:00:00Z' },
    };
    const o = { async listFolder() { return Object.entries(dateien).map(([n, d]) => ({ tag: 'file', name: n, pathDisplay: `/Austausch/privat/Bank/${n}`, size: Buffer.byteLength(d.inhalt), serverModified: d.geaendert })); },
      async downloadFile(p: string) { return Buffer.from((dateien as any)[path.basename(p)].inhalt, 'utf-8'); } };
    const r = await q.bankOrdnerLauf({ adapter: o, ablage, jetzt: new Date('2026-12-14T09:07:00Z') });
    const nach = Object.fromEntries(r.neu.map((x) => [x.quelle + ':' + x.status, x.neu ?? x.meldung ?? null]));
    expect(nach).toEqual({ 'paypal:importiert': 5, 'revolut:importiert': 4, 'paypal:kein-umsatz': 'Summenbericht ohne Einzelumsätze – nicht importiert' });
    const konten = await db.query<{ iban: string; owner_name: string | null }>(`SELECT iban, owner_name FROM banking_accounts WHERE iban IN ('PAYPAL-1','REVOLUT-GIRO-1') ORDER BY iban`);
    expect(konten.rows).toEqual([{ iban: 'PAYPAL-1', owner_name: null }, { iban: 'REVOLUT-GIRO-1', owner_name: null }]);
    const alt = await db.query<{ n: string }>(`SELECT count(*) AS n FROM banking_transactions WHERE source = 'revolut_csv_import' AND imported_at::date = booking_date`);
    expect(Number(alt.rows[0].n)).toBe(4); // Erstimport: älter als 7 Tage → imported_at = Buchungsdatum
    const nochmal = { ...o, async listFolder() { return (await o.listFolder()).map((x) => ({ ...x, serverModified: '2026-12-15T08:00:00Z' })); } };
    const r2 = await q.bankOrdnerLauf({ adapter: nochmal, ablage });
    expect(r2.neu.filter((x) => x.status === 'bereits-importiert')).toHaveLength(2);
    const st = await q.quellenStand(new Date('2026-12-15T10:00:00Z'), ablage);
    expect(st.quellen.find((x) => x.kennung === 'revolut')!).toMatchObject({ status: 'ok', abgedecktBis: '2026-12-05' });
  });
});

test('„Format unbekannt“ wird neu geprüft, sobald ein Importer passt; unverändert unbekannt erzeugt keinen neuen Vermerk', async () => {
  const { PP_DATEI } = await import('./fremd-csv-beispiele.js');
  const eigene = fs.mkdtempSync(path.join(os.tmpdir(), 'bank-quellen-2-'));
  const name = 'X-CSR-20260101000000-20261210195959-1.CSV';
  fs.writeFileSync(path.join(eigene, 'importe.json'), JSON.stringify([{ datei: `/Austausch/privat/Bank/${name}`, groesse: Buffer.byteLength(PP_DATEI), geaendert: '2026-12-10T20:52:09Z',
    sha256: 'x', quelle: null, zeit: '2026-12-10T21:07:10Z', status: 'format-unbekannt' }]));
  const dateien: Record<string, string> = { [name]: PP_DATEI.replace(/T(\d)"/g, 'U$1"'), 'fremd.csv': 'a;b\n' };
  const o = { async listFolder() { return Object.entries(dateien).map(([n, d]) => ({ tag: 'file', name: n, pathDisplay: `/Austausch/privat/Bank/${n}`, size: Buffer.byteLength(d), serverModified: n === name ? '2026-12-10T20:52:09Z' : '2026-12-10T20:00:00Z' })); },
    async downloadFile(p: string) { return Buffer.from(dateien[path.basename(p)], 'utf-8'); } };
  const r = await q.bankOrdnerLauf({ adapter: o, ablage: eigene });
  expect(r.neu.map((x) => `${x.quelle}:${x.status}`).sort()).toEqual(['null:format-unbekannt', 'paypal:importiert']);
  const r2 = await q.bankOrdnerLauf({ adapter: o, ablage: eigene });
  expect(r2.neu).toHaveLength(0);
  fs.rmSync(eigene, { recursive: true, force: true });
});
