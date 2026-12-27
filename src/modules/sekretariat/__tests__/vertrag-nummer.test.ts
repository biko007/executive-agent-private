/**
 * Vertragsschlüssel brauchen ihre Nummer (Owner-Auftrag 27.12.2026, sekretariat-nachtpruefung-aktenpruefung).
 * Befund: „vertrag: SWT Strom/Gas/Wasser [10707956]“ (10707956 = Zählernummer einer Turnusablesung) hing über den Titel
 * an 31 SWT-Vorgängen aus acht Objekten; die Aktenprüfung meldete daraus 143 Doppel, die keine sind.
 */
import { describe, expect, test } from 'bun:test';
import { vorschlagAufloesen, kern, nummerImText, vertragsNummern, type Bezug } from '../bezug.js';
import { vertragBelegt } from '../aktenpruefung.js';

function karten(bekannt: Bezug[]) {
  const perId = new Map(bekannt.map((b) => [b.id, b]));
  const perKern = new Map<string, string>();
  for (const b of bekannt) { perKern.set(`${b.art}|${kern(b.titel)}`, b.id); for (const m of b.merkmale) perKern.set(`*|${kern(m)}`, b.id); }
  return { perId, perKern };
}
const swt: Bezug = { id: 'vertrag:swt-strom-gas-wasser-10707956', art: 'vertrag', titel: 'SWT Strom/Gas/Wasser', merkmale: ['10707956'], quelle: 'auto', oberbezug: null };
const auto: Bezug = { id: 'fahrzeug:3', art: 'fahrzeug', titel: 'Porsche 911 TUT-ZZ 2E', merkmale: ['TUT-ZZ 2E'], quelle: 'stamm', oberbezug: null };
const kfz: Bezug = { id: 'vertrag:kfz-helvetia-tut-zz-2e', art: 'vertrag', titel: 'Kfz Helvetia TUT-ZZ 2E', merkmale: ['130.090.0387231.0-69'], quelle: 'stamm', oberbezug: 'fahrzeug:3' };

describe('Vertrag nur mit seiner Nummer', () => {
  const { perId, perKern } = karten([swt, auto, kfz]);
  test('Titel allein belegt keinen Vertrag mit Nummer (SWT-Befund)', () => {
    expect(vorschlagAufloesen({ art: 'vertrag', titel: 'SWT Strom/Gas/Wasser', merkmal: null }, perId, perKern, new Map(),
      'L19 SWT Strompreisanpassung ab 01.01.2027\nStrompreisanpassung\nKundennummer 133224-307014')).toBeNull();
    expect(vorschlagAufloesen({ art: 'vertrag', titel: 'SWT Strom/Gas/Wasser', merkmal: '10707956' }, perId, perKern, new Map(),
      'N24 Wärmemengenzähler Fehlermeldungen')).toBeNull();
  });
  test('steht die Nummer im Vorgang, gilt der Vertrag (auch gegliedert geschrieben)', () => {
    expect(vorschlagAufloesen({ art: 'vertrag', titel: 'SWT Strom/Gas/Wasser', merkmal: null }, perId, perKern, new Map(),
      'Zählerstandsmeldung für 107 079 56')?.bezug).toBe(swt.id);
  });
  test('andere Nummer über denselben Titel: eigener Vertrag, nicht der bekannte', () => {
    const r = vorschlagAufloesen({ art: 'vertrag', titel: 'SWT Strom/Gas/Wasser', merkmal: '133224-307014' }, perId, perKern, new Map(),
      'MG22 SWT Rechnung\nVertragskonto 133224-307014');
    expect(r?.bezug).toBe('vertrag:swt-strom-gas-wasser-133224-307014');
    expect(r?.neu?.merkmale).toEqual(['133224-307014']);
  });
  test('neuer Vertrag mit Nummer, die nicht im Vorgang steht: kein Schlüssel', () => {
    expect(vorschlagAufloesen({ art: 'vertrag', titel: 'EnBW Wärmestrom', merkmal: '701015722919' }, perId, perKern, new Map(),
      'D4 EnBW Strompreisänderung ab 2027-01-01')).toBeNull();
  });
  test('Kfz-Vertrag: Kennzeichen des Fahrzeugs belegt ihn weiterhin', () => {
    expect(vorschlagAufloesen({ art: 'vertrag', titel: 'Kfz Helvetia TUT-ZZ 2E', merkmal: null }, perId, perKern, new Map(),
      'privat Kfz-Versicherung TUT-ZZ 2E Prämienanpassung')?.bezug).toBe(kfz.id);
  });
  test('Nummern: gekürzte und Domains zählen nicht; Ziffernteil genügt', () => {
    expect(vertragsNummern(['Kundennummer …6147', '@swtenergie.de', '5627980708'])).toEqual(['5627980708']);
    expect(nummerImText(['Kunden-Nr. 1048138'], 'Maurer Rechnung, Kundennummer 1048138')).toBe(true);
    expect(nummerImText(['10707956'], 'Zähler 107079561')).toBe(false);
  });
});

describe('Aktenprüfung: „derselbe Vertrag“ nur mit Nummer im Vorgang', () => {
  const beleg = (nummern: string[], titel = 'Rechnung') => ({ kennung: 'm-1', typ: 'mail', titel, von: 'x@swtenergie.de', datum: '2026-12-01', nummern, betraege: [], erwartet: '' });
  test('Nummer in einem Beleg → zählt', () => {
    expect(vertragBelegt({ titel: 'MG22 SWT Rechnungen', kurz: null } as any, [beleg(['Vertragskonto: 133224-307014'])], ['133224-307014'])).toBe(true);
  });
  test('nur über den Titel zugeordnet oder Beleg umgehängt → zählt nicht', () => {
    expect(vertragBelegt({ titel: 'L19 SWT Strompreisanpassung 2027', kurz: null } as any, [beleg([])], ['10707956'])).toBe(false);
    expect(vertragBelegt({ titel: 'privat Vodafone Kabel-Vertrag', kurz: null } as any, [beleg(['Kundennummer 402897201'])], ['160948603'])).toBe(false);
  });
  test('Kundennummer belegt kein Doppel (Maurer N24/MG24)', () => {
    expect(vertragBelegt({ titel: 'MG24 Maurer Rechnung 26115817', kurz: null } as any, [beleg(['Kunden-Nr. 1048138'])], ['Kunden-Nr. 1048138'])).toBe(false);
    expect(vertragBelegt({ titel: 'MG24 Maurer Rechnung 26115817', kurz: null } as any, [beleg(['Kunden-Nr. 1048138'])], ['1048138'])).toBe(true);
  });
  test('Vertrag ohne Nummer zählt nie', () => {
    expect(vertragBelegt({ titel: 'Abo Midjourney', kurz: null } as any, [beleg([])], [])).toBe(false);
  });
});
