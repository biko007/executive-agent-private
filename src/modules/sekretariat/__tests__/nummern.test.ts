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

import { kandidatenNachNummer, nummernArt } from '../nummern.js';
describe('Nummerntreffer als Beleg für die KI (Owner 09.12.2026, erweitert 25.12.2026)', () => {
  const vorgaenge = [
    { kennung: 'v-bogner', kurz: 'Privat-Bogner-Retoure', titel: 'privat Bogner Retoure DE_01984872', objekt: 'privat', status: 'erledigt', aktualisiert: '2026-11-20T00:00:00Z' },
    { kennung: 'v-offen', kurz: 'Privat-Bogner-Bestellung', titel: 'offen', objekt: 'privat', status: 'offen', aktualisiert: '2026-11-20T00:00:00Z' },
    { kennung: 'v-alt', kurz: 'Y', titel: 'uralt', objekt: null, status: 'erledigt', aktualisiert: '2024-01-01T00:00:00Z' },
    { kennung: 'v-zus', kurz: 'Z', titel: 'zusammengeführt', objekt: null, status: 'erledigt', aktualisiert: '2026-11-20T00:00:00Z', zusammengefuehrtIn: 'v-bogner' },
  ];
  const elemente = {
    'm-1': { vorgang: 'v-bogner', titel: 'Ihre Bestellung', datum: '2026-11-10', von: 'service@bogner.com', bewertung: { fakten: { nummern: ['Auftrag DE_01984872'] } } },
    'm-2': { vorgang: 'v-offen', titel: 'x', datum: '2026-11-12', von: '/Scans/Buchhaltung', bewertung: { fakten: { nummern: ['DE_01984872'] } } },
    'm-3': { vorgang: 'v-alt', titel: 'x', datum: '2024-01-01', bewertung: { fakten: { nummern: ['DE_01984872'] } } },
    'm-4': { vorgang: 'v-zus', titel: 'x', datum: '2026-11-11', bewertung: { fakten: { nummern: ['DE_01984872'] } } },
  };
  const jetzt = new Date('2026-12-09T00:00:00Z');
  test('jeder Status, offene zuerst; zu alte und zusammengeführte nicht (Zwillinge coeo/SWT 21568)', () => {
    const k = kandidatenNachNummer({ titel: 'Ihre Retoure ist eingetroffen', text: 'Retoure zu Auftrag DE-01984872 gutgeschrieben' }, vorgaenge, elemente, jetzt);
    expect(k.map((z) => z.split(' | ')[0])).toEqual(['v-offen', 'v-bogner']);
  });
  test('Zeile nennt Nummer, Art, Element, Datum und Aussteller', () => {
    const k = kandidatenNachNummer({ titel: 'Retoure', text: 'Auftrag DE-01984872' }, vorgaenge, elemente, jetzt);
    expect(k[1]).toStartWith('v-bogner | Privat-Bogner-Retoure | privat Bogner Retoure DE_01984872 | privat | erledigt | gleiche Nummer DE01984872 (Auftrag/Bestellung) in „Ihre Bestellung“ vom 2026-11-10, Aussteller bogner.com');
    expect(k[0]).toContain('Aussteller Dokument');
  });
  test('Bezeichnung im gespeicherten Wert stört nicht (Maurer „RE 26115558“, coeo „Aktenzeichen 3176029474“)', () => {
    const v = [{ kennung: 'v-a', kurz: 'A', titel: 'a', objekt: 'D4', status: 'offen', aktualisiert: '2026-11-20T00:00:00Z' }];
    const e = { 'd-1': { vorgang: 'v-a', titel: 'Maurer.pdf', datum: '2026-11-01', bewertung: { fakten: { nummern: ['RE 26115558', 'coeo Aktenzeichen 3176029474'] } } } };
    expect(kandidatenNachNummer({ titel: 'Rechnung 26115558', text: '' }, v, e, jetzt)[0]).toContain('gleiche Nummer 26115558 (Rechnung)');
    expect(kandidatenNachNummer({ titel: 'Ihre Zahlung', text: 'Az. 3176029474' }, v, e, jetzt)[0]).toContain('(Aktenzeichen)');
  });
  test('Nummer in vielen Vorgängen wird so benannt (Kunden-/Vertragsnummer)', () => {
    const v = [1, 2, 3, 4].map((i) => ({ kennung: `v-${i}`, kurz: `K${i}`, titel: 't', objekt: 'L19', status: 'erledigt', aktualisiert: '2026-11-20T00:00:00Z' }));
    const e = Object.fromEntries(v.map((x, i) => [`m-${i}`, { vorgang: x.kennung, titel: 'x', datum: `2026-11-0${i + 1}`, bewertung: { fakten: { nummern: ['Kundennummer 5318015'] } } }]));
    const k = kandidatenNachNummer({ titel: 'Abschlag', text: 'Kundennr. 5318015' }, v, e, jetzt);
    expect(k).toHaveLength(4);
    expect(k[0]).toContain('(Kundennummer)');
    expect(k[0]).toContain('diese Nummer steht in 4 Vorgängen');
  });
  test('keine Nummer, Datum oder kurze Zahl → keine Kandidaten', () => {
    expect(kandidatenNachNummer({ titel: 'Rechnung Heizöl', text: 'vom 20261104, Tel. 1234' }, vorgaenge, elemente, jetzt)).toEqual([]);
  });
  test('Art aus der Bezeichnung', () => {
    expect(nummernArt('RE 26115817')).toBe('Rechnung');
    expect(nummernArt('Booking 5315411599')).toBe('Buchung');
    expect(nummernArt('26115817')).toBe('Nummer');
  });
});

describe('Nummer im Dateinamen (Zwillinge 25.12.2026)', () => {
  test('„…_Maurer_26115558.pdf“ trifft die gespeicherte Rechnung', () => {
    const v = [{ kennung: 'v-m', kurz: 'D4-Maurer', titel: 'm', objekt: 'D4', status: 'offen', aktualisiert: '2026-11-20T00:00:00Z' }];
    const e = { 'm-1': { vorgang: 'v-m', titel: 'Freigabe', datum: '2026-11-01', bewertung: { fakten: { nummern: ['RE 26115558'] } } } };
    expect(kandidatenNachNummer({ titel: '2026-11-03_D4_Maurer_26115558.pdf', text: '' }, v, e, new Date('2026-12-09T00:00:00Z'))).toHaveLength(1);
  });
});

describe('Datum im Dateinamen ist keine Nummer (25.12.2026)', () => {
  test('„2026-11-26_YY …“ trifft nichts', () => {
    const v = [{ kennung: 'v-m', kurz: 'X', titel: 'x', objekt: null, status: 'offen', aktualisiert: '2026-11-20T00:00:00Z' }];
    const e = { 'd-1': { vorgang: 'v-m', titel: '2026-11-26_YY Franz Haas Belegliste.csv', datum: '2026-11-26', bewertung: { fakten: { nummern: [] } } } };
    expect(kandidatenNachNummer({ titel: '2026-11-26_YY Franz Haas Reifen.pdf', text: '' }, v, e, new Date('2026-12-09T00:00:00Z'))).toEqual([]);
  });
});
