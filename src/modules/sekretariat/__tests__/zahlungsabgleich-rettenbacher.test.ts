/**
 * Regressionsfall L19 W2 Rettenbacher (Owner-Freigabe 15.12.2026 „ja, ausrollen.“, Fixes a–c):
 * Nachzahlung 237,51 € am 08.12. eingegangen, importiert 09.12.; der Owner setzte am 14.12. „wartet“.
 *  a) Suchbetrag aus dem geprüften Zahlungsplan auch bei Art „keine“; NK-Nachzahlung vom Mieter ist Eingang.
 *  b) Rückblick: einmal auch die schon vorhandenen Umsätze ab Belegdatum (nur Zahlungen, nur mit Betrag und Wort ≥ 5).
 *  c) Wer „wartet“ verlässt, verliert die Wartedaten.
 */
import { describe, expect, test } from 'bun:test';
import { erwarteteRichtung, planMerkmale, findeZahlung, type Merkmale } from '../zahlungsabgleich.js';
import { rueckblickAb, rueckblickAnlass, wartenBedingung } from '../warten.js';
import { raeumeWartedaten } from '../uebergaenge.js';

const TEXT = 'L19 NK-Abrechnung 2025 W2 Rettenbacher Versand L19-NK2025-W2-Rettenbacher Sekretariat prüft bis heute (2026-12-14), '
  + 'ob Nachzahlung 237,51 € von Rettenbacher eingegangen ist; falls kein Eingang: Zahlungserinnerung senden. Fakten eintragen: '
  + 'Nachzahlung 237,51 € bis 14.12.2026; neue Vorauszahlung 400,00 €/Monat ab 01.02.2027';
const PLAN = { hash: 'h', art: 'keine' as const, betrag: 237.51, empfaenger: 'Rettenbacher', faellig: '2026-12-14', konto: null, zweck: 'NK 2025 L19 W2', sicher: true, gelesen: '', quelle: 'ki' as const };
const UMSATZ = { id: 1, datum: '2026-12-08', betrag: 237.51, gegenueber: 'Richard Maximilian Rettenbacher Philippa Jane Rettenba', ibanEnde: '', text: 'NK 2025 L19 W2', konto: 'KSK …9268' };

describe('a) Suchbetrag und Richtung', () => {
  test('Zahlungsplan „keine“ mit sicherem Betrag liefert den Betrag; Erstattung weiter nicht', () => {
    expect(planMerkmale({ zahlungsplan: PLAN, erstellt: '2026-11-30T09:07:10Z' }).betrag).toBe(237.51);
    expect(planMerkmale({ zahlungsplan: { ...PLAN, art: 'erstattung' }, erstellt: '2026-11-30' }).betrag).toBeNull();
    expect(planMerkmale({ zahlungsplan: { ...PLAN, sicher: false }, erstellt: '2026-11-30' }).betrag).toBeNull();
  });
  test('NK-Nachzahlung vom Mieter ist Eingang – auch mit „bis“ und „Vorauszahlung“ im Text', () => {
    expect(erwarteteRichtung(TEXT)).toBe('ein');
    expect(erwarteteRichtung('S28 Heizkostenabrechnung 2025 W1 Krasniqi Versand, Nachzahlung 120,00 € bis 31.12.')).toBe('ein');
  });
  test('Guthaben, Auszahlung oder eigene Nachzahlung an Versorger bleiben Ausgang', () => {
    expect(erwarteteRichtung('NK-Abrechnung 2025 W2 Mieter: Guthaben 80 € auszahlen, Nachzahlung Heizung verrechnet')).toBe('aus');
    expect(erwarteteRichtung('SWT Jahresabrechnung Strom MG22, Nachzahlung 18,75 € per Lastschrift bis 20.12.')).toBe('aus');
    expect(erwarteteRichtung('Guthaben Mieter W2 auszahlen, Erstattung NK')).toBe('aus');
  });
  test('Regressionsfall: findeZahlung trifft die 237,51 € vom 08.12.', () => {
    const pm = planMerkmale({ zahlungsplan: PLAN, erstellt: '2026-11-30T09:07:10Z' });
    const m: Merkmale = { kennung: 'v-8e724a8d', richtung: erwarteteRichtung(TEXT), worte: ['rettenbacher'], ibanEnden: [], nummern: [],
      betraege: new Map([[420000, { frueh: '2026-11-30', spaet: '2026-12-02' }], [23751, { frueh: pm.datum, spaet: pm.datum }]]) };
    expect(findeZahlung(m, [UMSATZ], new Set(), '2026-12-15')?.id).toBe(1);
  });
});

describe('b) Rückblick beim Warten', () => {
  const roh = (x: Partial<{ amount: string; booking: string; imported: string; name: string; ref: string }>) => ({
    id: '1', amount: x.amount ?? '237.51', counterparty_name: x.name ?? UMSATZ.gegenueber, reference: x.ref ?? 'NK 2025 L19 W2',
    booking_date: new Date(`${x.booking ?? '2026-12-08'}T00:00:00Z`), konto: 'KSK …9268', imported_at: new Date(x.imported ?? '2026-12-09T08:33:59Z') });
  const w = wartenBedingung('Eingang Nachzahlung 237,51 € von Rettenbacher (fällig 2026-12-14)', '2026-12-21', '2026-12-14T18:20:05Z', 'owner');
  const ab = rueckblickAb({ erstellt: '2026-11-30T09:07:10Z' } as any);
  test('Regressionsfall: die vor dem Warten importierte Zahlung weckt', () => {
    expect(ab).toBe('2026-11-27');
    expect(rueckblickAnlass(w, ab, [roh({})], 'ein')).toMatch(/237,51 €/);
  });
  test('nur einmal, nur vor `seit` importiert, nur ab Belegdatum', () => {
    expect(rueckblickAnlass({ ...w, rueckblick: '2026-12-15T10:00:00Z' }, ab, [roh({})], 'ein')).toBeNull();
    expect(rueckblickAnlass(w, ab, [roh({ imported: '2026-12-15T08:00:00Z' })], 'ein')).toBeNull();  // zählt beim normalen Wecken
    expect(rueckblickAnlass(w, ab, [roh({ booking: '2026-11-20' })], 'ein')).toBeNull();
  });
  test('Warten auf ein Schreiben oder ohne Betrag: kein Rückblick (Probelauf Rotary/Wikimedia)', () => {
    const spende = wartenBedingung('Spendenbescheinigung 2026 über 5.000 € vom Rotary RC Hohenkarpfen', '2027-01-31', '2026-12-14T18:00:00Z', 'cc');
    expect(rueckblickAnlass(spende, '2026-11-01', [roh({ amount: '5000', name: 'Jürgen Bickel', ref: 'Übertrag bikolino' })], null)).toBeNull();
    const ohne = wartenBedingung('Eingang Erstattung von Rettenbacher', '2026-12-21', '2026-12-14T18:20:05Z', 'owner');
    expect(rueckblickAnlass(ohne, ab, [roh({})], 'ein')).toBeNull();
  });
  test('Lastschrift-Warten (art) bleibt beim Zahlungsabgleich', () => {
    expect(rueckblickAnlass({ ...w, art: 'lastschrift' }, ab, [roh({})], 'ein')).toBeNull();
  });
});

describe('c) Wartedaten beim Verlassen von „wartet“', () => {
  const v = () => ({ status: 'offen', warten: { worauf: 'x' }, wartetAuf: 'x' }) as any;
  test('wartet → offen/erledigt/freigegeben: weg; wartet → wartet oder offen → freigegeben: bleibt', () => {
    for (const nach of ['offen', 'erledigt', 'freigegeben'] as const) { const x = v(); raeumeWartedaten(x, 'wartet', nach); expect(x.warten).toBeUndefined(); expect(x.wartetAuf).toBeUndefined(); }
    const a = v(); raeumeWartedaten(a, 'wartet', 'wartet'); expect(a.warten).toBeDefined();
    const b = v(); raeumeWartedaten(b, 'offen', 'freigegeben'); expect(b.wartetAuf).toBe('x');
  });
});
