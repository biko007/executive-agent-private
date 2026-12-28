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

/* Teil 3b (Owner-Auftrag 28.12.2026, sekretariat-owner-antworten-gesamtlauf): Zählernummern und Nummern hinterlegter Verträge
   werden keine eigenen Vertragsschlüssel; vorhandene automatische Schlüssel dieser Art belegen nichts mehr. */
import { erkenne, istZaehler, vertragsKontext, vertragUntauglich, vertragZuNummer, zaehlerNummern } from '../bezug.js';
describe('Zählernummer und Nummer eines hinterlegten Vertrags', () => {
  const s28: Bezug = { id: 'vertrag:swt-strom-s28-133224-339065', art: 'vertrag', titel: 'SWT Strom S28', merkmale: ['133224-339065'], quelle: 'stamm', oberbezug: 'objekt:s28' };
  const mg22: Bezug = { id: 'vertrag:swt-strom-mg22-133224-307014', art: 'vertrag', titel: 'SWT Strom MG22', merkmale: ['133224-307014'], quelle: 'stamm', oberbezug: 'objekt:mg22' };
  const auto339: Bezug = { id: 'vertrag:swt-strom-gas-wasser-339065', art: 'vertrag', titel: 'SWT Strom/Gas/Wasser', merkmale: ['339065'], quelle: 'auto', oberbezug: null };
  const pv: Bezug = { id: 'vertrag:swt-pv-abc-raum-53427431', art: 'vertrag', titel: 'SWT PV abc-raum', merkmale: ['53427431'], quelle: 'auto', oberbezug: null };
  const zeilen = ['Zählernummer 53427431 (Haupt-Einspeisung)', 'Vertrag 112931', 'Zählernummer 69915', 'Vertrag 69915', 'Zählernummer: 10707956'];
  const vk = vertragsKontext([s28, mg22, auto339, pv, swt], zeilen);
  const { perId, perKern } = karten([s28, mg22, auto339, pv, swt]);
  test('Zählernummern nur, wenn nie als Vertrag bezeichnet', () => {
    const z = zaehlerNummern(zeilen);
    expect([...z].sort()).toEqual(['10707956', '53427431']);
    expect(istZaehler('Zähler 124477666', new Set())).toBe(true);
    expect(istZaehler('Vertrag 69915', z)).toBe(false);
  });
  test('Nummer eines hinterlegten Vertrags: eindeutig → dieser, geteilt → keiner, fremd → null', () => {
    expect(vertragZuNummer('Kd 339065', [s28, mg22])).toEqual({ id: s28.id });
    expect(vertragZuNummer('Kundennummer 133224', [s28, mg22])).toBe('geteilt');
    expect(vertragZuNummer('Vertrag 69915, Kd 133224-49267', [s28, mg22])).toBeNull();
  });
  test('Sammeltitel mit Rechnungseinheit S28 führt auf den S28-Vertrag, nicht auf einen neuen Schlüssel', () => {
    expect(vorschlagAufloesen({ art: 'vertrag', titel: 'SWT Strom/Gas/Wasser', merkmal: '339065' }, perId, perKern, new Map(),
      'S28 Endabrechnung\nRechnungseinheit 339065', vk)).toEqual({ bezug: s28.id });
    expect(vorschlagAufloesen({ art: 'vertrag', titel: 'SWT PV abc-raum', merkmal: '53427431' }, perId, perKern, new Map(), 'Ableseanleitung 53427431', vk)).toBeNull();
    expect(vorschlagAufloesen({ art: 'vertrag', titel: 'SWT Strom/Gas/Wasser', merkmal: 'Kundennummer 133224' }, perId, perKern, new Map(), 'Kundennummer 133224', vk)).toBeNull();
  });
  test('vorhandene automatische Schlüssel dieser Art sind untauglich und verbinden nichts mehr', () => {
    expect(vertragUntauglich(auto339, vk.vertraege, vk.zaehler)).toBe(true);
    expect(vertragUntauglich(pv, vk.vertraege, vk.zaehler)).toBe(true);
    expect(vertragUntauglich(s28, vk.vertraege, vk.zaehler)).toBe(false);
    const v: any = { kennung: 'v-1', titel: 'MG22 SWT Rechnungen', kurz: 'MG22-SWT', objekt: 'MG22', elemente: [] };
    const e: any = { kennung: 'm-1', typ: 'mail', titel: 'Neue Rechnung', von: 'x@swt.de', bewertung: { fakten: { nummern: ['Rechnungseinheit 307014', 'Rechnungseinheit 339065'] } } };
    const mit = erkenne(v, [e], [s28, mg22, auto339], new Map(), vk).map((x) => x.bezug);
    expect(mit).not.toContain(auto339.id);
    expect(erkenne(v, [e], [s28, mg22, auto339], new Map()).map((x) => x.bezug)).toContain(auto339.id);  // ohne Kontext wie bisher
  });
});
