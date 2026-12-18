/**
 * Freigaben direkt (Owner-Freigabe 17.12.2026 19:32): Einstufung „einfach“ und die Prüfungen vor dem Abschluss — rein.
 * Die Texte stammen aus dem Bestand (Freigabeschritte Dezember 2026), damit die Regel an echten Fällen hängt.
 */
import { describe, expect, test } from 'bun:test';
import { einfacheFreigabe, direktPruefungen, direktEntscheid, offenerPunkt } from '../direkt.js';

const umfeld = (x: Partial<Parameters<typeof direktPruefungen>[1]> = {}) => ({
  heute: '2026-12-18', elemente: [{ typ: 'mail', bewertung: { fakten: { betraege: [{ betrag: 8.99 }] } } }], andereSchritte: [], ownerHinweiseDanach: [], ...x,
});

describe('Einstufung: nur noch abschließen', () => {
  test('Abschlussvorschlag der Schlussregel (mit und ohne Vorbehalt) ist einfach', () => {
    expect(einfacheFreigabe({ vorschlag: 'd', naechsterSchritt: 'Abschluss vorgeschlagen – bitte „Erledigt“ bestätigen. Nichts mehr zu tun: Bescheinigung ist verbucht und abgelegt, die Frist 26.05.2027 ist angelegt (Erinnerung ab 28.04.2027). Keine Antwort nötig.' })?.regel)
      .toBe('abschluss-vorschlag');
    expect(einfacheFreigabe({ vorschlag: 'a', naechsterSchritt: 'Abschluss vorgeschlagen (Betrag ab 10.000 €) – bitte „Erledigt“ bestätigen. Erledigt: gebucht 12.400,00 € (#88, Heizung); bezahlt: 12.01.2026 vom Mietkonto.' })?.regel)
      .toBe('abschluss-vorschlag');
  });
  test('Ergebnissatz ohne Rest ist einfach (cc hatte die Arbeit schon getan)', () => {
    for (const t of [
      'Erledigt: RTL+ Oktober und November 2026 (je 8,99 €) abgelegt und privat gebucht; Abbuchungen 30.10. und 01.12.2026 auf …0028 belegt.',
      'Erledigt: R26/2787 (269,88 €, umlagefähig, #114/#115) und Mahngebühr 5,05 € (nicht umlagefähig, #136) gebucht und abgelegt; bezahlt 09.12.2026 (274,93 €).',
      'Nichts mehr zu tun: Bescheinigung ist verbucht und abgelegt.',
    ]) expect(einfacheFreigabe({ vorschlag: 'a', naechsterSchritt: t })?.regel).toBe('ergebnis-ohne-rest');
  });
  test('Ergebnissatz MIT offenem Punkt ist Arbeit (Befunde im Bestand)', () => {
    for (const t of [
      'Erledigt: Kostenart geprüft und Buchung korrigiert (umlagefähig, MwSt. je Position). Offen nur: Mahngebühr 5,05 € ist nicht gebucht.',
      'Abgelegt und gebucht (privat): November INV-DF-DEU-5412011 (253,99 €). Lastschrift Dezember auf Volksbank …0028 erwartet 11.–13.12.2026.',
      'Abgelegt und gebucht. Händlerrechnung mytheresa fehlt (nur PayPal-Beleg).',
      'Gebucht nach Bankumsatz. Offen: Rechnungs-PDF aus dem Telekom-Kundencenter holen und in Buchhaltung 2026-11 privat ablegen.',
      'Erledigt: Leiber Re 206374 abgelegt, gebucht und bezahlt. Nicht in den Zahlungslauf – sonst Doppelzahlung.',
      'Abschluss vorgeschlagen – bitte „Erledigt“ bestätigen. Kostenart mit Doris klären.',
    ]) expect(einfacheFreigabe({ vorschlag: 'a', naechsterSchritt: t })).toBeNull();
  });
  test('echte Arbeit, Entwürfe und Reklamationen sind nie einfach', () => {
    expect(einfacheFreigabe({ vorschlag: 'a', naechsterSchritt: 'Beleg ablegen und buchen: Objekt privat, Abo, 19,99 €' })).toBeNull();
    expect(einfacheFreigabe({ vorschlag: 'd', naechsterSchritt: 'Frist 2026-12-20 anlegen (Quelle: Rotary-Wochenbericht)' })).toBeNull();
    expect(einfacheFreigabe({ vorschlag: 'c', naechsterSchritt: 'Erledigt: Antwort liegt vor' })).toBeNull();
    expect(einfacheFreigabe({ vorschlag: 'e', naechsterSchritt: 'Nichts mehr zu tun.' })).toBeNull();
    expect(einfacheFreigabe({ vorschlag: 'b', naechsterSchritt: '' })).toBeNull();
  });
  test('offenerPunkt: Rückfrage und Owner-Aufgabe zählen', () => {
    expect(offenerPunkt('Erledigt. Owner: bitte unterschreiben.')).toBe(true);
    expect(offenerPunkt('Erledigt, gebucht und bezahlt?')).toBe(true);
    expect(offenerPunkt('Erledigt: abgelegt und gebucht; Abbuchung belegt.')).toBe(false);
  });
});

describe('Prüfungen vor dem direkten Abschluss (wie cc)', () => {
  const v = { status: 'offen', vorschlag: 'a', buchung: { status: 'gebucht' }, zahlung: { betrag: -8.99, konto: 'VR …0028' }, zahlungsplan: { art: 'lastschrift', betrag: 8.99 } } as any;
  test('alles da → nichts fehlt', () => {
    expect(direktPruefungen(v, umfeld())).toEqual([]);
  });
  test('P05 Zahlpflicht bis belegt: Lastschrift ohne Bankumsatz', () => {
    expect(direktPruefungen({ ...v, zahlung: null }, umfeld())).toContain('Zahlung nicht belegt (Lastschrift 8,99 €)');
    expect(direktPruefungen({ ...v, zahlung: null, zahlungsplan: { art: 'erstattung', betrag: 2490 } }, umfeld()).join()).toContain('Erstattung 2.490,00 €');
  });
  test('Art a ohne gebuchte Buchung, Pflichtangaben, Status', () => {
    expect(direktPruefungen({ ...v, buchung: { status: 'offen' } }, umfeld())).toContain('Buchung nicht am Vorgang');
    expect(direktPruefungen(v, umfeld({ elemente: [] }))).toContain('Beleg/Rechnung');
    expect(direktPruefungen({ ...v, status: 'ruhend' }, umfeld())).toContain('Vorgang ist ruhend');
  });
  test('offene Frist ab heute, erledigte und vergangene nicht', () => {
    const f = direktPruefungen({ ...v, fristen: [{ termin: '2027-07-02', was: 'Kündigung spätestens' }, { termin: '2026-12-01' }, { termin: '2027-01-01', erledigt: '2026-12-10' }] }, umfeld());
    expect(f).toEqual(['offene Frist 2027-07-02 (Kündigung spätestens)']);
  });
  test('offene Teilaufgaben und neue Owner-Hinweise', () => {
    expect(direktPruefungen(v, umfeld({ andereSchritte: [{ art: 'aufgabe', status: 'offen' }] }))).toContain('offene Aufgabe (Entwurf senden)');
    expect(direktPruefungen(v, umfeld({ andereSchritte: [{ art: 'freigabe', status: 'uebergeben' }] }))).toContain('Auftrag läuft noch bei cc');
    expect(direktPruefungen(v, umfeld({ ownerHinweiseDanach: ['bitte noch X prüfen'] }))).toContain('Ihr Hinweis nach dem Vorschlag (cc liest ihn)');
  });
  test('direktEntscheid: einfach + geprüft → möglich; einfach + Lücke → an cc mit Grund; Arbeit → keine Regel', () => {
    const ok = direktEntscheid({ ...v, naechsterSchritt: 'Erledigt: abgelegt und gebucht; Abbuchung belegt.' }, umfeld());
    expect(ok).toMatchObject({ moeglich: true, regel: 'ergebnis-ohne-rest', fehlt: [] });
    const luecke = direktEntscheid({ ...v, zahlung: null, naechsterSchritt: 'Erledigt: abgelegt und gebucht.' }, umfeld());
    expect(luecke.moeglich).toBe(false);
    expect(luecke.fehlt.length).toBeGreaterThan(0);
    expect(direktEntscheid({ ...v, naechsterSchritt: 'Beleg ablegen und buchen' }, umfeld())).toMatchObject({ moeglich: false, regel: null, fehlt: [] });
  });
});
