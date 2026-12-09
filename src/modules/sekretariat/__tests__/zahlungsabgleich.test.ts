/** Zahlungsabgleich (Owner 09.12.2026, Befund Heizöl Sambale) — die Fälle des Trockenlaufs als Prüfungen. */
import { describe, expect, test } from 'bun:test';
import { erwarteteRichtung, findeZahlung, schrittOhneKi, unterscheidendeWorte, betraegeAusText, type Merkmale, type Umsatz } from '../zahlungsabgleich.js';

const u = (id: number, datum: string, betrag: number, gegenueber: string, text = '', ibanEnde = ''): Umsatz =>
  ({ id, datum, betrag, gegenueber, text, ibanEnde, konto: 'Mietkonto' });
const m = (betraege: Array<[number, string, string?]>, worte: string[], richtung: 'aus' | 'ein' = 'aus', ibanEnden: string[] = []): Merkmale => ({
  kennung: 'v-1', richtung, worte, ibanEnden,
  betraege: new Map(betraege.map(([b, frueh, spaet]) => [Math.round(b * 100), { frueh, spaet: spaet ?? frueh }])),
});
const HEUTE = '2026-12-09';

describe('findeZahlung', () => {
  test('Sambale: Überweisung 4.860,00 € einen Monat nach der Rechnung', () => {
    const r = findeZahlung(m([[4860, '2026-11-04']], ['sambale']), [u(1, '2026-12-09', -4860, 'Daniela Sambale')], new Set(), HEUTE);
    expect(r?.id).toBe(1);
  });
  test('Gegenüber über IBAN-Ende, wenn der Name fehlt', () => {
    expect(findeZahlung(m([[4860, '2026-11-04']], [], 'aus', ['7549']), [u(1, '2026-12-09', -4860, 'D. S.', '', '7549')], new Set(), HEUTE)?.id).toBe(1);
  });
  test('ohne passendes Gegenüber keine Zuordnung, auch bei gleichem Betrag', () => {
    expect(findeZahlung(m([[4860, '2026-11-04']], ['sambale']), [u(1, '2026-12-09', -4860, 'Hilliger')], new Set(), HEUTE)).toBeNull();
  });
  test('Richtung: erwartete Erstattung nimmt nicht den Kauf (Befund Bogner)', () => {
    const kauf = u(1, '2026-11-30', -11550, 'BOGNER', 'bogner');
    expect(findeZahlung(m([[11550, '2026-11-28']], ['bogner'], 'ein'), [kauf], new Set(), HEUTE)).toBeNull();
    expect(findeZahlung(m([[11550, '2026-11-28']], ['bogner'], 'ein'), [kauf, u(2, '2026-12-08', 11550, 'BOGNER')], new Set(), HEUTE)?.id).toBe(2);
  });
  test('Monatsabo: Abbuchung des Vormonats zählt nicht (Befund Telekom ZZ5)', () => {
    /* Vorgang mit November- und Dezember-Rechnung; Dezember-Lastschrift steht noch aus. */
    const r = findeZahlung(m([[58.83, '2026-11-03', '2026-12-02']], ['telekom']), [u(1, '2026-11-12', -58.83, 'Telekom Deutschland GmbH')], new Set(), HEUTE);
    expect(r).toBeNull();
  });
  test('Monatsabo: der zum jüngsten Beleg nächste Umsatz', () => {
    const r = findeZahlung(m([[50, '2026-10-19', '2026-11-19']], ['starlink']),
      [u(1, '2026-10-21', -50, 'Starlink Internet Services'), u(2, '2026-11-23', -50, 'Starlink Internet Services')], new Set(), HEUTE);
    expect(r?.id).toBe(2);
  });
  test('zwei gleich nahe Umsätze: nicht eindeutig, nichts geschieht', () => {
    const r = findeZahlung(m([[100, '2026-11-20']], ['muster']), [u(1, '2026-11-22', -100, 'Muster'), u(2, '2026-11-25', -100, 'Muster')], new Set(), HEUTE);
    expect(r).toBeNull();
  });
  test('ein Umsatz gehört nur einem Vorgang; künftige Buchungen zählen nicht', () => {
    const umsaetze = [u(1, '2026-12-09', -4860, 'Daniela Sambale')];
    expect(findeZahlung(m([[4860, '2026-11-04']], ['sambale']), umsaetze, new Set([1]), HEUTE)).toBeNull();
    expect(findeZahlung(m([[4860, '2026-11-04']], ['sambale']), umsaetze, new Set(), '2026-12-08')).toBeNull();
  });
});

describe('Hilfen', () => {
  test('Richtung aus dem Text', () => {
    expect(erwarteteRichtung('Überweisung an Daniela Sambale veranlassen')).toBe('aus');
    expect(erwarteteRichtung('Erstattung BOGNER-Retoure prüfen')).toBe('ein');
    expect(erwarteteRichtung('N24 Ausgangsrechnung 2026-0039, Zahlungseingang prüfen')).toBe('ein');
    expect(erwarteteRichtung('Guthaben Mieter W2 auszahlen, Erstattung NK')).toBe('aus');
  });
  test('Worte: unterscheidend, ohne Allgemeines und Zahlen', () => {
    expect(unterscheidendeWorte({ kurz: 'S28-Heizoel-Sambale-20261104', titel: 'S28 Heizöl-Lieferung Daniela Sambale November 2026' }, ['x@sambale.de']))
      .toEqual(['sambale', 'daniela']);
    expect(unterscheidendeWorte({ kurz: 'ABC-Starlink-Nov2026', titel: 'abc-raum Starlink Monatsrechnung' }, ['no-reply@starlink.com'])).toEqual(['starlink']);
  });
  test('Beträge aus dem Text', () => {
    expect(betraegeAusText('4.860,00 € brutto (Privatverkauf); 50,00 EUR')).toEqual([4860, 50]);
  });
  test('ohne KI: Zahlsätze entfallen, Zahlung wird genannt', () => {
    const r = schrittOhneKi({
      naechsterSchritt: 'Beleg ablegen; Buchungsvorschlag: S28, Heizöl, 4.860,00 €. Überweisung an Daniela Sambale veranlassen.',
      kurzfassung: 'Beleg buchen: S28, Heizöl Sambale, 4.860,00 € brutto – Überweisung veranlassen.',
    }, { umsatz: 1, datum: '2026-12-09', betrag: -4860, gegenueber: 'Daniela Sambale', konto: 'Mietkonto', gesehen: '' });
    expect(r.naechsterSchritt).not.toMatch(/veranlassen/);
    expect(r.naechsterSchritt).toContain('Zahlung erledigt: Abgang 4.860,00 € am 9.12.2026 (Daniela Sambale), Mietkonto');
    expect(r.kurzfassung).toBe('Beleg buchen: S28, Heizöl Sambale, 4.860,00 € brutto – bezahlt 09.12.');
  });
  test('ohne KI: Teilsätze zum Zahlungseingang entfallen, Eingang heißt „eingegangen“', () => {
    const r = schrittOhneKi({ naechsterSchritt: 'Beleg buchen.', kurzfassung: 'Beleg buchen: N24, Mieterlöse Rietzler, 1.789,00 € brutto, Zahlungseingang 07.12. prüfen' },
      { umsatz: 1, datum: '2026-12-04', betrag: 1789, gegenueber: 'RF Maschinen', konto: 'Geschäftsgiro', gesehen: '' });
    expect(r.kurzfassung).toBe('Beleg buchen: N24, Mieterlöse Rietzler, 1.789,00 € brutto – eingegangen 04.12.');
  });
});
