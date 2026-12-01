/**
 * snow/quellen/messnetz — gemessene Schneehöhen aus offiziellen Stationsnetzen.
 *
 * Alle drei Netze sind öffentlich, kostenfrei und ohne Schlüssel abrufbar
 * (geprüft 30.11./01.12.2026):
 *   - USA:     NRCS SNOTEL, AWDB REST API (wcc.sc.egov.usda.gov/awdbRestApi)
 *              Schneehöhe SNWD täglich, Zoll → cm. Historie verfügbar.
 *   - Schweiz: SLF IMIS, measurement-api.slf.ch (Schneehöhe HS, 30-min-Werte
 *              des letzten Tages). Historie entsteht in snow_beobachtung.
 *   - Japan:   JMA AMeDAS (www.jma.go.jp/bosai/amedas), Schneehöhe „snow"
 *              und Neuschnee 24 h „snow24h" in cm, aktueller Stand.
 *
 * Diese Werte sind GEMESSEN und unabhängig von den Wettermodellen — sie sind
 * die zweite Quelle für die Bestätigung außergewöhnlicher Schneemengen.
 * Stationen liegen oft tiefer oder höher als das Skigebiet; Höhe und
 * Entfernung werden immer mitgeführt und angezeigt.
 */
import { fetchWithTimeout } from '../../../shared/utils/index.js';

export interface Station { netz: 'snotel' | 'slf' | 'jma'; id: string; name: string; lat: number; lon: number; hoehe: number }
export interface Messwert { datum: string; schneehoehe: number | null; neuschnee24: number | null }

const UA = { 'User-Agent': 'bikosoc-snow-monitor/1.0' };

async function json(url: string, timeout = 45_000): Promise<any> {
  const res = await fetchWithTimeout(url, { headers: UA }, timeout);
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url.split('?')[0]}`);
  return res.json();
}

/** Großkreisentfernung in km. */
export function entfernungKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const r = 6371;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(h));
}

/**
 * Nächstgelegene geeignete Station: höchstens `maxKm` entfernt und höchstens
 * `maxHoehe` Meter Höhenunterschied zur Bezugshöhe. Rangfolge nach
 * Entfernung + Höhenunterschied/100 (100 m Höhe ≈ 1 km Entfernung).
 */
export function naechsteStation(
  ort: { lat: number; lon: number; hoehe: number }, stationen: Station[], maxKm = 15, maxHoehe = 900,
): (Station & { km: number; hoehenDiff: number }) | null {
  let beste: (Station & { km: number; hoehenDiff: number }) | null = null;
  let besteWertung = Infinity;
  for (const s of stationen) {
    const km = entfernungKm(ort, s);
    const dh = s.hoehe - ort.hoehe;
    if (km > maxKm || Math.abs(dh) > maxHoehe) continue;
    const w = km + Math.abs(dh) / 100;
    if (w < besteWertung) { besteWertung = w; beste = { ...s, km: Math.round(km * 10) / 10, hoehenDiff: Math.round(dh) }; }
  }
  return beste;
}

/** Plausibilitätsgrenzen; Werte außerhalb gelten als Messfehler und werden verworfen. */
export const PLAUSIBEL = { schneehoeheMax: 1500, neuschnee24Max: 250 };
export function plausibel(x: number | null, max: number): number | null {
  if (x === null || !Number.isFinite(x)) return null;
  return x >= 0 && x <= max ? Math.round(x * 10) / 10 : null;
}

/* ── SNOTEL (USA) ─────────────────────────────────────────────────────── */

/**
 * Aktive SNOTEL-Stationen MIT laufendem Schneehöhensensor (SNWD). Manche
 * SNOTEL-Stationen messen nur das Wasseräquivalent; sie wären als Zuordnung
 * wertlos (festgestellt 01.12.2026: 5 Gebiete ohne Werte). Netz und Sensor
 * werden hier geprüft, weil der Netzfilter der API nicht zuverlässig greift.
 */
export async function snotelStationen(): Promise<Station[]> {
  // `elements=SNWD` liefert nur Stationen mit diesem Sensor; Elementlisten selbst lehnt die API
  // bei allen Stationen ab („number of station elements exceeds the amount allowed", 01.12.2026).
  const d = await json('https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/stations?stationTriplets=*:*:SNTL&elements=SNWD&activeOnly=true&returnForecastPointMetadata=false&returnReservoirMetadata=false&returnStationElements=false', 120_000);
  return (Array.isArray(d) ? d : []).filter((s: any) => s.networkCode === 'SNTL')
    .map((s: any) => ({
    netz: 'snotel' as const, id: String(s.stationTriplet), name: String(s.name),
    lat: Number(s.latitude), lon: Number(s.longitude),
    hoehe: Math.round(Number(s.elevation) * 0.3048), // AWDB: Fuß
  })).filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.hoehe));
}

/** Tägliche Schneehöhe der letzten Tage für mehrere Stationen (ein Abruf). */
export async function snotelDaten(triplets: string[], von: string, bis: string): Promise<Map<string, Messwert[]>> {
  const out = new Map<string, Messwert[]>();
  if (!triplets.length) return out;
  const url = `https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data?stationTriplets=${encodeURIComponent(triplets.join(','))}&elements=SNWD&duration=DAILY&beginDate=${von}&endDate=${bis}`;
  const d = await json(url, 90_000);
  for (const st of Array.isArray(d) ? d : []) {
    const werte = (st?.data?.[0]?.values ?? []).map((v: any) => ({
      datum: String(v.date).slice(0, 10),
      schneehoehe: plausibel(typeof v.value === 'number' ? v.value * 2.54 : null, PLAUSIBEL.schneehoeheMax),
      neuschnee24: null,
    }));
    out.set(String(st.stationTriplet), werte);
  }
  return out;
}

/* ── SLF IMIS (Schweiz) ───────────────────────────────────────────────── */

export async function slfStationen(): Promise<Station[]> {
  const d = await json('https://measurement-api.slf.ch/public/api/imis/stations');
  return (Array.isArray(d) ? d : []).filter((s: any) => s.type === 'SNOW_FLAT').map((s: any) => ({
    netz: 'slf' as const, id: String(s.code), name: String(s.label), lat: Number(s.lat), lon: Number(s.lon), hoehe: Math.round(Number(s.elevation)),
  }));
}

/**
 * Schneehöhe je Tag aus den 30-min-Werten: Wert um 06:00 UTC (morgens,
 * vor Setzung durch Sonne), sonst der erste Wert des Tages.
 */
export function slfTageswerte(roh: any[]): Messwert[] {
  const jeTag = new Map<string, { t: string; hs: number }[]>();
  for (const m of Array.isArray(roh) ? roh : []) {
    const t = String(m.measure_date);
    if (typeof m.HS !== 'number') continue;
    const d = t.slice(0, 10);
    if (!jeTag.has(d)) jeTag.set(d, []);
    jeTag.get(d)!.push({ t, hs: m.HS });
  }
  return [...jeTag.entries()].map(([datum, xs]) => {
    const sechs = xs.find((x) => x.t.slice(11, 16) === '06:00') ?? xs[0];
    return { datum, schneehoehe: plausibel(sechs.hs, PLAUSIBEL.schneehoeheMax), neuschnee24: null };
  });
}

export async function slfDaten(code: string): Promise<Messwert[]> {
  return slfTageswerte(await json(`https://measurement-api.slf.ch/public/api/imis/station/${encodeURIComponent(code)}/measurements`));
}

/* ── JMA AMeDAS (Japan) ───────────────────────────────────────────────── */

export async function jmaStationen(): Promise<Station[]> {
  const tab = await json('https://www.jma.go.jp/bosai/amedas/const/amedastable.json');
  const zeit = (await (await fetchWithTimeout('https://www.jma.go.jp/bosai/amedas/data/latest_time.txt', { headers: UA }, 20_000)).text()).trim();
  const karte = await json(`https://www.jma.go.jp/bosai/amedas/data/map/${jmaZeitstempel(zeit)}.json`);
  const mitSchnee = new Set(Object.entries(karte).filter(([, v]: any) => v && 'snow' in v).map(([k]) => k));
  return Object.entries(tab).filter(([k]) => mitSchnee.has(k)).map(([k, v]: any) => ({
    netz: 'jma' as const, id: k, name: String(v.enName),
    lat: v.lat[0] + v.lat[1] / 60, lon: v.lon[0] + v.lon[1] / 60, hoehe: Number(v.alt),
  }));
}

/**
 * „2026-12-01T09:10:00+09:00" → „20261201090000": volle Stunde (JST). Schneehöhen
 * stehen nur in den Stundendateien, die 10-Minuten-Dateien enthalten sie nicht
 * (festgestellt 01.12.2026).
 */
export function jmaZeitstempel(iso: string): string {
  return iso.slice(0, 13).replace(/[-T:]/g, '') + '0000';
}

/** Aktuelle Werte aller Schneestationen; Datum = JST-Datum des Messzeitpunkts. */
export async function jmaDaten(): Promise<{ datum: string; werte: Map<string, Messwert> }> {
  const zeit = (await (await fetchWithTimeout('https://www.jma.go.jp/bosai/amedas/data/latest_time.txt', { headers: UA }, 20_000)).text()).trim();
  const karte = await json(`https://www.jma.go.jp/bosai/amedas/data/map/${jmaZeitstempel(zeit)}.json`);
  const datum = zeit.slice(0, 10);
  const werte = new Map<string, Messwert>();
  for (const [k, v] of Object.entries<any>(karte)) {
    if (!v || !('snow' in v)) continue;
    // JMA: [Wert, Qualitätskennung]; Kennung 0 = normal
    const hs = Array.isArray(v.snow) && v.snow[1] === 0 ? v.snow[0] : null;
    const n24 = Array.isArray(v.snow24h) && v.snow24h[1] === 0 ? v.snow24h[0] : null;
    werte.set(k, { datum, schneehoehe: plausibel(hs, PLAUSIBEL.schneehoeheMax), neuschnee24: plausibel(n24, PLAUSIBEL.neuschnee24Max) });
  }
  return { datum, werte };
}
