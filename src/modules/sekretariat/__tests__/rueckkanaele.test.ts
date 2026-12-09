/** Rückkanäle Buchung in bikosoc und Kalender (Owner 09.12.2026) — die Fälle des Trockenlaufs als Prüfungen. */
import { describe, expect, test } from 'bun:test';
import { findeBuchungen, findeTermin, terminDatum, schrittNachTerminOhneKi, buchungText, KALENDER_VERLANGT, type Fremdbuchung } from '../rueckkanaele.js';
import { tatsachenVon, schrittNachBuchungOhneKi } from '../zahlungsabgleich.js';

const b = (id: number, lieferant: string, nr: string, betrag: number, erstellt: string, anderer: string | null = null): Fremdbuchung =>
  ({ id, objekt: 'MG24', lieferant, nr, betrag, erstellt: `${erstellt}T10:00:00Z`, notiz: '', anderer });
const merkmal = (o: Partial<Parameters<typeof findeBuchungen>[0]>) => ({
  kopf: '', text: '', nummern: [], betraege: new Map(), alleBetraege: new Set<number>(), worte: [], erstellt: '2026-11-20T00:00:00Z', ...o,
});

describe('findeBuchungen', () => {
  test('Doppelvorgang Maurer: Rechnungsnummer im Kurz, Buchung hängt an anderem Vorgang → zugeordnet', () => {
    const r = findeBuchungen(merkmal({ kopf: 'Maurer Rechnung MG24-Rechnung-26115817-Maurer' }),
      [b(124, 'H. Maurer GmbH & Co. KG', '26115817', 274.81, '2026-12-07', 'MG24-Klappenmotor-Waermetauscher-Maurer')]);
    expect(r.map((x) => x.id)).toEqual([124]);
    expect(buchungText(r[0])).toContain('gebucht über Vorgang MG24-Klappenmotor-Waermetauscher-Maurer');
  });

  test('Nummer nur im Text: zählt nur mit passendem Betrag', () => {
    const buchung = [b(73, 'energiekonzept ortenau GmbH', '341-R0050', 6314.52, '2026-10-15')];
    expect(findeBuchungen(merkmal({ text: 'Beleg 341-R0050 ablegen' }), buchung)).toEqual([]);
    expect(findeBuchungen(merkmal({ text: 'Beleg 341-R0050 ablegen', alleBetraege: new Set([631452]) }), buchung).map((x) => x.id)).toEqual([73]);
  });

  test('Sammeldokument mit mehr als drei Rechnungen (NK-Abrechnung) → nichts', () => {
    const nrn = ['R25/2820', 'R25/807', 'ARV-2025-32342', 'Bz-73058488'];
    const r = findeBuchungen(merkmal({ kopf: nrn.join(' ') }), nrn.map((n, i) => b(i + 1, 'X', n, 10 + i, '2026-10-10')));
    expect(r).toEqual([]);
  });

  test('Sambale ohne Rechnungsnummer: Betrag + Name; „ohne Nr.“ ist keine Nummer', () => {
    const buchung = [b(127, 'Daniela Sambale', 'ohne Nr. 2026-11-04', 4860, '2026-12-07', 'S28-Heizoel-Rechnung-Hilliger')];
    const betraege = new Map([[486000, { frueh: '2026-11-13', spaet: '2026-11-13' }]]);
    expect(findeBuchungen(merkmal({ betraege, worte: ['sambale'] }), buchung).map((x) => x.id)).toEqual([127]);
    expect(findeBuchungen(merkmal({ betraege, worte: ['hilliger'] }), buchung)).toEqual([]);
  });

  test('Monatsabo: Buchung des Vormonats (vor dem Beleg) zählt nicht; zwei Kandidaten → nichts', () => {
    const betraege = new Map([[800, { frueh: '2026-12-01', spaet: '2026-12-01' }]]);
    expect(findeBuchungen(merkmal({ betraege, worte: ['vodafone'] }), [b(1, 'Vodafone West', '', 8, '2026-11-02')])).toEqual([]);
    expect(findeBuchungen(merkmal({ betraege, worte: ['vodafone'] }),
      [b(1, 'Vodafone West', '', 8, '2026-12-02'), b(2, 'Vodafone West', '', 8, '2026-12-03')])).toEqual([]);
  });
});

describe('Kalender', () => {
  const ev = (betreff: string, startUtc: string, ganztags = false) => ({ id: betreff, betreff, text: '', startUtc, ganztags });

  test('Schritt erkannt und Datum gelesen (ISO, TT.MM.JJJJ, TT.MM. ohne Jahr)', () => {
    expect(KALENDER_VERLANGT.test('Termin 2026-12-20 19:30 Krone Stube Lech im Kalender anlegen')).toBe(true);
    expect(terminDatum('Termin 2026-12-20 19:30 Krone Stube Lech im Kalender anlegen; No-Show-Frist notieren', '2026-12-09')).toBe('2026-12-20');
    expect(terminDatum('Termin am 07.12.2026 in Kalender eintragen.', '2026-12-09')).toBe('2026-12-07');
    expect(terminDatum('Termin 15.01. im Kalender eintragen.', '2026-12-09')).toBe('2027-01-15');
    expect(terminDatum('Beleg ablegen.', '2026-12-09')).toBeNull();
  });

  test('Termin am Tag mit Wort des Vorgangs → gefunden; Berliner Datum zählt', () => {
    const t = [ev('Krone Lech Abendessen', '2026-12-20T18:30:00Z'), ev('Weihnachtskonzert', '2026-12-20T00:00:00Z', true)];
    expect(findeTermin(['kronelech', 'krone'], '2026-12-20', t)?.betreff).toBe('Krone Lech Abendessen');
    /* 23:30 UTC am 19.12. ist in Berlin der 20.12. */
    expect(findeTermin(['tesla'], '2026-12-20', [ev('Tesla Service', '2026-12-19T23:30:00Z')])?.id).toBe('Tesla Service');
  });

  test('Befund 09.12.2026: an den Tagen stehen nur fremde Termine → nichts', () => {
    const t = [ev('MG24 | Fa. Maurer, Wartung', '2026-12-07T07:00:00Z'), ev('Training Bernd', '2026-12-06T06:30:00Z')];
    expect(findeTermin(['mobilservice', 'tesla', 'modelx'], '2026-12-07', t)).toBeNull();
  });

  test('zwei passende Termine → nichts', () => {
    expect(findeTermin(['tesla'], '2026-12-07', [ev('Tesla A', '2026-12-07T07:00:00Z'), ev('Tesla B', '2026-12-07T12:00:00Z')])).toBeNull();
  });

  test('Ersatzregel ohne KI und Tatsache', () => {
    const r = schrittNachTerminOhneKi({ naechsterSchritt: 'Termin 2026-12-20 19:30 im Kalender anlegen; Absage an das Hotel falls Verhinderung.', kurzfassung: 'Krone Lech 20.12. in den Kalender' }, '20.12.2026 19:30');
    expect(r.naechsterSchritt).toContain('Absage');
    expect(r.naechsterSchritt).toContain('Termin steht im Kalender (20.12.2026 19:30)');
    expect(r.kurzfassung).toContain('im Kalender 20.12.');
    expect(tatsachenVon({ termin: { id: 'x', datum: '2026-12-20', anzeige: '20.12.2026 19:30', betreff: 'Krone', gesehen: '' } }))
      .toEqual(['Termin steht im Kalender: Krone am 20.12.2026 19:30']);
  });
});

describe('Buchung in bikosoc als Tatsache', () => {
  test('Herkunft wird genannt, nicht „Belegautomatik“', () => {
    const v = { buchung: { status: 'gebucht' as const, text: 'MG24, Maurer, 274,81 €', zeit: '', quelle: 'bikosoc' as const }, naechsterSchritt: 'Beleg buchen.', kurzfassung: 'Beleg buchen: MG24 Maurer' };
    expect(tatsachenVon(v)[0]).toBe('Beleg in der Buchhaltung (bikosoc) gebucht: MG24, Maurer, 274,81 €');
    expect(schrittNachBuchungOhneKi(v).naechsterSchritt).toContain('in bikosoc gebucht');
  });
});

describe('buchungText', () => {
  test('nennt die Ablage, sonst „Ablage nicht vermerkt“', () => {
    const x: Fremdbuchung = { id: 127, objekt: 'S28', lieferant: 'Daniela Sambale', nr: '', betrag: 4860, erstellt: '', notiz: '', ablage: '11-S28/2-Rechnungen/2026-11-04_S28 Sambale.pdf' };
    expect(buchungText(x)).toContain('Beleg abgelegt (2-Rechnungen/2026-11-04_S28 Sambale.pdf)');
    expect(buchungText({ ...x, ablage: null })).toContain('Ablage nicht vermerkt');
  });
});
