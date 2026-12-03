/**
 * Sekretariat — Datenbank-Akte (speicher.ts, Migration 001, Übernahme).
 * Owner-Entscheidung 03.12.2026. Läuft gegen eine frische Test-Datenbank (C1).
 *
 * Belegt: Umschaltung erst nach der Übernahme, Rundlauf mit Abbild,
 * Zusammenführen bei gleichzeitiger Dashboard-Änderung, Löschen beim
 * Nachbewerten, Verlauf unveränderlich, Auftragsnummer eindeutig,
 * Ruhend-Regel (Owner-Entscheidung 5).
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setupTestDb } from './test-db-setup.js';

let cleanup: () => Promise<void>;
let sp: typeof import('../speicher.js');
let db: typeof import('../../../shared/db/index.js');
let mig: typeof import('../../../../scripts/migrate-sekretariat-json.js');
const zustand = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-speicher-'));

const vorgang = (kennung: string, extra: Record<string, unknown> = {}): any => ({
  kennung, kurz: `K-${kennung}`, titel: `Titel ${kennung}`, objekt: 'MG24', status: 'offen',
  erstellt: '2026-11-01T08:00:00.000Z', aktualisiert: '2026-11-20T08:00:00.000Z', frist: null,
  vorschlag: 'c', naechsterSchritt: 'Antwort entwerfen', begruendung: 'Test', elemente: [`e-${kennung}`], ...extra,
});
const element = (kennung: string, vorgangK: string): any => ({
  kennung, typ: 'mail', quelle: 'm365', datum: '2026-11-20T08:00:00.000Z', titel: 'Betreff', von: 'a@b.de',
  status: 'vorschlag', kette: {}, netz: [], vorgang: vorgangK, begruendung: 'x', beleg: 'id',
});

beforeAll(async () => {
  const setup = await setupTestDb();
  cleanup = setup.cleanup;
  process.env.SEKRETARIAT_SPEICHER = 'db';
  sp = await import('../speicher.js');
  db = await import('../../../shared/db/index.js');
  mig = await import('../../../../scripts/migrate-sekretariat-json.js');
});

afterAll(async () => {
  delete process.env.SEKRETARIAT_SPEICHER;
  fs.rmSync(zustand, { recursive: true, force: true });
  if (cleanup) await cleanup();
});

describe('Sekretariat-Akte in Postgres', () => {
  test('vor der Übernahme gilt weiter der Dateispeicher', async () => {
    expect(await sp.aktiverSpeicher()).toBe('json');
    const s = await sp.ladeStand(zustand);
    expect(s.quelle).toBe('json');
  });

  test('Rundlauf: schreiben, laden, ändern, Abbild', async () => {
    await sp.schreibeAlles(db as any, { vorgaenge: [vorgang('v-00000001'), vorgang('v-00000002')],
      elemente: { 'e-v-00000001': element('e-v-00000001', 'v-00000001'), 'e-v-00000002': element('e-v-00000002', 'v-00000002') } });
    expect(await sp.aktiverSpeicher()).toBe('db');
    const s = await sp.ladeStand(zustand);
    expect(s.quelle).toBe('db');
    expect(s.vorgaenge.length).toBe(2);
    s.vorgaenge[0].naechsterSchritt = 'geändert';
    const r = await sp.sichereStand(zustand, s);
    expect(r.geschrieben).toBe(1);
    const abbild = JSON.parse(fs.readFileSync(path.join(zustand, 'vorgaenge.json'), 'utf-8'));
    expect(abbild.vorgaenge.find((v: any) => v.kennung === 'v-00000001').naechsterSchritt).toBe('geändert');
    const { rows } = await db.query("SELECT kurz, status, objekt FROM sek_vorgaenge WHERE id = 'v-00000001'");
    expect(rows[0]).toEqual({ kurz: 'K-v-00000001', status: 'offen', objekt: 'MG24' });
  });

  test('Dashboard-Änderung während des Laufs bleibt erhalten (Zusammenführen)', async () => {
    const lauf = await sp.ladeStand(zustand);               // Lauf lädt …
    await sp.aendereVorgang(zustand, 'v-00000002', (v) => { v.status = 'erledigt'; v.verweis = 'Dashboard'; }); // … Dashboard schreibt …
    const v = lauf.vorgaenge.find((x) => x.kennung === 'v-00000002')!;
    v.naechsterSchritt = 'neu aus Lauf';                    // … Lauf ändert ein anderes Feld
    const r = await sp.sichereStand(zustand, lauf);
    expect(r.zusammengefuehrt).toEqual(['v-00000002']);
    const { rows } = await db.query("SELECT status, daten FROM sek_vorgaenge WHERE id = 'v-00000002'");
    expect(rows[0].status).toBe('erledigt');
    expect(rows[0].daten.verweis).toBe('Dashboard');
    expect(rows[0].daten.naechsterSchritt).toBe('neu aus Lauf');
    expect(v.status).toBe('erledigt');                      // im selben Objekt zusammengeführt
  });

  test('aendereVorgang liefert null, wenn nichts geändert wird', async () => {
    expect(await sp.aendereVorgang(zustand, 'v-00000001', () => false)).toBeNull();
    expect(await sp.aendereVorgang(zustand, 'v-fehlt000', () => {})).toBeNull();
  });

  test('Nachbewerten: herausgenommenes Element wird gelöscht', async () => {
    const s = await sp.ladeStand(zustand);
    delete s.elemente['e-v-00000002'];
    await sp.sichereStand(zustand, s);
    const { rows } = await db.query("SELECT count(*)::int AS n FROM sek_elemente WHERE id = 'e-v-00000002'");
    expect(rows[0].n).toBe(0);
  });

  test('Verlauf ist nur anhängbar', async () => {
    await db.query("INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text) VALUES ('v-00000001','kommentar','dashboard','owner','x')");
    await expect(db.query("UPDATE sek_ereignisse SET text = 'y'")).rejects.toThrow(/nur anhängbar/);
    await expect(db.query('DELETE FROM sek_ereignisse')).rejects.toThrow(/nur anhängbar/);
  });

  test('eine Auftragsnummer gibt es nur einmal', async () => {
    const sql = "INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, auftrag_nr) VALUES ('v-00000001','uebergabe','dashboard','owner','A-1')";
    await db.query(sql);
    await expect(db.query(sql)).rejects.toThrow(/duplicate key|eindeutig|unique/i);
  });

  test('Ruhend-Regel (Owner-Entscheidung 5)', () => {
    const jetzt = new Date('2026-12-03T12:00:00Z');
    expect(mig.wirdRuhend(vorgang('a', { aktualisiert: '2026-10-01T00:00:00Z' }), jetzt)).toBe(true);
    expect(mig.wirdRuhend(vorgang('b', { aktualisiert: '2026-11-20T00:00:00Z' }), jetzt)).toBe(false);   // jünger als 30 Tage
    expect(mig.wirdRuhend(vorgang('c', { aktualisiert: '2026-10-01T00:00:00Z', frist: '2027-01-10' }), jetzt)).toBe(false);
    expect(mig.wirdRuhend(vorgang('d', { aktualisiert: '2026-10-01T00:00:00Z', fristen: [{ termin: '2026-09-01' }] }), jetzt)).toBe(false);
    expect(mig.wirdRuhend(vorgang('e', { aktualisiert: '2026-10-01T00:00:00Z', status: 'erledigt' }), jetzt)).toBe(false);
  });
});
