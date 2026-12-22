/** Zahlungslauf (Owner 09.12.2026: „Zahlungslauf bauen“) — Prüfung der KI-Angabe, Blöcke, Briefingzeile; Gesundheit wie jeder Vorgang (22.12.2026). */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { setupTestDb } from './test-db-setup.js';
import { betraegeImText, bildeListe, planHash, pruefePlan, wochentagBerlin, zahlungsZeile, type Zahlungsplan } from '../zahlungslauf.js';

const v = (kennung: string, schritt: string, plan: Partial<Zahlungsplan> | null, extra: Record<string, unknown> = {}): any => {
  const x: any = { kennung, kurz: `K-${kennung}`, titel: `Titel ${kennung}`, objekt: 'MG24', status: 'offen', naechsterSchritt: schritt, kurzfassung: null, ...extra };
  if (plan) x.zahlungsplan = { hash: planHash(x), art: 'ueberweisen', betrag: null, empfaenger: null, faellig: null, konto: null, zweck: null,
    sicher: true, gelesen: '2026-12-09T00:00:00Z', quelle: 'ki', ...plan };
  return x;
};

describe('KI-Angabe prüfen', () => {
  test('Betrag nur, wenn er wörtlich in Schritt oder Beleg steht — die KI rechnet nicht', () => {
    const text = 'Rechnung 26115817 bis 08.12.2026 an H. Maurer überweisen: 274,81 € brutto.';
    expect(betraegeImText(text)).toEqual([274.81]);
    const ok = pruefePlan({ art: 'ueberweisen', betrag: 274.81, faellig: '2026-12-08', konto: '0028', sicher: true }, text, [], 'h', 'z');
    expect(ok).toMatchObject({ art: 'ueberweisen', betrag: 274.81, faellig: '2026-12-08', konto: '0028', sicher: true, frage: null });
    const summe = pruefePlan({ art: 'ueberweisen', betrag: 508.0, sicher: true }, 'Re 359,09 € und 148,89 €', [], 'h', 'z');
    expect(summe.betrag).toBeNull();
    expect(summe.sicher).toBe(false);
    expect(pruefePlan({ art: 'lastschrift', betrag: 20, sicher: true }, 'Lastschrift erwartet', [20], 'h', 'z').betrag).toBe(20);   // aus dem Beleg
  });
  test('Unbekannte Art → keine; falsches Datum/Konto verworfen; ohne Betrag unsicher mit Frage', () => {
    const p = pruefePlan({ art: 'bar', faellig: '8.12.', konto: 'DE12…0028' }, 'x', [], 'h', 'z');
    expect([p.art, p.faellig, p.konto]).toEqual(['keine', null, null]);
    const q = pruefePlan({ art: 'ueberweisen', sicher: true }, 'überweisen', [], 'h', 'z');
    expect(q.sicher).toBe(false);
    expect(q.frage).toBe('Betrag fehlt.');
  });
});

describe('Liste', () => {
  const heute = '2026-12-09';
  const liste = bildeListe([
    v('a', 'Maurer überweisen 274,81 €', { betrag: 274.81, faellig: '2026-12-08', konto: '0028' }),
    v('b', 'Maurer Zündelement 531,63 €', { betrag: 531.63, faellig: '2026-12-17', konto: '0028' }),
    v('c', 'SCHUFA Lastschrift 20,00 €', { art: 'lastschrift', betrag: 20, konto: '0001' }),
    v('d', 'Leiber 359,09 € und 148,89 €', { betrag: null, sicher: false, frage: 'Zwei Rechnungen' }),
    v('e', 'Tesla Erstattung', { art: 'erstattung', betrag: 1000 }),
    v('f', 'nur ablegen', { art: 'keine' }),
    v('f2', 'bereits bezahlt, nur buchen', { art: 'keine', sicher: false, frage: 'schon bezahlt' }),
    v('f3', 'Regel unsicher', { art: 'keine', sicher: false, quelle: 'regel', frage: 'Regel unsicher' }),
    v('g', 'schon bezahlt 99,00 €', { betrag: 99 }, { zahlung: { umsatz: 1 } }),
    v('h', 'Schritt geändert', { betrag: 5 }, {}),
    v('i', 'erledigt 10,00 €', { betrag: 10 }, { status: 'erledigt' }),
  ].map((x) => (x.kennung === 'h' ? { ...x, naechsterSchritt: 'neu' } : x)), heute,
  [{ ende: '0028', name: 'Volksbank …0028', saldo: 500, stand: '2026-12-08' }]);
  test('Blöcke: überweisen nach Fälligkeit, abgebucht, Eingang, unklar; Bezahltes, Erledigtes, Veraltetes und „keine“ fehlen', () => {
    expect(liste.ueberweisen.map((z) => z.vorgang)).toEqual(['a', 'b']);
    expect(liste.ueberweisen[0].ueberfaellig).toBe(true);
    expect(liste.abbuchung.map((z) => z.vorgang)).toEqual(['c']);
    expect(liste.eingang.map((z) => z.vorgang)).toEqual(['e']);
    expect(liste.unklar.map((z) => z.vorgang)).toEqual(['d', 'f3']);   // „keine“ vom Modell fällt heraus, unsichere Regel bleibt
  });
  test('Konto: Summe gegen Stand, Warnung wenn sie ihn übersteigt; nur Endziffern', () => {
    const k = liste.konten.find((x) => x.konto === '…0028')!;
    expect(k).toMatchObject({ summe: 806.44, saldo: 500, reicht: false });
    expect(liste.konten.find((x) => x.konto === '…0001')!.reicht).toBeNull();   // Stand unbekannt
    expect(JSON.stringify(liste)).not.toMatch(/DE\d{2}/);
  });
  test('Woche: fällig bis heute + 7 Tage', () => {
    expect(liste.woche).toEqual({ anzahl: 1, summe: 274.81, ueberfaellig: 1 });
  });
  test('Briefingzeile: montags die Woche, sonst nur bei Fälligkeit', () => {
    expect(zahlungsZeile(liste, 1, 'L')).toBe('💶 Zahlungen diese Woche: 1 · 274,81 € (davon 1 überfällig) · 2 unklar → L');
    expect(zahlungsZeile(liste, 3, 'L')).toBe('💶 Zahlungen heute fällig/überfällig: 1 · 274,81 € → L');
    const ruhig = bildeListe([v('b', 'x 531,63 €', { betrag: 531.63, faellig: '2026-12-30' })], heute);
    expect(zahlungsZeile(ruhig, 3, 'L')).toBeNull();
  });
  test('Wochentag in Berlin (Mo 07:00 Berlin = So 22:00 Los Angeles)', () => {
    expect(wochentagBerlin(new Date('2026-12-14T06:00:00Z'))).toBe(1);
    expect(wochentagBerlin(new Date('2026-12-13T23:30:00Z'))).toBe(1);
  });
});

describe('Zahlungsangaben lesen (Test-DB)', () => {
  let cleanup: () => Promise<void>;
  const zustand = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-zl-'));
  beforeAll(async () => {
    cleanup = (await setupTestDb()).cleanup;
    process.env.SEKRETARIAT_SPEICHER = 'db';
    /* Kontostände: nur die gelesenen Spalten der Banking-Tabelle (Original im Banking-Modul). */
    const p = new pg.Pool({ connectionString: process.env.POSTGRES_URL });
    await p.query(`CREATE TABLE IF NOT EXISTS banking_accounts (id serial PRIMARY KEY, iban text, display_name text, current_balance numeric,
      last_sync_at timestamptz, status text, account_type text)`);
    await p.end();
  });
  afterAll(async () => { delete process.env.SEKRETARIAT_SPEICHER; fs.rmSync(zustand, { recursive: true, force: true }); if (cleanup) await cleanup(); });

  test('Gesundheitsvorgang geht an die KI wie jeder andere (22.12.2026), ohne Zahlwort keine KI, einmal je Stand des Schritts', async () => {
    const sp = await import('../speicher.js');
    const db = await import('../../../shared/db/index.js');
    const zl = await import('../zahlungslauf.js');
    const basis = { objekt: 'MG24', status: 'offen', erstellt: '2026-12-01T00:00:00Z', aktualisiert: '2026-12-01T00:00:00Z', frist: null, vorschlag: 'a', begruendung: 't', elemente: [] };
    await sp.schreibeAlles(db as any, { vorgaenge: [
      { ...basis, kennung: 'v-z000000a', kurz: 'MG24-Maurer', titel: 'MG24 Maurer Rechnung', naechsterSchritt: 'Rechnung an Maurer überweisen: 274,81 € bis 08.12.2026.' },
      { ...basis, kennung: 'v-z000000b', kurz: 'Privat-Arzt', titel: 'privat Arztrechnung Dr. Muster', naechsterSchritt: 'Arztrechnung 80,00 € überweisen.' },
      { ...basis, kennung: 'v-z000000c', kurz: 'MG24-Ablage', titel: 'MG24 Protokoll', naechsterSchritt: 'Protokoll ablegen.' },
    ] as any, elemente: {} });
    const gesehen: string[] = [];
    const ki = async (_s: string, n: string) => { gesehen.push(n); return { text: /Arzt/.test(n)
      ? '{"art":"ueberweisen","betrag":80,"empfaenger":"Dr. Muster","faellig":null,"konto":null,"zweck":null,"sicher":true,"frage":null}'
      : '{"art":"ueberweisen","betrag":274.81,"empfaenger":"Maurer","faellig":"2026-12-08","konto":null,"zweck":null,"sicher":true,"frage":null}', tokensEin: 100, tokensAus: 20 }; };
    const r = await zl.zahlungsplaeneAktualisieren({ zustand, ki: ki as any, jetzt: new Date('2026-12-09T08:00:00Z') });
    expect(r).toMatchObject({ gelesen: 3, ki: 2 });
    expect(gesehen.length).toBe(2);
    expect(gesehen.join('')).toMatch(/Arzt/);
    const l = await zl.zahlungsliste(new Date('2026-12-09T08:00:00Z'));
    expect(l.ueberweisen.map((z) => z.kurz).sort()).toEqual(['MG24-Maurer', 'Privat-Arzt']);
    expect(l.unklar.map((z) => z.kurz)).toEqual([]);
    const r2 = await zl.zahlungsplaeneAktualisieren({ zustand, ki: ki as any });
    expect(r2.ki).toBe(0);   // unveränderter Schritt: nicht neu lesen
  });

  test('P08 (KI-first 17.12.2026): Beleg mit Betrag ohne Zahlwort im Schritt geht an die KI, neuer Beleg liest neu', async () => {
    const sp = await import('../speicher.js');
    const db = await import('../../../shared/db/index.js');
    const zl = await import('../zahlungslauf.js');
    const basis = { objekt: 'MG24', status: 'offen', erstellt: '2026-12-01T00:00:00Z', aktualisiert: '2026-12-01T00:00:00Z', frist: null, vorschlag: 'a', begruendung: 't' };
    const element = (k: string, betrag: number) => ({ kennung: k, typ: 'dokument', quelle: 'sharepoint', titel: `Beleg ${k}`, datum: '2026-12-01', status: 'abgelegt',
      vorgang: 'v-z000000d', bewertung: { fakten: { betraege: [{ betrag, bezeichnung: 'Gesamtbetrag' }] } } });
    await sp.schreibeAlles(db as any, { vorgaenge: [
      { ...basis, kennung: 'v-z000000d', kurz: 'MG24-Schreiner', titel: 'MG24 Schreiner', naechsterSchritt: 'Arbeiten abnehmen.', elemente: ['d-z000000d'] },
    ] as any, elemente: { 'd-z000000d': element('d-z000000d', 512.5) } as any });
    let n = 0;
    const ki = async () => { n++; return { text: '{"art":"ueberweisen","betrag":512.5,"empfaenger":"Schreiner","faellig":null,"konto":null,"zweck":null,"sicher":true,"frage":null}', tokensEin: 1, tokensAus: 1 }; };
    await zl.zahlungsplaeneAktualisieren({ zustand, ki: ki as any });
    expect(n).toBe(1);
    await zl.zahlungsplaeneAktualisieren({ zustand, ki: ki as any });
    expect(n).toBe(1);   // gleicher Belegstand: nicht neu lesen
    await sp.schreibeAlles(db as any, { vorgaenge: [
      { ...basis, kennung: 'v-z000000d', kurz: 'MG24-Schreiner', titel: 'MG24 Schreiner', naechsterSchritt: 'Arbeiten abnehmen.', elemente: ['d-z000000d', 'd-z000000e'],
        zahlungsplan: (await db.query<any>(`SELECT daten->'zahlungsplan' AS p FROM sek_vorgaenge WHERE id = 'v-z000000d'`)).rows[0].p },
    ] as any, elemente: { 'd-z000000d': element('d-z000000d', 512.5), 'd-z000000e': element('d-z000000e', 99) } as any });
    await zl.zahlungsplaeneAktualisieren({ zustand, ki: ki as any });
    expect(n).toBe(2);   // neuer Beleg mit Betrag: neu lesen
  });
});

describe('Vermutetes Zahlungskonto (Liquidität, Owner 13.12.2026)', () => {
  const { vermuteKonto, inhaberSchluessel, bildeListe, planHash } = require('../zahlungslauf.js');
  const JB = 'jürgen bickel', LP = 'la perla gmbh';
  const historie = [
    { name: 'H. Maurer GmbH & Co. KG', ende: '4295', datum: '2026-07-27', inhaber: LP },
    { name: 'H. Maurer GmbH & Co. KG', ende: '9268', datum: '2026-05-02', inhaber: JB },
    { name: 'Stadtwerke Tuttlingen GmbH', ende: '9268', datum: '2026-11-16', inhaber: JB },
    { name: 'ista SE', ende: '0028', datum: '2026-06-23', inhaber: JB },
    { name: 'Miguel Santarcieri', ende: '9268', datum: '2026-12-01', inhaber: JB },
  ];
  test('nur Konten des Objekt-Inhabers: MG24 (privat) nie vom La-Perla-Konto, N24 nie vom Privatkonto', () => {
    expect(vermuteKonto('H. Maurer GmbH & Co. KG', historie, JB)).toBe('9268');
    expect(vermuteKonto('Maurer', historie, LP)).toBe('4295');
    expect(vermuteKonto('ista SE', historie, LP)).toBeNull();
    expect(vermuteKonto('Maurer', historie, null)).toBeNull();
  });
  test('längstes Wort als ganzes Wort; Füllwort, Wortteil oder kein Treffer: null', () => {
    expect(vermuteKonto('Julia Herr / Miguel Angel Santarcieri', historie, JB)).toBe('9268');
    expect(vermuteKonto('Holzmanufaktur Rottweil GmbH (HOMA)', historie, JB)).toBeNull();
    expect(vermuteKonto('GmbH', historie, JB)).toBeNull();
    expect(vermuteKonto('Maurerbetrieb Ost', historie, JB)).toBeNull();
    expect(vermuteKonto(null, historie, JB)).toBeNull();
  });
  test('Inhaber normiert', () => {
    expect(inhaberSchluessel('Bickel / Jürgen')).toBe(JB);
    expect(inhaberSchluessel('Jürgen Bickel (zahlt)')).toBe(JB);
    expect(inhaberSchluessel('La Perla GmbH')).toBe(LP);
    expect(inhaberSchluessel(null)).toBeNull();
  });
  test('bildeListe: vermutetes Konto je Objekt-Inhaber, Konto aus dem Schritt hat Vorrang', () => {
    const mk = (id: string, objekt: string, konto: string | null) => {
      const v: any = { kennung: id, titel: id, objekt, status: 'offen', naechsterSchritt: 'Maurer 10,00 €' };
      v.zahlungsplan = { hash: planHash(v), art: 'ueberweisen', betrag: 10, empfaenger: 'Maurer', faellig: '2026-12-20', konto, zweck: null, sicher: true, gelesen: '', quelle: 'ki' };
      return v;
    };
    const l = bildeListe([mk('v-1', 'MG24', null), mk('v-2', 'N24', null), mk('v-3', 'MG24', '1111'), mk('v-4', 'XY9', null)], '2026-12-13', [], historie, { mg24: JB, n24: LP });
    const z = Object.fromEntries(l.ueberweisen.map((x: any) => [x.vorgang, [x.konto, x.kontoVermutet]]));
    expect(z).toEqual({ 'v-1': ['9268', true], 'v-2': ['4295', true], 'v-3': ['1111', undefined], 'v-4': [null, undefined] });
  });
});
