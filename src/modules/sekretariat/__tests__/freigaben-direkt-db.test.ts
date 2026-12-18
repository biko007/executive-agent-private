/**
 * Freigaben direkt (Owner-Freigabe 17.12.2026 19:32) gegen eine frische Test-Datenbank (C1).
 *
 * Belegt die fünf Bedingungen am Schreibweg akte.freigeben:
 *   1. gleiche Prüfungen — fehlt etwas (P05, Frist), geht die Freigabe wie bisher an cc, Grund im Verlauf
 *   2. gleicher Schreibweg — dieselbe Transaktion, Übergangstabelle (Vermerk „akte.freigeben:direkt“, erlaubt)
 *   3. gleiche Spuren — Ereignisse „freigabe“ + „abschluss“ mit Kanal Dashboard/Telegram und Owner-Akteur, Audit
 *   4. Index sofort — der Index-Haken der Umgebung wird mit der Kennung aufgerufen
 *   + keine Inbox-Datei, kein Report; „Wieder öffnen“ holt den Vorgang zurück
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { setupTestDb } from './test-db-setup.js';

let cleanup: () => Promise<void>;
let akte: typeof import('../akte.js');
let sp: typeof import('../speicher.js');
let db: typeof import('../../../shared/db/index.js');
const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-direkt-'));
const indexAufrufe: string[] = [];
const u = {
  zustand: path.join(wurzel, 'zustand'), inboxDir: path.join(wurzel, 'inbox'), jetzt: new Date('2026-12-18T09:00:00Z'),
  index: async (k: string) => { indexAufrufe.push(k); return 'Suchvektor sofort nachgeführt'; },
};
const owner = { sessionId: 'sitzung-d', actor: 'dashboard:biko' };
const telegram = { sessionId: 'telegram:hd:lauf-1', actor: 'owner' };

const vorgang = (kennung: string, kurz: string, extra: Record<string, unknown> = {}): any => ({
  kennung, kurz, titel: `Titel ${kurz}`, objekt: 'MG24', status: 'offen',
  erstellt: '2026-11-01T08:00:00.000Z', aktualisiert: '2026-12-10T08:00:00.000Z', frist: null,
  vorschlag: 'a', naechsterSchritt: 'Beleg ablegen und buchen', begruendung: 'Test', elemente: [`e-${kennung}`], absender: 'B',
  buchung: { status: 'gebucht', text: 'privat, Abo, 8,99 €', zeit: '2026-12-01T00:00:00Z', betrag: 8.99 },
  zahlung: { umsatz: 1, datum: '2026-12-01', betrag: -8.99, gegenueber: 'RTL', konto: 'VR …0028', gesehen: '2026-12-02T00:00:00Z' },
  zahlungsplan: { art: 'lastschrift', betrag: 8.99, sicher: true },
  ...extra,
});
const element = (kennung: string, vorgangK: string): any => ({
  kennung, typ: 'mail', quelle: 'm365', datum: '2026-11-25T08:00:00.000Z', titel: 'Rechnung', von: 'a@b.de',
  status: 'vorschlag', kette: {}, netz: [], vorgang: vorgangK, begruendung: 'x', beleg: 'id',
  bewertung: { art: 'rechnung', vorschlag: 'a', naechsterSchritt: 'x', fakten: { betraege: [{ betrag: 8.99, bezeichnung: 'R' }], nummern: [], fristen: [], zaehlerstaende: [] } },
});
const ERLEDIGT = 'Erledigt: RTL+ Oktober und November 2026 (je 8,99 €) abgelegt und privat gebucht; Abbuchungen auf …0028 belegt.';
const auftraege = () => (fs.existsSync(u.inboxDir) ? fs.readdirSync(u.inboxDir).filter((f) => f.endsWith('.txt')) : []);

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
  const vs = [
    vorgang('v-0000d001', 'RTL-Abo', { naechsterSchritt: ERLEDIGT }),
    vorgang('v-0000d002', 'S28-Bescheinigung', { vorschlag: 'd', buchung: undefined, zahlung: undefined, zahlungsplan: { art: 'keine', betrag: null, sicher: true },
      naechsterSchritt: 'Abschluss vorgeschlagen – bitte „Erledigt“ bestätigen. Nichts mehr zu tun: Bescheinigung ist abgelegt. Keine Antwort nötig.' }),
    vorgang('v-0000d003', 'Abo-ohne-Zahlung', { naechsterSchritt: ERLEDIGT, zahlung: undefined }),
    vorgang('v-0000d004', 'Abo-mit-Frist', { naechsterSchritt: ERLEDIGT, fristen: [{ termin: '2027-07-02', was: 'Kündigung spätestens' }] }),
    vorgang('v-0000d005', 'Beleg-Arbeit', { naechsterSchritt: 'Beleg ablegen und buchen: privat, Abo, 8,99 €' }),
    vorgang('v-0000d006', 'Telegram-Abo', { naechsterSchritt: ERLEDIGT }),
  ];
  await sp.schreibeAlles(db as any, { vorgaenge: vs, elemente: Object.fromEntries(vs.map((v: any) => [`e-${v.kennung}`, element(`e-${v.kennung}`, v.kennung)])) });
  await akte.stelleSchritteSicher();
});

afterAll(async () => {
  delete process.env.SEKRETARIAT_SPEICHER;
  fs.rmSync(wurzel, { recursive: true, force: true });
  if (cleanup) await cleanup();
});

async function offenerSchritt(kennung: string): Promise<number> {
  const d = await akte.detail(kennung);
  return d!.schritte.find((s: any) => s.status === 'offen' && s.art === 'freigabe')!.id;
}
async function ereignisse(kennung: string) {
  return (await db.query(`SELECT art, kanal, akteur, text, daten FROM sek_ereignisse WHERE vorgang = $1 ORDER BY id`, [kennung])).rows;
}

describe('Freigaben direkt: einfacher Schritt wird sofort erledigt', () => {
  test('Ergebnissatz „Erledigt: …“, alles belegt → erledigt ohne Inbox-Datei; Spuren, Übergangstabelle, Audit, Index', async () => {
    const id = await offenerSchritt('RTL-Abo');
    const v = await akte.vorschau('RTL-Abo', id, owner);
    expect(v.direkt).toMatchObject({ moeglich: true, regel: 'ergebnis-ohne-rest', fehlt: [] });
    const r: any = await akte.freigeben('RTL-Abo', id, v.token, v.body, owner, u);
    expect(r).toMatchObject({ ok: true, direkt: true, status: 'erledigt', regel: 'ergebnis-ohne-rest', index: 'Suchvektor sofort nachgeführt' });
    expect(auftraege()).toEqual([]);
    expect(indexAufrufe).toEqual(['v-0000d001']);

    const d = await akte.detail('RTL-Abo');
    expect(d!.vorgang.status).toBe('erledigt');
    expect(d!.vorgang.verweis).toBe('Freigabe Dashboard 2026-12-18 (direkt): Schritt ist schon erledigt, kein offener Punkt');
    expect(d!.schritte.find((s: any) => s.id === id).status).toBe('erledigt');

    const e = await ereignisse('v-0000d001');
    const freigabe = e.find((x: any) => x.art === 'freigabe');
    expect(freigabe).toMatchObject({ kanal: 'dashboard', akteur: 'dashboard:biko' });
    expect(freigabe.text).toContain('direkt erledigt, ohne cc');
    expect(freigabe.daten.direkt.pruefungen).toContain('P05 Zahlpflicht bis belegt');
    const abschluss = e.find((x: any) => x.art === 'abschluss');
    expect(abschluss).toMatchObject({ kanal: 'dashboard', akteur: 'dashboard:biko' });
    expect(abschluss.daten).toMatchObject({ direkt: true, von: 'offen', nach: 'erledigt' });
    expect(e.some((x: any) => x.art === 'uebergabe')).toBe(false);
    const pruef = e.find((x: any) => x.akteur === 'uebergaenge');
    expect(pruef.daten).toMatchObject({ von: 'offen', nach: 'erledigt', akteur: 'owner', quelle: 'akte.freigeben:direkt', erlaubt: true });

    const { rows: audit } = await db.query(`SELECT actor, action, after_jsonb, source FROM audit_log WHERE entity_id = 'v-0000d001' ORDER BY id`);
    expect(audit.at(-1)).toMatchObject({ actor: 'dashboard:biko', action: 'vorgang.freigabe' });
    expect(audit.at(-1).source).toBe('dashboard');
    expect(audit.at(-1).after_jsonb).toMatchObject({ direkt: true, status: 'erledigt' });

    /* „Wieder öffnen“ (bestehender Knopf, Ereignis aufwecken) holt ihn zurück. */
    const w = await akte.ereignis('RTL-Abo', { art: 'aufwecken', kanal: 'dashboard' }, 'dashboard:biko', u);
    expect(w.status).toBe('offen');
  });

  test('Abschlussvorschlag der Schlussregel (Art d, „Keine Antwort nötig“) → erledigt', async () => {
    const id = await offenerSchritt('S28-Bescheinigung');
    const v = await akte.vorschau('S28-Bescheinigung', id, owner);
    const r: any = await akte.freigeben('S28-Bescheinigung', id, v.token, v.body, owner, u);
    expect(r).toMatchObject({ direkt: true, regel: 'abschluss-vorschlag' });
    expect((await akte.detail('S28-Bescheinigung'))!.vorgang.status).toBe('erledigt');
    expect(auftraege()).toEqual([]);
  });

  test('aus Telegram: Kanal telegram in Verlauf und Audit', async () => {
    const id = await offenerSchritt('Telegram-Abo');
    const v = await akte.vorschau('Telegram-Abo', id, telegram);
    const r: any = await akte.freigeben('Telegram-Abo', id, v.token, v.body, telegram, u);
    expect(r.direkt).toBe(true);
    const e = await ereignisse('v-0000d006');
    expect(e.filter((x: any) => ['freigabe', 'abschluss'].includes(x.art)).map((x: any) => x.kanal)).toEqual(['telegram', 'telegram']);
    expect((await akte.detail('Telegram-Abo'))!.vorgang.verweis).toContain('Freigabe Telegram');
  });
});

describe('Freigaben direkt: fehlt etwas, bekommt cc den Auftrag wie bisher', () => {
  test('P05: Lastschrift ohne Bankumsatz → Auftrag an cc, Grund in Vorschau und Verlauf', async () => {
    const id = await offenerSchritt('Abo-ohne-Zahlung');
    const v = await akte.vorschau('Abo-ohne-Zahlung', id, owner);
    expect(v.direkt.moeglich).toBe(false);
    expect(v.direkt.fehlt.join()).toContain('Zahlung nicht belegt');
    const r: any = await akte.freigeben('Abo-ohne-Zahlung', id, v.token, v.body, owner, u);
    expect(r.direkt).toBeUndefined();
    expect(r.direktFehlt.join()).toContain('Zahlung nicht belegt');
    expect(auftraege()).toEqual([r.datei]);
    expect((await akte.detail('Abo-ohne-Zahlung'))!.vorgang.status).toBe('freigegeben');
    const freigabe = (await ereignisse('v-0000d003')).find((x: any) => x.art === 'freigabe');
    expect(freigabe.text).toMatch(/an cc statt direkt, es fehlt: .*Zahlung nicht belegt/);
    fs.unlinkSync(path.join(u.inboxDir, r.datei));
  });

  test('offene Frist → nicht still schließen, an cc', async () => {
    const id = await offenerSchritt('Abo-mit-Frist');
    const v = await akte.vorschau('Abo-mit-Frist', id, owner);
    expect(v.direkt.fehlt).toEqual(['offene Frist 2027-07-02 (Kündigung spätestens)']);
    const r: any = await akte.freigeben('Abo-mit-Frist', id, v.token, v.body, owner, u);
    expect(r.auftrag).toBeTruthy();
    fs.unlinkSync(path.join(u.inboxDir, r.datei));
  });

  test('echte Arbeit (Beleg ablegen und buchen) → unverändert an cc, kein Direkt-Vermerk', async () => {
    const id = await offenerSchritt('Beleg-Arbeit');
    const v = await akte.vorschau('Beleg-Arbeit', id, owner);
    expect(v.direkt).toMatchObject({ moeglich: false, regel: null });
    const r: any = await akte.freigeben('Beleg-Arbeit', id, v.token, v.body, owner, u);
    expect(r.direktFehlt).toBeUndefined();
    const freigabe = (await ereignisse('v-0000d005')).find((x: any) => x.art === 'freigabe');
    expect(freigabe.text).toBe('Vorgeschlagenen Schritt freigegeben');
    expect(freigabe.daten.direkt).toBeUndefined();
    expect(auftraege()).toEqual([r.datei]);
  });
});
