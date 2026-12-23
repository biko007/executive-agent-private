/**
 * regression-cloud — Modellvergleich mit Aufwandsstufe und eigenen Preisen für scripts/sekretariat-regression.ts
 * (Auftrag ki-mac-fehleranalyse-hebel, 23.12.2026). Nur das Regressionsskript nutzt diese Datei.
 *
 * WARUM eigene Datei: Der Betriebsclient (`ki.ts` `anthropicClient`) gehört zum KI-Stand; jede Änderung dort machte das
 * Gate rot und verlangte einen neuen Regressionslauf. Hier dieselbe Anfrage (System-Blöcke mit Cache-Grenzen, max_tokens
 * 8000), zusätzlich `output_config.effort`. Kennung `<modell>@<aufwand>` (z. B. `claude-opus-5-5@high`) trennt den Lauf im
 * Ergebnisspeicher und in laeufe.jsonl vom Produktionsmodell — das Gate zählt nur die Kennung SEK_MODELL.
 * Preise je MTok aus der Anthropic-Dokumentation (abgerufen 23.12.2026); die Tabelle in ki.ts bleibt unberührt.
 */
import { fetchWithTimeout } from '../../shared/utils/index.js';
import { abrechnungsSperre, vermerkeSperre, vermerkeErfolg, KiSperreFehler } from '../../shared/ki-sperre.js';
import { systemBloeckeApi, type KiClient } from './ki.js';

/** [Eingabe, Cache lesen, Cache schreiben 5 min, Ausgabe] in $ je MTok. */
export const VERGLEICH_PREISE: Record<string, [number, number, number, number]> = {
  'claude-opus-5-5': [4, 0.2, 5, 20],
  'claude-opus-5-6': [4, 0.2, 5, 20],
  'claude-fable-5-2': [8, 0.2, 10, 40],
};
export const AUFWAENDE = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/** `claude-opus-5-5@high` → { modell: 'claude-opus-5-5', aufwand: 'high' }; ohne `@` kein Aufwand (API-Vorgabe). */
export function vergleichsModell(kennung: string): { modell: string; aufwand: string | null } {
  const [modell, aufwand] = kennung.split('@');
  if (aufwand && !(AUFWAENDE as readonly string[]).includes(aufwand)) throw new Error(`unbekannter Aufwand: ${aufwand}`);
  return { modell, aufwand: aufwand ?? null };
}

/** Kosten aus gemessenen Tokens; null, wenn kein Preis bekannt ist (dann gilt die Tabelle in ki.ts). */
export function vergleichsKosten(modell: string, ein: number, aus: number, cacheLesen = 0, cacheSchreiben = 0): number | null {
  const p = VERGLEICH_PREISE[modell];
  if (!p) return null;
  const normal = Math.max(0, ein - cacheLesen - cacheSchreiben);
  return (normal * p[0] + cacheLesen * p[1] + cacheSchreiben * p[2] + aus * p[3]) / 1_000_000;
}

type Fetch = typeof fetchWithTimeout;

/** Wie `anthropicClient`, mit `output_config.effort`; Zeitlimit 5 min (höherer Aufwand denkt länger). */
export function vergleichsClient(apiKey: string, kennung: string, maxTokens = 8000, f: Fetch = fetchWithTimeout): KiClient {
  const { modell, aufwand } = vergleichsModell(kennung);
  return async (system, nutzer) => {
    const res = await f('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: modell, max_tokens: maxTokens, system: systemBloeckeApi(system),
        ...(aufwand ? { output_config: { effort: aufwand } } : {}),
        messages: [{ role: 'user', content: nutzer }] }),
    }, 300_000);
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      const sperre = abrechnungsSperre(res.status, t);
      if (sperre) { vermerkeSperre(sperre, 'regression'); throw new KiSperreFehler(sperre, `Anthropic ${res.status}: ${t.slice(0, 160)}`); }
      throw new Error(`Anthropic ${res.status}: ${t.slice(0, 160)}`);
    }
    vermerkeErfolg();
    const d: any = await res.json();
    const u = d?.usage ?? {};
    return {
      text: String((d?.content ?? []).find((b: any) => b?.type === 'text')?.text ?? ''),
      tokensEin: Number(u.input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0) + Number(u.cache_read_input_tokens ?? 0),
      tokensAus: Number(u.output_tokens ?? 0),
      cacheLesen: Number(u.cache_read_input_tokens ?? 0),
      cacheSchreiben: Number(u.cache_creation_input_tokens ?? 0),
    };
  };
}
