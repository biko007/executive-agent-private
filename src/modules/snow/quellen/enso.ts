/**
 * snow/quellen/enso — offizieller ENSO-Status (NOAA Climate Prediction Center).
 *
 *   - Status und Ausblick: ENSO Diagnostic Discussion (monatlich, 2. Donnerstag)
 *     https://www.cpc.ncep.noaa.gov/products/analysis_monitoring/enso_advisory/ensodisc.shtml
 *   - Oceanic Niño Index (ONI, 3-Monats-Mittel Niño 3.4):
 *     https://www.cpc.ncep.noaa.gov/data/indices/oni.ascii.txt
 *
 * Saisonale Klimasignale sind Hintergrund. Reiseempfehlungen stützen sich auf
 * gemessenen Schnee und kurzfristige Prognosen (Owner-Auftrag, Abschnitt 5.4).
 */
import { fetchWithTimeout } from '../../../shared/utils/index.js';

export interface EnsoStand { status: string | null; synopsis: string | null; oniSaison: string | null; oniWert: number | null }

const UA = { 'User-Agent': 'bikosoc-snow-monitor/1.0' };

/** Letzte Zeile der ONI-Tabelle: „  ASO 2026  29.23   2.46". */
export function parseOni(text: string): { saison: string; wert: number } | null {
  const zeilen = text.trim().split('\n').map((z) => z.trim().split(/\s+/)).filter((t) => t.length === 4 && /^[A-Z]{3}$/.test(t[0]));
  const z = zeilen.at(-1);
  if (!z) return null;
  const wert = Number(z[3]);
  return Number.isFinite(wert) ? { saison: `${z[0]} ${z[1]}`, wert } : null;
}

/** Status („El Niño Advisory") und erster Satz der Synopsis aus der HTML-Seite. */
export function parseDiskussion(html: string): { status: string | null; synopsis: string | null } {
  const text = html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/&ntilde;/g, 'ñ').replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n))).replace(/\s+/g, ' ');
  const s = text.match(/ENSO Alert System Status:\s*([^:]+?)\s+Synopsis:/i);
  const syn = text.match(/Synopsis:\s*(.+?\.)\s/i);
  return { status: s ? s[1].trim() : null, synopsis: syn ? syn[1].trim() : null };
}

export async function holeEnso(): Promise<EnsoStand> {
  const [oniRes, diskRes] = await Promise.all([
    fetchWithTimeout('https://www.cpc.ncep.noaa.gov/data/indices/oni.ascii.txt', { headers: UA }, 30_000),
    fetchWithTimeout('https://www.cpc.ncep.noaa.gov/products/analysis_monitoring/enso_advisory/ensodisc.shtml', { headers: UA }, 30_000),
  ]);
  if (!oniRes.ok && !diskRes.ok) throw new Error(`NOAA CPC HTTP ${oniRes.status}/${diskRes.status}`);
  const oni = oniRes.ok ? parseOni(await oniRes.text()) : null;
  const disk = diskRes.ok ? parseDiskussion(Buffer.from(await diskRes.arrayBuffer()).toString('latin1')) : { status: null, synopsis: null };
  return { status: disk.status, synopsis: disk.synopsis, oniSaison: oni?.saison ?? null, oniWert: oni?.wert ?? null };
}

export type EnsoPhase = 'el_nino' | 'la_nina' | 'neutral' | 'unbekannt';

export function phase(stand: Pick<EnsoStand, 'status' | 'oniWert'>): EnsoPhase {
  const s = String(stand.status ?? '').toLowerCase();
  if (s.includes('el ni')) return 'el_nino';
  if (s.includes('la ni')) return 'la_nina';
  if (s.includes('not active') || s.includes('neutral')) return 'neutral';
  if (typeof stand.oniWert === 'number') return stand.oniWert >= 0.5 ? 'el_nino' : stand.oniWert <= -0.5 ? 'la_nina' : 'neutral';
  return 'unbekannt';
}

/**
 * Typische Winter-Tendenzen je ENSO-Phase und Region (Dezember–Februar).
 * Grundlage: NOAA CPC ENSO-Composites (Niederschlag/Temperatur) und
 * JMA-Klimainformation zu El-Niño-Wintern. Es sind TENDENZEN mit
 * deutlichen Ausnahmen; Stärke des Zusammenhangs steht in Klammern.
 */
export const ENSO_TENDENZEN: Record<Exclude<EnsoPhase, 'unbekannt'>, Array<{ region: string; tendenz: string; staerke: 'schwach' | 'mittel' | 'deutlich' }>> = {
  el_nino: [
    { region: 'Pazifischer Nordwesten, British Columbia, nördliche Rockies (Whistler, Revelstoke, Mt. Baker, Big Sky)', tendenz: 'eher wärmer und trockener, unterdurchschnittlicher Schnee häufiger', staerke: 'deutlich' },
    { region: 'Südwesten der USA, südliche Rockies, Süd-Sierra (Mammoth, Taos, Telluride, Silverton)', tendenz: 'eher feuchter, überdurchschnittlicher Schnee häufiger', staerke: 'mittel' },
    { region: 'Utah, Colorado (Mitte/Nord), Tahoe', tendenz: 'Übergangszone, kein verlässliches Signal', staerke: 'schwach' },
    { region: 'Japan (Japanmeer-Seite, Hokkaido)', tendenz: 'eher milder, Neuschnee auf der Japanmeer-Seite häufiger unterdurchschnittlich', staerke: 'mittel' },
    { region: 'Alpen und übriges Europa', tendenz: 'kein belastbares Signal; Nordatlantische Oszillation wichtiger', staerke: 'schwach' },
    { region: 'Zentralasien, Kaukasus, Türkei', tendenz: 'teils feuchter im Winter/Frühjahr, uneinheitlich', staerke: 'schwach' },
  ],
  la_nina: [
    { region: 'Pazifischer Nordwesten, British Columbia, nördliche Rockies', tendenz: 'eher kälter und schneereicher', staerke: 'deutlich' },
    { region: 'Südwesten der USA, südliche Rockies', tendenz: 'eher trockener', staerke: 'mittel' },
    { region: 'Utah, Colorado (Mitte/Nord), Tahoe', tendenz: 'Übergangszone, leicht positiv im Norden', staerke: 'schwach' },
    { region: 'Japan (Japanmeer-Seite, Hokkaido)', tendenz: 'eher kälter, Schneefälle häufiger überdurchschnittlich', staerke: 'mittel' },
    { region: 'Alpen und übriges Europa', tendenz: 'kein belastbares Signal', staerke: 'schwach' },
    { region: 'Zentralasien, Kaukasus, Türkei', tendenz: 'teils trockener, uneinheitlich', staerke: 'schwach' },
  ],
  neutral: [
    { region: 'alle Regionen', tendenz: 'kein ENSO-Signal; kurzfristige Wetterlagen entscheiden', staerke: 'schwach' },
  ],
};
