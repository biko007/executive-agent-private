/**
 * Owner-Knöpfe „Nicht zugeordnet“ (Owner-Freigabe 17.12.2026 23:27) gegen eine frische Test-Datenbank (C1):
 * zu Vorgang (weckt nach Owner-Grundsatz, Mandantgrenze), neuer Vorgang, unwichtig (auffindbar, zurücknehmbar),
 * später (verschwindet bis zum Datum), Spuren (Verlauf, Audit, Übergangsprotokoll) und Lernschleife.
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { setupTestDb } from './test-db-setup.js';

let cleanup: () => Promise<void>;
let zu: typeof import('../zuordnen.js');
let nz: typeof import('../nicht-zugeordnet.js');
let korr: typeof import('../korrektur.js');
let db: typeof import('../../../shared/db/index.js');
const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-zuordnen-'));
const zustand = path.join(wurzel, 'zustand');
const repo = path.join(import.meta.dir, '../../../..');
const migration = (rel: string) => fs.readFileSync(path.join(repo, 'src', rel), 'utf-8');
const jetzt = new Date('2026-12-17T22:00:00Z');

const vorgang = (kennung: string, kurz: string, extra: Record<string, unknown> = {}): any => ({
  kennung, kurz, titel: `Titel ${kurz}`, objekt: 'MG24', status: 'offen',
  erstellt: '2026-11-01T08:00:00.000Z', aktualisiert: '2026-11-25T08:00:00.000Z', frist: null,
  vorschlag: 'a', naechsterSchritt: 'Beleg buchen', begruendung: 'Test', elemente: [], ...extra,
});
const element = (kennung: string, extra: Record<string, unknown> = {}): any => ({
  kennung, typ: 'mail', quelle: 'yahoo', datum: '2026-12-16T06:30:00.000Z', titel: `Rechnung ${kennung}`, von: 'rechnung@stadtwerke.example',
  status: 'netz', kette: { erfasst: '2026-12-16T07:00:00.000Z', netz: '2026-12-16T07:00:00.000Z' }, netz: [{ beleg: 'Rechnung', grund: 'Rechnung' }],
  begruendung: 'Netz-Treffer', beleg: `${kennung} (yahoo)`,
  bewertung: { relevant: false, begruendung: 'Newsletter', objekt: null, vorgang: { bestehend: null, titel: 'MG24 Strom Stadtwerke', kurz: null },
    art: 'sonstiges', fakten: { betraege: [], nummern: ['4711-0815-99'], fristen: [], zaehlerstaende: [] }, erwartet: null, bis: null,
    vorschlag: 'a', naechsterSchritt: 'Rechnung ablegen und buchen' },
  ...extra,
});
async function fehlerCode(p: Promise<unknown>): Promise<string> {
  try { await p; return 'KEIN_FEHLER'; } catch (e: any) { return e.code ?? String(e.message); }
}
const v = async (id: string) => (await db.query<any>('SELECT status, daten FROM sek_vorgaenge WHERE id = $1', [id])).rows[0];
const e = async (id: string) => (await db.query<any>('SELECT status, vorgang, daten FROM sek_elemente WHERE id = $1', [id])).rows[0];

beforeAll(async () => {
  const setup = await setupTestDb();
  cleanup = setup.cleanup;
  const p = new pg.Pool({ connectionString: process.env.POSTGRES_URL });
  await p.query(migration('shared/migrations/001_core_tables.sql'));
  await p.end();
  process.env.SEKRETARIAT_SPEICHER = 'db';
  zu = await import('../zuordnen.js');
  nz = await import('../nicht-zugeordnet.js');
  korr = await import('../korrektur.js');
  db = await import('../../../shared/db/index.js');
  const sp = await import('../speicher.js');
  await sp.schreibeAlles(db as any, {
    vorgaenge: [
      vorgang('v-00000011', 'MG24-Strom-Stadtwerke'),
      vorgang('v-00000012', 'MG24-Ruhend', { status: 'ruhend', ruhen: { bedingung: 'Abrechnung abwarten', seit: '2026-12-01T00:00:00Z', wiedervorlage: '2027-02-01', worte: [], betrag: null } }),
      vorgang('v-00000013', 'MG24-Erledigt', { status: 'erledigt', verweis: 'Dashboard 2026-12-01' }),
      vorgang('v-00000014', 'Fam-Abo', { mandant: 'familie', objekt: null }),
    ],
    elemente: Object.fromEntries(['m-0000aa01', 'm-0000aa02', 'm-0000aa03', 'm-0000aa04', 'm-0000aa05', 'm-0000aa06', 'm-0000aa07']
      .map((k) => [k, element(k)]).concat([['m-0000aa08', element('m-0000aa08', { vorfilter: 'Gesundheit', gesundheit: { art: 'sicher', grund: 'Arzt' }, status: 'abgelegt', bewertung: undefined })]])),
  } as any);
}, 60000);
afterAll(async () => { await db?.closePool?.(); await cleanup?.(); fs.rmSync(wurzel, { recursive: true, force: true }); });

describe('Eingaben', () => {
  test('fehlende Angaben werden abgewiesen, nichts geschrieben', async () => {
    expect(await fehlerCode(zu.elementEntscheiden(zustand, 'm-0000aa01', { art: 'vorgang' }, 'dashboard:biko', jetzt))).toBe('VORGANG_FEHLT');
    expect(await fehlerCode(zu.elementEntscheiden(zustand, 'm-0000aa01', { art: 'neu', titel: 'x' }, 'dashboard:biko', jetzt))).toBe('TITEL_FEHLT');
    expect(await fehlerCode(zu.elementEntscheiden(zustand, 'm-0000aa01', { art: 'unwichtig' }, 'dashboard:biko', jetzt))).toBe('GRUND_FEHLT');
    expect(await fehlerCode(zu.elementEntscheiden(zustand, 'm-0000aa01', { art: 'spaeter', bis: '2026-12-17' }, 'dashboard:biko', jetzt))).toBe('DATUM_VERGANGEN');
    expect(await fehlerCode(zu.elementEntscheiden(zustand, 'm-0000aa01', { art: 'neu', titel: 'MG24 Strom', naechsterSchritt: 'ablegen', objekt: 'Marktgasse 24!' }, 'dashboard:biko', jetzt))).toBe('OBJEKT_UNGUELTIG');
    expect(await fehlerCode(zu.elementEntscheiden(zustand, 'm-unbekannt', { art: 'spaeter', bis: '2027-01-05' }, 'dashboard:biko', jetzt))).toBe('ELEMENT_UNBEKANNT');
    expect((await e('m-0000aa01')).status).toBe('netz');
  });
});

describe('Zu Vorgang', () => {
  test('offener Vorgang: Element zugeordnet, Verlauf und Lernschleife (KI lag daneben → Fehlerbild)', async () => {
    const r = await zu.elementEntscheiden(zustand, 'm-0000aa01', { art: 'vorgang', vorgang: 'MG24-Strom-Stadtwerke' }, 'dashboard:biko', jetzt);
    expect(r).toMatchObject({ ok: true, vorgang: 'v-00000011', status: 'offen' });
    const el = await e('m-0000aa01');
    expect(el).toMatchObject({ status: 'vorschlag', vorgang: 'v-00000011' });
    expect(el.daten.ownerEntscheidung).toMatchObject({ art: 'vorgang', vorgang: 'v-00000011', von: 'dashboard:biko' });
    expect((await v('v-00000011')).daten.elemente).toContain('m-0000aa01');
    const ev = (await db.query<any>(`SELECT art, kanal, akteur, daten FROM sek_ereignisse WHERE vorgang = 'v-00000011'`)).rows;
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ art: 'bezug', kanal: 'dashboard', akteur: 'dashboard:biko' });
    const k = korr.ladeKorrekturen(zustand).find((x) => x.element === 'm-0000aa01')!;
    expect(k).toMatchObject({ art: 'fehler', entscheidung: 'vorgang', sollVorgang: 'v-00000011', sollObjekt: 'MG24' });
    /* Die Abruf-Lernschleife findet die Korrektur bei ähnlicher Post (gleiche Nummer). */
    expect(korr.passendeKorrekturen(korr.ladeKorrekturen(zustand), { titel: 'Rechnung Strom', text: 'Vertrag 4711-0815-99 Abschlag', von: 'rechnung@stadtwerke.example' }).join('\n'))
      .toContain('v-00000011');
    const audit = (await db.query<any>(`SELECT action FROM audit_log WHERE entity_id = 'm-0000aa01'`)).rows;
    expect(audit.map((a: any) => a.action)).toEqual(['element.vorgang']);
  });

  test('schon zugeordnet: zweite Entscheidung abgewiesen', async () => {
    expect(await fehlerCode(zu.elementEntscheiden(zustand, 'm-0000aa01', { art: 'unwichtig', grund: 'Werbung/Newsletter' }, 'dashboard:biko', jetzt))).toBe('SCHON_ZUGEORDNET');
  });

  test('ruhender Vorgang wird geweckt (neuer Fakt), Übergang protokolliert', async () => {
    const r = await zu.elementEntscheiden(zustand, 'm-0000aa02', { art: 'vorgang', vorgang: 'v-00000012' }, 'dashboard:biko', jetzt);
    expect(r).toMatchObject({ status: 'offen', hinweis: 'Ruhen beendet (neuer Fakt)' });
    const x = await v('v-00000012');
    expect(x.status).toBe('offen');
    expect(x.daten.ruhen).toBeUndefined();
    expect(x.daten.geweckt.grund).toContain('Ihre Zuordnung');
    const prot = (await db.query<any>(`SELECT daten FROM sek_ereignisse WHERE vorgang = 'v-00000012' AND art = 'vermerk' AND akteur = 'uebergaenge'`)).rows;
    expect(prot.some((p: any) => p.daten.von === 'ruhend' && p.daten.nach === 'offen' && p.daten.erlaubt === true && p.daten.modus === 'verbindlich')).toBe(true);
  });

  test('erledigter Vorgang „nur ablegen“: bleibt erledigt', async () => {
    const r = await zu.elementEntscheiden(zustand, 'm-0000aa03', { art: 'vorgang', vorgang: 'v-00000013', wecken: false }, 'dashboard:biko', jetzt);
    expect(r.status).toBe('erledigt');
    expect((await v('v-00000013')).daten.elemente).toContain('m-0000aa03');
  });

  test('Mandantgrenze: Owner-Post nie in einen Familienvorgang', async () => {
    expect(await fehlerCode(zu.elementEntscheiden(zustand, 'm-0000aa04', { art: 'vorgang', vorgang: 'Fam-Abo' }, 'dashboard:biko', jetzt))).toBe('MANDANTGRENZE');
    expect((await e('m-0000aa04')).vorgang).toBeNull();
  });
});

describe('Neuer Vorgang', () => {
  test('aus genau diesem Element, Felder aus dem Dialog, offen mit Übergang neu → offen (owner)', async () => {
    const r = await zu.elementEntscheiden(zustand, 'm-0000aa04', { art: 'neu', titel: 'MG24 Strom Abschlag 2027', objekt: 'mg24', naechsterSchritt: 'Abschlag prüfen', vorschlag: 'b' }, 'dashboard:biko', jetzt);
    expect(r).toMatchObject({ ok: true, art: 'neu', status: 'offen' });
    const x = await v(r.vorgang!);
    expect(x.daten).toMatchObject({ titel: 'MG24 Strom Abschlag 2027', objekt: 'MG24', naechsterSchritt: 'Abschlag prüfen', vorschlag: 'b', elemente: ['m-0000aa04'] });
    expect((await e('m-0000aa04')).vorgang).toBe(r.vorgang);
    expect(korr.ladeKorrekturen(zustand).find((k) => k.element === 'm-0000aa04')).toMatchObject({ entscheidung: 'neu', art: 'fehler' });
  });
});

describe('Unwichtig und später', () => {
  test('unwichtig: still abgelegt, aus der Liste, auffindbar, zurücknehmbar', async () => {
    const vorher = (await nz.nichtZugeordnet(zustand, { jetzt })).map((x) => x.element);
    expect(vorher).toContain('m-0000aa05');
    await zu.elementEntscheiden(zustand, 'm-0000aa05', { art: 'unwichtig', grund: 'Werbung/Newsletter', text: 'Stadtwerke-Werbung' }, 'dashboard:biko', jetzt);
    const el = await e('m-0000aa05');
    expect(el.status).toBe('abgelegt');
    expect(el.daten.begruendung).toBe('Owner: unwichtig – Werbung/Newsletter: Stadtwerke-Werbung');
    expect((await nz.nichtZugeordnet(zustand, { jetzt })).map((x) => x.element)).not.toContain('m-0000aa05');
    expect((await zu.entschiedeneListe(30, jetzt)).eintraege.map((x) => x.element)).toContain('m-0000aa05');
    /* KI hatte unwichtig → Bestätigung, kein Fehlerbild. */
    expect(korr.ladeKorrekturen(zustand).find((k) => k.element === 'm-0000aa05')?.art).toBe('bestaetigt');
    await zu.entscheidungZuruecknehmen(zustand, 'm-0000aa05', 'dashboard:biko', jetzt);
    expect((await e('m-0000aa05')).status).toBe('netz');
    expect((await nz.nichtZugeordnet(zustand, { jetzt })).map((x) => x.element)).toContain('m-0000aa05');
  });

  test('später: bis zum Datum weg, danach wieder da; lernt nichts', async () => {
    await zu.elementEntscheiden(zustand, 'm-0000aa06', { art: 'spaeter', bis: '2026-12-24' }, 'dashboard:biko', jetzt);
    expect((await nz.nichtZugeordnet(zustand, { jetzt })).map((x) => x.element)).not.toContain('m-0000aa06');
    /* Auch nach 40 Tagen (älter als jede Anzeigedauer) erscheint der Eintrag wieder. */
    const danach = new Date('2027-01-26T08:00:00Z');
    expect((await nz.nichtZugeordnet(zustand, { jetzt: new Date('2026-12-24T08:00:00Z') })).map((x) => x.element)).toContain('m-0000aa06');
    expect((await nz.nichtZugeordnet(zustand, { jetzt: danach })).map((x) => x.element)).toContain('m-0000aa06');
    expect((await e('m-0000aa06')).status).toBe('netz');
    expect(korr.ladeKorrekturen(zustand).some((k) => k.element === 'm-0000aa06')).toBe(false);
    expect(zu.ladeEntscheidungen(zustand).some((x) => x.element === 'm-0000aa06' && x.entscheidung.art === 'spaeter')).toBe(true);
  });

  test('Gesundheitspost lernt wie jede Post (Sperre aufgehoben 22.12.2026)', async () => {
    await zu.elementEntscheiden(zustand, 'm-0000aa08', { art: 'unwichtig', grund: 'nur zur Kenntnis' }, 'dashboard:biko', jetzt);
    expect(korr.ladeKorrekturen(zustand).some((k) => k.element === 'm-0000aa08')).toBe(true);
    const ent = zu.ladeEntscheidungen(zustand).find((x) => x.element === 'm-0000aa08') as any;
    expect(ent).toBeDefined();
    expect(ent.gesundheit).toBeUndefined();
  });
});

describe('Vorschlag und Suche', () => {
  test('Kandidaten mit Treffergrund (ohne Vektor), Vorbelegung aus der KI-Bewertung', async () => {
    const d = await zu.zuordnungsVorschlag('m-0000aa07', { zustand });
    expect(d.kandidaten.length).toBeGreaterThan(0);
    expect(d.kandidaten.length).toBeLessThanOrEqual(3);
    expect(d.kandidaten[0].gruende.length).toBeGreaterThan(0);
    expect(d.kandidaten.every((k) => k.kennung !== 'v-00000014')).toBe(true);   // Mandantgrenze auch im Vorschlag
    expect(d.neu).toMatchObject({ titel: 'MG24 Strom Stadtwerke', naechsterSchritt: 'Rechnung ablegen und buchen', ausKi: true });
  });

  test('Suchfeld findet auch ruhende und erledigte Vorgänge, Familie nur mit Schalter', async () => {
    const t = (await zu.vorgangSuche('MG24')).treffer.map((x) => x.kennung);
    expect(t).toEqual(expect.arrayContaining(['v-00000012', 'v-00000013']));
    expect(t).not.toContain('v-00000014');
    expect((await zu.vorgangSuche('Fam-Abo', { familie: true })).treffer.map((x) => x.kennung)).toEqual(['v-00000014']);
  });
});
