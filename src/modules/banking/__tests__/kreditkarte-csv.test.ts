import { describe, it, expect } from 'vitest';
import { leseKartenCsv, kartenSchluessel, vormerkSchluessel, kartenArt } from '../kreditkarte-csv.js';

const KOPF = 'sep=;\nKontonummer;Kartennummer;Konto-/Karteninhaber;Einkaufsdatum;Buchungstext;Branche;Betrag;Originalwährung;Kurs;Währung;Belastung;Gutschrift;Buchung\n';
const P = '1111 2222 1642;5102 07XX XXXX 3125;MAX MUSTER;';
const DATEI = KOPF + [
  `${P}10.12.2026;Sport Laden   Konstanz DEU;Sportgeschäft;1664.91;EUR;;EUR;;;`,
  `${P}19.10.2026;SWISS7242351568545 BASEL CHE;Swiss International Air Lines;6721.8;CHF;1.12491341;EUR;7561.44;;20.10.2026`,
  `${P}14.08.2026;DELTA ATLANTA USAGA;Delta;2758.33;USD;0.89802727;EUR;;2477.06;17.08.2026`,
  `${P}28.07.2026;2002 LSV-ZAHLUNG;;33205.52;EUR;;EUR;;33205.52;29.07.2026`,
  `${P}27.07.2026;2007 UEBERTRAG VON KONTO;;50000.0;EUR;;EUR;;50000.0;28.07.2026`,
  `${P}06.03.2026;6039 JAHRESPREIS KREDITKARTE;;130.0;EUR;;EUR;130.0;;06.03.2026`,
  `${P}06.03.2026;6130 BONUS;;130.0;EUR;;EUR;;130.0;06.03.2026`,
  `${P}04.11.2025;HOTEL X DUBAI ARE;Hotel;100.0;AED;0.25;EUR;25.0;;05.11.2025`,
  `${P}04.11.2025;HOTEL X DUBAI ARE;Hotel;100.0;AED;0.25;EUR;25.0;;05.11.2025`,
  '',
  ';Total pro Währung;;;;;;;;Total',
].join('\n');

describe('leseKartenCsv', () => {
  const z = leseKartenCsv(DATEI);

  it('liest alle Umsätze bis zur Leerzeile, Summenzeilen nicht', () => {
    expect(z).toHaveLength(9);
  });
  it('Belastung negativ in EUR, Kurs und Originalwährung bleiben', () => {
    const s = z[1];
    expect(s).toMatchObject({ einkauf: '2026-10-19', buchung: '2026-10-20', betragEur: -7561.44, betragOriginal: 6721.8, waehrungOriginal: 'CHF', art: 'umsatz' });
  });
  it('vorgemerkte Zeile: kein Buchungsdatum, EUR-Betrag aus dem Originalbetrag', () => {
    expect(z[0]).toMatchObject({ buchung: null, betragEur: -1664.91, text: 'Sport Laden Konstanz DEU' });
  });
  it('Gutschrift positiv (Erstattung)', () => {
    expect(z[2]).toMatchObject({ betragEur: 2477.06, art: 'gutschrift' });
  });
  it('LSV-Zahlung und Übertrag sind Ausgleich, keine Ausgabe/Einnahme', () => {
    expect(z[3].art).toBe('ausgleich');
    expect(z[4].art).toBe('ausgleich');
    expect(z[3].betragEur).toBe(33205.52);
  });
  it('Jahrespreis und Bonus erkannt', () => {
    expect(z[5].art).toBe('gebuehr');
    expect(z[6].art).toBe('bonus');
  });
  it('Kontobewegung ohne Kartennummer wird gelesen (leere Kartenendziffern)', () => {
    const k = leseKartenCsv(KOPF + `1111 2222 1642;;MAX MUSTER;28.07.2026;2002 LSV-ZAHLUNG;;100.0;EUR;;EUR;;100.0;29.07.2026`);
    expect(k[0]).toMatchObject({ kartenEnde: '', kontoEnde: '1642', art: 'ausgleich' });
    expect(kartenSchluessel(k[0]).startsWith('kk1642:')).toBe(true);
  });
  it('nur Endziffern von Karte und Kartenkonto', () => {
    expect(z[0].kartenEnde).toBe('3125');
    expect(z[0].kontoEnde).toBe('1642');
  });
  it('gleiche Zeilen bleiben getrennt (laufende Nummer), Schlüssel verschieden', () => {
    expect([z[7].nr, z[8].nr]).toEqual([1, 2]);
    expect(kartenSchluessel(z[7])).not.toBe(kartenSchluessel(z[8]));
  });
  it('Schlüssel stabil über überlappende Exporte (andere Zeilen davor)', () => {
    const anders = leseKartenCsv(KOPF + DATEI.split('\n').slice(4).join('\n'));
    const swissNeu = anders.find((x) => x.text.startsWith('DELTA'))!;
    expect(kartenSchluessel(swissNeu)).toBe(kartenSchluessel(z[2]));
    expect(new Set(anders.map(kartenSchluessel)).size).toBe(anders.length);
  });
  it('vorgemerkt → gebucht: der gebuchte Umsatz findet die Vormerkung', () => {
    const spaeter = leseKartenCsv(KOPF + `${P}10.12.2026;Sport Laden Konstanz DEU;Sportgeschäft;1664.91;EUR;;EUR;1664.91;;11.12.2026`);
    expect(kartenSchluessel(spaeter[0])).not.toBe(kartenSchluessel(z[0]));
    expect(vormerkSchluessel(spaeter[0])).toBe(kartenSchluessel(z[0]));
  });
});

describe('Negativfälle', () => {
  it('fremder Kopf wird abgelehnt', () => {
    expect(() => leseKartenCsv('sep=;\nDatum;Text;Betrag\n01.01.2026;x;1')).toThrow(/Unbekannter Kopf/);
  });
  it('unlesbares Datum wird abgelehnt statt still übersprungen', () => {
    expect(() => leseKartenCsv(KOPF + `${P}2026-10-19;X;;1.0;EUR;;EUR;1.0;;20.10.2026`)).toThrow(/Einkaufsdatum/);
  });
  it('zu wenige Felder werden abgelehnt', () => {
    expect(() => leseKartenCsv(KOPF + `${P}19.10.2026;X`)).toThrow(/Felder/);
  });
  it('Händlertext mit „LSV“ mitten im Text ist kein Ausgleich', () => {
    expect(kartenArt('SHOP LSV-ZAHLUNG GMBH', 10, null)).toBe('umsatz');
  });
});
