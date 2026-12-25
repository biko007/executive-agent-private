/** Restfehler-Klassen (25.12.2026): Inhalt der Kandidaten, zusammengeführte Zwillinge, Soll-Objekt nach Owner-Objektwechsel. */
import { describe, expect, test } from 'bun:test';
import { sucheKandidaten, vorgangsInhalt } from '../kandidatensuche.js';
import { sollNachObjektwechsel, type Fall } from '../regression.js';
import { systemPrompt } from '../ki.js';

const elemente: Record<string, any> = {
  'm-1': { titel: 'Stundenliste Oktober', datum: '2026-10-30T10:00:00Z' },
  'm-2': { titel: 'Stundenliste November', datum: '2026-11-30T10:00:00Z' },
  'm-3': { titel: 'Rechnung Werkzeug', datum: '2026-11-05T10:00:00Z' },
};

describe('vorgangsInhalt', () => {
  test('nennt Anzahl, Zeitraum und die ähnlichsten Titel, ohne die Post selbst', () => {
    const z = vorgangsInhalt({ elemente: ['m-1', 'm-2', 'm-3'] }, elemente, { kennung: 'm-2', titel: 'Stundenliste November' });
    expect(z).toStartWith('enthält 2 Elemente (2026-10-30 bis 2026-11-05)');
    expect(z.indexOf('Stundenliste Oktober')).toBeLessThan(z.indexOf('Rechnung Werkzeug'));
    expect(z).not.toContain('Stundenliste November');
  });
  test('leerer Vorgang und unbekannte Kennung', () => {
    expect(vorgangsInhalt({ elemente: ['m-2'] }, elemente, { kennung: 'm-2', titel: 'x' })).toBe('enthält sonst nichts');
    expect(vorgangsInhalt(undefined, elemente, { titel: 'x' })).toBe('');
  });
});

describe('Kandidatensuche ohne zusammengeführte Zwillinge', () => {
  test('ein zusammengeführter Vorgang ist kein Kandidat mehr', async () => {
    const v = (kennung: string, extra: any = {}) => ({ kennung, kurz: 'Privat-Abo-Claude', titel: 'privat Abo Claude Ultra Anthropic', status: 'erledigt', elemente: [], ...extra });
    const r = await sucheKandidaten({ typ: 'mail', quelle: 'yahoo', titel: 'Abo Claude Ultra Anthropic', text: '' },
      [v('v-a'), v('v-b', { zusammengefuehrtIn: 'v-a' })] as any, {});
    expect(r.map((k) => k.kennung)).toEqual(['v-a']);
  });
});

describe('sollNachObjektwechsel', () => {
  const f = (zeit: string, objekt: string | null): Fall => ({ kennung: 'm-x', herkunft: '61-satz', zeit, soll: { vorgang: 'v-t', objekt, ersteMail: false } } as any);
  const w = [{ vorgang: 'v-t', von: 'ZZ5', nach: 'abc-raum', zeit: '2026-12-14T14:01:52.000Z' }];
  test('späterer Owner-Wechsel gilt', () => {
    const r = sollNachObjektwechsel([f('2026-12-10T00:00:00Z', 'ZZ5')], w);
    expect(r.faelle[0].soll.objekt).toBe('abc-raum');
    expect(r.geaendert).toEqual(['m-x: ZZ5 → abc-raum']);
  });
  test('früherer Wechsel oder anderes Ausgangsobjekt ändern nichts', () => {
    expect(sollNachObjektwechsel([f('2026-12-20T00:00:00Z', 'ZZ5')], w).geaendert).toEqual([]);
    expect(sollNachObjektwechsel([f('2026-12-10T00:00:00Z', 'N24')], w).geaendert).toEqual([]);
  });
  test('Wechsel auf leer', () => {
    const r = sollNachObjektwechsel([f('2026-12-10T00:00:00Z', 'abc-raum')], [{ vorgang: 'v-t', von: 'abc-raum', nach: 'leer', zeit: '2026-12-14T00:00:00Z' }]);
    expect(r.faelle[0].soll.objekt).toBeNull();
  });
});

describe('Grundsatz 6: Reihen', () => {
  test('Prompt nennt wiederkehrende Reihen und die Inhaltsangabe der Kandidaten', () => {
    const p = systemPrompt({ objekte: [], kontakte: [], fristen: [], vorgaben: [], vorgaenge: [] } as any);
    expect(p).toContain('wiederkehrende Post einer Reihe');
    expect(p).toContain('„enthält …“');
  });
});
