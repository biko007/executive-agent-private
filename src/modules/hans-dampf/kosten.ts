/**
 * hans-dampf/kosten — Kosten je Modellaufruf, selbst gerechnet (Bauauftrag 15.12.2026, Punkt 9).
 *
 * OpenClaw 2026.9.1 kennt Claude Opus 5.5 nicht und meldet `costUsd` 0. Darum rechnet das Plugin
 * die Token mit der Preisliste um. Beim Max-Abo (claude-cli) entstehen keine API-Kosten; die
 * Spalte zeigt dann denselben Betrag als „Gegenwert API“, damit beide Wege vergleichbar bleiben.
 */

/** US-Dollar je 1 Mio. Token (Anthropic-Preisliste, Stand 03.11.2026). */
export interface Preis { eingabe: number; ausgabe: number; cacheLesen: number; cacheSchreiben: number }
export const PREISE: Record<string, Preis> = {
  'claude-opus-5-5': { eingabe: 4, ausgabe: 20, cacheLesen: 0.2, cacheSchreiben: 5 },
  'claude-opus-5': { eingabe: 5, ausgabe: 25, cacheLesen: 0.5, cacheSchreiben: 6.25 },
  'claude-sonnet-5-5': { eingabe: 2, ausgabe: 10, cacheLesen: 0.1, cacheSchreiben: 2.5 },
  'claude-sonnet-5': { eingabe: 2, ausgabe: 10, cacheLesen: 0.2, cacheSchreiben: 2.5 },
  'claude-haiku-5-5': { eingabe: 0.1, ausgabe: 0.5, cacheLesen: 0.01, cacheSchreiben: 0.125 },
};

export interface Verbrauch { input?: number; output?: number; cacheRead?: number; cacheWrite?: number }

/** Modell-ID ohne Anbieter-Vorsatz („anthropic/claude-opus-5-5“ → „claude-opus-5-5“). */
export const modellId = (m: string) => String(m ?? '').split('/').pop()!.trim();

/** Kosten in USD; unbekanntes Modell → null (nie raten). */
export function kostenUsd(modell: string, u: Verbrauch): number | null {
  const p = PREISE[modellId(modell)];
  if (!p) return null;
  const n = (x?: number) => Math.max(0, Number(x ?? 0) || 0);
  const usd = (n(u.input) * p.eingabe + n(u.output) * p.ausgabe + n(u.cacheRead) * p.cacheLesen + n(u.cacheWrite) * p.cacheSchreiben) / 1_000_000;
  return Math.round(usd * 100_000) / 100_000;
}

/** api oder abo: claude-cli-Laufzeit = Max-Abo, sonst API-Schlüssel. Umschaltbar über HD_ABRECHNUNG. */
export function abrechnung(harnessId?: string, provider?: string): 'api' | 'abo' {
  if ((process.env.HD_ABRECHNUNG ?? '').trim() === 'abo') return 'abo';
  return /claude-cli/i.test(`${harnessId ?? ''} ${provider ?? ''}`) ? 'abo' : 'api';
}
