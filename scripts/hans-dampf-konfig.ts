#!/usr/bin/env bun
/**
 * hans-dampf-konfig.ts — DIE eine Stelle für Modell, Abrechnung und Grenzen von Hans Dampf
 * (Bauauftrag 15.12.2026, Punkt 1/2/3/11; Owner: „bitte dafür sorgen, dass es einfach zu ändern ist“).
 *
 *   bun run scripts/hans-dampf-konfig.ts an        Opus 5.5 über eigenen API-Schlüssel + Vermittler, Grenzen an
 *   bun run scripts/hans-dampf-konfig.ts abo       Opus 5.5 über das Max-Abo (claude-cli; braucht OpenClaw ≥ 2026.12.12)
 *   bun run scripts/hans-dampf-konfig.ts aus       Sicherung vom ersten „an“ zurück (alter Zustand, gpt-5.6-sol)
 *   bun run scripts/hans-dampf-konfig.ts zeigen    aktuellen Stand ausgeben (ohne Geheimnisse)
 *   Zusatz --trocken: nur anzeigen, nichts schreiben.
 *
 * Schreibt ~/.openclaw/openclaw.json (vorher Sicherung) und startet das Gateway neu.
 * Der API-Schlüssel steht nie in der Datei, nur ein env-Verweis: HD_ANTHROPIC_API_KEY, sonst ANTHROPIC_API_KEY.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { HD_WERKZEUGE, VERMITTLER_PFAD } from '../src/modules/hans-dampf/index.js';

const DATEI = process.env.OPENCLAW_CONFIG_PATH || path.join(os.homedir(), '.openclaw', 'openclaw.json');
const SICHERUNG = `${DATEI}.vor-hans-dampf-20261215`;
const MODELL_API = 'anthropic/claude-opus-5-5';
const MODELL_ABO = 'claude-cli/claude-opus-5-5';
/** Modelldefinition für den Provider anthropic (Preise $/Mio. Token wie hans-dampf/kosten.ts). */
export const OPUS_55 = {
  id: 'claude-opus-5-5', name: 'Claude Opus 5.5', api: 'anthropic-messages', reasoning: true, input: ['text', 'image'],
  cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }, contextWindow: 1_000_000, maxTokens: 128_000,
};
/** Die zwei Wiki-Werkzeuge bleiben erlaubt (Bestand, Modul wiki). */
export const ERLAUBT = [...HD_WERKZEUGE, 'wiki_search', 'wiki_read'];

function envHat(k: string): boolean {
  try { return new RegExp(`^${k}=.+`, 'm').test(fs.readFileSync(path.join(os.homedir(), '.config', 'openclaw', 'env'), 'utf8')); } catch { return false; }
}

export function anwenden(j: any, art: 'an' | 'abo', schluessel: string): any {
  const k = structuredClone(j);
  k.agents ??= {}; k.agents.defaults ??= {};
  const d = k.agents.defaults;
  d.model = { ...(d.model ?? {}), primary: art === 'abo' ? MODELL_ABO : MODELL_API };
  /* Opus-400-Befund: keine Verlaufsumbauten im Gespräch. */
  d.compaction = { ...(d.compaction ?? {}), enabled: false };
  d.contextPruning = { ...(d.contextPruning ?? {}), mode: 'off' };
  d.heartbeat = { ...(d.heartbeat ?? {}), every: '0m' };
  d.skipBootstrap = true;
  k.tools ??= {};
  k.tools.allow = ERLAUBT;
  k.tools.exec = { ...(k.tools.exec ?? {}), security: 'deny' };
  k.plugins ??= {}; k.plugins.slots ??= {}; k.plugins.entries ??= {};
  k.plugins.slots.memory = 'none';
  /* memory-core ausdrücklich aus. NICHT dreaming.enabled=false setzen: jede Einstellung unter config
     gilt in OpenClaw 2026.9.1 als „tool configured“ und schaltet das Plugin automatisch EIN (Befund 15.12.2026). */
  const mc = k.plugins.entries['memory-core'] ??= {};
  mc.enabled = false;
  if (mc.config?.dreaming) delete mc.config.dreaming;
  if (art === 'an') {
    k.models ??= {}; k.models.providers ??= {};
    k.models.providers.anthropic = {
      ...(k.models.providers.anthropic ?? {}),
      apiKey: { source: 'env', provider: 'default', id: schluessel },
      baseUrl: `http://127.0.0.1:18789${VERMITTLER_PFAD}`,
      /* OpenClaw 2026.9.1 kennt Opus 5.5 nicht im Katalog; die Definition gibt Kontextgröße und Preise vor.
         `models status` bleibt trotzdem „indeterminate“ — der Smoke-Test belegt die Route per count_tokens. */
      models: [OPUS_55],
    };
  }
  return k;
}

function zeigen(j: any) {
  const d = j.agents?.defaults ?? {};
  console.log(JSON.stringify({
    modell: d.model?.primary, abrechnung: String(d.model?.primary ?? '').startsWith('claude-cli/') ? 'abo' : 'api',
    schluessel: j.models?.providers?.anthropic?.apiKey?.id ?? null, baseUrl: j.models?.providers?.anthropic?.baseUrl ?? null,
    werkzeuge: j.tools?.allow?.length ?? 'alle', exec: j.tools?.exec?.security ?? 'Standard',
    gedaechtnis: j.plugins?.slots?.memory ?? 'Standard', skipBootstrap: d.skipBootstrap ?? false,
    compaction: d.compaction?.enabled ?? true, pruning: d.contextPruning?.mode ?? 'Standard', heartbeat: d.heartbeat?.every ?? 'Standard',
    sicherung: fs.existsSync(SICHERUNG),
  }, null, 1));
}

if (import.meta.main) {
  const art = process.argv[2];
  const trocken = process.argv.includes('--trocken');
  const j = JSON.parse(fs.readFileSync(DATEI, 'utf8'));
  if (art === 'zeigen') { zeigen(j); process.exit(0); }
  let neu: any;
  if (art === 'aus') {
    if (!fs.existsSync(SICHERUNG)) { console.error(`Keine Sicherung ${SICHERUNG}`); process.exit(2); }
    neu = JSON.parse(fs.readFileSync(SICHERUNG, 'utf8'));
  } else if (art === 'abo' && !process.argv.includes('--erzwingen')) {
    console.error('abo braucht OpenClaw ≥ 2026.12.12 und Node 24 (Paket 2). Erst danach mit --erzwingen.'); process.exit(2);
  } else if (art === 'an' || art === 'abo') {
    const schluessel = envHat('HD_ANTHROPIC_API_KEY') ? 'HD_ANTHROPIC_API_KEY' : 'ANTHROPIC_API_KEY';
    if (art === 'an' && schluessel !== 'HD_ANTHROPIC_API_KEY') console.log('Hinweis: HD_ANTHROPIC_API_KEY fehlt — vorerst Plugin-Schlüssel ANTHROPIC_API_KEY');
    neu = anwenden(j, art, schluessel);
  } else { console.error('Aufruf: an | abo | aus | zeigen [--trocken]'); process.exit(2); }
  zeigen(neu);
  if (trocken) process.exit(0);
  if (!fs.existsSync(SICHERUNG)) fs.copyFileSync(DATEI, SICHERUNG);
  const zwischen = `${DATEI}.tmp-hd`;
  fs.writeFileSync(zwischen, JSON.stringify(neu, null, 2) + '\n', { mode: 0o600 });
  fs.copyFileSync(DATEI, `${DATEI}.bak-hd-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  fs.renameSync(zwischen, DATEI);
  if (!process.argv.includes('--ohne-neustart')) execFileSync('systemctl', ['--user', 'restart', 'openclaw-gateway'], { stdio: 'inherit' });
  console.log(`${art}: geschrieben${process.argv.includes('--ohne-neustart') ? '' : ', Gateway neu gestartet'}`);
}
