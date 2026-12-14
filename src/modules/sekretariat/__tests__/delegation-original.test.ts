/**
 * Owner-Auftrag 03.12.2026: Original öffnen, strengere Zuordnung von Fahrzeugen, Delegieren.
 * Gegen eine frische Test-DB (C1); Graph/IMAP werden nicht angesprochen (Stubs).
 *
 * Belegt:
 *   * Delegieren ohne Benachrichtigung: nur Vermerk + Ereignis, kein Entwurf
 *   * Delegieren mit Benachrichtigung: Entwurf B an die Person mit dem Schreiben als Anhang
 *   * Schlägt der Entwurf fehl, bleibt der Vorgang unverändert
 *   * Liste: Filter nach Person/alle/keine, Badge-Daten, Sortierung nach Person
 *   * Aufheben; unbekannte Person wird abgewiesen
 *   * Fahrzeuge brauchen Kennzeichen/FIN oder ein Wort, das nur sie tragen („Tesla“ belegt nichts)
 *   * Kurzbezeichnung als Titel wird geglättet, Domains bleiben
 *   * Bezugsschreiben = jüngstes eingegangenes Element; Anhänge aus der IMAP-Bodystructure
 *   * Statisch: kein Versand, keine verändernden IMAP-Befehle
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { setupTestDb } from './test-db-setup.js';

let cleanup: () => Promise<void>;
let dg: typeof import('../delegation.js');
let akte: typeof import('../akte.js');
let db: typeof import('../../../shared/db/index.js');
const zustand = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-deleg-'));

const vorgang = (kennung: string, kurz: string, extra: Record<string, unknown> = {}): any => ({
  kennung, kurz, titel: `Titel ${kurz}`, objekt: 'MG24', status: 'offen',
  erstellt: '2026-11-01T08:00:00.000Z', aktualisiert: '2026-11-25T08:00:00.000Z', frist: '2026-12-20',
  vorschlag: 'b', naechsterSchritt: 'Rechnung prüfen und zahlen', begruendung: 'Test', elemente: [`e-${kennung}`], ...extra,
});
const element = (kennung: string, v: string, extra: Record<string, unknown> = {}): any => ({
  kennung, typ: 'mail', quelle: 'm365', datum: '2026-11-25T08:00:00.000Z', titel: 'Rechnung 4711', von: 'info@handwerker.de',
  status: 'vorschlag', kette: {}, netz: [], vorgang: v, begruendung: 'x', beleg: 'id', messageId: '<a@b>',
  bewertung: { art: 'rechnung', vorschlag: 'b', naechsterSchritt: 'x', fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] } },
  ...extra,
});
const ereignisse = async (v: string) => (await db.query(`SELECT art, text, daten FROM sek_ereignisse WHERE vorgang = $1 ORDER BY id`, [v])).rows;
const stubs = () => {
  const aufrufe = { entwurf: [] as any[], anhang: [] as any[] };
  return {
    aufrufe,
    d: {
      entwurf: async (a: any) => { aufrufe.entwurf.push(a); return { postfach: 'hans.dampf@bikolino.com', id: 'ENTWURF-1' }; },
      anhang: async (postfach: string, id: string, name: string) => { aufrufe.anhang.push({ postfach, id, name }); },
      schreiben: async () => ({ titel: 'Rechnung 4711', von: 'info@handwerker.de', datum: '2026-11-25T08:00:00.000Z', text: 'Bitte zahlen.',
        dateien: [{ name: 'rechnung.pdf', typ: 'application/pdf', inhalt: Buffer.from('%PDF-1.4') }] }),
    },
  };
};

beforeAll(async () => {
  const setup = await setupTestDb();
  cleanup = setup.cleanup;
  const p = new pg.Pool({ connectionString: process.env.POSTGRES_URL });
  await p.query(fs.readFileSync(path.join(import.meta.dir, '../../../..', 'src/shared/migrations/001_core_tables.sql'), 'utf-8'));
  await p.end();
  process.env.SEKRETARIAT_SPEICHER = 'db';
  dg = await import('../delegation.js');
  akte = await import('../akte.js');
  db = await import('../../../shared/db/index.js');
  const sp = await import('../speicher.js');
  await sp.schreibeAlles(db as any, {
    vorgaenge: [vorgang('v-000000d1', 'MG24-Rechnung-A'), vorgang('v-000000d2', 'MG24-Rechnung-B'), vorgang('v-000000d3', 'MG24-Rechnung-C')],
    elemente: {
      'e-v-000000d1': element('e-v-000000d1', 'v-000000d1'),
      'e-v-000000d2': element('e-v-000000d2', 'v-000000d2'),
      'e-v-000000d3': element('e-v-000000d3', 'v-000000d3'),
    },
  } as any, zustand);
});
afterAll(async () => { await db?.closePool?.(); await cleanup?.(); });

describe('Delegieren', () => {
  test('ohne Benachrichtigung: Vermerk und Ereignis, kein Entwurf', async () => {
    const s = stubs();
    const r = await dg.delegieren('MG24-Rechnung-A', { an: 'doris', benachrichtigen: false }, 'dashboard:biko', zustand, s.d);
    expect(r.delegiert?.name).toBe('Doris Hilsenbeck');
    expect(r.delegiert?.benachrichtigt).toBe(false);
    expect(s.aufrufe.entwurf).toHaveLength(0);
    const e = await ereignisse('v-000000d1');
    expect(e.at(-1).art).toBe('entscheidung');
    expect(e.at(-1).text).toContain('ohne Benachrichtigung');
    const v = (await db.query(`SELECT daten, status FROM sek_vorgaenge WHERE id = 'v-000000d1'`)).rows[0];
    expect(v.daten.delegiert.an).toBe('doris');
    expect(v.status).toBe('offen');   // Delegation ändert den Status nicht
  });

  test('mit Benachrichtigung: Entwurf B an die Person, Schreiben als Anhang', async () => {
    const s = stubs();
    const r = await dg.delegieren('MG24-Rechnung-B', { an: 'thomas', benachrichtigen: true }, 'dashboard:biko', zustand, s.d);
    expect(r.delegiert?.benachrichtigt).toBe(true);
    expect(s.aufrufe.entwurf).toHaveLength(1);
    const a = s.aufrufe.entwurf[0];
    expect(a.absender).toBe('B');
    expect(a.an).toEqual(['th.hilliger@gmx.de']);
    expect(a.betreff).toBe('Bitte übernehmen: Titel MG24-Rechnung-B');
    expect(a.text).toContain('Hallo Thomas,');
    expect(a.text).toContain('Frist: 20.12.2026');
    expect(a.text).toContain('„Rechnung 4711“ von info@handwerker.de vom 25.11.2026 (beigefügt: rechnung.pdf)');
    expect(a.text).not.toMatch(/\bDein/);   // Owner-Regel 30.10.2026
    expect(s.aufrufe.anhang).toEqual([{ postfach: 'hans.dampf@bikolino.com', id: 'ENTWURF-1', name: 'rechnung.pdf' }]);
    expect((await ereignisse('v-000000d2')).at(-1).text).toContain('Entwurf „Bitte übernehmen: Titel MG24-Rechnung-B“');
  });

  test('Entwurf schlägt fehl → Vorgang unverändert', async () => {
    const s = stubs();
    const kaputt = { ...s.d, entwurf: async () => { throw new Error('Graph 503'); } };
    await expect(dg.delegieren('MG24-Rechnung-C', { an: 'matthias', benachrichtigen: true }, 'dashboard:biko', zustand, kaputt)).rejects.toThrow('Graph 503');
    const v = (await db.query(`SELECT daten FROM sek_vorgaenge WHERE id = 'v-000000d3'`)).rows[0];
    expect(v.daten.delegiert).toBeUndefined();
    expect(await ereignisse('v-000000d3')).toHaveLength(0);
  });

  test('Liste: Filter nach Person, alle, keine; nach Person sortiert', async () => {
    const nachPerson = await akte.liste({ ansicht: 'alle', delegiert: 'doris' });
    expect(nachPerson.vorgaenge.map((z) => z.kurz)).toEqual(['MG24-Rechnung-A']);
    expect(nachPerson.vorgaenge[0].delegiert?.name).toBe('Doris Hilsenbeck');
    const alle = await akte.liste({ ansicht: 'alle', delegiert: 'alle' });
    expect(alle.vorgaenge.map((z) => z.delegiert?.name)).toEqual(['Doris Hilsenbeck', 'Thomas Hilliger']);
    const keine = await akte.liste({ ansicht: 'alle', delegiert: 'keine' });
    expect(keine.vorgaenge.map((z) => z.kurz)).toEqual(['MG24-Rechnung-C']);
    expect(alle.filterwerte.personen.find((p: any) => p.wert === 'thomas')?.anzahl).toBe(1);
  });

  test('Umbau Stufe 3: Delegieren legt die Nachfrage als Frist an (Standard 7 Tage, eigener Termin geht vor)', async () => {
    const r = await dg.delegieren('MG24-Rechnung-A', { an: 'doris', termin: '2099-01-15' }, 'dashboard:biko', zustand, stubs().d);
    expect(r.delegiert?.termin).toBe('2099-01-15');
    const { rows } = await db.query(`SELECT daten FROM sek_vorgaenge WHERE id = 'v-000000d1'`);
    const offen = (rows[0].daten.fristen ?? []).filter((f: any) => f.quelle === 'delegation' && !f.erledigt);
    expect(offen.map((f: any) => `${f.termin}|${f.was}`)).toEqual(['2099-01-15|Nachfragen bei Doris Hilsenbeck: erledigt?']);
    expect(dg.delegationTermin(undefined, '2026-12-14T10:00:00Z')).toBe('2026-12-21');
    expect(dg.delegationTermin('2026-12-01', '2026-12-14T10:00:00Z')).toBe('2026-12-21');
  });

  test('Aufheben und unbekannte Person', async () => {
    const r = await dg.delegieren('MG24-Rechnung-A', { an: null }, 'dashboard:biko', zustand, stubs().d);
    expect(r.delegiert).toBeNull();
    const { rows } = await db.query(`SELECT daten FROM sek_vorgaenge WHERE id = 'v-000000d1'`);
    expect((rows[0].daten.fristen ?? []).filter((f: any) => f.quelle === 'delegation' && !f.erledigt)).toEqual([]);   // Nachfrage erledigt
    expect((await ereignisse('v-000000d1')).at(-1).text).toBe('Delegation an Doris Hilsenbeck aufgehoben');
    await expect(dg.delegieren('MG24-Rechnung-A', { an: 'fremder' }, 'dashboard:biko', zustand, stubs().d)).rejects.toThrow('Unbekannt');
  });

  test('Detail nennt das Schreiben, um das es geht, und die Personen', async () => {
    const d = await akte.detail('MG24-Rechnung-B');
    expect(d?.schreiben?.kennung).toBe('e-v-000000d2');
    expect(d?.personen.map((p) => p.wert)).toEqual(['doris', 'matthias', 'thomas']);
  });
});

describe('Zuordnung: Fahrzeuge streng, Titel geglättet', () => {
  test('„Tesla“ belegt kein Fahrzeug, wenn es zwei Teslas gibt; Kennzeichen schon', async () => {
    const bz = await import('../bezug.js');
    const b = (id: string, titel: string, merkmale: string[], art: any = 'fahrzeug', oberbezug: string | null = null) => ({ id, art, titel, merkmale, quelle: 'stamm' as const, oberbezug });
    const m3 = b('fahrzeug:11', 'Tesla Model 3 (TUT-ZZ 59E)', ['TUT-ZZ 59E']);
    const mx = b('fahrzeug:1', 'Tesla Model X (TUT-ZZ 58E)', ['TUT-ZZ 58E']);
    const boot = b('fahrzeug:13', 'Cranchi T 43 Eco Trawler (KN 38634)', ['KN 38634']);
    const vers = b('vertrag:kfz-helvetia-tut-zz-3', 'Kfz-Versicherung Helvetia TUT-ZZ 3', [], 'vertrag', 'fahrzeug:4');
    const p911 = b('fahrzeug:4', 'Porsche 911 Turbo (TUT-ZZ 3)', ['TUT-ZZ 3']);
    const perId = new Map([m3, mx, boot, vers, p911].map((x) => [x.id, x]));
    const perKern = new Map([...perId.values()].map((x) => [`${x.art}|${bz.kern(x.titel)}`, x.id]));
    const ki = (titel: string, art: any = 'fahrzeug') => ({ art, titel, merkmal: null });
    expect(bz.vorschlagAufloesen(ki('Tesla Model 3 (TUT-ZZ 59E)'), perId, perKern, new Map(), 'Rechnung Tesla Supercharger Model')).toBeNull();
    expect(bz.vorschlagAufloesen(ki('Tesla Model 3 (TUT-ZZ 59E)'), perId, perKern, new Map(), 'Service für TUT-ZZ 59E')).toEqual({ bezug: 'fahrzeug:11' });
    expect(bz.vorschlagAufloesen(ki('Cranchi T 43 Eco Trawler (KN 38634)'), perId, perKern, new Map(), 'Liegeplatz Cranchi T43')).toEqual({ bezug: 'fahrzeug:13' });
    /* Kfz-Vertrag: belegt nur über Police oder das Kennzeichen des Fahrzeugs, nicht über „Helvetia“. */
    expect(bz.vorschlagAufloesen(ki('Kfz-Versicherung Helvetia TUT-ZZ 3', 'vertrag'), perId, perKern, new Map(), 'Helvetia Wohngebäude N24')).toBeNull();
    expect(bz.vorschlagAufloesen(ki('Kfz-Versicherung Helvetia TUT-ZZ 3', 'vertrag'), perId, perKern, new Map(), 'Helvetia Beitrag TUT-ZZ 3')).toEqual({ bezug: 'vertrag:kfz-helvetia-tut-zz-3' });
  });

  test('Kurzbezeichnung als Titel wird geglättet, Domains bleiben', async () => {
    const bz = await import('../bezug.js');
    expect(bz.titelGlaetten('Privat-Abo-ChatGPT')).toBe('Abo ChatGPT');
    expect(bz.titelGlaetten('MG24-Heizung-Pellets')).toBe('Heizung Pellets');
    expect(bz.titelGlaetten('ads-tec-energy.com')).toBe('ads-tec-energy.com');
    expect(bz.titelGlaetten('Vodafone Kabel')).toBe('Vodafone Kabel');
  });
});

describe('Original', () => {
  test('Bezugsschreiben: jüngstes eingegangenes Element, eigene Mails zählen nicht', async () => {
    const o = await import('../original.js');
    expect(o.bezugsschreiben([
      { kennung: 'a', datum: '2026-11-01' }, { kennung: 'b', datum: '2026-11-05' }, { kennung: 'c', datum: '2026-11-09', richtung: 'gesendet' },
      { kennung: 'd', datum: '2026-12-03', von: 'Hans Dampf <hans.dampf@bikolino.com>' },
    ] as any)?.kennung).toBe('b');
    expect(o.bezugsschreiben([])).toBeNull();
  });

  test('Anhänge aus der IMAP-Bodystructure, ohne Inline-Logos', async () => {
    const o = await import('../original.js');
    const struktur = { type: 'multipart/mixed', childNodes: [
      { part: '1', type: 'multipart/alternative', childNodes: [{ part: '1.1', type: 'text/plain' }, { part: '1.2', type: 'text/html' }] },
      { part: '2', type: 'application/pdf', disposition: 'attachment', dispositionParameters: { filename: 'Anreise.pdf' }, size: 571456 },
      { part: '3', type: 'image/png', disposition: 'inline', dispositionParameters: { filename: 'logo.png' }, size: 900 },
    ] };
    expect(o.imapAnhaenge(struktur)).toEqual([{ nr: 1, part: '2', name: 'Anreise.pdf', typ: 'application/pdf', groesse: 571456 }]);
    expect(o.typVon('scan.PDF')).toBe('application/pdf');
  });

  test('statisch: kein Versand, keine verändernden IMAP-Befehle', () => {
    for (const datei of ['original.ts', 'delegation.ts']) {
      const t = fs.readFileSync(path.join(import.meta.dir, '..', datei), 'utf-8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      expect(t).not.toMatch(/\/send\b|sendMail|createForward|\/forward\b/);
      expect(t).not.toMatch(/messageMove|messageDelete|messageFlags(Add|Set|Remove)|\.append\(|mailboxCreate|expunge/);
    }
  });
});
