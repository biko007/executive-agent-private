/**
 * Messlatte „Leistungsort statt Postanschrift“ und „Owner-Objektwechsel zieht alles mit“
 * (Owner 14.12.2026 14:38, „a und b“; Befund Telekom Festnetz …0708: Rechnungsadresse Zelterweg 5 → ZZ5,
 * Anschluss im abc-raum; Owner ordnete abc-raum zu, Titel, Kurzname und Schritt blieben bei ZZ5).
 *
 *   A — Mail mit Vertragsnummer → abc-raum (Objekt, Titel, Kurzname), auch wenn die KI ZZ5 und einen ZZ5-Vorgang sagt.
 *   B — Owner ordnet abc-raum zu → Objektfeld, Titel, Kurzname, Schritt ohne ZZ5; alter Kurzname findet den Vorgang;
 *       alte Freigabe erloschen, neue entsteht; Einzelprüfung schreibt den Schritt neu.
 *   C — Owner-Kommentar → Einzelprüfung; KI-Titelvorschlag mit anderem Objekt wird nur Vermerk, kein Objektwechsel.
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { verarbeite, type Bewertung, type Element, type KiClient } from '../index.js';
import { STANDARD_REGELN } from '../../mail-register/relevanz.js';
import { STANDARD_DOK_REGELN } from '../../doc-register/relevanz.js';
import { vertragImText, kurzMerkmal, titelMitObjekt, kurzMitObjekt, tauglicheMerkmale, type VertragObjekt } from '../vertrag-objekt.js';
import { objektWiderspruch, doppelteGegenErledigt } from '../aktenpruefung.js';
import { loeseFreigabe } from '../kurz.js';
import { setupTestDb } from './test-db-setup.js';

const ABC: VertragObjekt = { bezug: 'vertrag:telekom-festnetz-abc', titel: 'Telekom Festnetz abc-raum', objekt: 'abc-raum',
  merkmale: ['5627980708', '2745456147', 'Kundennummer …6147'], vorgaenge: [] };
const VODA: VertragObjekt = { bezug: 'vertrag:vodafone-zz5', titel: 'Vodafone Kabel ZZ5', objekt: 'ZZ5', merkmale: ['865104201'], vorgaenge: [] };
const kontext = { objekte: [{ kuerzel: 'ZZ5', adresse: 'Zelterweg 5, 78532 Tuttlingen' }, { kuerzel: 'abc-raum', adresse: 'Take-Off Gewerbepark 28, 78579 Neuhausen ob Eck' }] as any[],
  kontakte: [], fristen: [], vorgaben: [] };

const bew = (titel: string, objekt: string | null, bestehend: string | null = null, kurz?: string): Bewertung => ({
  relevant: true, begruendung: 'Rechnung', objekt, vorgang: { bestehend, titel, ...(kurz ? { kurz } : {}) }, art: 'rechnung',
  fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] }, erwartet: null, bis: null,
  vorschlag: 'a', naechsterSchritt: 'Beleg ablegen und buchen',
} as Bewertung);
const telekomMail = (kennung: string, monat: string): Element => ({
  typ: 'mail', kennung, quelle: 'm365', datum: `2026-${monat}-05T08:00:00Z`,
  titel: `Ihre Telekom Festnetz-Rechnung ${monat}/2026 (Adresse: Zelterweg 5; Buchungskonto: 5627980708)`,
  von: 'rechnung@telekom.de', vonName: 'Telekom', text: 'Ihre Rechnung im Anhang. Buchungskonto 5627980708',
  messageId: `<${kennung}@telekom>`, threadIds: [], ordner: 'Posteingang', kopf: {},
} as Element);

// ── reine Bausteine ───────────────────────────────────────────────────────────────────────────

describe('Bausteine', () => {
  test('Vertrag im Text: volle Nummer auch gegliedert; gekürzte Merkmale zählen nicht', () => {
    expect(vertragImText('Buchungskonto: 5627980708', [ABC, VODA])?.vertrag.objekt).toBe('abc-raum');
    expect(vertragImText('Kundennummer 274 545 6147', [ABC, VODA])?.vertrag.objekt).toBe('abc-raum');
    expect(vertragImText('Kundennummer …6147', [ABC])).toBeNull();
    expect(tauglicheMerkmale(ABC.merkmale)).toEqual(['5627980708', '2745456147']);
    expect(vertragImText('Konto 156279807081', [ABC])).toBeNull();               // Teil einer längeren Zahl
    expect(vertragImText('Telekom Zelterweg 5', [ABC, VODA])).toBeNull();
  });
  test('NEGATIV: zwei Verträge verschiedener Objekte im selben Text → kein Vorrang (KI entscheidet)', () => {
    expect(vertragImText('5627980708 und 865104201', [ABC, VODA])).toBeNull();
  });
  test('Merkmale in Ausgaben im Klartext (Owner 24.12.2026)', () => {
    expect(kurzMerkmal('5627980708')).toBe('5627980708');
    expect(kurzMerkmal('133224-339065')).toBe('133224-339065');
  });
  test('Titel und Kurzname auf neues Objekt, Postanschrift raus', () => {
    expect(titelMitObjekt('ZZ5 Telekom Festnetz-Rechnungen Zelterweg 5', 'ZZ5', 'abc-raum', 'Zelterweg 5')).toBe('abc-raum Telekom Festnetz-Rechnungen');
    expect(titelMitObjekt('Telekom Festnetz', null, 'abc-raum')).toBe('abc-raum Telekom Festnetz');
    expect(titelMitObjekt('abc-raum Telekom', 'ZZ5', 'abc-raum')).toBe('abc-raum Telekom');
    expect(kurzMitObjekt('ZZ5-Festnetz-Telekom', 'ZZ5', 'abc-raum')).toBe('ABC-Festnetz-Telekom');
    expect(kurzMitObjekt('Festnetz-Telekom', null, 'MG24')).toBe('MG24-Festnetz-Telekom');
  });
  test('Aktenprüfung: Titel/Feld gegen Objektbezug; Doppel gegen erledigte Vorgänge', () => {
    const v = { kennung: 'v-1', kurz: 'ZZ5-X', titel: 'ZZ5 Telekom Festnetz', objekt: 'ZZ5' } as any;
    expect(objektWiderspruch(v, ['abc-raum'], ['abc-raum', 'ZZ5'])?.text).toContain('Objektbezug abc-raum');
    expect(objektWiderspruch({ ...v, objekt: 'abc-raum' }, ['abc-raum'], ['abc-raum', 'ZZ5'])?.text).toContain('Titel nennt ZZ5');
    expect(objektWiderspruch({ ...v, titel: 'abc-raum Telekom', objekt: 'abc-raum' }, ['abc-raum'], ['abc-raum', 'ZZ5'])).toBeNull();
    const e = { kennung: 'v-2', kurz: 'ABC-Festnetz', titel: 'abc-raum Telekom Festnetz', objekt: 'abc-raum', status: 'erledigt' } as any;
    const vt = new Map([['v-1', new Set(['vertrag:telekom'])], ['v-2', new Set(['vertrag:telekom'])]]);
    const b = doppelteGegenErledigt([v], [e], new Map(), vt);
    expect(b).toHaveLength(1);
    expect(b[0].regel).toBe('doppel');
    expect(b[0].text).toContain('Zusammenführen prüfen mit erledigtem ABC-Festnetz');
    expect(doppelteGegenErledigt([{ ...v, objekt: 'abc-raum' }], [e], new Map(), vt)).toHaveLength(0);   // gleiches Objekt: Monatsvorgang, kein Doppel
  });
  test('früherer Kurzname bleibt Freigabe-Alias, der aktuelle geht vor', () => {
    const r = loeseFreigabe('Freigabe Vorgang ZZ5-Festnetz-Telekom', [{ kennung: 'v-1', kurz: 'ABC-Festnetz-Telekom', kurzFrueher: ['ZZ5-Festnetz-Telekom'], titel: 't', status: 'offen' } as any]);
    expect(r.treffer.map((t) => t.kennung)).toEqual(['v-1']);
  });
});

// ── A: Lauf ───────────────────────────────────────────────────────────────────────────────────

describe('A — Vertrag vor KI im Stundenlauf', () => {
  test('KI sagt ZZ5 (Postanschrift) → Vorgang abc-raum, Titel und Kurzname ohne ZZ5, Vermerk mit voller Nummer', async () => {
    const z = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-leistungsort-'));
    const ki: KiClient = async () => ({ text: JSON.stringify(bew('ZZ5 Telekom Festnetz-Rechnungen Zelterweg 5', 'ZZ5', null, 'ZZ5-Festnetz-Telekom')), tokensEin: 1, tokensAus: 1 });
    const vermerke: Array<[string, string]> = [];
    await verarbeite([telekomMail('m-nov', '11')], { zustand: z, regeln: STANDARD_REGELN, dokRegeln: STANDARD_DOK_REGELN, ki, kontext,
      deckelProStunde: null, jetzt: new Date('2026-12-14T15:07:00Z'), vertraege: [ABC, VODA], vermerk: async (v, t) => { vermerke.push([v, t]); } });
    const vs = JSON.parse(fs.readFileSync(path.join(z, 'vorgaenge.json'), 'utf-8')).vorgaenge;
    expect(vs).toHaveLength(1);
    expect(vs[0].objekt).toBe('abc-raum');
    expect(vs[0].titel).toBe('abc-raum Telekom Festnetz-Rechnungen');
    expect(vs[0].kurz).toBe('ABC-Festnetz-Telekom');
    expect(`${vs[0].objekt} ${vs[0].titel} ${vs[0].kurz}`).not.toMatch(/ZZ5|Zelterweg/);
    expect(vermerke).toHaveLength(1);
    expect(vermerke[0][0]).toBe(vs[0].kennung);
    expect(vermerke[0][1]).toContain('5627980708');   // Klartext seit 24.12.2026
  });

  test('KI hängt an einen ZZ5-Vorgang → neuer abc-raum-Vorgang; zweite Rechnung geht zum offenen Vertragsvorgang', async () => {
    const z = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-leistungsort-'));
    /* Vorhanden: ZZ5-Vorgang (Kabel), an den die KI fälschlich anhängt. */
    const kiZz5: KiClient = async () => ({ text: JSON.stringify(bew('ZZ5 Vodafone Kabel', 'ZZ5')), tokensEin: 1, tokensAus: 1 });
    await verarbeite([{ ...telekomMail('m-voda', '10'), titel: 'Vodafone Rechnung 865104201', text: 'Kundennummer 865104201' } as Element],
      { zustand: z, regeln: STANDARD_REGELN, dokRegeln: STANDARD_DOK_REGELN, ki: kiZz5, kontext, deckelProStunde: null, jetzt: new Date('2026-12-14T15:07:00Z'), vertraege: [ABC, VODA] });
    const zz5 = JSON.parse(fs.readFileSync(path.join(z, 'vorgaenge.json'), 'utf-8')).vorgaenge[0];
    expect(zz5.objekt).toBe('ZZ5');
    const ki: KiClient = async () => ({ text: JSON.stringify(bew('ZZ5 Telekom Festnetz', 'ZZ5', zz5.kennung)), tokensEin: 1, tokensAus: 1 });
    await verarbeite([telekomMail('m-nov', '11')], { zustand: z, regeln: STANDARD_REGELN, dokRegeln: STANDARD_DOK_REGELN, ki, kontext,
      deckelProStunde: null, jetzt: new Date('2026-12-14T16:07:00Z'), vertraege: [ABC, VODA] });
    let vs = JSON.parse(fs.readFileSync(path.join(z, 'vorgaenge.json'), 'utf-8')).vorgaenge;
    expect(vs).toHaveLength(2);
    const abc = vs.find((v: any) => v.objekt === 'abc-raum');
    expect(abc.elemente).toEqual(['m-nov']);
    expect(vs.find((v: any) => v.kennung === zz5.kennung).elemente).not.toContain('m-nov');
    /* Dezember: Vertrag kennt jetzt den offenen abc-raum-Vorgang (Stundenlauf lädt ihn aus der Datenbank). */
    await verarbeite([telekomMail('m-dez', '12')], { zustand: z, regeln: STANDARD_REGELN, dokRegeln: STANDARD_DOK_REGELN, ki, kontext,
      deckelProStunde: null, jetzt: new Date('2026-12-14T17:07:00Z'),
      vertraege: [{ ...ABC, vorgaenge: [{ kennung: abc.kennung, status: 'offen', objekt: 'abc-raum' }] }, VODA] });
    vs = JSON.parse(fs.readFileSync(path.join(z, 'vorgaenge.json'), 'utf-8')).vorgaenge;
    expect(vs).toHaveLength(2);
    expect(vs.find((v: any) => v.kennung === abc.kennung).elemente).toEqual(['m-nov', 'm-dez']);
  });

  test('NEGATIV: ohne Vertragsmerkmal entscheidet die KI wie bisher', async () => {
    const z = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-leistungsort-'));
    const ki: KiClient = async () => ({ text: JSON.stringify(bew('ZZ5 Heizung Wartung', 'ZZ5')), tokensEin: 1, tokensAus: 1 });
    await verarbeite([{ ...telekomMail('m-x', '11'), titel: 'Wartung Heizung', text: 'Termin Heizung' } as Element],
      { zustand: z, regeln: STANDARD_REGELN, dokRegeln: STANDARD_DOK_REGELN, ki, kontext, deckelProStunde: null, jetzt: new Date('2026-12-14T15:07:00Z'), vertraege: [ABC, VODA] });
    expect(JSON.parse(fs.readFileSync(path.join(z, 'vorgaenge.json'), 'utf-8')).vorgaenge[0].objekt).toBe('ZZ5');
  });

  test('Regeltext: Postanschrift bestimmt nie das Objekt; die alte ZZ5-Festnetz-Regel ist weg', () => {
    const schema = fs.readFileSync(path.join(import.meta.dir, '../schema.ts'), 'utf-8');
    const ki = fs.readFileSync(path.join(import.meta.dir, '../ki.ts'), 'utf-8');
    expect(schema).toContain('bestimmt nie das Objekt');
    expect(schema).not.toContain('Festnetz/Internet am Zelterweg 5 gehört zu ZZ5');
    expect(ki).toContain('Objekt aus dem Leistungsort');
  });
});

// ── B und C: Datenbank ────────────────────────────────────────────────────────────────────────

let cleanup: () => Promise<void>;
let ep: typeof import('../einzelpruefung.js');
let akte: typeof import('../akte.js');
let sp: typeof import('../speicher.js');
let db: typeof import('../../../shared/db/index.js');
let bezug: typeof import('../bezug.js');
const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-objektwechsel-'));
const u = { zustand: path.join(wurzel, 'zustand'), inboxDir: path.join(wurzel, 'inbox'), jetzt: new Date('2026-12-14T15:00:00Z') };
const repo = path.join(import.meta.dir, '../../../..');
let angestossen = 0;

describe('Datenbank (B, C)', () => {
beforeAll(async () => {
  const setup = await setupTestDb();
  cleanup = setup.cleanup;
  const p = new pg.Pool({ connectionString: process.env.POSTGRES_URL });
  await p.query(fs.readFileSync(path.join(repo, 'src/shared/migrations/001_core_tables.sql'), 'utf-8'));
  const v023 = fs.readFileSync(path.join(repo, 'src/modules/assets/migrations/V023__assets_foundation.sql'), 'utf-8');
  await p.query(v023.match(/CREATE TABLE IF NOT EXISTS approval_tokens \([\s\S]*?\);/)![0]);
  await p.query(`INSERT INTO sek_bezuege (id, art, titel, quelle, daten) VALUES
    ('objekt:zz5','objekt','ZZ5','stamm','{"adresse":"Zelterweg 5, 78532 Tuttlingen"}'),
    ('objekt:abc-raum','objekt','abc-raum','stamm','{"adresse":"Take-Off Gewerbepark 28, 78579 Neuhausen ob Eck"}')`);
  await p.end();
  process.env.SEKRETARIAT_SPEICHER = 'db';
  ep = await import('../einzelpruefung.js');
  akte = await import('../akte.js');
  sp = await import('../speicher.js');
  db = await import('../../../shared/db/index.js');
  bezug = await import('../bezug.js');
  ep.setzeAnstoss(async () => { angestossen++; });
  const v = (kennung: string, kurz: string, titel: string) => ({
    kennung, kurz, titel, objekt: 'ZZ5', status: 'offen', erstellt: '2026-12-01T08:00:00.000Z', aktualisiert: '2026-12-01T08:00:00.000Z',
    frist: null, vorschlag: 'a', naechsterSchritt: `Beleg in ZZ5 ablegen und buchen (Freigabe Vorgang ${kurz})`, kurzfassung: `${kurz}: Rechnung buchen`,
    begruendung: 'Test', elemente: [`e-${kennung}`], absender: 'B' });
  const vorgaenge = [v('v-0000b001', 'ZZ5-Festnetz-Telekom', 'ZZ5 Telekom Festnetz-Rechnungen Zelterweg 5'),
    v('v-0000c001', 'ZZ5-Festnetz-Kommentar', 'ZZ5 Telekom Festnetz Kommentar')] as any[];
  const elemente = Object.fromEntries(vorgaenge.map((x) => [`e-${x.kennung}`, {
    kennung: `e-${x.kennung}`, typ: 'mail', quelle: 'm365', datum: '2026-12-05T08:00:00.000Z', titel: 'Telekom Rechnung', von: 'rechnung@telekom.de',
    status: 'vorschlag', kette: {}, netz: [], vorgang: x.kennung, begruendung: 'x', beleg: 'id',
    bewertung: { art: 'rechnung', vorschlag: 'a', naechsterSchritt: 'x', fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] } },
  }])) as any;
  await sp.schreibeAlles(db as any, { vorgaenge, elemente });
  await akte.stelleSchritteSicher();
});

afterAll(async () => {
  delete process.env.SEKRETARIAT_SPEICHER;
  fs.rmSync(wurzel, { recursive: true, force: true });
  if (cleanup) await cleanup();
});

const schrittKi = (schritt: string): KiClient => async () => ({ text: JSON.stringify({ naechsterSchritt: schritt, kurzfassung: 'abc-raum: Rechnung buchen', erledigt: false }), tokensEin: 1, tokensAus: 1 });

describe('B — Owner-Objektwechsel zieht alles mit', () => {
  test('Objektfeld, Titel, Kurzname, Freigabe, Einzelprüfung', async () => {
    const { rows: vorFreigabe } = await db.query(`SELECT id FROM sek_schritte WHERE vorgang = 'v-0000b001' AND status = 'offen'`);
    expect(vorFreigabe).toHaveLength(1);

    await bezug.bezugEntfernen('ZZ5-Festnetz-Telekom', 'objekt:zz5', 'owner').catch(() => undefined);   // war nie zugeordnet: egal
    await bezug.bezugZuordnen('ZZ5-Festnetz-Telekom', { bezug: 'objekt:abc-raum' }, 'owner');
    const v = await ep.objektNachziehen(u.zustand, 'ZZ5-Festnetz-Telekom', 'owner', u.jetzt);
    expect(v).not.toBeNull();
    expect(v!.objekt).toBe('abc-raum');
    expect(v!.titel).toBe('abc-raum Telekom Festnetz-Rechnungen');
    expect(v!.kurz).toBe('ABC-Festnetz-Telekom');
    expect(v!.kurzFrueher).toEqual(['ZZ5-Festnetz-Telekom']);
    expect(v!.naechsterSchritt).toContain('Freigabe Vorgang ABC-Festnetz-Telekom');
    expect(v!.einzelpruefung?.anlass).toBe('objekt');
    expect(angestossen).toBeGreaterThan(0);

    /* Alter Kurzname findet den Vorgang (Akte, Freigabe-Wort aus alten Nachrichten). */
    const d = await akte.detail('ZZ5-Festnetz-Telekom');
    expect(d!.vorgang.kennung).toBe('v-0000b001');

    /* Alte Freigabe erloschen; nach der Einzelprüfung ein neuer Schritt und eine neue Freigabe. */
    const { rows: alt } = await db.query(`SELECT status FROM sek_schritte WHERE id = $1`, [vorFreigabe[0].id]);
    expect(alt[0].status).toBe('erloschen');
    const r = await ep.einzelpruefungenAusfuehren({ zustand: u.zustand, schrittKi: schrittKi('Beleg in abc-raum ablegen und buchen (Freigabe Vorgang ABC-Festnetz-Telekom)'), jetzt: u.jetzt });
    expect(r.geprueft).toBe(1);
    await akte.stelleSchritteSicher();
    const { rows: neu } = await db.query(`SELECT inhalt FROM sek_schritte WHERE vorgang = 'v-0000b001' AND status = 'offen'`);
    expect(neu).toHaveLength(1);
    const { rows: vr } = await db.query(`SELECT daten FROM sek_vorgaenge WHERE id = 'v-0000b001'`);
    const nach = vr[0].daten;
    expect(nach.einzelpruefung).toBeUndefined();
    expect(nach.naechsterSchritt).toBe('Beleg in abc-raum ablegen und buchen (Freigabe Vorgang ABC-Festnetz-Telekom)');
    expect(`${nach.objekt} ${nach.titel} ${nach.kurz} ${nach.naechsterSchritt} ${nach.kurzfassung}`).not.toContain('ZZ5');
    const { rows: ev } = await db.query(`SELECT text FROM sek_ereignisse WHERE vorgang = 'v-0000b001' AND art = 'vermerk' ORDER BY id`);
    expect(ev.map((x: any) => x.text).join('\n')).toContain('Objekt ZZ5 → abc-raum');
    expect(ev.map((x: any) => x.text).join('\n')).toContain('Einzelprüfung (Objektwechsel)');
  });

  test('zweiter Aufruf ohne Änderung tut nichts (idempotent)', async () => {
    expect(await ep.objektNachziehen(u.zustand, 'ABC-Festnetz-Telekom', 'owner', u.jetzt)).toBeNull();
  });
});

describe('C — Owner-Kommentar löst Einzelprüfung aus, ist aber kein Auftrag', () => {
  test('Kommentar → Merker; KI-Titel mit anderem Objekt → nur Vermerk, Objekt bleibt', async () => {
    angestossen = 0;
    await akte.ereignis('ZZ5-Festnetz-Kommentar', { art: 'kommentar', text: 'Der Anschluss ist im abc-raum, Zelterweg ist nur die Postanschrift.' }, 'owner', u);
    const { rows: m } = await db.query(`SELECT daten FROM sek_vorgaenge WHERE id = 'v-0000c001'`);
    expect(m[0].daten.einzelpruefung.anlass).toBe('kommentar');
    expect(angestossen).toBe(1);
    const eingaben: string[] = [];
    const titelKi: KiClient = async (_s, e) => { eingaben.push(e); return { text: JSON.stringify({ art: 'falsch', titel: 'abc-raum Telekom Festnetz-Rechnungen', fremdeBelege: [], grund: 'Anschluss abc-raum' }), tokensEin: 1, tokensAus: 1 }; };
    await ep.einzelpruefungenAusfuehren({ zustand: u.zustand, ki: titelKi, schrittKi: schrittKi('Objekt klären: Owner nennt abc-raum'), jetzt: u.jetzt });
    expect(eingaben[0]).toContain('Owner-Kommentar (Kontext, kein Auftrag)');
    const { rows: vr } = await db.query(`SELECT daten FROM sek_vorgaenge WHERE id = 'v-0000c001'`);
    expect(vr[0].daten.objekt).toBe('ZZ5');                       // kein Objektwechsel aus einem Kommentar
    expect(vr[0].daten.titel).toBe('ZZ5 Telekom Festnetz Kommentar');
    expect(vr[0].daten.einzelpruefung).toBeUndefined();
    const { rows: ev } = await db.query(`SELECT text FROM sek_ereignisse WHERE vorgang = 'v-0000c001' AND art = 'vermerk'`);
    expect(ev.map((x: any) => x.text).join('\n')).toContain('Titelvorschlag „abc-raum Telekom Festnetz-Rechnungen“');
    /* Kein cc-Auftrag: kein Freigabeschritt „übergeben“, keine Inbox-Datei. */
    const { rows: ueb } = await db.query(`SELECT 1 FROM sek_schritte WHERE vorgang = 'v-0000c001' AND status = 'uebergeben'`);
    expect(ueb).toHaveLength(0);
    expect(fs.existsSync(u.inboxDir) ? fs.readdirSync(u.inboxDir) : []).toHaveLength(0);
  });

  test('NEGATIV: Kommentar von cc (Kanal agent) setzt keinen Merker', async () => {
    angestossen = 0;
    await akte.ereignis('ABC-Festnetz-Telekom', { art: 'kommentar', text: 'cc-Notiz', kanal: 'agent' }, 'cc', u);
    const { rows } = await db.query(`SELECT daten FROM sek_vorgaenge WHERE id = 'v-0000b001'`);
    expect(rows[0].daten.einzelpruefung).toBeUndefined();
    expect(angestossen).toBe(0);
  });
});
});
