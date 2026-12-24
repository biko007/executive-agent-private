/**
 * Testadapter „lokal“ (Auftrag ki-mac-regression-lokal, 22.12.2026): Denkmodus je Anfrage, kein Cloud-Ausweichen,
 * Wiederholung, sauberer Abbruch „Mac nicht erreichbar“, nur aus dem Regressionsskript nutzbar.
 */
import { describe, test, expect } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { lokalClient, lokalModell, pruefeMac, MacNichtErreichbar, istLokal, englischeEinsprengsel, FREMDE_SCHRIFT, LOKAL_MAX_AUSGABE, LOKAL_MAX_AUSGABE_DENKEN } from '../regression-lokal.js';

const antwort = (d: any) => ({ ok: true, status: 200, json: async () => d, text: async () => JSON.stringify(d) });

describe('regression-lokal', () => {
  test('Modellname und Denkmodus', () => {
    expect(istLokal('lokal:gruendlich')).toBe(true);
    expect(istLokal('claude-opus-5-5')).toBe(false);
    expect(lokalModell('lokal:gruendlich')).toEqual({ name: 'gruendlich', denken: false, marke: null });
    expect(lokalModell('lokal:gruendlich+denken')).toEqual({ name: 'gruendlich', denken: true, marke: null });
    /* Wiederholungslauf (ki-mac-fehleranalyse-hebel): Marke trennt nur den Ergebnisspeicher. */
    expect(lokalModell('lokal:frei#2')).toEqual({ name: 'frei', denken: false, marke: '2' });
    expect(lokalModell('lokal:qwen3.8:27b-q4_K_M')).toEqual({ name: 'qwen3.8:27b-q4_K_M', denken: false, marke: null });
    expect(() => lokalModell('lokal:a b')).toThrow();
  });

  test('Anfrage: /api/chat, think=false ausdrücklich, Systemblöcke unverändert aneinander, nur der Mac wird gerufen', async () => {
    const aufrufe: { url: string; body: any }[] = [];
    const messwerte: any[] = [];
    const f = async (url: string, init: any) => { aufrufe.push({ url, body: JSON.parse(init.body) });
      return antwort({ message: { content: '{"a":1}', thinking: '' }, prompt_eval_count: 1234, eval_count: 56, done_reason: 'stop' }); };
    const ki = lokalClient('http://mac:11434', 'lokal:gruendlich', (a) => messwerte.push(a), f as any);
    const r = await ki(['FEST', 'VORGAENGE', ''], 'NUTZER');
    expect(r).toEqual({ text: '{"a":1}', tokensEin: 1234, tokensAus: 56 });
    expect(aufrufe).toHaveLength(1);
    expect(aufrufe[0].url).toBe('http://mac:11434/api/chat');
    expect(aufrufe[0].body.think).toBe(false);
    expect(aufrufe[0].body.stream).toBe(false);
    expect(aufrufe[0].body.options).toEqual({ num_predict: LOKAL_MAX_AUSGABE });
    expect(aufrufe[0].body.messages).toEqual([{ role: 'system', content: 'FEST\n\nVORGAENGE' }, { role: 'user', content: 'NUTZER' }]);
    expect(messwerte[0]).toMatchObject({ promptTokens: 1234, doneReason: 'stop', denkZeichen: 0, versuche: 1 });
    const mitDenken: any[] = [];
    await lokalClient('http://mac:11434', 'lokal:gruendlich+denken', () => {}, (async (_u: string, init: any) => { mitDenken.push(JSON.parse(init.body)); return antwort({ message: { content: '' } }); }) as any)('S', 'N');
    expect(mitDenken[0].think).toBe(true);
    expect(mitDenken[0].options).toEqual({ num_predict: LOKAL_MAX_AUSGABE_DENKEN });
    /* num_ctx nur, wenn ausdrücklich gesetzt; Marke geht nicht an Ollama. */
    const mitCtx: any[] = [];
    await lokalClient('http://mac:11434', 'lokal:frei#2', () => {}, (async (_u: string, init: any) => { mitCtx.push(JSON.parse(init.body)); return antwort({ message: { content: '' } }); }) as any, undefined, { ctx: 65536 })('S', 'N');
    expect(mitCtx[0].model).toBe('frei');
    expect(mitCtx[0].options).toEqual({ num_predict: LOKAL_MAX_AUSGABE, num_ctx: 65536 });
  });

  test('ein Wiederholungsversuch; Netzfehler zweimal → MacNichtErreichbar, kein anderer Dienst', async () => {
    const urls: string[] = [];
    const tot = async (url: string) => { urls.push(url); throw new TypeError('fetch failed'); };
    const messwerte: any[] = [];
    await expect(lokalClient('http://100.64.0.1:9', 'lokal:schnell', (a) => messwerte.push(a), tot as any)('S', 'N')).rejects.toBeInstanceOf(MacNichtErreichbar);
    expect(urls).toEqual(['http://100.64.0.1:9/api/chat', 'http://100.64.0.1:9/api/chat']);
    expect(messwerte.at(-1)).toMatchObject({ doneReason: 'fehler', versuche: 2 });
    let n = 0;
    const einmal = async () => (++n === 1 ? { ok: false, status: 500, json: async () => ({}), text: async () => 'x' } : antwort({ message: { content: 'ok' } }));
    expect((await lokalClient('http://mac', 'lokal:schnell', () => {}, einmal as any)('S', 'N')).text).toBe('ok');
    expect(n).toBe(2);
  });

  test('Zeitüberschreitung zählt als Fehler des Falls, nicht als Ausfall des Mac', async () => {
    const langsam = (_u: string, init: any) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' }))));
    const p = lokalClient('http://mac', 'lokal:frei', () => {}, langsam as any, 20)('S', 'N');
    await expect(p).rejects.toThrow(/Zeitüberschreitung/);
    await expect(lokalClient('http://mac', 'lokal:frei', () => {}, langsam as any, 20)('S', 'N')).rejects.not.toBeInstanceOf(MacNichtErreichbar);
  });

  test('Vorabprüfung: nicht erreichbar → MacNichtErreichbar', async () => {
    await expect(pruefeMac('http://mac', (async () => { throw new TypeError('fetch failed'); }) as any)).rejects.toThrow(/^Mac nicht erreichbar/);
    expect(await pruefeMac('http://mac', (async () => antwort({ version: '0.40.25' })) as any)).toBe('0.40.25');
  });

  test('Sprachprüfung: fremde Schrift, englische Einsprengsel', () => {
    expect(FREMDE_SCHRIFT.test('Rechnung 发票 bezahlen')).toBe(true);
    expect(FREMDE_SCHRIFT.test('Rechnung für März, Größe ä ö ü ß – €')).toBe(false);
    expect(englischeEinsprengsel('Bitte the invoice should be paid')).toBe(true);
    expect(englischeEinsprengsel('Rechnung der Telekom für Dezember ablegen')).toBe(false);
  });

  test('nur das Regressionsskript nutzt den Adapter; der produktive Client nie', () => {
    const repo = path.join(import.meta.dir, '../../../..');
    const treffer: string[] = [];
    const lauf = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (['node_modules', 'dist', '.git', '__tests__'].includes(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) lauf(p); else if (/\.ts$/.test(e.name) && /regression-lokal/.test(fs.readFileSync(p, 'utf-8'))) treffer.push(path.relative(repo, p));
    } };
    lauf(path.join(repo, 'src')); lauf(path.join(repo, 'scripts'));
    /* zwillingssuche.ts (24.12.2026): reines Lese-/Messskript für die Zwillingssuche, kein produktiver Weg. */
    expect(treffer.sort()).toEqual(['scripts/sekretariat-regression.ts', 'scripts/zwillingssuche.ts', 'src/modules/sekretariat/regression-lokal.ts']);
    expect(fs.readFileSync(path.join(repo, 'src/modules/sekretariat/regression-lokal.ts'), 'utf-8')).not.toMatch(/anthropic|openai/i);
  });
});
