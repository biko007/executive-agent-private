/**
 * Baustein 4 (Owner 13.12.2026): Rückblick-Test als Gate vor dem Ausrollen. Läuft in npm test und damit in deploy.sh.
 * Rot, wenn zahlungsabgleich.ts geändert wurde und dafür kein Rückblick (scripts/zahlungsabgleich-rueckblick.ts)
 * vorliegt oder die Quote unter der Schwelle liegt. Liest nur die Laufdatei.
 */
import { describe, expect, test } from 'bun:test';
import path from 'node:path';
import { abgleichStand, ladeRueckblicke, rueckblickGate } from '../rueckblick.js';

test('Rückblick zum aktuellen Abgleich-Stand liegt vor und ist grün', () => {
  const g = rueckblickGate(ladeRueckblicke(), abgleichStand(path.join(import.meta.dir, '..')));
  if (!g.ok) console.error(`RUECKBLICK-GATE: ${g.grund}`);
  expect(g.ok).toBe(true);
});

describe('Gate-Logik', () => {
  const lauf = (x: Partial<{ richtig: number; falsch: number; ohne: number }>) => ({ zeit: '2026-12-13T18:00:00Z', stand: 's1', faelle: 20, richtig: 15, falsch: 0, ohne: 5, beinahe: 0, ...x });
  test('ohne Lauf zum Stand rot, mit gutem Lauf grün', () => {
    expect(rueckblickGate([], 's1').ok).toBe(false);
    expect(rueckblickGate([{ ...lauf({}), stand: 'alt' }], 's1').ok).toBe(false);
    expect(rueckblickGate([lauf({})], 's1').ok).toBe(true);
  });
  test('Fehlzuordnung oder zu wenig Treffer: rot', () => {
    expect(rueckblickGate([lauf({ falsch: 1, richtig: 14 })], 's1').grund).toMatch(/falsch zugeordnet/);
    expect(rueckblickGate([lauf({ richtig: 10, ohne: 10 })], 's1').grund).toMatch(/wiedergefunden/);
  });
});
