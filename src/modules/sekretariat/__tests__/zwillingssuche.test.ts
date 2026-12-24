import { describe, it, expect } from 'bun:test';
import { artAusForm, artAusKontext, artAusBezeichnung, nummerAusBezeichnung, stehtImText, taugt, ausstellerSchluessel, bildeGruppen, leseAntwort, type Fund } from '../../../../scripts/zwillingssuche.js';

const f = (vorgang: string, nummer: string, aussteller: string, art = 'rechnung'): Fund =>
  ({ vorgang, element: `m-${vorgang}-${nummer}`, nummer, art, aussteller, quelle: 'modell', fundstelle: '' });

describe('zwillingssuche (nur lesen, ohne Modell)', () => {
  it('liest Art und Nummer aus gespeicherten Nummernzeilen', () => {
    expect(artAusBezeichnung('Bestellnummer 2071453803')).toBe('bestellung');
    expect(artAusBezeichnung('Kundennummer 129043')).toBe('kunde');
    expect(artAusBezeichnung('Rechnungs-Nr. RE-2026-1234')).toBe('rechnung');
    expect(nummerAusBezeichnung('PayPal-Transaktionscode 7V686102HW3678125')).toBe('7V686102HW3678125');
    expect(nummerAusBezeichnung('Rechnungs-Nr.: RE-2026-1234')).toBe('RE-2026-1234');
    expect(nummerAusBezeichnung('ohne Ziffern')).toBeNull();
  });
  it('Gegenprobe: nur wörtlich im Text, Leerzeichen und Groß/klein egal', () => {
    expect(stehtImText('RE-2026-1234', 'Ihre Rechnung re-2026-1234 vom')).toBe(true);
    expect(stehtImText('40300929', 'Nr: 40 300 929')).toBe(true);
    expect(stehtImText('40300928', 'Nr: 40300929')).toBe(false);
  });
  it('Datum, Betrag und Postleitzahl taugen nicht als Erkennungszeichen', () => {
    expect(taugt('24.12.2026')).toBe(false);
    expect(taugt('377,91')).toBe(false);
    expect(taugt('78532')).toBe(false);
    expect(taugt('260383')).toBe(true);
    expect(taugt('DE_01987787')).toBe(true);
  });
  it('Aussteller-Schlüssel aus Mailadresse oder Name', () => {
    expect(ausstellerSchluessel('rechnung@mail.stark-deutschland.de')).toBe('stark-deutschland');
    expect(ausstellerSchluessel('STARK Deutschland GmbH')).toBe('starkdeutschland');
    expect(ausstellerSchluessel('')).toBe('');
  });
  it('gleiche Nummer und gleicher Aussteller in zwei Vorgängen → Gruppe hoch', () => {
    const { gruppen } = bildeGruppen([f('v-1', 'RE-1234', 'maurer'), f('v-2', 're 1234', 'maurer'), f('v-3', '999999', 'maurer')]);
    expect(gruppen.length).toBe(1);
    expect(gruppen[0].sicherheit).toBe('hoch');
    expect(gruppen[0].vorgaenge.sort()).toEqual(['v-1', 'v-2']);
  });
  it('kurze gleiche Nummer bei verschiedenen Ausstellern ist Zufall, lange Nummer wird mittel', () => {
    expect(bildeGruppen([f('v-1', '123456', 'a'), f('v-2', '123456', 'b')]).gruppen.length).toBe(0);
    const g = bildeGruppen([f('v-1', '2071453803', 'paypal'), f('v-2', '2071453803', 'easypark')]).gruppen;
    expect(g.length).toBe(1); expect(g[0].sicherheit).toBe('mittel');
  });
  it('Kunden- und Vertragsnummern bilden keine Gruppe, nur Hinweise; ein Vorgang allein nie', () => {
    const r = bildeGruppen([f('v-1', '129043', 'stark', 'kunde'), f('v-2', '129043', 'stark', 'kunde'), f('v-3', 'X-55555', 'a'), f('v-3', 'X-55555', 'a')]);
    expect(r.gruppen.length).toBe(0);
    expect(r.hinweise.length).toBe(1);
  });
  it('Art aus der Form: Gläubiger-ID, Messlokation, Zähler, Fahrgestell, ISIN sind schwach; Rechnungsnummer nicht', () => {
    expect(artAusForm('DE16SWT00000678099')).toBe('mandat');
    expect(artAusForm('DE00721478532000EE513190135001RA0')).toBe('zaehler');
    expect(artAusForm('1LGZ0064308154')).toBe('zaehler');
    expect(artAusForm('9906957000005')).toBe('zaehler');
    expect(artAusForm('WP0ZZZ99ZHS161351')).toBe('objekt');
    expect(artAusForm('CH0244767585')).toBe('konto');
    expect(artAusForm('0001-ARV-2026-22495')).toBeNull();
    expect(artAusForm('3Y7895625J322871K')).toBeNull();
  });
  it('Art aus dem Wort vor der Nummer; das nächstgelegene Wort gewinnt, Zugangsdaten werden erkannt', () => {
    expect(artAusKontext('Z2001676', 'Leutenbergstr. 19  Zählernummer:   Z2001676 Stand')).toBe('zaehler');
    expect(artAusKontext('SWT-0000527415G1', 'mit der Mandatsreferenznummer SWT-0000527415G1')).toBe('mandat');
    expect(artAusKontext('26115558', 'Kundennummer 1048138 Rechnung Nr. 26115558')).toBe('rechnung');
    expect(artAusKontext('t5139300', 'portal.casameta.de mit Ihrer Pin t5139300')).toBe('zugang');
    expect(artAusKontext('4711', 'ohne diese Nummer')).toBeNull();
  });
  it('liest die Modellantwort tolerant, verwirft Unbrauchbares', () => {
    expect(leseAntwort('```json\n{"nummern":[{"nummer":"R-1","art":"rechnung","aussteller":"X"},{"nummer":""}]}\n```')).toEqual([{ nummer: 'R-1', art: 'rechnung', aussteller: 'X' }]);
    expect(leseAntwort('{"nummern":[{"nummer":"7","art":"quatsch"}]}')?.[0].art).toBe('sonstige');
    expect(leseAntwort('kein json')).toBeNull();
  });
});
