/** Feste Schlussregel (Owner 13.12.2026): Zahlung + Buchung + passender Betrag → erledigt, ohne KI-Ermessen. */
import { describe, expect, test } from 'bun:test';
import { schlussGrund, schlussText, verlangtNochEtwas, betragPasst, schlussVorbehalt, SCHLUSS_GRENZE } from '../schlussregel.js';

const basis = (x: Record<string, unknown> = {}): any => ({
  status: 'offen', titel: 'MG24 Wartung historische Türen und Fenster', kurz: 'MG24-Wartung-TuerenFenster',
  naechsterSchritt: 'Kostenart in der Nebenkostenabrechnung prüfen. Außerdem klären, warum Buchung (1.876,08 €) und Zahlung (1.875,98 €) um 0,10 € abweichen.',
  zahlung: { umsatz: 13043, datum: '2026-12-14', betrag: -1875.98, gegenueber: 'HOLZMANUFAKTUR', konto: 'Mietkonto', gesehen: '2026-12-13T17:49:00Z' },
  buchung: { status: 'gebucht', text: '…', zeit: '2026-12-09', buchungId: 135, betrag: 1876.08, kostenart: 'instandhaltung', pruefen: true, ablage: '6-Marktgasse 24/2-Rechnungen/x.pdf' },
  ...x,
});

describe('schlussGrund', () => {
  test('Holzmanufaktur: 10 Cent und „Kostenart prüfen“ halten nicht mehr offen', () => {
    expect(schlussGrund(basis())).not.toBeNull();
  });
  test('ohne Zahlung oder ohne Buchung kein Abschluss', () => {
    expect(schlussGrund(basis({ zahlung: undefined }))).toBeNull();
    expect(schlussGrund(basis({ buchung: { status: 'offen', text: '', zeit: '' } }))).toBeNull();
  });
  test('Restbetrag statt Rechnungsbetrag (Jahresabrechnung) schließt nicht', () => {
    expect(schlussGrund(basis({ zahlung: { ...basis().zahlung, betrag: -3026.04 }, buchung: { ...basis().buchung, betrag: 5871.04 } }))).toBeNull();
  });
  test('Betrag aus geprüftem Zahlungsplan genügt', () => {
    expect(schlussGrund(basis({ buchung: { ...basis().buchung, betrag: 5871.04 }, zahlungsplan: { art: 'ueberweisen', sicher: true, betrag: 1875.98 } }))).not.toBeNull();
  });
  test('Owner muss noch etwas bestätigen (Telekom ZZ5): offen', () => {
    expect(schlussGrund(basis({ naechsterSchritt: 'Owner: Objekt für Festnetz Dezember bestätigen — wie November, nicht umlagefähig?' }))).toBeNull();
  });
  test('Rückgabe/Erstattung, Einspruch im Titel: offen', () => {
    expect(schlussGrund(basis({ naechsterSchritt: 'Am 23.12. prüfen, ob die Erstattung eingegangen ist.' }))).toBeNull();
    expect(schlussGrund(basis({ titel: 'MG24 Einspruch SWT 8728' }))).toBeNull();
  });
  test('wartet auf etwas anderes als die Zahlung: offen; wartet auf Zahlung: erledigt', () => {
    expect(schlussGrund(basis({ status: 'wartet', wartetAuf: 'Antwort der Hausverwaltung' }))).toBeNull();
    expect(schlussGrund(basis({ status: 'wartet', wartetAuf: 'Lastschrift 1.875,98 €' }))).not.toBeNull();
  });
  test('erledigte oder ruhende Vorgänge fasst die Regel nicht an', () => {
    expect(schlussGrund(basis({ status: 'ruhend' }))).toBeNull();
    expect(schlussGrund(basis({ status: 'erledigt' }))).toBeNull();
  });
});

describe('verlangtNochEtwas und Text', () => {
  test('Kostenart-/Abweichungssätze sind kein offener Schritt, „prüfen ob Beleg fehlt“ schon', () => {
    expect(verlangtNochEtwas('Offen bleibt nur, in der NK-Abrechnung die Kostenart zu prüfen.')).toBe(false);
    expect(verlangtNochEtwas('Bitte prüfen, ob das Original vorliegt.')).toBe(true);
  });
  test('betragPasst ±2 %', () => {
    expect(betragPasst(-1875.98, 1876.08)).toBe(true);
    expect(betragPasst(-1800, 1876.08)).toBe(false);
    expect(betragPasst(-10, null)).toBe(false);
  });
  test('Schlusstext nennt Buchung, Zahlung, Ablage und verweist die Kostenart in die Vorprüfung', () => {
    const t = schlussText(basis());
    expect(t.naechsterSchritt).toContain('#135');
    expect(t.naechsterSchritt).toContain('1.875,98 €');
    expect(t.naechsterSchritt).toContain('6-Marktgasse 24');
    expect(t.naechsterSchritt).toContain('Vorprüfung');
    expect(t.kurzfassung).toBe('Verbucht und bezahlt 14.12.');
  });
});

describe('Variante A (Umbau Stufe 7, Owner 14.12.2026)', () => {
  test('selbst schließen nur unter 10.000 € und mit Regel-Kostenart oder bestätigtem Vorschlag', () => {
    const z = (betrag: number) => ({ betrag, datum: '2026-12-01', konto: 'x', gegenpartei: 'y', umsatz: 1 } as any);
    expect(SCHLUSS_GRENZE).toBe(10_000);
    expect(schlussVorbehalt({ zahlung: z(9_999.99), buchung: { status: 'gebucht', text: '', zeit: '' } })).toBeNull();
    expect(schlussVorbehalt({ zahlung: z(10_000), buchung: { status: 'gebucht', text: '', zeit: '' } })).toMatch(/ab 10\.000 €/);
    expect(schlussVorbehalt({ zahlung: z(-12_000) })).toMatch(/ab 10\.000/);
    expect(schlussVorbehalt({ zahlung: z(500), buchung: { status: 'gebucht', text: '', zeit: '', ki: true } })).toBeNull();   // KI-Kostenart kein Vorbehalt mehr (22.12.2026)
    expect(schlussVorbehalt({ zahlung: z(500), buchung: { status: 'gebucht', text: '', zeit: '', ki: true, bestaetigt: '2026-12-14' } })).toBeNull();
  });
});
