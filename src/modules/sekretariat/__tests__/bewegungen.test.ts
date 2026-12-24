/**
 * Punkt 2 (Owner 10.12.2026): Jede Geldbewegung gehört zu einem Vorgang oder ist ausdrücklich „ohne Vorgang“.
 * Reine Einordnung + Liste/Zuordnung gegen eine frische Test-Datenbank (C1).
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { setupTestDb } from './test-db-setup.js';
import { einordnen, type Bewegung } from '../bewegungen.js';

const leer = () => ({ vorgang: new Set<number>(), gebucht: new Set<number>(), miete: new Set<number>(), markiert: new Set<number>(), eigeneIbans: new Set<string>() });
const b = (x: Partial<Bewegung>): Bewegung => ({ id: 1, datum: '2026-12-10', betrag: -52578, konto: 'Mietkonto', gegenueber: 'Finanzamt Tuttlingen', zweck: 'EINK.ST 4VJ.26', ibanGegen: '', code: '', ...x });

describe('einordnen', () => {
  test('ESt Q4 ohne Zuordnung ist offen (Anlass)', () => {
    expect(einordnen(b({}), leer())).toBe('offen');
  });
  test('Zuordnung zum Vorgang, Buchung oder Miete', () => {
    expect(einordnen(b({}), { ...leer(), vorgang: new Set([1]) })).toBe('vorgang');
    expect(einordnen(b({}), { ...leer(), gebucht: new Set([1]) })).toBe('gebucht');
    expect(einordnen(b({ betrag: 950 }), { ...leer(), miete: new Set([1]) })).toBe('miete');
  });
  test('Kartenausgleich (LSV, Übertrag) ist keine Ausgabe', () => {
    expect(einordnen(b({ code: 'KARTENABRECHNUNG', betrag: 33205.52 }), leer())).toBe('kartenausgleich');
    expect(einordnen(b({ code: 'UEBERTRAG', betrag: 50000 }), leer())).toBe('kartenausgleich');
  });
  test('Umbuchung auf ein eigenes Konto', () => {
    expect(einordnen(b({ ibanGegen: 'DE66643901300034840028' }), { ...leer(), eigeneIbans: new Set(['DE66643901300034840028']) })).toBe('eigene-konten');
  });
  test('fremde IBAN ist keine Umbuchung; ausdrücklich markiert → markiert', () => {
    expect(einordnen(b({ ibanGegen: 'DE11111111111111111111' }), { ...leer(), eigeneIbans: new Set(['DE66643901300034840028']) })).toBe('offen');
    expect(einordnen(b({}), { ...leer(), markiert: new Set([1]) })).toBe('markiert');
  });
  test('PayPal-Kernregel (Owner 10.12.2026): Bankzeile zählt, PayPal-Zeile nie', () => {
    expect(einordnen(b({ gegenueber: 'PayPal Europe S.a.r.l. et Ci', datum: '2026-12-09' }), leer())).toBe('offen');
    expect(einordnen(b({ gegenueber: 'Händler via PayPal' }), { ...leer(), kontoKennung: 'PAYPAL-1' })).toBe('wallet-ausgleich');
    expect(einordnen(b({ gegenueber: 'HUGO BOSS', betrag: 409.85 }), { ...leer(), kontoKennung: 'PAYPAL-1' })).toBe('wallet-ausgleich');
  });
  test('Revolut-Aufladung auf der Bank: im abgedeckten Zeitraum Ausgleich, davor offen, auf Revolut selbst nie', () => {
    const w = { ...leer(), walletBis: new Map([['REVOLUT-GIRO-1', '2026-12-10']]) };
    expect(einordnen(b({ gegenueber: 'Revolut Bank UAB', datum: '2026-12-09' }), w)).toBe('wallet-ausgleich');
    expect(einordnen(b({ gegenueber: 'Revolut Bank UAB', datum: '2026-12-11' }), w)).toBe('offen');
    expect(einordnen(b({ gegenueber: 'Kartenzahlung Revolut', datum: '2026-12-09' }), { ...w, kontoKennung: 'REVOLUT-GIRO-1' })).toBe('offen');
  });
  test('Händlertext mit „LSV“ ohne Code bleibt offen', () => {
    expect(einordnen(b({ gegenueber: 'LSV GmbH', code: '' }), leer())).toBe('offen');
  });
});

let cleanup: () => Promise<void>;
let bw: typeof import('../bewegungen.js');
let db: typeof import('../../../shared/db/index.js');
const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-bew-'));
const zustand = path.join(wurzel, 'zustand');
const repo = path.join(import.meta.dir, '../../../..');
const migration = (rel: string) => fs.readFileSync(path.join(repo, 'src', rel), 'utf-8');
const JETZT = new Date('2026-12-11T08:00:00Z');

beforeAll(async () => {
  const setup = await setupTestDb();
  cleanup = setup.cleanup;
  const p = new pg.Pool({ connectionString: process.env.POSTGRES_URL });
  await p.query(migration('shared/migrations/001_core_tables.sql'));
  await p.query(migration('modules/banking/migrations/V027__banking_tables.sql'));
  /* Nur die Spalten/Tabellen, die die Liste liest (V040 und Mieten setzen Immobilientabellen voraus). */
  await p.query(`ALTER TABLE banking_transactions ADD COLUMN IF NOT EXISTS duplicate_of bigint, ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'fints', ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
    ALTER TABLE banking_accounts ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active';
    CREATE TABLE IF NOT EXISTS expense_booking_proposals (id serial PRIMARY KEY, transaction_id bigint, status text);
    CREATE TABLE IF NOT EXISTS rent_payment_links (id serial PRIMARY KEY, transaction_id bigint);
    INSERT INTO banking_institutions (id, blz, name, fints_url) VALUES (1, '64350070', 'KSK', 'https://x');
    INSERT INTO banking_accounts (id, institution_id, iban, display_name) VALUES (7, 1, 'DE97643500700021429268', 'Mietkonto'), (8, 1, 'DE66643901300034840028', 'Giro');
    INSERT INTO banking_transactions (id, account_id, bank_transaction_id, booking_date, amount, currency, counterparty_name, counterparty_iban, raw_payload) VALUES
      (1, 7, 'a', '2026-12-10', -52578, 'EUR', 'Finanzamt Tuttlingen', 'DE00FA', '{}'),
      (2, 8, 'b', '2026-12-10', -1961.12, 'EUR', 'it business GmbH + Co KG', 'DE76IT', '{}'),
      (3, 7, 'c', '2026-12-05', -15000, 'EUR', 'Jürgen Bickel', 'DE66643901300034840028', '{}'),
      (4, 7, 'd', '2026-12-06', -80, 'EUR', 'Bäcker', '', '{}'),
      (5, 7, 'e', '2026-10-01', -5000, 'EUR', 'alt', '', '{}'),
      (6, 7, 'f', '2026-12-07', -300, 'EUR', 'Doppel', '', '{}');
    UPDATE banking_transactions SET duplicate_of = 1 WHERE id = 6;`);
  await p.end();
  process.env.SEKRETARIAT_SPEICHER = 'db';
  bw = await import('../bewegungen.js');
  db = await import('../../../shared/db/index.js');
  const sp = await import('../speicher.js');
  await sp.schreibeAlles(db as any, { vorgaenge: [{ kennung: 'v-000000aa', kurz: 'Privat-ESt-Q4', titel: 'ESt Q4', objekt: null, status: 'offen',
    erstellt: '2026-12-01T00:00:00Z', aktualisiert: '2026-12-01T00:00:00Z', frist: null, vorschlag: 'a', naechsterSchritt: 'zahlen', begruendung: 'x', elemente: [] }], elemente: {} } as any);
}, 60000);
afterAll(async () => { await db?.closePool?.(); await cleanup?.(); fs.rmSync(wurzel, { recursive: true, force: true }); });

describe('Liste und Zuordnung', () => {
  test('Liste: > 100 €, 30 Tage, ohne Dubletten; Umbuchung eigenes Konto gezählt, nicht gelistet', async () => {
    const l = await bw.bewegungenOhneVorgang(zustand, JETZT);
    expect(l.offen.map((x) => x.id).sort()).toEqual([1, 2]);
    expect(l.zaehler['eigene-konten']).toBe(1);
    expect(l.offen.find((x) => x.id === 1)!.ibanGegen).toBe('DE00FA');   // Klartext seit 24.12.2026
  });
  test('„ohne Vorgang“ braucht Grund; mit Grund verschwindet sie aus der Liste', async () => {
    await expect(bw.bewegungZuordnen(zustand, 2, { grund: '' }, 'owner', JETZT)).rejects.toMatchObject({ code: 'GRUND_FEHLT' });
    await bw.bewegungZuordnen(zustand, 2, { grund: 'IT-Abo bikolino, Buchhaltung' }, 'owner', JETZT);
    const l = await bw.bewegungenOhneVorgang(zustand, JETZT);
    expect(l.offen.map((x) => x.id)).toEqual([1]);
    expect(l.zaehler.markiert).toBe(1);
  });
  test('Zuordnung zum Vorgang setzt die Zahlung; zweite Zahlung abgewiesen; unbekannte Bewegung/Vorgang abgewiesen', async () => {
    await bw.bewegungZuordnen(zustand, 1, { vorgang: 'Privat-ESt-Q4' }, 'owner', JETZT);
    const v = (await db.query<any>(`SELECT daten FROM sek_vorgaenge WHERE id = 'v-000000aa'`)).rows[0].daten;
    expect(v.zahlung).toMatchObject({ umsatz: 1, betrag: -52578 });
    expect((await bw.bewegungenOhneVorgang(zustand, JETZT)).offen).toHaveLength(0);
    await expect(bw.bewegungZuordnen(zustand, 3, { vorgang: 'Privat-ESt-Q4' }, 'owner', JETZT)).rejects.toMatchObject({ code: 'ZAHLUNG_VORHANDEN' });
    await expect(bw.bewegungZuordnen(zustand, 999, { grund: 'egal' }, 'owner', JETZT)).rejects.toMatchObject({ code: 'BEWEGUNG_UNBEKANNT' });
    await expect(bw.bewegungZuordnen(zustand, 4, { vorgang: 'gibt-es-nicht' }, 'owner', JETZT)).rejects.toMatchObject({ code: 'VORGANG_UNBEKANNT' });
  });

  test('Beinahe-Treffer (Baustein 3/4): Vermutung in der Liste, „nein“ merkt die Ablehnung, „ja“ ordnet zu', async () => {
    const sp = await import('../speicher.js');
    await db.query(`INSERT INTO banking_transactions (id, account_id, bank_transaction_id, booking_date, amount, currency, counterparty_name, counterparty_iban, raw_payload)
                    VALUES (10, 8, 'k', '2026-12-09', -1875.98, 'EUR', 'Holzmanufaktur Rottweil GmbH', 'DE00HM', '{}')`);
    const stand = await sp.ladeStand(zustand);
    stand.vorgaenge.push({ kennung: 'v-000000bb', kurz: 'MG24-Fenster', titel: 'Wartung Fenster', objekt: 'mg24', status: 'offen', erstellt: '2026-11-11T00:00:00Z',
      aktualisiert: '2026-11-11T00:00:00Z', frist: null, vorschlag: 'a', naechsterSchritt: 'Rechnung bezahlen', begruendung: 'x', elemente: [],
      zahlungVorschlag: { umsatz: 10, datum: '2026-12-09', betrag: -1875.98, gegenueber: 'Holzmanufaktur Rottweil GmbH', konto: 'Giro', merkmale: ['Name', 'Betrag (fast)', 'Datum'], gesehen: 'x' } } as any);
    await sp.sichereStand(zustand, stand);
    const l = await bw.bewegungenOhneVorgang(zustand, JETZT);
    expect(l.offen.find((x) => x.id === 10)!.vermutung).toMatchObject({ vorgang: 'v-000000bb', art: 'vorschlag' });
    await bw.vorschlagEntscheiden(zustand, 'MG24-Fenster', false, 'owner', JETZT);
    let v = (await db.query<any>(`SELECT daten FROM sek_vorgaenge WHERE id = 'v-000000bb'`)).rows[0].daten;
    expect(v.zahlungAbgelehnt).toEqual([10]);
    expect(v.zahlungVorschlag).toBeUndefined();
    await expect(bw.vorschlagEntscheiden(zustand, 'MG24-Fenster', true, 'owner', JETZT)).rejects.toMatchObject({ code: 'KEIN_VORSCHLAG' });
    await db.query(`UPDATE sek_vorgaenge SET daten = jsonb_set(daten, '{zahlungVorschlag}', '{"umsatz":10,"datum":"2026-12-09","betrag":-1875.98,"gegenueber":"H","konto":"Giro","merkmale":["Name"],"gesehen":"x"}') WHERE id = 'v-000000bb'`);
    await bw.vorschlagEntscheiden(zustand, 'v-000000bb', true, 'owner', JETZT);
    v = (await db.query<any>(`SELECT daten FROM sek_vorgaenge WHERE id = 'v-000000bb'`)).rows[0].daten;
    expect(v.zahlung).toMatchObject({ umsatz: 10, betrag: -1875.98 });
    expect(v.zahlungVorschlag).toBeUndefined();
  });
});

