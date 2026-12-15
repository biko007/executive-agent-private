/**
 * hans-dampf/einbettung — Embeddings für die Hybridsuche, gekapselt (Paket 2, Owner 15.12.2026 16:54).
 *
 * Modell: bge-m3 (BAAI, MIT-Lizenz, 1024 Dimensionen, mehrsprachig mit starkem Deutsch, bis 8.192 Token)
 * über Ollama. Heute im Container `hd-ollama` auf dem VPS (127.0.0.1:11434), später auf dem Mac mini.
 *
 * WEICHE: HD_EMBED_URLS = kommagetrennte Liste, die erste erreichbare gewinnt, z. B.
 *   HD_EMBED_URLS=http://<mac-mini-tailscale>:11434,http://127.0.0.1:11434
 * Index und Anfrage müssen mit DEMSELBEN Modell rechnen. Darum trägt jede Zeile in hd_wissen
 * `modell` = "<name>@<digest>"; die Suche nimmt nur Zeilen mit dem Modell des Dienstes, der antwortet.
 * Zieht der Mac mini dasselbe `bge-m3` aus der Ollama-Bibliothek, ist der Digest gleich → kein Neuindex.
 * Weicht er ab, liest der Taktgeber die Zeilen mit fremdem Modell nach und nach neu ein.
 */
const env = (k: string) => (process.env[k] ?? '').trim();
export const EMBED_MODELL = () => env('HD_EMBED_MODELL') || 'bge-m3';
export const EMBED_DIM = 1024;
export const embedUrls = () => (env('HD_EMBED_URLS') || 'http://127.0.0.1:11434').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);

interface Dienst { url: string; modell: string; seit: number }
let dienst: Dienst | null = null;

/** Den ersten erreichbaren Dienst mit dem Modell finden; Ergebnis 5 Min. merken. */
export async function embedDienst(urls = embedUrls(), name = EMBED_MODELL()): Promise<Dienst | null> {
  if (dienst && Date.now() - dienst.seit < 5 * 60_000) return dienst;
  for (const url of urls) {
    try {
      const r = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(2500) });
      if (!r.ok) continue;
      const m = ((await r.json()) as any).models?.find((x: any) => x.name === name || x.name === `${name}:latest`);
      if (!m) continue;
      dienst = { url, modell: `${name}@${String(m.digest ?? '').slice(0, 12)}`, seit: Date.now() };
      return dienst;
    } catch { /* nächster */ }
  }
  dienst = null;
  return null;
}

/** Texte einbetten; null, wenn kein Dienst erreichbar ist (Suche läuft dann ohne Vektor). */
export async function einbetten(texte: string[], zeitMs = 180_000): Promise<{ modell: string; vektoren: number[][] } | null> {
  const d = await embedDienst();
  if (!d || !texte.length) return null;
  const r = await fetch(`${d.url}/api/embed`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: EMBED_MODELL(), input: texte, truncate: true }), signal: AbortSignal.timeout(zeitMs),
  });
  if (!r.ok) { dienst = null; throw new Error(`Embedding ${r.status}`); }
  const v = ((await r.json()) as any).embeddings as number[][];
  if (!Array.isArray(v) || v.length !== texte.length || v[0]?.length !== EMBED_DIM) throw new Error('Embedding: unerwartete Antwort');
  return { modell: d.modell, vektoren: v };
}

/** Vektor als pgvector-Literal. */
export const vektorLiteral = (v: number[]) => `[${v.map((x) => Number(x).toFixed(6)).join(',')}]`;

/** Text in Abschnitte von etwa `max` Zeichen, an Absätzen getrennt, mit kurzer Überlappung. */
export function abschnitteBilden(text: string, max = 1500, ueberlappung = 200): string[] {
  const absaetze = text.replace(/\r/g, '').split(/\n{2,}/).map((a) => a.trim()).filter(Boolean);
  const teile: string[] = [];
  let akt = '';
  const abschliessen = () => { if (akt.trim()) teile.push(akt.trim()); akt = akt.slice(-ueberlappung); };
  for (const a of absaetze) {
    if (a.length > max) {
      if (akt.trim()) abschliessen();
      for (let i = 0; i < a.length; i += max - ueberlappung) teile.push(a.slice(i, i + max));
      akt = '';
      continue;
    }
    if (akt.length + a.length + 2 > max) abschliessen();
    akt = akt ? `${akt}\n\n${a}` : a;
  }
  if (akt.trim() && (!teile.length || !teile[teile.length - 1].endsWith(akt.trim()))) teile.push(akt.trim());
  return teile;
}

/** Reciprocal Rank Fusion: Rangfolgen mehrerer Suchwege zu einer zusammenführen (k = 60). */
export function rrf(listen: Array<Array<string | number>>, k = 60): Array<{ id: string; punkte: number }> {
  const p = new Map<string, number>();
  for (const l of listen) l.forEach((id, i) => p.set(String(id), (p.get(String(id)) ?? 0) + 1 / (k + i + 1)));
  return [...p].map(([id, punkte]) => ({ id, punkte })).sort((a, b) => b.punkte - a.punkte);
}
