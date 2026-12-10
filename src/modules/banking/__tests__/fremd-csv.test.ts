/** Punkt 3b (Owner 10.12.2026): PayPal-Aktivitäten-CSV und Revolut-Kontoauszug lesen. Erfundene Zeilen im echten Format. */
import { describe, expect, test } from 'bun:test';
import { lesePaypal, leseRevolut, istPaypal, istRevolut, csvZeilen } from '../fremd-csv.js';

import { PP_DATEI, RV_DATEI } from './fremd-csv-beispiele.js';

describe('PayPal', () => {
  const r = lesePaypal(PP_DATEI);
  test('erkannt; Fremdwährung nicht übernommen, EUR-Seite der Umrechnung mit Name der Zahlung', () => {
    expect(istPaypal(PP_DATEI)).toBe(true);
    expect(r.zeilen.map((z) => z.schluessel)).toEqual(['pp:T1', 'pp:T2', 'pp:T5', 'pp:T6', 'pp:T7']);
    expect(r.uebersprungen).toEqual({ fremdwaehrung: 2 });
    expect(r.zeilen[2]).toMatchObject({ betrag: -107.5, gegenueber: 'Hotel Zürich', code: 'ZAHLUNG_FREMDW' });
  });
  test('deutsches Zahlenformat; Bankgutschrift ist Ausgleich (keine Ausgabe), Rückzahlung eigene Art', () => {
    expect(r.zeilen[0]).toMatchObject({ betrag: -1234.56, datum: '2026-12-02', code: 'ZAHLUNG', gegenueber: 'Muster Shop GmbH' });
    expect(r.zeilen[1]).toMatchObject({ betrag: 1234.56, code: 'UEBERTRAG' });
    expect(r.zeilen[4]).toMatchObject({ betrag: 19.99, code: 'RUECKZAHLUNG' });
  });
  test('anderer Kopf wird abgewiesen', () => {
    expect(() => lesePaypal('"Datum","Name"\n')).toThrow(/Unbekannter Kopf/);
  });
});

describe('Revolut', () => {
  const r = leseRevolut(RV_DATEI);
  test('nur abgeschlossene; gleiche Zeilen bleiben zwei Umsätze; Gebühr im Betrag', () => {
    expect(istRevolut(RV_DATEI)).toBe(true);
    expect(r.zeilen).toHaveLength(4);
    expect(new Set(r.zeilen.map((z) => z.schluessel)).size).toBe(4);
    expect(r.uebersprungen).toEqual({ ausstehend: 1, storniert: 1 });
    expect(r.zeilen[3]).toMatchObject({ betrag: -102, code: 'GELDAUTOMAT', datum: '2026-12-05' });
  });
  test('Einzahlung ist Aufladung (keine Einnahme)', () => {
    expect(r.zeilen[2]).toMatchObject({ code: 'UEBERTRAG', betrag: 500 });
  });
  test('ausstehend → abgeschlossen behält den Schlüssel (Beginn zählt, nicht Abschluss)', () => {
    const spaeter = leseRevolut(RV_DATEI.replace('2026-12-04 12:00:00,,Tankstelle,-80.00,0.00,EUR,AUSSTEHEND,', '2026-12-04 12:00:00,2026-12-06 08:00:00,Tankstelle,-80.00,0.00,EUR,ABGESCHLOSSEN,409.00'));
    const vorher = new Set(r.zeilen.map((z) => z.schluessel));
    expect(spaeter.zeilen.filter((z) => !vorher.has(z.schluessel)).map((z) => z.gegenueber)).toEqual(['Tankstelle']);
  });
});

test('CSV mit Komma und doppelten Anführungszeichen im Feld', () => {
  expect(csvZeilen('"a","b, ""c""",d\n')).toEqual([['a', 'b, "c"', 'd']]);
});
