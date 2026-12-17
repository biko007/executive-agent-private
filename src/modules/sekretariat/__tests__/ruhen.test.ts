/**
 * Punkt 1 (Owner 10.12.2026): Jeder Zustand hat einen Ausgang — Bedingung lesen, Erfüllung erkennen, Negativfälle.
 */
import { describe, expect, test } from 'bun:test';
import { betragAus, worteAus, ruhenBedingung, bedingungErfuellt, RuhenFehler, type NeuerUmsatz } from '../ruhen.js';

const ZEIT = '2026-12-10T20:00:00.000Z';
const umsatz = (betrag: number, text: string): NeuerUmsatz => ({ id: 1, betrag, text, datum: '2026-12-11', konto: 'Mastercard …3125' });

describe('Bedingung lesen', () => {
  test('Betrag mit Tilde und Tausenderpunkt', () => {
    expect(betragAus('Kartenumsatz SWISS ~7.561 € in Import')).toBe(7561);
    expect(betragAus('Gutschrift 1.845,80 EUR von Booking')).toBe(1845.8);
    expect(betragAus('€ 250 Erstattung')).toBe(250);
  });
  test('ohne Währung kein Betrag (Rechnungsnummer ist kein Betrag)', () => {
    expect(betragAus('Antwort zu Rechnung 26115817')).toBeNull();
  });
  test('Stichworte ohne Füllwörter', () => {
    expect(worteAus('Kartenumsatz SWISS ~7.561 € in Import')).toEqual(['swiss']);
    expect(worteAus('bis die Erstattung von BOGNER eingeht')).toEqual(['erstattung', 'bogner']);
  });
  test('Pflichtfelder: Bedingung und Datum nach heute', () => {
    const r = ruhenBedingung('Kartenumsatz SWISS ~7.561 € in Import', '2027-01-15', ZEIT);
    expect(r).toMatchObject({ wiedervorlage: '2027-01-15', seit: ZEIT, betrag: 7561, worte: ['swiss'] });
    const code = (f: () => unknown) => { try { f(); return 'kein Fehler'; } catch (e) { return (e as RuhenFehler).code; } };
    expect(code(() => ruhenBedingung('', '2027-01-15', ZEIT))).toBe('BEDINGUNG_FEHLT');
    expect(code(() => ruhenBedingung('ok', '2027-01-15', ZEIT))).toBe('BEDINGUNG_FEHLT');
    expect(code(() => ruhenBedingung('Kartenumsatz SWISS', undefined, ZEIT))).toBe('DATUM_FEHLT');
    expect(code(() => ruhenBedingung('Kartenumsatz SWISS', '15.01.2027', ZEIT))).toBe('DATUM_FEHLT');
    expect(code(() => ruhenBedingung('Kartenumsatz SWISS', '2026-12-10', ZEIT))).toBe('DATUM_VERGANGEN');
  });
});

describe('Bedingung erfüllt?', () => {
  const swiss = ruhenBedingung('Kartenumsatz SWISS ~7.561 € in Import', '2027-01-15', ZEIT);
  test('SWISS-Fall: Kartenumsatz 7.561,44 € mit SWISS im Text weckt', () => {
    expect(bedingungErfuellt(swiss, [umsatz(-7561.44, 'SWISS7242351568545 BASEL CHE')], [])).toMatch(/7561,44/);
  });
  test('gleicher Betrag, anderer Händler: nichts', () => {
    expect(bedingungErfuellt(swiss, [umsatz(-7561.44, 'LUFTHANSA FRANKFURT')], [])).toBeNull();
  });
  test('passender Händler, Betrag > 2 % daneben: nichts', () => {
    expect(bedingungErfuellt(swiss, [umsatz(-7900, 'SWISS BASEL')], [])).toBeNull();
  });
  test('ohne Betrag: Stichwort im Umsatz weckt seit 17.12.2026 nicht mehr (KI-first, Punkt 6: Bank nur über Betrag/Zahlungsabgleich)', () => {
    const r = ruhenBedingung('bis die Erstattung von BOGNER eingeht', '2027-01-15', ZEIT);
    expect(bedingungErfuellt(r, [umsatz(1200, 'BOGNER Homeshopping Gutschrift')], [])).toBeNull();
    const kurz = ruhenBedingung('Antwort Amex abwarten', '2027-01-15', ZEIT);   // „amex“ hat nur 4 Zeichen
    expect(bedingungErfuellt(kurz, [umsatz(-10, 'AMEX GEBUEHR')], [])).toBeNull();
  });
  test('neue Post mit Stichwort und passendem Betrag weckt; ohne Betrag im Beleg nicht', () => {
    const r = ruhenBedingung('Gutschrift BOGNER ~1.200 €', '2027-01-15', ZEIT);
    expect(bedingungErfuellt(r, [], [{ kennung: 'm-1', titel: 'BOGNER Gutschrift Retoure', von: 'service@bogner.com', betraege: [1199] }])).toMatch(/Neue Post/);
    expect(bedingungErfuellt(r, [], [{ kennung: 'm-2', titel: 'BOGNER Newsletter', von: 'news@bogner.com', betraege: [] }])).toBeNull();
  });
  test('keine neuen Daten: nichts', () => {
    expect(bedingungErfuellt(swiss, [], [])).toBeNull();
  });
});
