/**
 * Punkt 1 (Owner 10.12.2026) gegen eine frische Test-Datenbank (C1): Ruhen nur mit Bedingung, Bedingung durch
 * Kartenumsatz erfüllt → offen, Wiedervorlage → offen, Altbestand ohne Bedingung bleibt unverändert.
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { setupTestDb } from './test-db-setup.js';

let cleanup: () => Promise<void>;
let akte: typeof import('../akte.js');
let ruhen: typeof import('../ruhen.js');
let db: typeof import('../../../shared/db/index.js');
const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-ruhen-'));
const u = { zustand: path.join(wurzel, 'zustand'), inboxDir: path.join(wurzel, 'inbox'), jetzt: new Date('2026-12-10T12:00:00Z') };
const repo = path.join(import.meta.dir, '../../../..');
const migration = (rel: string) => fs.readFileSync(path.join(repo, 'src', rel), 'utf-8');

const vorgang = (kennung: string, kurz: string, extra: Record<string, unknown> = {}): any => ({
  kennung, kurz, titel: `Titel ${kurz}`, objekt: null, status: 'offen',
  erstellt: '2026-11-01T08:00:00.000Z', aktualisiert: '2026-11-25T08:00:00.000Z', frist: null,
  vorschlag: 'a', naechsterSchritt: 'Beleg buchen', begruendung: 'Test', elemente: [], ...extra,
});
async function fehlerCode(p: Promise<unknown>): Promise<string> {
  try { await p; return 'KEIN_FEHLER'; } catch (e: any) { return e.code ?? String(e.message); }
}
const status = async (id: string) => (await db.query<any>('SELECT status, daten FROM sek_vorgaenge WHERE id = $1', [id])).rows[0];

beforeAll(async () => {
  const setup = await setupTestDb();
  cleanup = setup.cleanup;
  const p = new pg.Pool({ connectionString: process.env.POSTGRES_URL });
  await p.query(migration('shared/migrations/001_core_tables.sql'));
  await p.query(migration('modules/banking/migrations/V027__banking_tables.sql'));
  /* duplicate_of und source kommen aus V040, die Immobilientabellen voraussetzt — hier nur die Spalten. */
  await p.query(`ALTER TABLE banking_transactions ADD COLUMN IF NOT EXISTS duplicate_of bigint, ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'fints'`);
  await p.query(`INSERT INTO banking_institutions (id, blz, name, fints_url) VALUES (1, 'KK3125', 'Karte', '')`);
  await p.query(`INSERT INTO banking_accounts (id, institution_id, iban, display_name) VALUES (1, 1, 'KARTE-MC-3125', 'Mastercard …3125')`);
  await p.end();
  process.env.SEKRETARIAT_SPEICHER = 'db';
  akte = await import('../akte.js');
  ruhen = await import('../ruhen.js');
  db = await import('../../../shared/db/index.js');
  const sp = await import('../speicher.js');
  await sp.schreibeAlles(db as any, {
    vorgaenge: [
      vorgang('v-00000001', 'Privat-Flug-SWISS'),
      vorgang('v-00000002', 'Privat-Abo-Wiedervorlage'),
      vorgang('v-00000003', 'Privat-Alt-Ruhend', { status: 'ruhend' }),
    ],
    elemente: {},
  } as any);
}, 60000);
afterAll(async () => { await db?.closePool?.(); await cleanup?.(); fs.rmSync(wurzel, { recursive: true, force: true }); });

describe('Ruhen lassen', () => {
  test('ohne Bedingung oder Datum abgewiesen, Status bleibt offen', async () => {
    expect(await fehlerCode(akte.ereignis('Privat-Flug-SWISS', { art: 'ruhend' }, 'owner', u))).toBe('BEDINGUNG_FEHLT');
    expect(await fehlerCode(akte.ereignis('Privat-Flug-SWISS', { art: 'ruhend', text: 'Kartenumsatz SWISS ~7.561 €' }, 'owner', u))).toBe('DATUM_FEHLT');
    expect(await fehlerCode(akte.ereignis('Privat-Flug-SWISS', { art: 'ruhend', text: 'Kartenumsatz SWISS ~7.561 €', datum: '2026-12-01' }, 'owner', u))).toBe('DATUM_VERGANGEN');
    expect((await status('v-00000001')).status).toBe('offen');
  });

  test('mit Bedingung: ruhend, Bedingung gespeichert', async () => {
    await akte.ereignis('Privat-Flug-SWISS', { art: 'ruhend', text: 'Kartenumsatz SWISS ~7.561 € in Import', datum: '2027-01-31' }, 'owner', u);
    await akte.ereignis('Privat-Abo-Wiedervorlage', { art: 'ruhend', text: 'Verlängerungsangebot Heise abwarten', datum: '2026-12-12' }, 'owner', u);
    const r = await status('v-00000001');
    expect(r.status).toBe('ruhend');
    expect(r.daten.ruhen).toMatchObject({ betrag: 7561, wiedervorlage: '2027-01-31', worte: ['swiss'] });
  });
});

describe('Stundenlauf: ruhendePruefen', () => {
  test('fremder Umsatz weckt nichts; Altbestand ohne Bedingung bleibt ruhend und wird gezählt', async () => {
    await db.query(`INSERT INTO banking_transactions (account_id, bank_transaction_id, booking_date, amount, currency, counterparty_name, raw_payload, imported_at)
                    VALUES (1, 'x1', '2026-12-11', -7561.44, 'EUR', 'LUFTHANSA FRANKFURT', '{}', '2026-12-11T09:00:00Z')`);
    const r = await ruhen.ruhendePruefen({ zustand: u.zustand, jetzt: new Date('2026-12-11T10:00:00Z') });
    expect(r).toMatchObject({ geprueft: 2, geweckt: [], ohneBedingung: 1 });
    expect((await status('v-00000003')).status).toBe('ruhend');
  });

  test('Kartenumsatz SWISS erfüllt die Bedingung → offen mit Hinweis und Verlaufseintrag', async () => {
    await db.query(`INSERT INTO banking_transactions (account_id, bank_transaction_id, booking_date, amount, currency, counterparty_name, raw_payload, imported_at)
                    VALUES (1, 'x2', '2026-10-20', -7561.44, 'EUR', 'SWISS7242351568545 BASEL CHE', '{}', '2026-12-11T09:30:00Z')`);
    const r = await ruhen.ruhendePruefen({ zustand: u.zustand, jetzt: new Date('2026-12-11T10:00:00Z') });
    expect(r.geweckt.map((g) => g.kennung)).toEqual(['v-00000001']);
    const s = await status('v-00000001');
    expect(s.status).toBe('offen');
    expect(s.daten.ruhen).toBeUndefined();
    expect(s.daten.geweckt.grund).toMatch(/Bedingung erfüllt/);
    expect(s.daten.kurzfassung).toMatch(/^Wieder offen/);
    const ev = (await db.query<any>(`SELECT akteur, text FROM sek_ereignisse WHERE vorgang = 'v-00000001' AND akteur = 'zustandsregel'`)).rows;
    expect(ev).toHaveLength(1);
  });

  test('Wiedervorlagedatum erreicht → offen, auch ohne neue Daten', async () => {
    expect((await status('v-00000002')).status).toBe('ruhend');
    const r = await ruhen.ruhendePruefen({ zustand: u.zustand, jetzt: new Date('2026-12-12T06:00:00Z') });
    expect(r.geweckt.map((g) => g.kennung)).toEqual(['v-00000002']);
    expect((await status('v-00000002')).daten.geweckt.grund).toMatch(/Wiedervorlage 2026-12-12 erreicht/);
    expect((await status('v-00000003')).status).toBe('ruhend');
  });

  test('Aufwecken von Hand löscht die Bedingung', async () => {
    await akte.ereignis('Privat-Flug-SWISS', { art: 'ruhend', text: 'Kartenumsatz SWISS ~7.561 € in Import', datum: '2027-01-31' }, 'owner', u);
    await akte.ereignis('Privat-Flug-SWISS', { art: 'aufwecken' }, 'owner', u);
    expect((await status('v-00000001')).daten.ruhen).toBeUndefined();
  });
});
