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
