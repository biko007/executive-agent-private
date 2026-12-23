/**
 * regression-lokal — Testadapter „lokal“ für scripts/sekretariat-regression.ts (Auftrag ki-mac-regression-lokal, 22.12.2026).
 *
 * Misst das Regressions-Gate gegen die lokalen Modelle auf dem KI-Mac des Owners (Ollama im Tailnet). Reine Messung:
 * - nur das Regressionsskript importiert diese Datei (statischer Test); der produktive Modellclient kennt sie nicht;
 * - KEIN Ausweichen auf ein Cloud-Modell: Fehler oder Zeitüberschreitung → der Fall gilt als nicht bestanden;
 * - dieselben Prompts wie beim Opus-Lauf (`bewerteMitKi` baut sie; die Systemblöcke werden nur aneinandergehängt,
 *   weil Ollama keine Cache-Blöcke kennt);
 * - Denkmodus je Anfrage ausdrücklich gesetzt (Ollama `/api/chat`, Feld `think`; Doku docs.ollama.com/capabilities/thinking);
 * - Kontext wird nur mit `--lokal-ctx` gesetzt (`num_ctx` je Anfrage), sonst gilt die Voreinstellung des Mac;
 *   `prompt_eval_count` und `done_reason` je Fall werden festgehalten, damit nichts still abgeschnitten wird.
 * Adresse: `--lokal-url` oder `config/ki-mac.json` (keine env-/Secret-Datei).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { KiClient } from './ki.js';

export const LOKAL_PRAEFIX = 'lokal:';
/** Zeitlimit je Anfrage (Auftrag: 15 Minuten), ein Wiederholungsversuch. */
export const LOKAL_ZEIT_MS = 15 * 60_000;
export const LOKAL_VERSUCHE = 2;
/** Ausgabegrenze wie beim Opus-Lauf (max_tokens 8000). */
export const LOKAL_MAX_AUSGABE = 8000;
/** Mit Denken zählt Ollama die Denk-Tokens in num_predict mit; 8000 würde die Antwort abschneiden (Auftrag
    ki-mac-fehleranalyse-hebel, 23.12.2026). */
export const LOKAL_MAX_AUSGABE_DENKEN = 32768;

export class MacNichtErreichbar extends Error {
  constructor(m: string) { super(`Mac nicht erreichbar: ${m}`); this.name = 'MacNichtErreichbar'; }
}

export const istLokal = (modell: string): boolean => modell.startsWith(LOKAL_PRAEFIX);

/** `lokal:gruendlich` → { name: 'gruendlich', denken: false }; `lokal:gruendlich+denken` → denken: true.
    `#<marke>` am Ende (z. B. `lokal:frei#2`) trennt einen Wiederholungslauf im Ergebnisspeicher, ändert das Modell nicht. */
export function lokalModell(modell: string): { name: string; denken: boolean; marke: string | null } {
  let rest = modell.slice(LOKAL_PRAEFIX.length);
  const m = rest.match(/#([\w-]+)$/);
  if (m) rest = rest.slice(0, -m[0].length);
  const denken = rest.endsWith('+denken');
  const name = denken ? rest.slice(0, -'+denken'.length) : rest;
  if (!/^[\w.:/-]+$/.test(name)) throw new Error(`ungültiger lokaler Modellname: ${rest}`);
  return { name, denken, marke: m ? m[1] : null };
}

/** Adresse aus Parameter, sonst aus config/ki-mac.json. */
export function lokalUrl(parameter: string | undefined, repoDir: string): string {
  if (parameter) return parameter.replace(/\/+$/, '');
  const d = JSON.parse(fs.readFileSync(path.join(repoDir, 'config/ki-mac.json'), 'utf-8'));
  if (!d?.url) throw new Error('config/ki-mac.json ohne url');
  return String(d.url).replace(/\/+$/, '');
}

/** Messwerte je Anfrage (für den Report). */
export interface LokalAntwort {
  ms: number; versuche: number; promptTokens: number; ausgabeTokens: number; doneReason: string;
  denkZeichen: number; inhaltZeichen: number; text: string; fehler?: string;
}

type Fetch = (url: string, init: any) => Promise<{ ok: boolean; status: number; json(): Promise<any>; text(): Promise<string> }>;

/** Erreichbarkeit vorab (GET /api/version, 10 s). Wirft MacNichtErreichbar. */
export async function pruefeMac(url: string, f: Fetch = fetch as any): Promise<string> {
  try {
    const r = await f(`${url}/api/version`, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return String((await r.json())?.version ?? '?');
  } catch (x: any) {
    throw new MacNichtErreichbar(String(x?.message ?? x).slice(0, 120));
  }
}

/**
 * KiClient gegen Ollama `/api/chat` (nicht streamend). Strikt nacheinander nutzen (der Mac hält nur ein Modell).
 * `beiAntwort` bekommt je Anfrage die Messwerte.
 */
export function lokalClient(url: string, modell: string, beiAntwort: (a: LokalAntwort) => void, f: Fetch = fetch as any,
  zeitMs = LOKAL_ZEIT_MS, opt: { ctx?: number } = {}): KiClient {
  const { name, denken } = lokalModell(modell);
  /* `ctx`: Kontext je Anfrage (num_ctx), nur wenn ausdrücklich gesetzt (z. B. Bibliotheksmodell ohne Voreinstellung). */
  const options: Record<string, number> = { num_predict: denken ? LOKAL_MAX_AUSGABE_DENKEN : LOKAL_MAX_AUSGABE };
  if (opt.ctx) options.num_ctx = opt.ctx;
  return async (system, nutzer) => {
    const systemText = (Array.isArray(system) ? system : [system]).filter((b) => b.trim()).join('\n\n');
    const body = JSON.stringify({
      model: name, stream: false, think: denken, keep_alive: '30m',
      options,
      messages: [{ role: 'system', content: systemText }, { role: 'user', content: nutzer }],
    });
    const start = Date.now();
    let letzter = '';
    let netzFehler = 0;
    for (let v = 1; v <= LOKAL_VERSUCHE; v++) {
      try {
        const r = await f(`${url}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(zeitMs) });
        if (!r.ok) { letzter = `HTTP ${r.status}: ${(await r.text().catch(() => '')).slice(0, 160)}`; continue; }
        const d = await r.json();
        const text = String(d?.message?.content ?? '');
        const a: LokalAntwort = { ms: Date.now() - start, versuche: v, promptTokens: Number(d?.prompt_eval_count ?? 0),
          ausgabeTokens: Number(d?.eval_count ?? 0), doneReason: String(d?.done_reason ?? ''), denkZeichen: String(d?.message?.thinking ?? '').length,
          inhaltZeichen: text.length, text };
        beiAntwort(a);
        return { text, tokensEin: a.promptTokens, tokensAus: a.ausgabeTokens };
      } catch (x: any) {
        const m = String(x?.message ?? x);
        letzter = /timeout|aborted/i.test(m) || x?.name === 'TimeoutError' ? `Zeitüberschreitung ${Math.round(zeitMs / 60_000)} min` : m.slice(0, 160);
        if (!/Zeitüberschreitung/.test(letzter)) netzFehler++;
      }
    }
    beiAntwort({ ms: Date.now() - start, versuche: LOKAL_VERSUCHE, promptTokens: 0, ausgabeTokens: 0, doneReason: 'fehler', denkZeichen: 0, inhaltZeichen: 0, text: '', fehler: letzter });
    if (netzFehler === LOKAL_VERSUCHE) throw new MacNichtErreichbar(letzter);
    throw new Error(`lokal ${name}: ${letzter}`);
  };
}

/** Fremde Schriftzeichen (CJK, Kana, Hangul, Kyrillisch, Arabisch, Thai) in einer Ausgabe. */
export const FREMDE_SCHRIFT = /[\u0400-\u04ff\u0600-\u06ff\u0e00-\u0e7f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uff00-\uffef]/;

/** Englische Einsprengsel im deutschen Freitext (Heuristik): mindestens zwei verschiedene englische Funktionswörter. */
const ENGLISCH = /\b(the|and|with|should|please|this|that|which|from|for|is|are|will|would|invoice|payment|due)\b/gi;
export function englischeEinsprengsel(freitext: string): boolean {
  const w = new Set((freitext.match(ENGLISCH) ?? []).map((x) => x.toLowerCase()));
  return w.size >= 2;
}
