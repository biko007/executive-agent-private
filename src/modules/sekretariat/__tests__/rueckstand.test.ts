/* Rückstand-KI (Owner-Freigabe 19.12.2026 06:54): Einordnung, Sicherheitsnetz, Anzeige, Lernschleife. */
import { describe, expect, test } from 'bun:test';
import { leseUrteil, sicherheitsnetz, netzPruefungGilt, anzeigeGrund, bewertungZeile, betraegeIn, nutzerText, SYSTEM, type Urteil } from '../rueckstand.js';

const basis: Urteil = { kategorie: 'still', unterart: 'werbung', begruendung: 'Werbung', fundart: 'inhalt', fundstelle: 'Newsletter', vorgang: null, neuerVorgang: null, dringlichkeit: null, wasTun: null, frist: null };
const bekannt = (k: string) => k === 'v-12345678';

describe('leseUrteil', () => {
  test('liest gültiges JSON, auch mit Text drumherum', () => {
    const u = leseUrteil('Hier: {"kategorie":"offen","unterart":"zahlung","begruendung":"Rechnung offen","fundart":"keine","fundstelle":"","vorgang":"v-12345678","neuerVorgang":null,"dringlichkeit":1,"wasTun":"Rechnung 78,90 € bezahlen","frist":"2026-12-22"}');
    expect(u.kategorie).toBe('offen');
    expect(u.dringlichkeit).toBe(1);
    expect(u.vorgang).toBe('v-12345678');
    expect(u.frist).toBe('2026-12-22');
  });
  test('unlesbar oder unbekannte Kategorie → unklar', () => {
    expect(leseUrteil('kein json').kategorie).toBe('unklar');
    expect(leseUrteil('{"kategorie":"weg"}').kategorie).toBe('unklar');
  });
  test('falsche Vorgangskennung und Frist werden verworfen', () => {
    const u = leseUrteil('{"kategorie":"offen","vorgang":"N24 Heizung","frist":"morgen","dringlichkeit":7}');
    expect(u.vorgang).toBeNull();
    expect(u.frist).toBeNull();
    expect(u.dringlichkeit).toBeNull();
  });
});

describe('Sicherheitsnetz', () => {
  test('still ohne Netz-Treffer bleibt still', () => {
    expect(sicherheitsnetz(basis, { netz: [], vorgangBekannt: bekannt, lesefehler: false }).urteil.kategorie).toBe('still');
  });
  test('Netz-Treffer wird nie still → unklar', () => {
    const r = sicherheitsnetz(basis, { netz: ['Frist/Datum mit Aufforderung'], vorgangBekannt: bekannt, lesefehler: false });
    expect(r.urteil.kategorie).toBe('unklar');
    expect(r.herabgestuft).toContain('Netz-Treffer');
  });
  test('erledigt ohne Beleg → unklar', () => {
    const r = sicherheitsnetz({ ...basis, kategorie: 'erledigt', fundart: 'inhalt' }, { netz: [], vorgangBekannt: bekannt, lesefehler: false });
    expect(r.urteil.kategorie).toBe('unklar');
  });
  test('erledigt mit Zahlungsbeleg und Netz-Treffer bleibt erledigt', () => {
    const r = sicherheitsnetz({ ...basis, kategorie: 'erledigt', fundart: 'zahlung', fundstelle: '25.11.2026 −78,90 € Vodafone' }, { netz: ['Betrag'], vorgangBekannt: bekannt, lesefehler: false });
    expect(r.urteil.kategorie).toBe('erledigt');
  });
  test('erledigt mit erfundenem Vorgang → Beleg fehlt → unklar', () => {
    const r = sicherheitsnetz({ ...basis, kategorie: 'erledigt', fundart: 'vorgang', fundstelle: 'v-99999999', vorgang: 'v-99999999' }, { netz: [], vorgangBekannt: bekannt, lesefehler: false });
    expect(r.urteil.kategorie).toBe('unklar');
    expect(r.urteil.vorgang).toBeNull();
  });
  test('offen ohne Dringlichkeit bekommt „diese Woche“', () => {
    const r = sicherheitsnetz({ ...basis, kategorie: 'offen', wasTun: 'antworten' }, { netz: [], vorgangBekannt: bekannt, lesefehler: false });
    expect(r.urteil.dringlichkeit).toBe(2);
  });
});

describe('Anzeige und Lernschleife', () => {
  test('offen nennt Dringlichkeit, was zu tun ist und Vorgang', () => {
    const t = anzeigeGrund({ ...basis, kategorie: 'offen', dringlichkeit: 1, wasTun: 'Rechnung bezahlen', vorgang: 'v-12345678', frist: '2026-12-22' }, 'L19-Kabel');
    expect(t).toStartWith('OFFEN (heute): Rechnung bezahlen · Frist 2026-12-22 · Vorgang L19-Kabel');
  });
  test('Bewertung ist nicht als Owner-Korrektur gekennzeichnet', () => {
    const z = bewertungZeile({ kennung: 'm-1', titel: 'Newsletter', von: 'a@b.de' }, basis, '2026-12-19T08:00:00Z', 'claude-opus-5-5');
    expect(z.owner).toBe(false);
    expect(z.quelle).not.toMatch(/owner/i);
    expect(z.entscheidung).toBe('unwichtig');
  });
  test('Beträge deutsch und mit Euro', () => {
    expect(betraegeIn('Betrag: 78,90 € und EUR 1.234,50')).toEqual([78.9, 1234.5]);
  });
  test('Prompt verlangt Belege und verbietet still für Rechnungen', () => {
    expect(SYSTEM).toContain('nie "still"');
    expect(nutzerText({ heute: '2026-12-19', e: { kennung: 'm-1', typ: 'mail', quelle: 'yahoo', datum: '2026-12-01', titel: 'T', von: 'a@b', text: 'x', anhaenge: [] }, bisher: 'b', netz: [], kandidaten: [], umsaetze: [], gesendet: [], kontakt: null, korrekturen: [] }))
      .toContain('### Bankumsätze');
  });
});

describe('Netz-Prüfung (reine Datumsmuster)', () => {
  const text = 'Black Week Deals: Gültig bis Mo, 30.11.2026 23:59 – jetzt sichern!';
  test('Werbedatum mit wörtlichem Zitat gilt', () => {
    expect(netzPruefungGilt('{"art":"werbedatum","zitat":"Gültig bis Mo, 30.11.2026 23:59","begruendung":"Rabattende"}', text)).toContain('Werbe-');
  });
  test('erfundenes Zitat, Pflicht oder unklar gilt nicht', () => {
    expect(netzPruefungGilt('{"art":"werbedatum","zitat":"Zahlung bis 30.11.2026 fällig"}', text)).toBeNull();
    expect(netzPruefungGilt('{"art":"pflicht","zitat":"Gültig bis Mo, 30.11.2026 23:59"}', text)).toBeNull();
    expect(netzPruefungGilt('kaputt', text)).toBeNull();
  });
  test('belegte Prüfung erlaubt still nur bei reinen Datumsmustern', () => {
    const o = { vorgangBekannt: bekannt, lesefehler: false, netzGeprueft: '„Gültig bis …“ = Werbe-/Veranstaltungsdatum' };
    expect(sicherheitsnetz(basis, { ...o, netz: ['Frist/Datum mit Aufforderung'] }).urteil.kategorie).toBe('still');
    expect(sicherheitsnetz(basis, { ...o, netz: ['Frist/Datum mit Aufforderung'] }).urteil.fundstelle).toStartWith('Netz-Treffer geprüft');
    expect(sicherheitsnetz(basis, { ...o, netz: ['Frist/Datum mit Aufforderung', 'Betrag mit Rechnung/Mahnung'] }).urteil.kategorie).toBe('unklar');
    expect(sicherheitsnetz(basis, { ...o, netz: ['Bank/Versicherung'] }).urteil.kategorie).toBe('unklar');
  });
});
