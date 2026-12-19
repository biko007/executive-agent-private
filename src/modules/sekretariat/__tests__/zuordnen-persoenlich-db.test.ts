/**
 * Knopf „Persönlich“ und Knöpfe an gesendeten Mails (Owner 19.12.2026 06:27, „Greetings“; Teil der Freigabe 17.12.2026 23:27
 * „Nicht zugeordnet mit Knöpfen (…), direkt und mit Lernschleife“) gegen eine frische Test-Datenbank (C1).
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
const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-persoenlich-'));
const zustand = path.join(wurzel, 'sekretariat');
const relevanz = path.join(wurzel, 'mail-register', 'relevanz.json');
const repo = path.join(import.meta.dir, '../../../..');
const jetzt = new Date('2026-12-19T07:00:00Z');
const kontakte = () => JSON.parse(fs.readFileSync(relevanz, 'utf-8')).kontakte as Array<{ name: string; absender: string; persoenlich?: boolean }>;
const e = async (id: string) => (await db.query<any>('SELECT status, vorgang, daten FROM sek_elemente WHERE id = $1', [id])).rows[0];

beforeAll(async () => {
  const setup = await setupTestDb();
  cleanup = setup.cleanup;
  const p = new pg.Pool({ connectionString: process.env.POSTGRES_URL });
  await p.query(fs.readFileSync(path.join(repo, 'src/shared/migrations/001_core_tables.sql'), 'utf-8'));
  await p.end();
  process.env.SEKRETARIAT_SPEICHER = 'db';
  zu = await import('../zuordnen.js');
  nz = await import('../nicht-zugeordnet.js');
  korr = await import('../korrektur.js');
  db = await import('../../../shared/db/index.js');
  const sp = await import('../speicher.js');
  fs.mkdirSync(path.dirname(relevanz), { recursive: true });
  fs.mkdirSync(zustand, { recursive: true });
  fs.writeFileSync(relevanz, JSON.stringify({ version: 1, ownerAdressen: ['jbickel2@yahoo.example'], kontakte: [{ name: 'Hausverwaltung', absender: '@hv\\.example$' }] }, null, 2));
  const basis = { typ: 'mail', quelle: 'yahoo', netz: [], kette: { erfasst: '2026-12-18T03:00:00Z' } };
  await sp.schreibeAlles(db as any, { vorgaenge: [], elemente: {
    /* Eingehender Gruß, „KI 3× nicht bewertbar“ (wie m-96e8d03d). */
    'm-0000ee01': { ...basis, kennung: 'm-0000ee01', datum: '2026-12-18T02:51:28Z', titel: 'Greetings', von: 'freund@example.org', vonName: 'Elvis',
      status: 'netz', begruendung: 'KI 3× nicht bewertbar', fehler: 'Anthropic 400: usage limits', beleg: 'm-0000ee01 (yahoo)' },
    /* Gesendete Antwort, schon als Element vorhanden (Vorfilter „eigene Mail“, ohne `richtung`). */
    'm-0000ee02': { ...basis, kennung: 'm-0000ee02', datum: '2026-12-18T09:00:00Z', titel: 'Re: Greetings', von: 'jbickel2@yahoo.example',
      status: 'abgelegt', vorfilter: 'eigene Mail', begruendung: 'Vorfilter: eigene Mail', beleg: 'm-0000ee02 (yahoo)' },
    /* Eingehend von einem Geschäftskontakt: „persönlich“ legt ab, ändert den Kontakt aber nicht. */
    'm-0000ee04': { ...basis, kennung: 'm-0000ee04', datum: '2026-12-18T10:00:00Z', titel: 'Frohe Weihnachten', von: 'info@hv.example',
      status: 'netz', begruendung: 'Prüfposition', beleg: 'm-0000ee04 (yahoo)', bewertung: { relevant: true, begruendung: 'Gruß' } },
  } } as any);
  fs.writeFileSync(path.join(zustand, 'gesendet-offen.json'), JSON.stringify([
    { element: 'm-0000ee02', postfach: 'Yahoo', betreff: 'Re: Greetings', an: ['Elvis <freund@example.org>'], zeit: '2026-12-18T09:00:00Z', mailId: '<ee02@x>' },
    /* Gesendet, aber noch ohne Element in der Akte. */
    { element: 'm-0000ee03', postfach: 'juergen.bickel@', betreff: 'Kurze Frage', an: ['notar@kanzlei.example'], zeit: '2026-12-18T11:00:00Z', mailId: '<ee03@x>' },
  ]));
}, 60000);
afterAll(async () => { await db?.closePool?.(); await cleanup?.(); fs.rmSync(wurzel, { recursive: true, force: true }); });

const liste = async () => (await nz.nichtZugeordnet(zustand, { jetzt })).map((x) => `${x.art}:${x.element}`);

describe('Knopf „Persönlich“', () => {
  test('Ausgangslage: Gruß als Prüfposition, beide gesendeten Mails als „gesendet“ sichtbar', async () => {
    const l = await liste();
    expect(l).toContain('gesendet:m-0000ee02');
    expect(l).toContain('gesendet:m-0000ee03');
    expect(l.some((x) => x.endsWith('m-0000ee01'))).toBe(true);
  });

  test('eingehend: still abgelegt, Absender wird privater Kontakt, Lernschleife als „unwichtig“-Prüffall', async () => {
    const r: any = await zu.elementEntscheiden(zustand, 'm-0000ee01', { art: 'persoenlich', text: 'Freund' }, 'dashboard:biko', jetzt);
    expect(r).toMatchObject({ ok: true, art: 'persoenlich', kontakt: ['freund@example.org'] });
    const st = await e('m-0000ee01');
    expect(st.status).toBe('abgelegt');
    expect(st.daten.begruendung).toBe('Owner: persönlich – kein Handlungsbedarf: Freund');
    expect(kontakte().at(-1)).toEqual({ name: 'Elvis (persönlich)', absender: '^freund@example\\.org$', persoenlich: true });
    const k = korr.ladeKorrekturen(zustand).at(-1)!;
    expect(k).toMatchObject({ element: 'm-0000ee01', entscheidung: 'unwichtig', art: 'fehler' });
    expect(k.befund).toContain('persönlich');
    expect((await liste()).some((x) => x.endsWith('m-0000ee01'))).toBe(false);
  });

  test('gesendet: Antwort an den persönlichen Kontakt fällt jetzt schon von selbst aus der Liste', async () => {
    expect(await liste()).not.toContain('gesendet:m-0000ee02');
  });

  test('gesendet ohne Element: „Persönlich“ legt das Element an, Empfänger wird privater Kontakt, Liste leer', async () => {
    const r: any = await zu.elementEntscheiden(zustand, 'm-0000ee03', { art: 'persoenlich' }, 'dashboard:biko', jetzt);
    expect(r.kontakt).toEqual(['notar@kanzlei.example']);
    const st = await e('m-0000ee03');
    expect(st.status).toBe('abgelegt');
    expect(st.daten).toMatchObject({ richtung: 'gesendet', titel: 'Kurze Frage', an: ['notar@kanzlei.example'] });
    expect(await liste()).not.toContain('gesendet:m-0000ee03');
  });

  test('Geschäftskontakt bleibt Geschäftskontakt; eigene Adressen werden nie Kontakt', async () => {
    const vorher = kontakte().length;
    const r: any = await zu.elementEntscheiden(zustand, 'm-0000ee04', { art: 'persoenlich' }, 'dashboard:biko', jetzt);
    expect(r.kontakt).toBeUndefined();
    expect(kontakte().length).toBe(vorher);
    expect(zu.persoenlicheKontakteMerken(relevanz, ['jbickel2@yahoo.example', 'x@bikolino.com'], null)).toEqual([]);
  });

  test('auffindbar unter „entschieden“ und zurücknehmbar', async () => {
    const d = await zu.entschiedeneListe(30, jetzt);
    expect(d.eintraege.find((x: any) => x.element === 'm-0000ee01')).toMatchObject({ art: 'persoenlich' });
    await zu.entscheidungZuruecknehmen(zustand, 'm-0000ee01', 'dashboard:biko', jetzt);
    expect((await e('m-0000ee01')).status).toBe('netz');
  });
});

describe('Gesendete Mails: die übrigen Knöpfe', () => {
  test('„Später“ blendet die gesendete Mail bis zum Datum aus; Vorschlag lädt auch ohne Element', async () => {
    fs.writeFileSync(path.join(zustand, 'gesendet-offen.json'), JSON.stringify([
      { element: 'm-0000ee05', postfach: 'juergen.bickel@', betreff: 'Angebot', an: ['a@firma.example'], zeit: '2026-12-18T12:00:00Z', mailId: '<ee05@x>' }]));
    const vs: any = await zu.zuordnungsVorschlag('m-0000ee05', { zustand, zeitMs: 50 });
    expect(vs.element).toMatchObject({ kennung: 'm-0000ee05', titel: 'Angebot' });
    expect(await liste()).toContain('gesendet:m-0000ee05');
    await zu.elementEntscheiden(zustand, 'm-0000ee05', { art: 'spaeter', bis: '2026-12-24' }, 'dashboard:biko', jetzt);
    expect(await liste()).not.toContain('gesendet:m-0000ee05');
  });
});
