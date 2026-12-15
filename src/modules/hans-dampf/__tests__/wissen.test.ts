/**
 * Hans Dampf Paket 2 (Owner 15.12.2026 16:54): Abschnitte, Rangfusion, Quellen, Weiche.
 */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { abschnitteBilden, rrf, vektorLiteral, embedUrls, EMBED_MODELL, reportDokumente } from '../index.js';

const DIR = path.join(import.meta.dir, '..');

describe('Abschnitte', () => {
  test('kurzer Text = ein Abschnitt', () => {
    expect(abschnitteBilden('Ein Absatz.\n\nNoch einer.')).toEqual(['Ein Absatz.\n\nNoch einer.']);
  });
  test('langer Text: keine Abschnitte über der Grenze, nichts geht verloren', () => {
    const absaetze = Array.from({ length: 40 }, (_, i) => `Absatz ${i} ` + 'x'.repeat(120));
    const t = abschnitteBilden(absaetze.join('\n\n'), 1500, 200);
    expect(t.length).toBeGreaterThan(2);
    for (const a of t) expect(a.length).toBeLessThanOrEqual(1500 + 200);
    for (let i = 0; i < 40; i++) expect(t.some((a) => a.includes(`Absatz ${i} `))).toBe(true);
  });
  test('ein riesiger Absatz wird hart geteilt', () => {
    const t = abschnitteBilden('y'.repeat(5000), 1500, 200);
    expect(t.length).toBe(4);
  });
});

describe('Rangfusion (RRF)', () => {
  test('Treffer in mehreren Suchwegen steigt nach oben', () => {
    const r = rrf([[1, 2, 3], [3, 4], [3, 1]]);
    expect(r[0].id).toBe('3');
    expect(r.map((x) => x.id)).toEqual(['3', '1', '2', '4']);
  });
});

describe('Weiche und Modell', () => {
  test('Standard: VPS-Container; Liste mit Mac mini zuerst', () => {
    const alt = process.env.HD_EMBED_URLS;
    delete process.env.HD_EMBED_URLS;
    expect(embedUrls()).toEqual(['http://127.0.0.1:11434']);
    process.env.HD_EMBED_URLS = 'http://100.1.2.3:11434/, http://127.0.0.1:11434';
    expect(embedUrls()).toEqual(['http://100.1.2.3:11434', 'http://127.0.0.1:11434']);
    if (alt === undefined) delete process.env.HD_EMBED_URLS; else process.env.HD_EMBED_URLS = alt;
    expect(EMBED_MODELL()).toBe(process.env.HD_EMBED_MODELL || 'bge-m3');
  });
  test('Vektor-Literal', () => {
    expect(vektorLiteral([0.5, -1, 1 / 3])).toBe('[0.500000,-1.000000,0.333333]');
  });
});

describe('Quellen', () => {
  test('Reports: Titel aus dem Kopf, Datum aus dem Namen, andere Dateien nicht', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hd-rep-'));
    fs.writeFileSync(path.join(d, 'report-l19-strom-20261214-0930.md'), '---\ntitel: L19 Strom geprüft\nstatus: ok\n---\nText');
    fs.writeFileSync(path.join(d, 'plan-x.md'), 'nicht einlesen');
    const r = reportDokumente(d);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ quelle: 'report', schluessel: 'report-l19-strom-20261214-0930.md', titel: 'L19 Strom geprüft', datum: '2026-12-14' });
  });
  test('Löschen nur gezielt: nie Reports, immer mit Quelle', () => {
    const t = fs.readFileSync(path.join(DIR, 'wissen.ts'), 'utf8');
    const loeschungen = t.match(/DELETE FROM hd_wissen[^`]*/g) ?? [];
    expect(loeschungen.length).toBe(2);
    for (const x of loeschungen) expect(x).toMatch(/WHERE quelle = \$1/);
    expect(t).toMatch(/verwaisteEntfernen\(quelle: 'wiki' \| 'entscheidung' \| 'handbuch'/);
  });
  test('Migration 002 legt nur an, ändert nichts Bestehendes, keine Erweiterung', () => {
    const m = fs.readFileSync(path.join(DIR, 'migrations', '002_hd_wissen.sql'), 'utf8').replace(/^--.*$/gm, '');
    expect(m).not.toMatch(/\b(DROP|DELETE|ALTER)\b/i);
    expect(m).not.toMatch(/CREATE EXTENSION/i);
  });
});

describe('Vektorabfrage (Regression 15.12.2026)', () => {
  test('jeder Parameter hat einen Typ und Fehler werden gemeldet, nicht verschluckt', () => {
    const quelltext = fs.readFileSync(new URL('../wissen.ts', import.meta.url), 'utf8');
    // Ohne $1::text lehnt Postgres die Vektorabfrage ab („could not determine data type of parameter $1“).
    expect(quelltext).toMatch(/WHERE \$1::text IS NOT NULL AND modell = /);
    expect(quelltext).toContain('vektorFehler = `Vektorabfrage:');
    expect(quelltext).not.toContain('vektorWeg.catch(() => [])');
  });
});
