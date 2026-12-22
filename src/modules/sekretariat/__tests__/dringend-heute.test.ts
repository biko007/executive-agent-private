/**
 * Owner 22.12.2026 13:13 zu sechs „⚠️ Dringend“-Meldungen (08:13 fünf, 12:04 eine): „Zuviel Alarm. Warum?“
 * Regressionsfälle: die sechs echten Vorgänge (Stand der Meldung) melden nach der neuen Regel nichts; ein echter
 * Fall (Einspruchsfrist heute, nach dem Briefing angelegt) meldet genau einmal. Dazu die Fristart und die
 * Aktenprüfungsregel „frist“ mit den echten Texten.
 */
import { describe, expect, test } from 'bun:test';
import { dringendHeute, berlinTag, type DringendHeuteMerker } from '../dringend.js';
import { fristArt } from '../fristart.js';
import { fristOhneHandlung } from '../aktenpruefung.js';
import { vorgangsFrist, type ElementStand, type Vorgang } from '../lauf.js';
import type { ListenZeile } from '../akte.js';

const z = (kennung: string, kurz: string, x: Partial<ListenZeile>): ListenZeile => ({
  kennung, kurz, titel: kurz, objekt: null, mandant: 'privat', status: 'offen', vorschlag: 'c', vorschlagText: '', naechsterSchritt: '',
  kurzfassung: null, frist: null, fristAbgelaufen: null, wartetage: 0, betrag: null, absender: null, schritt: null, ansicht: 'fuer-sie',
  erstellt: '2026-12-01T00:00:00Z', delegiert: null, bezuege: [], warten: null, wartegrund: null, fehlt: [], ruhen: null, aktionen: [] as any,
  anzeige: '', ...x,
});
const el = (fristen: Array<{ datum: string; was: string }>, bis?: string): ElementStand =>
  ({ bewertung: { bis, fakten: { fristen } } } as unknown as ElementStand);

/* 22.12.2026 08:13 und 12:04 Berlin. */
const lauf1 = new Date('2026-12-22T07:07:10Z');
const lauf2 = new Date('2026-12-22T11:01:00Z');
const briefing = '2026-12-22T06:00:53Z';

/* Stand der sechs Vorgänge zur Meldung (DB 22.12.2026; Ansicht wie akte.liste). */
const sechs: ListenZeile[] = [
  z('v-54987baa', 'Privat-Mobilfunk-Telekom-EMail', { vorschlag: 'f', ansicht: 'kenntnis', fristAbgelaufen: '2026-12-21', erstellt: '2026-12-14T10:00:00Z' }),
  z('v-a262da30', 'Privat-Hotel-Burgwald-Lech-Booking', { status: 'wartet', ansicht: 'wartet', fristAbgelaufen: '2026-12-21', erstellt: '2026-12-17T10:00:00Z' }),
  z('v-0e6046c4', 'MG24-WMZ-Wartung-Maurer-Dez2026', { status: 'wartet', ansicht: 'wartet', frist: '2026-12-22', erstellt: '2026-12-01T10:00:00Z' }),
  z('v-27a047d2', 'L19-UnterversicherungVerzicht-Vohrer', { frist: '2026-12-22', erstellt: '2026-12-10T10:00:00Z',
    naechsterSchritt: 'Antwort von Vohrer (Herr Kurz) abwarten: Bestätigung des Unterversicherungsverzichts' }),
  z('v-84c01ebd', 'Privat-Datenrettung-Ontrack', { vorschlag: 'f', ansicht: 'kenntnis', frist: '2026-12-25', erstellt: '2026-12-15T10:00:00Z' }),
  z('v-3713a784', 'N24-Ausgangsrechnung-2026-0043-RF', { vorschlag: 'a', frist: '2027-01-11', betrag: 15000, erstellt: '2026-12-22T10:30:00Z' }),
];
const texte = new Map([
  ['v-0e6046c4', ['Überfällig: Bericht und Rechnung ist nicht eingetroffen']],
  ['v-27a047d2', ['Überfällig: Antwort Herr Kurz (Versicherungsmakler) zur Leutenbergstr. 19: Bestätigung Versicherungssumme 1914 und Unterversicherungsverzicht ab 01.01.2027 ist nicht eingetroffen']],
]);

describe('Dringend neu (22.12.2026): die sechs Meldungen des Tages', () => {
  test('Lauf 08:07 und Lauf 12:01: keine der sechs ist dringend, jede mit Grund', () => {
    for (const jetzt of [lauf1, lauf2]) {
      const r = dringendHeute({ zeilen: sechs, fristTexte: texte, jetzt, briefingZeit: briefing, merker: {} });
      expect(r.zeilen).toEqual([]);
      expect(r.pruefung.map((p) => p.dringend)).toEqual([false, false, false, false, false, false]);
    }
    const r = dringendHeute({ zeilen: sechs, fristTexte: texte, jetzt: lauf1, briefingZeit: briefing, merker: {} });
    const g = Object.fromEntries(r.pruefung.map((p) => [p.kurz, p.grund]));
    expect(g['Privat-Mobilfunk-Telekom-EMail']).toContain('kenntnis');
    expect(g['Privat-Hotel-Burgwald-Lech-Booking']).toContain('wartet');
    expect(g['MG24-WMZ-Wartung-Maurer-Dez2026']).toContain('wartet');
    expect(g['L19-UnterversicherungVerzicht-Vohrer']).toContain('kein Owner-Handlungstermin');
    expect(g['N24-Ausgangsrechnung-2026-0043-RF']).toContain('nicht heute');
  });

  test('echter Fall: Einspruchsfrist Finanzamt heute, nach dem Briefing angelegt → genau einmal', () => {
    const fall = z('v-x', 'Privat-Steuerbescheid-Einspruch', { frist: '2026-12-22', erstellt: '2026-12-22T09:00:00Z',
      naechsterSchritt: 'Einspruch gegen den Bescheid heute einlegen' });
    const r1 = dringendHeute({ zeilen: [fall], fristTexte: new Map([['v-x', ['Einspruchsfrist Bescheid 2025']]]), jetzt: lauf2, briefingZeit: briefing, merker: {} });
    expect(r1.zeilen).toHaveLength(1);
    expect(r1.zeilen[0]).toContain('Rechtsfolge');
    const r2 = dringendHeute({ zeilen: [fall], fristTexte: new Map([['v-x', ['Einspruchsfrist Bescheid 2025']]]), jetzt: lauf2, briefingZeit: briefing, merker: r1.merker });
    expect(r2.zeilen).toEqual([]);
  });

  test('derselbe Fall, aber schon vor dem Briefing angelegt → Briefing, kein Alarm', () => {
    const fall = z('v-x', 'Privat-Steuerbescheid-Einspruch', { frist: '2026-12-22', erstellt: '2026-12-20T09:00:00Z', naechsterSchritt: 'Einspruch einlegen' });
    expect(dringendHeute({ zeilen: [fall], fristTexte: new Map(), jetzt: lauf2, briefingZeit: briefing, merker: {} }).zeilen).toEqual([]);
  });

  test('Zahlung mit Mahnfolge morgen → nicht heute → Briefing', () => {
    const fall = z('v-y', 'Privat-Mahnung-Stadtwerke', { frist: '2026-12-23', erstellt: '2026-12-22T09:00:00Z', naechsterSchritt: 'Mahnung zahlen, sonst Sperre' });
    expect(dringendHeute({ zeilen: [fall], fristTexte: new Map(), jetzt: lauf2, briefingZeit: briefing, merker: {} as DringendHeuteMerker }).zeilen).toEqual([]);
  });

  test('Kalendertag in Berlin: 23:30 UTC ist schon der nächste Tag', () => {
    expect(berlinTag(new Date('2026-12-22T23:30:00Z'))).toBe('2026-12-23');
  });
});

describe('Fristart: Owner-Handlungstermin oder nicht (echte Texte 22.12.2026)', () => {
  test.each([
    ['Beginn Überprüfung Wärmemengenzähler MG24 durch Fa. Maurer (ggfs. bereits Freitag 04.12.2026)', 'dritter'],
    ['Fälligkeit Rechnung 2026-0043 (15.000,00 €) – Zahlungseingang RF Maschinen- und Anlagenbau prüfen', 'dritter'],
    ['Anreise Hotel Burgwald, Lech am Arlberg (16:00–20:00)', 'dritter'],
    ['Abreise/Check-out Hotel Burgwald ("morgen"), ausstehenden Saldo zahlen', 'owner'],
    ['Überfällig: Bericht und Rechnung ist nicht eingetroffen', 'nachfassen'],
    ['E-Mail-Adresse juergen.bickel@bikolino.com bei Telekom bestätigen (7 Tage ab Mail vom 2026-12-14)', 'owner'],
    ['Einspruchsfrist Bescheid 2025', 'owner'],
    ['Angebot Ontrack Datenrettung gültig (10 Tage ab Mail vom 2026-12-15)', 'owner'],
  ])('%s → %s', (was, art) => { expect(fristArt(was)).toBe(art as any); });

  test('vorgangsFrist übergeht Termine Dritter, auch wenn die KI sie als „bis“ übernahm', () => {
    const n24 = [el([{ datum: '2027-01-11', was: 'Fälligkeit Rechnung 2026-0043 (15.000,00 €) – Zahlungseingang RF prüfen' }], '2027-01-11')];
    expect(vorgangsFrist(n24, '2026-12-22T10:00:00Z')).toEqual({ frist: null, fristAbgelaufen: null });
    const steuer = [el([{ datum: '2027-01-11', was: 'Einspruchsfrist' }], '2027-01-11')];
    expect(vorgangsFrist(steuer, '2026-12-22T10:00:00Z').frist).toBe('2027-01-11');
  });
});

describe('Aktenprüfung „frist“: Fristen ohne Owner-Handlung korrigieren', () => {
  const v = (x: Partial<Vorgang>): Vorgang => ({ kennung: 'v-1', kurz: 'K', titel: 'T', objekt: null, status: 'offen', erstellt: '', aktualisiert: '',
    frist: null, vorschlag: 'd', naechsterSchritt: '', begruendung: '', elemente: [], ...x } as Vorgang);
  const zeit = '2026-12-22T13:30:00Z';

  test('MG24 WMZ: Wartungsbeginn ist keine Frist; Nachfass-Frist durch neues Warten überholt', () => {
    const k = fristOhneHandlung(v({ status: 'wartet', frist: '2026-12-04', warten: { termin: '2027-01-12', worauf: 'Bericht und Rechnung' } as any,
      fristen: [{ termin: '2026-12-22', was: 'Überfällig: Bericht und Rechnung ist nicht eingetroffen', angelegt: '' }] as any }),
    [el([{ datum: '2026-12-04', was: 'Beginn Überprüfung Wärmemengenzähler MG24 durch Fa. Maurer' }], '2026-12-04')], zeit)!;
    expect(k.frist).toBeNull();
    expect(k.ueberholt).toEqual([0]);
    expect(k.text).toContain('Termin eines Dritten');
  });

  test('N24 Ausgangsrechnung: Zahlungsziel des Kunden ist keine Owner-Frist', () => {
    const k = fristOhneHandlung(v({ frist: '2027-01-11' }), [el([{ datum: '2027-01-11', was: 'Zahlungseingang RF Maschinen- und Anlagenbau prüfen' }], '2027-01-11')], zeit)!;
    expect(k.frist).toBeNull();
  });

  test('eine vom Owner gesetzte Frist ohne Fundstelle bleibt; echte Owner-Frist bleibt', () => {
    expect(fristOhneHandlung(v({ frist: '2026-12-29' }), [], zeit)).toBeNull();
    expect(fristOhneHandlung(v({ frist: '2027-01-05' }), [el([{ datum: '2027-01-05', was: 'Widerspruch einlegen' }])], zeit)).toBeNull();
  });
});
