/**
 * Gate Umbauplan Stufe 1 (Owner-Freigabe 14.12.2026 „go Umbauplan Stufe 0–2“): Kein Statusschreiber an der
 * Übergangstabelle vorbei. Quelltextprüfung wie bei aus-deploy — läuft in npm test und damit in deploy.sh.
 *
 * 1. Wer `sek_vorgaenge` direkt per SQL ändert, muss in derselben Datei `beobachteUebergang` (Stufe 1) oder die
 *    verbindliche Prüfung `pruefeVorSchreiben` (Stufe 2, prüft vor dem Schreiben und protokolliert) aufrufen.
 * 2. Jeder Aufruf von `aendereVorgang` / `sichereStand` nennt seinen Akteur — sonst sieht die Beobachtung
 *    nur „unbekannt“ und kann nicht prüfen, wer den Wechsel ausgelöst hat.
 * 3. Das Schaubild im Systemhandbuch ist das aus der Tabelle erzeugte (eine Quelle, kein Abschreiben).
 */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { uebergaengeMermaid } from '../uebergaenge.js';

const repo = path.join(import.meta.dir, '../../../..');
function dateien(dir: string): string[] {
  const aus: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!['__tests__', 'node_modules', 'archiv'].includes(e.name)) aus.push(...dateien(p)); }
    else if (e.name.endsWith('.ts')) aus.push(p);
  }
  return aus;
}
const quellen = [...dateien(path.join(repo, 'src')), ...dateien(path.join(repo, 'scripts'))];
const rel = (p: string) => path.relative(repo, p);

/** Text eines Aufrufs ab `name(` bis zur schließenden Klammer. */
function aufrufe(text: string, name: string): string[] {
  const aus: string[] = [];
  let i = text.indexOf(`${name}(`);
  while (i >= 0) {
    const vor = text.slice(Math.max(0, i - 16), i);
    let tiefe = 0; let k = i + name.length;
    for (; k < text.length; k++) { const c = text[k]; if (c === '(') tiefe++; else if (c === ')') { tiefe--; if (!tiefe) break; } }
    if (!/function\s+$/.test(vor)) aus.push(text.slice(i, k + 1));
    i = text.indexOf(`${name}(`, k);
  }
  return aus;
}

describe('kein Statusschreiber ohne Übergangsbeobachtung', () => {
  test('direktes UPDATE sek_vorgaenge mit status nur zusammen mit beobachteUebergang oder pruefeVorSchreiben', () => {
    const ohne = quellen.filter((p) => {
      const t = fs.readFileSync(p, 'utf-8');
      /* Kommentare (Rückweg-Hinweise in Skriptköpfen) zählen nicht. */
      const code = t.split('\n').filter((z) => !/^\s*(\*|\/\/)/.test(z)).join('\n');
      return /UPDATE\s+sek_vorgaenge\s+SET\s+status/i.test(code) && !code.includes('beobachteUebergang(') && !code.includes('pruefeVorSchreiben(');
    }).map(rel);
    expect(ohne).toEqual([]);
  });

  test('jeder aendereVorgang/sichereStand-Aufruf nennt seinen Akteur', () => {
    const ohne: string[] = [];
    for (const p of quellen) {
      if (p.endsWith(path.join('sekretariat', 'speicher.ts'))) continue;
      const t = fs.readFileSync(p, 'utf-8');
      for (const name of ['aendereVorgang', 'sichereStand']) {
        for (const a of aufrufe(t, name)) if (!/akteur\s*:/.test(a)) ohne.push(`${rel(p)}: ${a.slice(0, 60).replace(/\s+/g, ' ')}`);
      }
    }
    expect(ohne).toEqual([]);
  });
});

test('Systemhandbuch enthält das Schaubild aus der Übergangstabelle', () => {
  const handbuch = fs.readFileSync(path.join(repo, 'docs/SYSTEMHANDBUCH.md'), 'utf-8');
  const m = handbuch.match(/<!-- uebergaenge:anfang -->\n([\s\S]*?)\n<!-- uebergaenge:ende -->/);
  if (!m) throw new Error('Marken <!-- uebergaenge:anfang/ende --> fehlen im Systemhandbuch');
  if (m[1] !== uebergaengeMermaid()) console.error('Schaubild veraltet: bun run scripts/uebergaenge-bericht.ts --schaubild');
  expect(m[1]).toBe(uebergaengeMermaid());
});
