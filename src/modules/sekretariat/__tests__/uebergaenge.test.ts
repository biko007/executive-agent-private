/**
 * Übergangstabelle, Umbauplan Stufe 1 (Owner-Freigabe 14.12.2026 „go Umbauplan Stufe 0–2“).
 *
 * Rein: Tabelle, Akteur, Pflichtangaben, Vorrang, Schaubild.
 * Mit Test-Datenbank (C1): Der Beobachtungsmodus vermerkt echte Wechsel aus Dashboard, Speicher und
 * Rückmeldung, ändert nichts, wirft nie und bleibt im Verlauf des Owners unsichtbar.
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { setupTestDb } from './test-db-setup.js';
import { UEBERGAENGE, pruefeUebergang, beobachteUebergang, uebergaengeMermaid } from '../uebergaenge.js';

const mitTermin = { warten: { worauf: 'Lastschrift Zisch-Frisch', termin: '2026-12-17' } } as any;
const mitBedingung = { ruhen: { bedingung: 'bis die Kartenabrechnung da ist', wiedervorlage: '2027-01-10' } } as any;

describe('Tabelle (rein)', () => {
  test('jede Zeile ist für ihre Akteure erlaubt', () => {
    for (const u of UEBERGAENGE) for (const a of u.akteure) {
      const v = u.nach === 'wartet' ? mitTermin : u.nach === 'ruhend' ? mitBedingung : {};
      expect(pruefeUebergang({ von: u.von, nach: u.nach, akteur: a, v }).verstoesse).toEqual([]);
    }
  });
  test('keine doppelte Zeile, kein Wechsel auf denselben Status', () => {
    const schluessel = UEBERGAENGE.map((u) => `${u.von}>${u.nach}`);
    expect(new Set(schluessel).size).toBe(schluessel.length);
    expect(UEBERGAENGE.some((u) => u.von === u.nach)).toBe(false);
  });
  test('falscher Akteur: Aktenprüfung darf nicht schließen (Abweichung Handbuch 5)', () => {
    const r = pruefeUebergang({ von: 'offen', nach: 'erledigt', akteur: 'aktenpruefung' });
    expect(r.erlaubt).toBe(false);
    expect(r.verstoesse[0]).toMatch(/aktenpruefung darf offen → erledigt nicht/);
  });
  test('neue Post öffnet einen laufenden Auftrag nicht (Ziel: Auftrag läuft weiter)', () => {
    expect(pruefeUebergang({ von: 'freigegeben', nach: 'offen', akteur: 'stundenlauf' }).erlaubt).toBe(false);
  });
  test('Wechsel, den es nicht gibt: erledigt → ruhend', () => {
    expect(pruefeUebergang({ von: 'erledigt', nach: 'ruhend', akteur: 'owner', v: mitBedingung }).verstoesse[0]).toMatch(/nicht in der Tabelle/);
  });
  test('Pflichtangaben: wartet ohne Termin, ruhend ohne Bedingung haben keinen Ausgang — auch bei Korrektur', () => {
    expect(pruefeUebergang({ von: 'offen', nach: 'wartet', akteur: 'stundenlauf', v: { eigeneAntwort: {} } as any }).verstoesse).toEqual(['wartet ohne Termin (kein Ausgang)']);
    expect(pruefeUebergang({ von: 'offen', nach: 'ruhend', akteur: 'owner', v: {} }).verstoesse[0]).toMatch(/ruhend ohne Bedingung/);
    expect(pruefeUebergang({ von: 'erledigt', nach: 'wartet', akteur: 'korrektur', v: {} }).verstoesse).toEqual(['wartet ohne Termin (kein Ausgang)']);
    expect(pruefeUebergang({ von: 'erledigt', nach: 'abgelegt', akteur: 'korrektur' }).erlaubt).toBe(true);
  });
  test('unbekannter Akteur: nur der Wechsel selbst wird geprüft', () => {
    expect(pruefeUebergang({ von: 'offen', nach: 'erledigt', akteur: 'unbekannt' }).erlaubt).toBe(true);
    expect(pruefeUebergang({ von: 'erledigt', nach: 'freigegeben', akteur: 'unbekannt' }).erlaubt).toBe(false);
  });
  test('Vorrang: Owner-Entscheidung der letzten 24 h sperrt Automatik, nicht aber eine echte Zahlung', () => {
    const jetzt = '2026-12-14T12:00:00.000Z';
    const ownerZuletzt = '2026-12-14T09:58:00.000Z';
    expect(pruefeUebergang({ von: 'wartet', nach: 'offen', akteur: 'stundenlauf', v: {}, jetzt, ownerZuletzt }).verstoesse[0]).toMatch(/^Vorrang/);
    expect(pruefeUebergang({ von: 'wartet', nach: 'offen', akteur: 'zahlungsabgleich', v: {}, jetzt, ownerZuletzt }).erlaubt).toBe(true);
    expect(pruefeUebergang({ von: 'wartet', nach: 'offen', akteur: 'stundenlauf', v: {}, jetzt, ownerZuletzt: '2026-12-13T09:00:00.000Z' }).erlaubt).toBe(true);
  });
  test('Schaubild aus der Tabelle: eine Zeile je Übergang', () => {
    const m = uebergaengeMermaid();
    expect(m.split('\n').filter((z) => z.includes('-->')).length).toBe(UEBERGAENGE.length);
    expect(m).toContain('[*] --> offen: stundenlauf');
  });
});

describe('Beobachtung wirft nie', () => {
  test('Datenbankfehler: null, kein Wurf, SAVEPOINT zurückgerollt', async () => {
    const sql: string[] = [];
    const kaputt = { query: async (s: string) => { sql.push(s); if (s.startsWith('SELECT')) throw new Error('weg'); return { rows: [] }; } };
    const fehler = console.error; console.error = () => {};
    try {
      expect(await beobachteUebergang(kaputt, { kennung: 'v-1', von: 'offen', nach: 'erledigt', akteur: 'owner', quelle: 'test', inTransaktion: true })).toBeNull();
    } finally { console.error = fehler; }
    expect(sql[0]).toMatch(/^SAVEPOINT/);
    expect(sql.at(-1)).toMatch(/^ROLLBACK TO SAVEPOINT/);
  });
  test('gleicher Status: nichts zu beobachten, keine Abfrage', async () => {
    let n = 0;
    expect(await beobachteUebergang({ query: async () => { n++; return { rows: [] }; } }, { kennung: 'v-1', von: 'offen', nach: 'offen', akteur: 'owner', quelle: 'test' })).toBeNull();
    expect(n).toBe(0);
  });
});

// ── Mit Test-Datenbank ─────────────────────────────────────────────────────────

let cleanup: () => Promise<void>;
let akte: typeof import('../akte.js');
let sp: typeof import('../speicher.js');
let db: typeof import('../../../shared/db/index.js');
const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-uebergang-'));
const u = { zustand: path.join(wurzel, 'zustand'), inboxDir: path.join(wurzel, 'inbox'), jetzt: new Date('2026-12-14T10:00:00Z'), kalender: null };
const repo = path.join(import.meta.dir, '../../../..');
const migration = (rel: string) => fs.readFileSync(path.join(repo, 'src', rel), 'utf-8');
const vorgang = (kennung: string, kurz: string, extra: Record<string, unknown> = {}): any => ({
  kennung, kurz, titel: `Titel ${kurz}`, objekt: null, mandant: 'privat', status: 'offen',
  erstellt: '2026-11-30T08:00:00.000Z', aktualisiert: '2026-12-09T08:00:00.000Z', frist: '2026-12-22',
  vorschlag: 'd', naechsterSchritt: 'Frist 22.12. anlegen', begruendung: 'Test', elemente: [], ...extra,
});
const protokoll = async (kennung: string) =>
  (await db.query(`SELECT daten FROM sek_ereignisse WHERE vorgang = $1 AND akteur = 'uebergaenge' ORDER BY id`, [kennung])).rows.map((r: any) => r.daten);

beforeAll(async () => {
  const setup = await setupTestDb();
  cleanup = setup.cleanup;
  const p = new pg.Pool({ connectionString: process.env.POSTGRES_URL });
  await p.query(migration('shared/migrations/001_core_tables.sql'));
  await p.query(migration('modules/assets/migrations/V023__assets_foundation.sql').match(/CREATE TABLE IF NOT EXISTS approval_tokens \([\s\S]*?\);/)![0]);
  await p.end();
  process.env.SEKRETARIAT_SPEICHER = 'db';
  akte = await import('../akte.js');
  sp = await import('../speicher.js');
  db = await import('../../../shared/db/index.js');
  await sp.schreibeAlles(db as any, { vorgaenge: [vorgang('v-0000001a', 'Privat-Beobachtet'), vorgang('v-0000001b', 'Privat-Aktenpruefung'), vorgang('v-0000002a', 'Privat-Verbindlich14'), vorgang('v-0000002b', 'Privat-Zahlung14'), vorgang('v-0000006a', 'Privat-Erledigt-Owner', { status: 'erledigt' }), vorgang('v-0000007a', 'Privat-Alt-Ruhend', { status: 'ruhend' }), vorgang('v-0000007b', 'Privat-Alt-Wartet', { status: 'wartet', wartetAuf: 'Owner' }), vorgang('v-0000007c', 'Privat-Alt-Offen', { status: 'ruhend' }), vorgang('v-0000004a', 'Privat-Erledigt-Vorrang', { status: 'erledigt' }), vorgang('v-0000004b', 'Privat-Freigegeben-Post', { status: 'freigegeben' }), vorgang('v-0000004c', 'Privat-Erledigt-Nachholen', { status: 'erledigt' }), vorgang('v-0000003a', 'Privat-Ruhend9', { status: 'ruhend', ruhen: { bedingung: 'x', wiedervorlage: '2027-01-10' } }), vorgang('v-0000008a', 'Privat-Wartet-Verlassen', { status: 'wartet', wartetAuf: 'Eingang 237,51 €', warten: { worauf: 'Eingang 237,51 €', termin: '2099-01-10', seit: '2026-12-14T18:00:00Z', betrag: 237.51, worte: [], quelle: 'owner' } })], elemente: {} } as any);
}, 60000);
afterAll(async () => { delete process.env.SEKRETARIAT_SPEICHER; await db?.closePool?.(); await cleanup?.(); fs.rmSync(wurzel, { recursive: true, force: true }); });

describe('Beobachtung im Betrieb (Test-DB)', () => {
  test('Owner: Wartet… und Wieder öffnen werden als erlaubte Übergänge vermerkt', async () => {
    await akte.ereignis('Privat-Beobachtet', { art: 'wartet', text: 'Antwort Hausverwaltung zur Kaution', datum: '2027-01-10' }, 'dashboard:biko', u);
    await akte.ereignis('Privat-Beobachtet', { art: 'aufwecken' }, 'dashboard:biko', u);
    const p = await protokoll('v-0000001a');
    expect(p.map((x: any) => `${x.von}>${x.nach}:${x.akteur}:${x.erlaubt}`)).toEqual(['offen>wartet:owner:true', 'wartet>offen:owner:true']);
    expect(p[0].quelle).toBe('akte.ereignis:wartet');
  });

  test('aendereVorgang mit Akteur aktenpruefung → erledigt: Regelverstoß vermerkt, Änderung trotzdem geschrieben (nur Beobachtung)', async () => {
    await sp.aendereVorgang(u.zustand, 'v-0000001b', (x) => { x.status = 'erledigt'; }, { akteur: 'aktenpruefung', quelle: 'test' });
    const p = await protokoll('v-0000001b');
    expect(p).toHaveLength(1);
    expect(p[0].erlaubt).toBe(false);
    expect(p[0].verstoesse[0]).toMatch(/aktenpruefung darf offen → erledigt nicht/);
    const { rows } = await db.query(`SELECT status FROM sek_vorgaenge WHERE id = 'v-0000001b'`);
    expect(rows[0].status).toBe('erledigt');
  });

  test('sichereStand: Neuanlage durch den Stundenlauf ist neu → offen', async () => {
    const s = await sp.ladeStand(u.zustand);
    s.vorgaenge.push(vorgang('v-0000001c', 'Privat-Neu'));
    await sp.sichereStand(u.zustand, s, { akteur: 'stundenlauf', quelle: 'test' });
    expect((await protokoll('v-0000001c')).map((x: any) => `${x.von}>${x.nach}:${x.erlaubt}`)).toEqual(['neu>offen:true']);
  });

  test('Verlauf des Owners zeigt das Prüfprotokoll nicht', async () => {
    const d: any = await akte.detail('Privat-Beobachtet');
    expect(d.zeitleiste.some((z: any) => z.akteur === 'uebergaenge')).toBe(false);
    expect(d.zeitleiste.some((z: any) => z.art === 'statuswechsel')).toBe(true);
  });
});

describe('Stufe 2 verbindlich: Schreiber 14 (anwenden)', () => {
  test('Aktenprüfung schließt nicht: Status bleibt offen, Abschluss wird Vorschlag, Protokoll „abgewiesen“', async () => {
    const { anwenden } = await import('../zahlungsabgleich.js');
    const v = (await sp.ladeStand(u.zustand)).vorgaenge.find((x) => x.kennung === 'v-0000002a')!;
    await anwenden(u.zustand, v, { naechsterSchritt: 'Nichts mehr zu tun.', kurzfassung: 'erledigt' }, true, 'Aktenprüfung: Test', () => {}, '2026-12-14T12:00:00.000Z', 'aktenpruefung');
    const { rows } = await db.query(`SELECT status, daten FROM sek_vorgaenge WHERE id = 'v-0000002a'`);
    expect(rows[0].status).toBe('offen');
    expect(rows[0].daten.naechsterSchritt).toMatch(/^Abschluss vorgeschlagen – bitte „Erledigt“ bestätigen\. Nichts mehr zu tun\./);
    const p = await protokoll('v-0000002a');
    expect(p.map((x: any) => x.modus)).toEqual(['abgewiesen']);
    const e = (await db.query(`SELECT art, text FROM sek_ereignisse WHERE vorgang = 'v-0000002a' AND akteur = 'sekretariat'`)).rows;
    expect(e).toHaveLength(1);
    expect(e[0].art).toBe('vermerk');
    expect(e[0].text).toMatch(/Abschluss als Vorschlag/);
  });

  test('Zahlungsabgleich schließt weiter (erlaubt, Modus verbindlich)', async () => {
    const { anwenden } = await import('../zahlungsabgleich.js');
    const v = (await sp.ladeStand(u.zustand)).vorgaenge.find((x) => x.kennung === 'v-0000002b')!;
    await anwenden(u.zustand, v, { naechsterSchritt: 'Nichts mehr zu tun.', kurzfassung: 'bezahlt' }, true, 'Zahlung gesehen: Test', () => {}, '2026-12-14T12:00:00.000Z');
    const { rows } = await db.query(`SELECT status FROM sek_vorgaenge WHERE id = 'v-0000002b'`);
    expect(rows[0].status).toBe('erledigt');
    expect((await protokoll('v-0000002b')).map((x: any) => `${x.modus}:${x.erlaubt}`)).toEqual(['verbindlich:true']);
  });
});

describe('Stufe 2 verbindlich: Schreiber 9 (cc-Report)', () => {
  test('Report-ok will ruhend → erledigt: abgewiesen, Status bleibt, Vermerk am Vorgang', async () => {
    const { statusDurchReport } = await import('../rueckmeldung.js');
    const c = await db.getClient();
    try {
      await c.query('BEGIN');
      const v = (await c.query(`SELECT daten FROM sek_vorgaenge WHERE id = 'v-0000003a' FOR UPDATE`)).rows[0].daten;
      v.status = 'erledigt';
      expect(await statusDurchReport(c as any, 'v-0000003a', v, 'ruhend', 'rueckmeldung.report-ok', '2026-12-14T12:00:00.000Z', null)).toBe(false);
      await c.query('COMMIT');
    } finally { c.release(); }
    expect((await db.query(`SELECT status FROM sek_vorgaenge WHERE id = 'v-0000003a'`)).rows[0].status).toBe('ruhend');
    expect((await protokoll('v-0000003a')).map((x: any) => x.modus)).toEqual(['abgewiesen']);
    const t = (await db.query(`SELECT text FROM sek_ereignisse WHERE vorgang = 'v-0000003a' AND akteur = 'sekretariat'`)).rows[0].text;
    expect(t).toMatch(/cc-Report wollte ruhend → erledigt; nicht übernommen/);
  });
});

describe('Stufe 2 verbindlich: Schreiber 1–6 (Stundenlauf) und Nachholen', () => {
  const vor = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  test('Vorrang: neue Post 23 h nach Owner-Abschluss bleibt erledigt, Wecken wird zurückgestellt; Nachholen wartet', async () => {
    await db.query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ('v-0000004a','statuswechsel','dashboard','biko','Erledigt','{}'::jsonb,$1)`, [vor(23)]);
    await sp.aendereVorgang(u.zustand, 'v-0000004a', (x) => { x.status = 'offen'; x.wiedereroeffnet = { zeit: vor(0), element: 'e-1', vorherVerweis: null }; }, { akteur: 'stundenlauf', quelle: 'lauf' });
    const d = (await db.query(`SELECT status, daten FROM sek_vorgaenge WHERE id = 'v-0000004a'`)).rows[0];
    expect(d.status).toBe('erledigt');
    expect(d.daten.zurueckgestellt?.nach).toBe('offen');
    const { zurueckgestellteNachholen } = await import('../zurueckgestellt.js');
    const r = await zurueckgestellteNachholen({ zustand: u.zustand });
    expect(r.nachgeholt).toEqual([]);
    expect(r.offen).toBe(1);   // Sperre noch aktiv, Merker bleibt
    expect((await db.query(`SELECT daten FROM sek_vorgaenge WHERE id = 'v-0000004a'`)).rows[0].daten.zurueckgestellt?.nach).toBe('offen');
  });

  test('Sperre abgelaufen (Owner vor 25 h): Wecken nachgeholt, Merker weg', async () => {
    await db.query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ('v-0000004c','statuswechsel','dashboard','biko','Erledigt','{}'::jsonb,$1)`, [vor(25)]);
    await sp.aendereVorgang(u.zustand, 'v-0000004c', (x) => { x.zurueckgestellt = { nach: 'offen', zeit: vor(1), quelle: 'lauf', akteur: 'stundenlauf', grund: 'Neue Post' }; }, { akteur: 'stundenlauf', quelle: 'lauf' });
    const { zurueckgestellteNachholen } = await import('../zurueckgestellt.js');
    expect((await zurueckgestellteNachholen({ zustand: u.zustand })).nachgeholt).toEqual(['v-0000004c']);
    const d = (await db.query(`SELECT status, daten FROM sek_vorgaenge WHERE id = 'v-0000004c'`)).rows[0];
    expect(d.status).toBe('offen');
    expect(d.daten.zurueckgestellt).toBeUndefined();
    expect(d.daten.geweckt.grund).toBe('Neue Post (nachgeholt nach Owner-Sperre)');
  });

  test('Owner entscheidet nach dem Zurückstellen: Merker verworfen, Status bleibt', async () => {
    await new Promise((r) => setTimeout(r, 5));
    await db.query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ('v-0000004a','vermerk','dashboard','biko','gesehen','{}'::jsonb,now())`);
    const { zurueckgestellteNachholen } = await import('../zurueckgestellt.js');
    expect((await zurueckgestellteNachholen({ zustand: u.zustand })).verworfen).toEqual(['v-0000004a']);
    const d = (await db.query(`SELECT status, daten FROM sek_vorgaenge WHERE id = 'v-0000004a'`)).rows[0];
    expect(d.status).toBe('erledigt');
    expect(d.daten.zurueckgestellt).toBeUndefined();
  });

  test('Stundenlauf darf freigegeben → offen nicht: abgewiesen', async () => {
    await sp.aendereVorgang(u.zustand, 'v-0000004b', (x) => { x.status = 'offen'; }, { akteur: 'stundenlauf', quelle: 'lauf' });
    expect((await db.query(`SELECT status FROM sek_vorgaenge WHERE id = 'v-0000004b'`)).rows[0].status).toBe('freigegeben');
    expect((await protokoll('v-0000004b')).map((x: any) => x.modus)).toEqual(['abgewiesen']);
  });
});

describe('Stufe 2 verbindlich: Schreiber 10–13', () => {
  test('antwortTermin: künftige Frist, sonst Mail + 14 Tage, frühestens morgen', async () => {
    const { antwortTermin } = await import('../gesendet.js');
    expect(antwortTermin('2026-12-10T09:00:00Z', '2026-12-20', '2026-12-14T10:00:00Z')).toBe('2026-12-20');
    expect(antwortTermin('2026-12-10T09:00:00Z', '2026-12-01', '2026-12-14T10:00:00Z')).toBe('2026-12-24');
    expect(antwortTermin('2026-11-01T09:00:00Z', null, '2026-12-14T10:00:00Z')).toBe('2026-12-15');
  });
  test('warten.wecken, warten.lastschrift, ruhen.wecken, gesendet sind verbindlich', async () => {
    const { istVerbindlich } = await import('../uebergaenge.js');
    for (const q of ['gesendet', 'warten.wecken', 'warten.lastschrift', 'ruhen.wecken', 'lauf.nachholen', 'rueckmeldung.report-ok']) expect(istVerbindlich(q)).toBe(true);
    expect(istVerbindlich('sekretariat-korrektur')).toBe(true);
    expect(istVerbindlich('test')).toBe(false);
  });
  test('ruhen.wecken unter Vorrang: bleibt ruhend, Merker gesetzt', async () => {
    await sp.schreibeAlles(db as any, { vorgaenge: [...(await sp.ladeStand(u.zustand)).vorgaenge,
      vorgang('v-0000005a', 'Privat-Ruhend-Vorrang', { status: 'ruhend', ruhen: { bedingung: 'Brief', wiedervorlage: '2026-12-01', seit: '2026-11-01T00:00:00Z' } })], elemente: {} } as any);
    await db.query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ('v-0000005a','vermerk','dashboard','biko','Ruhen','{}'::jsonb,now())`);
    let abgewiesen = false;
    await sp.aendereVorgang(u.zustand, 'v-0000005a', (x) => { x.status = 'offen'; x.geweckt = { zeit: 'z', grund: 'Wiedervorlage 2026-12-01 erreicht', bedingung: 'Brief' }; delete x.ruhen; },
      { akteur: 'stundenlauf', quelle: 'ruhen.wecken', beiAbweisung: () => { abgewiesen = true; } });
    expect(abgewiesen).toBe(true);
    const d = (await db.query(`SELECT status, daten FROM sek_vorgaenge WHERE id = 'v-0000005a'`)).rows[0];
    expect(d.status).toBe('ruhend');
    expect(d.daten.ruhen?.bedingung).toBe('Brief');
    expect(d.daten.zurueckgestellt?.nach).toBe('offen');
  });
});

describe('Stufe 2 verbindlich: Schreiber 7/8 (Dashboard)', () => {
  test('Knöpfe aus der Tabelle: erledigt nur „Wieder öffnen“, offen alles außer Wieder öffnen', async () => {
    const { erlaubteOwnerAktionen } = await import('../uebergaenge.js');
    expect(erlaubteOwnerAktionen('erledigt')).toEqual({ wartet: false, ruhend: false, erledigt: false, aufwecken: true, freigeben: false });
    expect(erlaubteOwnerAktionen('offen')).toEqual({ wartet: true, ruhend: true, erledigt: true, aufwecken: false, freigeben: true });
    expect(erlaubteOwnerAktionen('ruhend').freigeben).toBe(false);
  });
  test('Owner: erledigt → ruhend wird mit 409 abgewiesen, Status bleibt, Protokoll „abgewiesen“', async () => {
    let fehler: any = null;
    try { await akte.ereignis('Privat-Erledigt-Owner', { art: 'ruhend', text: 'Brief vom Amt abwarten', datum: '2027-02-01' }, 'dashboard:biko', u); }
    catch (e) { fehler = e; }
    expect(fehler?.status ?? fehler?.code).toBeDefined();
    expect(String(fehler?.message)).toMatch(/nicht zulässig/);
    expect((await db.query(`SELECT status FROM sek_vorgaenge WHERE id = 'v-0000006a'`)).rows[0].status).toBe('erledigt');
    expect((await protokoll('v-0000006a')).map((x: any) => x.modus)).toEqual(['abgewiesen']);
    const d: any = await akte.detail('Privat-Erledigt-Owner');
    expect(d.aktionen.aufwecken).toBe(true);
    expect(d.aktionen.ruhend).toBe(false);
  });
});

describe('Stufe 2 verbindlich: Schreiber 15 (Korrektur)', () => {
  test('Korrektur auf wartet ohne Termin: Termin abgeleitet (Frist bzw. +14 Tage)', async () => {
    const { wendeAn } = await import('../korrektur.js');
    const { ergaenzeKorrekturStatus } = await import('../uebergaenge.js');
    const vs: any[] = [{ kennung: 'v-k1', kurz: 'K1', status: 'offen', frist: '2026-12-01' }, { kennung: 'v-k2', kurz: 'K2', status: 'offen', frist: '2027-01-05' }];
    wendeAn(vs, { aenderung: { vorgang: 'v-k1', status: 'wartet', wartetAuf: 'Rechnung Big-LinX' } } as any, '2026-12-14T17:00:00.000Z');
    wendeAn(vs, { aenderung: { vorgang: 'v-k2', status: 'wartet' } } as any, '2026-12-14T17:00:00.000Z');
    for (const v of vs) ergaenzeKorrekturStatus(v, 'wartet', '2026-12-14T17:00:00.000Z');
    expect(vs[0].warten).toMatchObject({ worauf: 'Rechnung Big-LinX', termin: '2026-12-28' });
    expect(vs[1].warten.termin).toBe('2027-01-05');
    const { pruefeUebergang } = await import('../uebergaenge.js');
    expect(pruefeUebergang({ von: 'offen', nach: 'wartet', akteur: 'korrektur', v: vs[0] }).erlaubt).toBe(true);
  });
});

describe('Stufe 2 Nachtrag 15.12.2026: Bereinigungsskript verbindlich', () => {
  /* Befund: vorgaenge-bereinigen.ts lief als Akteur „skript“ nur beobachtet an der Tabelle vorbei (11 Regelverstöße,
     3 × wartet ohne Termin). Jetzt Akteur cc, Quelle verbindlich, wartet mit abgeleitetem Termin. */
  test('Quelle vorgaenge-bereinigen ist verbindlich', async () => {
    const { istVerbindlich } = await import('../uebergaenge.js');
    expect(istVerbindlich('vorgaenge-bereinigen')).toBe(true);
  });
  test('cc: offen → wartet mit abgeleitetem Termin erlaubt, ohne Termin nicht; wartet → offen abgewiesen', async () => {
    const { ergaenzeKorrekturStatus } = await import('../uebergaenge.js');
    const v: any = { kennung: 'v-b1', status: 'offen', wartetAuf: 'Antwort energiekonzept', frist: null };
    expect(pruefeUebergang({ von: 'offen', nach: 'wartet', akteur: 'cc', v: { ...v } }).erlaubt).toBe(false);
    ergaenzeKorrekturStatus(v, 'wartet', '2026-12-15T07:00:00.000Z');
    expect(v.warten).toMatchObject({ worauf: 'Antwort energiekonzept', termin: '2026-12-29' });
    expect(pruefeUebergang({ von: 'offen', nach: 'wartet', akteur: 'cc', v }).erlaubt).toBe(true);
    expect(pruefeUebergang({ von: 'wartet', nach: 'offen', akteur: 'cc', v: {} as any }).erlaubt).toBe(false);
    expect(pruefeUebergang({ von: 'offen', nach: 'erledigt', akteur: 'cc', v: {} as any }).erlaubt).toBe(true);
  });
  test('sichereStand mit Quelle vorgaenge-bereinigen weist cc wartet → offen ab', async () => {
    const s: any = await sp.ladeStand(u.zustand);
    const v = s.vorgaenge.find((x: any) => x.kennung === 'v-0000007b');
    v.warten = { worauf: 'Owner', termin: '2026-12-20', seit: '2026-12-10T00:00:00Z', betrag: null, worte: [], quelle: 'cc' };
    await sp.sichereStand(u.zustand, s, { akteur: 'owner', quelle: 'test' });
    const s2: any = await sp.ladeStand(u.zustand);
    s2.vorgaenge.find((x: any) => x.kennung === 'v-0000007b').status = 'offen';
    const r = await sp.sichereStand(u.zustand, s2, { akteur: 'cc', quelle: 'vorgaenge-bereinigen' });
    expect(r.abgewiesen).toContain('v-0000007b');
    expect((await sp.ladeStand(u.zustand)).vorgaenge.find((x: any) => x.kennung === 'v-0000007b')!.status).toBe('wartet');
    /* Fixture für Stufe 4 (wartet ohne Termin) wiederherstellen. */
    const s3: any = await sp.ladeStand(u.zustand);
    delete s3.vorgaenge.find((x: any) => x.kennung === 'v-0000007b').warten;
    await sp.sichereStand(u.zustand, s3, { akteur: 'owner', quelle: 'test' });
  });
});

describe('Stufe 3: Anzeigeregel', () => {
  test('Schrittzustände statt Vorgangsstatus', () => {
    expect(akte.anzeigeVon('offen', { art: 'freigabe', status: 'offen' })).toBe('Wartet auf Ihre Freigabe');
    expect(akte.anzeigeVon('offen', { art: 'freigabe', status: 'pruefen' })).toBe('Ergebnis prüfen');
    expect(akte.anzeigeVon('wartet', { art: 'freigabe', status: 'pruefen' }, true)).toBe('wartet');   // zeigt sich nach dem Wecken wieder
    expect(akte.anzeigeVon('wartet', { art: 'freigabe', status: 'pruefen' }, false)).toBe('Ergebnis prüfen');
    expect(akte.anzeigeVon('offen', { art: 'aufgabe', status: 'offen' })).toBe('Entwurf erstellt – bitte senden');
    expect(akte.anzeigeVon('offen', { art: 'rueckfrage', status: 'offen' })).toBe('Was stattdessen?');
    expect(akte.anzeigeVon('freigegeben', { art: 'freigabe', status: 'uebergeben' })).toBe('cc arbeitet');
    expect(akte.anzeigeVon('offen', null)).toBe('offen');
  });
});

describe('Stufe 4: Altbestand ohne Ausgang', () => {
  test('ohneAusgang findet ruhend ohne Bedingung und wartet ohne Termin; Entscheidung trocken schreibt nichts, dann angewendet', async () => {
    const ab = await import('../altbestand.js');
    const vorher = (await ab.ohneAusgang()).map((x) => x.id);
    expect(vorher).toEqual(expect.arrayContaining(['v-0000007a', 'v-0000007b', 'v-0000007c']));
    const liste: any[] = [
      { id: 'v-0000007a', art: 'ruhend', bedingung: 'neue Post oder Zahlung zum Vorgang', wiedervorlage: '2099-01-13' },
      { id: 'v-0000007b', art: 'wartet', worauf: 'Antwort der Gegenseite', termin: '2099-01-10' },
      { id: 'v-0000007c', art: 'offen', grund: 'Frist erreicht' },
      { id: 'v-0000001a', art: 'erledigt' },   // hat einen Ausgang → übersprungen
    ];
    const t = await ab.wendeEntscheidungAn(u.zustand, liste, { trocken: true });
    expect(t.angewendet).toEqual(['v-0000007a', 'v-0000007b', 'v-0000007c']);
    expect(t.uebersprungen.map((x) => x.id)).toEqual(['v-0000001a']);
    expect((await db.query(`SELECT status FROM sek_vorgaenge WHERE id = 'v-0000007c'`)).rows[0].status).toBe('ruhend');
    const r = await ab.wendeEntscheidungAn(u.zustand, liste, { trocken: false });
    expect(r.angewendet).toEqual(['v-0000007a', 'v-0000007b', 'v-0000007c']);
    const st = Object.fromEntries((await db.query(`SELECT id, status, daten FROM sek_vorgaenge WHERE id LIKE 'v-0000007%'`)).rows.map((x: any) => [x.id, x]));
    expect(st['v-0000007a'].daten.ruhen.wiedervorlage).toBe('2099-01-13');
    expect(st['v-0000007b'].daten.warten.termin).toBe('2099-01-10');
    expect(st['v-0000007c'].status).toBe('offen');
    expect((await ab.ohneAusgang()).map((x) => x.id)).not.toEqual(expect.arrayContaining(['v-0000007a']));
  });
});

describe('Stufe 4: Prüfung „ohne Ausgang“', () => {
  test('erst scharf nach der Entscheidung; eigener Report mit Kopfblock, sonst Abschnitt', async () => {
    const { ausgangAbschnitt } = await import('../altbestand.js');
    const l = [{ id: 'v-1', kurz: 'K1', status: 'ruhend' as const }];
    expect(ausgangAbschnitt(l, false, '2026-12-15')).toBeNull();
    expect(ausgangAbschnitt([], true, '2026-12-15')).toBeNull();
    expect(ausgangAbschnitt(l, true, '2026-12-15')!.startsWith('---\ntitel: Aktenprüfung 15.12.2026 – 1 ohne Ausgang')).toBe(true);
    expect(ausgangAbschnitt(l, true)!.startsWith('## Vorgänge ohne Ausgang')).toBe(true);
  });
});

describe('Fix c (15.12.2026): Wartedaten beim Verlassen von „wartet“', () => {
  test('aendereVorgang wartet → offen ohne eigenes Aufräumen: warten und wartetAuf sind in der Datenbank weg', async () => {
    await sp.aendereVorgang(u.zustand, 'v-0000008a', (x) => { x.status = 'offen'; }, { akteur: 'owner', quelle: 'test' });
    const { rows } = await db.query(`SELECT status, daten FROM sek_vorgaenge WHERE id = 'v-0000008a'`);
    expect(rows[0].status).toBe('offen');
    expect(rows[0].daten.warten).toBeUndefined();
    expect(rows[0].daten.wartetAuf).toBeUndefined();
  });
});
