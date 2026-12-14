/**
 * Angekündigte Lastschrift/Zahlung (Owner-Freigabe 14.12.2026 „go Lastschrift-Wartelogik“), frische Test-DB (C1).
 * Anlass: Zisch-Frisch 85,45 €, Lastschrift 17.12., lag als „Wartet auf Ihre Freigabe“ mit „Gegenkonto/Quelle fehlt“ vor.
 * Abgedeckt: Regel 1 (wartet, Termin, keine Freigabe), eigene Überweisung nie, einmal je Zahlungsplan,
 * Regel 2 (Zahlungsabgleich weckt mit Umsatz → keine Pflichtdaten-Warnung), Regel 3 (erst Termin + 3 Tage überfällig).
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { setupTestDb } from './test-db-setup.js';
import { lastschriftWarten, plusTage, NACHFRIST_TAGE } from '../warten.js';
import { pruefePflichtdaten } from '../pflichtdaten.js';

const plan = (x: Record<string, unknown> = {}): any => ({ hash: 'h1', art: 'lastschrift', betrag: 85.45, empfaenger: 'Zisch-Frisch', faellig: '2026-12-17',
  konto: null, zweck: 'Rechnung_1', sicher: true, gelesen: '2026-12-13T00:00:00Z', quelle: 'ki', ...x });
const ZEIT = '2026-12-14T10:00:00.000Z';

describe('Regel (rein)', () => {
  test('Lastschrift in der Zukunft ohne Umsatz → wartet bis zum Termin, 3 Tage Nachfrist', () => {
    const w = lastschriftWarten({ status: 'offen', zahlungsplan: plan() } as any, ZEIT)!;
    expect(w).toMatchObject({ worauf: 'Lastschrift Zisch-Frisch 17.12.2026', termin: '2026-12-17', art: 'lastschrift', nachfristTage: 3, betrag: 85.45 });
    expect(NACHFRIST_TAGE).toBe(3);
    expect(plusTage('2026-12-30', 3)).toBe('2027-01-02');
  });
  test('Erstattung → „Zahlung fällig …“', () => {
    expect(lastschriftWarten({ status: 'offen', zahlungsplan: plan({ art: 'erstattung', empfaenger: 'Tesla' }) } as any, ZEIT)!.worauf)
      .toBe('Zahlung fällig 17.12.2026 (Tesla)');
  });
  test('nicht: eigene Überweisung (Owner 13.12.), Termin heute/vergangen, Umsatz schon da, anderer Status, schon einmal gesetzt', () => {
    const n = (v: any) => lastschriftWarten({ status: 'offen', zahlungsplan: plan(), ...v } as any, ZEIT);
    expect(n({ zahlungsplan: plan({ art: 'ueberweisen' }) })).toBeNull();
    expect(n({ zahlungsplan: plan({ art: 'karte' }) })).toBeNull();
    expect(n({ zahlungsplan: plan({ faellig: '2026-12-14' }) })).toBeNull();
    expect(n({ zahlungsplan: plan({ faellig: null }) })).toBeNull();
    expect(n({ zahlung: { umsatz: 1 } })).toBeNull();
    expect(n({ status: 'ruhend' })).toBeNull();
    expect(n({ lastschriftWarten: { hash: 'h1', zeit: ZEIT } })).toBeNull();
    expect(n({ lastschriftWarten: { hash: 'alt', zeit: ZEIT } })).not.toBeNull();   // neuer Zahlungsplan zählt wieder
    /* Probe Bestand 14.12.2026: Rückforderungsfrist Jahre voraus ist keine Ankündigung; Owner-Handlung wartet nie. */
    expect(n({ zahlungsplan: plan({ art: 'erstattung', faellig: '2029-12-31' }) })).toBeNull();
    expect(n({ zahlungsplan: plan({ art: 'erstattung', faellig: '2027-01-20' }) })).not.toBeNull();
    expect(n({ naechsterSchritt: 'Entscheiden, ob die 92,92 € zurückgefordert werden; Formular 85 einreichen' })).toBeNull();
  });
  test('mit zugeordnetem Umsatz keine Pflichtdaten-Warnung zum Gegenkonto', () => {
    const el = [{ typ: 'dokument' }];
    expect(pruefePflichtdaten({ vorschlag: 'a', zahlungsplan: plan() }, el).fehlt).toEqual(['gegenkonto']);
    expect(pruefePflichtdaten({ vorschlag: 'a', zahlungsplan: plan(), zahlung: { betrag: 85.45, konto: '…0028' } }, el).fehlt).toEqual([]);
  });
});

let cleanup: () => Promise<void>;
let akte: typeof import('../akte.js');
let warten: typeof import('../warten.js');
let za: typeof import('../zahlungsabgleich.js');
let db: typeof import('../../../shared/db/index.js');
const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-lastschrift-'));
const u = { zustand: path.join(wurzel, 'zustand') };
const repo = path.join(import.meta.dir, '../../../..');
const migration = (rel: string) => fs.readFileSync(path.join(repo, 'src', rel), 'utf-8');
const vorgang = (kennung: string, kurz: string, extra: Record<string, unknown> = {}): any => ({
  kennung, kurz, titel: `Titel ${kurz}`, objekt: 'privat', mandant: 'privat', status: 'offen',
  erstellt: '2026-12-01T08:00:00.000Z', aktualisiert: '2026-12-13T08:00:00.000Z', frist: '2026-12-17',
  vorschlag: 'a', naechsterSchritt: 'Beleg Rechnung_2616176.pdf ablegen; Buchungsvorschlag privat Getränke 85,45 €, Lastschrift 2026-12-17',
  kurzfassung: 'Beleg buchen: privat, Zisch-Frisch Getränke, 85,45 € brutto, Lastschrift 17.12.', begruendung: 'Test', elemente: [], ...extra,
});
const zeile = async (kurz: string, jetzt: Date) => (await akte.liste({ ansicht: 'alle' }, jetzt)).vorgaenge.find((z: any) => z.kurz === kurz)!;

beforeAll(async () => {
  const setup = await setupTestDb();
  cleanup = setup.cleanup;
  const p = new pg.Pool({ connectionString: process.env.POSTGRES_URL });
  await p.query(migration('shared/migrations/001_core_tables.sql'));
  await p.query(migration('modules/assets/migrations/V023__assets_foundation.sql').match(/CREATE TABLE IF NOT EXISTS approval_tokens \([\s\S]*?\);/)![0]);
  await p.query(migration('modules/banking/migrations/V027__banking_tables.sql'));
  await p.query(`ALTER TABLE banking_transactions ADD COLUMN IF NOT EXISTS duplicate_of bigint, ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'fints'`);
  await p.query(`INSERT INTO banking_institutions (id, blz, name, fints_url) VALUES (1, '64390130', 'Volksbank', '')`);
  await p.query(`INSERT INTO banking_accounts (id, institution_id, iban, display_name) VALUES (1, 1, 'DE00000000000000000028', 'VR-Giro …0028')`);
  await p.end();
  process.env.SEKRETARIAT_SPEICHER = 'db';
  akte = await import('../akte.js');
  warten = await import('../warten.js');
  za = await import('../zahlungsabgleich.js');
  db = await import('../../../shared/db/index.js');
  const sp = await import('../speicher.js');
  await sp.schreibeAlles(db as any, {
    vorgaenge: [
      vorgang('v-1000000a', 'Privat-Zisch-Lastschrift', { zahlungsplan: plan() }),
      vorgang('v-1000000b', 'Privat-Ausbleibend', { zahlungsplan: plan({ hash: 'h2', empfaenger: 'Stadtwerke Musterstadt', betrag: 61.2, zweck: 'RE-77', faellig: '2026-12-16' }),
        naechsterSchritt: 'Beleg ablegen; Lastschrift Stadtwerke 61,20 € am 16.12.', kurzfassung: 'Beleg buchen: Stadtwerke 61,20 €' }),
      vorgang('v-1000000c', 'Privat-Eigene-Ueberweisung', { zahlungsplan: plan({ hash: 'h3', art: 'ueberweisen', empfaenger: 'Maurer GmbH' }) }),
    ],
    elemente: {},
  } as any);
}, 60000);
afterAll(async () => { delete process.env.SEKRETARIAT_SPEICHER; await db?.closePool?.(); await cleanup?.(); fs.rmSync(wurzel, { recursive: true, force: true }); });

describe('Stundenlauf', () => {
  test('Regel 1: Lastschrift-Vorgänge warten, nicht „Für Sie“, keine Freigabe; eigene Überweisung bleibt offen', async () => {
    const jetzt = new Date(ZEIT);
    expect(await akte.stelleSchritteSicher()).toBeGreaterThan(0);   // vorher: Freigabeschritte wie im Anlass
    const trocken = await warten.lastschriftenWarten({ zustand: u.zustand, jetzt, trocken: true });
    expect(trocken.gesetzt.map((g) => g.kurz).sort()).toEqual(['Privat-Ausbleibend', 'Privat-Zisch-Lastschrift']);
    expect((await zeile('Privat-Zisch-Lastschrift', jetzt)).status).toBe('offen');   // trocken ändert nichts
    const r = await warten.lastschriftenWarten({ zustand: u.zustand, jetzt });
    expect(r.gesetzt.length).toBe(2);
    const z = await zeile('Privat-Zisch-Lastschrift', jetzt);
    expect(z.status).toBe('wartet');
    expect(z.ansicht).toBe('wartet');
    expect(z.warten).toEqual({ worauf: 'Lastschrift Zisch-Frisch 17.12.2026', termin: '2026-12-17' });
    expect(await akte.stelleSchritteSicher()).toBe(0);
    const d: any = await akte.detail('Privat-Zisch-Lastschrift');
    expect(d.schritte.some((s: any) => s.status === 'offen')).toBe(false);
    expect((await zeile('Privat-Eigene-Ueberweisung', jetzt)).status).toBe('offen');
    expect((await warten.lastschriftenWarten({ zustand: u.zustand, jetzt })).gesetzt).toEqual([]);   // zweiter Lauf: nichts
  });

  test('Regel 3: am Termin und 2 Tage danach noch wartend, Termin + 3 Tage → offen „Lastschrift nicht eingegangen“', async () => {
    for (const t of ['2026-12-16T10:00:00Z', '2026-12-18T10:00:00Z']) {
      expect((await warten.wartendePruefen({ zustand: u.zustand, jetzt: new Date(t) })).geweckt).toEqual([]);
    }
    const r = await warten.wartendePruefen({ zustand: u.zustand, jetzt: new Date('2026-12-19T06:00:00Z') });
    expect(r.geweckt.map((g) => g.kurz)).toEqual(['Privat-Ausbleibend']);
    expect(r.geweckt[0].ueberfaellig).toBe(true);
    const d: any = await akte.detail('Privat-Ausbleibend');
    expect(d.vorgang.status).toBe('offen');
    expect(d.vorgang.kurzfassung).toMatch(/^Lastschrift nicht eingegangen – /);
    expect(d.vorgang.fristen.some((f: any) => /^Lastschrift nicht eingegangen: Lastschrift Stadtwerke/.test(f.was))).toBe(true);
    /* Owner holt nichts zurück → kein erneutes Warten (Termin vorbei). */
    expect((await warten.lastschriftenWarten({ zustand: u.zustand, jetzt: new Date('2026-12-19T07:00:00Z') })).gesetzt).toEqual([]);
  });

  test('Regel 2: Abbuchung kommt → Zahlungsabgleich öffnet mit Umsatz und Gegenkonto, ohne Pflichtdaten-Warnung', async () => {
    await db.query(`INSERT INTO banking_transactions (account_id, bank_transaction_id, booking_date, amount, currency, counterparty_name, reference, raw_payload, imported_at)
                    VALUES (1, 'l1', '2026-12-17', -85.45, 'EUR', 'Zisch-Frisch GmbH', 'Rechnung_2616176 Kd 4711', '{}', '2026-12-17T09:00:00Z')`);
    const jetzt = new Date('2026-12-17T10:00:00Z');
    await za.zahlungsabgleich({ zustand: u.zustand, jetzt });
    const d: any = await akte.detail('Privat-Zisch-Lastschrift');
    expect(d.vorgang.status).toBe('offen');
    expect(d.vorgang.warten).toBeUndefined();
    expect(d.vorgang.zahlung).toMatchObject({ betrag: -85.45 });
    expect(pruefePflichtdaten(d.vorgang, [{ typ: 'dokument' }]).fehlt).toEqual([]);
    await akte.stelleSchritteSicher();
    const d2: any = await akte.detail('Privat-Zisch-Lastschrift');
    expect(d2.schritte.filter((s: any) => s.art === 'freigabe' && s.status === 'offen').length).toBe(1);   // jetzt zur Freigabe
    expect(d2.vorgang.kurzfassung).toMatch(/^Eingetroffen – Zahlung gesehen: Abgang 85,45 €.*VR-Giro …0028/);
    expect((await zeile('Privat-Zisch-Lastschrift', jetzt)).ansicht).toBe('fuer-sie');
  });

  test('Stufe 6 (d): Rücklastschrift zur Abbuchung → Zahlung zurückgenommen, Vorgang offen, Umsätze bleiben vergeben', async () => {
    await db.query(`INSERT INTO banking_transactions (account_id, bank_transaction_id, booking_date, amount, currency, counterparty_name, reference, raw_payload, imported_at)
                    VALUES (1, 'l2', '2026-12-19', 85.45, 'EUR', 'Zisch-Frisch GmbH', 'RUECKLASTSCHRIFT Rechnung_2616176', '{}', '2026-12-19T09:00:00Z')`);
    await za.zahlungsabgleich({ zustand: u.zustand, jetzt: new Date('2026-12-19T10:00:00Z') });
    const d: any = await akte.detail('Privat-Zisch-Lastschrift');
    expect(d.vorgang.status).toBe('offen');
    expect(d.vorgang.zahlung).toBeUndefined();
    expect(d.vorgang.zahlungZurueck).toHaveLength(1);
    expect(d.vorgang.naechsterSchritt).toMatch(/^Rücklastschrift 19\.12\.2026 \(\+85,45 € auf VR-Giro …0028\)/);
    /* Ein zweiter Lauf ordnet weder die alte Abbuchung noch die Rückgabe erneut zu. */
    await za.zahlungsabgleich({ zustand: u.zustand, jetzt: new Date('2026-12-19T11:00:00Z') });
    const d2: any = await akte.detail('Privat-Zisch-Lastschrift');
    expect(d2.vorgang.zahlung).toBeUndefined();
    expect(d2.vorgang.zahlungZurueck).toHaveLength(1);
  });

  test('Stufe 6 (a): Mietkonto zahlt nie für einen privaten Vorgang (mit Stammdaten)', async () => {
    await db.query(`CREATE TABLE IF NOT EXISTS properties (code text, owner text)`);
    await db.query(`INSERT INTO properties (code, owner) VALUES ('mg24', 'personal')`);
    await db.query(`INSERT INTO banking_accounts (id, institution_id, iban, display_name, owner_name) VALUES (7, 1, 'DE00000000000000009268', 'KSK · JB · Miete & Privat · 9268', 'Jürgen Bickel')`);
    await db.query(`INSERT INTO banking_transactions (account_id, bank_transaction_id, booking_date, amount, currency, counterparty_name, reference, raw_payload, imported_at)
                    VALUES (7, 'm1', '2026-12-20', -85.45, 'EUR', 'Zisch-Frisch GmbH', 'Rechnung_2616176', '{}', '2026-12-20T09:00:00Z')`);
    await za.zahlungsabgleich({ zustand: u.zustand, jetzt: new Date('2026-12-20T10:00:00Z') });
    const d: any = await akte.detail('Privat-Zisch-Lastschrift');
    expect(d.vorgang.zahlung).toBeUndefined();
    expect(d.vorgang.zahlungVorschlag).toBeUndefined();
    expect(d.fakten.mandant).toEqual({ wert: 'personal', quelle: 'Vorgang privat' });
  });

  test('Gemischtes Konto (Owner 14.12.2026 19:27, KSK …9268): als gemischt eingetragen zahlt es den privaten Vorgang', async () => {
    await db.query(`CREATE TABLE IF NOT EXISTS system_settings (key text PRIMARY KEY, value jsonb NOT NULL)`);
    await db.query(`INSERT INTO system_settings (key, value) VALUES ('banking_gemischte_konten', $1::jsonb)`,
      [JSON.stringify([{ id: 7, ende: '9268', grund: 'Test: Mieteingänge und Privatausgaben' }])]);
    await za.zahlungsabgleich({ zustand: u.zustand, jetzt: new Date('2026-12-20T11:00:00Z') });
    const d: any = await akte.detail('Privat-Zisch-Lastschrift');
    expect(d.vorgang.zahlung).toMatchObject({ betrag: -85.45, datum: '2026-12-20' });
  });
});
