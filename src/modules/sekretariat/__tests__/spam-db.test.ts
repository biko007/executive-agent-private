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
    const r: any = await zu.elementEntscheiden(zustand, 'm-0000ff01', { art: 'spam' }, 'dashboard:biko', jetzt);
    expect(r).toMatchObject({ ok: true, art: 'spam', satz: 'Fremdes Postfach – Absender nur in bikosoc ausgeblendet', mitElemente: ['m-0000ff02'], verschoben: 'fremdes Postfach' });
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
    });
    expect(r.satz).toBe('Abgemeldet und gesperrt');
    expect(r.eintrag).toMatchObject({ verschoben: 'ja', eigenesPostfach: true, abmeldung: { ergebnis: 'abgemeldet', variante: 'a', code: 200 } });
  });
});
