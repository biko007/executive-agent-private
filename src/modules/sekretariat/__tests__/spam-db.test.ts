/**
 * Knopf „Spam“ und „Kein Spam“ (Owner-Auftrag 22.12.2026 16:56/16:57) gegen eine frische Test-Datenbank (C1).
 * Fremdes Postfach (Eltern-GMX): kein Abmelde-Aufruf, kein Verschieben — der Test braucht darum kein Netz.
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
let spam: typeof import('../spam.js');
let korr: typeof import('../korrektur.js');
let db: typeof import('../../../shared/db/index.js');
const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-spam-db-'));
const zustand = path.join(wurzel, 'sekretariat');
const repo = path.join(import.meta.dir, '../../../..');
const jetzt = new Date('2026-12-22T17:00:00Z');
const e = async (id: string) => (await db.query<any>('SELECT status, vorgang, daten FROM sek_elemente WHERE id = $1', [id])).rows[0];
const liste = async () => (await nz.nichtZugeordnet(zustand, { jetzt })).map((x) => x.element);

beforeAll(async () => {
  const setup = await setupTestDb();
  cleanup = setup.cleanup;
  const p = new pg.Pool({ connectionString: process.env.POSTGRES_URL });
  await p.query(fs.readFileSync(path.join(repo, 'src/shared/migrations/001_core_tables.sql'), 'utf-8'));
  await p.end();
  process.env.SEKRETARIAT_SPEICHER = 'db';
  zu = await import('../zuordnen.js');
  nz = await import('../nicht-zugeordnet.js');
  spam = await import('../spam.js');
  korr = await import('../korrektur.js');
  db = await import('../../../shared/db/index.js');
  const sp = await import('../speicher.js');
  fs.mkdirSync(zustand, { recursive: true });
  const basis = { typ: 'mail', quelle: 'gmx', netz: [], kette: { erfasst: '2026-12-21T03:00:00Z' } };
  await sp.schreibeAlles(db as any, { vorgaenge: [], elemente: {
    'm-0000ff01': { ...basis, kennung: 'm-0000ff01', datum: '2026-12-21T08:00:00Z', titel: 'Adventskalender – nur bis 24.12.', von: 'Werbung <news@werbung.example>',
      status: 'netz', begruendung: 'Netz: Frist/Datum mit Aufforderung', beleg: 'm-0000ff01 (gmx)', bewertung: { relevant: false, begruendung: 'Werbe-Newsletter' } },
    'm-0000ff02': { ...basis, kennung: 'm-0000ff02', datum: '2026-12-20T08:00:00Z', titel: 'Kredit ab 0,99 % – Frist 31.12.', von: 'news@werbung.example',
      status: 'netz', begruendung: 'Netz: Beleg-Merkmal', beleg: 'm-0000ff02 (gmx)', bewertung: { relevant: false, begruendung: 'Werbung' } },
    'm-0000ff03': { ...basis, kennung: 'm-0000ff03', datum: '2026-12-20T09:00:00Z', titel: 'Rechnung 4711', von: 'buchhaltung@lieferant.example',
      status: 'netz', begruendung: 'Netz: Beleg-Merkmal', beleg: 'm-0000ff03 (gmx)' },
    'm-0000ff04': { ...basis, typ: 'dokument', quelle: 'dropbox', kennung: 'm-0000ff04', datum: '2026-12-20T09:00:00Z', titel: 'scan.pdf', von: '/Scans',
      status: 'netz', begruendung: 'x', beleg: 'x' },
  } } as any);
}, 60000);
afterAll(async () => { await db?.closePool?.(); await cleanup?.(); fs.rmSync(wurzel, { recursive: true, force: true }); });

describe('Knopf „Spam“', () => {
  test('ein Klick: Eintrag und weitere Post desselben Absenders verschwinden, Absender auf der Liste, fremdes Postfach nur ausgeblendet', async () => {
    expect(await liste()).toEqual(expect.arrayContaining(['m-0000ff01', 'm-0000ff02', 'm-0000ff03']));
    const r: any = await zu.elementEntscheiden(zustand, 'm-0000ff01', { art: 'spam' }, 'dashboard:biko', jetzt,
      { kopf: async () => ({ listUnsubscribe: '<https://werbung.example/u>', listUnsubscribePost: null }) });
    expect(r).toMatchObject({ ok: true, art: 'spam', mitElemente: ['m-0000ff02'], verschoben: 'fremdes Postfach' });
    expect(r.satz).toContain('Fremdes Postfach – nur in bikosoc ausgeblendet; nur Werbung gesperrt');
    expect(spam.ladeSpam(zustand)[0].umfang).toBe('werbung');
    expect(r.abmeldung.ergebnis).toBe('fremdes-postfach');
    expect((await e('m-0000ff01')).status).toBe('abgelegt');
    expect((await e('m-0000ff02')).daten.vorfilter).toBe('Spam');
    const l = await liste();
    expect(l).not.toContain('m-0000ff01');
    expect(l).not.toContain('m-0000ff02');
    expect(l).toContain('m-0000ff03');
    expect(spam.ladeSpam(zustand).map((x) => x.adresse)).toEqual(['news@werbung.example']);
    const k = korr.ladeKorrekturen(zustand).at(-1)!;
    expect(k).toMatchObject({ element: 'm-0000ff01', entscheidung: 'unwichtig', art: 'fehler' });
  });

  test('nur für eingehende Mail mit Absenderadresse', async () => {
    const f = await zu.elementEntscheiden(zustand, 'm-0000ff04', { art: 'spam' }, 'dashboard:biko', jetzt).catch((x) => x);
    expect(f.code).toBe('KEIN_ABSENDER');
  });

  test('„Kein Spam“: Absender von der Liste, Post zurück in die Prüfliste', async () => {
    const r: any = await zu.keinSpam(zustand, 'NEWS@werbung.example', 'dashboard:biko', jetzt);
    expect(r).toMatchObject({ ok: true, adresse: 'news@werbung.example', zurueck: 2 });
    expect(r.postfach).toBeUndefined();   // fremdes Postfach: nichts verschoben, nichts zurückzuholen
    expect(spam.ladeSpam(zustand)).toEqual([]);
    expect((await e('m-0000ff01')).status).toBe('netz');
    expect((await e('m-0000ff02')).daten.vorfilter).toBeUndefined();
    expect(await liste()).toEqual(expect.arrayContaining(['m-0000ff01', 'm-0000ff02']));
    const f = await zu.keinSpam(zustand, 'news@werbung.example', 'dashboard:biko', jetzt).catch((x) => x);
    expect(f.code).toBe('NICHT_GESPERRT');
  });
});

describe('spamAusfuehren (eigenes Postfach, Test-Doppel)', () => {
  test('Abmeldung und Spam-Ordner nur mit Doppeln — kein echter Aufruf', async () => {
    const el: any = { kennung: 'm-0000ff09', quelle: 'yahoo', titel: 'News', von: 'n@shop.example', datum: '2026-12-21T08:00:00Z', messageId: '<x@y>' };
    const r = await zu.spamAusfuehren(zustand, el, 'n@shop.example', 'dashboard:biko', jetzt.toISOString(), {
      kopf: async () => ({ listUnsubscribe: '<https://shop.example/u>', listUnsubscribePost: 'List-Unsubscribe=One-Click' }),
      abmelden: async (w) => { expect(w.variante).toBe('a'); return { ergebnis: 'abgemeldet', code: 200 }; },
      ordner: async (_e, richtung) => { expect(richtung).toBe('hin'); return 'ja'; },
      abmeldeMail: async () => { throw new Error('Variante a gelang – keine Mail'); },
    });
    expect(r.satz).toMatch(/^Abgemeldet; nur Werbung gesperrt/);
    expect(r.eintrag).toMatchObject({ verschoben: 'ja', eigenesPostfach: true, abmeldung: { ergebnis: 'abgemeldet', variante: 'a', code: 200 } });
  });
});

describe('Abmelde-Mail (Test-Doppel, kein echter Versand)', () => {
  const kopf = async () => ({ listUnsubscribe: '<mailto:leave@list.example.org?subject=stop>', listUnsubscribePost: null, an: ['jbickel@yahoo.example'] });
  test('nur nach Owner-Klick, nur von der Empfängeradresse, höchstens eine je Absender', async () => {
    process.env.YAHOO_USER = 'jbickel@yahoo.example';
    const am = await import('../abmelde-mail.js');
    const sp = await import('../speicher.js');
    await sp.schreibeAlles(db as any, { vorgaenge: [], elemente: {
      'm-0000ff10': { typ: 'mail', quelle: 'yahoo', netz: [], kette: {}, kennung: 'm-0000ff10', datum: '2026-12-21T08:00:00Z', titel: 'News', von: 'news@list.example.org', status: 'netz', begruendung: 'x', beleg: 'x' },
    } } as any);
    const gesendet: any[] = [];
    const versand = async (pf: any, n: any) => { gesendet.push({ pf, n }); };
    /* ohne Owner-Entscheidung „spam“ an der Mail: nichts */
    expect((await am.sendeAbmeldeMail(zustand, 'm-0000ff10', 'dashboard:biko', { kopf, versand })).grund).toContain('keine Owner-Entscheidung');
    await zu.elementEntscheiden(zustand, 'm-0000ff10', { art: 'spam' }, 'dashboard:biko', jetzt).catch(() => null);
    /* nicht aus dem Dashboard: nichts */
    expect((await am.sendeAbmeldeMail(zustand, 'm-0000ff10', 'hans-dampf', { kopf, versand })).gesendet).toBe(false);
    /* Newsletter ging an eine andere Adresse: nichts */
    expect((await am.sendeAbmeldeMail(zustand, 'm-0000ff10', 'dashboard:biko', { kopf: async () => ({ ...(await kopf()), an: ['jemand@anders.example'] }), versand })).grund).toContain('ging nicht an');
    const r = await am.sendeAbmeldeMail(zustand, 'm-0000ff10', 'dashboard:biko', { kopf, versand, jetzt });
    expect(r).toEqual({ gesendet: true, an: 'leave@list.example.org', postfach: 'jbickel@yahoo.example' });
    expect(gesendet).toEqual([{ pf: { quelle: 'yahoo', adresse: 'jbickel@yahoo.example' }, n: { an: 'leave@list.example.org', betreff: 'stop', text: '' } }]);
    expect((await am.sendeAbmeldeMail(zustand, 'm-0000ff10', 'dashboard:biko', { kopf, versand, jetzt })).grund).toContain('schon eine Abmelde-Mail');
    expect(gesendet).toHaveLength(1);
    expect(am.ladeAbmeldeMails(zustand)[0]).toMatchObject({ absender: 'news@list.example.org', an: 'leave@list.example.org', postfach: 'jbickel@yahoo.example' });
  });
  test('Tagesgrenze 100', async () => {
    const am = await import('../abmelde-mail.js');
    const datei = path.join(zustand, 'abmelde-mails.jsonl');
    fs.appendFileSync(datei, Array.from({ length: 100 }, (_, i) => JSON.stringify({ zeit: '2026-12-22T10:00:00Z', datum: '2026-12-22', absender: `x${i}@a.example`, an: 'u@a.example', postfach: 'p', element: 'm', von: 'dashboard:biko' })).join('\n') + '\n');
    const sp = await import('../speicher.js');
    await sp.schreibeAlles(db as any, { vorgaenge: [], elemente: {
      'm-0000ff11': { typ: 'mail', quelle: 'yahoo', netz: [], kette: {}, kennung: 'm-0000ff11', datum: '2026-12-21T08:00:00Z', titel: 'News2', von: 'neu@list2.example.org', status: 'abgelegt', begruendung: 'x', beleg: 'x', ownerEntscheidung: { art: 'spam', zeit: 'x', von: 'dashboard:biko' } },
    } } as any);
    const r = await am.sendeAbmeldeMail(zustand, 'm-0000ff11', 'dashboard:biko', { kopf, versand: async () => { throw new Error('darf nicht senden'); }, jetzt });
    expect(r.grund).toContain('Tagesgrenze');
  });
});

describe('Spam-Umfang (Owner 22.12.2026 18:00, Test-Doppel)', () => {
  test('nur Werbung: Post desselben Absenders ohne Abmelde-Kopf bleibt; ganz: alles verschwindet', async () => {
    const sp = await import('../speicher.js');
    const b = { typ: 'mail', quelle: 'gmx', netz: [], kette: {}, status: 'netz', begruendung: 'x', beleg: 'x' };
    await sp.schreibeAlles(db as any, { vorgaenge: [], elemente: {
      'm-0000ff20': { ...b, kennung: 'm-0000ff20', datum: '2026-12-21T08:00:00Z', titel: 'Sale', von: 'shop@haendler.example' },
      'm-0000ff21': { ...b, kennung: 'm-0000ff21', datum: '2026-12-21T09:00:00Z', titel: 'Ihre Bestellung 4711', von: 'shop@haendler.example' },
      'm-0000ff22': { ...b, kennung: 'm-0000ff22', datum: '2026-12-21T08:00:00Z', titel: 'Gewinn!', von: 'x@spam.example' },
      'm-0000ff23': { ...b, kennung: 'm-0000ff23', datum: '2026-12-21T09:00:00Z', titel: 'Rechnung', von: 'x@spam.example' },
    } } as any);
    const kopf = async (x: any) => ({ listUnsubscribe: ['m-0000ff20'].includes(x.kennung) ? '<https://haendler.example/u>' : null, listUnsubscribePost: null });
    const r1: any = await zu.elementEntscheiden(zustand, 'm-0000ff20', { art: 'spam' }, 'dashboard:biko', jetzt, { kopf });
    expect(r1.mitElemente).toEqual([]);
    expect((await e('m-0000ff21')).status).toBe('netz');
    expect(r1.satz).toContain('nur Werbung gesperrt');
    const r2: any = await zu.elementEntscheiden(zustand, 'm-0000ff22', { art: 'spam' }, 'dashboard:biko', jetzt, { kopf });
    expect(r2.mitElemente).toEqual(['m-0000ff23']);
    expect(r2.satz).toContain('Absender ganz gesperrt – auch Bestätigungen und Rechnungen von dieser Adresse');
    const l = spam.ladeSpam(zustand);
    expect(l.find((x: any) => x.adresse === 'shop@haendler.example')?.umfang).toBe('werbung');
    expect(l.find((x: any) => x.adresse === 'x@spam.example')?.umfang).toBe('ganz');
  });
});
