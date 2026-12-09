/** Rechnungsnummer als harter Vorgangsschlüssel (Owner 09.12.2026, Befund Maurer RE 26115817 doppelt). */
import { describe, expect, test } from 'bun:test';
import { rechnungsnummern, rechnungsSchluessel, vorgangPerNummer } from '../nummern.js';

describe('rechnungsnummern', () => {
  test('Maurer: PDF-Scan und weitergeleitete Mail ergeben dieselbe Nummer; storniert zählt nicht', () => {
    expect(rechnungsnummern({ titel: '2026-11-26_MG24_Maurer_RE26115817.pdf', nummern: ['RE 26115817', 'Kunden-Nr. 1042504', 'Projekt-Nr. 261108000'] })).toEqual(['26115817']);
    expect(rechnungsnummern({ titel: 'WG: Rechnung Nr. 26115621 => NEU - MG24 | Maurer_RE26115817', nummern: ['RE26115817', 'RE26115621 (storniert)'] }))
      .toEqual(expect.arrayContaining(['26115817']));
    expect(rechnungsnummern({ titel: 'x', nummern: ['RE26115621 (storniert)'] })).toEqual([]);
  });
  test('Kunden-/Projektnummern, „RE:“-Vorsatz und Datumsangaben sind keine Rechnungsnummern', () => {
    expect(rechnungsnummern({ titel: 'RE: Widerspruch 2026', nummern: ['Kunden-Nr. 1042504', 'Projekt-Nr. 261108000'] })).toEqual([]);
    expect(rechnungsnummern({ titel: 'RE: 2026-11 Abrechnung', nummern: [] })).toEqual([]);
    expect(rechnungsnummern({ titel: 'Rechnung 2026-11', nummern: [] })).toEqual([]);
  });
  test('Schreibweisen', () => {
    expect(rechnungsnummern({ nummern: ['Rechnungsnummer: 90002635'] })).toEqual(['90002635']);
    expect(rechnungsnummern({ nummern: ['Rechnungs-Nr. 0001-ARV-2025-94467'] })).toEqual(['0001ARV202594467']);
  });
  test('Sammeldokument (mehr als zwei Rechnungen) liefert keinen Schlüssel', () => {
    expect(rechnungsSchluessel({ nummern: ['RE 2025213', 'RE 2252254', 'Rg 0001-ARV-2026-6571'] })).toEqual([]);
  });
});

describe('vorgangPerNummer', () => {
  const bekannt = [
    { vorgang: 'v-alt', titel: 'Rechnung Nr. 26115621', nummern: ['RE 26115621'], datum: '2026-11-20' },
    { vorgang: 'v-a', titel: 'Rechnung Jürgen Bickel / Objekt Marktgasse 24', nummern: ['RE26115817'], datum: '2026-11-27' },
  ];
  const status = (k: string) => ({ 'v-alt': 'erledigt', 'v-a': 'offen' } as Record<string, string>)[k];
  test('neuer PDF-Scan RE26115817 → bestehender Vorgang', () => {
    expect(vorgangPerNummer({ titel: '2026-11-26_MG24_Maurer_RE26115817.pdf', nummern: ['RE 26115817'] }, bekannt, status)).toBe('v-a');
  });
  test('ohne Rechnungsnummer → null; unbekannte Nummer → null', () => {
    expect(vorgangPerNummer({ titel: 'Angebot', nummern: ['Kunden-Nr. 1042504'] }, bekannt, status)).toBeNull();
    expect(vorgangPerNummer({ nummern: ['RE 99999999'] }, bekannt, status)).toBeNull();
  });
  test('erledigter Vorgang wird gefunden, wenn es keinen offenen gibt (Mahnung zur alten Rechnung)', () => {
    expect(vorgangPerNummer({ nummern: ['Rechnung Nr. 26115621'] }, bekannt, status)).toBe('v-alt');
  });
});

import { grossesThema } from '../bezug.js';
describe('grossesThema (Owner 09.12.2026)', () => {
  test('Heizungs-Unterthemen → Heizung <Objekt>', () => {
    expect(grossesThema('Soleleitungen/Erdwärmesonde ZZ5')).toBe('Heizung ZZ5');
    expect(grossesThema('ZZ5 Wärmepumpe Ochsner GMSW 38 HK SN 510201679')).toBe('Heizung ZZ5');
    expect(grossesThema('Heizungstausch MG24')).toBe('Heizung MG24');
    expect(grossesThema('Heizöl', 'S28 Heizöl-Lieferung Sambale')).toBe('Heizung S28');
  });
  test('anderes bleibt; Brennerpass ist keine Heizung', () => {
    expect(grossesThema('Steuererklärung 2025')).toBe('Steuererklärung 2025');
    expect(grossesThema('Maut Brenner Pass', 'privat ASFINAG')).toBe('Maut Brenner Pass');
    expect(grossesThema('Brennerpass Maut', 'I83')).toBe('Brennerpass Maut');
  });
});

describe('grosse Themen (Owner 09.12.2026: TobaGrown, alle Themen)', () => {
  test('Unterthemen → großes Thema', () => {
    expect(grossesThema('TobaGrown Akquisition Great Gardener Farms')).toBe('TobaGrown');
    expect(grossesThema('Akquisition Stony Mountain Industrial Winnipeg')).toBe('TobaGrown');
    expect(grossesThema('Rotary RC Hohenkarpfen Jahresspende 2026')).toBe('Rotary');
    expect(grossesThema('Microsoft Dataverse Speicher')).toBe('Microsoft 365');
    expect(grossesThema('Bestellung Helly Hansen 34000645639')).toBe('Einkäufe & Bestellungen');
    expect(grossesThema('Retoure BOGNER DE01984872')).toBe('Einkäufe & Bestellungen');
    expect(grossesThema('Zählerstand PV-Anlage', 'ZZ5 SWT Zähler 353187')).toBe('Strom ZZ5');
  });
  test('große Themen bleiben', () => {
    for (const t of ['Jagd', 'Buchhaltung', 'Steuererklärung 2025', 'NK-Abrechnung MG24 2025', 'Skifahren, Reisen, Familie']) expect(grossesThema(t)).toBe(t);
  });
});

import { kandidatenNachNummer } from '../nummern.js';
describe('Erledigte Vorgänge mit gleicher Nummer (Owner 09.12.2026)', () => {
  const vorgaenge = [
    { kennung: 'v-bogner', kurz: 'Privat-Bogner-Retoure', titel: 'privat Bogner Retoure DE_01984872', objekt: null, status: 'erledigt', aktualisiert: '2026-11-20T00:00:00Z' },
    { kennung: 'v-offen', kurz: 'X', titel: 'offen', objekt: null, status: 'offen', aktualisiert: '2026-11-20T00:00:00Z' },
    { kennung: 'v-alt', kurz: 'Y', titel: 'uralt', objekt: null, status: 'erledigt', aktualisiert: '2025-01-01T00:00:00Z' },
  ];
  const elemente = {
    'm-1': { vorgang: 'v-bogner', titel: 'Ihre Bestellung', datum: '2026-11-10', bewertung: { fakten: { nummern: ['Auftrag DE_01984872'] } } },
    'm-2': { vorgang: 'v-offen', titel: 'x', datum: '2026-11-10', bewertung: { fakten: { nummern: ['DE_01984872'] } } },
    'm-3': { vorgang: 'v-alt', titel: 'x', datum: '2025-01-01', bewertung: { fakten: { nummern: ['DE_01984872'] } } },
  };
  const jetzt = new Date('2026-12-09T00:00:00Z');
  test('nur erledigte/ruhende der letzten 365 Tage mit derselben Nummer', () => {
    const k = kandidatenNachNummer({ titel: 'Ihre Retoure ist eingetroffen', text: 'Retoure zu Auftrag DE-01984872 gutgeschrieben' }, vorgaenge, elemente, jetzt);
    expect(k).toHaveLength(1);
    expect(k[0]).toStartWith('v-bogner | Privat-Bogner-Retoure');
  });
  test('keine Nummer, Datum oder kurze Zahl → keine Kandidaten', () => {
    expect(kandidatenNachNummer({ titel: 'Rechnung Heizöl', text: 'vom 20261104, Tel. 1234' }, vorgaenge, elemente, jetzt)).toEqual([]);
  });
});
