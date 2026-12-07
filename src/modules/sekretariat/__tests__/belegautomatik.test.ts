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
    INSERT INTO system_settings (key, value) VALUES ('expense_rules', '[{"id":"test-dummy","property":"n24","match":{"counterparty":"nie-treffer"},"cost_category":"wasser","umlagefaehig":true,"service_period":"rechnungsmonat","anteil":1,"sicherheit":"hoch"}]');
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
    expect(ba.kostenartBestimmen('Koch Brennstoffe RE 1', 'mg24', 100, '2026-12-01', [], h)).toMatchObject({ kostenart: 'heizung' });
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
    const r1 = await ba.belegautomatik({ zustand, hochladen: keinUpload });
    expect(r1.gebucht).toBe(1);
    const b = await buchungen();
    expect(b).toHaveLength(1);
    expect(b[0]).toMatchObject({ vendor_name: 'Matthias Koch Brennstoffe, Trossingen', invoice_number: '206999', amount_gross: '1905.14', umlagefaehig: true });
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
