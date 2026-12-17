/**
 * sekretariat/__tests__/belegautomatik.test.ts — Belegautomatik (Owner-Plan 07.12.2026).
 *
 * Geprüft wird, was Geld zwischen Mietern verschieben oder doppelt in die Nebenkosten geben könnte:
 *   - Jede Eindeutigkeitsbedingung einzeln als Negativfall (Objekt, Kostenart, Betrag, Nummer, Datum).
 *   - Doppelbuchung: gleiche Rechnungsnummer, gleicher Betrag, zweiter Lauf, weitergeleitete Mail.
 *   - Gutschrift, NK-Abrechnung an Mieter, Jahresabrechnung, Betrag über der Grenze.
 *   - Zurücknehmen archiviert, und die Automatik bucht danach nicht erneut.
 *   - Bankvorschläge: Abschläge nie, Überlappung nie, zurückgenommene nie wieder.
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { setupTestDb } from './test-db-setup.js';

let cleanup: () => Promise<void>;
let ba: typeof import('../belegautomatik.js');
let db: typeof import('../../../shared/db/index.js');
const zustand = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-beleg-'));
const migration = (...teile: string[]) => readFileSync(path.join(import.meta.dir, '../../..', ...teile), 'utf-8');

/* Ein Rechnungsbeleg wie ihn die KI bewertet; `extra` überschreibt Felder. */
function beleg(kennung: string, vorgang: string, extra: { titel?: string; beleg?: string; typ?: string; objekt?: string | null; betraege?: any[]; nummern?: string[]; art?: string } = {}): any {
  return {
    kennung, typ: extra.typ ?? 'dokument', quelle: 'sharepoint', datum: '2026-12-09T08:00:00.000Z',
    titel: extra.titel ?? '2026-12-04_MG24_Koch Brennstoffe RE 206999 Pellets.pdf', von: '/6-Marktgasse 24/Gebäudeakte',
    status: 'vorschlag', kette: {}, netz: [], vorgang, begruendung: 'x',
    beleg: extra.beleg ?? 'sharepoint:/6-Marktgasse 24/Gebäudeakte/6. Rechnungen/Koch/2026-12-04_Koch.pdf',
    bewertung: {
      art: extra.art ?? 'rechnung', objekt: extra.objekt === undefined ? 'MG24' : extra.objekt, vorschlag: 'a', naechsterSchritt: 'x', relevant: true,
      fakten: {
        betraege: extra.betraege ?? [{ betrag: 1780.5, bezeichnung: 'Netto' }, { betrag: 1905.14, bezeichnung: 'Gesamtbetrag Rechnung 206999' }],
        nummern: extra.nummern ?? ['Rechnungsnummer 206999', 'Kundennummer 48904'], fristen: [], zaehlerstaende: [],
      },
    },
  };
}
const vorgang = (kennung: string, elemente: string[]): any => ({
  kennung, kurz: `K-${kennung}`, titel: `Titel ${kennung}`, objekt: 'MG24', status: 'offen',
  erstellt: '2026-12-09T08:00:00.000Z', aktualisiert: '2026-12-09T08:00:00.000Z', frist: null,
  vorschlag: 'a', naechsterSchritt: 'Beleg ablegen', begruendung: 'x', elemente,
});
const keinUpload: any = async () => { throw new Error('darf nicht hochladen'); };
/* Variante A (Stufe 7): Der feste Weg bucht nur einen maschinell belegten Betrag. Der Belegdatensatz (wie ihn
   belegLesen ablegt) macht das Original im Test „als Text lesbar“, mit dem Bruttobetrag darin. */
function lesbar(kennung: string, betrag: number) {
  const ordner = path.join(zustand, 'belegdaten');
  fs.mkdirSync(ordner, { recursive: true });
  const gedruckt = betrag.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  fs.writeFileSync(path.join(ordner, `${kennung}.json`), JSON.stringify({ lesart: 'text', text: `${'Rechnung '.repeat(20)}\nGesamtbetrag ${gedruckt} EUR`, eingebettet: null, kostenUsd: 0, zeit: 'x' }));
}

async function schreibe(vorgaenge: any[], elemente: any[]) {
  const sp = await import('../speicher.js');
  await sp.schreibeAlles(db as any, { vorgaenge, elemente: Object.fromEntries(elemente.map((e) => [e.kennung, e])) } as any);
}
const buchungen = async () => (await db.query<any>(`SELECT * FROM expense_bookings WHERE source_key LIKE 'auto-sek:%' ORDER BY id`)).rows;
const vorgangDaten = async (id: string) => (await db.query<any>('SELECT daten FROM sek_vorgaenge WHERE id = $1', [id])).rows[0].daten;

beforeAll(async () => {
  const setup = await setupTestDb();
  cleanup = setup.cleanup;
  const p = new pg.Pool({ connectionString: process.env.POSTGRES_URL });
  await p.query('CREATE EXTENSION IF NOT EXISTS btree_gist');
  await p.query(migration('shared/migrations/001_core_tables.sql'));
  await p.query(migration('shared/settings/migrations/035_system_settings.sql'));
  await p.query(migration('modules/assets/migrations/V022__assets_tables.sql'));
  await p.query(migration('modules/assets/migrations/V023__assets_foundation.sql'));
  await p.query(migration('modules/assets/migrations/V024__nk_engine.sql'));
  await p.query(migration('modules/banking/migrations/V027__banking_tables.sql'));
  await p.query(migration('modules/banking/migrations/V040__banking_source_und_buchungsvorschlaege.sql'));
  await p.query(migration('modules/sharepoint/migrations/034_sharepoint_files.sql'));
  await p.query(`
    INSERT INTO properties (code, name, street, postal_code, city, property_type, owner) VALUES
      ('mg24', 'MG24', 'Marktgasse 24', '78532', 'Tuttlingen', 'residential', 'Test'), ('n24', 'N24', 'Nonnenburgstraße 24', '78532', 'Tuttlingen', 'mixed', 'Test');
    -- wie Produktion (angelegt 11.10.2026 per Skript, nicht per Migration)
    INSERT INTO cost_categories (code, name, umlagefaehig_default) VALUES ('niederschlagswasser', 'Niederschlagswasser', true) ON CONFLICT DO NOTHING;
    /* Seit 17.12.2026 (B09) bucht nur noch eine ausdrückliche Ausgabenregel selbst, nicht die Historie: Koch an MG24 als
       bestätigte Regel, damit Doppelbuchungsschutz, Trockenlauf und Rücknahme weiter am festen Weg geprüft werden. */
    INSERT INTO system_settings (key, value) VALUES ('expense_rules', '[{"id":"test-dummy","property":"n24","match":{"counterparty":"nie-treffer"},"cost_category":"wasser","umlagefaehig":true,"service_period":"rechnungsmonat","anteil":1,"sicherheit":"hoch"},{"id":"test-koch","property":"mg24","match":{"counterparty":"Koch Brennstoffe"},"cost_category":"heizung","umlagefaehig":true,"service_period":"lieferdatum","anteil":1,"sicherheit":"hoch"}]');
  `);
  // Historie: Koch zweimal Heizung (eindeutig), Maurer mit zwei verschiedenen Kostenarten (nicht eindeutig).
  const kat = async (code: string) => (await p.query('SELECT id FROM cost_categories WHERE code = $1', [code])).rows[0].id;
  for (const [lieferant, art, betrag, datum] of [
    ['Matthias Koch Brennstoffe, Trossingen', 'heizung', 1844.98, '2026-02-09'],
    ['Matthias Koch Brennstoffe, Trossingen', 'heizung', 1707.61, '2026-04-22'],
    ['H. Maurer GmbH & Co. KG', 'heizung', 1190, '2025-06-01'],
    ['H. Maurer GmbH & Co. KG', 'instandhaltung', 910.35, '2025-07-01'],
  ] as const) {
    await p.query(`INSERT INTO expense_bookings (source_key, property_id, cost_category_id, vendor_name, invoice_date, service_period_start, service_period_end, amount_gross, umlagefaehig)
                   VALUES ($1, 1, $2, $3, $4, $4, $4, $5, true)`, [`hist-${lieferant.slice(0, 5)}-${datum}`, await kat(art), lieferant, datum, betrag]);
  }
  await p.end();
  process.env.SEKRETARIAT_SPEICHER = 'db';
  ba = await import('../belegautomatik.js');
  db = await import('../../../shared/db/index.js');
}, 60000);
afterAll(async () => { await db?.closePool?.(); await cleanup?.(); fs.rmSync(zustand, { recursive: true, force: true }); });

describe('Reine Prüfungen', () => {
  test('Bruttobetrag: Gesamtbetrag vor Brutto; mehrere verschiedene Werte → keiner; Angebot/§35a zählt nie', () => {
    expect(ba.bruttoAus([{ betrag: 100, bezeichnung: 'Netto' }, { betrag: 119, bezeichnung: 'Rechnungsbetrag brutto' }])).toBe(119);
    expect(ba.bruttoAus([{ betrag: 1214.01, bezeichnung: 'Wasser brutto' }, { betrag: 2353.01, bezeichnung: 'Gesamtbetrag brutto' }])).toBe(2353.01);
    expect(ba.bruttoAus([{ betrag: 10, bezeichnung: 'Teil 1 brutto' }, { betrag: 20, bezeichnung: 'Teil 2 brutto' }])).toBeNull();
    expect(ba.bruttoAus([{ betrag: 3272.96, bezeichnung: 'Brutto Rechnung' }, { betrag: 873.76, bezeichnung: 'Absetzbarer Anteil §35a brutto' }])).toBe(3272.96);
    expect(ba.bruttoAus([{ betrag: 230.93, bezeichnung: 'Netto Servicemonteur' }, { betrag: 43.88, bezeichnung: '19 % MwSt.' }])).toBeNull();
    expect(ba.bruttoAus([])).toBeNull();
  });
  test('Rechnungsnummer: „Rechnungsnummer“ bleibt nicht am „Re“ hängen; genau eine, sonst keine', () => {
    expect(ba.rechnungsnummerAus(['Rechnungsnummer 206157', 'Kundennummer 48904'], '')).toBe('206157');
    expect(ba.rechnungsnummerAus(['Rechnungs-Nr. 26115621'], '')).toBe('26115621');
    expect(ba.rechnungsnummerAus(['RE 26115980', 'Kunden-Nr. 1042504'], '')).toBe('26115980');
    expect(ba.rechnungsnummerAus(['26115558'], 'WG: Rechnung Nr. 26115558')).toBe('26115558');
    expect(ba.rechnungsnummerAus(['RE 111111', 'RE 222222'], '')).toBeNull();
    expect(ba.rechnungsnummerAus(['Kundennummer 48904'], 'Neue Dokumente')).toBeNull();
  });
  test('Ausschlüsse: Gutschrift, Storno, NK an Mieter, Ausgangsrechnung, Jahresabrechnung über Betragszeilen', () => {
    expect(ba.ausschlussGrund('Gutschrift 4711')).toMatch(/Gutschrift/);
    expect(ba.ausschlussGrund('2026-11-18_LAP Maurer 26115621 storniert.pdf')).toMatch(/Storno/);
    expect(ba.ausschlussGrund('2026-11-30_N24 NK 2025 W3 Versand.pdf')).toMatch(/Nebenkostenabrechnung/);
    expect(ba.ausschlussGrund('N24/Ferienwohnungen/Ausgangsrechnungen/2263390_Rechnung.pdf')).toMatch(/Ausgangsrechnung/);
    expect(ba.ausschlussGrund('Stadtwerke 12-00 MG24.pdf', ['Gesamtbetrag brutto', 'abzüglich angeforderte Abschläge'])).toMatch(/Jahresabrechnung/);
    expect(ba.ausschlussGrund('ISTA Servicerechnung', ['Versand u. Kommunikation (netto)'])).toBeNull();
  });
  test('Kostenart: nur bei ≥ 2 früheren Buchungen mit immer derselben Kostenart', () => {
    const h = [
      { lieferant: 'Matthias Koch Brennstoffe', kostenart: 'heizung', umlagefaehig: true },
      { lieferant: 'Matthias Koch Brennstoffe', kostenart: 'heizung', umlagefaehig: true },
      { lieferant: 'H. Maurer GmbH', kostenart: 'heizung', umlagefaehig: true },
      { lieferant: 'H. Maurer GmbH', kostenart: 'instandhaltung', umlagefaehig: false },
      { lieferant: 'Elektro Reizner', kostenart: 'instandhaltung', umlagefaehig: false },
    ];
    /* Seit 17.12.2026 (B09): einheitliche Historie ist nur Vergleich, keine feste Kostenart → KI-Weg, Vorschlag. */
    expect(ba.kostenartBestimmen('Koch Brennstoffe RE 1', 'mg24', 100, '2026-12-01', [], h)).toMatchObject({ grund: expect.stringMatching(/Historie: \d+ frühere Buchungen .* als heizung — nur Vergleich/) });
    expect(ba.kostenartBestimmen('Fa. Maurer RE 1', 'mg24', 100, '2026-12-01', [], h)).toMatchObject({ grund: expect.stringMatching(/2 verschiedenen Kostenarten/) });
    expect(ba.kostenartBestimmen('Reizner Rechnung', 'mg24', 100, '2026-12-01', [], h)).toMatchObject({ grund: expect.stringMatching(/erst eine/) });
    expect(ba.kostenartBestimmen('ISTA Servicerechnung', 'mg24', 100, '2026-12-01', [], h)).toMatchObject({ grund: expect.stringMatching(/noch nie gebucht/) });
    // Vorname „Matthias“ allein (z. B. Matthias Bauser im Absender) erkennt keinen Lieferanten.
    expect(ba.kostenartBestimmen('Matthias schickt Rechnung', 'mg24', 100, '2026-12-01', [], h)).toMatchObject({ grund: expect.any(String) });
  });
  test('Kostenart über Regel: nur Lieferdatum-Regeln; Abschlagsregeln laufen über den Bankabgleich', () => {
    const regel = (sp: string): any => ({ id: 'r1', property: 'mg24', match: { counterparty: 'schornstein' }, cost_category: 'schornstein', umlagefaehig: true, service_period: sp, anteil: 1, sicherheit: 'hoch' });
    expect(ba.kostenartBestimmen('Schornsteinfeger RE 9', 'mg24', 70, '2026-12-01', [regel('lieferdatum')], [])).toMatchObject({ kostenart: 'schornstein', grundlage: 'Ausgabenregel r1' });
    expect(ba.kostenartBestimmen('Schornsteinfeger RE 9', 'mg24', 70, '2026-12-01', [regel('rechnungsmonat')], [])).toMatchObject({ grund: expect.stringMatching(/Bankabgleich/) });
    expect(ba.kostenartBestimmen('Schornsteinfeger RE 9', 'n24', 70, '2026-12-01', [regel('lieferdatum')], [])).toMatchObject({ grund: expect.any(String) });
  });
  test('Ablagename nach Aktenplan, ohne Zeichen, die SharePoint ablehnt', () => {
    expect(ba.ablageName('2026-12-04', 'mg24', 'Matthias Koch Brennstoffe, Trossingen', 'RE/206:999')).toBe('2026-12-04_MG24 Matthias Koch Brennstoffe, Rechnung RE 206 999.pdf');
  });
});

describe('Buchen gegen die Datenbank', () => {
  test('Eindeutige Rechnung wird genau einmal gebucht; zweiter Lauf und Mail dazu buchen nicht doppelt', async () => {
    await schreibe(
      [vorgang('v-b0000001', ['d-b0000001']), vorgang('v-b0000002', ['m-b0000002'])],
      [beleg('d-b0000001', 'v-b0000001'),
        beleg('m-b0000002', 'v-b0000002', { typ: 'mail', titel: 'WG: Rechnung Nr. 206999', beleg: 'm-b0000002 (m365)', betraege: [], nummern: ['206999'] })]);
    lesbar('d-b0000001', 1905.14);
    const r1 = await ba.belegautomatik({ zustand, hochladen: keinUpload });
    expect(r1.gebucht).toBe(1);
    const b = await buchungen();
    expect(b).toHaveLength(1);
    /* Lieferantenname aus der Ausgabenregel (fester Weg seit B09, 17.12.2026); bis dahin aus der Historie. */
    expect(b[0]).toMatchObject({ vendor_name: 'Koch Brennstoffe', invoice_number: '206999', amount_gross: '1905.14', umlagefaehig: true });
    expect(b[0].invoice_date.toISOString().slice(0, 10)).toBe('2026-12-04');
    expect(b[0].document_path).toBe('6-Marktgasse 24/Gebäudeakte/6. Rechnungen/Koch/2026-12-04_Koch.pdf');
    expect((await vorgangDaten('v-b0000001')).buchung).toMatchObject({ status: 'gebucht', buchungId: b[0].id });
    expect((await vorgangDaten('v-b0000002')).buchung).toMatchObject({ status: 'gebucht', buchungId: b[0].id });
    const audit = await db.query<any>(`SELECT * FROM audit_log WHERE action = 'expense_booking.auto'`);
    expect(audit.rows).toHaveLength(1);

    const r2 = await ba.belegautomatik({ zustand, hochladen: keinUpload });
    expect(r2.gebucht).toBe(0);
    expect(await buchungen()).toHaveLength(1);
  });

  test('Negativfälle bleiben offen und nennen den Grund', async () => {
    const faelle: Array<[string, any, RegExp]> = [
      ['d-b0000010', { objekt: 'privat' }, /keine Objektrechnung/],
      ['d-b0000011', { titel: '2026-12-04_MG24 Maurer RE 555111.pdf', nummern: ['RE 555111'] }, /verschiedenen Kostenarten/],
      ['d-b0000012', { titel: '2026-12-04_MG24 Koch Gutschrift 206998.pdf', nummern: ['RE 206998'] }, /Gutschrift/],
      ['d-b0000013', { nummern: ['RE 206997'], betraege: [{ betrag: 12000, bezeichnung: 'Gesamtbetrag' }] }, /über der Grenze/],
      ['d-b0000014', { nummern: ['Kundennummer 48904'], titel: '2026-12-04_MG24 Koch Brennstoffe.pdf' }, /Rechnungsnummer/],
      ['d-b0000015', { nummern: ['RE 206996'], betraege: [{ betrag: 1, bezeichnung: 'A brutto' }, { betrag: 2, bezeichnung: 'B brutto' }] }, /Bruttobetrag/],
      ['d-b0000016', { nummern: ['RE 206995'], titel: 'MG24 Koch Brennstoffe RE 206995.pdf' }, /Rechnungsdatum/],
      ['d-b0000017', { nummern: ['RE 206994'], titel: '2026-12-04_MG24 Koch Brennstoffe RE 206994.pdf', betraege: [{ betrag: 1905.14, bezeichnung: 'Gesamtbetrag' }] }, /schon gebucht/],
    ];
    lesbar('d-b0000017', 1905.14);
    const vg = faelle.map(([e], i) => vorgang(`v-b00001${i}0`, [e]));
    await schreibe(vg, faelle.map(([e, x], i) => beleg(e, `v-b00001${i}0`, x)));
    const r = await ba.belegautomatik({ zustand, trocken: true });
    for (const [e, , grund] of faelle) {
      const z = r.zeilen.find((x) => x.element === e);
      // Belege ohne Mietobjekt (privat) liest die Automatik gar nicht erst — sie tauchen nicht auf.
      if (!z) { expect(grund.source).toBe('keine Objektrechnung'); continue; }
      expect(z.ergebnis === 'buchen').toBe(false);
      expect(z.grund).toMatch(grund);
    }
    expect(await buchungen()).toHaveLength(1);
  });

  test('Trockenlauf bucht nichts und ändert keinen Vorgang', async () => {
    await schreibe([vorgang('v-b0000020', ['d-b0000020'])],
      [beleg('d-b0000020', 'v-b0000020', { titel: '2026-12-05_MG24 Koch Brennstoffe RE 207000.pdf', nummern: ['RE 207000'], betraege: [{ betrag: 1500, bezeichnung: 'Gesamtbetrag' }] })]);
    lesbar('d-b0000020', 1500);
    const r = await ba.belegautomatik({ zustand, trocken: true });
    expect(r.zeilen.find((z) => z.element === 'd-b0000020')!.ergebnis).toBe('buchen');
    expect(await buchungen()).toHaveLength(1);
    expect((await vorgangDaten('v-b0000020')).buchung).toBeUndefined();
  });

  test('Zurücknehmen archiviert; danach bucht die Automatik dieselbe Rechnung nicht wieder', async () => {
    const [b] = await buchungen();
    expect(await ba.rueckgaengig(zustand, b.id, 'owner')).toBe(true);
    const nachher = (await db.query<any>('SELECT * FROM expense_bookings WHERE id = $1', [b.id])).rows[0];
    expect(nachher.archived_at).not.toBeNull();
    expect(nachher.source_key).toMatch(/^auto-sek:mg24:206999:zurueck-\d{14}$/);
    expect((await vorgangDaten('v-b0000001')).buchung.status).toBe('zurueckgenommen');
    expect(await ba.rueckgaengig(zustand, b.id, 'owner')).toBe(false);            // zweimal geht nicht
    expect(await ba.rueckgaengig(zustand, 1, 'owner')).toBe(false);               // fremde Buchung nie

    const r = await ba.belegautomatik({ zustand, hochladen: keinUpload });
    const z = r.zeilen.find((x) => x.element === 'd-b0000001')!;
    expect(z.ergebnis).toBe('offen');
    expect(z.grund).toMatch(/zurückgenommen/);
    expect((await db.query(`SELECT 1 FROM expense_bookings WHERE invoice_number = '206999' AND archived_at IS NULL`)).rows).toHaveLength(0);
    expect((await vorgangDaten('v-b0000001')).buchung.status).toBe('zurueckgenommen');
  });

  test('Mail ohne SharePoint-Beleg: genau ein PDF-Anhang wird nach Aktenplan hochgeladen', async () => {
    // Der Upload selbst ist ein Graph-Aufruf; hier zählt, dass Ziel und Name stimmen und nichts ohne Objektordner passiert.
    await db.query(`INSERT INTO sharepoint_files (sp_item_key, name, path, web_url, size, last_modified_at, created_at_remote, site_name, site_id, drive_name, drive_id, synced_at)
                    VALUES ('k1','x.pdf','6-Marktgasse 24/x.pdf','u',1,now(),now(),'bikolino GmbH','s1','Dokumente','d1',now())`);
    const e = beleg('d-b0000030', 'v-b0000030', { beleg: 'dropbox:/Austausch/x.pdf' });
    await expect(ba.ablegen(e, 'mg24', 'Koch', '1', '2026-12-04', keinUpload)).rejects.toThrow();   // ohne Datei (Test) kein stilles „abgelegt“
    const schon = beleg('d-b0000031', 'v-b0000031', { beleg: 'dropbox:/Austausch/x.pdf' });
    await db.query(`INSERT INTO sharepoint_files (sp_item_key, name, path, web_url, size, last_modified_at, created_at_remote, site_name, site_id, drive_name, drive_id, synced_at)
                    VALUES ('k2','2026-12-04_MG24 Koch Rechnung 777888.pdf','6-Marktgasse 24/2-Rechnungen/2026-12-04_MG24 Koch Rechnung 777888.pdf','u',1,now(),now(),'bikolino GmbH','s1','Dokumente','d1',now())`);
    expect(await ba.ablegen(schon, 'mg24', 'Koch', '777888', '2026-12-04', keinUpload))
      .toEqual({ pfad: '6-Marktgasse 24/2-Rechnungen/2026-12-04_MG24 Koch Rechnung 777888.pdf', grund: 'gleichnamige Rechnung liegt bereits in SharePoint' });
  });
});

describe('Bankvorschläge', () => {
  async function vorschlag(regel: string, betrag: number, datum: string, von: string, bis: string, sicherheit = 'hoch'): Promise<number> {
    const kat = (await db.query<any>(`SELECT id FROM cost_categories WHERE code = 'versicherung'`)).rows[0].id;
    return (await db.query<any>(`INSERT INTO expense_booking_proposals (property_id, transaction_id, rule_id, cost_category_id, vendor_name, booking_date, amount_gross, anteil,
          service_period_start, service_period_end, umlagefaehig, sicherheit, begruendung, status)
        VALUES (2, NULL, $1, $2, 'Vohrer', $3, $4, 1, $5, $6, true, $7, 'Test', 'offen') RETURNING id`, [regel, kat, datum, betrag, von, bis, sicherheit])).rows[0].id;
  }
  test('Nur eindeutige Vorschläge werden bestätigt; Abschlag, niedrige Sicherheit und Überlappung bleiben offen', async () => {
    await db.query(`UPDATE system_settings SET value = $1 WHERE key = 'expense_rules'`, [JSON.stringify([
      { id: 'jahr', property: 'n24', match: { counterparty: 'vohrer' }, cost_category: 'versicherung', umlagefaehig: true, service_period: 'kalenderjahr', anteil: 1, sicherheit: 'hoch' },
      { id: 'monat', property: 'n24', match: { counterparty: 'swt' }, cost_category: 'versicherung', umlagefaehig: true, service_period: 'rechnungsmonat', anteil: 1, sicherheit: 'hoch' },
      /* Koch-Regel bleibt für die folgenden Gruppen (fester Weg seit B09, 17.12.2026). */
      { id: 'test-koch', property: 'mg24', match: { counterparty: 'Koch Brennstoffe' }, cost_category: 'heizung', umlagefaehig: true, service_period: 'lieferdatum', anteil: 1, sicherheit: 'hoch' },
    ])]);
    const gut = await vorschlag('jahr', 500, '2026-01-10', '2026-01-01', '2026-12-31');
    const abschlag = await vorschlag('monat', 50, '2026-02-15', '2026-02-01', '2026-02-28');
    const niedrig = await vorschlag('jahr', 40, '2027-01-10', '2027-01-01', '2027-12-31', 'niedrig');
    const ueberlapp = await vorschlag('jahr', 501, '2026-03-10', '2026-01-01', '2026-12-31');

    const t = await ba.bankvorschlaegeAutomatik({ trocken: true });
    expect(t.gebucht).toBe(0);
    expect(t.zeilen.find((z) => z.id === gut)!.ergebnis).toBe('buchen');

    const r = await ba.bankvorschlaegeAutomatik({});
    expect(r.gebucht).toBe(1);
    const status = async (id: number) => (await db.query<any>('SELECT status FROM expense_booking_proposals WHERE id = $1', [id])).rows[0].status;
    expect(await status(gut)).toBe('bestaetigt');
    expect(await status(abschlag)).toBe('offen');
    expect(await status(niedrig)).toBe('offen');
    expect(await status(ueberlapp)).toBe('offen');                 // überlappt mit der eben gebuchten
    expect(r.zeilen.find((z) => z.id === ueberlapp)!.grund).toMatch(/schon gebucht/);

    // Zurücknehmen: Vorschlag wieder offen, aber nie wieder automatisch
    const bid = (await db.query<any>('SELECT expense_booking_id FROM expense_booking_proposals WHERE id = $1', [gut])).rows[0].expense_booking_id;
    expect(await ba.rueckgaengig(zustand, bid, 'owner')).toBe(true);
    expect(await status(gut)).toBe('offen');
    const r2 = await ba.bankvorschlaegeAutomatik({});
    expect(r2.zeilen.find((z) => z.id === gut)).toBeUndefined();
    expect(await status(gut)).toBe('offen');
    const liste = await ba.autoBuchungen(60);
    expect(liste.some((x) => x.quelle === 'rechnung' && x.zurueckgenommen)).toBe(true);
  });
});

describe('KI-Kostenart (Owner 07.12.2026)', () => {
  const codes = new Set(['heizung', 'wasser', 'entwaesserung', 'niederschlagswasser', 'instandhaltung', 'sonstige_betrkv']);
  const antwort = (x: Record<string, unknown> = {}) => JSON.stringify({
    rechnung: true, lieferant: 'H. Maurer GmbH & Co. KG', rechnungsnummer: 'RE 26115980', rechnungsdatum: '2026-12-04', brutto: 531.63,
    positionen: [{ kostenart: 'instandhaltung', umlagefaehig: false, betrag: 531.63, von: '2026-03-08', bis: '2026-03-08', grund: 'Noteinsatz Zündung defekt' }],
    sicher: true, hinweis: 'Reparatur', ...x,
  });

  test('Antwortprüfung: Summe, Codes, Zeitraum, BetrKV-Sperre, Unsicherheit', () => {
    expect(ba.kiAntwortPruefen(antwort(), codes)).toMatchObject({ antwort: { brutto: 531.63, sicher: true } });
    expect(ba.kiAntwortPruefen('```json\n' + antwort() + '\n```', codes)).toHaveProperty('antwort');
    expect(ba.kiAntwortPruefen(antwort({ brutto: 600 }), codes)).toMatchObject({ grund: expect.stringMatching(/ergeben nicht den Bruttobetrag/) });
    expect(ba.kiAntwortPruefen(antwort({ positionen: [{ kostenart: 'erfunden', umlagefaehig: true, betrag: 531.63, von: '2026-03-08', bis: '2026-03-08' }] }), codes))
      .toMatchObject({ grund: expect.stringMatching(/unbekannte Kostenart/) });
    expect(ba.kiAntwortPruefen(antwort({ positionen: [{ kostenart: 'instandhaltung', umlagefaehig: true, betrag: 531.63, von: '2026-03-08', bis: '2026-03-08' }] }), codes))
      .toMatchObject({ antwort: { positionen: [{ umlagefaehig: false }] } });              // Reparatur nie umlagefähig, egal was die KI sagt
    expect(ba.kiAntwortPruefen(antwort({ sicher: false, positionen: [{ kostenart: 'heizung', umlagefaehig: true, betrag: 531.63, von: '2026-03-08', bis: '2026-03-08' }] }), codes))
      .toMatchObject({ antwort: { sicher: false, positionen: [{ umlagefaehig: false }] } }); // unsicher → nicht zu Lasten der Mieter
    expect(ba.kiAntwortPruefen(antwort({ rechnung: false, hinweis: 'Gutschrift' }), codes)).toMatchObject({ grund: expect.stringMatching(/keine Kostenrechnung/) });
    expect(ba.kiAntwortPruefen(antwort({ brutto: 15000, positionen: [{ kostenart: 'heizung', umlagefaehig: true, betrag: 15000, von: '2026-01-01', bis: '2026-01-01' }] }), codes))
      .toMatchObject({ grund: expect.stringMatching(/Grenze/) });
    expect(ba.kiAntwortPruefen(antwort({ positionen: [{ kostenart: 'heizung', umlagefaehig: true, betrag: 531.63, von: '2026-01-01', bis: '2027-06-30' }] }), codes))
      .toMatchObject({ grund: expect.stringMatching(/Leistungszeitraum/) });
    expect(ba.kiAntwortPruefen('kein json', codes)).toMatchObject({ grund: expect.stringMatching(/nicht lesbar/) });
    expect(ba.kiAntwortPruefen('Ich analysiere die Rechnung:\n- Objekt MG24\n\n```json\n' + antwort() + '\n```', codes)).toHaveProperty('antwort');
    expect(ba.kiAntwortPruefen('Herleitung … ' + antwort() + ' Ende.', codes)).toHaveProperty('antwort');
    expect(ba.kiAntwortPruefen('Herleitung ' + antwort().slice(0, 80), codes)).toMatchObject({ grund: expect.stringMatching(/nicht lesbar/) });
  });

  /* Test-KI: liest nur den gemeinten Beleg; alle anderen offenen Belege der Testdatenbank haben „keinen Text“
     und gehen deshalb nicht an die KI — sonst bekäme jeder Beleg dieselbe Antwort. */
  /* Seit der Rechenprüfung (Owner 13.12.2026) muss der Bruttobetrag der Antwort im Beleg stehen — der Testbeleg
     trägt ihn deshalb, wie jede echte Rechnung („Gesamtbetrag 531,63 EUR“). */
  const gedruckt = (json: string) => Number(JSON.parse(json).brutto).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const kiMit = (text: string, nur: string) => ({ ki: async () => ({ text, tokensEin: 1000, tokensAus: 200 }),
    textLesen: async (e: any) => (e.kennung === nur ? `${'Rechnung '.repeat(20)}\nGesamtbetrag ${gedruckt(text)} EUR` : '') });

  test('Lieferant mit wechselnder Kostenart: KI bucht, Reparatur nicht umlagefähig, markiert', async () => {
    await schreibe([vorgang('v-b0000040', ['d-b0000040'])],
      [beleg('d-b0000040', 'v-b0000040', { titel: '2026-12-04_MG24_Fa. Maurer_RE26115980 Noteinsatz.pdf', beleg: 'sharepoint:/6-Marktgasse 24/2-Rechnungen/2026-12-04_Maurer.pdf', nummern: ['RE 26115980'], betraege: [{ betrag: 531.63, bezeichnung: 'Brutto RE 26115980' }] })]);
    const ohneKi = await ba.belegautomatik({ zustand, trocken: true });
    expect(ohneKi.zeilen.find((z) => z.element === 'd-b0000040')!.grund).toMatch(/verschiedenen Kostenarten/);
    const r = await ba.belegautomatik({ zustand, hochladen: keinUpload, ki: kiMit(antwort(), 'd-b0000040') });
    expect(r.kiAufrufe).toBe(1);
    // Variante A: Kostenart von der KI → Vorschlag, nichts gebucht, bis der Owner „Buchen“ bestätigt
    expect(r.zeilen.find((z) => z.element === 'd-b0000040')).toMatchObject({ ergebnis: 'offen', grund: expect.stringMatching(/^Vorschlag \(Kostenart von der KI\)/) });
    expect((await db.query(`SELECT 1 FROM expense_bookings WHERE source_key = 'auto-sek:mg24:re26115980'`)).rows).toHaveLength(0);
    expect((await vorgangDaten('v-b0000040')).buchung).toMatchObject({ status: 'offen', vorschlag: { element: 'd-b0000040', objekt: 'mg24' } });
    expect(await ba.vorschlagBuchen(zustand, 'v-b0000040', 'owner', { hochladen: keinUpload })).toMatchObject({ ok: true });
    const b = (await db.query<any>(`SELECT * FROM expense_bookings WHERE source_key = 'auto-sek:mg24:re26115980'`)).rows[0];
    expect(b).toMatchObject({ umlagefaehig: false, amount_gross: '531.63', invoice_number: 'RE 26115980' });
    expect(b.notes).toMatch(/Kostenart KI/);
    expect((await vorgangDaten('v-b0000040')).buchung).toMatchObject({ status: 'gebucht', ki: true });
  });

  test('Jahresabrechnung: Positionen je Kostenart; Rückgängig nimmt die ganze Rechnung zurück', async () => {
    const jahr = antwort({ lieferant: 'Stadtwerke Tuttlingen GmbH', rechnungsnummer: '0001-ARV-2026-99999', rechnungsdatum: '2026-11-16', brutto: 2353.01,
      positionen: [
        { kostenart: 'wasser', umlagefaehig: true, betrag: 1214.01, von: '2026-01-01', bis: '2026-12-31' },
        { kostenart: 'entwaesserung', umlagefaehig: true, betrag: 1005.10, von: '2026-01-01', bis: '2026-12-31' },
        { kostenart: 'niederschlagswasser', umlagefaehig: true, betrag: 133.90, von: '2026-01-01', bis: '2026-12-31' },
      ] });
    await schreibe([vorgang('v-b0000050', ['d-b0000050'])],
      [beleg('d-b0000050', 'v-b0000050', { titel: '2026-11-16_JB Stadtwerke 12-00 MG24.pdf', beleg: 'sharepoint:/6-Marktgasse 24/2-Rechnungen/2026-11-16_JB Stadtwerke.pdf', nummern: ['Rechnungsnummer 0001-ARV-2026-99999'],
        betraege: [{ betrag: 2353.01, bezeichnung: 'Gesamtbetrag brutto' }, { betrag: -210, bezeichnung: 'abzüglich angeforderte Abschläge' }] })]);
    await ba.belegautomatik({ zustand, hochladen: keinUpload, ki: kiMit(jahr, 'd-b0000050') });
    expect(await ba.vorschlagBuchen(zustand, 'v-b0000050', 'owner', { hochladen: keinUpload })).toMatchObject({ ok: true });
    const pos = (await db.query<any>(`SELECT * FROM expense_bookings WHERE source_key LIKE 'auto-sek:mg24:0001arv202699999%' ORDER BY source_key`)).rows;
    expect(pos.map((x: any) => x.source_key)).toEqual(['auto-sek:mg24:0001arv202699999:p1', 'auto-sek:mg24:0001arv202699999:p2', 'auto-sek:mg24:0001arv202699999:p3']);
    expect(pos.map((x: any) => Number(x.amount_gross))).toEqual([1214.01, 1005.1, 133.9]);

    // dieselbe Abrechnung noch einmal (z. B. als Mail): Zeiträume überlappen → bereits gebucht, nichts doppelt
    await schreibe([vorgang('v-b0000051', ['m-b0000051'])],
      [beleg('m-b0000051', 'v-b0000051', { typ: 'mail', titel: 'Jahresabrechnung Wasser', beleg: 'm-b0000051 (m365)', nummern: [], betraege: [] })]);
    const r = await ba.belegautomatik({ zustand, hochladen: keinUpload, ki: kiMit(jahr.replace('0001-ARV-2026-99999', 'ANDERE-NR-1'), 'm-b0000051') });
    expect(r.zeilen.find((z) => z.element === 'm-b0000051')!.ergebnis).toBe('bereits-gebucht');
    expect((await db.query(`SELECT 1 FROM expense_bookings WHERE invoice_number = 'ANDERE-NR-1'`)).rows).toHaveLength(0);

    expect(await ba.rueckgaengig(zustand, pos[1].id, 'owner')).toBe(true);
    const nachher = (await db.query<any>(`SELECT archived_at FROM expense_bookings WHERE id = ANY($1::int[])`, [pos.map((x: any) => x.id)])).rows;
    expect(nachher.every((x: any) => x.archived_at !== null)).toBe(true);
  });

  test('Dieselbe Rechnung bei zwei Objekten: zweites Objekt bleibt offen', async () => {
    await schreibe([vorgang('v-b0000080', ['d-b0000080'])],
      [beleg('d-b0000080', 'v-b0000080', { objekt: 'n24', titel: '2026-12-04_N24_Fa. Maurer_RE26115980 Noteinsatz.pdf', beleg: 'sharepoint:/N24/2-Rechnungen/2026-12-04_Maurer.pdf', nummern: [], betraege: [] })]);
    const r = await ba.belegautomatik({ zustand, trocken: true, ki: kiMit(antwort(), 'd-b0000080') });   // RE 26115980 ist bei MG24 gebucht
    expect(r.zeilen.find((z) => z.element === 'd-b0000080')).toMatchObject({ ergebnis: 'offen', grund: expect.stringMatching(/Objekt MG24 gebucht/) });
  });

  test('KI unsicher: gebucht, aber nicht umlagefähig und „Kostenart prüfen“', async () => {
    await schreibe([vorgang('v-b0000060', ['d-b0000060'])],
      [beleg('d-b0000060', 'v-b0000060', { titel: '2026-12-05_MG24 ISTA Servicerechnung.pdf', beleg: 'sharepoint:/6-Marktgasse 24/2-Rechnungen/2026-12-05_ISTA.pdf', nummern: ['Rechnungsnummer 046799999'], betraege: [{ betrag: 256.53, bezeichnung: 'Rechnungsbetrag brutto' }] })]);
    await ba.belegautomatik({ zustand, hochladen: keinUpload, ki: kiMit(antwort({ rechnungsnummer: '046799999', brutto: 256.53, sicher: false,
      positionen: [{ kostenart: 'heizung', umlagefaehig: true, betrag: 256.53, von: '2026-01-01', bis: '2026-12-31' }] }), 'd-b0000060') });
    expect((await vorgangDaten('v-b0000060')).buchung.grund ?? (await vorgangDaten('v-b0000060')).buchung.text).toMatch(/KI, unsicher/);
    expect(await ba.vorschlagBuchen(zustand, 'v-b0000060', 'owner', { hochladen: keinUpload })).toMatchObject({ ok: true });
    const b = (await db.query<any>(`SELECT * FROM expense_bookings WHERE source_key = 'auto-sek:mg24:046799999'`)).rows[0];
    expect(b.umlagefaehig).toBe(false);
    expect(b.notes).toMatch(/Kostenart prüfen/);
    expect((await vorgangDaten('v-b0000060')).buchung).toMatchObject({ pruefen: true });
  });

  test('Kein lesbarer Text, harter Ausschluss und KI-Deckel: keine KI-Buchung', async () => {
    await schreibe([vorgang('v-b0000070', ['d-b0000070']), vorgang('v-b0000071', ['d-b0000071'])],
      [beleg('d-b0000070', 'v-b0000070', { titel: '2026-12-06_MG24 Scan.pdf', nummern: [], betraege: [] }),
        beleg('d-b0000071', 'v-b0000071', { titel: '2026-12-06_MG24 Gutschrift Maurer.pdf', nummern: ['RE 4242424'], betraege: [] })]);
    let aufrufe = 0;
    const ki = { ki: async () => { aufrufe++; return { text: antwort(), tokensEin: 1, tokensAus: 1 }; }, textLesen: async () => '' };
    const r = await ba.belegautomatik({ zustand, trocken: true, ki });
    expect(r.zeilen.find((z) => z.element === 'd-b0000070')!.grund).toMatch(/nicht lesbar/);
    expect(r.zeilen.find((z) => z.element === 'd-b0000071')!.grund).toMatch(/Gutschrift/);
    expect(aufrufe).toBe(0);
    const gedeckelt = await ba.belegautomatik({ zustand, trocken: true, ki: kiMit(antwort(), 'd-b0000040'), kiGrenze: 0 });
    expect(gedeckelt.kiAufrufe).toBe(0);
  });

  test('Objekt aus der Lieferadresse (Sperrschrift, Empfänger ≠ Lieferort, Postleitzahl)', () => {
    const objekte = [
      { code: 's28', street: 'Schönhalde 28', postal_code: '78532' }, { code: 'zz5', street: 'Zelterweg 5', postal_code: '78532' },
      { code: 'l19', street: 'Leutenbergstraße 19', postal_code: '78532' }, { code: 'mg24', street: 'Marktgasse 24', postal_code: '78532' },
    ];
    const hilliger = 'Herr\nZelterweg 5\n78532 Tuttlingen\nLieferort:   S ch ö n h a l d e 2 8 7 8 5 3 2 M ö h r i n g e n\nHeizöl 3600 l';
    expect(ba.objektAusAdresse(hilliger, objekte)).toBe('s28');
    expect(ba.objektAusAdresse('Verbrauchsstelle: Leutenbergstr. 19, 2.OG', objekte)).toBe('l19');
    expect(ba.objektAusAdresse('Rechnung an Zelterweg 5, Tuttlingen', objekte)).toBe('zz5');           // nur eine Adresse im Text
    expect(ba.objektAusAdresse('Zelterweg 5 … Marktgasse 24', objekte)).toBeNull();                      // zwei Adressen, kein Lieferort
    expect(ba.objektAusAdresse('Lieferort: Marktgasse 245', objekte)).toBeNull();                        // andere Hausnummer
  });

  test('Rechnung ohne Objekt und ohne Nummer (Hilliger): Objekt aus dem Lieferort, Ersatznummer, gebucht', async () => {
    await schreibe([{ ...vorgang('v-b0000090', ['m-b0000090']), objekt: null }],   // wie im echten Fall: Vorgang ohne Objekt
      [beleg('m-b0000090', 'v-b0000090', { typ: 'mail', objekt: null, titel: 'Rechnung Heizöl', beleg: 'm-b0000090 (m365)', nummern: ['3406115'], betraege: [] })]);
    await db.query(`INSERT INTO properties (code, name, street, postal_code, city, property_type, owner)
                    VALUES ('s28', 'S28', 'Schönhalde 28', '78532', 'Tuttlingen', 'residential', 'Test') ON CONFLICT DO NOTHING`);
    const text = 'Herr\nZelterweg 5\n78532 Tuttlingen\nRechnung über Privatverkauf\nLieferort: Schönhalde 28 78532 Möhringen\nLieferdatum 13.11.2026\nHeizöl 3600 l 1,35 € 4860,00 €';
    const ki = { ki: async () => ({ text: antwort({ lieferant: 'Daniela Sambale (Privatverkauf)', rechnungsnummer: '', rechnungsdatum: '2026-11-04', brutto: 4860,
      positionen: [{ kostenart: 'heizung', umlagefaehig: true, betrag: 4860, von: '2026-11-13', bis: '2026-11-13' }] }), tokensEin: 1, tokensAus: 1 }),
      textLesen: async (e: any) => (e.kennung === 'm-b0000090' ? text : '') };
    const r = await ba.belegautomatik({ zustand, hochladen: keinUpload, ki, nurElemente: ['m-b0000090'] });
    expect(r.geprueft).toBe(1);
    const z = r.zeilen[0];
    expect(z).toMatchObject({ objekt: 's28', ergebnis: 'offen' });
    expect(z.vorschlag).toBeDefined();
    expect(z.grund).toMatch(/Lieferadresse/);
    expect(await ba.vorschlagBuchen(zustand, 'v-b0000090', 'owner', { hochladen: keinUpload })).toMatchObject({ ok: true });
    const b = (await db.query<any>(`SELECT * FROM expense_bookings WHERE source_key = 'auto-sek:s28:ohnenr20261104'`)).rows[0];
    expect(b).toMatchObject({ amount_gross: '4860.00', umlagefaehig: true, invoice_number: 'ohne Nr. 2026-11-04' });
  });

  test('Doppelprüfung: Monatsrechnungen gleichen Betrags sind kein Doppel; gleicher Betrag unter anderer Kostenart bleibt offen', async () => {
    const monat = (nr: string, von: string, bis: string, datum: string) => antwort({ lieferant: 'Vodafone West GmbH', rechnungsnummer: nr, rechnungsdatum: datum, brutto: 77.97,
      positionen: [{ kostenart: 'sonstige_betrkv', umlagefaehig: false, betrag: 77.97, von, bis }] });
    await schreibe([vorgang('v-b00000a0', ['d-b00000a0']), vorgang('v-b00000a1', ['d-b00000a1'])],
      [beleg('d-b00000a0', 'v-b00000a0', { titel: '2026-10-16_MG24 Vodafone.pdf', beleg: 'sharepoint:/6-Marktgasse 24/2-Rechnungen/vf-10.pdf', nummern: [], betraege: [] }),
        beleg('d-b00000a1', 'v-b00000a1', { titel: '2026-11-17_MG24 Vodafone.pdf', beleg: 'sharepoint:/6-Marktgasse 24/2-Rechnungen/vf-11.pdf', nummern: [], betraege: [] })]);
    await ba.belegautomatik({ zustand, hochladen: keinUpload, ki: kiMit(monat('VF-OKT-1', '2026-10-01', '2026-10-31', '2026-10-16'), 'd-b00000a0') });
    expect(await ba.vorschlagBuchen(zustand, 'v-b00000a0', 'owner', { hochladen: keinUpload })).toMatchObject({ ok: true });
    const r = await ba.belegautomatik({ zustand, hochladen: keinUpload, ki: kiMit(monat('VF-NOV-1', '2026-11-01', '2026-11-30', '2026-11-17'), 'd-b00000a1') });
    expect(r.zeilen.find((z) => z.element === 'd-b00000a1')!.vorschlag).toBeDefined();   // kein Doppel: buchbarer Vorschlag

    // Ersatzrechnung: gleicher Betrag wie die schon gebuchte Reparatur RE 26115980 (531,63 €), andere Kostenart
    await schreibe([vorgang('v-b00000a2', ['d-b00000a2'])],
      [beleg('d-b00000a2', 'v-b00000a2', { titel: '2026-12-03_MG24 Maurer Ersatz.pdf', beleg: 'sharepoint:/6-Marktgasse 24/2-Rechnungen/m.pdf', nummern: [], betraege: [] })]);
    const e = await ba.belegautomatik({ zustand, trocken: true, ki: kiMit(antwort({ rechnungsnummer: 'RE 26115999',
      positionen: [{ kostenart: 'heizung', umlagefaehig: false, betrag: 531.63, von: '2026-03-08', bis: '2026-03-08' }] }), 'd-b00000a2') });
    expect(e.zeilen.find((z) => z.element === 'd-b00000a2')).toMatchObject({ ergebnis: 'offen', grund: expect.stringMatching(/anderer Kostenart/) });
  });

  test('Überlappender Zeitraum, anderer Betrag: zweiter Zähler wird gebucht, Handbuchung ohne Nummer bleibt offen', async () => {
    const strom = (nr: string, betrag: number) => antwort({ lieferant: 'Stadtwerke Tuttlingen GmbH', rechnungsnummer: nr, rechnungsdatum: '2026-08-17', brutto: betrag,
      positionen: [{ kostenart: 'heizung', umlagefaehig: false, betrag, von: '2025-08-01', bis: '2026-07-31' }] });
    await schreibe([vorgang('v-b00000b0', ['d-b00000b0']), vorgang('v-b00000b1', ['d-b00000b1'])],
      [beleg('d-b00000b0', 'v-b00000b0', { titel: '2026-08-17_MG24 SWT Zähler 1.pdf', beleg: 'sharepoint:/6-Marktgasse 24/2-Rechnungen/z1.pdf', nummern: [], betraege: [] }),
        beleg('d-b00000b1', 'v-b00000b1', { titel: '2026-08-17_MG24 SWT Zähler 2.pdf', beleg: 'sharepoint:/6-Marktgasse 24/2-Rechnungen/z2.pdf', nummern: [], betraege: [] })]);
    await ba.belegautomatik({ zustand, hochladen: keinUpload, ki: kiMit(strom('ARV-Z1', 263.48), 'd-b00000b0') });
    expect(await ba.vorschlagBuchen(zustand, 'v-b00000b0', 'owner', { hochladen: keinUpload })).toMatchObject({ ok: true });
    const r = await ba.belegautomatik({ zustand, hochladen: keinUpload, ki: kiMit(strom('ARV-Z2', 560.05), 'd-b00000b1') });
    expect(r.zeilen.find((z) => z.element === 'd-b00000b1')!.vorschlag).toBeDefined();   // andere Rechnungsnummer: zweiter Zähler

    // Handbuchung ohne Rechnungsnummer im selben Zeitraum: könnte dieselbe Abrechnung sein → offen
    await db.query(`INSERT INTO expense_bookings (source_key, property_id, cost_category_id, vendor_name, service_period_start, service_period_end, amount_gross, umlagefaehig)
                    VALUES ('hand-test-ohne-nr', (SELECT id FROM properties WHERE code = 'mg24'), (SELECT id FROM cost_categories WHERE code = 'wasser'), 'Stadtwerke', '2025-01-01', '2025-12-31', 999, true)`);
    await schreibe([vorgang('v-b00000b2', ['d-b00000b2'])],
      [beleg('d-b00000b2', 'v-b00000b2', { titel: '2025-12-31_MG24 SWT Wasser.pdf', beleg: 'sharepoint:/6-Marktgasse 24/2-Rechnungen/w.pdf', nummern: [], betraege: [] })]);
    const w = await ba.belegautomatik({ zustand, trocken: true, ki: kiMit(antwort({ lieferant: 'Stadtwerke', rechnungsnummer: 'ARV-W-2025', rechnungsdatum: '2026-01-20', brutto: 1000,
      positionen: [{ kostenart: 'wasser', umlagefaehig: true, betrag: 1000, von: '2025-01-01', bis: '2025-12-31' }] }), 'd-b00000b2') });
    expect(w.zeilen.find((z) => z.element === 'd-b00000b2')).toMatchObject({ ergebnis: 'offen', grund: expect.stringMatching(/ohne Rechnungsnummer/) });
  });

  test('Rechenprüfung (Owner 13.12.2026, Holzmanufaktur): berechneter Betrag, falsche Summe, Scan ohne Text → nicht gebucht', async () => {
    await schreibe([vorgang('v-b00000c0', ['m-b00000c0'])],
      [beleg('m-b00000c0', 'v-b00000c0', { typ: 'mail', titel: 'WG: R26.0234 MG24 Wartung Fenster', beleg: 'm-b00000c0 (m365)', nummern: ['R26.0234'], betraege: [] })]);
    const holz = (x: Record<string, unknown>) => antwort({ lieferant: 'Holzmanufaktur Rottweil GmbH', rechnungsnummer: 'R26.0234', rechnungsdatum: '2026-11-11', brutto: 1876.08,
      positionen: [{ kostenart: 'instandhaltung', umlagefaehig: false, betrag: 1876.08, von: '2026-10-21', bis: '2026-10-21' }], ...x });
    const mailText = 'Hallo Herr Bickel, anbei die Rechnung R26.0234 über netto 1.576,45 € für die Wartung der Fenster. '.repeat(2);
    const mitText = (json: string, text: string) => ({ ki: async () => ({ text: json, tokensEin: 1, tokensAus: 1 }), textLesen: async (e: any) => (e.kennung === 'm-b00000c0' ? text : '') });
    // 1. nur netto in der Mail, KI rechnet brutto aus → nicht gebucht
    let r = await ba.belegautomatik({ zustand, trocken: true, ki: mitText(holz({}), mailText), nurElemente: ['m-b00000c0'] });
    expect(r.zeilen[0]).toMatchObject({ ergebnis: 'offen', grund: expect.stringMatching(/steht nicht im Beleg/) });
    // 2. Netto + USt ergibt nicht brutto → nicht gebucht
    const falsch = 'Rechnung R26.0234 Gesamtsumme exkl. MwSt 1.576,45 EUR zuzüglich 19 % MwSt 299,53 EUR Gesamtsumme 1.876,08 EUR';
    r = await ba.belegautomatik({ zustand, trocken: true, ki: mitText(holz({ netto: 1576.45, ust: 299.53 }), falsch), nurElemente: ['m-b00000c0'] });
    expect(r.zeilen[0]).toMatchObject({ ergebnis: 'offen', grund: expect.stringMatching(/ergibt nicht Brutto/) });
    // 3. richtig gelesen → gebucht wird
    const richtig = falsch.replace('1.876,08', '1.875,98');
    const ok = holz({ brutto: 1875.98, netto: 1576.45, ust: 299.53, positionen: [{ kostenart: 'instandhaltung', umlagefaehig: false, betrag: 1875.98, von: '2026-10-21', bis: '2026-10-21' }] });
    r = await ba.belegautomatik({ zustand, trocken: true, ki: mitText(ok, richtig), nurElemente: ['m-b00000c0'] });
    expect(r.zeilen[0].vorschlag).toBeDefined();   // richtig gelesen → buchbarer Vorschlag (Kostenart von der KI)
  });

  test('Belegdatensatz: ein PDF wird einmal gelesen, danach aus dem Datensatz (keine zweite Bildabschrift)', async () => {
    const ordner = require('node:path').join(zustand, 'belegdaten-test');
    require('node:fs').mkdirSync(ordner, { recursive: true });
    require('node:fs').writeFileSync(require('node:path').join(ordner, 'd-b00000d0.json'),
      JSON.stringify({ lesart: 'bild', text: 'RECHNUNG R26.0234 Gesamtsumme 1.875,98', eingebettet: null, kostenUsd: 0.04, zeit: 'x' }));
    let bild = 0;
    const d = await ba.belegLesen({ kennung: 'd-b00000d0', typ: 'datei' } as any, async () => { bild++; return { text: '', kostenUsd: 0.04 }; }, ordner);
    expect(d).toMatchObject({ lesart: 'bild', kostenUsd: 0 });
    expect(d.text).toMatch(/1\.875,98/);
    expect(bild).toBe(0);
  });
});

describe('Variante A (Umbau Stufe 7, Owner 14.12.2026)', () => {
  test('Fester Weg: Original nicht lesbar oder nur Bildabschrift → Vorschlag; Text mit Betrag → Buchung', async () => {
    const koch = (e: string, nr: string, betrag: number) => beleg(e, `v-${e.slice(2)}`, { titel: `2026-12-07_MG24 Koch Brennstoffe RE ${nr}.pdf`, nummern: [`RE ${nr}`], betraege: [{ betrag, bezeichnung: 'Gesamtbetrag' }] });
    await schreibe([vorgang('v-b00000e0', ['d-b00000e0']), vorgang('v-b00000e1', ['d-b00000e1']), vorgang('v-b00000e2', ['d-b00000e2'])],
      [koch('d-b00000e0', '300001', 1111.11), koch('d-b00000e1', '300002', 1222.22), koch('d-b00000e2', '300003', 1333.33)]);
    // e0: kein Datensatz, Original nicht abrufbar; e1: Scan (Bildabschrift); e2: Text mit Betrag
    const ordner = path.join(zustand, 'belegdaten');
    fs.mkdirSync(ordner, { recursive: true });
    fs.writeFileSync(path.join(ordner, 'd-b00000e1.json'), JSON.stringify({ lesart: 'bild', text: `${'RECHNUNG '.repeat(20)} Gesamtbetrag 1.222,22 EUR`, eingebettet: null, kostenUsd: 0, zeit: 'x' }));
    lesbar('d-b00000e2', 1333.33);
    const r = await ba.belegautomatik({ zustand, hochladen: keinUpload, nurElemente: ['d-b00000e0', 'd-b00000e1', 'd-b00000e2'] });
    const z = (e: string) => r.zeilen.find((x) => x.element === e)!;
    expect(z('d-b00000e0')).toMatchObject({ ergebnis: 'offen', grund: expect.stringMatching(/^Vorschlag \(Original nicht lesbar/) });
    expect(z('d-b00000e1')).toMatchObject({ ergebnis: 'offen', grund: expect.stringMatching(/^Vorschlag \(Betrag nur aus der Bildabschrift/) });
    expect(z('d-b00000e2').ergebnis).toBe('buchen');
    expect((await db.query(`SELECT invoice_number FROM expense_bookings WHERE invoice_number LIKE '30000%' ORDER BY 1`)).rows.map((x: any) => x.invoice_number)).toEqual(['300003']);
    expect((await vorgangDaten('v-b00000e0')).buchung).toMatchObject({ status: 'offen', vorschlag: { element: 'd-b00000e0' } });
    // Bestätigen bucht genau einmal; zweites Bestätigen findet keinen Vorschlag mehr
    expect(await ba.vorschlagBuchen(zustand, 'v-b00000e0', 'owner', { hochladen: keinUpload })).toMatchObject({ ok: true });
    expect((await vorgangDaten('v-b00000e0')).buchung).toMatchObject({ status: 'gebucht', bestaetigt: expect.any(String) });
    expect(await ba.vorschlagBuchen(zustand, 'v-b00000e0', 'owner', { hochladen: keinUpload })).toMatchObject({ ok: false });
    expect((await db.query(`SELECT 1 FROM expense_bookings WHERE invoice_number = '300001'`)).rows).toHaveLength(1);
    const audit = await db.query<any>(`SELECT * FROM audit_log WHERE action = 'buchung.vorschlag-bestaetigt' AND entity_id = 'v-b00000e0'`);
    expect(audit.rows).toHaveLength(1);
  });

  test('NEGATIV 24 h (Owner 15.12.2026): Owner-Ereignis gerade eben → Belegautomatik bucht trotzdem direkt', async () => {
    await schreibe([vorgang('v-b00000f0', ['d-b00000f0'])],
      [beleg('d-b00000f0', 'v-b00000f0', { titel: '2026-12-07_MG24 Koch Brennstoffe RE 300010.pdf', nummern: ['RE 300010'], betraege: [{ betrag: 1444.44, bezeichnung: 'Gesamtbetrag' }] })]);
    lesbar('d-b00000f0', 1444.44);
    await db.query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text) VALUES ('v-b00000f0', 'kommentar', 'dashboard', 'owner', 'erst prüfen')`);
    const r = await ba.belegautomatik({ zustand, hochladen: keinUpload, nurElemente: ['d-b00000f0'] });
    expect(r.zeilen[0].ergebnis).toBe('buchen');
    expect(String(r.zeilen[0].grund ?? '')).not.toMatch(/24 h/);
    expect((await db.query(`SELECT 1 FROM expense_bookings WHERE invoice_number = '300010'`)).rows).toHaveLength(1);
  });

  test('Vorschlag bestätigen prüft neu: inzwischen von Hand gebucht → nicht doppelt', async () => {
    await schreibe([vorgang('v-b00000f1', ['d-b00000f1'])],
      [beleg('d-b00000f1', 'v-b00000f1', { titel: '2026-12-07_MG24 Koch Brennstoffe RE 300020.pdf', nummern: ['RE 300020'], betraege: [{ betrag: 1555.55, bezeichnung: 'Gesamtbetrag' }] })]);
    await ba.belegautomatik({ zustand, hochladen: keinUpload, nurElemente: ['d-b00000f1'] });   // nicht lesbar → Vorschlag
    expect((await vorgangDaten('v-b00000f1')).buchung.vorschlag).toBeDefined();
    await db.query(`INSERT INTO expense_bookings (source_key, property_id, cost_category_id, vendor_name, invoice_number, invoice_date, service_period_start, service_period_end, amount_gross, umlagefaehig)
                    VALUES ('hand-300020', (SELECT id FROM properties WHERE code = 'mg24'), (SELECT id FROM cost_categories WHERE code = 'heizung'), 'Koch', '300020', '2026-12-07', '2026-12-07', '2026-12-07', 1555.55, true)`);
    const b = await ba.vorschlagBuchen(zustand, 'v-b00000f1', 'owner', { hochladen: keinUpload });
    expect(b.ok).toBe(false);
    expect((await db.query(`SELECT 1 FROM expense_bookings WHERE invoice_number = '300020'`)).rows).toHaveLength(1);
  });

  test('Tagesliste: automatische Abschlüsse aus dem Übergangsprotokoll, Owner-Abschlüsse und Abweisungen nicht', async () => {
    await schreibe([vorgang('v-b00000f2', []), vorgang('v-b00000f3', []), vorgang('v-b00000f4', [])], []);
    const vermerk = (v: string, akteur: string, modus = 'verbindlich') => db.query(
      `INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten) VALUES ($1,'vermerk','system','uebergaenge','offen → erledigt',$2::jsonb)`,
      [v, JSON.stringify({ von: 'offen', nach: 'erledigt', akteur, quelle: 'x', erlaubt: true, verstoesse: [], modus })]);
    await vermerk('v-b00000f2', 'schlussregel');
    await vermerk('v-b00000f3', 'owner');
    await vermerk('v-b00000f4', 'zahlungsabgleich', 'abgewiesen');
    const l = await ba.autoSchluesse(60);
    expect(l.map((x) => x.vorgang).filter((x) => x.startsWith('v-b00000f'))).toEqual(['v-b00000f2']);
    expect(l.find((x) => x.vorgang === 'v-b00000f2')).toMatchObject({ kurz: 'K-v-b00000f2', text: expect.stringMatching(/^schlussregel/) });
  });
  test('Automatischer Abschluss ab 10.000 € oder mit KI-Kostenart wird ein Vorschlag (anwenden)', async () => {
    const za = await import('../zahlungsabgleich.js');
    const zahlung = (betrag: number) => ({ betrag, datum: '2026-12-10', konto: 'x', gegenpartei: 'Koch', umsatz: 1 });
    await schreibe([{ ...vorgang('v-b00000f5', []), zahlung: zahlung(12_000) }, { ...vorgang('v-b00000f6', []), zahlung: zahlung(800) },
      { ...vorgang('v-b00000f7', []), zahlung: zahlung(800), buchung: { status: 'gebucht', text: 'x', zeit: 'x', ki: true } }], []);
    const zeit = new Date().toISOString();
    for (const k of ['v-b00000f5', 'v-b00000f6', 'v-b00000f7']) {
      await za.anwenden(zustand, await vorgangDaten(k), { naechsterSchritt: 'Nichts mehr zu tun.', kurzfassung: 'bezahlt' }, true, 'Zahlung eingegangen', () => {}, zeit, 'schlussregel');
    }
    expect(await vorgangDaten('v-b00000f5')).toMatchObject({ status: 'offen', naechsterSchritt: expect.stringMatching(/^Abschluss vorgeschlagen \(Betrag ab 10\.000 €\)/) });
    expect((await vorgangDaten('v-b00000f6')).status).toBe('erledigt');
    expect(await vorgangDaten('v-b00000f7')).toMatchObject({ status: 'offen', naechsterSchritt: expect.stringMatching(/KI/) });
    // Owner schließt immer selbst
    await za.anwenden(zustand, await vorgangDaten('v-b00000f5'), { naechsterSchritt: 'Nichts mehr zu tun.', kurzfassung: 'bezahlt' }, true, 'Owner', () => {}, zeit, 'owner');
    expect((await vorgangDaten('v-b00000f5')).status).toBe('erledigt');
  });
});
