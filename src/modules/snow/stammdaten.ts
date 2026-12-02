/**
 * snow/stammdaten — Skigebiete aus stammdaten.json laden und prüfen.
 *
 * Die geografische Erweiterung geschieht ausschließlich über diese Datei
 * (Owner-Auftrag 30.11.2026, Phase 5): ein neuer Eintrag genügt, Messstation
 * und Lawinenregion ordnet `zuordnung.ts` automatisch zu.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type Region = 'europa' | 'nordamerika' | 'japan' | 'international' | 'suedhalbkugel';
export type Kategorie = 'kern' | 'ergaenzend' | 'hidden_gem';

export interface Gebiet {
  id: string;
  name: string;
  land: string;
  region: Region;
  kategorie: Kategorie;
  lat: number;
  lon: number;
  tal: number;
  berg: number;
  pistenKm?: number;
  flaecheAcres?: number;
  lifte?: number;
  /** redaktionelle Einschätzung 1–5 */
  groesse: number;
  piste: number;
  freeride: number;
  infrastruktur: number;
  /** typische Betriebszeit ["MM-TT","MM-TT"] (Nordhalbkugel: über den Jahreswechsel) */
  saison: [string, string];
  flughafen: string[];
  /** grobe Tür-zu-Tür-Reisezeit ab Tuttlingen in Stunden */
  reiseStunden: number;
  anreise: string;
  web: string;
  /** direkter Link auf den offiziellen Pistenplan beim Betreiber (seit 02.12.2026; Plan bleibt © Betreiber, wird nur verlinkt) */
  pistenplan?: string;
}

const REGIONEN = new Set<Region>(['europa', 'nordamerika', 'japan', 'international', 'suedhalbkugel']);
const KATEGORIEN = new Set<Kategorie>(['kern', 'ergaenzend', 'hidden_gem']);
const ID_MUSTER = /^[a-z0-9-]{2,40}$/;
const MMTT = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/**
 * Quellordner des Moduls. Im Gateway läuft der Build aus dist/ — tsc kopiert
 * weder .json noch .sql dorthin, deshalb immer auf src/ zurückführen.
 */
export const MODUL_ORDNER = path.dirname(fileURLToPath(import.meta.url)).replace(`${path.sep}dist${path.sep}src${path.sep}`, `${path.sep}src${path.sep}`);
export const STAMMDATEN_DATEI = path.join(MODUL_ORDNER, 'stammdaten.json');

/** Fernreise = mehr als 8 Stunden Tür zu Tür. Dann gilt die Mindestaufenthalts-Regel (≥ 1 Woche). */
export const FERN_AB_STUNDEN = 8;
export const istFernreise = (g: Pick<Gebiet, 'reiseStunden'>): boolean => g.reiseStunden > FERN_AB_STUNDEN;

/**
 * Bezugshöhe aller Modellwerte: Tal + 70 % der Höhendifferenz. Dort liegt
 * typischerweise der Großteil des Geländes; Bergstation allein überzeichnet
 * Neuschnee, Tal unterzeichnet ihn. Steht in der Detailansicht dabei.
 */
export function bezugsHoehe(g: Pick<Gebiet, 'tal' | 'berg'>): number {
  return Math.round(g.tal + 0.7 * (g.berg - g.tal));
}

/** Prüft einen Eintrag; liefert Fehlertexte (leer = gültig). */
export function pruefeGebiet(g: any): string[] {
  const f: string[] = [];
  const id = String(g?.id ?? '?');
  if (!ID_MUSTER.test(String(g?.id ?? ''))) f.push(`${id}: id ungültig`);
  if (!g?.name) f.push(`${id}: name fehlt`);
  if (!/^[A-Z]{2}$/.test(String(g?.land ?? ''))) f.push(`${id}: land kein ISO-Code`);
  if (!REGIONEN.has(g?.region)) f.push(`${id}: region unbekannt`);
  if (!KATEGORIEN.has(g?.kategorie)) f.push(`${id}: kategorie unbekannt`);
  if (!(Math.abs(g?.lat) <= 90) || !(Math.abs(g?.lon) <= 180)) f.push(`${id}: Koordinaten ungültig`);
  if (!(g?.tal >= -50 && g?.berg > g?.tal && g?.berg < 7000)) f.push(`${id}: Höhen unplausibel`);
  for (const k of ['groesse', 'piste', 'freeride', 'infrastruktur']) {
    if (!(Number.isInteger(g?.[k]) && g[k] >= 1 && g[k] <= 5)) f.push(`${id}: ${k} nicht 1–5`);
  }
  if (!Array.isArray(g?.saison) || g.saison.length !== 2 || !g.saison.every((s: string) => MMTT.test(s))) f.push(`${id}: saison ungültig`);
  if (!(g?.reiseStunden > 0 && g.reiseStunden < 60)) f.push(`${id}: reiseStunden unplausibel`);
  if (!/^https:\/\//.test(String(g?.web ?? ''))) f.push(`${id}: web fehlt`);
  if (g?.pistenplan !== undefined && !/^https:\/\//.test(String(g.pistenplan))) f.push(`${id}: pistenplan kein https-Link`);
  return f;
}

export function ladeStammdaten(datei = STAMMDATEN_DATEI): Gebiet[] {
  const roh = JSON.parse(readFileSync(datei, 'utf-8'));
  const liste: any[] = Array.isArray(roh?.gebiete) ? roh.gebiete : [];
  const fehler = liste.flatMap(pruefeGebiet);
  const ids = new Set<string>();
  for (const g of liste) {
    if (ids.has(g.id)) fehler.push(`${g.id}: doppelt`);
    ids.add(g.id);
  }
  if (fehler.length) throw new Error(`Stammdaten ungültig: ${fehler.slice(0, 5).join('; ')}`);
  return liste as Gebiet[];
}

/**
 * Liegt ein Ortsdatum (YYYY-MM-DD) in der typischen Saison? Nordhalbkugel:
 * Saison läuft über den Jahreswechsel (Beginn > Ende als MM-TT).
 */
export function inSaison(g: Pick<Gebiet, 'saison'>, datum: string): boolean {
  const mt = datum.slice(5, 10);
  const [von, bis] = g.saison;
  return von <= bis ? mt >= von && mt <= bis : mt >= von || mt <= bis;
}

/** Laufende Saison „2026/27" zu einem Datum (Saisonbeginn 1. Juli, Nordhalbkugel). */
export function saisonVon(datum: string): string {
  const j = Number(datum.slice(0, 4));
  const m = Number(datum.slice(5, 7));
  const start = m >= 7 ? j : j - 1;
  return `${start}/${String((start + 1) % 100).padStart(2, '0')}`;
}

/** Saisontag 0…365 ab 1. Juli (für die Klimatologie). */
export function saisonTag(datum: string): number {
  const d = Date.parse(`${datum}T00:00:00Z`);
  const j = Number(datum.slice(0, 4));
  const m = Number(datum.slice(5, 7));
  const start = Date.UTC(m >= 7 ? j : j - 1, 6, 1);
  return Math.round((d - start) / 86_400_000);
}
