/**
 * Modellvergleich mit Aufwand (Auftrag ki-mac-fehleranalyse-hebel, 23.12.2026): Kennung, Preise, Anfrage, nur aus dem
 * Regressionsskript nutzbar, Gate zählt die Kennung nicht als Produktionsmodell.
 */
import { describe, test, expect } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { vergleichsModell, vergleichsKosten, vergleichsClient } from '../regression-cloud.js';
import { gate, type Lauf } from '../regression.js';
import { SEK_MODELL } from '../ki.js';

describe('regression-cloud', () => {
  test('Kennung mit Aufwand', () => {
    expect(vergleichsModell('claude-opus-5-5@high')).toEqual({ modell: 'claude-opus-5-5', aufwand: 'high' });
    expect(vergleichsModell('claude-fable-5-2')).toEqual({ modell: 'claude-fable-5-2', aufwand: null });
    expect(() => vergleichsModell('claude-opus-5-5@sehr')).toThrow();
  });

  test('Preise aus Tokens (Fable 5.2: 8/0,20/10/40 $ je MTok)', () => {
    expect(vergleichsKosten('claude-fable-5-2', 1_000_000, 1_000_000, 500_000, 0)).toBeCloseTo(4 + 0.1 + 40, 6);
    expect(vergleichsKosten('claude-opus-5-6', 2_000_000, 0, 0, 1_000_000)).toBeCloseTo(4 + 5, 6);
    expect(vergleichsKosten('unbekannt', 1, 1)).toBeNull();
  });

  test('Anfrage: Modell ohne @, effort in output_config, System-Blöcke mit Cache-Grenze', async () => {
    const aufrufe: any[] = [];
    const f = (async (_u: string, init: any) => { aufrufe.push(JSON.parse(init.body));
      return { ok: true, status: 200, json: async () => ({ content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '{}' }], usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3 } }), text: async () => '' }; }) as any;
    const r = await vergleichsClient('k', 'claude-opus-5-5@high', 8000, f)(['A', 'B'], 'N');
    expect(r).toMatchObject({ text: '{}', tokensEin: 13, tokensAus: 5, cacheLesen: 3 });
    expect(aufrufe[0]).toMatchObject({ model: 'claude-opus-5-5', max_tokens: 8000, output_config: { effort: 'high' } });
    expect(aufrufe[0].system[0].cache_control).toEqual({ type: 'ephemeral' });
    await vergleichsClient('k', 'claude-opus-5-6', 8000, f)('S', 'N');
    expect(aufrufe[1].output_config).toBeUndefined();
  });

  test('Gate: ein Lauf unter claude-opus-5-5@high zählt nicht als Lauf des Produktionsmodells', () => {
    const l: Lauf = { zeit: '2026-12-23T00:00:00Z', stand: 'x', modell: `${SEK_MODELL}@high`, faelle: 1, bewertet: 1, objektOk: 1, vorgangOk: 1, kostenUsd: 0, fehler: 0 };
    expect(gate([l], 'x', SEK_MODELL).ok).toBe(false);
  });

  test('nur das Regressionsskript importiert das Modul', () => {
    const wurzel = path.join(import.meta.dir, '../../../..');
    const treffer: string[] = [];
    const lauf = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (['node_modules', 'dist', '.git', '__tests__'].includes(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) lauf(p); else if (/\.ts$/.test(e.name) && fs.readFileSync(p, 'utf-8').includes('regression-cloud')) treffer.push(path.relative(wurzel, p));
    } };
    lauf(path.join(wurzel, 'src')); lauf(path.join(wurzel, 'scripts'));
    expect(treffer.sort()).toEqual(['scripts/sekretariat-regression.ts', 'src/modules/sekretariat/regression-cloud.ts']);
  });
});
