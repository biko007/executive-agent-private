/**
 * „wartet“ mit Termin (Owner 11.12.2026 10:49: „Genau, wir brauchen eine Kategorie wartet mit Termin“) gegen eine
 * frische Test-Datenbank (C1).
 *
 * Abgedeckt: Pflichtfelder; eigene Liste statt „Für Sie“; keine Freigabe während des Wartens; Rückmeldung ohne
 * Owner-Aufgabe → wartet (mit/ohne gültigen Termin, mit Owner-Aufgabe → wie bisher, status ok schließt nicht);
 * Wecken durch Umsatz (→ Ergebnis prüfen), durch fremden Umsatz nicht, am Termin → überfällig mit Frist.
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { setupTestDb } from './test-db-setup.js';

let cleanup: () => Promise<void>;
let akte: typeof import('../akte.js');
let warten: typeof import('../warten.js');
let rm: typeof import('../rueckmeldung.js');
let db: typeof import('../../../shared/db/index.js');
const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-warten-'));
const spec = path.join(wurzel, 'spec');
const u = { zustand: path.join(wurzel, 'zustand'), inboxDir: path.join(wurzel, 'inbox'), jetzt: new Date('2026-12-11T10:00:00Z'), kalender: null };
const owner = { sessionId: 'sitzung-1', actor: 'owner' };
const repo = path.join(import.meta.dir, '../../../..');
const migration = (rel: string) => fs.readFileSync(path.join(repo, 'src', rel), 'utf-8');

const vorgang = (kennung: string, kurz: string, extra: Record<string, unknown> = {}): any => ({
  kennung, kurz, titel: `Titel ${kurz}`, objekt: null, mandant: 'privat', status: 'offen',
  erstellt: '2026-11-30T08:00:00.000Z', aktualisiert: '2026-12-09T08:00:00.000Z', frist: '2026-12-22',
  vorschlag: 'd', naechsterSchritt: 'Frist 22.12. anlegen: Rückerstattung prüfen', begruendung: 'Test', elemente: [], ...extra,
});
async function fehlerCode(p: Promise<unknown>): Promise<string> {
  try { await p; return 'KEIN_FEHLER'; } catch (e: any) { return e.code ?? String(e.message); }
}
const zeile = async (kurz: string) => (await akte.liste({ ansicht: 'alle' }, u.jetzt)).vorgaenge.find((z: any) => z.kurz === kurz)!;
async function freigebenUndMelden(kurz: string, kopf: string) {
  const d = await akte.detail(kurz);
  const id = d!.schritte.find((s: any) => s.status === 'offen')!.id;
  const p: any = await akte.vorschau(kurz, id, owner);
  const r: any = await akte.freigeben(kurz, id, p.token, p.body, owner, u);
  fs.mkdirSync(spec, { recursive: true });
  fs.writeFileSync(path.join(spec, `report-${kurz.toLowerCase()}-20261211-1100.md`),
    `---\ntitel: Rückmeldung ${kurz}\n${kopf}\nvorgang: ${d!.vorgang.kennung}\nauftrag: ${r.auftrag}\n---\n# Ergebnis\n`);
  return rm.rueckmeldungen({ specDir: spec, zustand: u.zustand, entwurfSuche: null, jetzt: u.jetzt });
}

beforeAll(async () => {
  const setup = await setupTestDb();
  cleanup = setup.cleanup;
  const p = new pg.Pool({ connectionString: process.env.POSTGRES_URL });
  await p.query(migration('shared/migrations/001_core_tables.sql'));
  await p.query(migration('modules/assets/migrations/V023__assets_foundation.sql').match(/CREATE TABLE IF NOT EXISTS approval_tokens \([\s\S]*?\);/)![0]);
  await p.query(migration('modules/banking/migrations/V027__banking_tables.sql'));
  await p.query(`ALTER TABLE banking_transactions ADD COLUMN IF NOT EXISTS duplicate_of bigint, ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'fints'`);
  await p.query(`INSERT INTO banking_institutions (id, blz, name, fints_url) VALUES (1, 'KK3125', 'Karte', '')`);
  await p.query(`INSERT INTO banking_accounts (id, institution_id, iban, display_name) VALUES (1, 1, 'KARTE-MC-3125', 'Mastercard …3125')`);
  await p.end();
  process.env.SEKRETARIAT_SPEICHER = 'db';
  akte = await import('../akte.js');
  warten = await import('../warten.js');
  rm = await import('../rueckmeldung.js');
  db = await import('../../../shared/db/index.js');
  const sp = await import('../speicher.js');
  await sp.schreibeAlles(db as any, {
    vorgaenge: [
      vorgang('v-0000000a', 'Privat-Storno-Tesla'),
      vorgang('v-0000000b', 'Privat-Ohne-Termin', { frist: '2026-12-08' }),
      vorgang('v-0000000c', 'Privat-Owner-Aufgabe'),
      vorgang('v-0000000d', 'Privat-Wartet-Dashboard', { vorschlag: 'c', naechsterSchritt: 'Antwort entwerfen' }),
      vorgang('v-0000000e', 'Privat-Status-Ok', { vorschlag: 'a', naechsterSchritt: 'Beleg ablegen' }),
    ],
    elemente: {},
  } as any);
}, 60000);
afterAll(async () => { delete process.env.SEKRETARIAT_SPEICHER; await db?.closePool?.(); await cleanup?.(); fs.rmSync(wurzel, { recursive: true, force: true }); });

describe('Wartet… im Vorgang (Owner)', () => {
  test('ohne worauf oder Termin, oder mit vergangenem Termin: abgewiesen, Status bleibt', async () => {
    expect(await fehlerCode(akte.ereignis('Privat-Wartet-Dashboard', { art: 'wartet', datum: '2027-01-10' }, 'owner', u))).toBe('WORAUF_FEHLT');
    expect(await fehlerCode(akte.ereignis('Privat-Wartet-Dashboard', { art: 'wartet', text: 'Antwort Vermieter' }, 'owner', u))).toBe('TERMIN_FEHLT');
    expect(await fehlerCode(akte.ereignis('Privat-Wartet-Dashboard', { art: 'wartet', text: 'Antwort Vermieter', datum: '2026-12-11' }, 'owner', u))).toBe('TERMIN_VERGANGEN');
    expect((await zeile('Privat-Wartet-Dashboard')).status).toBe('offen');
  });

  test('gesetzt: eigene Liste „Wartet“, nicht „Für Sie“; offene Freigabe erlischt, keine neue', async () => {
    expect((await zeile('Privat-Wartet-Dashboard')).ansicht).toBe('fuer-sie');
    await akte.ereignis('Privat-Wartet-Dashboard', { art: 'wartet', text: 'Antwort Hausverwaltung Kleiner zur Kaution', datum: '2027-01-10' }, 'owner', u);
    const z = await zeile('Privat-Wartet-Dashboard');
    expect(z.ansicht).toBe('wartet');
    expect(z.warten).toEqual({ worauf: 'Antwort Hausverwaltung Kleiner zur Kaution', termin: '2027-01-10' });
    expect(await akte.stelleSchritteSicher()).toBe(0);
    const d: any = await akte.detail('Privat-Wartet-Dashboard');
    expect(d.schritte.some((s: any) => s.status === 'offen')).toBe(false);
    expect(d.fristInfo.warten).toMatch(/Wartet auf „Antwort Hausverwaltung Kleiner zur Kaution“ – Termin 10\.01\.2027/);
  });

  test('Owner 13.12.2026: eigene Zahlung nie „wartet“; Wiederholung ohne Änderung schreibt keinen Eintrag', async () => {
    expect(await fehlerCode(akte.ereignis('Privat-Status-Ok', { art: 'wartet', text: 'Zahlung 531,63 € an H. Maurer GmbH (RE 26115980, Zahlungslauf)', datum: '2027-01-10' }, 'cc', u))).toBe('EIGENE_ZAHLUNG');
    expect((await zeile('Privat-Status-Ok')).status).toBe('offen');
    const zaehle = async () => Number((await db.query(`SELECT count(*) n FROM sek_ereignisse WHERE vorgang = 'v-0000000d'`)).rows[0].n);
    const vorher = await zaehle();
    const r: any = await akte.ereignis('Privat-Wartet-Dashboard', { art: 'wartet', text: 'Antwort Hausverwaltung Kleiner zur Kaution', datum: '2027-01-10' }, 'owner', u);
    expect(r.unveraendert).toBe(true);
    expect(await zaehle()).toBe(vorher);
  });

  test('Wieder öffnen beendet das Warten', async () => {
    await akte.ereignis('Privat-Wartet-Dashboard', { art: 'aufwecken' }, 'owner', u);
    const d: any = await akte.detail('Privat-Wartet-Dashboard');
    expect(d.vorgang.status).toBe('offen');
    expect(d.vorgang.warten).toBeUndefined();
    expect(d.vorgang.wartetAuf).toBeUndefined();
  });
});

describe('Rückmeldung von cc', () => {
  test('owner_aufgabe: nein + wartet_auf → „wartet“ mit Termin aus der Frist, nicht „Ergebnis prüfen“', async () => {
    const r = await freigebenUndMelden('Privat-Storno-Tesla', 'status: hinweis\nowner_aufgabe: nein\nwartet_auf: "Zahlungseingang Tesla Rückerstattung Anzahlung Cybertruck 250 €"');
    expect(r.ergebnisse).toBe(1);
    const z = await zeile('Privat-Storno-Tesla');
    expect(z.status).toBe('wartet');
    expect(z.ansicht).toBe('wartet');
    expect(z.warten!.termin).toBe('2026-12-22');
    expect(z.schritt?.status).toBe('pruefen');   // bleibt zum Prüfen, sobald das Warten endet
  });

  test('ohne gültigen Termin (Frist vorbei, kein termin:) → bleibt „Ergebnis prüfen“ mit Vermerk', async () => {
    await freigebenUndMelden('Privat-Ohne-Termin', 'status: hinweis\nowner_aufgabe: nein\nwartet_auf: "Lastschrift Stadtwerke 80 €"');
    const z = await zeile('Privat-Ohne-Termin');
    expect(z.ansicht).toBe('fuer-sie');
    const d: any = await akte.detail('Privat-Ohne-Termin');
    expect(d.zeitleiste.some((x: any) => /ohne gültigen Termin/.test(x.text ?? ''))).toBe(true);
  });

  test('mit Owner-Aufgabe (oder ohne Feld) wie bisher „Ergebnis prüfen“', async () => {
    await freigebenUndMelden('Privat-Owner-Aufgabe', 'status: aktion\nowner_aufgabe: ja\nwartet_auf: "Antwort Vohrer"\ntermin: 2027-01-15');
    expect((await zeile('Privat-Owner-Aufgabe')).ansicht).toBe('fuer-sie');
  });

  test('status ok mit Warten schließt nicht ab, sondern wartet (termin: aus dem Kopf)', async () => {
    const r = await freigebenUndMelden('Privat-Status-Ok', 'status: ok\nowner_aufgabe: nein\nwartet_auf: "Lastschrift EnBW 100,98 €"\ntermin: 2026-12-15');
    expect(r.abgeschlossen).toBe(0);
    const z = await zeile('Privat-Status-Ok');
    expect(z.status).toBe('wartet');
    expect(z.warten!.termin).toBe('2026-12-15');
  });
});

describe('Stundenlauf: wartendePruefen', () => {
  test('fremder Umsatz weckt nichts; passender Umsatz → offen, „Ergebnis prüfen“ mit Hinweis', async () => {
    await db.query(`INSERT INTO banking_transactions (account_id, bank_transaction_id, booking_date, amount, currency, counterparty_name, raw_payload, imported_at)
                    VALUES (1, 'w1', '2026-12-12', 250.00, 'EUR', 'AMAZON', '{}', '2026-12-12T09:00:00Z')`);
    /* Abbuchung desselben Gegenübers (Supercharger) weckt eine Erstattung nicht. */
    await db.query(`INSERT INTO banking_transactions (account_id, bank_transaction_id, booking_date, amount, currency, counterparty_name, raw_payload, imported_at)
                    VALUES (1, 'w0', '2026-12-12', -250.00, 'EUR', 'TESLA SUPERCHARGER', '{}', '2026-12-12T09:00:00Z')`);
    /* Mail von Tesla ohne Stichwort im Betreff (Servicetermin) weckt nicht — Absender zählt beim Warten nicht. */
    await db.query(`INSERT INTO sek_elemente (id, vorgang, status, datum, daten) VALUES ('m-tesla-1', NULL, 'netz', '2026-12-12T08:00:00Z', $1::jsonb)`,
      [JSON.stringify({ kennung: 'm-tesla-1', titel: 'Bestätigung des Mobilservicetermins', von: 'service@tesla.com', datum: '2026-12-12T08:00:00Z' })]);
    let r = await warten.wartendePruefen({ zustand: u.zustand, jetzt: new Date('2026-12-12T10:00:00Z') });
    expect(r.geweckt).toEqual([]);
    await db.query(`INSERT INTO banking_transactions (account_id, bank_transaction_id, booking_date, amount, currency, counterparty_name, raw_payload, imported_at)
                    VALUES (1, 'w2', '2026-12-13', 250.00, 'EUR', 'TESLA GERMANY GMBH', '{}', '2026-12-13T09:00:00Z')`);
    r = await warten.wartendePruefen({ zustand: u.zustand, jetzt: new Date('2026-12-13T10:00:00Z') });
    expect(r.geweckt.map((g) => g.kurz)).toEqual(['Privat-Storno-Tesla']);
    expect(r.geweckt[0].ueberfaellig).toBe(false);
    const z = await zeile('Privat-Storno-Tesla');
    expect(z.status).toBe('offen');
    expect(z.ansicht).toBe('fuer-sie');
    expect(z.kurzfassung).toMatch(/^Eingetroffen – .*TESLA GERMANY/);
  });

  test('Termin erreicht ohne Eingang → überfällig, Frist am Termintag (Jetzt handeln)', async () => {
    const r = await warten.wartendePruefen({ zustand: u.zustand, jetzt: new Date('2026-12-15T06:00:00Z') });
    expect(r.geweckt.map((g) => g.kurz)).toEqual(['Privat-Status-Ok']);
    expect(r.geweckt[0].ueberfaellig).toBe(true);
    const d: any = await akte.detail('Privat-Status-Ok');
    expect(d.vorgang.status).toBe('offen');
    expect(d.vorgang.fristen.some((f: any) => f.termin === '2026-12-15' && /Überfällig: Lastschrift EnBW/.test(f.was))).toBe(true);
    expect(d.vorgang.frist).toBe('2026-12-15');
  });
});
