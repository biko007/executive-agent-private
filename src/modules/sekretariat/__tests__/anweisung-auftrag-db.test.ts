/**
 * Anweisung im Vorgang → sofort Auftrag an cc (Owner-Freigabe 18.12.2026 07:58: „Freigegeben, bauen – Anweisung im
 * Vorgang geht immer sofort als Auftrag an cc, Ergebnis kommt zur Freigabe zurück (in jedem Status)“).
 *
 * Belegt gegen eine frische Test-Datenbank (C1):
 *   * jeder Status (offen, Zur Kenntnis, wartet, ruhend, erledigt) → genau eine Auftragsdatei, Vorgang „freigegeben“
 *   * ruhend/wartet/erledigt werden geweckt (neuer Fakt vom Owner), Übergang verbindlich protokolliert
 *   * Telegram wie Dashboard; cc (Kanal agent) und abgelegte Vorgänge erzeugen keinen Auftrag
 *   * Auftragsdatei wird von der Prompt-Inbox als Dashboard-Freigabe erkannt, Wortlaut steht drin
 *   * Report mit `auftrag:` → „Ergebnis prüfen“ (Rückweg wie bei der Freigabe)
 *   * Warnung nach 60 Min ohne Ergebnis
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { setupTestDb } from './test-db-setup.js';
import { herkunftAus } from '../../prompt-inbox/herkunft.js';

let cleanup: () => Promise<void>;
let akte: typeof import('../akte.js');
let sp: typeof import('../speicher.js');
let db: typeof import('../../../shared/db/index.js');
const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-anweisung-'));
const u = { zustand: path.join(wurzel, 'zustand'), inboxDir: path.join(wurzel, 'inbox'), jetzt: new Date('2026-12-18T06:49:00Z') };

const vorgang = (kennung: string, kurz: string, extra: Record<string, unknown> = {}): any => ({
  kennung, kurz, titel: `Titel ${kurz}`, objekt: 'privat', status: 'offen',
  erstellt: '2026-11-01T08:00:00.000Z', aktualisiert: '2026-12-01T08:00:00.000Z', frist: null,
  vorschlag: 'c', naechsterSchritt: 'Nachfassen', begruendung: 'Test', elemente: [], absender: 'A', ...extra,
});

const auftraege = () => (fs.existsSync(u.inboxDir) ? fs.readdirSync(u.inboxDir).filter((f) => f.endsWith('.txt')) : []);
const zeile = async (kennung: string) => (await db.query(`SELECT status, daten FROM sek_vorgaenge WHERE id = $1`, [kennung])).rows[0];

beforeAll(async () => {
  const setup = await setupTestDb();
  cleanup = setup.cleanup;
  const p = new pg.Pool({ connectionString: process.env.POSTGRES_URL });
  const wurzelRepo = path.join(import.meta.dir, '../../../..');
  await p.query(fs.readFileSync(path.join(wurzelRepo, 'src/shared/migrations/001_core_tables.sql'), 'utf-8'));
  const v023 = fs.readFileSync(path.join(wurzelRepo, 'src/modules/assets/migrations/V023__assets_foundation.sql'), 'utf-8');
  await p.query(v023.match(/CREATE TABLE IF NOT EXISTS approval_tokens \([\s\S]*?\);/)![0]);
  await p.end();
  process.env.SEKRETARIAT_SPEICHER = 'db';
  akte = await import('../akte.js');
  sp = await import('../speicher.js');
  db = await import('../../../shared/db/index.js');
  await sp.schreibeAlles(db as any, {
    vorgaenge: [
      vorgang('v-a0000001', 'Privat-W8BEN-Maxim', { vorschlag: 'f' }),                 // „Zur Kenntnis“ (Befund 18.12.2026)
      vorgang('v-a0000002', 'Privat-Ruht', { status: 'ruhend', ruhen: { bedingung: 'Antwort Bank', wiedervorlage: '2027-01-15', seit: '2026-12-10T08:00:00Z', art: 'bedingung' } }),
      vorgang('v-a0000003', 'Privat-Erledigt', { status: 'erledigt', verweis: 'Dashboard 2026-12-10' }),
      vorgang('v-a0000004', 'Privat-Wartet', { status: 'wartet', warten: { worauf: 'Antwort Händler', termin: '2026-12-30', seit: '2026-12-10T08:00:00Z', von: 'owner' } }),
      vorgang('v-a0000005', 'Privat-Offen', { vorschlag: 'a' }),
      vorgang('v-a0000006', 'Privat-Abgelegt', { status: 'abgelegt' }),
      vorgang('v-a0000007', 'Privat-Telegram', { vorschlag: 'f' }),
      vorgang('v-a0000008', 'Privat-Cc', {}),
    ],
    elemente: {},
  });
});

afterAll(async () => {
  delete process.env.SEKRETARIAT_SPEICHER;
  fs.rmSync(wurzel, { recursive: true, force: true });
  if (cleanup) await cleanup();
});

describe('Anweisung → sofort Auftrag an cc, in jedem Status', () => {
  test('„Zur Kenntnis“ (Befund Maxim): Auftrag mit Wortlaut, Inbox erkennt Dashboard-Freigabe, Verlauf „übergeben HH:MM“', async () => {
    const vorher = auftraege().length;
    const r: any = await akte.ereignis('Privat-W8BEN-Maxim', { art: 'anweisung', text: 'Bitte E-Maildraft und nachfragen was los ist.' }, 'dashboard:biko', u);
    expect(r.status).toBe('freigegeben');
    expect(r.auftrag.uhrzeit).toBe('07:49');                     // Berlin-Zeit
    expect(auftraege().length).toBe(vorher + 1);
    const text = fs.readFileSync(path.join(u.inboxDir, r.auftrag.datei), 'utf-8');
    expect(text.split('\n')[0]).toBe(`Sekretariat-Auftrag ${r.auftrag.nr}`);
    expect(herkunftAus(r.auftrag.datei, text)).toEqual({ art: 'dashboard' });
    expect(text).toContain('> Bitte E-Maildraft und nachfragen was los ist.');
    expect(text).toContain('NUR als Entwurf, nie senden');
    expect(text).toContain(`auftrag: ${r.auftrag.nr}`);
    const { rows: ev } = await db.query(`SELECT art, text, auftrag_nr FROM sek_ereignisse WHERE vorgang = 'v-a0000001' ORDER BY id`);
    expect(ev.map((e: any) => e.art)).toEqual(expect.arrayContaining(['anweisung', 'uebergabe']));
    const ueb = ev.find((e: any) => e.art === 'uebergabe');
    expect(ueb.text).toMatch(/^Auftrag an cc übergeben 07:49 \(Ihre Anweisung\)/);
    expect(ueb.auftrag_nr).toBe(r.auftrag.nr);
    const { rows: sch } = await db.query(`SELECT status, inhalt FROM sek_schritte WHERE vorgang = 'v-a0000001'`);
    expect(sch.map((s: any) => s.status)).toEqual(['uebergeben']);
    expect(sch[0].inhalt.anweisung).toBe('Bitte E-Maildraft und nachfragen was los ist.');
    const d = await akte.detail('Privat-W8BEN-Maxim');
    expect(d!.anzeige).toBe('cc arbeitet');
  });

  test('ruhend: Anweisung weckt (neuer Fakt), Übergang verbindlich protokolliert', async () => {
    const r: any = await akte.ereignis('Privat-Ruht', { art: 'anweisung', text: 'Bitte bei der Bank nachfragen.' }, 'dashboard:biko', u);
    expect(r.auftrag).toBeTruthy();
    const z = await zeile('v-a0000002');
    expect(z.status).toBe('freigegeben');
    expect(z.daten.ruhen).toBeUndefined();
    expect(z.daten.geweckt.grund).toMatch(/Ruhen beendet durch neuen Fakt: Ihre Anweisung „Bitte bei der Bank nachfragen\.“/);
    const { rows } = await db.query(`SELECT daten FROM sek_ereignisse WHERE vorgang = 'v-a0000002' AND akteur = 'uebergaenge'`);
    expect(rows.some((x: any) => x.daten.von === 'ruhend' && x.daten.nach === 'freigegeben' && x.daten.erlaubt === true)).toBe(true);
  });

  test('erledigt: Anweisung nimmt den Vorgang wieder auf und geht an cc', async () => {
    const r: any = await akte.ereignis('Privat-Erledigt', { art: 'anweisung', text: 'Bitte Beleg nachfordern.' }, 'dashboard:biko', u);
    expect(r.auftrag).toBeTruthy();
    const z = await zeile('v-a0000003');
    expect(z.status).toBe('freigegeben');
    expect(z.daten.geweckt.grund).toMatch(/^Wieder aufgenommen durch Ihre Anweisung/);
  });

  test('wartet: Anweisung beendet das Warten und geht an cc', async () => {
    const r: any = await akte.ereignis('Privat-Wartet', { art: 'anweisung', text: 'Nicht mehr warten, jetzt mahnen.' }, 'dashboard:biko', u);
    expect(r.auftrag).toBeTruthy();
    const z = await zeile('v-a0000004');
    expect(z.status).toBe('freigegeben');
    expect(z.daten.warten).toBeUndefined();
  });

  test('offen mit offener Freigabe: Schritt wird übernommen (keine zweite Freigabe), zweite Anweisung in derselben Minute bekommt eigenen Dateinamen', async () => {
    await akte.stelleSchritteSicher();
    const { rows: vor } = await db.query(`SELECT id FROM sek_schritte WHERE vorgang = 'v-a0000005' AND status = 'offen'`);
    expect(vor).toHaveLength(1);
    const r1: any = await akte.ereignis('Privat-Offen', { art: 'anweisung', text: 'Bitte buchen.' }, 'dashboard:biko', u);
    expect(r1.auftrag.nr).toContain(`-s${vor[0].id}-`);
    const r2: any = await akte.ereignis('Privat-Offen', { art: 'anweisung', text: 'Und als privat markieren.' }, 'dashboard:biko', u);
    expect(r2.auftrag.datei).not.toBe(r1.auftrag.datei);
    expect(herkunftAus(r2.auftrag.datei, fs.readFileSync(path.join(u.inboxDir, r2.auftrag.datei), 'utf-8'))).toEqual({ art: 'dashboard' });
    const { rows } = await db.query(`SELECT status FROM sek_schritte WHERE vorgang = 'v-a0000005' ORDER BY id`);
    expect(rows.map((x: any) => x.status)).toEqual(['uebergeben', 'uebergeben']);
    expect((await zeile('v-a0000005')).status).toBe('freigegeben');
  });

  test('Telegram (Owner) wie Dashboard', async () => {
    const r: any = await akte.ereignis('Privat-Telegram', { art: 'anweisung', text: 'Bitte nachhaken.', kanal: 'telegram' }, 'hans-dampf', u);
    expect(r.auftrag).toBeTruthy();
    const text = fs.readFileSync(path.join(u.inboxDir, r.auftrag.datei), 'utf-8');
    expect(text).toContain('Anweisung des Owners im Vorgang (Telegram)');
  });

  test('cc selbst (Kanal agent) und abgelegte Vorgänge: kein Auftrag', async () => {
    const vorher = auftraege().length;
    const a: any = await akte.ereignis('Privat-Cc', { art: 'anweisung', text: 'cc-Notiz', kanal: 'agent' }, 'cc', u);
    expect(a.auftrag).toBeUndefined();
    const b: any = await akte.ereignis('Privat-Abgelegt', { art: 'anweisung', text: 'egal' }, 'dashboard:biko', u);
    expect(b.auftrag).toBeUndefined();
    expect(b.status).toBe('abgelegt');
    expect(auftraege().length).toBe(vorher);
  });
});

describe('Ergebnis kommt zur Freigabe zurück', () => {
  test('Report mit auftrag: → „Ergebnis prüfen“, Vorgang wieder offen', async () => {
    const { rueckmeldungen } = await import('../rueckmeldung.js');
    const { rows } = await db.query(`SELECT auftrag_nr FROM sek_ereignisse WHERE vorgang = 'v-a0000001' AND art = 'uebergabe'`);
    const spec = path.join(wurzel, 'spec');
    fs.mkdirSync(spec, { recursive: true });
    fs.writeFileSync(path.join(spec, 'report-maxim-test.md'), [
      '---', 'titel: Entwurf an Maxim angelegt', 'status: aktion', 'aufgabe: x', 'ergebnis: [ "x" ]', 'aktion: "senden"',
      'tests: n/a', 'rote_zone: nein', 'dauer_min: 1', 'vorgang: v-a0000001', `auftrag: ${rows[0].auftrag_nr}`, '---', '# x', '',
    ].join('\n'));
    await rueckmeldungen({ specDir: spec, zustand: u.zustand, entwurfSuche: null });
    const d = await akte.detail('Privat-W8BEN-Maxim');
    expect(d!.schritte.map((s: any) => s.status)).toEqual(['pruefen']);
    expect(d!.anzeige).toBe('Ergebnis prüfen');
    expect(d!.vorgang.status).toBe('offen');
  });
});

describe('Warnung nach 60 Min ohne Ergebnis', () => {
  test('ccWarnungVon: erst nach 60 Min, nur für übergebene Schritte', () => {
    const jetzt = new Date('2026-12-18T09:00:00Z');
    expect(akte.ccWarnungVon({ status: 'uebergeben', seit: '2026-12-18T08:30:00Z' }, jetzt)).toBeNull();
    expect(akte.ccWarnungVon({ status: 'uebergeben', seit: '2026-12-18T08:00:00Z' }, jetzt)).toBeNull();   // genau 60 Min
    expect(akte.ccWarnungVon({ status: 'uebergeben', seit: '2026-12-18T07:45:00Z' }, jetzt)!.text).toBe('Auftrag an cc seit 75 Min ohne Ergebnis');
    expect(akte.ccWarnungVon({ status: 'uebergeben', updated_at: '2026-12-18T03:00:00Z' }, jetzt)!.text).toBe('Auftrag an cc seit 6 Std ohne Ergebnis');
    expect(akte.ccWarnungVon({ status: 'pruefen', seit: '2026-12-17T03:00:00Z' }, jetzt)).toBeNull();
    expect(akte.ccWarnungVon(null, jetzt)).toBeNull();
  });
  test('Liste trägt die Warnung', async () => {
    const l = await akte.liste({ ansicht: 'alle' }, new Date(Date.now() + 3 * 3_600_000));
    const z = l.vorgaenge.find((x: any) => x.kurz === 'Privat-Ruht') as any;
    expect(z.ccWarnung.text).toMatch(/^Auftrag an cc seit \d+ Std ohne Ergebnis$/);
  });
});
