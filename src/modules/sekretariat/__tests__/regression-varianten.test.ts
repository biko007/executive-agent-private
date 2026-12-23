/**
 * Messvariante „Grundsatz Folgepost“ (Auftrag ki-mac-cloud-laeufe-folgepost, 23.12.2026): ergänzt nur den gesendeten
 * Systemtext im Messlauf, der produktive Prompt bleibt; Anker fehlt → Abbruch statt stiller Messung ohne Variante.
 */
import { describe, test, expect } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { mitVariante, varianteClient, GRUNDSATZ_ANKER, VARIANTEN } from '../regression-varianten.js';

describe('regression-varianten', () => {
  test('der Anker steht wörtlich im produktiven Prompt, der Zusatz nicht', () => {
    const ki = fs.readFileSync(path.join(import.meta.dir, '../ki.ts'), 'utf-8');
    expect(ki.includes(GRUNDSATZ_ANKER)).toBe(true);
    expect(ki.includes('(6) Folgepost')).toBe(false);
  });

  test('Zusatz hinter Grundsatz 5, übrige Blöcke unverändert', () => {
    const r = mitVariante(['A ' + GRUNDSATZ_ANKER + ' B', 'VORGAENGE'], 'folgepost') as string[];
    expect(r[0]).toBe(`A ${GRUNDSATZ_ANKER} ${VARIANTEN.folgepost} B`);
    expect(r[1]).toBe('VORGAENGE');
    expect(mitVariante(GRUNDSATZ_ANKER, 'folgepost')).toBe(`${GRUNDSATZ_ANKER} ${VARIANTEN.folgepost}`);
    expect(VARIANTEN.folgepost).toContain('auch wenn er erledigt ist oder ruht');
  });

  test('fehlender Anker oder unbekannte Variante → Fehler', () => {
    expect(() => mitVariante('ohne', 'folgepost')).toThrow();
    expect(() => mitVariante(GRUNDSATZ_ANKER, 'gibtsnicht')).toThrow();
  });

  test('Hülle reicht den ergänzten Text an den Client', async () => {
    const gesehen: any[] = [];
    await varianteClient((async (s: any, n: string) => { gesehen.push([s, n]); return { text: '', tokensEin: 0, tokensAus: 0 }; }) as any, 'folgepost')([GRUNDSATZ_ANKER], 'N');
    expect(gesehen[0][0][0]).toContain('(6) Folgepost');
    expect(gesehen[0][1]).toBe('N');
  });

  test('nur das Regressionsskript importiert das Modul', () => {
    const wurzel = path.join(import.meta.dir, '../../../..');
    const treffer: string[] = [];
    const lauf = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (['node_modules', 'dist', '.git', '__tests__'].includes(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) lauf(p); else if (/\.ts$/.test(e.name) && fs.readFileSync(p, 'utf-8').includes('regression-varianten')) treffer.push(path.relative(wurzel, p));
    } };
    lauf(path.join(wurzel, 'src')); lauf(path.join(wurzel, 'scripts'));
    expect(treffer.sort()).toEqual(['scripts/sekretariat-regression.ts', 'src/modules/sekretariat/regression-varianten.ts']);
  });
});
