/**
 * Warnzeile Nachtprüfung im Morgenbriefing (Owner-Entscheidung 28.12.2026, Variante A): nur, wenn die Hintergrundprüfung
 * nicht gelaufen ist und noch Fälle offen sind; an normalen Tagen und im Leerlauf (alle Fälle gemessen) keine Zeile.
 */
import { describe, expect, test } from 'bun:test';
import { nachtpruefungFehlt, nachtpruefungZeile } from '../regression.js';

const lauf = (zeit: string, art = 'hintergrund') => ({ zeit, art });
describe('Nachtprüfung-Warnung', () => {
  const morgen = new Date('2026-12-29T06:00:00Z');
  test('normaler Tag: Lauf heute 03:32 UTC → keine Zeile', () => {
    expect(nachtpruefungZeile([lauf('2026-12-29T03:32:01Z')], 120, morgen)).toBeNull();
  });
  test('Lauf fehlt, Fälle offen → eine Zeile mit letztem Lauf', () => {
    const z = nachtpruefungZeile([lauf('2026-12-27T03:32:04Z'), lauf('2026-12-28T09:00:00Z', 'regression')], 120, morgen);
    expect(z).toBe('⚠️ Nachtprüfung Sekretariat nicht gelaufen (zuletzt 27.12.), 120 Prüffälle offen');
  });
  test('Leerlauf: alle Fälle gemessen → keine Zeile, auch ohne Lauf', () => {
    expect(nachtpruefungFehlt([lauf('2026-12-20T03:32:04Z')], 0, morgen)).toBe(false);
  });
  test('Briefing vor 03:30 UTC (Reise nach Osten): der Vortagslauf genügt', () => {
    expect(nachtpruefungFehlt([lauf('2026-12-28T03:32:01Z')], 50, new Date('2026-12-29T02:00:00Z'))).toBe(false);
  });
  test('Regressionsläufe zählen nicht als Nachtprüfung', () => {
    expect(nachtpruefungFehlt([lauf('2026-12-29T01:00:00Z', 'regression')], 5, morgen)).toBe(true);
  });
});
