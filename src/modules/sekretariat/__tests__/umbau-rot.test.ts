/**
 * Umbau Stufe 3/4, Migration 003 (rote Zone, Owner-Freigabe 14.12.2026 17:40): Schrittzustände „ruht“ und
 * „fehlgeschlagen“. Fälle laut Plan: wartet mit Schritt → nach Wecken wieder sichtbar; Absturz/kein Report →
 * fehlgeschlagen, Vorgang offen; verspäteter Report wird noch zugeordnet; doppelter Report ohne Wirkung.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { setupTestDb } from './test-db-setup.js';

let cleanup: () => Promise<void>;
let akte: typeof import('../akte.js');
let sp: typeof import('../speicher.js');
let rm: typeof import('../rueckmeldung.js');
let db: typeof import('../../../shared/db/index.js');
const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-rot-'));
const u = { zustand: path.join(wurzel, 'zustand'), inboxDir: path.join(wurzel, 'inbox'), kalender: null } as any;
const repo = path.join(import.meta.dir, '../../../..');
const migration = (rel: string) => fs.readFileSync(path.join(repo, 'src', rel), 'utf-8');
const vorgang = (kennung: string, kurz: string, extra: Record<string, unknown> = {}): any => ({
  kennung, kurz, titel: `Titel ${kurz}`, objekt: null, mandant: 'privat', status: 'offen',
  erstellt: '2026-11-30T08:00:00.000Z', aktualisiert: '2026-12-09T08:00:00.000Z', frist: null,
  vorschlag: 'c', naechsterSchritt: 'Antwort entwerfen', begruendung: 'Test', elemente: [], ...extra,
});
const schritte = async (id: string) => (await db.query(`SELECT id, art, status FROM sek_schritte WHERE vorgang = $1 ORDER BY id`, [id])).rows;

beforeAll(async () => {
  const setup = await setupTestDb();
  cleanup = setup.cleanup;
  const p = new pg.Pool({ connectionString: process.env.POSTGRES_URL });
  await p.query(migration('shared/migrations/001_core_tables.sql'));
  await p.end();
  process.env.SEKRETARIAT_SPEICHER = 'db';
  akte = await import('../akte.js');
  sp = await import('../speicher.js');
  rm = await import('../rueckmeldung.js');
  db = await import('../../../shared/db/index.js');
  await sp.schreibeAlles(db as any, { vorgaenge: [vorgang('v-000000r1', 'Privat-Ruht'), vorgang('v-000000r2', 'Privat-Ablauf', { status: 'freigegeben' })], elemente: {} } as any);
}, 60000);
afterAll(async () => { delete process.env.SEKRETARIAT_SPEICHER; await db?.closePool?.(); await cleanup?.(); fs.rmSync(wurzel, { recursive: true, force: true }); });

describe('„ruht“ statt „erloschen“', () => {
  test('wartet → Freigabe ruht; Wecken mit gleichem Schritt → wieder offen (gleiche Freigabe)', async () => {
    await akte.stelleSchritteSicher();
    const [f] = await schritte('v-000000r1');
    expect(f.status).toBe('offen');
    await akte.ereignis('Privat-Ruht', { art: 'wartet', text: 'Antwort der Hausverwaltung', datum: '2099-01-10' }, 'dashboard:biko', u);
    expect((await schritte('v-000000r1')).map((x: any) => x.status)).toEqual(['ruht']);
    await akte.ereignis('Privat-Ruht', { art: 'aufwecken' }, 'dashboard:biko', u);
    await akte.stelleSchritteSicher();
    const nach = await schritte('v-000000r1');
    expect(nach.map((x: any) => `${x.id}:${x.status}`)).toEqual([`${f.id}:offen`]);   // keine zweite Freigabe
  });
  test('Wecken mit neuem Schritt → alter erlischt, neue Freigabe entsteht', async () => {
    await akte.ereignis('Privat-Ruht', { art: 'ruhend', text: 'Brief vom Amt abwarten', datum: '2099-02-01' }, 'dashboard:biko', u);
    await sp.aendereVorgang(u.zustand, 'v-000000r1', (x) => { x.status = 'offen'; delete (x as any).ruhen; x.naechsterSchritt = 'Neue Antwort entwerfen'; }, { akteur: 'owner', quelle: 'test' });
    await akte.stelleSchritteSicher();
    expect((await schritte('v-000000r1')).map((x: any) => x.status)).toEqual(['erloschen', 'offen']);
  });
});

describe('cc-Auftrag mit Ablauf', () => {
  test('kein Report nach 24 h → fehlgeschlagen, Vorgang offen; verspäteter Report → prüfen; doppelt ohne Wirkung', async () => {
    const ins = await db.query(`INSERT INTO sek_schritte (vorgang, art, inhalt, inhalt_hash, status, updated_at) VALUES ('v-000000r2','freigabe','{"naechsterSchritt":"Antwort entwerfen"}','h','uebergeben', now() - interval '25 hours') RETURNING id`);
    const sid = ins.rows[0].id;
    await db.query(`INSERT INTO sek_ereignisse (vorgang, schritt, art, kanal, akteur, text, daten, auftrag_nr, zeit) VALUES ('v-000000r2',$1,'uebergabe','system','sekretariat','Auftrag','{}'::jsonb,'Privat-Ablauf-s1-abc',now() - interval '25 hours')`, [sid]);
    const r = await rm.auftraegeAblaufen({ zustand: u.zustand });
    expect(r.abgelaufen).toEqual(['v-000000r2']);
    let v = (await db.query(`SELECT status, daten FROM sek_vorgaenge WHERE id = 'v-000000r2'`)).rows[0];
    expect(v.status).toBe('offen');
    expect(v.daten.naechsterSchritt).toMatch(/^cc-Auftrag Privat-Ablauf-s1-abc ohne Report nach 24 h abgelaufen/);
    expect((await schritte('v-000000r2')).map((x: any) => x.status)).toEqual(['fehlgeschlagen']);
    expect((await rm.auftraegeAblaufen({ zustand: u.zustand })).abgelaufen).toEqual([]);   // nur einmal
    const spec = path.join(wurzel, 'spec'); fs.mkdirSync(spec, { recursive: true });
    fs.writeFileSync(path.join(spec, 'report-spaet-20261215-1000.md'), `---\ntitel: Spät\nstatus: aktion\nvorgang: v-000000r2\nauftrag: Privat-Ablauf-s1-abc\n---\n# x\n`);
    expect(await rm.rueckmeldungen({ specDir: spec, zustand: u.zustand, entwurfSuche: null })).toEqual({ ergebnisse: 1, abgeschlossen: 0 });
    expect((await schritte('v-000000r2')).map((x: any) => x.status)).toEqual(['pruefen']);
    expect(await rm.rueckmeldungen({ specDir: spec, zustand: u.zustand, entwurfSuche: null })).toEqual({ ergebnisse: 0, abgeschlossen: 0 });
    v = (await db.query(`SELECT status FROM sek_vorgaenge WHERE id = 'v-000000r2'`)).rows[0];
    expect(v.status).toBe('offen');
  });
});
