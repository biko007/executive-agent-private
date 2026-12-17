/**
 * hans-dampf/vermittler — Anthropic-Anfragen des Gesprächs über das eigene Plugin (Bauauftrag 15.12.2026).
 *
 * WARUM: Claude Opus 5.5 bindet seine Denkblöcke an genau den Verlauf, in dem sie entstanden.
 * OpenClaw 2026.9.1 ändert im Telegram-Weg Systemvorgabe und Verlauf zwischen zwei Aufrufen;
 * Opus 5.5 lehnt dann ab (400 „bound to a different conversation“, Befund Testbot 15.12.2026).
 * OpenClaw setzt die dafür vorgesehene Einstellung nicht (auch 2026.12.12 nicht). Darum zeigt
 * `models.providers.anthropic.baseUrl` auf diese Route; sie setzt für Opus 5.5
 * `thinking.block_binding.prefix_mismatch_behavior = "drop_block"` (Beta
 * thinking-binding-controls-2026-08-01) und leitet sonst unverändert an api.anthropic.com weiter.
 *
 * Grenzen: nur von 127.0.0.1 ohne Weiterleitungskopf (nginx setzt X-Forwarded-For → abgewiesen),
 * nur POST /v1/messages und /v1/messages/count_tokens. Der API-Schlüssel kommt vom Aufrufer
 * (OpenClaw) und wird weder gespeichert noch protokolliert.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { abrechnungsSperre, vermerkeSperre, vermerkeErfolg } from '../../shared/ki-sperre.js';

export const VERMITTLER_PFAD = '/api/internal/hd-anthropic';
export const BINDUNG_BETA = 'thinking-binding-controls-2026-08-01';
const ZIEL = 'https://api.anthropic.com';
const ERLAUBT = /^\/v1\/messages(\/count_tokens)?$/;

/** Modelle mit Bindung der Denkblöcke an den Verlauf (preserved thinking). */
export const MIT_BINDUNG = /^claude-(opus-5-5|sonnet-5-5|fable-5-[12]|mythos-5-[12])$/;

/** Anfragekörper anpassen; liefert den neuen Körper und ob die Beta nötig ist. */
export function bindungLockern(body: string): { body: string; beta: boolean } {
  let j: any;
  try { j = JSON.parse(body); } catch { return { body, beta: false }; }
  if (!MIT_BINDUNG.test(String(j?.model ?? '')) || !j.thinking || j.thinking.type === 'between_tools') return { body, beta: false };
  j.thinking = { ...j.thinking, block_binding: { prefix_mismatch_behavior: 'drop_block' } };
  return { body: JSON.stringify(j), beta: true };
}

export function betaKopf(vorhanden: string | undefined, beta: boolean): string | undefined {
  if (!beta) return vorhanden;
  const l = String(vorhanden ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!l.includes(BINDUNG_BETA)) l.push(BINDUNG_BETA);
  return l.join(',');
}

export function nurLokal(req: IncomingMessage): boolean {
  const a = String(req.socket?.remoteAddress ?? '');
  return /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(a) && !req.headers['x-forwarded-for'] && !req.headers['x-real-ip'];
}

async function lies(req: IncomingMessage): Promise<string> {
  const teile: Buffer[] = [];
  for await (const s of req) teile.push(s as Buffer);
  return Buffer.concat(teile).toString('utf8');
}

export async function vermittle(req: IncomingMessage, res: ServerResponse, log: (s: string) => void): Promise<boolean> {
  const pfad = new URL(req.url ?? '/', 'http://localhost').pathname.slice(VERMITTLER_PFAD.length);
  if (!nurLokal(req) || req.method !== 'POST' || !ERLAUBT.test(pfad)) { res.statusCode = 404; res.end(); return true; }
  const roh = await lies(req);
  const { body, beta } = bindungLockern(roh);
  const h: Record<string, string> = { 'content-type': 'application/json', 'accept-encoding': 'identity' };
  for (const k of ['x-api-key', 'authorization', 'anthropic-version', 'anthropic-beta', 'accept', 'user-agent']) {
    const v = req.headers[k]; if (typeof v === 'string') h[k] = v;
  }
  const b = betaKopf(h['anthropic-beta'], beta); if (b) h['anthropic-beta'] = b;
  let r: Response;
  try { r = await fetch(ZIEL + pfad, { method: 'POST', headers: h, body, signal: AbortSignal.timeout(600_000) }); }
  catch (e: any) { log(`[hans-dampf] Vermittler: ${String(e?.message ?? e).slice(0, 120)}`); res.statusCode = 502; res.end(); return true; }
  res.statusCode = r.status;
  r.headers.forEach((v, k) => { if (!/^(content-encoding|content-length|transfer-encoding|connection)$/i.test(k)) res.setHeader(k, v); });
  if (r.status >= 400) {
    const f = await r.text();
    log(`[hans-dampf] Anthropic ${r.status}: ${f.replace(/\s+/g, ' ').slice(0, 300)}`);
    /* Guthaben-Alarm (17.12.2026): auch Hans Dampf vermerkt eine Abrechnungs-/Kontosperre. */
    const sperre = abrechnungsSperre(r.status, f);
    if (sperre) vermerkeSperre(sperre, 'hans-dampf');
    res.end(f);
    return true;
  }
  vermerkeErfolg();
  if (!r.body) { res.end(); return true; }
  const leser = r.body.getReader();
  try {
    for (;;) { const { done, value } = await leser.read(); if (done) break; res.write(Buffer.from(value)); }
  } catch (e: any) { log(`[hans-dampf] Vermittler-Strom abgebrochen: ${String(e?.message ?? e).slice(0, 120)}`); }
  res.end();
  return true;
}
