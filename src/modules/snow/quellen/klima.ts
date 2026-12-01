/**
 * snow/quellen/klima — langjährige Vergleichswerte aus ERA5 (Open-Meteo-Archiv).
 *
 * Quelle: https://archive-api.open-meteo.com (ERA5-Reanalyse von Copernicus/ECMWF,
 * frei, CC BY 4.0). Für jedes Gebiet einmalig 15 Saisons (2011/12–2025/26)
 * Tagesschneefall an der Bezugshöhe; daraus:
 *   - mittlerer Schneefall je Saisontag und kumuliertes Mittel,
 *   - Verteilung der 7-Tage-Summen je Saisontag (±15 Tage) als Perzentile.
 * Die laufende Saison wird aus DERSELBEN Quelle gezogen (vergleichbar).
 *
 * Grenzen: ERA5 hat ~28 km Auflösung, Höhe nur über Open-Meteo-Umrechnung.
 * Absolute Werte sind grob; die ABWEICHUNG vom eigenen Mittel ist belastbarer
 * als der Vergleich zwischen Gebieten. ERA5 liegt ~5 Tage hinter der Gegenwart.
 */
import { fetchWithTimeout, sleep } from '../../../shared/utils/index.js';
import { saisonTag } from '../stammdaten.js';

export const KLIMA_JAHRE = { von: 2011, bis: 2025 }; // Saisonbeginn 2011 … 2025 → 15 Saisons
export const ERA5_VERZUG_TAGE = 6;

export interface KlimaDaten {
  /** mittlerer Tagesschneefall (cm) je Saisontag 0…365 */
  mittel: number[];
  /** kumuliertes Mittel (cm) bis Saisontag */
  kumuliert: number[];
  /** 7-Tage-Summen je Saisontag: [p50, p75, p90, p95, p99, max] */
  p7: number[][];
  saisonMittel: number;
  saisons: number;
}

export async function holeEra5(lat: number, lon: number, hoehe: number, von: string, bis: string, versuche = 3): Promise<Array<{ datum: string; schnee: number | null }>> {
  const p = new URLSearchParams({
    latitude: lat.toFixed(4), longitude: lon.toFixed(4), elevation: String(hoehe),
    start_date: von, end_date: bis, daily: 'snowfall_sum', timezone: 'GMT',
  });
  let letzter = '';
  for (let v = 1; v <= versuche; v++) {
    try {
      const res = await fetchWithTimeout(`https://archive-api.open-meteo.com/v1/archive?${p}`, { headers: { 'User-Agent': 'bikosoc-snow-monitor/1.0' } }, 90_000);
      if (res.ok) {
        const d: any = await res.json();
        const t: string[] = d?.daily?.time ?? [];
        const s: unknown[] = d?.daily?.snowfall_sum ?? [];
        return t.map((datum, i) => ({ datum, schnee: typeof s[i] === 'number' ? (s[i] as number) : null }));
      }
      letzter = `HTTP ${res.status}`;
      if (res.status === 400) break;
    } catch (e: any) {
      letzter = e?.message ?? String(e);
    }
    if (v < versuche) await sleep(10_000 * v);
  }
  throw new Error(`ERA5: ${letzter}`);
}

function perzentil(sortiert: number[], p: number): number {
  if (!sortiert.length) return 0;
  const i = Math.min(sortiert.length - 1, Math.max(0, Math.round((p / 100) * (sortiert.length - 1))));
  return sortiert[i];
}

/** Rechnet aus einer langen Tagesreihe die Klimatologie (reine Funktion). */
export function berechneKlima(reihe: Array<{ datum: string; schnee: number | null }>): KlimaDaten {
  // Saisons getrennt: Saisonjahr → 366 Tageswerte
  const saisons = new Map<number, (number | null)[]>();
  for (const { datum, schnee } of reihe) {
    const j = Number(datum.slice(0, 4));
    const m = Number(datum.slice(5, 7));
    const s = m >= 7 ? j : j - 1;
    if (!saisons.has(s)) saisons.set(s, new Array(366).fill(null));
    saisons.get(s)![saisonTag(datum)] = schnee;
  }
  const vollst = [...saisons.values()].filter((t) => t.filter((x) => x !== null).length >= 330);
  const mittel = Array.from({ length: 366 }, (_, d) => {
    const xs = vollst.map((t) => t[d]).filter((x): x is number => x !== null);
    return xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : 0;
  });
  const kumuliert: number[] = [];
  mittel.reduce((s, x, i) => (kumuliert[i] = Math.round((s + x) * 10) / 10, s + x), 0);
  // 7-Tage-Summen je Saison und Tag
  const summen7 = vollst.map((t) => t.map((_, d) => {
    if (d < 6) return null;
    let s = 0;
    for (let k = d - 6; k <= d; k++) { if (t[k] === null) return null; s += t[k] as number; }
    return s;
  }));
  const p7 = Array.from({ length: 366 }, (_, d) => {
    const xs: number[] = [];
    for (const s of summen7) for (let k = d - 15; k <= d + 15; k++) {
      const x = s[(k + 366) % 366];
      if (x !== null && x !== undefined) xs.push(x);
    }
    xs.sort((a, b) => a - b);
    return [50, 75, 90, 95, 99].map((p) => Math.round(perzentil(xs, p) * 10) / 10).concat(xs.length ? Math.round(xs[xs.length - 1] * 10) / 10 : 0);
  });
  return { mittel, kumuliert, p7, saisonMittel: kumuliert[365] ?? 0, saisons: vollst.length };
}

/**
 * Rang einer 7-Tage-Summe in der Klimatologie als Perzentil (0–100), linear
 * zwischen den gespeicherten Stützstellen. Über dem Maximum: 100.
 */
export function perzentilVon(wert: number, stuetzen: number[]): number {
  const [p50, p75, p90, p95, p99, max] = stuetzen;
  const punkte: Array<[number, number]> = [[0, 0], [p50, 50], [p75, 75], [p90, 90], [p95, 95], [p99, 99], [max, 100]];
  if (wert <= 0) return 0;
  for (let i = 1; i < punkte.length; i++) {
    const [x0, y0] = punkte[i - 1];
    const [x1, y1] = punkte[i];
    if (wert <= x1) return x1 === x0 ? y1 : Math.round(y0 + ((wert - x0) / (x1 - x0)) * (y1 - y0));
  }
  return 100;
}
