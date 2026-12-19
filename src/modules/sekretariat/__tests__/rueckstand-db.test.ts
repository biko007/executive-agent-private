/**
 * Rückstand-KI (Owner-Freigabe 19.12.2026 06:54) gegen eine frische Test-Datenbank (C1): still/erledigt werden abgelegt,
 * erledigt mit Vorgang hängt als Information am Vorgang ohne Wecken, offen bleibt sichtbar und steht nach Dringlichkeit vorn,
 * Owner-Entscheidungen und schon zugeordnete Elemente bleiben unberührt.
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { setupTestDb } from './test-db-setup.js';

let cleanup: () => Promise<void>;
let rs: typeof import('../rueckstand.js');
let nz: typeof import('../nicht-zugeordnet.js');
let db: typeof import('../../../shared/db/index.js');
const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-rueckstand-'));
const zustand = path.join(wurzel, 'zustand');
const repo = path.join(import.meta.dir, '../../../..');
const migration = (rel: string) => fs.readFileSync(path.join(repo, 'src', rel), 'utf-8');
const zeit = '2026-12-19T08:00:00.000Z';

const vorgang = (kennung: string, kurz: string, extra: Record<string, unknown> = {}): any => ({
  kennung, kurz, titel: `Titel ${kurz}`, objekt: 'L19', status: 'wartet',
  erstellt: '2026-11-01T08:00:00.000Z', aktualisiert: '2026-12-10T08:00:00.000Z', frist: null,
  vorschlag: 'a', naechsterSchritt: 'Zahlung abwarten', begruendung: 'Test', elemente: [], ...extra,
});
const element = (kennung: string, datum: string, extra: Record<string, unknown> = {}): any => ({
  kennung, typ: 'mail', quelle: 'yahoo', datum, titel: `Post ${kennung}`, von: 'info@firma.example',
  status: 'netz', kette: { erfasst: datum, netz: datum }, netz: [], begruendung: 'KI-first-Nachprüfung',
  kiFirstNachpruefung: { alt: 'KI unwichtig', neu: 'pruefposition', zeit: '2026-12-17T10:00:00Z' },
  bewertung: { relevant: false, begruendung: 'x', objekt: null, vorgang: null, art: 'sonstiges', fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] } },
  ...extra,
});
const u = (x: Partial<import('../rueckstand.js').Urteil>): import('../rueckstand.js').Urteil => ({
  kategorie: 'still', unterart: 'werbung', begruendung: 'Werbung', fundart: 'inhalt', fundstelle: 'Newsletter', vorgang: null,
  neuerVorgang: null, dringlichkeit: null, wasTun: null, frist: null, ...x,
});
const e = async (id: string) => (await db.query<any>('SELECT status, vorgang, daten FROM sek_elemente WHERE id = $1', [id])).rows[0];
const v = async (id: string) => (await db.query<any>('SELECT status, daten FROM sek_vorgaenge WHERE id = $1', [id])).rows[0];

beforeAll(async () => {
  const setup = await setupTestDb();
  cleanup = setup.cleanup;
  const p = new pg.Pool({ connectionString: process.env.POSTGRES_URL });
  await p.query(migration('shared/migrations/001_core_tables.sql'));
  await p.end();
  process.env.SEKRETARIAT_SPEICHER = 'db';
  rs = await import('../rueckstand.js');
  nz = await import('../nicht-zugeordnet.js');
  db = await import('../../../shared/db/index.js');
  const sp = await import('../speicher.js');
  await sp.schreibeAlles(db as any, {
    vorgaenge: [vorgang('v-0000bb01', 'L19-Kabel')],
    elemente: {
      'm-0000bb01': element('m-0000bb01', '2026-12-15T06:00:00.000Z'),
      'm-0000bb02': element('m-0000bb02', '2026-12-14T06:00:00.000Z'),
      'm-0000bb03': element('m-0000bb03', '2026-12-13T06:00:00.000Z'),
      'm-0000bb04': element('m-0000bb04', '2026-12-12T06:00:00.000Z'),
      'm-0000bb05': element('m-0000bb05', '2026-12-16T06:00:00.000Z', { ownerEntscheidung: { art: 'spaeter', bis: '2027-01-05', zeit, von: 'owner' } }),
    },
  } as any);
}, 60000);
afterAll(async () => { await db?.closePool?.(); await cleanup?.(); fs.rmSync(wurzel, { recursive: true, force: true }); });

describe('schreibeUrteil', () => {
  test('still → abgelegt, Vorzustand und Urteil bleiben am Element', async () => {
    expect(await rs.schreibeUrteil('m-0000bb01', u({}), zeit, 'claude-opus-5-5')).toBe('geschrieben');
    const x = await e('m-0000bb01');
    expect(x.status).toBe('abgelegt');
    expect(x.daten.rueckstandVorher.status).toBe('netz');
    expect(x.daten.rueckstand.kategorie).toBe('still');
    expect(x.daten.begruendung).toContain('KI-Rückstand');
  });
  test('erledigt mit Vorgang → Information am Vorgang, Vorgang nicht geweckt', async () => {
    await rs.schreibeUrteil('m-0000bb02', u({ kategorie: 'erledigt', unterart: 'erledigt', fundart: 'zahlung', fundstelle: '25.11.2026 −78,90 €', vorgang: 'v-0000bb01' }), zeit, 'm');
    const x = await e('m-0000bb02');
    expect(x.status).toBe('abgelegt');
    expect(x.daten.vorgang).toBe('v-0000bb01');
    const vv = await v('v-0000bb01');
    expect(vv.status).toBe('wartet');
    expect(vv.daten.elemente).toContain('m-0000bb02');
  });
  test('offen bleibt sichtbar, mit Dringlichkeit vorn in der Liste', async () => {
    await rs.schreibeUrteil('m-0000bb04', u({ kategorie: 'offen', unterart: 'zahlung', dringlichkeit: 1, wasTun: 'Rechnung bezahlen' }), zeit, 'm');
    await rs.schreibeUrteil('m-0000bb03', u({ kategorie: 'unklar', begruendung: 'unlesbar' }), zeit, 'm');
    expect((await e('m-0000bb04')).status).toBe('netz');
    const liste = await nz.nichtZugeordnet(zustand, { jetzt: new Date(zeit) });
    const ids = liste.map((x) => x.element);
    expect(ids[0]).toBe('m-0000bb04');
    expect(liste[0].dringlichkeit).toBe(1);
    expect(liste[0].grund).toStartWith('OFFEN (heute): Rechnung bezahlen');
    expect(ids).toContain('m-0000bb03');
    expect(ids).not.toContain('m-0000bb01');
    expect(ids).not.toContain('m-0000bb02');
  });
  test('Owner-Entscheidung und bereits Bearbeitetes werden nicht angefasst', async () => {
    expect(await rs.schreibeUrteil('m-0000bb05', u({}), zeit, 'm')).toBe('uebersprungen');
    expect(await rs.schreibeUrteil('m-0000bb01', u({}), zeit, 'm')).toBe('uebersprungen');
    expect((await e('m-0000bb05')).status).toBe('netz');
  });
});
