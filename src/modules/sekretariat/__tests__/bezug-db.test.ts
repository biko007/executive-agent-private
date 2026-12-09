/**
 * Gedächtnis (Owner 03.12.2026): Bezüge, Abschlussvermerk, Chronik — gegen eine frische Test-DB (C1).
 *
 * Belegt:
 *   * Stammbezüge aus Objekten, Einheiten, Fahrzeugen (idempotent)
 *   * automatische Bezüge: Objektfeld, Einheit, Kennzeichen, Absender-Domain, KI-Vorschlag (neu und bekannt)
 *   * Mieter werden nie Person, sondern Einheit
 *   * vom Owner entfernte Zuordnung kommt nicht wieder; Zusammenführen verschiebt Zuordnungen
 *   * Abschlussvermerk für erledigte Vorgänge; Owner-Text wird nie überschrieben
 *   * Chronik je Bezug (mit Unterbezügen) und Vorgeschichte im Auftrag
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { setupTestDb } from './test-db-setup.js';

let cleanup: () => Promise<void>;
let bz: typeof import('../bezug.js');
let ch: typeof import('../chronik.js');
let ab: typeof import('../abschluss.js');
let db: typeof import('../../../shared/db/index.js');
const zustand = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-bezug-'));

const vorgang = (kennung: string, extra: Record<string, unknown> = {}): any => ({
  kennung, kurz: `K-${kennung}`, titel: `Titel ${kennung}`, objekt: null, status: 'offen',
  erstellt: '2026-11-01T08:00:00.000Z', aktualisiert: '2026-11-25T08:00:00.000Z', frist: null,
  vorschlag: 'f', naechsterSchritt: 'Stand', begruendung: 'x', elemente: [`e-${kennung}`], ...extra,
});
const element = (kennung: string, v: string, extra: Record<string, unknown> = {}): any => ({
  kennung, typ: 'mail', quelle: 'm365', datum: '2026-11-24T08:00:00.000Z', titel: 'Betreff', von: 'info@beispiel-firma.de',
  status: 'vorschlag', kette: {}, netz: [], vorgang: v, begruendung: 'x', beleg: 'id',
  bewertung: { art: 'information', vorschlag: 'f', naechsterSchritt: 'x', fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] } },
  ...extra,
});
const ki = (text: string) => async () => ({ text, tokensEin: 100, tokensAus: 50 });
const zuordnung = async (v: string) => (await db.query(
  `SELECT bezug FROM sek_vorgang_bezuege WHERE vorgang = $1 AND entfernt_at IS NULL ORDER BY bezug`, [v])).rows.map((r: any) => r.bezug);

beforeAll(async () => {
  const setup = await setupTestDb();
  cleanup = setup.cleanup;
  const p = new pg.Pool({ connectionString: process.env.POSTGRES_URL });
  /* Minimale Stammdaten-Tabellen (Spalten wie in Produktion, soweit bezug.ts sie liest). */
  await p.query(`
    CREATE TABLE properties (id serial primary key, code text, name text, street text, postal_code text, city text, active boolean);
    CREATE TABLE units (id serial primary key, property_id int, code text);
    CREATE TABLE vehicles (id bigserial primary key, make text, model text, license_plate text, vin text);
    CREATE TABLE vehicle_insurance_policies (id serial primary key, vehicle_id bigint, company text, policy_number text, coverage_type text);
    CREATE TABLE tenants (id serial primary key, first_name text, last_name text, company_name text);
    CREATE TABLE leases (id serial primary key, unit_id int, status text, end_date date);
    CREATE TABLE lease_tenants (lease_id int, tenant_id int);
    CREATE TABLE vehicle_tuev_records (id serial, vehicle_id bigint, inspection_date date, result text, next_due_date date, mileage_km int);
    CREATE TABLE vehicle_service_records (id serial, vehicle_id bigint, service_date date, service_type text, workshop text, cost numeric, mileage_km int);
    INSERT INTO properties (code, name, street, postal_code, city, active) VALUES ('mg24','MG24','Marktgasse 24','78532','Tuttlingen',true);
    INSERT INTO units (property_id, code) VALUES (1,'W1'),(1,'W2');
    INSERT INTO vehicles (id, make, model, license_plate, vin) VALUES (11,'Tesla','Model 3','TUT-ZZ 59E','5YJ3E7EB8KF198073'),(4,'Porsche','911 Turbo','TUT-ZZ 3',null);
    INSERT INTO vehicle_insurance_policies (vehicle_id, company, policy_number, coverage_type) VALUES (11,'Gothaer','36.703.718613','vollkasko');
    INSERT INTO tenants (first_name, last_name) VALUES ('Erika','Mustermieter');
    INSERT INTO leases (unit_id, status) VALUES (2,'active');
    INSERT INTO lease_tenants VALUES (1,1);
    INSERT INTO vehicle_tuev_records (vehicle_id, inspection_date, result, next_due_date, mileage_km) VALUES (11,'2026-11-24','pass','2028-11-30',94268);
  `);
  await p.end();
  process.env.SEKRETARIAT_SPEICHER = 'db';
  bz = await import('../bezug.js');
  ch = await import('../chronik.js');
  ab = await import('../abschluss.js');
  db = await import('../../../shared/db/index.js');
  const sp = await import('../speicher.js');
  await sp.schreibeAlles(db as any, {
    vorgaenge: [
      vorgang('v-0000000a', { objekt: 'MG24', titel: 'MG24 W1 Wasserschaden' }),
      vorgang('v-0000000b', { titel: 'Tesla HU', status: 'erledigt', aktualisiert: '2026-12-01T08:00:00.000Z' }),
      vorgang('v-0000000c', { titel: 'Kabel', objekt: 'privat' }),
      vorgang('v-0000000d', { titel: 'Porsche TUT-ZZ 38 Angebot' }),
    ],
    elemente: {
      'e-v-0000000a': element('e-v-0000000a', 'v-0000000a', { von: 'service@maurer-schramberg.de' }),
      'e-v-0000000b': element('e-v-0000000b', 'v-0000000b', { titel: 'HU-Bericht TUT-ZZ 59E', von: 'rosenheim@dekra.com',
        bewertung: { art: 'information', vorschlag: 'f', naechsterSchritt: 'x', fakten: { betraege: [{ betrag: 115, bezeichnung: 'HU' }], nummern: [], fristen: [], zaehlerstaende: [] } } }),
      'e-v-0000000c': element('e-v-0000000c', 'v-0000000c', { titel: 'Rechnung Kabelanschluss, Mieterin Erika Mustermieter', von: 'rechnung@vodafone.com', bewertung: {
        art: 'rechnung', vorschlag: 'a', naechsterSchritt: 'x', fakten: { betraege: [], nummern: ['402897201'], fristen: [], zaehlerstaende: [] },
        bezuege: [{ art: 'vertrag', titel: 'Vodafone Kabel L19', merkmal: '402897201' }, { art: 'person', titel: 'Erika Mustermieter', merkmal: null }] } }),
      'e-v-0000000d': element('e-v-0000000d', 'v-0000000d', { von: 'kunde@gmail.com' }),
    },
  });
});
afterAll(async () => { await db?.closePool?.(); await cleanup?.(); });

describe('Bezüge', () => {
  test('Stammbezüge aus Objekten, Einheiten, Fahrzeugen, Versicherungen — idempotent', async () => {
    expect(await bz.stammAbgleich()).toBe(6);
    expect(await bz.stammAbgleich()).toBe(6);
    const { rows } = await db.query(`SELECT id, oberbezug FROM sek_bezuege ORDER BY id`);
    expect(rows.map((r: any) => r.id)).toEqual(['einheit:mg24-w1', 'einheit:mg24-w2', 'fahrzeug:11', 'fahrzeug:4', 'objekt:mg24',
      'vertrag:kfz-gothaer-36-703-718613']);
    expect(rows.find((r: any) => r.id === 'einheit:mg24-w1').oberbezug).toBe('objekt:mg24');
  });

  test('automatisch: Objekt, Einheit, Kennzeichen, Firma aus Domain, KI-Vertrag; Mieter → Einheit; kein Zufallstreffer', async () => {
    const r = await bz.bezuegeAbgleichen();
    expect(r.vorgaenge).toBe(4);
    expect(await zuordnung('v-0000000a')).toEqual(['einheit:mg24-w1', 'firma:maurer-schramberg-de', 'objekt:mg24']);
    expect(await zuordnung('v-0000000b')).toEqual(['fahrzeug:11', 'firma:dekra-com']);
    /* Vertrag neu (KI), Mieterin → Einheit MG24 W2 statt Person; „privat“ ist kein Objekt. */
    expect(await zuordnung('v-0000000c')).toEqual(['einheit:mg24-w2', 'firma:vodafone-com', 'vertrag:vodafone-kabel-l19-402897201']);
    /* „TUT-ZZ 38“ ist nicht „TUT-ZZ 3“; gmail.com ist keine Firma. */
    expect(await zuordnung('v-0000000d')).toEqual([]);
    const { rows } = await db.query(`SELECT count(*)::int n FROM sek_bezuege WHERE art = 'person'`);
    expect(rows[0].n).toBe(0);
    expect((await bz.bezuegeAbgleichen()).zuordnungen).toBe(0);     // idempotent
  });

  test('Merkmal eines KI-Vertrags trifft später auch andere Vorgänge (rückwirkend)', async () => {
    await db.query(`UPDATE sek_vorgaenge SET daten = jsonb_set(daten, '{titel}', '"Rechnung Kd-Nr. 402 897 201"') WHERE id = 'v-0000000d'`);
    await bz.bezuegeAbgleichen();
    expect(await zuordnung('v-0000000d')).toContain('vertrag:vodafone-kabel-l19-402897201');
  });

  test('Owner entfernt → Automatik setzt nicht neu; Owner ordnet neu zu; Zusammenführen', async () => {
    await bz.bezugEntfernen('v-0000000a', 'firma:maurer-schramberg-de', 'owner');
    await bz.bezuegeAbgleichen();
    expect(await zuordnung('v-0000000a')).not.toContain('firma:maurer-schramberg-de');
    const r = await bz.bezugZuordnen('K-v-0000000a', { art: 'thema', titel: 'Wasserschaden 2026' }, 'owner');
    expect(r.bezug).toBe('thema:wasserschaden-2026');
    await bz.bezugZuordnen('v-0000000b', { art: 'thema', titel: 'Wasserschäden' }, 'owner');
    await bz.bezugZusammenfuehren('thema:wasserschaeden', 'thema:wasserschaden-2026');
    expect(await zuordnung('v-0000000b')).toContain('thema:wasserschaden-2026');
    expect(await zuordnung('v-0000000b')).not.toContain('thema:wasserschaeden');
    /* Alte Kennung bleibt auflösbar: Zuordnen auf den alten Bezug landet beim Ziel. */
    await bz.bezugZuordnen('v-0000000c', { bezug: 'thema:wasserschaeden' }, 'owner');
    expect(await zuordnung('v-0000000c')).toContain('thema:wasserschaden-2026');
    expect(await bz.bezugZusammenfuehren('objekt:mg24', 'thema:wasserschaden-2026').catch((e) => e.code)).toBe('STAMMDATEN');
    const { rows } = await db.query(`SELECT count(*)::int n FROM sek_ereignisse WHERE art = 'bezug'`);
    expect(rows[0].n).toBe(4);
  });
});

describe('Abschlussvermerk und Chronik', () => {
  test('Vermerk für erledigte Vorgänge, nur einmal; Owner-Text bleibt', async () => {
    const r = await ab.erzeugeAbschluesse({ ki: ki('HU am 24.11.2026 bestanden, geringer Mangel RDKS; 115,00 €. Nächste HU 11/2028.'), zustand });
    expect(r.erzeugt).toBe(1);
    expect((await ab.erzeugeAbschluesse({ ki: ki('anders und länger als zwanzig Zeichen'), zustand })).erzeugt).toBe(0);
    await ab.abschlussSetzen('v-0000000b', 'HU bestanden, RDKS-Mangel erledigt.', 'owner', zustand);
    await db.query(`UPDATE sek_vorgaenge SET daten = jsonb_set(daten, '{aktualisiert}', '"2026-12-05T08:00:00.000Z"') WHERE id = 'v-0000000b'`);
    expect((await ab.erzeugeAbschluesse({ ki: ki('KI darf Owner-Text nicht ersetzen, niemals.'), zustand })).erzeugt).toBe(0);
    const { rows } = await db.query(`SELECT daten->'abschluss' a FROM sek_vorgaenge WHERE id = 'v-0000000b'`);
    expect(rows[0].a).toMatchObject({ quelle: 'owner', text: 'HU bestanden, RDKS-Mangel erledigt.' });
  });

  test('Chronik Fahrzeug mit HU-Daten; Objekt umfasst Einheiten; Textmappe; Vorgeschichte', async () => {
    const c = (await ch.chronik('fahrzeug:11'))!;
    expect(c.vorgaenge.map((v) => v.kennung)).toEqual(['v-0000000b']);
    expect(c.vorgaenge[0]).toMatchObject({ textArt: 'abschluss', text: 'HU bestanden, RDKS-Mangel erledigt.', betrag: 115 });
    expect(c.fachdaten[0].zeilen[0]).toContain('2026-11-24: pass, 94268 km · nächste 2028-11-30');
    /* Belege direkt in der Akte (Owner 07.12.2026) */
    expect(c.vorgaenge[0].belege).toEqual([expect.objectContaining({ kennung: 'e-v-0000000b', typ: 'mail', titel: 'HU-Bericht TUT-ZZ 59E' })]);
    expect(c.unterbezuege.map((u: any) => u.id)).toEqual(['vertrag:kfz-gothaer-36-703-718613']);
    const o = (await ch.chronik('objekt:mg24'))!;
    expect(o.vorgaenge.map((v) => v.kennung).sort()).toEqual(['v-0000000a', 'v-0000000c']);   // c über Einheit W2
    const md = ch.chronikMarkdown(c, new Date('2026-12-03T12:00:00Z'));
    expect(md).toContain('# Akte Tesla Model 3 (TUT-ZZ 59E)');
    expect(md).toContain('Ergebnis: HU bestanden, RDKS-Mangel erledigt.');
    expect(md).toContain('HU-Bericht TUT-ZZ 59E');
    expect(md).not.toContain('Mustermieter');
    const vg = await ch.vorgeschichte('v-0000000a');
    expect(vg.some((z) => z.includes('K-v-0000000b') && z.includes('über Wasserschaden 2026'))).toBe(true);
  });
});

describe('Hauptdomain', () => {
  test('Subdomains und zweistufige Länderendungen', () => {
    expect(bz.basisDomain('x@kundenservice.vodafone.com')).toBe('vodafone.com');
    expect(bz.basisDomain('x@mail.firma.co.uk')).toBe('firma.co.uk');
    expect(bz.basisDomain('x@dfb.de')).toBe('dfb.de');
  });
});

describe('Beleg-Prüfung für KI-Bezüge (Befund Nachzug 03.12.2026)', () => {
  test('verwechselter Bezug wird abgewiesen, belegter angenommen', () => {
    const l19 = 'L19 Strom Jahresabrechnung 2025 SWT W3\nrechnung@swtenergie.de';
    expect(bz.belegt('Kfz-Versicherung Gothaer TUT-ZZ 58E', ['36.703.718613'], l19)).toBe(false);
    expect(bz.belegt('SWT Strom/Gas/Wasser', ['10707956'], l19)).toBe(true);                 // Wort „swt“? nein (3) — „strom“ ja
    expect(bz.belegt('Vodafone Kabel', ['402897201'], 'Ihre Rechnung Kd-Nr. 402 897 201')).toBe(true);   // über die Nummer
    expect(bz.belegt('Bestellung Rechnung', [], 'Bestellung 123, Rechnung')).toBe(false);    // nur Allerweltswörter
  });
});

describe('Titel aus der Bezugsliste', () => {
  test('„Titel [Merkmal]“ wird als bekannter Bezug erkannt, nicht neu angelegt', () => {
    /* Seit 09.12.2026 (Owner: „das nennt sich Heizung ZZ5“) heißt das Thema „Heizung ZZ5“; der KI-Vorschlag im alten
       Listenformat „Soleleitungen ZZ5 [58-692.22]“ muss trotzdem beim bekannten Bezug landen. */
    const b = { id: 'thema:soleleitungen-zz5', art: 'thema' as const, titel: 'Heizung ZZ5', merkmale: ['58-692.22'], quelle: 'auto' as const, oberbezug: null };
    const perKern = new Map([[`thema|${bz.kern(b.titel)}`, b.id], [`*|${bz.kern('58-692.22')}`, b.id]]);
    expect(bz.vorschlagAufloesen({ art: 'thema', titel: 'Soleleitungen ZZ5 [58-692.22]', merkmal: null },
      new Map([[b.id, b]]), perKern, new Map(), 'Genehmigung Soleleitungen ZZ5')).toEqual({ bezug: b.id });
  });
});

/* Owner 07.12.2026: neues Thema der Automatik erst ab zwei Vorgängen. */
describe('Neue Themen erst ab zwei Vorgängen', () => {
  const anlegen = async (id: string, titel: string, thema: string) => {
    const v = vorgang(id, { titel });
    const e = element(`e-${id}`, id, { titel, bewertung: { art: 'information', vorschlag: 'f', naechsterSchritt: 'x',
      fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] }, bezuege: [{ art: 'thema', titel: thema, merkmal: null }] } });
    await db.query(`INSERT INTO sek_vorgaenge (id, kurz, status, daten, erstellt_at) VALUES ($1,$2,'offen',$3::jsonb, now())`, [id, v.kurz, JSON.stringify(v)]);
    await db.query(`INSERT INTO sek_elemente (id, vorgang, status, daten) VALUES ($1,$2,'vorschlag',$3::jsonb)`, [e.kennung, id, JSON.stringify(e)]);
  };
  const themaDa = async (id: string) => (await db.query(`SELECT 1 FROM sek_bezuege WHERE id = $1`, [id])).rows.length === 1;

  test('Einzelnennung legt kein Thema an; zweiter Vorgang legt es an und ordnet beide zu', async () => {
    expect(bz.MIN_VORGAENGE_NEUES_THEMA).toBe(2);
    await anlegen('v-00000101', 'Jagd Bronnen Pachtrechnung', 'Jagd');
    await anlegen('v-00000102', 'Bestellung computeruniverse 6007412724', 'Bestellung computeruniverse 6007412724');
    await bz.bezuegeAbgleichen();
    expect(await themaDa('thema:jagd')).toBe(false);
    expect(await themaDa('thema:bestellung-computeruniverse-6007412724')).toBe(false);
    expect(await zuordnung('v-00000101')).not.toContain('thema:jagd');

    await anlegen('v-00000103', 'Jagd Revierwelt Abo Verlängerung', 'Jagd');
    await bz.bezuegeAbgleichen();
    expect(await themaDa('thema:jagd')).toBe(true);
    expect(await zuordnung('v-00000101')).toContain('thema:jagd');
    expect(await zuordnung('v-00000103')).toContain('thema:jagd');
    expect(await themaDa('thema:bestellung-computeruniverse-6007412724')).toBe(false);
  });

  test('Owner legt ein Thema selbst an: sofort da, auch mit nur einem Vorgang', async () => {
    await bz.bezugZuordnen('v-00000102', { art: 'thema', titel: 'Computer' }, 'owner');
    expect(await zuordnung('v-00000102')).toContain('thema:computer');
  });

  test('Bestehendes Thema ordnet die Automatik weiter schon beim ersten Vorgang zu', async () => {
    await anlegen('v-00000104', 'Jagd Wildschadenmeldung', 'Jagd');
    await bz.bezuegeAbgleichen();
    expect(await zuordnung('v-00000104')).toContain('thema:jagd');
  });
});
