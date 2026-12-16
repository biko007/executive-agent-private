import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verlangeSicherung } from '../sicherung';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sicherung-'));
const merker = path.join(dir, '.letzte-sicherung');
const dump = path.join(dir, 'x.dump');
const jetzt = 1_800_000_000_000;
const schreibe = (datei: string, sek: number) => fs.writeFileSync(merker, `${datei}\t${sek}\t96\n`);

describe('verlangeSicherung', () => {
  test('ohne Merker: Abbruch', () => {
    expect(() => verlangeSicherung({ merker, jetzt })).toThrow(/Keine geprüfte Sicherung/);
  });
  test('frisch und vollständig: liefert Datei', () => {
    fs.writeFileSync(dump, Buffer.alloc(1_000_001));
    schreibe(dump, jetzt / 1000 - 300);
    expect(verlangeSicherung({ merker, jetzt })).toBe(dump);
  });
  test('zu alt: Abbruch', () => {
    schreibe(dump, jetzt / 1000 - 2 * 3600);
    expect(() => verlangeSicherung({ merker, jetzt })).toThrow(/min alt/);
  });
  test('Datei fehlt oder zu klein: Abbruch', () => {
    schreibe(path.join(dir, 'fehlt.dump'), jetzt / 1000 - 60);
    expect(() => verlangeSicherung({ merker, jetzt })).toThrow(/fehlt oder ist zu klein/);
    const klein = path.join(dir, 'klein.dump'); fs.writeFileSync(klein, 'x');
    schreibe(klein, jetzt / 1000 - 60);
    expect(() => verlangeSicherung({ merker, jetzt })).toThrow(/zu klein/);
  });
  test('Merker unlesbar: Abbruch', () => {
    fs.writeFileSync(merker, 'kaputt');
    expect(() => verlangeSicherung({ merker, jetzt })).toThrow(/unlesbar/);
  });
});

import { sicherungFuerSchalter } from '../sicherung';

describe('sicherungFuerSchalter', () => {
  test('ohne Schreibschalter: keine Prüfung', () => {
    fs.writeFileSync(merker, 'kaputt');
    expect(sicherungFuerSchalter({ argv: ['bun', 'x.ts', '--probe'], merker, jetzt })).toBeNull();
  });
  test('Schreibschalter ohne Sicherung: Abbruch', () => {
    for (const s of ['--ausfuehren', '--apply', '--anwenden', '--rueckweg', '--zusammenfuehren'])
      expect(() => sicherungFuerSchalter({ argv: ['bun', 'x.ts', s], merker, jetzt })).toThrow();
  });
  test('Schreibschalter mit frischer Sicherung: läuft', () => {
    fs.writeFileSync(dump, Buffer.alloc(1_000_001));
    schreibe(dump, jetzt / 1000 - 60);
    expect(sicherungFuerSchalter({ argv: ['bun', 'x.ts', '--ausfuehren'], merker, jetzt })).toBe(dump);
  });
  test('eigene Schalter und ausserMit', () => {
    fs.writeFileSync(merker, 'kaputt');
    expect(() => sicherungFuerSchalter({ argv: ['bun', 'x.ts', '--laeufe'], schalter: ['--laeufe'], merker, jetzt })).toThrow();
    expect(() => sicherungFuerSchalter({ argv: ['bun', 'x.ts'], ausserMit: ['--probe'], merker, jetzt })).toThrow();
    expect(sicherungFuerSchalter({ argv: ['bun', 'x.ts', '--probe'], ausserMit: ['--probe'], merker, jetzt })).toBeNull();
  });
});

describe('Änderungsskripte in scripts/', () => {
  test('jedes Skript mit Schreibschalter ruft sicherungFuerSchalter vor dem ersten Schreiben', () => {
    const dir = path.join(import.meta.dir, '../../../scripts');
    const ohne: string[] = [];
    for (const b of fs.readdirSync(dir)) {
      if (!b.endsWith('.ts') || b.startsWith('rollback-') || b.startsWith('migrate-')) continue;   // rote Zone (red-zone.conf): eigener Schritt mit /arm
      const s = fs.readFileSync(path.join(dir, b), 'utf8');
      if (/'--(ausfuehren|apply|anwenden|rueckweg|zusammenfuehren)'/.test(s) && !/^sicherungFuerSchalter\(/m.test(s)) ohne.push(b);
    }
    expect(ohne).toEqual([]);
  });
});
