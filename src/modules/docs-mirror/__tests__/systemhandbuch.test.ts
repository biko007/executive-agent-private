/**
 * Doku-Gate Systemhandbuch (Owner-Auftrag 28.11.2026 23:45).
 *
 * Jede Architekturänderung aktualisiert docs/SYSTEMHANDBUCH.md im selben Commit.
 * Prüfbar mit vertretbarem Aufwand sind drei Dinge:
 *   1. jeder systemd-Timer aus scripts/systemd/ ist im Handbuch genannt,
 *   2. jeder Gateway-Taktgeber (g.__ea_…Registered) ist im Handbuch genannt,
 *   3. die letzte Migration (git) ist nicht jünger als die letzte Änderung am Handbuch.
 * Der Spiegel nach Dropbox nimmt docs/*.md, also auch das Handbuch.
 */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { collectDocFiles, defaultDocsMirrorRepos } from '../index.js';

const WURZEL = path.resolve(import.meta.dir, '..', '..', '..', '..');
const HANDBUCH = fs.readFileSync(path.join(WURZEL, 'docs', 'SYSTEMHANDBUCH.md'), 'utf-8');

function alleTs(dir: string, raus: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '__tests__' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) alleTs(p, raus); else if (e.name.endsWith('.ts')) raus.push(p);
  }
  return raus;
}

describe('Doku-Gate SYSTEMHANDBUCH.md', () => {
  test('jeder systemd-Timer aus scripts/systemd/ ist genannt', () => {
    const timer = fs.readdirSync(path.join(WURZEL, 'scripts', 'systemd')).filter((f) => f.endsWith('.timer')).map((f) => f.replace(/\.timer$/, ''));
    expect(timer.length).toBeGreaterThan(5);
    expect(timer.filter((t) => !HANDBUCH.includes(t))).toEqual([]);
  });

  test('jeder Gateway-Taktgeber (g.__ea_…Registered) ist genannt', () => {
    const marken = new Set<string>();
    for (const f of [path.join(WURZEL, 'index.ts'), ...alleTs(path.join(WURZEL, 'src'))]) {
      for (const m of fs.readFileSync(f, 'utf-8').matchAll(/g\.(__ea_[A-Za-z]+Registered)\b/g)) marken.add(m[1]);
    }
    expect(marken.size).toBeGreaterThan(5);
    expect([...marken].filter((m) => !HANDBUCH.includes(m))).toEqual([]);
  });

  test('Handbuch ist nicht älter als die letzte Migration (git)', () => {
    const zeit = (args: string[]) => {
      const r = spawnSync('git', ['log', '-1', '--format=%ct', '--', ...args], { cwd: WURZEL, encoding: 'utf-8' });
      return Number(r.stdout.trim() || 0);
    };
    const handbuch = zeit(['docs/SYSTEMHANDBUCH.md']);
    const migration = zeit([':(glob)**/migrations/*.sql']);
    /* Ohne git-Verlauf (frische Kopie) nicht prüfbar; noch nicht committet: Arbeitsstand zählt. */
    if (!handbuch) return;
    expect(migration).toBeLessThanOrEqual(handbuch);
  });

  test('docs-mirror nimmt das Handbuch mit nach Dropbox', () => {
    const ea = defaultDocsMirrorRepos(path.resolve(WURZEL, '..', '..', '..')).find((r) => r.key === 'executive-agent')!;
    expect(collectDocFiles({ ...ea, root: WURZEL }).map((d) => d.relPath)).toContain('docs/SYSTEMHANDBUCH.md');
  });

  /* Vier seit 14.12.2026: Das vierte ist das Statusschaubild aus der Übergangstabelle (Umbauplan Stufe 1),
     erzeugt aus sekretariat/uebergaenge.ts und dort per uebergaenge-gate.test.ts gegen den Code geprüft. */
  test('vier Mermaid-Diagramme, keine Secrets/IBAN/Mailadressen Dritter', () => {
    expect((HANDBUCH.match(/```mermaid/g) ?? []).length).toBe(4);
    expect(HANDBUCH).not.toMatch(/\bDE\d{2}\s?\d{4}\s?\d{4}/);
    expect(HANDBUCH).not.toMatch(/sk-[A-Za-z0-9]{10}|ghp_[A-Za-z0-9]{10}/);
    const adressen = [...HANDBUCH.matchAll(/[\w.+-]+@[\w-]+\.[\w.]+/g)].map((m) => m[0].toLowerCase());
    expect(adressen.filter((a) => !/@bikolino\.com$/.test(a))).toEqual([]);
  });
});
