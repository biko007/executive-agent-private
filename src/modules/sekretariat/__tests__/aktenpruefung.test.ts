import { describe, expect, test } from 'bun:test';
import { doppelte, objektWiderspruch, schrittWiderspruch, liegtBrach, titelAnnehmbar, titelEingabe, pruefReport, type BelegKurz } from '../aktenpruefung.js';
import type { Vorgang } from '../lauf.js';

const v = (x: Partial<Vorgang>): Vorgang => ({
  kennung: 'v-1', kurz: 'K', titel: 'MG24 Wartung', objekt: 'MG24', status: 'offen', erstellt: '2026-11-01T00:00:00Z', aktualisiert: '2026-11-01T00:00:00Z',
  frist: null, vorschlag: 'a', naechsterSchritt: '', begruendung: '', elemente: [], ...x,
} as Vorgang);
const beleg = (x: Partial<BelegKurz>): BelegKurz => ({ kennung: 'm-1', typ: 'mail', titel: 'Rechnung', von: 'a@firma.de', datum: '2026-11-10', nummern: [], betraege: [], erwartet: '', ...x });

describe('Aktenprüfung — feste Regeln', () => {
  test('doppel: gleiche Rechnungsnummer in zwei offenen Vorgängen (Befund Maurer 09.12.2026)', () => {
    const a = v({ kennung: 'v-a', kurz: 'A', erstellt: '2026-11-01' }), b = v({ kennung: 'v-b', kurz: 'B', erstellt: '2026-11-05' });
    const belege = new Map([['v-a', [beleg({ nummern: ['RE 26115817'] })]], ['v-b', [beleg({ kennung: 'm-2', nummern: ['RE 26115817'] })]]]);
    const r = doppelte([a, b], belege);
    expect(r).toHaveLength(1);
    expect(r[0].vorgang).toBe('v-b');
    expect(r[0].text).toContain('26115817');
  });
  test('doppel: gleicher Betrag aus einem Sammelordner ist kein Doppel (NK-Versand)', () => {
    const a = v({ kennung: 'v-a' }), b = v({ kennung: 'v-b', erstellt: '2026-11-02' });
    const belege = new Map([
      ['v-a', [beleg({ typ: 'dokument', von: '/austausch/nk2025-versand', titel: 'x.pdf', betraege: [899.91] })]],
      ['v-b', [beleg({ typ: 'dokument', von: '/austausch/nk2025-versand', titel: 'y.pdf', betraege: [899.91] })]]]);
    expect(doppelte([a, b], belege)).toHaveLength(0);
  });
  test('doppel: gleicher Betrag vom selben Mailabsender binnen 10 Tagen, nicht nach einem Monat (Abo)', () => {
    const a = v({ kennung: 'v-a' }), b = v({ kennung: 'v-b', erstellt: '2026-11-02' });
    const nah = new Map([['v-a', [beleg({ betraege: [120] })]], ['v-b', [beleg({ datum: '2026-11-15', betraege: [120] })]]]);
    const fern = new Map([['v-a', [beleg({ betraege: [120] })]], ['v-b', [beleg({ datum: '2026-12-10', betraege: [120] })]]]);
    expect(doppelte([a, b], nah)).toHaveLength(1);
    expect(doppelte([a, b], fern)).toHaveLength(0);
  });
  test('objekt: Kürzel im Titel widerspricht dem Objektfeld (Befund Telekom ZZ5)', () => {
    expect(objektWiderspruch(v({ titel: 'ZZ5 Telekom Festnetz', objekt: 'MG22' }))?.text).toContain('ZZ5');
    expect(objektWiderspruch(v({ titel: 'ZZ5 Telekom Festnetz', objekt: 'ZZ5' }))).toBeNull();
    expect(objektWiderspruch(v({ titel: 'privat Spotify', objekt: null }))).toBeNull();
  });
  test('schritt: „buchen“ trotz Buchung, „überweisen“ trotz Bankumsatz', () => {
    const gebucht = v({ naechsterSchritt: 'Beleg ablegen und buchen', buchung: { status: 'gebucht', text: 'x', zeit: 'z' } });
    expect(schrittWiderspruch(gebucht)).toHaveLength(1);
    expect(schrittWiderspruch({ ...gebucht, naechsterSchritt: 'Abgelegt und gebucht.' })).toHaveLength(0);
    const bezahlt = v({ naechsterSchritt: 'Überweisung an HOMA veranlassen', zahlung: { umsatz: 1, datum: '2026-12-01', betrag: 10, gegenueber: 'HOMA', konto: 'k', gesehen: 'g' } });
    expect(schrittWiderspruch(bezahlt)[0].text).toContain('Bankumsatz');
  });
  test('liegt: Frist > 7 Tage vorbei und 14 Tage keine Bewegung', () => {
    expect(liegtBrach(v({ fristAbgelaufen: '2026-11-20', aktualisiert: '2026-11-20T00:00:00Z' }), '2026-12-09')).not.toBeNull();
    expect(liegtBrach(v({ fristAbgelaufen: '2026-11-20', aktualisiert: '2026-12-01T00:00:00Z' }), '2026-12-09')).toBeNull();
    expect(liegtBrach(v({ status: 'ruhend', fristAbgelaufen: '2026-10-01' }), '2026-12-09')).toBeNull();
  });
});

describe('Aktenprüfung — Titel', () => {
  test('Lazic-Fall: Wohnung raus, Kürzel bleibt → angenommen', () => {
    expect(titelAnnehmbar('MG24 Wartung historische Türen und Fenster WHG W2 Lazic', 'MG24 Wartung historische Türen und Fenster'))
      .toBe('MG24 Wartung historische Türen und Fenster');
  });
  test('anderes Objektkürzel → abgelehnt', () => {
    expect(titelAnnehmbar('MG24 Wartung Fenster', 'MG22 Wartung Fenster')).toBeNull();
  });
  test('neue Nummer im Titel → abgelehnt (Sachfrage, nur melden)', () => {
    expect(titelAnnehmbar('N24 Ausgangsrechnung 2026-0039 RF', 'N24 Ausgangsrechnung 2026-0041 RF')).toBeNull();
    expect(titelAnnehmbar('privat RTL+ Abo Oktober 2026', 'privat RTL+ Abo')).toBe('privat RTL+ Abo');
  });
  test('Eingabe an die KI mit voller IBAN, ohne Passwort (Owner 22.12.2026)', () => {
    const t = titelEingabe(v({}), [beleg({ titel: 'Zahlung an DE89370400440532013000, PW: Geheim1' })]);
    expect(t).toContain('DE89370400440532013000');
    expect(t).not.toContain('Geheim1');
  });
  test('Report nur bei Befunden, mit Kopfblock', () => {
    expect(pruefReport({ geprueft: 3, befunde: [], korrigiert: 0, kostenUsd: 0 }, '2026-12-10')).toBeNull();
    const r = pruefReport({ geprueft: 3, korrigiert: 0, kostenUsd: 0,
      befunde: [{ vorgang: 'v-1', kurz: 'K', titel: 't', regel: 'objekt', text: 'x', korrigiert: false }] }, '2026-12-10')!;
    expect(r.startsWith('---\ntitel: Aktenprüfung 10.12.2026')).toBe(true);
    expect(r).toContain('status: hinweis');
  });
});

import { eigeneAblage } from '../lauf.js';
describe('Eigene Ablage öffnet keinen erledigten Vorgang (Befund N24 2026-0042)', () => {
  const buchung = { status: 'gebucht' as const, zeit: 'z',
    text: 'Beleg abgelegt (SharePoint Scans/Austausch_SP/Buchhaltung 2026-12 La Perla/2026-12-01_N24 La Perla Rechnung 2026-0042 Suite Plus RF Maschinenbau.pdf)' };
  test('abgelegte Datei wird erkannt', () => {
    expect(eigeneAblage({ buchung }, { typ: 'dokument', titel: '2026-12-01_N24 La Perla Rechnung 2026-0042 Suite Plus RF Maschinenbau.pdf' })).toBe(true);
  });
  test('andere Datei, Mail oder ungebuchter Vorgang nicht', () => {
    expect(eigeneAblage({ buchung }, { typ: 'dokument', titel: '2026-12-05_N24 Mahnung RF Maschinenbau.pdf' })).toBe(false);
    expect(eigeneAblage({ buchung }, { typ: 'mail', titel: '2026-12-01_N24 La Perla Rechnung 2026-0042 Suite Plus RF Maschinenbau.pdf' })).toBe(false);
    expect(eigeneAblage({ buchung: { ...buchung, status: 'offen' } }, { typ: 'dokument', titel: '2026-12-01_N24 La Perla Rechnung 2026-0042 Suite Plus RF Maschinenbau.pdf' })).toBe(false);
  });
});
