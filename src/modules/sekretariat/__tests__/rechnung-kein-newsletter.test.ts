/**
 * Rechnungen nie als Newsletter aussortieren (Owner-Freigabe 17.12.2026 13:04).
 * Befund: „Deine Rechnung von Apple“ (no_reply@email.apple.com) und OTTO-Payments „Zahlungsinformation … zur Rechnung“
 * (noreply@mail.otto-payments.de) fielen als „Newsletter“ heraus — email.-/mail.-Unterdomain und List-Unsubscribe.
 */
import { describe, expect, test } from 'bun:test';
import { vorfilter, type Element } from '../element.js';
import { STANDARD_REGELN, belegMerkmal, kopfAusschluss, type BewertungsEingang } from '../../mail-register/relevanz.js';
import { STANDARD_DOK_REGELN } from '../../doc-register/relevanz.js';

const R = STANDARD_REGELN;
const D = STANDARD_DOK_REGELN;
const NL = { 'list-unsubscribe': '<mailto:x@y>' };
const mail = (t: Partial<Element>): Element => ({
  typ: 'mail', kennung: 'm-test', quelle: 'yahoo', datum: '2026-12-15T10:00:00Z', titel: '', von: 'x@shop.de', text: '', kopf: NL, ...t,
});
const kopf = (t: Partial<BewertungsEingang>): BewertungsEingang => ({ absender: 'x@shop.de', absenderName: '', betreff: '', ordner: 'Inbox', kopf: NL, ...t });

describe('Rechnung mit Newsletter-Kopf geht zur Bewertung', () => {
  test('Apple: „Deine Rechnung von Apple“', () => {
    expect(vorfilter(mail({ von: 'no_reply@email.apple.com', titel: 'Deine Rechnung von Apple' }), R, D)).toBeNull();
  });
  test('OTTO-Payments: Zahlungsinformation zur Rechnung', () => {
    expect(vorfilter(mail({ von: 'noreply@mail.otto-payments.de', titel: 'Zahlungsinformation zu deinem Kauf bei adidas AG zur Rechnung vom 16.12.2026' }), R, D)).toBeNull();
  });
  test('OTTO-Payments schon am Absender, auch ohne Rechnungswort', () => {
    expect(belegMerkmal(kopf({ absender: 'noreply@mail.otto-payments.de', betreff: 'Dein Kauf' }))).toBe('Absender');
  });
  test('Apple „Ihre Apple Rechnungsnummer …“ von emea_invoicing@ (Abgleich 90 Tage)', () => {
    expect(vorfilter(mail({ von: 'emea_invoicing@email.apple.com', titel: 'Ihre Apple Rechnungsnummer UA37143179' }), R, D)).toBeNull();
    expect(belegMerkmal(kopf({ absender: 'emea_invoicing@email.apple.com', betreff: 'Ihr Konto' }))).toBe('Absender');
  });
  test('Anhang „Rechnung_….pdf“', () => {
    expect(vorfilter(mail({ von: 'news@mail.shop.de', titel: 'Danke für deinen Einkauf', anhaenge: ['Rechnung_4711.pdf'] }), R, D)).toBeNull();
  });
  test('Rechnungsnummer im Text', () => {
    expect(vorfilter(mail({ von: 'news@mail.shop.de', titel: 'Danke für deinen Einkauf', text: 'Rechnungsnummer: R-2026-1234\nBetrag 12,99 €' }), R, D)).toBeNull();
  });
  test('Vertragsbestätigung und Kündigungsbestätigung', () => {
    expect(kopfAusschluss(kopf({ absender: 'info@mail.vodafone.de', betreff: 'Ihre Vertragsbestätigung' }), R)).toBeNull();
    expect(kopfAusschluss(kopf({ absender: 'info@mail.gym.de', betreff: 'Kündigungsbestätigung' }), R)).toBeNull();
  });
});

/* KI-first (Owner-Freigabe 17.12.2026 15:43, Punkt 1): „Newsletter“ und „Paketstatus“ entscheiden nicht mehr ohne KI.
   Die Kopf-Erkennung (kopfAusschluss) bleibt für Mail-Register und Stundenbericht und erkennt echte Werbung weiter;
   im Sekretariat geht dieselbe Mail an die KI (vorfilter → null) und wird nur still abgelegt, wenn KI und Netz
   „unwichtig“ sagen. Bis 17.12.2026 legte der Vorfilter sie ohne KI ab. */
describe('Echte Werbung: Kopf-Erkennung bleibt, Sekretariat fragt die KI', () => {
  test('DATEV „Rechnungswesen: Informationen zum Jahreswechsel“ — kein ganzes Wort', () => {
    const t = { absender: 'newsletter@info.datev.de', betreff: 'Infoservice Rechnungswesen: Informationen zum Jahreswechsel' };
    expect(kopfAusschluss(kopf(t), R)).toBe('Newsletter');
    expect(vorfilter(mail({ von: t.absender, titel: t.betreff }), R, D)).toBeNull();
  });
  test('„Kauf auf Rechnung“ in der Fußzeile zählt nicht', () => {
    expect(kopfAusschluss(kopf({ absender: 'news@mail.shop.de', betreff: 'Winterschlussverkauf' }), R)).toBe('Newsletter');
    expect(vorfilter(mail({ von: 'news@mail.shop.de', titel: 'Winterschlussverkauf', text: 'Bequem per Kauf auf Rechnung bezahlen. Abmelden' }), R, D)).toBeNull();
  });
  test('getarnte Werbung „Ihre Rechnung: Sparen Sie 20 %“', () => {
    expect(kopfAusschluss(kopf({ betreff: 'Ihre Rechnung: Sparen Sie 20 %' }), R)).toBe('Newsletter');
  });
  test('gewöhnlicher Newsletter', () => {
    expect(kopfAusschluss(kopf({ absender: 'newsletter@shop.de', betreff: 'Angebote der Woche' }), R)).toBe('Newsletter');
    expect(vorfilter(mail({ von: 'newsletter@shop.de', titel: 'Angebote der Woche' }), R, D)).toBeNull();
  });
});

describe('Andere Ausschlüsse', () => {
  test('Gesundheitsrechnung geht zur KI (Sperre aufgehoben 22.12.2026)', () => {
    expect(vorfilter(mail({ von: 'info@email-zavamed.com', titel: 'Rechnung zu Ihrem Rezept' }), R, D)).toBeNull();
  });
  test('eigene Mail nur aus dem Gesendet-Ordner (die Absenderadresse allein beweist keinen Versand)', () => {
    expect(vorfilter(mail({ von: 'juergen.bickel@bikolino.com', titel: 'Rechnung Microsoft', kopf: {}, ordner: 'Gesendete Elemente' }), R, D)).toBe('eigene Mail');
    expect(vorfilter(mail({ von: 'juergen.bickel@bikolino.com', titel: 'Rechnung Microsoft', kopf: {} }), R, D)).toBeNull();
  });
  test('Paketstatus: Kopf-Erkennung bleibt, Sekretariat fragt die KI', () => {
    expect(kopfAusschluss(kopf({ absender: 'zustellung@dhl.de', betreff: 'Ihre Sendung kommt', kopf: {} }), R)).toBe('Paketstatus');
    expect(vorfilter(mail({ von: 'zustellung@dhl.de', titel: 'Ihre Sendung kommt', kopf: {} }), R, D)).toBeNull();
  });
});
