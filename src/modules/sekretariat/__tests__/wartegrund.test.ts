/**
 * Wartegrund sichtbar + „Wartet…“ mit vorgeschlagenem Datum (Owner-Freigabe 17.12.2026 08:18
 * „Freigegeben, bauen – Wartegrund sichtbar und Wartet-Datum vorschlagen“). Rein, ohne Datenbank.
 *
 * Beispiel des Owners: v-f111c419 Porsche Connect 911 Turbo, 13,19 € per Karte, monatlich am 17. auf Revolut belastet.
 */
import { describe, expect, test } from 'bun:test';
import { wartegrundVon, wartegrundGilt, naechsterMonat, gegenstellenWorte, type Umsatz } from '../wartegrund.js';
import { wartenBedingung } from '../warten.js';

const porsche = {
  status: 'offen', vorschlag: 'a', zahlung: null,
  zahlungsplan: { art: 'keine', betrag: 13.19, empfaenger: 'Porsche Connect Store', faellig: null },
  buchung: { betrag: 13.19, text: 'privat, Kfz-Nebenkosten (Porsche Connect Abo) … Zahlungsart MasterCard – Belastung bis Kartenabrechnung 30.11.2026 nicht gefunden' },
  naechsterSchritt: 'Beleg ablegen … Zahlung per MasterCard.', kurzfassung: 'Beleg buchen: privat, Porsche Connect Store, 13,19 € brutto, MasterCard',
};
const revolut = (datum: string, betrag = -13.19, name = 'Porsche'): Umsatz => ({ datum, betrag, name, zweck: `Porsche Kartenbezahlung | Beginn ${datum}`, konto: 'Revolut · JB · Privat' });
const verlauf = ['2026-09-17', '2026-10-17', '2026-11-17'].map((d) => revolut(d));

describe('Wartegrund: wann er gilt', () => {
  test('offener Belegvorgang ohne Umsatz mit Betrag → gilt', () => {
    expect(wartegrundGilt(porsche)).toEqual({ betrag: 13.19 });
  });
  test('Umsatz schon zugeordnet → kein Wartegrund', () => {
    expect(wartegrundVon({ ...porsche, zahlung: { betrag: -13.19 } }, verlauf, '2026-12-17')).toBeNull();
  });
  test('eigene Überweisung ist Owner-Aufgabe, nie Warten (Owner 13.12.2026)', () => {
    expect(wartegrundVon({ ...porsche, zahlungsplan: { art: 'ueberweisen', betrag: 13.19, empfaenger: 'Porsche' } }, verlauf, '2026-12-17')).toBeNull();
  });
  test('wartet, ruhend, erledigt → kein Wartegrund (nur offen)', () => {
    for (const status of ['wartet', 'ruhend', 'erledigt', 'freigegeben']) expect(wartegrundVon({ ...porsche, status }, verlauf, '2026-12-17')).toBeNull();
  });
  test('Familie: Umsätze kommen nie in die Bankdaten → kein Wartegrund (Probe Bestand 17.12.2026, Rundfunkbeitrag)', () => {
    expect(wartegrundVon({ ...porsche, mandant: 'familie', zahlungsplan: { art: 'lastschrift', betrag: 110.16, empfaenger: 'Beitragsservice' } }, [], '2026-12-17')).toBeNull();
  });
  test('Erstattung mit Datum Jahre voraus = Antragsfrist, Owner handelt (Probe Bestand 17.12.2026, CH-Quellensteuer)', () => {
    expect(wartegrundVon({ ...porsche, zahlungsplan: { art: 'erstattung', betrag: 92.92, empfaenger: 'Eidgenössische Steuerverwaltung', faellig: '2029-12-31' } }, [], '2026-12-17')).toBeNull();
    expect(wartegrundVon({ ...porsche, zahlungsplan: { art: 'erstattung', betrag: 92.92, empfaenger: 'ESTV', faellig: '2027-01-10' } }, [], '2026-12-17')!.termin).toBe('2027-01-11');
  });
  test('Erstattung, die der Owner erst beantragen muss → kein Wartegrund; Beleg mit „Zuordnung entscheidet die Buchhaltung“ schon', () => {
    expect(wartegrundVon({ ...porsche, zahlungsplan: { art: 'erstattung', betrag: 92.92, empfaenger: 'ESTV', faellig: '2027-01-10' }, naechsterSchritt: 'Rückforderung beantragen' }, [], '2026-12-17')).toBeNull();
    expect(wartegrundVon({ ...porsche, naechsterSchritt: 'Objekt leer (Zuordnung entscheidet die Buchhaltung)' }, verlauf, '2026-12-17')).not.toBeNull();
  });
  test('Familie auch an der Kurzbezeichnung „Fam-…“ erkannt', () => {
    expect(wartegrundVon({ ...porsche, mandant: null, kurz: 'Fam-Waltraud-Rundfunkbeitrag' }, verlauf, '2026-12-17')).toBeNull();
  });
  test('ohne Betrag oder ohne Geldbezug → keiner', () => {
    expect(wartegrundVon({ ...porsche, zahlungsplan: { art: 'keine', betrag: null }, buchung: null }, verlauf, '2026-12-17')).toBeNull();
    expect(wartegrundVon({ ...porsche, vorschlag: 'c', zahlungsplan: { art: 'keine', betrag: 13.19 } }, verlauf, '2026-12-17')).toBeNull();
  });
});

describe('Wartegrund: Termin nur aus Quellen', () => {
  test('Porsche: monatlich am 17. laut Zahlungsverlauf → erwartet 17.12., Vorschlag 18.12.', () => {
    const w = wartegrundVon(porsche, verlauf, '2026-12-17')!;
    expect(w.art).toBe('karte');
    expect(w.worauf).toBe('Kartenbelastung 13,19 € Porsche Connect Store');
    expect(w.erwartet).toBe('2026-12-17');
    expect(w.termin).toBe('2026-12-18');
    expect(w.text).toContain('zuletzt 17.11.2026, Revolut · JB · Privat');
  });
  test('Lastschrift mit Einzugstermin im Beleg → Termin = Einzug + 1 Tag', () => {
    const w = wartegrundVon({ ...porsche, zahlungsplan: { art: 'lastschrift', betrag: 88.4, empfaenger: 'Zisch-Frisch', faellig: '2026-12-22' }, buchung: null }, [], '2026-12-17')!;
    expect(w.art).toBe('lastschrift');
    expect(w.erwartet).toBe('2026-12-22');
    expect(w.termin).toBe('2026-12-23');
    expect(w.quelle).toBe('Fälligkeit laut Beleg 22.12.2026');
  });
  test('Fälligkeit vorbei → Vorschlag frühestens morgen (Termin muss nach heute liegen)', () => {
    const w = wartegrundVon({ ...porsche, zahlungsplan: { art: 'lastschrift', betrag: 88.4, empfaenger: 'Zisch-Frisch', faellig: '2026-12-10' } }, [], '2026-12-17')!;
    expect(w.termin).toBe('2026-12-18');
  });
  test('kein Termin im Beleg, kein Verlauf → Datum leer, Grund genannt (nichts erfinden)', () => {
    const w = wartegrundVon(porsche, [], '2026-12-17')!;
    expect(w.erwartet).toBeNull();
    expect(w.termin).toBeNull();
    expect(w.text).toContain('kein Termin: weder Fälligkeit im Beleg noch regelmäßige Belastung im Zahlungsverlauf');
  });
  test('eine einzelne Belastung ist noch kein Rhythmus', () => {
    expect(wartegrundVon(porsche, [revolut('2026-11-17')], '2026-12-17')!.termin).toBeNull();
  });
  test('fremde Gegenstelle mit gleichem Betrag zählt nicht', () => {
    const fremd = ['2026-10-05', '2026-11-05'].map((d) => revolut(d, -13.19, 'Spotify'));
    expect(wartegrundVon(porsche, fremd.map((u) => ({ ...u, zweck: 'Abo' })), '2026-12-17')!.termin).toBeNull();
  });
  test('Gutschrift statt Belastung zählt nicht für eine Belastung', () => {
    expect(wartegrundVon(porsche, verlauf.map((u) => ({ ...u, betrag: 13.19 })), '2026-12-17')!.termin).toBeNull();
  });
  test('kein Monatsabstand (z. B. 2 Tage) → kein Termin', () => {
    expect(wartegrundVon(porsche, [revolut('2026-11-15'), revolut('2026-11-17')], '2026-12-17')!.termin).toBeNull();
  });
});

describe('Hilfen', () => {
  test('nächster Monat kürzt auf das Monatsende, Jahreswechsel', () => {
    expect(naechsterMonat('2026-01-31')).toBe('2026-02-28');
    expect(naechsterMonat('2026-12-17')).toBe('2027-01-17');
  });
  test('Gegenstellenworte ohne Füllwörter', () => {
    expect(gegenstellenWorte('Porsche Connect Store GmbH')).toEqual(['porsche', 'connect']);
  });
});

describe('Bestätigen mit „Wartet…“ und Wecken', () => {
  test('vorgeschlagener Text ist eine gültige Warte-Bedingung mit Betrag und Gegenstelle (Zahlungsabgleich weckt)', () => {
    const w = wartegrundVon(porsche, verlauf, '2026-12-17')!;
    const b = wartenBedingung(w.worauf, w.termin!, '2026-12-17T08:30:00Z', 'owner');
    expect(b.betrag).toBe(13.19);
    expect(b.worte).toContain('porsche');
    expect(b.termin).toBe('2026-12-18');
  });
});
