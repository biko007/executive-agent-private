/**
 * snow/zuordnung — ordnet jedem Gebiet automatisch Messstation und
 * Lawinenregion zu. Läuft für neue oder geänderte Gebiete und alle 30 Tage
 * erneut; Ergebnis steht in snow_gebiete.zuordnung und in der Detailansicht.
 *
 * Damit braucht ein neues Gebiet nur einen Eintrag in stammdaten.json.
 */
import { bezugsHoehe, type Gebiet } from './stammdaten.js';
import { jmaStationen, naechsteStation, slfStationen, snotelStationen, type Station } from './quellen/messnetz.js';
import { eawsRegionsSuche } from './quellen/lawine.js';

export interface Zuordnung {
  station: (Station & { km: number; hoehenDiff: number }) | null;
  lawinendienst: 'eaws' | 'avalanche.org' | 'avalanche.ca' | null;
  eawsRegion: string | null;
  geprueft: string;
}

export const ZUORDNUNG_TAGE = 30;

const EAWS_LAENDER = new Set(['AT', 'CH', 'DE', 'FR', 'IT', 'AD', 'ES', 'CZ', 'SK', 'PL', 'SI', 'RO', 'NO', 'SE', 'FI', 'IS']);

export function braucht(zuordnungAt: string | null, jetzt: Date): boolean {
  return !zuordnungAt || jetzt.getTime() - Date.parse(zuordnungAt) > ZUORDNUNG_TAGE * 86_400_000;
}

export async function ordneZu(gebiete: Gebiet[], jetzt: Date): Promise<{ ergebnis: Map<string, Zuordnung>; fehler: string[] }> {
  const fehler: string[] = [];
  const ergebnis = new Map<string, Zuordnung>();
  const brauche = (pred: (g: Gebiet) => boolean) => gebiete.some(pred);

  /* Fällt eine Stationsliste aus, bleibt die bisherige Zuordnung der betroffenen
     Gebiete stehen (sie fehlen im Ergebnis) — sonst würde ein Netzfehler die
     Station für 30 Tage löschen (Befund 01.12.2026). */
  const ausgefallen = new Set<string>();
  const laden = async <T>(name: string, f: () => Promise<T>, leer: T): Promise<T> => {
    try { return await f(); } catch (e: any) { fehler.push(`${name}: ${e?.message ?? e}`); ausgefallen.add(name); return leer; }
  };
  const snotel = brauche((g) => g.land === 'US') ? await laden('SNOTEL-Stationen', snotelStationen, [] as Station[]) : [];
  const slf = brauche((g) => ['CH', 'IT', 'AT', 'FR', 'DE'].includes(g.land)) ? await laden('SLF-Stationen', slfStationen, [] as Station[]) : [];
  const jma = brauche((g) => g.land === 'JP') ? await laden('JMA-Stationen', jmaStationen, [] as Station[]) : [];
  const eaws = brauche((g) => EAWS_LAENDER.has(g.land)) ? await eawsRegionsSuche() : { finde: () => null, fehler: [] as string[] };
  fehler.push(...eaws.fehler.map((f) => `EAWS-Regionen ${f}`));

  for (const g of gebiete) {
    const quelle = g.land === 'US' ? 'SNOTEL-Stationen' : g.land === 'JP' ? 'JMA-Stationen' : ['CH', 'IT', 'AT', 'FR', 'DE'].includes(g.land) ? 'SLF-Stationen' : null;
    if ((quelle && ausgefallen.has(quelle)) || (EAWS_LAENDER.has(g.land) && eaws.fehler.length && !eaws.finde(g.lat, g.lon))) continue;
    const ort = { lat: g.lat, lon: g.lon, hoehe: bezugsHoehe(g) };
    let station: Zuordnung['station'] = null;
    if (g.land === 'US') station = naechsteStation(ort, snotel, 15, 900);
    else if (g.land === 'JP') station = naechsteStation(ort, jma, 20, 1200); // JMA-Schneestationen liegen meist im Tal
    else if (slf.length) station = naechsteStation(ort, slf, 15, 900);
    const eawsRegion = EAWS_LAENDER.has(g.land) ? eaws.finde(g.lat, g.lon) : null;
    const lawinendienst = eawsRegion ? 'eaws' : g.land === 'US' ? 'avalanche.org' : g.land === 'CA' ? 'avalanche.ca' : null;
    ergebnis.set(g.id, { station, lawinendienst, eawsRegion, geprueft: jetzt.toISOString() });
  }
  return { ergebnis, fehler };
}
