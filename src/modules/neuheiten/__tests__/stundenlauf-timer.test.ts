import { describe, it, expect } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

/* Owner 22.12.2026 09:14: „immer zur vollen Stunde plus 1 Minute. Als immer um 09:01 und 10:01 Uhr usw.“ */
describe('neuheiten-stunde.timer', () => {
  const timer = fs.readFileSync(path.join(import.meta.dir, '../../../../scripts/systemd/neuheiten-stunde.timer'), 'utf-8');
  const zeilen = timer.split('\n').filter((z) => !z.startsWith('#'));
  it('läuft stündlich um Minute 01 Berliner Zeit, ohne Zufallsversatz, genau zur Minute', () => {
    expect(zeilen).toContain('OnCalendar=*-*-* *:01:00 Europe/Berlin');
    expect(zeilen).toContain('RandomizedDelaySec=0');
    expect(zeilen).toContain('AccuracySec=1s');
  });
  it('holt verpasste Läufe weiterhin nicht nach (Persistent wie bisher)', () => {
    expect(zeilen).toContain('Persistent=false');
    expect(zeilen.filter((z) => z.startsWith('OnCalendar=')).length).toBe(1);
  });
});
