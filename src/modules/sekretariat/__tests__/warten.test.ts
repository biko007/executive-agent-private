/** „wartet“ mit Termin (Owner 11.12.2026): reine Regeln ohne Datenbank. */
import { describe, expect, test } from 'bun:test';
import { eigeneZahlung, wartenBedingung, wartenTermin, wartetZeile, beendeWarten, setzeWarten } from '../warten.js';
import { leseReportKopf, wartenAusKopf } from '../rueckmeldung.js';
import { wartenZeilen } from '../auftrag.js';
import { vorgangFristInfo } from '../fristinfo.js';

describe('Bedingung und Termin', () => {
  test('Betrag und Stichworte fest gelesen; Pflichtfelder', () => {
    const w = wartenBedingung('Zahlungseingang Tesla Rückerstattung Anzahlung Cybertruck 2.500 €', '2026-12-22', '2026-12-11T10:00:00Z', 'cc');
    expect(w.betrag).toBe(2500);
    expect(w.worte).toContain('tesla');
    expect(() => wartenBedingung('x', '2026-12-22', '2026-12-11T10:00:00Z', 'cc')).toThrow();
    expect(() => wartenBedingung('Antwort Bank', '2026-12-11', '2026-12-11T10:00:00Z', 'cc')).toThrow();
  });
  test('Termin: Kopf vor Frist, nur nach heute', () => {
    expect(wartenTermin('2027-01-05', '2026-12-22', '2026-12-11')).toBe('2027-01-05');
    expect(wartenTermin(undefined, '2026-12-22', '2026-12-11')).toBe('2026-12-22');
    expect(wartenTermin('2026-12-01', '2026-12-08', '2026-12-11')).toBeNull();
    expect(wartenTermin('morgen', null, '2026-12-11')).toBeNull();
  });
});

describe('Report-Kopf', () => {
  test('owner_aufgabe/wartet_auf/termin gelesen; nur „nein“ + Text löst Warten aus', () => {
    const k = leseReportKopf('r.md', '---\ntitel: x\nowner_aufgabe: nein\nwartet_auf: "Zahlung Tesla 2.500 €"\ntermin: 2026-12-22\n---\n')!;
    expect(k).toMatchObject({ owner_aufgabe: 'nein', wartet_auf: 'Zahlung Tesla 2.500 €', termin: '2026-12-22' });
    expect(wartenAusKopf(k)).toBe('Zahlung Tesla 2.500 €');
    expect(wartenAusKopf({ wartet_auf: 'Zahlung Tesla' })).toBeNull();               // ohne Feld: wie bisher
    expect(wartenAusKopf({ owner_aufgabe: 'ja', wartet_auf: 'Zahlung Tesla' })).toBeNull();
    expect(wartenAusKopf({ owner_aufgabe: 'Nein', wartet_auf: '' })).toBeNull();
  });
  test('Auftrag erklärt die Felder', () => {
    const z = wartenZeilen().join('\n');
    expect(z).toContain('owner_aufgabe: nein');
    expect(z).toContain('wartet_auf:');
    expect(z).toContain('termin:');
  });
});

describe('Ende des Wartens und Anzeige', () => {
  const basis = (): any => ({ kennung: 'v-1', titel: 'T', status: 'offen', erstellt: '2026-11-30T00:00:00Z', frist: '2026-12-22', fristen: [] });
  test('überfällig: Frist am Termintag (einmal), Status offen, Warten weg', () => {
    const v = basis();
    setzeWarten(v, wartenBedingung('Lastschrift EnBW 100,98 €', '2026-12-15', '2026-12-11T10:00:00Z', 'cc'));
    expect(v.status).toBe('wartet');
    expect(vorgangFristInfo(v, '2026-12-11').warten).toMatch(/Termin 15\.12\.2026/);
    beendeWarten(v, 'Termin erreicht', '2026-12-15T06:00:00Z', true);
    expect(v.status).toBe('offen');
    expect(v.warten).toBeUndefined();
    expect(v.fristen.filter((f: any) => f.termin === '2026-12-15')).toHaveLength(1);
    expect(v.frist).toBe('2026-12-15');
  });
  test('eingetroffen: keine Frist dazu', () => {
    const v = basis();
    setzeWarten(v, wartenBedingung('Lastschrift EnBW 100,98 €', '2026-12-15', '2026-12-11T10:00:00Z', 'cc'));
    beendeWarten(v, 'Umsatz …', '2026-12-13T06:00:00Z', false);
    expect(v.fristen).toHaveLength(0);
    expect(v.geweckt.bedingung).toBe('Lastschrift EnBW 100,98 €');
  });
  test('Montagszeile: Anzahl und Termine diese Woche; ohne Wartende keine Zeile', () => {
    const l: any[] = [
      { status: 'wartet', warten: { termin: '2026-12-15' } }, { status: 'wartet', warten: { termin: '2026-12-22' } },
      { status: 'wartet' }, { status: 'offen', warten: { termin: '2026-12-15' } }];
    expect(wartetZeile(l, '2026-12-14')).toMatch(/^⏳ wartet: 2 \(davon 1 Termin diese Woche\) → /);
    expect(wartetZeile([{ status: 'offen' } as any], '2026-12-14')).toBeNull();
  });
});

describe('Richtung', () => {
  test('Erstattung/Eingang nur Gutschriften, Lastschrift/Zahlung an nur Abbuchungen, sonst beides', async () => {
    const { richtungAus } = await import('../warten.js');
    expect(richtungAus('Zahlungseingang Tesla Rückerstattung Anzahlung Cybertruck')).toBe('ein');
    expect(richtungAus('Lastschrift EnBW 100,98 €')).toBe('aus');
    expect(richtungAus('Zahlung 531,63 € an H. Maurer')).toBe('aus');
    expect(richtungAus('Antwort Vermieter zur Kaution')).toBeNull();
  });
});

describe('Stichworte ohne Allerweltswörter (Probe am Bestand 11.12.2026)', () => {
  test('GmbH, Rückerstattung, Bestätigung zählen nicht; Namen bleiben', () => {
    const z = '2026-12-11T10:00:00Z';
    /* Beispiel seit 13.12.2026 eine Gutschrift von Dritten: eine eigene Zahlung an Maurer ist kein Warten mehr (Owner). */
    expect(wartenBedingung('Gutschrift 531,63 € von H. Maurer GmbH (RE 26115980)', '2026-12-16', z, 'cc').worte).toEqual(['maurer']);
    expect(wartenBedingung('Zahlungseingang Tesla Rückerstattung Anzahlung Cybertruck', '2026-12-22', z, 'cc').worte).toEqual(['tesla', 'cybertruck']);
    expect(wartenBedingung('SIPD Stony Mountain: Bestätigung der Abstände', '2026-12-31', z, 'cc').worte).not.toContain('bestätigung');
  });
});

describe('Eigene Zahlung ist kein Warten (Owner 13.12.2026)', () => {
  test('Überweisung an Dritte: abgewiesen; Erstattung, Eingang, Lastschrift: erlaubt', () => {
    expect(eigeneZahlung('Zahlung 531,63 € an H. Maurer GmbH (RE 26115980, Zahlungslauf)')).toBe(true);
    expect(eigeneZahlung('Überweisung an ista SE 256,53 €')).toBe(true);
    expect(eigeneZahlung('Zahlungseingang Tesla Rückerstattung Anzahlung Cybertruck')).toBe(false);
    expect(eigeneZahlung('Erstattung mytheresa Rückgabe 2.490,00 €')).toBe(false);
    expect(eigeneZahlung('Lastschrift SWT 18,75 € am 31.12.')).toBe(false);
    expect(eigeneZahlung('Antwort Hausverwaltung Kleiner zur Kaution')).toBe(false);
    expect(() => wartenBedingung('Zahlung 531,63 € an H. Maurer GmbH', '2027-01-10', '2026-12-13T10:00:00Z', 'cc')).toThrow();
  });
});

describe('Verlauf-Anzeige (Owner 13.12.2026)', () => {
  test('Widerrufene Einträge, der Widerrufsvermerk und Statuswechsel ohne Änderung sind ausgeblendet', async () => {
    const { sichtbareEreignisse } = await import('../akte.js');
    const rows = [
      { id: '1', art: 'statuswechsel', daten: { von: 'offen', nach: 'wartet' } },
      { id: '2', art: 'statuswechsel', daten: { von: 'wartet', nach: 'wartet' } },
      { id: '3', art: 'kommentar', daten: {} },
      { id: '4', art: 'vermerk', daten: { widerruft: ['1'] } },
    ];
    expect(sichtbareEreignisse(rows).map((r) => r.id)).toEqual(['3']);
  });
});
