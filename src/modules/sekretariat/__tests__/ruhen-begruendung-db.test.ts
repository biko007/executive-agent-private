/**
 * „Ruhen-Kommentar weckt nicht“ (Owner-Freigabe 16.12.2026 21:35). Gegen eine frische Test-Datenbank (C1).
 *
 * Befund v-8e724a8d (L19 W2) und v-efe74f08 (Rotary): Der Owner schrieb beim Ruhen lassen/bei der Wiedervorlage seine
 * Begründung ins Notizfeld und speicherte sie als Kommentar. Der Kommentar galt als neuer Fakt, die Einzelprüfung schrieb
 * den nächsten Schritt um, und es entstand eine zweite Freigabe für eine schon freigegebene Entscheidung.
 *
 *  - Ruhen lassen / Wiedervorlage + Kommentar im Begründungsfenster (± 15 min) → bleibt ruhend, keine Einzelprüfung.
 *  - Kommentar zuerst, dann Ruhen lassen → der Kommentar wird Begründung, die Einzelprüfung entfällt.
 *  - Späterer Owner-Kommentar → weckt (Wiedervorlage und Ruhen lassen); Kommentar von cc → weckt nicht.
 *  - Kommentar formuliert den Schritt nur um, „Ergebnis prüfen“ steht → keine zweite Freigabe; schreibt cc neu → doch.
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { setupTestDb } from './test-db-setup.js';
import { istBegruendung, faktGrund } from '../ruhen.js';

let cleanup: () => Promise<void>;
let akte: typeof import('../akte.js');
let db: typeof import('../../../shared/db/index.js');
const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-rb-'));
const T0 = new Date('2026-12-16T20:30:00Z');
const um = (min: number) => ({ zustand: path.join(wurzel, 'zustand'), inboxDir: path.join(wurzel, 'inbox'), jetzt: new Date(T0.getTime() + min * 60_000), kalender: null });
const repo = path.join(import.meta.dir, '../../../..');
const migration = (rel: string) => fs.readFileSync(path.join(repo, 'src', rel), 'utf-8');

const vorgang = (kennung: string, kurz: string, extra: Record<string, unknown> = {}): any => ({
  kennung, kurz, titel: `Titel ${kurz}`, objekt: 'L19', status: 'offen',
  erstellt: '2026-12-01T08:00:00.000Z', aktualisiert: '2026-12-15T14:00:00.000Z', frist: null,
  vorschlag: 'b', naechsterSchritt: 'Frist 2027-02-01 vormerken.', begruendung: 'Test', elemente: [], ...extra,
});
const stand = async (id: string) => (await db.query<any>('SELECT status, daten FROM sek_vorgaenge WHERE id = $1', [id])).rows[0];
const freigaben = async (id: string, st = 'offen') =>
  (await db.query<any>(`SELECT id FROM sek_schritte WHERE vorgang = $1 AND art = 'freigabe' AND status = $2`, [id, st])).rows.length;

beforeAll(async () => {
  const setup = await setupTestDb();
  cleanup = setup.cleanup;
  const p = new pg.Pool({ connectionString: process.env.POSTGRES_URL });
  await p.query(migration('shared/migrations/001_core_tables.sql'));
  await p.end();
  process.env.SEKRETARIAT_SPEICHER = 'db';
  akte = await import('../akte.js');
  db = await import('../../../shared/db/index.js');
  const sp = await import('../speicher.js');
  await sp.schreibeAlles(db as any, {
    vorgaenge: [
      vorgang('v-0000b001', 'L19-Ruhen-Danach'),
      vorgang('v-0000b002', 'L19-WV-Danach'),
      vorgang('v-0000b003', 'L19-Kommentar-Zuerst'),
      vorgang('v-0000b004', 'L19-Doppelt'),
    ],
    elemente: {},
  } as any);
  await akte.stelleSchritteSicher();
}, 60000);
afterAll(async () => { await db?.closePool?.(); await cleanup?.(); fs.rmSync(wurzel, { recursive: true, force: true }); });

describe('Begründungsfenster (rein)', () => {
  test('± 15 Minuten gehören zum Ruhen, danach nicht', () => {
    expect(istBegruendung('2026-12-16T20:30:00Z', '2026-12-16T20:44:59Z')).toBe(true);
    expect(istBegruendung('2026-12-16T20:30:00Z', '2026-12-16T20:15:00Z')).toBe(true);
    expect(istBegruendung('2026-12-16T20:30:00Z', '2026-12-16T20:45:01Z')).toBe(false);
    expect(istBegruendung(undefined, '2026-12-16T20:30:00Z')).toBe(false);
    expect(faktGrund('Ihr Kommentar „x“', '2026-12-16T20:30:00Z', 'ruhen')).toBe('Ruhen beendet durch neuen Fakt: Ihr Kommentar „x“ (16.12.2026)');
  });
});

describe('Ruhen lassen / Wiedervorlage mit Kommentar', () => {
  test('Ruhen lassen, dann Kommentar → bleibt ruhend, Begründung vermerkt, keine Einzelprüfung; später Kommentar → weckt', async () => {
    await akte.ereignis('L19-Ruhen-Danach', { art: 'ruhend', text: 'Januarmiete Rettenbacher abwarten', datum: '2027-01-08' }, 'owner', um(0));
    await akte.ereignis('L19-Ruhen-Danach', { art: 'kommentar', text: 'bis Anfang Januar warten, ob die erhöhten NK kommen' }, 'owner', um(1));
    let s = await stand('v-0000b001');
    expect(s.status).toBe('ruhend');
    expect(s.daten.ruhen.begruendung).toEqual(['bis Anfang Januar warten, ob die erhöhten NK kommen']);
    expect(s.daten.einzelpruefung).toBeUndefined();
    const { rows } = await db.query<any>(`SELECT daten FROM sek_ereignisse WHERE vorgang = 'v-0000b001' AND art = 'kommentar'`);
    expect(rows[0].daten).toMatchObject({ eingabe: 'kommentar', begruendung: true });
    expect(await freigaben('v-0000b001')).toBe(0);   // offene Freigabe ruht mit
    // Kommentar von cc weckt nicht, auch später nicht (C7)
    await akte.ereignis('L19-Ruhen-Danach', { art: 'kommentar', text: 'Notiz cc', kanal: 'agent' }, 'cc', um(60));
    expect((await stand('v-0000b001')).status).toBe('ruhend');
    // Späterer Owner-Kommentar ist ein neuer Fakt
    await akte.ereignis('L19-Ruhen-Danach', { art: 'kommentar', text: 'Mieter hat angerufen' }, 'owner', um(60));
    s = await stand('v-0000b001');
    expect(s.status).toBe('offen');
    expect(s.daten.geweckt.grund).toBe('Ruhen beendet durch neuen Fakt: Ihr Kommentar „Mieter hat angerufen“ (16.12.2026)');
  });

  test('Wiedervorlage, dann Kommentar → bleibt ruhend; Kommentar über Telegram eine Stunde später → weckt', async () => {
    await akte.ereignis('L19-WV-Danach', { art: 'wiedervorlage', datum: '2026-12-19' }, 'owner', um(0));
    await akte.ereignis('L19-WV-Danach', { art: 'kommentar', text: 'ich überlege noch' }, 'owner', um(0.2));
    let s = await stand('v-0000b002');
    expect(s.status).toBe('ruhend');
    expect(s.daten.ruhen).toMatchObject({ art: 'wiedervorlage', begruendung: ['ich überlege noch'] });
    expect(s.daten.einzelpruefung).toBeUndefined();
    await akte.ereignis('L19-WV-Danach', { art: 'kommentar', text: 'Angebot liegt vor', kanal: 'telegram' }, 'hans-dampf', um(61));
    s = await stand('v-0000b002');
    expect(s.status).toBe('offen');
    expect(s.daten.geweckt.grund).toMatch(/^Wiedervorlage beendet durch neuen Fakt: Ihr Kommentar „Angebot liegt vor“/);
  });

  test('Kommentar zuerst gespeichert, dann Ruhen lassen → Kommentar wird Begründung, Einzelprüfung entfällt', async () => {
    await akte.ereignis('L19-Kommentar-Zuerst', { art: 'kommentar', text: 'Ruhen lassen bis die Januarmiete geprüft ist' }, 'owner', um(0));
    expect((await stand('v-0000b003')).daten.einzelpruefung).toMatchObject({ anlass: 'kommentar' });
    await akte.ereignis('L19-Kommentar-Zuerst', { art: 'ruhend', text: 'Januarmiete prüfen', datum: '2027-01-08' }, 'owner', um(2));
    const s = await stand('v-0000b003');
    expect(s.status).toBe('ruhend');
    expect(s.daten.ruhen.begruendung).toEqual(['Ruhen lassen bis die Januarmiete geprüft ist']);
    expect(s.daten.einzelpruefung).toBeUndefined();
  });
});

describe('keine zweite Freigabe für dieselbe Entscheidung', () => {
  test('Kommentar formuliert den Schritt um, „Ergebnis prüfen“ steht → keine neue Freigabe; cc schreibt neu → neue Freigabe', async () => {
    // Freigegeben und von cc erledigt: Schritt steht auf „pruefen“
    await db.query(`UPDATE sek_schritte SET status = 'pruefen' WHERE vorgang = 'v-0000b004' AND art = 'freigabe' AND status = 'offen'`);
    expect(await freigaben('v-0000b004', 'pruefen')).toBe(1);
    // Einzelprüfung nach Owner-Kommentar (wie einzelpruefungenAusfuehren): neuer Text + Merker
    const neu = 'Frist 2027-02-01 vormerken (Zahlung ist eingegangen). Neue Miete im Januar prüfen.';
    await db.query(`UPDATE sek_vorgaenge SET daten = daten || jsonb_build_object('naechsterSchritt', $2::text, 'kommentarSchritt', $2::text) WHERE id = $1`, ['v-0000b004', neu]);
    await akte.stelleSchritteSicher();
    expect(await freigaben('v-0000b004')).toBe(0);
    // cc oder neue Post schreibt den Schritt neu → der Merker gilt nicht mehr, Freigabe entsteht
    await db.query(`UPDATE sek_vorgaenge SET daten = jsonb_set(daten, '{naechsterSchritt}', '"Mieter anschreiben: Dauerauftrag anpassen"') WHERE id = 'v-0000b004'`);
    await akte.stelleSchritteSicher();
    expect(await freigaben('v-0000b004')).toBe(1);
  });
});
