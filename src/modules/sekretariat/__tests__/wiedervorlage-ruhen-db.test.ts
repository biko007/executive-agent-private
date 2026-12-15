/**
 * Wiedervorlage = Vorgang ruht bis zum Datum (Owner 15.12.2026 22:36, Nachtrag 22:40 „Und natürlich wird die Ruhe auch
 * durch einen neuen Fakt zum Vorgang abgebrochen“, Freigabe 23:01). Gegen eine frische Test-Datenbank (C1).
 *
 *  - Wiedervorlage setzen → ruhend, nicht in „Für Sie“, offener Freigabeschritt ruht.
 *  - Stundenlauf: passende Bankdaten ohne Zuordnung wecken nicht (kein Bedingungsabgleich), das Datum weckt.
 *  - Zugeordnete Zahlung (zahlungsabgleich.anwenden) ist ein neuer Fakt → sofort offen, Abschluss nur als Vorschlag.
 *  - Neue Post: relevant → weckt, nicht relevant oder eigene Ablage → ruht weiter (rein).
 *  - Briefing (Punkt 4): Frist vor dem Datum als „ruht, aber Frist“, spätere und die Wiedervorlage selbst nicht.
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { setupTestDb } from './test-db-setup.js';
import { postWecktWiedervorlage, wiedervorlageRuhen, istWiedervorlage } from '../ruhen.js';
import { leseSekretariatFristen } from '../../briefing/quellen.js';

let cleanup: () => Promise<void>;
let akte: typeof import('../akte.js');
let ruhen: typeof import('../ruhen.js');
let za: typeof import('../zahlungsabgleich.js');
let db: typeof import('../../../shared/db/index.js');
const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-wv-'));
const u = { zustand: path.join(wurzel, 'zustand'), inboxDir: path.join(wurzel, 'inbox'), jetzt: new Date('2026-12-15T22:00:00Z'), kalender: null };
const repo = path.join(import.meta.dir, '../../../..');
const migration = (rel: string) => fs.readFileSync(path.join(repo, 'src', rel), 'utf-8');

const vorgang = (kennung: string, kurz: string, extra: Record<string, unknown> = {}): any => ({
  kennung, kurz, titel: `Titel ${kurz}`, objekt: null, mandant: 'privat', status: 'offen',
  erstellt: '2026-12-01T08:00:00.000Z', aktualisiert: '2026-12-15T14:00:00.000Z', frist: null,
  vorschlag: 'd', naechsterSchritt: 'Anmeldung SWISS prüfen', begruendung: 'Test', elemente: [], ...extra,
});
const status = async (id: string) => (await db.query<any>('SELECT status, daten FROM sek_vorgaenge WHERE id = $1', [id])).rows[0];

beforeAll(async () => {
  const setup = await setupTestDb();
  cleanup = setup.cleanup;
  const p = new pg.Pool({ connectionString: process.env.POSTGRES_URL });
  await p.query(migration('shared/migrations/001_core_tables.sql'));
  await p.query(migration('modules/banking/migrations/V027__banking_tables.sql'));
  await p.query(`ALTER TABLE banking_transactions ADD COLUMN IF NOT EXISTS duplicate_of bigint, ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'fints'`);
  await p.query(`INSERT INTO banking_institutions (id, blz, name, fints_url) VALUES (1, 'KK3125', 'Karte', '')`);
  await p.query(`INSERT INTO banking_accounts (id, institution_id, iban, display_name) VALUES (1, 1, 'KARTE-MC-3125', 'Mastercard …3125')`);
  await p.end();
  process.env.SEKRETARIAT_SPEICHER = 'db';
  akte = await import('../akte.js');
  ruhen = await import('../ruhen.js');
  za = await import('../zahlungsabgleich.js');
  db = await import('../../../shared/db/index.js');
  const sp = await import('../speicher.js');
  await sp.schreibeAlles(db as any, {
    vorgaenge: [
      vorgang('v-0000a001', 'Privat-WV-Rotary', { fristen: [{ termin: '2026-12-20', was: 'Anmeldung Neujahrsfeier', angelegt: '2026-12-15T14:40:00Z', vorlaufTage: 2 }] }),
      vorgang('v-0000a002', 'Privat-WV-Zahlung'),
    ],
    elemente: {},
  } as any);
  await akte.stelleSchritteSicher();
}, 60000);
afterAll(async () => { await db?.closePool?.(); await cleanup?.(); fs.rmSync(wurzel, { recursive: true, force: true }); });

describe('Wiedervorlage setzen', () => {
  test('Owner setzt 19.12.: ruhend, nicht in „Für Sie“, Freigabe ruht, in „Ruhend (Wiedervorlage)“', async () => {
    const vorher = (await akte.detail('Privat-WV-Rotary'))!.schritte.filter((s: any) => s.status === 'offen' && s.art === 'freigabe');
    expect(vorher).toHaveLength(1);   // „Wartet auf Ihre Freigabe“ vor der Wiedervorlage
    await akte.ereignis('Privat-WV-Rotary', { art: 'wiedervorlage', datum: '2026-12-19', text: 'SWISS' }, 'owner', u);
    const s = await status('v-0000a001');
    expect(s.status).toBe('ruhend');
    expect(s.daten.ruhen).toMatchObject({ art: 'wiedervorlage', wiedervorlage: '2026-12-19', worte: [], betrag: null });
    const l = await akte.liste({ ansicht: 'fuer-sie' });
    expect(l.vorgaenge.map((v) => v.kurz)).not.toContain('Privat-WV-Rotary');
    expect((await akte.liste({ ansicht: 'ruhend' })).vorgaenge.map((v) => v.kurz)).toContain('Privat-WV-Rotary');
    const d = await akte.detail('Privat-WV-Rotary');
    expect(d!.schritte.filter((x: any) => x.status === 'offen')).toHaveLength(0);
    expect(d!.fristInfo?.ruhen).toMatch(/^Wiedervorlage: ruht bis 19\.12\.2026/);
    // Neuer cc-Vorschlag ohne neue Information: kein neuer Freigabeschritt, solange der Vorgang ruht
    await db.query(`UPDATE sek_vorgaenge SET daten = jsonb_set(daten, '{naechsterSchritt}', '"neuer Vorschlag von cc"') WHERE id = 'v-0000a001'`);
    await akte.stelleSchritteSicher();
    expect((await akte.detail('Privat-WV-Rotary'))!.schritte.filter((x: any) => x.status === 'offen')).toHaveLength(0);
    expect((await status('v-0000a001')).status).toBe('ruhend');
  });
});

describe('Stundenlauf', () => {
  test('passender Kartenumsatz ohne Zuordnung weckt eine Wiedervorlage nicht; das Datum weckt', async () => {
    await db.query(`INSERT INTO banking_transactions (account_id, bank_transaction_id, booking_date, amount, currency, counterparty_name, raw_payload, imported_at)
                    VALUES (1, 'wv1', '2026-12-16', -120.00, 'EUR', 'SWISS INTERNATIONAL AIR', '{}', '2026-12-16T09:00:00Z')`);
    let r = await ruhen.ruhendePruefen({ zustand: u.zustand, jetzt: new Date('2026-12-16T10:00:00Z') });
    expect(r.geweckt).toEqual([]);
    expect((await status('v-0000a001')).status).toBe('ruhend');
    r = await ruhen.ruhendePruefen({ zustand: u.zustand, jetzt: new Date('2026-12-19T05:00:00Z') });
    expect(r.geweckt.map((g) => g.kennung)).toEqual(['v-0000a001']);
    const s = await status('v-0000a001');
    expect(s.status).toBe('offen');
    expect(s.daten.geweckt.grund).toBe('Wiedervorlage 2026-12-19 erreicht');
    // Am Datum wieder normal: der vorbereitete Vorschlag liegt als Freigabe bereit
    await akte.stelleSchritteSicher();
    expect((await akte.detail('Privat-WV-Rotary'))!.schritte.filter((x: any) => x.status === 'offen' && x.art === 'freigabe')).toHaveLength(1);
  });
});

describe('Neuer Fakt: zugeordnete Zahlung', () => {
  test('anwenden weckt sofort, schließt nicht selbst ab (Vorschlag), Hinweis nennt den Fakt', async () => {
    await akte.ereignis('Privat-WV-Zahlung', { art: 'wiedervorlage', datum: '2027-01-10' }, 'owner', u);
    expect((await status('v-0000a002')).status).toBe('ruhend');
    const v = (await status('v-0000a002')).daten;
    await za.anwenden(u.zustand, v, { naechsterSchritt: 'Zahlung verbucht.', kurzfassung: 'Zahlung 85,45 €' }, true,
      'Zahlung 85,45 € am 16.12.2026 (Girokonto)', () => {}, '2026-12-16T11:00:00.000Z', 'zahlungsabgleich');
    const s = await status('v-0000a002');
    expect(s.status).toBe('offen');
    expect(s.daten.ruhen).toBeUndefined();
    expect(s.daten.geweckt.grund).toBe('Wiedervorlage beendet durch neuen Fakt: Zahlung 85,45 € am 16.12.2026 (Girokonto) (16.12.2026)');
    expect(s.daten.naechsterSchritt).toMatch(/^Abschluss vorgeschlagen \(Vorgang lag auf Wiedervorlage\)/);
  });
});

describe('Neuer Fakt: neue Post (rein)', () => {
  const wv = (): any => ({ status: 'ruhend', ruhen: wiedervorlageRuhen('', '2026-12-19', '2026-12-15T22:00:00Z') });
  test('relevante Post weckt mit Hinweis „was, wann“', () => {
    const v = wv();
    expect(postWecktWiedervorlage(v, { titel: 'Re: Neujahrsfeier – Anmeldung', datum: '2026-12-16T08:00:00Z' }, true, '2026-12-16T09:00:00Z')).toBe(true);
    expect(v.status).toBe('offen');
    expect(v.geweckt.grund).toBe('Wiedervorlage beendet durch neuen Fakt: neue Post „Re: Neujahrsfeier – Anmeldung“ (16.12.2026)');
    expect(v.ruhen).toBeUndefined();
  });
  test('nicht relevante Post (Newsletter) oder eigene Ablage durch cc weckt nicht', () => {
    const v = wv();
    expect(postWecktWiedervorlage(v, { titel: 'Newsletter' }, false, '2026-12-16T09:00:00Z')).toBe(false);
    expect(istWiedervorlage(v)).toBe(true);
  });
  test('„Ruhen lassen“ mit Bedingung ist keine Wiedervorlage (bisherige Regel bleibt)', () => {
    expect(istWiedervorlage({ status: 'ruhend', ruhen: { art: undefined } as any })).toBe(false);
  });
});

describe('Briefing (Punkt 4): ruht, aber Frist', () => {
  test('Frist vor dem Datum ab Vorlauf als „ruht, aber Frist“; Frist nach dem Datum und Wiedervorlage-Frist schweigen', () => {
    const datei = path.join(wurzel, 'vorgaenge.json');
    fs.writeFileSync(datei, JSON.stringify({ vorgaenge: [
      { kennung: 'v-1', kurz: 'Privat-ELSTER', status: 'ruhend', objekt: 'privat', ruhen: { wiedervorlage: '2027-01-13', bedingung: 'x' },
        fristen: [{ termin: '2026-12-31', was: 'ELSTER Bekanntgabe annehmen' }, { termin: '2027-01-20', was: 'Wiedervorlage' }, { termin: '2027-01-15', was: 'spätere Frist' }] },
      { kennung: 'v-2', kurz: 'Privat-Rotary', status: 'ruhend', objekt: 'privat', ruhen: { wiedervorlage: '2026-12-19', bedingung: 'Wiedervorlage (Owner)', art: 'wiedervorlage' },
        fristen: [{ termin: '2026-12-20', was: 'Anmeldung Neujahrsfeier', vorlaufTage: 2 }] },
      { kennung: 'v-3', kurz: 'Privat-Offen', status: 'offen', objekt: 'privat', fristen: [{ termin: '2026-12-20', was: 'offene Frist' }] },
    ] }));
    const f = leseSekretariatFristen('2026-12-18', datei);
    expect(f.map((x) => x.bezeichnung)).toEqual(['ruht, aber Frist 31.12.: ELSTER Bekanntgabe annehmen', 'offene Frist']);
    expect(f[0].freigabe).toBeUndefined();
    // Vor dem Vorlauf (14 Tage) erscheint auch die harte Frist nicht
    expect(leseSekretariatFristen('2026-12-10', datei).map((x) => x.bezeichnung)).toEqual(['offene Frist']);
  });
});
