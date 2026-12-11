/**
 * Kalender-Häkchen an Freigabe (Art d) und Wiedervorlage/Ruhen gegen eine frische Test-Datenbank (C1).
 * Owner 11.12.2026 10:42: „Ich möchte nicht generell ein Termin im Kalender anlegen. Aber gut wäre es ein Häkchen …“
 *
 * Negativfälle: ohne Häkchen kein Eintrag; Häkchen nachträglich in den Body geschoben → Freigabe abgewiesen;
 * Häkchen bei anderen Arten wirkungslos; Kalenderfehler hebt die Wiedervorlage nicht auf.
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { setupTestDb } from './test-db-setup.js';
import type { SekKalenderApi } from '../kalender.js';

let cleanup: () => Promise<void>;
let akte: typeof import('../akte.js');
let sp: typeof import('../speicher.js');
let db: typeof import('../../../shared/db/index.js');
const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-kal-'));
const angelegt: any[] = [];
const fake: SekKalenderApi = {
  amTag: async () => angelegt.map((p, i) => ({ id: `ev${i}`, text: p.body.content })),
  anlegen: async (p) => { angelegt.push(p); return `ev${angelegt.length - 1}`; },
};
const u = { zustand: path.join(wurzel, 'zustand'), inboxDir: path.join(wurzel, 'inbox'), jetzt: new Date('2026-12-11T12:00:00Z'), kalender: fake };
const owner = { sessionId: 'sitzung-1', actor: 'owner' };

const vorgang = (kennung: string, kurz: string, extra: Record<string, unknown> = {}): any => ({
  kennung, kurz, titel: `Titel ${kurz}`, objekt: null, mandant: 'privat', status: 'offen',
  erstellt: '2026-12-09T23:07:10.585Z', aktualisiert: '2026-12-09T23:07:10.585Z', frist: '2027-02-01',
  vorschlag: 'd', naechsterSchritt: 'Frist 2027-02-01 anlegen: Passkey einrichten', begruendung: 'Test', elemente: [`e-${kennung}`],
  absender: 'B', ...extra,
});
const element = (kennung: string, vorgangK: string): any => ({
  kennung, typ: 'mail', quelle: 'm365', datum: '2026-12-09T08:00:00.000Z', titel: 'Betreff', von: 'a@b.de',
  status: 'vorschlag', kette: {}, netz: [], vorgang: vorgangK, begruendung: 'x', beleg: 'id',
  bewertung: { art: 'info', vorschlag: 'd', naechsterSchritt: 'x', fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] } },
});
async function fehlerCode(p: Promise<unknown>): Promise<string> {
  try { await p; return 'KEIN_FEHLER'; } catch (e: any) { return e.code ?? String(e.message); }
}
const auftraege = () => (fs.existsSync(u.inboxDir) ? fs.readdirSync(u.inboxDir).filter((f) => f.endsWith('.txt')) : []);
async function offenerSchritt(kennung: string): Promise<number> {
  const d = await akte.detail(kennung);
  return d!.schritte.find((s: any) => s.status === 'offen')!.id;
}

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
      vorgang('v-000000a1', 'Privat-Frist-A'),
      vorgang('v-000000b1', 'Privat-Frist-B'),
      vorgang('v-000000c1', 'Privat-Antwort-C', { vorschlag: 'c' }),
      vorgang('v-000000d1', 'Privat-Wiedervorlage-D', { vorschlag: 'f' }),
    ],
    elemente: Object.fromEntries(['a1', 'b1', 'c1', 'd1'].map((k) => [`e-v-000000${k}`, element(`e-v-000000${k}`, `v-000000${k}`)])),
  });
});

afterAll(async () => {
  delete process.env.SEKRETARIAT_SPEICHER;
  fs.rmSync(wurzel, { recursive: true, force: true });
  if (cleanup) await cleanup();
});

describe('Freigabe „Frist/Termin anlegen“ (d)', () => {
  test('ohne Häkchen: Body ohne Kalender, Auftrag sagt ausdrücklich „Kein Kalendereintrag“; Anzeige nennt Erinnerungen', async () => {
    const id = await offenerSchritt('Privat-Frist-A');
    const p: any = await akte.vorschau('Privat-Frist-A', id, owner);
    expect(p.kalenderMoeglich).toBe(true);
    expect(p.kalender).toBe(false);
    expect(p.body.kalender).toBeUndefined();
    expect(p.auftrag).toContain('Kein Kalendereintrag');
    expect(p.fristInfo.akte.datum).toBe('2027-02-01');
    expect(p.fristInfo.akte.beiFreigabe.erinnerungen.some((e: any) => /Vorwarnung/.test(e.was))).toBe(true);
    await akte.freigeben('Privat-Frist-A', id, p.token, p.body, owner, u);
    const txt = fs.readFileSync(path.join(u.inboxDir, auftraege()[0]), 'utf-8');
    expect(txt).toContain('Kein Kalendereintrag');
    expect(txt).not.toContain('sek-kalender');
    expect(angelegt).toHaveLength(0);
  });

  test('mit Häkchen: Kalender im gebundenen Body, Auftrag mit sek-kalender.ts, Verlauf „mit Kalendereintrag“', async () => {
    const id = await offenerSchritt('Privat-Frist-B');
    const p: any = await akte.vorschau('Privat-Frist-B', id, owner, { kalender: true });
    expect(p.body.kalender).toBe(true);
    expect(p.auftrag).toContain('scripts/sek-kalender.ts --vorgang v-000000b1');
    const vorher = auftraege().length;
    await akte.freigeben('Privat-Frist-B', id, p.token, p.body, owner, u);
    const neu = auftraege().find((f) => f.includes('Privat-Frist-B'))!;
    expect(auftraege().length).toBe(vorher + 1);
    expect(fs.readFileSync(path.join(u.inboxDir, neu), 'utf-8')).toContain('sek-kalender.ts');
    const d = await akte.detail('Privat-Frist-B');
    expect(d!.zeitleiste.some((z: any) => z.art === 'freigabe' && /mit Kalendereintrag/.test(z.text ?? ''))).toBe(true);
  });

  test('Häkchen nachträglich in den Body geschoben → Freigabe abgewiesen (Kennung bindet den Body)', async () => {
    await db.query(`UPDATE sek_vorgaenge SET status = 'offen', daten = jsonb_set(daten, '{status}', '"offen"') WHERE id = 'v-000000a1'`);
    await db.query(`INSERT INTO sek_schritte (vorgang, art, inhalt, inhalt_hash) SELECT vorgang, 'freigabe', inhalt, inhalt_hash FROM sek_schritte WHERE vorgang = 'v-000000a1' LIMIT 1`);
    const id = await offenerSchritt('Privat-Frist-A');
    const p: any = await akte.vorschau('Privat-Frist-A', id, owner);
    const vorher = auftraege().length;
    const code = await fehlerCode(akte.freigeben('Privat-Frist-A', id, p.token, { ...p.body, kalender: true }, owner, u));
    expect(code).toBe('BODY_CHANGED');
    expect(auftraege().length).toBe(vorher);
    /* fremde Sitzung mit gültigem Body: ebenfalls abgewiesen */
    expect(await fehlerCode(akte.freigeben('Privat-Frist-A', id, p.token, p.body, { sessionId: 'fremd', actor: 'x' }, u))).not.toBe('KEIN_FEHLER');
  });

  test('andere Arten: Häkchen wirkungslos', async () => {
    const id = await offenerSchritt('Privat-Antwort-C');
    const p: any = await akte.vorschau('Privat-Antwort-C', id, owner, { kalender: true });
    expect(p.kalenderMoeglich).toBe(false);
    expect(p.body.kalender).toBeUndefined();
    expect(p.auftrag).not.toContain('sek-kalender');
  });
});

describe('Wiedervorlage und Ruhen lassen', () => {
  test('ohne Häkchen kein Eintrag', async () => {
    const n = angelegt.length;
    const r: any = await akte.ereignis('Privat-Wiedervorlage-D', { art: 'wiedervorlage', datum: '2027-01-20' }, 'owner', u);
    expect(r.kalender).toBeUndefined();
    expect(angelegt.length).toBe(n);
  });

  test('mit Häkchen genau ein Eintrag, an der Frist vermerkt; zweites Mal kein zweiter', async () => {
    const n = angelegt.length;
    const r: any = await akte.ereignis('Privat-Wiedervorlage-D', { art: 'wiedervorlage', datum: '2027-01-25', text: 'Antwort Bank?', kalender: true }, 'owner', u);
    expect(r.kalender).toEqual({ ok: true, neu: true });
    expect(angelegt.length).toBe(n + 1);
    expect(angelegt.at(-1).subject).toBe('Wiedervorlage: Titel Privat-Wiedervorlage-D');
    const d: any = await akte.detail('Privat-Wiedervorlage-D');
    const f = d.vorgang.fristen.find((x: any) => x.termin === '2027-01-25');
    expect(f.kalender.id).toBe(`ev${n}`);
    expect(d.fristInfo.fristen.find((x: any) => x.datum === '2027-01-25').kalender).toBe(true);
    const r2: any = await akte.ereignis('Privat-Wiedervorlage-D', { art: 'wiedervorlage', datum: '2027-01-25', kalender: true }, 'owner', u);
    expect(r2.kalender).toEqual({ ok: true, neu: false });
    expect(angelegt.length).toBe(n + 1);
  });

  test('Kalender nicht erreichbar: Wiedervorlage bleibt, Fehler im Verlauf und in der Antwort', async () => {
    const r: any = await akte.ereignis('Privat-Wiedervorlage-D', { art: 'wiedervorlage', datum: '2027-01-28', kalender: true }, 'owner', { ...u, kalender: null });
    expect(r.ok).toBe(true);
    expect(r.kalender.ok).toBe(false);
    const d: any = await akte.detail('Privat-Wiedervorlage-D');
    expect(d.vorgang.fristen.some((x: any) => x.termin === '2027-01-28')).toBe(true);
    expect(d.zeitleiste.some((z: any) => /fehlgeschlagen/.test(z.text ?? ''))).toBe(true);
  });

  test('Ruhen lassen mit Häkchen: Eintrag am Wiedervorlagedatum, am Ruhen vermerkt', async () => {
    const r: any = await akte.ereignis('Privat-Wiedervorlage-D', { art: 'ruhend', datum: '2027-02-10', text: 'Kartenumsatz SWISS ~7.561 €', kalender: true }, 'owner', u);
    expect(r.kalender.ok).toBe(true);
    const d: any = await akte.detail('Privat-Wiedervorlage-D');
    expect(d.vorgang.ruhen.kalender.id).toBeTruthy();
    expect(d.fristInfo.ruhen).toMatch(/spätestens am 10\.02\.2027/);
  });
});
