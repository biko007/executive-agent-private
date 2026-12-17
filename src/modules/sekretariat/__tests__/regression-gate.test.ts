/**
 * Punkt 7 (Owner 10.12.2026): „Testlauf vor jedem Deploy“. Läuft in npm test und damit in deploy.sh.
 * Rot, wenn sich Prompt/Schema/Kontext des Sekretariats geändert haben und dafür noch kein Regressionslauf
 * (scripts/sekretariat-regression.ts) über der Schwelle vorliegt. Liest nur die Laufdatei, keine Datenbank, keine KI.
 */
import { expect, test } from 'bun:test';
import path from 'node:path';
import { gate, kiStand, ladeLaeufe } from '../regression.js';
import { SEK_MODELL } from '../ki.js';

test('Regressionslauf zum aktuellen KI-Stand liegt vor und ist grün', () => {
  const stand = kiStand(path.join(import.meta.dir, '..'));
  /* Seit 17.12.2026: Lauf mit dem Produktionsmodell und bestandenen Pflichtfällen (K12). */
  const g = gate(ladeLaeufe(), stand, SEK_MODELL);
  if (!g.ok) console.error(`REGRESSION-GATE: ${g.grund}`);
  expect(g.ok).toBe(true);
});
