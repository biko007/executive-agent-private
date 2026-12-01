/**
 * snow/quellen/lawine — offizielle Lawinenwarnstufen (1–5).
 *
 *   - Europa:   EAWS (European Avalanche Warning Services). Tageswerte je
 *               Mikroregion: static.avalanche.report/eaws_bulletins/<datum>/<datum>.ratings.json
 *               Regionsgrenzen: regions.avalanches.org/micro-regions/<präfix>_micro-regions.geojson.json
 *               (Zuordnung Gebiet → Mikroregion einmalig über Punkt-in-Polygon).
 *   - USA:      avalanche.org, Kartenebene aller Warndienste (Punkt-in-Polygon zur Laufzeit).
 *   - Kanada:   Avalanche Canada, Punktabfrage je Gebiet.
 *   - Japan, Zentralasien, Kaukasus u. a.: keine maschinenlesbare offizielle
 *     Warnstufe gefunden → bleibt leer und wird als „nicht verfügbar" gezeigt.
 *
 * Die Warnstufe gilt für eine Region, nicht für das gesicherte Pistengelände.
 * Sie bremst ausschließlich die Tiefschnee-Bewertung (bewertung.ts).
 */
import { fetchWithTimeout } from '../../../shared/utils/index.js';

const UA = { 'User-Agent': 'bikosoc-snow-monitor/1.0' };

/** Präfixe der EAWS-Regionsdateien, die die Gebiete der Stammdaten abdecken (geprüft 01.12.2026). */
export const EAWS_PRAEFIXE = [
  'AT-02', 'AT-03', 'AT-04', 'AT-05', 'AT-06', 'AT-07', 'AT-08', 'CH', 'DE-BY', 'FR', 'IT-21', 'IT-23', 'IT-25',
  'IT-32-BZ', 'IT-32-TN', 'IT-34', 'IT-36', 'IT-57', 'AD', 'ES-CT-L', 'ES', 'CZ', 'SK', 'PL', 'PL-12', 'SI', 'RO', 'NO', 'SE', 'FI', 'IS',
];

type Ring = number[][];
type Geometrie = { type: 'Polygon'; coordinates: Ring[] } | { type: 'MultiPolygon'; coordinates: Ring[][] };

/** Strahlverfahren; Ring als [lon, lat]-Paare. */
function imRing(lon: number, lat: number, ring: Ring): boolean {
  let drin = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) drin = !drin;
  }
  return drin;
}

export function punktInGeometrie(lon: number, lat: number, g: Geometrie | null | undefined): boolean {
  if (!g) return false;
  const polygone: Ring[][] = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  return polygone.some((p) => p.length > 0 && imRing(lon, lat, p[0]) && !p.slice(1).some((loch) => imRing(lon, lat, loch)));
}

/** Gültige Regions-ID aus den Eigenschaften eines EAWS-Features. */
function eawsId(f: any): string | null {
  const p = f?.properties ?? {};
  return typeof p.id === 'string' ? p.id : null;
}

/** Lädt die EAWS-Regionsdateien einmal und liefert eine Suchfunktion Punkt → Mikroregion. */
export async function eawsRegionsSuche(): Promise<{ finde: (lat: number, lon: number) => string | null; fehler: string[] }> {
  const features: any[] = [];
  const fehler: string[] = [];
  for (const p of EAWS_PRAEFIXE) {
    try {
      const res = await fetchWithTimeout(`https://regions.avalanches.org/micro-regions/${p}_micro-regions.geojson.json`, { headers: UA }, 60_000);
      if (!res.ok) { fehler.push(`${p}: HTTP ${res.status}`); continue; }
      const d: any = await res.json();
      features.push(...(d?.features ?? []));
    } catch (e: any) {
      fehler.push(`${p}: ${e?.message ?? e}`);
    }
  }
  return {
    fehler,
    finde: (lat, lon) => {
      // Aktuell gültige Grenzen bevorzugen (Features ohne end_date)
      const treffer = features.filter((f) => punktInGeometrie(lon, lat, f.geometry));
      const aktuell = treffer.find((f) => !f?.properties?.end_date) ?? treffer[0];
      return aktuell ? eawsId(aktuell) : null;
    },
  };
}

/** Tageswerte aller EAWS-Mikroregionen: Region → höchste Stufe des Tages (0 = keine Bewertung). */
export async function eawsStufen(datum: string): Promise<Map<string, number>> {
  const res = await fetchWithTimeout(`https://static.avalanche.report/eaws_bulletins/${datum}/${datum}.ratings.json`, { headers: UA }, 45_000);
  if (!res.ok) throw new Error(`EAWS HTTP ${res.status}`);
  const d: any = await res.json();
  const m = new Map<string, number>();
  for (const [k, v] of Object.entries<any>(d?.maxDangerRatings ?? {})) {
    if (!k.includes(':') && typeof v === 'number') m.set(k, v);
  }
  return m;
}

/** Stufe 0 heißt „keine Bewertung" (z. B. vor Saisonbeginn) → null. */
export const stufeOderNull = (x: number | null | undefined): number | null =>
  typeof x === 'number' && x >= 1 && x <= 5 ? x : null;

/** avalanche.org: alle US-Warndienste als Polygone mit `danger_level` (−1 = keine Bewertung). */
export async function avalancheOrgKarte(): Promise<Array<{ zentrum: string; stufe: number | null; link: string; geometrie: Geometrie }>> {
  const res = await fetchWithTimeout('https://api.avalanche.org/v2/public/products/map-layer', { headers: UA }, 45_000);
  if (!res.ok) throw new Error(`avalanche.org HTTP ${res.status}`);
  const d: any = await res.json();
  return (d?.features ?? []).map((f: any) => ({
    zentrum: String(f?.properties?.name ?? ''),
    stufe: stufeOderNull(f?.properties?.danger_level),
    link: String(f?.properties?.link ?? f?.properties?.center_link ?? ''),
    geometrie: f.geometry,
  }));
}

const ACA_STUFEN: Record<string, number> = { low: 1, moderate: 2, considerable: 3, high: 4, extreme: 5 };

/** Avalanche Canada: Punktabfrage; höchste Stufe aus alpin/Waldgrenze des ersten Tages. */
export async function avalancheCanada(lat: number, lon: number): Promise<{ stufe: number | null; region: string | null; link: string | null }> {
  const res = await fetchWithTimeout(`https://api.avalanche.ca/forecasts/en/products/point?lat=${lat}&long=${lon}`, { headers: UA }, 30_000);
  if (res.status === 404) return { stufe: null, region: null, link: null };
  if (!res.ok) throw new Error(`Avalanche Canada HTTP ${res.status}`);
  const d: any = await res.json();
  const r = d?.report?.dangerRatings?.[0]?.ratings ?? {};
  const werte = ['alp', 'tln'].map((k) => ACA_STUFEN[String(r?.[k]?.rating?.value ?? '')]).filter((x) => typeof x === 'number');
  return {
    stufe: werte.length ? Math.max(...werte) : null,
    region: d?.report?.title ? String(d.report.title) : null,
    link: d?.url ? String(d.url) : null,
  };
}

/** Lawinenlink für die Detailansicht je Land (offizielle Dienste). */
export function lawinenLink(land: string, eawsRegion?: string | null): string | null {
  const feste: Record<string, string> = {
    US: 'https://avalanche.org', CA: 'https://avalanche.ca/map', JP: 'https://nadare.jp',
    CH: 'https://www.slf.ch/de/lawinenbulletin-und-schneesituation.html', AT: 'https://lawinen.report', IT: 'https://www.aineva.it',
    FR: 'https://meteofrance.com/meteo-montagne', DE: 'https://www.lawinenwarndienst.bayern.de',
  };
  // Übrige EAWS-Länder: die gemeinsame Europakarte aller Warndienste
  return feste[land] ?? (eawsRegion ? 'https://www.avalanches.org' : null);
}
