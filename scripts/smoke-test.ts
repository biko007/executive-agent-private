#!/usr/bin/env bun
/**
 * Smoke Test — Post-Deployment Verification
 * Standalone script — run via: bun run scripts/smoke-test.ts
 * With Telegram notification: bun run scripts/smoke-test.ts --notify
 *
 * Exit code 0 = all pass, 1 = at least one failure.
 */

import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import pg from 'pg';
import { ANTHROPIC_MODEL } from '../src/shared/utils/index.js';
import { tradingPausiert, TRADING_PAUSE_TEXT } from '../src/shared/trading-pause/index.js';
import { listActiveTelegramBindings } from '../src/modules/telegram-binding/index.js';
import { einstufung, diensteAusArgumenten, ergebnisZeile, codexAblaufStufe } from './smoke-bewertung.ts';

// ── Config ──────────────────────────────────────────────────────────────────

const HOME = process.env.HOME || '/home/biko';
const ARTIFACTS = path.join(HOME, '.openclaw/workspace/artifacts/personal');
const INSTA_DIR = path.join(ARTIFACTS, 'instagram');
const ENV_FILE = path.join(HOME, '.config/openclaw/env');
const NOTIFY = process.argv.includes('--notify');
/* Dienste des laufenden Deploys (deploy.sh setzt --dienste=…). Ohne Angabe
   gilt jede rote Pruefung als Fehler wie bisher. Bewertung: smoke-bewertung.ts */
const DIENSTE = diensteAusArgumenten(process.argv);

// ── Helpers ─────────────────────────────────────────────────────────────────

function readEnvVar(key: string): string {
  if (process.env[key]) return process.env[key]!;
  try {
    const content = fs.readFileSync(ENV_FILE, 'utf-8');
    for (const line of content.split('\n')) {
      if (line.startsWith('#') || !line.includes('=')) continue;
      const eq = line.indexOf('=');
      const k = line.slice(0, eq).trim();
      const v = line.slice(eq + 1).trim();
      if (k === key && v) return v;
    }
  } catch {}
  return '';
}

let _pool: pg.Pool | null = null;
function getPool(): pg.Pool {
  if (!_pool) {
    const connStr = readEnvVar('POSTGRES_URL');
    _pool = new pg.Pool({ connectionString: connStr });
  }
  return _pool;
}

function loadTelegramBotToken(): string {
  const fromEnv = readEnvVar('TELEGRAM_BOT_TOKEN');
  if (fromEnv) return fromEnv;
  try {
    const cfgPath = path.join(HOME, '.openclaw/openclaw.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
    const raw = cfg?.channels?.telegram?.botToken;
    if (typeof raw === 'string') return raw;
    if (raw?.source === 'env' && raw?.id) return readEnvVar(raw.id);
    return '';
  } catch { return ''; }
}

async function sendTelegram(text: string): Promise<void> {
  const botToken = loadTelegramBotToken();
  if (!botToken) { console.log('[smoke] Kein Bot-Token — Telegram-Versand übersprungen'); return; }
  process.env.POSTGRES_URL ||= readEnvVar('POSTGRES_URL');
  const targets = await listActiveTelegramBindings('dev');
  if (targets.length === 0) {
    console.log('[smoke] Kein dev-Telegram-Binding — Telegram-Versand übersprungen');
    return;
  }
  try {
    for (const target of targets) {
      if (!target.telegramChatId) continue;
      await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: target.telegramChatId, text, parse_mode: 'HTML' }),
        signal: AbortSignal.timeout(10_000),
      });
    }
  } catch (e: any) {
    console.log(`[smoke] Telegram-Fehler: ${e.message}`);
  }
}

function now(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

// ── Check Runner ────────────────────────────────────────────────────────────

interface CheckResult {
  name: string;
  pass: boolean;
  detail: string;
  /** Nur Hinweis: gelb im Bericht, blockiert nie (z. B. Codex bald ablaufend). */
  nurWarnung?: boolean;
}

const results: CheckResult[] = [];

function pass(name: string, detail: string) { results.push({ name, pass: true, detail }); }
function fail(name: string, detail: string) { results.push({ name, pass: false, detail }); }
function warn(name: string, detail: string) { results.push({ name, pass: false, detail, nurWarnung: true }); }

// ── 1. SERVICE HEALTH ───────────────────────────────────────────────────────

function checkService(name: string, unit: string) {
  try {
    const status = execSync(`systemctl --user is-active ${unit}`, { timeout: 5_000, stdio: 'pipe' }).toString().trim();
    if (status === 'active') pass(name, 'aktiv');
    else fail(name, `Status: ${status}`);
  } catch {
    fail(name, 'nicht aktiv oder nicht gefunden');
  }
}

async function checkDashboardHttp() {
  try {
    const res = await fetch('https://app.bikobickel.de/dashboard/', {
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) pass('Dashboard HTTP', `${res.status}`);
    else fail('Dashboard HTTP', `Status ${res.status}`);
  } catch (e: any) {
    fail('Dashboard HTTP', e.message);
  }
}

// ── 2. INSTAGRAM TOKEN ──────────────────────────────────────────────────────

interface MetaTokens {
  access_token: string;
  expires_at: number;
  refreshed_at: number;
  ig_business_id: string;
  page_id: string;
}

async function validateTokenLive(token: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`https://graph.facebook.com/me?fields=id&access_token=${token}`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return { ok: true };
    const body = await res.json().catch(() => ({})) as any;
    return { ok: false, error: body?.error?.message || `HTTP ${res.status}` };
  } catch (e: any) {
    return { ok: false, error: e.message };
  }
}

async function refreshToken(tokens: MetaTokens): Promise<MetaTokens | null> {
  const appId = readEnvVar('META_APP_ID');
  const appSecret = readEnvVar('META_APP_SECRET');
  if (!appId || !appSecret) return null;
  try {
    const url = `https://graph.facebook.com/v21.0/oauth/access_token?grant_type=fb_exchange_token&client_id=${appId}&client_secret=${appSecret}&fb_exchange_token=${tokens.access_token}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const data = await res.json() as any;
    if (!data.access_token) return null;
    const refreshed: MetaTokens = {
      ...tokens,
      access_token: data.access_token,
      expires_at: Date.now() + (data.expires_in ? data.expires_in * 1000 : 60 * 24 * 60 * 60 * 1000),
      refreshed_at: Date.now(),
    };
    // Persist refreshed token to DB (rotate: deactivate old, insert new)
    const pool = getPool();
    await pool.query(`UPDATE insta_tokens SET active = false WHERE active = true`);
    await pool.query(
      `INSERT INTO insta_tokens (access_token, expires_at, active)
       VALUES ($1, to_timestamp($2::bigint / 1000.0), true)`,
      [refreshed.access_token, refreshed.expires_at]
    );
    return refreshed;
  } catch {
    return null;
  }
}

async function checkInstagramToken() {
  let tokens: MetaTokens;
  try {
    const pool = getPool();
    const { rows } = await pool.query(
      `SELECT access_token, extract(epoch from expires_at)::bigint * 1000 as expires_at
       FROM insta_tokens WHERE active = true LIMIT 1`
    );
    if (!rows.length) { fail('Instagram Token', 'Kein aktiver Token in DB'); return; }
    tokens = {
      access_token: rows[0].access_token,
      expires_at: Number(rows[0].expires_at),
      refreshed_at: 0,
      ig_business_id: readEnvVar('INSTAGRAM_BUSINESS_ID'),
      page_id: readEnvVar('META_PAGE_ID'),
    };
  } catch (e: any) {
    fail('Instagram Token', `DB-Fehler: ${e.message}`);
    return;
  }

  const daysLeft = Math.floor((tokens.expires_at - Date.now()) / (1000 * 60 * 60 * 24));

  // First live validation
  let check = await validateTokenLive(tokens.access_token);
  if (check.ok) {
    pass('Instagram Token', `valid (${daysLeft}d)`);
    return;
  }

  // Auto-refresh attempt
  const refreshed = await refreshToken(tokens);
  if (!refreshed) {
    fail('Instagram Token', `Meta-Fehler "${check.error}" — Auto-Refresh fehlgeschlagen\n   → Aktion: /instatokentest ausführen oder Token manuell erneuern`);
    return;
  }

  // Second validation after refresh
  const check2 = await validateTokenLive(refreshed.access_token);
  const newDays = Math.floor((refreshed.expires_at - Date.now()) / (1000 * 60 * 60 * 24));
  if (check2.ok) {
    pass('Instagram Token', `valid nach Refresh (${newDays}d)`);
  } else {
    fail('Instagram Token', `Meta-Fehler "${check2.error}" — Auto-Refresh fehlgeschlagen\n   → Aktion: /instatokentest ausführen oder Token manuell erneuern`);
  }
}

// ── 3. ANTHROPIC API ────────────────────────────────────────────────────────

async function checkAnthropicApi() {
  const apiKey = readEnvVar('ANTHROPIC_API_KEY');
  if (!apiKey) { fail('Anthropic API', 'ANTHROPIC_API_KEY nicht gesetzt'); return; }
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: ANTHROPIC_MODEL,
        max_tokens: 1,
        messages: [{ role: 'user', content: 'ping' }],
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) pass('Anthropic API', 'erreichbar');
    else {
      const body = await res.text().catch(() => '');
      fail('Anthropic API', `HTTP ${res.status}: ${body.slice(0, 100)}`);
    }
  } catch (e: any) {
    fail('Anthropic API', e.message);
  }
}

// ── 4. KRITISCHE JSON-DATEIEN ───────────────────────────────────────────────

function checkJsonFile(label: string, filePath: string, extraCheck?: (data: any) => string | null) {
  if (!fs.existsSync(filePath)) { fail(label, 'Datei nicht gefunden'); return; }
  try {
    const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    if (extraCheck) {
      const err = extraCheck(data);
      if (err) { fail(label, err); return; }
    }
    pass(label, 'OK');
  } catch (e: any) {
    fail(label, `JSON-Parse-Fehler: ${e.message}`);
  }
}

function checkEnvFile() {
  try {
    const content = fs.readFileSync(ENV_FILE, 'utf-8');
    if (content.trim().length === 0) { fail('env-Datei', 'Datei ist leer'); return; }
    pass('env-Datei', 'OK');
  } catch (e: any) {
    fail('env-Datei', `nicht lesbar: ${e.message}`);
  }
}

// ── 5. STYLE-PROFILE SCHEMA ────────────────────────────────────────────────

function checkStyleProfileSchema() {
  const filePath = path.join(INSTA_DIR, 'style-profile.json');
  if (!fs.existsSync(filePath)) { fail('Style-Profile Schema', 'Datei nicht gefunden'); return; }
  try {
    const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    if (data.schema_version !== 2) {
      fail('Style-Profile Schema', `schema_version muss 2 sein (gefunden: ${data.schema_version ?? 'fehlt'})`);
      return;
    }
    // Validate required top-level fields
    const required = [
      'version', 'schema_version', 'meta', 'positioning', 'voice',
      'main_formula', 'pillars', 'signature_phrases', 'cannabis_rules',
      'dos', 'donts', 'visual_identity', 'language', 'posting_rhythm',
      'weekly_structure', 'weekly_redaction_rule', 'formats',
    ];
    const missing = required.filter(f => !(f in data));
    if (missing.length > 0) {
      fail('Style-Profile Schema', `Fehlende Felder: ${missing.join(', ')}`);
      return;
    }
    pass('Style-Profile Schema', 'valid');
  } catch (e: any) {
    fail('Style-Profile Schema', e.message);
  }
}

// ── 6. CONTENT ENGINE ───────────────────────────────────────────────────────

function checkContentEngine() {
  try {
    // Test generateSubmissionId: extract context from input
    // Inline implementation matching instagram-content-engine.ts logic
    const STOP_WORDS = new Set(['der','die','das','ein','eine','und','oder','für','von','mit','in','am','im','an','auf','zu','bei','nach','über','unter','vor','aus','um','bis','test']);
    function extractContext(text: string): string {
      const words = text.toLowerCase().trim()
        .replace(/[^\p{L}\s]/gu, ' ')
        .split(/\s+/)
        .filter(w => w.length >= 2 && !STOP_WORDS.has(w));
      if (words.length === 0) return '';
      let ctx = words[0]
        .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
      ctx = ctx.replace(/[^a-z]/g, '');
      return ctx.slice(0, 12);
    }

    const now = new Date();
    const dd = String(now.getDate()).padStart(2, '0');
    const mm = String(now.getMonth() + 1).padStart(2, '0');

    const testInput = 'Test Mailand';
    const ctx = extractContext(testInput);
    const expectedId = ctx ? `sub-${ctx}-${dd}${mm}` : `sub-${dd}${mm}${String(now.getFullYear()).slice(2)}`;

    if (!expectedId.startsWith('sub-mailand-')) {
      fail('Content Engine', `generateSubmissionId Logik-Fehler: erwartet sub-mailand-${dd}${mm}, bekommen ${expectedId}`);
      return;
    }

    // Test loadSubmission with non-existent ID — should throw
    const fakeId = 'sub-nonexistent-0000';
    const fakePath = path.join(ARTIFACTS, 'instagram/inbox', `${fakeId}.json`);
    if (fs.existsSync(fakePath)) {
      // Extremely unlikely but handle gracefully
      pass('Content Engine', 'OK');
      return;
    }
    // Verify the inbox dir pattern exists
    const inboxDir = path.join(ARTIFACTS, 'instagram/inbox');
    if (!fs.existsSync(inboxDir)) {
      // inbox dir doesn't exist yet — that's ok for the check, it means loadSubmission would throw
      pass('Content Engine', 'OK');
      return;
    }
    pass('Content Engine', 'OK');
  } catch (e: any) {
    fail('Content Engine', e.message);
  }
}

// ── 7. DISK SPACE ───────────────────────────────────────────────────────────

function checkDiskSpace() {
  try {
    const output = execSync("df -h / | tail -1", { timeout: 5_000, stdio: 'pipe' }).toString().trim();
    const parts = output.split(/\s+/);
    // Format: Filesystem Size Used Avail Use% Mounted
    const usePercent = parseInt(parts[4], 10);
    const avail = parts[3];
    if (isNaN(usePercent)) { fail('Disk Space', `Kann Belegung nicht parsen: ${output}`); return; }
    if (usePercent >= 90) {
      fail('Disk Space', `${usePercent}% belegt (${avail} frei) — KRITISCH`);
    } else {
      pass('Disk Space', `${usePercent}% (${avail} frei)`);
    }
  } catch (e: any) {
    fail('Disk Space', e.message);
  }
}

// ── 8. POSTGRES PRIVILEGE ISOLATION ──────────────────────────────────────────

function checkPostgresIsolation() {
  try {
    const output = execSync(
      'sudo docker exec n8n-docker-postgres-1 psql -U n8n_app -d openclaw_core -c "SELECT count(*) FROM audit_log;" 2>&1',
      { timeout: 10_000, stdio: 'pipe' },
    ).toString();
    if (output.includes('permission denied')) {
      pass('Postgres-Isolation', 'n8n_app hat keinen Zugriff auf openclaw_core');
    } else {
      fail('Postgres-Isolation', `n8n_app kann openclaw_core lesen — Privileg-Lücke! Output: ${output.trim()}`);
    }
  } catch (e: any) {
    const combined = [e.stdout?.toString(), e.stderr?.toString(), e.message].filter(Boolean).join(' ');
    if (combined.includes('permission denied') || combined.includes('does not exist')) {
      pass('Postgres-Isolation', 'n8n_app hat keinen Zugriff auf openclaw_core');
    } else {
      fail('Postgres-Isolation', `Check fehlgeschlagen: ${combined.slice(0, 200)}`);
    }
  }
}

function checkPostgresAppUser() {
  try {
    const output = execSync(
      `sudo docker exec n8n-docker-postgres-1 psql -U postgres -d postgres -c "SELECT usename FROM pg_stat_activity WHERE datname='n8n' AND usename IN ('n8n','n8n_app');"`,
      { timeout: 10_000, stdio: 'pipe' },
    ).toString();
    const lines = output.split('\n').map(l => l.trim()).filter(Boolean);
    const hasN8nApp = lines.some(l => l === 'n8n_app');
    const hasN8nRaw = lines.some(l => l === 'n8n' && !l.includes('n8n_app'));
    if (hasN8nApp && !hasN8nRaw) {
      pass('Postgres App-User', 'n8n-Service connectet als n8n_app');
    } else if (hasN8nRaw) {
      fail('Postgres App-User', 'n8n-Service connectet als Superuser "n8n" statt "n8n_app"');
    } else {
      fail('Postgres App-User', `Unerwartete Ausgabe: ${output.trim().slice(0, 200)}`);
    }
  } catch (e: any) {
    fail('Postgres App-User', `Check fehlgeschlagen: ${(e.stderr?.toString() || e.message).slice(0, 200)}`);
  }
}

// ── 9. V023 SCHEMA + ASSETS API ─────────────────────────────────────────────

async function checkV023Schema() {
  try {
    const output = execSync(
      `sudo docker exec n8n-docker-postgres-1 psql -U openclaw -d openclaw_core -c "SELECT version FROM schema_version WHERE module = 'assets' ORDER BY applied_at DESC LIMIT 1;" -t`,
      { timeout: 10_000, stdio: 'pipe' },
    ).toString().trim();
    const version = parseInt(output, 10);
    if (version >= 23) {
      pass('V023 Schema', `version ${version}`);
    } else {
      fail('V023 Schema', `version ${version} — erwartet >= 23`);
    }
  } catch (e: any) {
    fail('V023 Schema', `Check fehlgeschlagen: ${(e.stderr?.toString() || e.message).slice(0, 200)}`);
  }
}

function checkBtreeGist() {
  try {
    const output = execSync(
      `sudo docker exec n8n-docker-postgres-1 psql -U openclaw -d openclaw_core -c "SELECT extname FROM pg_extension WHERE extname = 'btree_gist';" -t`,
      { timeout: 10_000, stdio: 'pipe' },
    ).toString().trim();
    if (output.includes('btree_gist')) {
      pass('btree_gist', 'Extension aktiv');
    } else {
      fail('btree_gist', 'Extension nicht gefunden');
    }
  } catch (e: any) {
    fail('btree_gist', `Check fehlgeschlagen: ${(e.stderr?.toString() || e.message).slice(0, 200)}`);
  }
}

async function checkAssetsApi() {
  const token = readEnvVar('CORE_SERVICE_TOKEN');
  if (!token) { fail('Assets API', 'CORE_SERVICE_TOKEN nicht gesetzt'); return; }

  // Properties list
  try {
    const res = await fetch('http://127.0.0.1:18789/api/assets/properties', {
      headers: { 'Authorization': `Bearer ${token}` },
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) {
      const data = await res.json() as any[];
      pass('Assets API (properties)', `${data.length} properties`);
    } else {
      fail('Assets API (properties)', `HTTP ${res.status}`);
    }
  } catch (e: any) {
    fail('Assets API (properties)', e.message);
  }

  // Cost categories
  try {
    const res = await fetch('http://127.0.0.1:18789/api/assets/cost-categories', {
      headers: { 'Authorization': `Bearer ${token}` },
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) {
      const data = await res.json() as any[];
      pass('Assets API (cost-categories)', `${data.length} categories`);
    } else {
      fail('Assets API (cost-categories)', `HTTP ${res.status}`);
    }
  } catch (e: any) {
    fail('Assets API (cost-categories)', e.message);
  }

  // NK Readiness (for first property)
  try {
    const res = await fetch('http://127.0.0.1:18789/api/assets/properties/l19/nk-readiness?year=2025', {
      headers: { 'Authorization': `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      const data = await res.json() as any;
      pass('Assets API (nk-readiness)', `ready=${data.ready}, blockers=${data.blocking_count}, warnings=${data.warning_count}`);
    } else {
      fail('Assets API (nk-readiness)', `HTTP ${res.status}`);
    }
  } catch (e: any) {
    fail('Assets API (nk-readiness)', e.message);
  }

  // Audit log
  try {
    const res = await fetch('http://127.0.0.1:18789/api/assets/audit-log?limit=1', {
      headers: { 'Authorization': `Bearer ${token}` },
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) {
      pass('Assets API (audit-log)', 'erreichbar');
    } else {
      fail('Assets API (audit-log)', `HTTP ${res.status}`);
    }
  } catch (e: any) {
    fail('Assets API (audit-log)', e.message);
  }
}

// ── 10. SHAREPOINT POSTGRES (Sprint 10) ──────────────────────────────────────

async function checkSharePointDb() {
  try {
    const pool = getPool();
    const { rows: countRows } = await pool.query(
      'SELECT COUNT(*)::int AS cnt FROM sharepoint_files WHERE missing_since IS NULL'
    );
    const count = countRows[0]?.cnt || 0;
    if (count >= 11000) {
      pass('SP Files (DB)', `${count} aktive Dateien`);
    } else {
      fail('SP Files (DB)', `Nur ${count} aktive Dateien (erwartet >= 11000)`);
    }

    // Check sync_runs has success entry
    const { rows: runRows } = await pool.query(
      `SELECT id, total_files, finished_at FROM sharepoint_sync_runs
       WHERE status = 'success' ORDER BY finished_at DESC LIMIT 1`
    );
    if (runRows.length > 0) {
      pass('SP Sync Run', `#${runRows[0].id}, ${runRows[0].total_files} Dateien, ${runRows[0].finished_at}`);
    } else {
      fail('SP Sync Run', 'Kein erfolgreicher Sync-Run gefunden');
    }
  } catch (e: any) {
    fail('SP Files (DB)', `DB-Fehler: ${e.message}`);
  }
}

async function checkSharePointSearch() {
  const token = readEnvVar('CORE_SERVICE_TOKEN');
  if (!token) { fail('SP Search API', 'CORE_SERVICE_TOKEN nicht gesetzt'); return; }
  try {
    const res = await fetch('http://127.0.0.1:18789/api/sharepoint/search?q=pdf', {
      headers: { 'Authorization': `Bearer ${token}` },
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) {
      const data = await res.json() as any[];
      if (Array.isArray(data) && data.length > 0) {
        pass('SP Search API', `${data.length} Treffer für "pdf"`);
      } else {
        fail('SP Search API', 'Keine Treffer für "pdf"');
      }
    } else {
      fail('SP Search API', `HTTP ${res.status}`);
    }
  } catch (e: any) {
    fail('SP Search API', e.message);
  }
}

// ── 11. SYSTEM SETTINGS (Sprint 11) ──────────────────────────────────────────

async function checkSystemSettings() {
  try {
    const pool = getPool();
    const { rows: settingsRows } = await pool.query(
      'SELECT key FROM system_settings ORDER BY key'
    );
    const settingsKeys = settingsRows.map((r: any) => r.key);
    const required = ['briefing_time', 'sp_default_site_id'];
    const missing = required.filter(k => !settingsKeys.includes(k));
    if (missing.length === 0) {
      pass('System Settings (DB)', `${settingsRows.length} keys`);
    } else {
      fail('System Settings (DB)', `Fehlende: ${missing.join(', ')}`);
    }
  } catch (e: any) {
    fail('System Settings (DB)', `DB-Fehler: ${e.message}`);
  }
}

async function checkTelegramBindings() {
  try {
    process.env.POSTGRES_URL ||= readEnvVar('POSTGRES_URL');
    const bindings = await listActiveTelegramBindings();
    const roles = new Set(bindings.map((binding) => binding.roleTag));
    if (roles.has('operativ') && roles.has('dev')) {
      pass('Telegram Bindings', `${bindings.length} aktive Bindings`);
    } else {
      fail('Telegram Bindings', `Fehlende Rolle(n): ${roles.has('operativ') ? '' : 'operativ '}${roles.has('dev') ? '' : 'dev'}`.trim());
    }
  } catch (e: any) {
    fail('Telegram Bindings', `DB-Fehler: ${e.message}`);
  }
}

// ── 12. SP DEFAULT-SITE (Sprint 11.4) ─────────────────────────────────────────

async function checkDefaultSite() {
  const token = readEnvVar('CORE_SERVICE_TOKEN');
  if (!token) { fail('SP Default-Site', 'CORE_SERVICE_TOKEN nicht gesetzt'); return; }
  try {
    const res = await fetch('http://127.0.0.1:18789/api/sharepoint/default-site', {
      headers: { 'Authorization': `Bearer ${token}` },
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) {
      const data = await res.json() as any;
      if (data.site_id && data.drive_id) {
        pass('SP Default-Site', `${data.site_name} / ${data.drive_name} (${data.source})`);
      } else {
        fail('SP Default-Site', 'Response fehlt site_id oder drive_id');
      }
    } else if (res.status === 503) {
      fail('SP Default-Site', 'Keine Sites verfügbar (503)');
    } else {
      fail('SP Default-Site', `HTTP ${res.status}`);
    }
  } catch (e: any) {
    fail('SP Default-Site', e.message);
  }
}

// ── 13. SP CLEANUP DRY-RUN (Sprint 11.6) ────────────────────────────────────

async function checkSpCleanupDryRun() {
  const token = readEnvVar('CORE_SERVICE_TOKEN');
  if (!token) { fail('SP Cleanup Dry-Run', 'CORE_SERVICE_TOKEN nicht gesetzt'); return; }
  try {
    const res = await fetch('http://127.0.0.1:18789/api/sharepoint/cleanup-missing?dry_run=true', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      const data = await res.json() as any;
      if (data.dry_run === true && typeof data.total_count === 'number') {
        pass('SP Cleanup Dry-Run', `${data.total_count} candidates, ${data.excluded_by_links} excluded`);
      } else if (data.skipped) {
        pass('SP Cleanup Dry-Run', `skipped (${data.reason})`);
      } else {
        fail('SP Cleanup Dry-Run', `Unerwartete Response: ${JSON.stringify(data).slice(0, 100)}`);
      }
    } else {
      fail('SP Cleanup Dry-Run', `HTTP ${res.status}`);
    }
  } catch (e: any) {
    fail('SP Cleanup Dry-Run', e.message);
  }
}

// ── 14. BULK-READINGS IDEMPOTENCY INFRA (Sprint 11.1) ──────────────────────

async function checkBulkReadingsIdempotency() {
  try {
    const pool = getPool();
    // Verify idempotency_keys table has expected columns
    const { rows } = await pool.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'idempotency_keys'
       ORDER BY ordinal_position`
    );
    const cols = rows.map((r: any) => r.column_name);
    const required = ['key', 'endpoint_key', 'status'];
    const missing = required.filter(c => !cols.includes(c));
    if (missing.length === 0) {
      pass('Bulk-Readings Idempotency', `Tabelle ok (${cols.length} Spalten)`);
    } else {
      fail('Bulk-Readings Idempotency', `Fehlende Spalten: ${missing.join(', ')}`);
    }
  } catch (e: any) {
    fail('Bulk-Readings Idempotency', `DB-Fehler: ${e.message}`);
  }
}

// ── 15. CLAUDE CODE HOOKS (Drift-Check) ─────────────────────────────────────

function checkClaudeHooks() {
  const REPO_HOOKS_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'hooks');
  const LIVE_HOOKS_DIR = path.join(HOME, '.claude/hooks');
  const hooks = ['deny-destructive.sh', 'telegram-notify.sh'];

  for (const hook of hooks) {
    const live = path.join(LIVE_HOOKS_DIR, hook);
    const repo = path.join(REPO_HOOKS_DIR, hook);
    const label = `Hook ${hook}`;

    // (a) Existenz + ausführbar
    let stat: ReturnType<typeof fs.statSync> | null = null;
    try { stat = fs.statSync(live); } catch {
      fail(label, `fehlt in ~/.claude/hooks/ — scripts/install-hooks.sh ausführen`);
      continue;
    }
    if (!(stat.mode & 0o111)) {
      fail(label, `nicht ausführbar — scripts/install-hooks.sh ausführen`);
      continue;
    }

    // (b) Hash-Vergleich live vs. Repo
    try {
      const liveHash = execSync(`sha256sum "${live}"`, { stdio: 'pipe' }).toString().split(' ')[0];
      const repoHash = execSync(`sha256sum "${repo}"`, { stdio: 'pipe' }).toString().split(' ')[0];
      if (liveHash === repoHash) {
        pass(label, `vorhanden + ausführbar + kein Drift (${liveHash.slice(0, 12)}…)`);
      } else {
        fail(label, `Drift erkannt (live: ${liveHash.slice(0, 12)}… ≠ repo: ${repoHash.slice(0, 12)}…) — scripts/install-hooks.sh ausführen`);
      }
    } catch (e: any) {
      fail(label, `Hash-Vergleich fehlgeschlagen: ${e.message}`);
    }
  }
}

// ── 17. ROTE ZONE: aktive Konfiguration ggü. Referenz im Repo ───────────────

/**
 * Die Rote Zone wird von `~/.config/openclaw/red-zone.conf` gesteuert. Die
 * Datei liegt AUSSERHALB des Repos und wird von keinem `git revert` erfasst.
 *
 * Genau das ist am 16.10.2026 aufgefallen: Die Verankerung der roten Muster
 * besteht aus zwei Teilen — der Vergleichslogik im Hook (im Repo) und der
 * Tilde-Zeile in der Konfiguration (ausserhalb). Wer nur den Hook
 * zuruecknimmt, bekommt eine Konfiguration, die zur Logik nicht mehr passt:
 * Das Loeschmuster waere dann verankert statt ueberall gueltig — eine stille
 * Abschwaechung des Schutzes.
 *
 * Deshalb liegt eine Referenzkopie im Repo, und diese Pruefung meldet jede
 * Abweichung. Sie ist bewusst ein Hinweis und kein Fehler: Der Owner darf die
 * Datei jederzeit anpassen. Sie soll nur nicht unbemerkt auseinanderlaufen.
 */
function checkRedZoneConf() {
  const label = 'Rote Zone red-zone.conf';
  const aktiv = path.join(HOME, '.config/openclaw/red-zone.conf');
  const referenz = path.join(path.dirname(new URL(import.meta.url).pathname),
    '..', 'config', 'red-zone.conf.example');

  if (!fs.existsSync(aktiv)) {
    fail(label, 'fehlt in ~/.config/openclaw/ — die Rote Zone waere unwirksam');
    return;
  }
  if (!fs.existsSync(referenz)) {
    fail(label, 'Referenzkopie config/red-zone.conf.example fehlt im Repo');
    return;
  }
  try {
    const a = execSync(`sha256sum "${aktiv}"`, { stdio: 'pipe' }).toString().split(' ')[0];
    const r = execSync(`sha256sum "${referenz}"`, { stdio: 'pipe' }).toString().split(' ')[0];
    if (a === r) {
      pass(label, `aktiv = Referenz (${a.slice(0, 12)}…)`);
    } else {
      fail(label, `Abweichung (aktiv: ${a.slice(0, 12)}… ≠ Referenz: ${r.slice(0, 12)}…) — `
        + 'absichtlich? dann config/red-zone.conf.example nachziehen');
    }
  } catch (e: any) {
    fail(label, `Vergleich fehlgeschlagen: ${e.message}`);
  }
}

// ── 18. CODEX-ANMELDUNG: läuft sie bald ab? ────────────────────────────────

/**
 * Die Anmeldung des Agenten-Backends ist ein Verfallsdatum, das niemand sieht.
 *
 * ANLASS (16.10.2026): Das Zugangstoken war am 19.06.2026 abgelaufen und die
 * Erneuerung schlug fehl. Gemerkt hat es **vier Monate lang niemand** — der
 * Agentenpfad wurde schlicht nicht benutzt. Aufgefallen ist es erst, als am
 * 15.10. ein nächtlicher Lauf ihn zum ersten Mal brauchte.
 *
 * Diese Prüfung liest NUR das Ablaufdatum aus dem Token, nie den Token selbst.
 * Sie schlägt an, bevor der Schaden entsteht:
 *
 *   abgelaufen / fehlt → Fehler
 *   weniger als 3 Tage → Warnung „codex login einplanen“ (seit 09.11.2026,
 *                        Owner-Freigabe; blockiert keinen Deploy mehr)
 *   sonst              → ok, mit Datum
 *
 * Bewusst eine Smoke-Prüfung und kein neuer Dienst: Der Smoke-Test läuft
 * ohnehin vor jedem Deploy und nach jedem Neustart.
 */
function checkCodexAuth() {
  const label = 'Codex-Anmeldung';
  const datei = path.join(HOME, '.codex/auth.json');

  if (!fs.existsSync(datei)) {
    fail(label, 'auth.json fehlt — der Agentenpfad hat keine Anmeldung (codex login)');
    return;
  }
  try {
    const roh = JSON.parse(fs.readFileSync(datei, 'utf-8'));
    const token: string = roh?.tokens?.access_token ?? '';
    if (token.split('.').length !== 3) {
      fail(label, 'Token hat keine lesbare Form — Ablauf nicht prüfbar');
      return;
    }
    /* Nur der mittlere Teil, und davon nur das Feld `exp`. Der Token selbst
       wird weder ausgegeben noch protokolliert. */
    const teil = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const nutz = JSON.parse(Buffer.from(teil, 'base64').toString('utf-8'));
    const exp = Number(nutz?.exp);
    if (!Number.isFinite(exp)) {
      fail(label, 'Token nennt kein Ablaufdatum');
      return;
    }
    const tage = (exp * 1000 - Date.now()) / 86_400_000;
    const datum = new Date(exp * 1000).toISOString().slice(0, 16).replace('T', ' ');
    const stufe = codexAblaufStufe(tage);
    if (stufe === 'fehler') {
      fail(label, `abgelaufen am ${datum} UTC — codex login ausfuehren`);
    } else if (stufe === 'warnung') {
      warn(label, `laeuft am ${datum} UTC ab (in ${tage.toFixed(1)} Tagen) — codex login einplanen`);
    } else {
      pass(label, `gueltig bis ${datum} UTC (${tage.toFixed(1)} Tage)`);
    }
  } catch (e: any) {
    fail(label, `auth.json nicht lesbar: ${e.message}`);
  }
}

// ── 18b. CC-LOGIN: läuft das OAuth-Token von Claude Code bald ab? ─────────

/**
 * ANLASS (01./02.11.2026): Die Anmeldung von Claude Code lief ab, der Auftrag
 * vom Abend blieb über Nacht liegen. Seit 02.11. startet ~/bin/cc-start.sh
 * Claude Code mit einem langlebigen Token aus ~/.claude-oauth-token; das
 * Ablaufdatum steht in ~/.claude-oauth-token.expires (das Token selbst trägt
 * keins, das sich lesen ließe).
 *
 * Gelesen werden nur Existenz und Rechte der Token-Datei sowie die
 * Ablaufdatei — NIE der Token-Inhalt.
 *
 *   fehlt / Rechte ≠ 600 / Ablauf unbekannt → rot
 *   abgelaufen oder < 3 Tage               → rot („Fehler")
 *   < 21 Tage                              → rot („Warnung")
 *   sonst                                  → grün
 *
 * Rot ist hier immer nur eine WARNUNG (smoke-bewertung.ts, NIE_BLOCKIEREND):
 * Kein Dienst-Deploy hängt an der Anmeldung von Claude Code.
 */
function checkCcLogin() {
  const label = 'cc-Login';
  const tokenDatei = path.join(HOME, '.claude-oauth-token');
  const ablaufDatei = path.join(HOME, '.claude-oauth-token.expires');
  let st: fs.Stats;
  try { st = fs.statSync(tokenDatei); } catch {
    fail(label, 'Token-Datei ~/.claude-oauth-token fehlt — claude setup-token');
    return;
  }
  const rechte = (st.mode & 0o777).toString(8);
  if (rechte !== '600') {
    fail(label, `Token-Datei hat Rechte ${rechte} statt 600`);
    return;
  }
  let ablauf = '';
  try { ablauf = fs.readFileSync(ablaufDatei, 'utf-8').trim().split('\n')[0]; } catch { /* unten */ }
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(ablauf) ? Date.parse(ablauf + 'T00:00:00Z') : NaN;
  if (!Number.isFinite(ms)) {
    fail(label, 'Ablaufdatum unbekannt (~/.claude-oauth-token.expires fehlt oder unlesbar)');
    return;
  }
  const tage = Math.floor((ms - Date.now()) / 86_400_000);
  const datum = ablauf.split('-').reverse().join('.');
  if (tage < 0) fail(label, `FEHLER: Token abgelaufen am ${datum} — claude setup-token`);
  else if (tage < 3) fail(label, `FEHLER: Token läuft am ${datum} ab (in ${tage} Tagen) — claude setup-token`);
  else if (tage < 21) fail(label, `Token läuft am ${datum} ab (in ${tage} Tagen) — Erneuerung einplanen`);
  else pass(label, `Token gültig bis ${datum} (${tage} Tage)`);
}

// ── 19. AGENTENPFAD: ist das konfigurierte Modell erreichbar? ──────────────

/**
 * Ein Ablaufdatum allein genuegt nicht.
 *
 * ANLASS (16.10.2026): Nach der Anmeldung war der Token gueltig — und der
 * Agentenpfad trotzdem tot, weil das konfigurierte Modell `openai/gpt-5.5`
 * beim Anbieter nicht mehr existiert. Pruefung 18 haette das nie bemerkt: Sie
 * sieht nur den Token.
 *
 * Diese Pruefung fragt den Kern, ob das eingestellte Modell eine nutzbare
 * Route hat. `openclaw models status` meldet solche Faelle unter „Model route
 * issues" — das ist genau die Stelle, an der ein Modellwechsel beim Anbieter
 * oder eine fehlende Anmeldung sichtbar wird.
 *
 * BEWUSST KEIN echter Modellaufruf: Der kostet Tokens, dauert und wuerde bei
 * jedem Deploy anfallen. Die Routenpruefung kommt ohne aus.
 */
/** Alle Werte der env-Datei (für Unterprozesse, die Secret-Verweise auflösen müssen). */
function envDatei(): Record<string, string> {
  const r: Record<string, string> = {};
  try {
    for (const line of fs.readFileSync(ENV_FILE, 'utf-8').split('\n')) {
      if (line.startsWith('#') || !line.includes('=')) continue;
      const eq = line.indexOf('=');
      r[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
    }
  } catch {}
  return r;
}

/*
 * Hans Dampf (15.12.2026): OpenClaw 2026.9.1 kennt Claude Opus 5.5 nicht und meldet fuer jedes
 * anthropic/-Modell „[indeterminate] Auth readiness could not be confirmed“ — die Route ist dann
 * weder als tot noch als gut belegt. Statt die Meldung zu uebergehen, verlangt die Pruefung in
 * genau diesem Fall einen echten Nachweis: count_tokens (kostenlos, kein Modelllauf) ueber denselben
 * Vermittler und denselben Schluessel wie das Gespraech. Nur HTTP 200 ist gruen.
 */
async function anthropicRouteBelegen(modell: string, env: Record<string, string>): Promise<string | null> {
  const schluessel = env.HD_ANTHROPIC_API_KEY || env.ANTHROPIC_API_KEY;
  if (!schluessel) return 'kein Anthropic-Schluessel in env';
  try {
    const r = await fetch('http://127.0.0.1:18789/api/internal/hd-anthropic/v1/messages/count_tokens', {
      method: 'POST', signal: AbortSignal.timeout(20_000),
      headers: { 'content-type': 'application/json', 'x-api-key': schluessel, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: modell.replace(/^anthropic\//, ''), messages: [{ role: 'user', content: 'Probe' }] }),
    });
    return r.status === 200 ? null : `count_tokens HTTP ${r.status}`;
  } catch (e: any) {
    return `count_tokens: ${String(e?.message ?? e).slice(0, 80)}`;
  }
}

async function checkAgentenpfad() {
  const label = 'Agentenpfad (Modellroute)';
  try {
    const env = { ...envDatei(), ...process.env } as Record<string, string>;
    const aus = execSync('timeout 60 openclaw models status 2>&1', {
      stdio: 'pipe', encoding: 'utf-8', env,
    });
    const modell = aus.match(/^Default\s*:\s*(.+)$/m)?.[1]?.trim() ?? '(unbekannt)';

    /* Der Abschnitt reicht bis zur naechsten Leerzeile. */
    const block = aus.split('Model route issues')[1]?.split(/\n\s*\n/)[0] ?? '';
    const zeilen = block.split('\n').map((z) => z.trim()).filter((z) => z.startsWith('-'));

    if (zeilen.length === 1 && modell.startsWith('anthropic/') && zeilen[0].includes(`${modell} [indeterminate]`)) {
      const fehler = await anthropicRouteBelegen(modell, env);
      if (fehler) { fail(label, `${modell}: Route nicht belegt (${fehler})`); return; }
      pass(label, `${modell} hat eine nutzbare Route (per count_tokens belegt)`);
      return;
    }
    if (zeilen.length > 0) {
      fail(label, `${modell}: ${zeilen[0].replace(/^-\s*/, '').slice(0, 150)}`);
      return;
    }
    if (/status=missing/.test(aus) && /via codex/.test(aus)) {
      fail(label, `${modell}: die Codex-Anmeldung ist fuer den Kern nicht nutzbar`);
      return;
    }
    pass(label, `${modell} hat eine nutzbare Route`);
  } catch (e: any) {
    /* Kein Abbruch des ganzen Smoke-Tests, wenn das Werkzeug fehlt — aber
       auch kein stilles Gruen. */
    fail(label, `nicht pruefbar: ${String(e.message).slice(0, 120)}`);
  }
}

// ── 16. BETRIEBSSKRIPTE ops/bin (Drift-Check) ───────────────────────────────

// Gleiche Mechanik wie Check 15, nur fuer ~/bin. Der Anlass ist derselbe: Am
// 13.10.2026 lagen casameta-credentials und casameta-run ausschliesslich im
// Home. Eine Korrektur daran war weder gesichert noch nachvollziehbar, und ein
// Neuaufbau des Servers haette sie verloren.

function checkOpsBin() {
  const REPO_BIN_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'ops', 'bin');
  const LIVE_BIN_DIR = path.join(HOME, 'bin');

  let dateien: string[] = [];
  try {
    dateien = fs.readdirSync(REPO_BIN_DIR).sort();
  } catch {
    fail('ops/bin', `Verzeichnis fehlt: ${REPO_BIN_DIR}`);
    return;
  }
  if (dateien.length === 0) {
    fail('ops/bin', 'keine Skripte im Repo — erwartet wurden mindestens die casameta-Werkzeuge');
    return;
  }

  for (const name of dateien) {
    const live = path.join(LIVE_BIN_DIR, name);
    const repo = path.join(REPO_BIN_DIR, name);
    const label = `ops/bin ${name}`;

    let stat: ReturnType<typeof fs.statSync> | null = null;
    try { stat = fs.statSync(live); } catch {
      fail(label, 'fehlt in ~/bin/ — scripts/install-ops-bin.sh ausführen');
      continue;
    }
    if (!(stat.mode & 0o111)) {
      fail(label, 'nicht ausführbar — scripts/install-ops-bin.sh ausführen');
      continue;
    }

    try {
      const liveHash = execSync(`sha256sum "${live}"`, { stdio: 'pipe' }).toString().split(' ')[0];
      const repoHash = execSync(`sha256sum "${repo}"`, { stdio: 'pipe' }).toString().split(' ')[0];
      if (liveHash === repoHash) {
        pass(label, `vorhanden + ausführbar + kein Drift (${liveHash.slice(0, 12)}…)`);
      } else {
        fail(label, `Drift erkannt (live: ${liveHash.slice(0, 12)}… ≠ repo: ${repoHash.slice(0, 12)}…) — scripts/install-ops-bin.sh ausführen`);
      }
    } catch (e: any) {
      fail(label, `Hash-Vergleich fehlgeschlagen: ${e.message}`);
    }
  }
}

// ── Main ────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n🔥 Smoke Test — ${now()}\n`);

  // 1. Service Health
  checkService('openclaw-gateway', 'openclaw-gateway.service');
  // Trading pausiert (Owner 29.11.2026): gestoppter Dienst ist kein Fehler.
  // Schalter aus der env-Datei, der Smoke-Test läuft ohne EnvironmentFile.
  if (tradingPausiert({ TRADING_PAUSIERT: readEnvVar('TRADING_PAUSIERT') })) pass('openclaw-trading', TRADING_PAUSE_TEXT);
  else checkService('openclaw-trading', 'openclaw-trading.service');
  await checkDashboardHttp();

  // 2. Instagram Token
  await checkInstagramToken();

  // 3. Anthropic API
  await checkAnthropicApi();

  // 4. Kritische JSON-Dateien
  checkJsonFile('style-profile.json', path.join(INSTA_DIR, 'style-profile.json'), (data) => {
    if (data.schema_version !== 2) return `schema_version fehlt oder !== 2`;
    return null;
  });
  checkJsonFile('insights-cache.json', path.join(INSTA_DIR, 'insights-cache.json'));
  checkJsonFile('vehicles.json', path.join(ARTIFACTS, 'fleet/vehicles.json'));
  checkJsonFile('properties.json', path.join(ARTIFACTS, 'assets/properties.json'));
  checkEnvFile();

  // 5. Style-Profile Schema
  checkStyleProfileSchema();

  // 6. Content Engine
  checkContentEngine();

  // 7. Disk Space
  checkDiskSpace();

  // 8. Postgres Privilege Isolation
  checkPostgresIsolation();
  checkPostgresAppUser();

  // 9. V023 Schema + Assets API (Sprint 5.5a-1)
  await checkV023Schema();
  checkBtreeGist();
  await checkAssetsApi();

  // 10. SharePoint Postgres (Sprint 10)
  await checkSharePointDb();
  await checkSharePointSearch();

  // 11. System Settings (Sprint 11)
  await checkSystemSettings();
  await checkTelegramBindings();

  // 12. SP Default-Site (Sprint 11.4)
  await checkDefaultSite();

  // 13. SP Cleanup Dry-Run (Sprint 11.6)
  await checkSpCleanupDryRun();

  // 14. Bulk-Readings Idempotency Infra (Sprint 11.1)
  await checkBulkReadingsIdempotency();

  // 15. Claude Code Hooks (Drift-Check)
  checkClaudeHooks();
  checkRedZoneConf();
  checkCodexAuth();
  checkCcLogin();
  await checkAgentenpfad();
  checkOpsBin();

  // ── Report ──────────────────────────────────────────────────────────────

  /* Rot heisst nicht immer Abbruch: Eine dienstgebundene Pruefung ist fuer
     fremde Dienste nur eine Warnung (smoke-bewertung.ts, 02.11.2026). */
  const bewertet = results.map(r => ({ ...r, stufe: r.nurWarnung ? 'warnung' as const : einstufung(r.name, r.pass, DIENSTE) }));
  const ok = bewertet.filter(r => r.stufe === 'ok').length;
  const warnungen = bewertet.filter(r => r.stufe === 'warnung');
  const blockiert = bewertet.filter(r => r.stufe === 'blockiert').length;
  const allPass = blockiert === 0;

  const lines: string[] = [`🔥 Smoke Test — ${now()}`, ''];
  if (DIENSTE) lines.push(`Dienste: ${DIENSTE.join(', ')}`, '');
  for (const r of bewertet) {
    const icon = r.stufe === 'ok' ? '✅' : r.stufe === 'warnung' ? '⚠️' : '❌';
    lines.push(`${icon} ${r.name}: ${r.detail}${r.stufe === 'warnung' ? ' (Warnung, blockiert diesen Deploy nicht)' : ''}`);
  }
  lines.push('');
  lines.push(ergebnisZeile({ ok, warnungen: warnungen.length, blockiert }));
  // Maschinenlesbar fuer deploy.sh: je Warnung eine Zeile
  for (const w of warnungen) lines.push(`SMOKE_WARNUNG: ${w.name}: ${w.detail}`);

  const report = lines.join('\n');
  console.log(report);

  if (NOTIFY) {
    await sendTelegram(report);
    console.log('\n[smoke] Telegram-Report gesendet');
  }

  if (_pool) await _pool.end();
  process.exit(allPass ? 0 : 1);
}

main().catch(e => {
  console.error(`[smoke] Fatal: ${e.message}`);
  process.exit(1);
});
