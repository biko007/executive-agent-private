/**
 * Punkt 6 (Owner 10.12.2026): Timer-Skripte laufen aus dem zuletzt grün ausgerollten Stand, nie aus der Arbeitskopie.
 * Wegwerf-Repo: Marke zeigt auf Commit A, Arbeitskopie steht auf B mit ungetesteter Änderung.
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SKRIPT = path.join(import.meta.dir, '../../../scripts/aus-deploy.sh');
const w = fs.mkdtempSync(path.join(os.tmpdir(), 'aus-deploy-'));
const repo = path.join(w, 'repo');
const ziel = path.join(w, 'deployed', 'ea');
const marke = path.join(w, 'marke');
const git = (...a: string[]) => spawnSync('git', ['-C', repo, ...a], { encoding: 'utf-8' }).stdout.trim();
let A = '', B = '';

function lauf(...kmd: string[]) {
  return spawnSync('bash', [path.join(repo, 'scripts/aus-deploy.sh'), ...kmd], {
    encoding: 'utf-8', env: { ...process.env, OPENCLAW_DEPLOYED_DIR: ziel, OPENCLAW_DEPLOY_MARKER: marke },
  });
}

beforeAll(() => {
  fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'node_modules'));
  fs.copyFileSync(SKRIPT, path.join(repo, 'scripts/aus-deploy.sh'));
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n');
  fs.writeFileSync(path.join(repo, 'stand.txt'), 'A\n');
  spawnSync('git', ['init', '-q', repo]);
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'A');
  A = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(repo, 'stand.txt'), 'B\n');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'B');
  B = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(repo, 'stand.txt'), 'ungetestet\n'); // Arbeitskopie: nicht committet
});
afterAll(() => { spawnSync('git', ['-C', repo, 'worktree', 'prune']); fs.rmSync(w, { recursive: true, force: true }); });

describe('aus-deploy.sh', () => {
  test('ohne Marke: Abbruch (Exit 3), kein Rückfall auf die Arbeitskopie', () => {
    const r = lauf('cat', 'stand.txt');
    expect(r.status).toBe(3);
    expect(r.stdout).toBe('');
  });
  test('Marke auf A: läuft im ausgerollten Stand A, nicht in der Arbeitskopie', () => {
    fs.writeFileSync(marke, `${A}\n`);
    const r = lauf('bash', '-c', 'cat stand.txt; pwd; echo $OPENCLAW_STAND; test -L node_modules && echo verweis');
    expect(r.status).toBe(0);
    expect(r.stdout.split('\n')).toEqual(['A', fs.realpathSync(ziel), A, 'verweis', '']);
  });
  test('neues grünes Deploy (Marke B): stellt um', () => {
    fs.writeFileSync(marke, `${B}\n`);
    expect(lauf('cat', 'stand.txt').stdout).toBe('B\n');
  });
  test('Marke ungültig oder unbekannter Commit: Abbruch', () => {
    fs.writeFileSync(marke, 'kaputt');
    expect(lauf('true').status).toBe(3);
    fs.writeFileSync(marke, 'a'.repeat(40));
    expect(lauf('true').status).toBe(3);
  });
  test('im ausgerollten Stand von Hand geändert: Abbruch statt Überschreiben', () => {
    fs.writeFileSync(marke, `${A}\n`);
    fs.writeFileSync(path.join(ziel, 'stand.txt'), 'von Hand\n');
    const r = lauf('true');
    expect(r.status).toBe(3);
    expect(r.stderr).toContain('verändert');
  });
});
