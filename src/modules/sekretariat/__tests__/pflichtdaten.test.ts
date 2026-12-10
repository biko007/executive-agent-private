/** Punkt 4 (Owner 10.12.2026): Pflichtdaten vor „Freigeben“ – Betrag, Gegenkonto/Quelle, Beleg. */
import { describe, expect, test } from 'bun:test';
import { pruefePflichtdaten, bestaetigungPasst } from '../pflichtdaten.js';

const dok = { typ: 'dokument' };
const mailMitBetrag = { typ: 'mail', bewertung: { fakten: { betraege: [{ betrag: 1961.12 }] } } };
const mailOhne = { typ: 'mail', bewertung: { fakten: { betraege: [] } } };

describe('pruefePflichtdaten', () => {
  test('Antwortentwurf ohne Zahlungsplan: keine Pflichtdaten', () => {
    expect(pruefePflichtdaten({ vorschlag: 'c' }, [mailOhne])).toEqual({ gilt: false, fehlt: [], gruende: [] });
  });
  test('Beleg (a) ohne alles: alle drei fehlen, mit lesbarem Grund', () => {
    const r = pruefePflichtdaten({ vorschlag: 'a' }, [mailOhne]);
    expect(r.fehlt).toEqual(['betrag', 'gegenkonto', 'beleg']);
    expect(r.gruende[0]).toMatch(/Betrag fehlt/);
  });
  test('Mail mit Rechnungsbetrag zählt als Beleg und Betrag; zugeordneter Bankumsatz als Gegenkonto', () => {
    expect(pruefePflichtdaten({ vorschlag: 'a', zahlung: { betrag: -1961.12, konto: 'Giro' } }, [mailMitBetrag]).fehlt).toEqual([]);
  });
  test('Zahlungsplan Überweisung: Empfänger genügt als Gegenkonto, Betrag aus dem Plan', () => {
    expect(pruefePflichtdaten({ vorschlag: 'c', zahlungsplan: { art: 'ueberweisen', betrag: 52578, empfaenger: 'Finanzamt' } }, [dok]).fehlt).toEqual([]);
    expect(pruefePflichtdaten({ vorschlag: 'c', zahlungsplan: { art: 'lastschrift', betrag: 50 } }, [dok]).fehlt).toEqual(['gegenkonto']);
  });
  test('Zahlungsplan „keine“ zählt nicht als Geldbezug', () => {
    expect(pruefePflichtdaten({ vorschlag: 'd', zahlungsplan: { art: 'keine' } }, []).gilt).toBe(false);
  });
});

describe('bestaetigungPasst', () => {
  test('nichts fehlt: immer; sonst nur genau die fehlenden Felder', () => {
    expect(bestaetigungPasst([], undefined)).toBe(true);
    expect(bestaetigungPasst(['betrag', 'beleg'], ['beleg', 'betrag'])).toBe(true);
    expect(bestaetigungPasst(['betrag', 'beleg'], ['betrag'])).toBe(false);
    expect(bestaetigungPasst(['betrag'], undefined)).toBe(false);
    expect(bestaetigungPasst(['betrag'], 'betrag')).toBe(false);
  });
});
