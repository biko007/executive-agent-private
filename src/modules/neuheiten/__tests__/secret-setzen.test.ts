/**
 * secret-setzen.sh (Owner-Befund 08.12.2026 10:51): Ein GMX-Passwort mit „!“ wurde abgelehnt, weil die
 * Prüfung nur [A-Za-z0-9@._+:/=,-] zuließ. Jetzt: jedes druckbare ASCII-Zeichen außer ' wird sicher
 * gespeichert (einfach gequotet, von `source` und systemd EnvironmentFile wörtlich gelesen), \r und
 * Leerzeichen am Rand werden entfernt, Ablehnungen nennen Art und Position — nie den Wert.
 */
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SKRIPT = path.join(import.meta.dir, '../../../../scripts/secret-setzen.sh');

function setze(schluessel: string, eingabe1: string, eingabe2 = eingabe1, vorher = 'ALT=1\nGMX_USER=bleibt@example.org\n') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secret-test-'));
  const env = path.join(dir, 'env');
  fs.writeFileSync(env, vorher, { mode: 0o600 });
  const r = spawnSync('bash', [SKRIPT, schluessel], {
    input: `${eingabe1}\n${eingabe2}\n`,
    env: { ...process.env, OPENCLAW_ENV_DATEI: env, SECRET_SETZEN_OHNE_DIENSTE: '1' },
    encoding: 'utf-8',
  });
  /* Gelesen wie gmx-einrichten.sh: set -a; source. Nur mit PATH, ohne geerbte Umgebung: Lief der Test in einer Shell
     mit geladener echter env-Datei, las er sonst den echten Wert und gab ihn in der Fehlermeldung aus (22.12.2026). */
  const gelesen = spawnSync('bash', ['-c', `set -a; . "$1"; set +a; printf '%s' "\${${schluessel}-__FEHLT__}"`, '_', env], { encoding: 'utf-8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin' } }).stdout;
  const inhalt = fs.readFileSync(env, 'utf-8');
  fs.rmSync(dir, { recursive: true, force: true });
  return { code: r.status, aus: r.stdout + r.stderr, gelesen, inhalt };
}

describe('secret-setzen.sh', () => {
  test('Ausrufezeichen wird angenommen und wörtlich gelesen', () => {
    const r = setze('GMX_PASSWORD', 'Abc!def!!9');
    expect(r.code).toBe(0);
    expect(r.gelesen).toBe('Abc!def!!9');
    expect(r.inhalt).toContain("GMX_PASSWORD='Abc!def!!9'");
    expect(r.aus).not.toContain('Abc!def');
  });

  test('$ ` \\ " ; # Leerzeichen in der Mitte bleiben unverändert', () => {
    const wert = 'a$HOME`id`\\n"x";y #z %q';
    const r = setze('GMX_PASSWORD', wert);
    expect(r.code).toBe(0);
    expect(r.gelesen).toBe(wert);
  });

  test('\\r und Leerzeichen am Rand werden entfernt, auch wenn nur eine Eingabe sie hat', () => {
    const r = setze('GMX_PASSWORD', '  Geheim!1 \r', 'Geheim!1');
    expect(r.code).toBe(0);
    expect(r.gelesen).toBe('Geheim!1');
    expect(r.aus).toContain('entfernt');
  });

  test('unkritische Werte wie bisher ohne Anführungszeichen; andere Schlüssel bleiben', () => {
    const r = setze('GMX_PASSWORD', 'abc123');
    expect(r.inhalt).toContain('GMX_PASSWORD=abc123\n');
    expect(r.inhalt).toContain('GMX_USER=bleibt@example.org');
    expect(r.inhalt).toContain('ALT=1');
  });

  test('vorhandene Zeile wird ersetzt, nicht verdoppelt', () => {
    const r = setze('GMX_PASSWORD', 'neu!', 'neu!', 'GMX_PASSWORD=alt\nX=1\n');
    expect(r.inhalt.match(/^GMX_PASSWORD=/gm)?.length).toBe(1);
    expect(r.gelesen).toBe('neu!');
  });

  test('Unicode-Ausrufezeichen: Ablehnung mit Position und Codepunkt, ohne Wert', () => {
    const r = setze('GMX_PASSWORD', 'Abc！x');
    expect(r.code).toBe(1);
    expect(r.aus).toContain('Position 4 (U+FF01)');
    expect(r.aus).not.toContain('Abc');
    expect(r.gelesen).toBe('__FEHLT__');
  });

  test('geschütztes Leerzeichen am Ende wird als U+00A0 gemeldet', () => {
    const r = setze('GMX_PASSWORD', 'Abc! ');
    expect(r.code).toBe(1);
    expect(r.aus).toContain('Position 5 (U+00A0)');
  });

  test("einfaches Anführungszeichen wird konkret abgelehnt", () => {
    const r = setze('GMX_PASSWORD', "ab'c");
    expect(r.code).toBe(1);
    expect(r.aus).toContain('Anführungszeichen');
    expect(r.aus).toContain('Position 3');
  });

  test('ungleiche Eingaben: nichts geändert', () => {
    const r = setze('GMX_PASSWORD', 'eins!', 'zwei!');
    expect(r.code).toBe(1);
    expect(r.aus).toContain('stimmen nicht überein');
    expect(r.gelesen).toBe('__FEHLT__');
  });
});
