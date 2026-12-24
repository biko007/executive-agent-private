/**
 * Reine Rechenregeln des Banking-Wochenchecks — ohne Datenbank (C1).
 */
import { describe, expect, test } from 'bun:test';
import {
  anfangswert, ausgebliebeneSerien, faelligeAbschlaege, gegenparteiAnzeige, istPrivatperson,
  kontoKurz, offeneAbschlaege, saldenUrteil, zweckAnzeige, type Umsatz,
} from '../logik.js';

describe('Klartext im Report (Owner 22./24.12.2026: keine Maskierung)', () => {
  /* Lesbare Kurzbezeichnung und Schlüssel für Anfangswerte/Mieterstrom (Owner 24.12.2026, Klarstellung Lesbarkeit). */
  test('Konto als Kurzbezeichnung „…1234“', () => {
    expect(kontoKurz('DE19 6435 0070 0008 6186 21')).toBe('…8621');
    expect(kontoKurz('')).toBe('–');
  });

  test('Privatpersonen und Gesundheitsanbieter erscheinen mit Namen', () => {
    expect(gegenparteiAnzeige('Max Mustermann')).toBe('Max Mustermann');
    expect(gegenparteiAnzeige('AOK Baden-Wuerttemberg')).toBe('AOK Baden-Wuerttemberg');
    expect(gegenparteiAnzeige('Zahnarztpraxis Dr. Muster')).toBe('Zahnarztpraxis Dr. Muster');
    expect(gegenparteiAnzeige('DE19643500700008618621')).toBe('DE19643500700008618621');
    expect(gegenparteiAnzeige('')).toBe('(ohne Gegenpartei)');
  });

  test('Privatperson nur noch für den Vorschlag erkannt; „Bankowski" ist keine Bank', () => {
    expect(istPrivatperson('Anna Bankowski')).toBe(true);
    expect(istPrivatperson('Stadtwerke Tuttlingen GmbH')).toBe(false);
    expect(istPrivatperson('Stadt-Apotheke OHG')).toBe(false);
    expect(istPrivatperson('')).toBe(false);
  });

  test('Zweck mit IBAN, Steuernummer und langen Nummern im Klartext', () => {
    const z = zweckAnzeige('Miete  IBAN: DE19643500700008618621 Ref 12345678901234', 200);
    expect(z).toBe('Miete IBAN: DE19643500700008618621 Ref 12345678901234');
    expect(zweckAnzeige('STEUERNR 021/101/55659 UMS.ST 4VJ.25')).toContain('021/101/55659');
  });
});

describe('Mieterstrom-Abschläge', () => {
  test('fällige Abschläge März bis Oktober = 8', () => {
    expect(faelligeAbschlaege('2026-03-01', '2026-10-20')).toBe(8);
    expect(faelligeAbschlaege('2026-03-01', '2026-02-28')).toBe(0);
  });

  test('Abschlag des laufenden Monats zählt erst ab dem 5.', () => {
    expect(faelligeAbschlaege('2026-03-01', '2026-03-02')).toBe(0);
    expect(faelligeAbschlaege('2026-03-01', '2026-11-02')).toBe(8);
    expect(faelligeAbschlaege('2026-03-01', '2026-11-05')).toBe(9);
  });

  test('Mahngebühren täuschen keinen Teilbetrag vor', () => {
    // W2 am 20.10.2026: 71 + 221 + 221 = 513 €, darin 16 € Mahngebühren
    expect(offeneAbschlaege(8, 513, 71)).toEqual({ gedeckt: 7, offen: 1, offenEuro: 71 });
    // W3: 71 + 142 + 150 = 363 €, darin 8 € Mahngebühr
    expect(offeneAbschlaege(8, 363, 71)).toEqual({ gedeckt: 5, offen: 3, offenEuro: 213 });
    expect(offeneAbschlaege(8, 568, 71).offen).toBe(0);
  });

  test('Überzahlung führt nicht zu negativen Rückständen', () => {
    expect(offeneAbschlaege(2, 500, 71)).toEqual({ gedeckt: 2, offen: 0, offenEuro: 0 });
  });
});

describe('Ausgebliebene Daueraufträge', () => {
  const u = (datum: string, betrag = -146, gegenpartei = 'NEW Niederrhein'): Umsatz =>
    ({ konto: 7, datum, betrag, gegenpartei, zweck: '' });

  test('Lastschrift in drei Vormonaten, im laufenden Monat überfällig → gemeldet', () => {
    const f = ausgebliebeneSerien([u('2026-07-15'), u('2026-08-17'), u('2026-09-15')], '2026-10-26');
    expect(f).toHaveLength(1);
    expect(f[0].tag).toBe(15);
  });

  test('noch innerhalb der Toleranz → nicht gemeldet', () => {
    expect(ausgebliebeneSerien([u('2026-07-15'), u('2026-08-17'), u('2026-09-15')], '2026-10-19')).toHaveLength(0);
  });

  test('im laufenden Monat schon gebucht → nicht gemeldet', () => {
    expect(ausgebliebeneSerien([u('2026-07-15'), u('2026-08-17'), u('2026-09-15'), u('2026-10-15')], '2026-10-26')).toHaveLength(0);
  });

  test('nur in zwei Vormonaten → keine Serie', () => {
    expect(ausgebliebeneSerien([u('2026-08-17'), u('2026-09-15')], '2026-10-26')).toHaveLength(0);
  });

  test('andere Schreibweise derselben Gegenpartei ist dieselbe Serie', () => {
    const axa = (datum: string, g: string): Umsatz => ({ konto: 7, datum, betrag: -467.86, gegenpartei: g, zweck: '' });
    expect(ausgebliebeneSerien([
      axa('2026-07-01', 'AXA Lebensversicherung Aktiengesellschaft'),
      axa('2026-08-03', 'AXA Lebensversicherung Aktiengesellschaft'),
      axa('2026-09-01', 'AXA Lebensversicherung Aktiengesellschaft'),
      axa('2026-10-01', 'AXA Lebensversicherung AG'),
    ], '2026-10-20')).toHaveLength(0);
  });

  test('Zahlung zum Monatsende fällt im Folgemonat auf', () => {
    const f = ausgebliebeneSerien([u('2026-07-28'), u('2026-08-28'), u('2026-09-28')], '2026-11-03');
    expect(f).toHaveLength(1);
    expect(ausgebliebeneSerien([u('2026-07-28'), u('2026-08-28'), u('2026-09-28')], '2026-10-30')).toHaveLength(0);
  });

  test('über den Jahreswechsel', () => {
    expect(ausgebliebeneSerien([u('2026-10-15'), u('2026-11-16'), u('2026-12-15')], '2027-01-26')).toHaveLength(1);
    expect(ausgebliebeneSerien([u('2026-10-15'), u('2026-11-16'), u('2026-12-15'), u('2027-01-15')], '2027-01-26')).toHaveLength(0);
  });

  test('anderer Betrag ist eine andere Serie', () => {
    expect(ausgebliebeneSerien([u('2026-07-15'), u('2026-08-17', -150), u('2026-09-15')], '2026-10-26')).toHaveLength(0);
  });
});

describe('Saldenprobe', () => {
  test('Stromkonto MG24 am 20.10.2026: 71 € fehlen gegenüber Anfangsstand 0', () => {
    const a = anfangswert(1483.01, 1412.01);
    expect(a).toBe(71);
    expect(saldenUrteil(a, undefined, 0)).toContain('71,00');
  });

  test('bekannter Anfangsstand geht vor dem gespeicherten Bezug', () => {
    // Bezug 71 (mit Lücke gemessen), nach dem Nachtrag stimmt das Konto: keine Fehlmeldung
    expect(saldenUrteil(0, 71, 0)).toBe('stimmt');
    expect(saldenUrteil(71, 71, 0)).toContain('71,00');
  });

  test('gleicher Anfangswert wie letzte Woche → stimmt', () => {
    expect(saldenUrteil(19708.32, 19708.32)).toBe('stimmt');
    expect(saldenUrteil(19708.32, undefined)).toBe('erste Messung');
    expect(saldenUrteil(19708.32, 19637.32)).toContain('verschoben');
  });
});
