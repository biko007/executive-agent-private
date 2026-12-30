/**
 * mein-jahr/geo — Ortsprüfungen ohne fremden Dienst (Owner-Auftrag „Mein Jahr“, 30.12.2026).
 *
 * Kein Standortpunkt verlässt den Server: Uferlinie und Ländergrenzen liegen als Dateien im Modul.
 *   daten/bodensee.json     OpenStreetMap-Relation 1156846 „Bodensee“ (Außenring + 37 Inseln), © OSM-Mitwirkende, ODbL
 *   daten/laender.json.gz   Natural Earth 1:10m Admin 0 Countries (gemeinfrei), auf 3 Nachkommastellen (≈ 100 m) gerundet
 * An Landesgrenzen kann ein Punkt deshalb um rund 100 m falsch liegen; das steht auf der Seite.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

/** Im Gateway läuft der Build aus dist/ — die Datendateien liegen nur unter src/ (wie snow/stammdaten.ts). */
const ORDNER = path.join(path.dirname(fileURLToPath(import.meta.url))
  .replace(`${path.sep}dist${path.sep}src${path.sep}`, `${path.sep}src${path.sep}`), 'daten');

type Ring = [number, number][];
interface See { aussen: Ring[]; innen: Ring[] }
interface Land { iso: string; name: string; bbox: [number, number, number, number]; poly: Ring[][] }

let see: See | null = null;
let laender: Land[] | null = null;
const landCache = new Map<string, { iso: string; name: string } | null>();

/** Strahlverfahren: liegt (x, y) im Ring? x = Länge, y = Breite. */
export function imRing(x: number, y: number, ring: Ring): boolean {
  let drin = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]; const [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) drin = !drin;
  }
  return drin;
}

function ladeSee(): See {
  if (!see) see = JSON.parse(fs.readFileSync(path.join(ORDNER, 'bodensee.json'), 'utf-8')) as See;
  return see;
}
function ladeLaender(): Land[] {
  if (!laender) laender = (JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ORDNER, 'laender.json.gz'))).toString('utf-8')) as { laender: Land[] }).laender;
  return laender;
}

/** Liegt der Punkt auf der Wasserfläche des Bodensees (Inseln ausgenommen)? */
export function aufBodensee(lat: number, lon: number): boolean {
  if (lat < 47.45 || lat > 47.85 || lon < 8.85 || lon > 9.8) return false;
  const s = ladeSee();
  if (!s.aussen.some((r) => imRing(lon, lat, r))) return false;
  return !s.innen.some((r) => imRing(lon, lat, r));
}

/** Land des Punkts (deutscher Name, ISO-Kürzel) oder null (Meer, See ohne Grenzziehung, Lücke der Karte). */
export function landVon(lat: number, lon: number): { iso: string; name: string } | null {
  const k = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  if (landCache.has(k)) return landCache.get(k)!;
  let treffer: { iso: string; name: string } | null = null;
  for (const l of ladeLaender()) {
    const [x0, y0, x1, y1] = l.bbox;
    if (lon < x0 || lon > x1 || lat < y0 || lat > y1) continue;
    if (l.poly.some((p) => imRing(lon, lat, p[0]) && !p.slice(1).some((h) => imRing(lon, lat, h)))) { treffer = { iso: l.iso, name: l.name }; break; }
  }
  landCache.set(k, treffer);
  return treffer;
}

/** Entfernung in km (Haversine). */
export function km(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const r = (g: number) => (g * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

/** Deutscher Ländername zum ISO-Kürzel (für Reisen aus dem Reiter Reisen ohne Standortpunkte). */
export function landName(iso: string): string | null {
  return ladeLaender().find((l) => l.iso === iso)?.name ?? null;
}
