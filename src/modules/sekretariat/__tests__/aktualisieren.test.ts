/** Knopf „Aktualisieren“ (Owner 03.12.2026): startet den Stundenlauf, nie doppelt. */
import { describe, expect, test, mock } from 'bun:test';
mock.module('../../../shared/audit/index.js', () => ({ log: async () => {} }));
const { aktualisieren, laufStatus, DIENST } = await import('../aktualisieren.js');

function fake(zustand: { active: string; start: string }) {
  const aufrufe: string[][] = [];
  const x = async (a: string[]) => {
    aufrufe.push(a);
    if (a[0] === 'start') { zustand.active = 'activating'; zustand.start = 'Thu 2026-12-03 14:00:00 UTC'; return ''; }
    return `ActiveState=${zustand.active}\nExecMainStartTimestamp=${zustand.start}\nExecMainExitTimestamp=Thu 2026-12-03 13:07:48 UTC\nResult=success\n`;
  };
  return { x, aufrufe };
}

describe('Aktualisieren', () => {
  test('Status wird gelesen', async () => {
    const { x } = fake({ active: 'inactive', start: 'Thu 2026-12-03 13:07:10 UTC' });
    expect(await laufStatus(x)).toEqual({ laeuft: false, letzterStart: '2026-12-03T13:07:10.000Z', letztesEnde: '2026-12-03T13:07:48.000Z', ergebnis: 'success' });
  });
  test('startet ohne zu warten, wenn nichts läuft', async () => {
    const { x, aufrufe } = fake({ active: 'inactive', start: 'Thu 2026-12-03 13:07:10 UTC' });
    const r = await aktualisieren('dashboard:biko', x, new Date('2026-12-03T14:00:00Z'));
    expect(r.gestartet).toBe(true);
    expect(r.laeuft).toBe(true);
    expect(aufrufe).toContainEqual(['start', '--no-block', DIENST]);
  });
  test('läuft schon oder gerade gelaufen: kein zweiter Start', async () => {
    const a = fake({ active: 'activating', start: 'Thu 2026-12-03 13:59:00 UTC' });
    expect((await aktualisieren('x', a.x, new Date('2026-12-03T14:00:00Z'))).grund).toBe('läuft bereits');
    const b = fake({ active: 'inactive', start: 'Thu 2026-12-03 13:59:00 UTC' });
    expect((await aktualisieren('x', b.x, new Date('2026-12-03T14:00:00Z'))).grund).toBe('gerade gelaufen');
    expect([...a.aufrufe, ...b.aufrufe].some((c) => c[0] === 'start')).toBe(false);
  });
});
