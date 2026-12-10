/** PayPal-Kernregel (Owner 10.12.2026): PayPal-Ausgleich ↔ Bank-/Kartenlastschrift, eindeutig und vorsichtig. Rein. */
import { expect, test } from 'bun:test';
import { ordneZu } from '../paypal-abgleich.js';

test('Lastschrift 0–6 Tage später, nächstes Datum zuerst, jede Bankzeile nur einmal', () => {
  const pp = [{ id: 1, datum: '2026-01-02', betrag: 64.98 }, { id: 2, datum: '2026-04-02', betrag: 64.98 }];
  const bank = [{ id: 10, datum: '2026-01-07', betrag: -64.98 }, { id: 11, datum: '2026-04-07', betrag: -64.98 }];
  expect([...ordneZu(pp, bank)]).toEqual([[1, 10], [2, 11]]);
});

test('zu spät, zu früh, falsches Vorzeichen oder schon belegt: keine Zuordnung', () => {
  const pp = [{ id: 1, datum: '2026-03-10', betrag: 100 }];
  expect(ordneZu(pp, [{ id: 10, datum: '2026-03-17', betrag: -100 }]).size).toBe(0);
  expect(ordneZu(pp, [{ id: 10, datum: '2026-03-09', betrag: -100 }]).size).toBe(0);
  expect(ordneZu(pp, [{ id: 10, datum: '2026-03-11', betrag: 100 }]).size).toBe(0);
  expect(ordneZu(pp, [{ id: 10, datum: '2026-03-11', betrag: -100 }], new Set([10])).size).toBe(0);
});

test('Rückzahlung (Abbuchung von PayPal) ↔ Gutschrift auf der Bank', () => {
  expect([...ordneZu([{ id: 5, datum: '2026-09-12', betrag: -913.3 }], [{ id: 20, datum: '2026-09-15', betrag: 913.3 }])]).toEqual([[5, 20]]);
});
