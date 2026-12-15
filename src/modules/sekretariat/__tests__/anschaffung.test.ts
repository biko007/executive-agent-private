/**
 * Bestellungen ab 500 € werden Vorgang (Owner 15.12.2026). Fälle aus der Akte (sek_elemente, Stand 15.12.2026):
 * Mac mini (m-98823d84), Bogner (m-b0e73842, m-99ba44a0), Krusche (m-d923f3a8) müssen greifen; PayPal-Sendung
 * (m-6aecd569), Apple-TV-Bestellung ohne Betrag (m-72bd3982), Umfrage (m-4a6db889), Waldangebot (m-25f6506a) nicht.
 */
import { describe, expect, test } from 'bun:test';
import { anschaffungAusBestellung, alsAnschaffung, anschaffungWarten, ANSCHAFFUNG_SCHWELLE } from '../anschaffung.js';
import type { Bewertung } from '../schema.js';

const ZEIT = '2026-12-11T12:07:10.000Z';

function bew(over: Partial<Bewertung> & { betraege?: number[]; nummern?: string[] } = {}): Bewertung {
  const { betraege = [], nummern = [], ...rest } = over;
  return {
    relevant: false, begruendung: 'Reine Bestellbestätigung eines privaten Kaufs; die Rechnung folgt.', objekt: 'privat',
    vorgang: { bestehend: null, titel: 'privat Bestellung' }, art: 'information' as any,
    fakten: { betraege: betraege.map((b) => ({ betrag: b, bezeichnung: 'brutto' })), nummern, fristen: [], zaehlerstaende: [] },
    erwartet: null, bis: null, vorschlag: 'f' as any, naechsterSchritt: 'Keine Aktion.', kurzfassung: null, ...rest,
  } as Bewertung;
}
const mail = (titel: string, von: string, vonName?: string, quelle = 'yahoo') => ({ kennung: 'm-test', typ: 'mail', titel, quelle, von, vonName });

describe('anschaffungAusBestellung', () => {
  test('Mac mini 4.309 € (Befund 15.12.2026) → Anschaffung mit Nummer', () => {
    const a = anschaffungAusBestellung(mail('Wir bearbeiten deine Bestellung Nr. W1661767329', 'your_order_de@orders.apple.com'),
      bew({ betraege: [4309], nummern: ['Bestellnummer W1661767329'] }), ZEIT);
    expect(a).not.toBeNull();
    expect(a!.betrag).toBe(4309);
    expect(a!.nummer).toBe('W1661767329');
    expect(a!.haendler).toBe('Apple');
  });
  test('Bogner 11.550 € und 1.029 €, Krusche 532,50 € → Anschaffung', () => {
    expect(anschaffungAusBestellung(mail('Gute Wahl! Danke für Ihre Bestellung', 'shop@shop-de.bogner.com'), bew({ betraege: [11550] }), ZEIT)).not.toBeNull();
    expect(anschaffungAusBestellung(mail('Gute Wahl! Danke für Ihre Bestellung', 'shop@shop-de.bogner.com'), bew({ betraege: [1029] }), ZEIT)).not.toBeNull();
    expect(anschaffungAusBestellung(mail('Ihre Bestellung bei Krusche Outdoor & Workwear (#122677524)', 'info@krusche-outdoor.de'), bew({ betraege: [532.5] }), ZEIT)!.haendler).toBe('Krusche-outdoor');
  });
  test('Versand-/Sendungsmail, Umfrage, Bestellung ohne Betrag, unter 500 €, Angebot → nichts', () => {
    expect(anschaffungAusBestellung(mail('Weitere Informationen zu Ihrer Sendung', 'service@paypal.de'), bew({ betraege: [532.5], begruendung: 'Sendung zur Bestellung' }), ZEIT)).toBeNull();
    expect(anschaffungAusBestellung(mail('Wie war der Bestellvorgang für dich?', 'onlineresearch@insideapple.apple.com'), bew({ betraege: [600] }), ZEIT)).toBeNull();
    expect(anschaffungAusBestellung(mail('Wir bearbeiten deine Bestellung Nr. W1410987840', 'your_order_de@orders.apple.com'), bew(), ZEIT)).toBeNull();
    expect(anschaffungAusBestellung(mail('Ihre Bestellung', 'shop@example.de'), bew({ betraege: [ANSCHAFFUNG_SCHWELLE - 0.01] }), ZEIT)).toBeNull();
    expect(anschaffungAusBestellung(mail('Wald zum Kauf in Möhringen', 'hubert@gmail.com'), bew({ betraege: [2500], begruendung: 'Kaufangebot für ein Waldstück' }), ZEIT)).toBeNull();
  });
  test('schon relevant, Dokument, GMX Eltern, Betrag > 100.000 € → nichts', () => {
    expect(anschaffungAusBestellung(mail('Ihre Bestellung', 'shop@x.de'), bew({ relevant: true, betraege: [900] }), ZEIT)).toBeNull();
    expect(anschaffungAusBestellung({ ...mail('Bestellung.pdf', ''), typ: 'dokument' }, bew({ betraege: [900] }), ZEIT)).toBeNull();
    expect(anschaffungAusBestellung(mail('Ihre Bestellung', 'shop@x.de', undefined, 'gmx'), bew({ betraege: [900] }), ZEIT)).toBeNull();
    expect(anschaffungAusBestellung(mail('Ihre Bestellung', 'shop@x.de'), bew({ betraege: [250000] }), ZEIT)).toBeNull();
  });
});

describe('alsAnschaffung und anschaffungWarten', () => {
  test('Bewertung wird relevant mit Kurzfassung; Warten 21 Tage mit Betrag zum Wecken über die Abbuchung', () => {
    const b = bew({ betraege: [4309], nummern: ['W1661767329'] });
    const a = anschaffungAusBestellung(mail('Wir bearbeiten deine Bestellung Nr. W1661767329', 'your_order_de@orders.apple.com'), b, ZEIT)!;
    alsAnschaffung(b, a);
    expect(b.relevant).toBe(true);
    expect(b.kurzfassung).toContain('4.309,00 €');
    const w = anschaffungWarten({ status: 'offen', erstellt: ZEIT, warten: undefined, anschaffung: a } as any, ZEIT)!;
    expect(w.termin).toBe('2027-01-01');
    expect(w.betrag).toBe(4309);
    expect(w.worauf).toContain('Lieferung und Rechnung Apple W1661767329');
  });
  test('nur einmal und nur aus „offen“', () => {
    const a = { betrag: 900, haendler: 'X', nummer: null, element: 'm-1', zeit: ZEIT };
    expect(anschaffungWarten({ status: 'offen', erstellt: ZEIT, anschaffung: { ...a, wartenGesetzt: ZEIT } } as any, ZEIT)).toBeNull();
    expect(anschaffungWarten({ status: 'erledigt', erstellt: ZEIT, anschaffung: a } as any, ZEIT)).toBeNull();
    expect(anschaffungWarten({ status: 'offen', erstellt: ZEIT } as any, ZEIT)).toBeNull();
  });
  test('Termin schon vorbei (alter Vorgang) → eine Woche ab jetzt', () => {
    const a = { betrag: 900, haendler: 'X', nummer: null, element: 'm-1', zeit: '2026-10-01T00:00:00Z' };
    const w = anschaffungWarten({ status: 'offen', erstellt: '2026-10-01T00:00:00Z', anschaffung: a } as any, ZEIT)!;
    expect(w.termin).toBe('2026-12-18');
  });
});
