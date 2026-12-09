/** Kurzfassung für den Owner (Owner 09.12.2026, Starlink abc-raum: kompakt, die richtigen Details). */
import { describe, expect, test } from 'bun:test';
import { KURZFASSUNG_MAX, SCHEMA_TEXT, kurzfassungKuerzen, pruefeBewertung } from '../schema.js';

const bew = (extra: Record<string, unknown> = {}) => ({
  relevant: true, begruendung: 'x', objekt: 'abc-raum', vorgang: { bestehend: null, titel: 'abc-raum Starlink', kurz: null },
  art: 'rechnung', fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] }, erwartet: null, bis: null,
  vorschlag: 'a', naechsterSchritt: 'Beleg ablegen; Buchungsvorschlag …', ...extra,
});

describe('Kurzfassung', () => {
  test('wird übernommen; fehlt sie, ist sie null (ältere Antworten bleiben gültig)', () => {
    const mit = pruefeBewertung(bew({ kurzfassung: '  Beleg buchen: abc-raum, Internet (Starlink), 50,00 € brutto  ' }));
    expect(mit.ok && mit.wert.kurzfassung).toBe('Beleg buchen: abc-raum, Internet (Starlink), 50,00 € brutto');
    const ohne = pruefeBewertung(bew());
    expect(ohne.ok && ohne.wert.kurzfassung).toBeNull();
  });
  test('Kürzen an der Wortgrenze mit „…“, nie mitten im Wort', () => {
    const lang = 'Beleg buchen: MG22+MG24, Gebäudeversicherung Helvetia, 4.762,88 € brutto, 01.01.–31.12.2025 – Frist 31.12.2026: Unterversicherungsverzicht-Vereinbarung prüfen';
    const k = kurzfassungKuerzen(lang);
    expect(k.length).toBeLessThanOrEqual(KURZFASSUNG_MAX);
    expect(k.endsWith('…')).toBe(true);
    expect(lang.startsWith(k.slice(0, -1))).toBe(true);
    expect(lang[k.length - 1]).toMatch(/[\s,;:–-]/);   // Schnitt an Wortende (Satzzeichen entfernt)
    expect(kurzfassungKuerzen('kurz')).toBe('kurz');
  });
  test('Prompt verlangt keine Nummern, keine Netto/MwSt-Aufteilung', () => {
    expect(SCHEMA_TEXT).toContain('"kurzfassung"');
    expect(SCHEMA_TEXT).toMatch(/Keine Konto-, Kunden-, Rechnungs- oder Vertragsnummern/);
    expect(SCHEMA_TEXT).toMatch(/keine Netto\/MwSt-Aufteilung/);
  });
});
