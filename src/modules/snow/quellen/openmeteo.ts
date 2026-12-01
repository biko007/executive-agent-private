/**
 * snow/quellen/openmeteo — Wettermodelle über die Open-Meteo-API.
 *
 * Quelle: https://open-meteo.com (frei für nicht-kommerzielle Nutzung, kein
 * Schlüssel, Attribution CC BY 4.0). Drei voneinander unabhängige
 * Modellzentren in EINEM Abruf: ECMWF IFS (Europa), GFS (NOAA, USA),
 * ICON (DWD). Unabhängigkeit gilt für die Modelle, nicht für den Vermittler —
 * fällt Open-Meteo aus, fehlen alle drei (siehe docs, „Abhängigkeiten").
 *
 * Werte sind MODELLIERT (Vergangenheit: Modellanalyse der letzten 7 Tage)
 * bzw. PROGNOSE (Zukunft). Sie gelten für die Bezugshöhe des Gebiets
 * (Parameter `elevation`; Open-Meteo rechnet Temperatur und Schneefall auf
 * diese Höhe um).
 */
import { fetchWithTimeout, sleep } from '../../../shared/utils/index.js';

export const MODELLE = ['ecmwf_ifs025', 'gfs_seamless', 'icon_seamless'] as const;
export type Modell = typeof MODELLE[number];
export const MODELL_NAME: Record<Modell, string> = {
  ecmwf_ifs025: 'ECMWF IFS', gfs_seamless: 'NOAA GFS', icon_seamless: 'DWD ICON',
};

const STUNDEN_VARIABLEN = ['snowfall', 'precipitation', 'temperature_2m', 'freezing_level_height', 'wind_gusts_10m', 'cloud_cover', 'snow_depth'] as const;
type Variable = typeof STUNDEN_VARIABLEN[number];

export const VERGANGENE_TAGE = 7;
export const PROGNOSE_TAGE = 14;

export interface Ort { id: string; lat: number; lon: number; hoehe: number }

/** Stundenreihe eines Modells an einem Ort (Ortszeit). Fehlwerte = null. */
export interface ModellReihe {
  modell: Modell;
  zeiten: string[];                 // 'YYYY-MM-DDTHH:MM' Ortszeit
  werte: Record<Variable, (number | null)[]>;
}

export interface OrtErgebnis {
  id: string;
  zeitzone: string;
  utcOffsetSek: number;
  modelle: ModellReihe[];
}

export function baueUrl(orte: Ort[]): string {
  const p = new URLSearchParams({
    latitude: orte.map((o) => o.lat.toFixed(4)).join(','),
    longitude: orte.map((o) => o.lon.toFixed(4)).join(','),
    elevation: orte.map((o) => String(o.hoehe)).join(','),
    hourly: STUNDEN_VARIABLEN.join(','),
    models: MODELLE.join(','),
    past_days: String(VERGANGENE_TAGE),
    forecast_days: String(PROGNOSE_TAGE),
    timezone: 'auto',
    wind_speed_unit: 'kmh',
    precipitation_unit: 'mm',
  });
  return `https://api.open-meteo.com/v1/forecast?${p.toString()}`;
}

/** Zahl oder null — Open-Meteo liefert null für Zeiten außerhalb des Modellhorizonts. */
const n = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);

/** Wandelt die Antwort für einen Ort in Modellreihen; Einheiten: snowfall cm, snow_depth m → cm. */
export function parseOrt(id: string, roh: any): OrtErgebnis {
  const h = roh?.hourly ?? {};
  const zeiten: string[] = Array.isArray(h.time) ? h.time : [];
  const modelle: ModellReihe[] = [];
  for (const m of MODELLE) {
    const werte = {} as Record<Variable, (number | null)[]>;
    let irgendwas = false;
    for (const v of STUNDEN_VARIABLEN) {
      const reihe: unknown[] = Array.isArray(h[`${v}_${m}`]) ? h[`${v}_${m}`] : [];
      werte[v] = zeiten.map((_, i) => {
        const x = n(reihe[i]);
        if (x === null) return null;
        irgendwas = true;
        return v === 'snow_depth' ? Math.round(x * 1000) / 10 : x;
      });
    }
    if (irgendwas) modelle.push({ modell: m, zeiten, werte });
  }
  return { id, zeitzone: String(roh?.timezone ?? 'GMT'), utcOffsetSek: Number(roh?.utc_offset_seconds ?? 0), modelle };
}

/**
 * Ruft eine Gruppe von Orten ab. Drei Versuche mit wachsender Pause bei
 * vorübergehenden Fehlern (429/5xx/Netz); ein 400 ist endgültig.
 */
export async function holeGruppe(orte: Ort[], abruf: typeof fetchWithTimeout = fetchWithTimeout): Promise<OrtErgebnis[]> {
  const url = baueUrl(orte);
  let letzter = '';
  for (let versuch = 1; versuch <= 3; versuch++) {
    try {
      const res = await abruf(url, { headers: { 'User-Agent': 'bikosoc-snow-monitor/1.0' } }, 60_000);
      if (res.ok) {
        const daten: any = await res.json();
        const liste = Array.isArray(daten) ? daten : [daten];
        if (liste.length !== orte.length) throw new Error(`Antwort mit ${liste.length} statt ${orte.length} Orten`);
        return orte.map((o, i) => parseOrt(o.id, liste[i]));
      }
      letzter = `HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 160)}`;
      if (res.status === 400) break;
    } catch (e: any) {
      letzter = e?.message ?? String(e);
    }
    if (versuch < 3) await sleep(5_000 * versuch);
  }
  throw new Error(`Open-Meteo: ${letzter}`);
}

/** Alle Orte in Gruppen zu je `gruppe`; fehlgeschlagene Gruppen melden ihre Orte als Fehler. */
export async function holeAlle(orte: Ort[], gruppe = 20, abruf?: typeof fetchWithTimeout): Promise<{ ergebnisse: OrtErgebnis[]; fehler: Array<{ id: string; meldung: string }> }> {
  const ergebnisse: OrtErgebnis[] = [];
  const fehler: Array<{ id: string; meldung: string }> = [];
  for (let i = 0; i < orte.length; i += gruppe) {
    const teil = orte.slice(i, i + gruppe);
    try {
      ergebnisse.push(...await holeGruppe(teil, abruf));
    } catch (e: any) {
      for (const o of teil) fehler.push({ id: o.id, meldung: e?.message ?? String(e) });
    }
    // Rücksicht auf die freie API: kurze Pause zwischen den Gruppen.
    if (i + gruppe < orte.length) await sleep(1_500);
  }
  return { ergebnisse, fehler };
}
