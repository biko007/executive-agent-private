/**
 * snow/aggregation — aus Stundenreihen werden Tageswerte und Kennzahlen.
 *
 * Reine Funktionen, deterministisch, ohne Netz und ohne Datenbank.
 * Summen über ein Fenster gelten nur, wenn mindestens 90 % der Stunden
 * Werte haben; sonst null (fehlend ≠ 0).
 */
import type { Modell, ModellReihe, OrtErgebnis } from './quellen/openmeteo.js';

export interface Tageswert {
  datum: string;
  neuschnee: number | null;     // cm
  niederschlag: number | null;  // mm
  tmin: number | null;
  tmax: number | null;
  boeenMax: number | null;      // km/h
  nullgradMin: number | null;   // m (tiefster Wert des Tages)
  wolkenTag: number | null;     // % Mittel 09–15 Uhr
  schneehoehe: number | null;   // cm, 12 Uhr
}

export interface ModellKennzahlen {
  modell: Modell;
  n24: number | null; n72: number | null; n7: number | null;
  f24: number | null; f72: number | null; f7: number | null; f8bis14: number | null;
  schneehoeheJetzt: number | null;
  tage: Tageswert[];
}

const VOLL = 0.9;

/** Ortsstunde „YYYY-MM-DDTHH:00" zum Zeitpunkt `jetzt`. */
export function ortsStunde(jetzt: Date, utcOffsetSek: number): string {
  return new Date(jetzt.getTime() + utcOffsetSek * 1000).toISOString().slice(0, 13) + ':00';
}

export function summe(werte: (number | null)[], von: number, bis: number): number | null {
  const a = Math.max(0, von);
  const b = Math.min(werte.length, bis);
  const soll = bis - von;
  if (soll <= 0) return null;
  let s = 0; let da = 0;
  for (let i = a; i < b; i++) {
    const x = werte[i];
    if (x !== null && x !== undefined) { s += x; da++; }
  }
  return da >= soll * VOLL ? Math.round(s * 10) / 10 : null;
}

function rund(x: number | null, stellen = 1): number | null {
  if (x === null) return null;
  const f = 10 ** stellen;
  return Math.round(x * f) / f;
}

export function tageswerte(r: ModellReihe): Tageswert[] {
  const gruppen = new Map<string, number[]>();
  r.zeiten.forEach((t, i) => {
    const d = t.slice(0, 10);
    if (!gruppen.has(d)) gruppen.set(d, []);
    gruppen.get(d)!.push(i);
  });
  const out: Tageswert[] = [];
  for (const [datum, idx] of gruppen) {
    const w = (v: keyof ModellReihe['werte']) => idx.map((i) => r.werte[v][i]).filter((x): x is number => x !== null);
    const sumOderNull = (v: keyof ModellReihe['werte']) => {
      const xs = w(v);
      return xs.length >= idx.length * VOLL ? rund(xs.reduce((a, b) => a + b, 0)) : null;
    };
    const tag = idx.filter((i) => { const h = Number(r.zeiten[i].slice(11, 13)); return h >= 9 && h <= 15; })
      .map((i) => r.werte.cloud_cover[i]).filter((x): x is number => x !== null);
    const mittag = idx.find((i) => r.zeiten[i].slice(11, 13) === '12');
    const tmp = w('temperature_2m');
    const boe = w('wind_gusts_10m');
    const ng = w('freezing_level_height');
    out.push({
      datum,
      neuschnee: sumOderNull('snowfall'),
      niederschlag: sumOderNull('precipitation'),
      tmin: tmp.length ? rund(Math.min(...tmp)) : null,
      tmax: tmp.length ? rund(Math.max(...tmp)) : null,
      boeenMax: boe.length ? rund(Math.max(...boe), 0) : null,
      nullgradMin: ng.length ? Math.round(Math.min(...ng)) : null,
      wolkenTag: tag.length ? Math.round(tag.reduce((a, b) => a + b, 0) / tag.length) : null,
      schneehoehe: mittag !== undefined ? r.werte.snow_depth[mittag] : null,
    });
  }
  return out;
}

export function modellKennzahlen(r: ModellReihe, jetztStunde: string): ModellKennzahlen {
  let i = r.zeiten.indexOf(jetztStunde);
  if (i < 0) {
    // Abrufzeit außerhalb der Reihe: nächstgelegene frühere Stunde
    i = r.zeiten.filter((t) => t <= jetztStunde).length;
  }
  const s = r.werte.snowfall;
  return {
    modell: r.modell,
    n24: summe(s, i - 24, i), n72: summe(s, i - 72, i), n7: summe(s, i - 168, i),
    f24: summe(s, i, i + 24), f72: summe(s, i, i + 72), f7: summe(s, i, i + 168), f8bis14: summe(s, i + 168, i + 336),
    schneehoeheJetzt: i < r.werte.snow_depth.length ? r.werte.snow_depth[Math.max(0, i - 1)] : null,
    tage: tageswerte(r),
  };
}

export function median(xs: (number | null | undefined)[]): number | null {
  const a = xs.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)).sort((p, q) => p - q);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : Math.round(((a[m - 1] + a[m]) / 2) * 10) / 10;
}

export interface Konsens {
  modelle: number;
  n24: number | null; n72: number | null; n7: number | null;
  f24: number | null; f72: number | null; f7: number | null; f8bis14: number | null;
  /** Spannweite der Modelle (max − min) */
  spanne: { f72: number | null; f7: number | null };
  schneehoeheModell: number | null;
  /** Median je Zieltag über die Modelle */
  tage: Tageswert[];
}

export function konsens(km: ModellKennzahlen[]): Konsens {
  const feld = (k: keyof Omit<ModellKennzahlen, 'modell' | 'tage'>) => median(km.map((x) => x[k] as number | null));
  const spanne = (k: 'f72' | 'f7') => {
    const xs = km.map((x) => x[k]).filter((x): x is number => x !== null);
    return xs.length >= 2 ? Math.round((Math.max(...xs) - Math.min(...xs)) * 10) / 10 : null;
  };
  const daten = [...new Set(km.flatMap((x) => x.tage.map((t) => t.datum)))].sort();
  const tage: Tageswert[] = daten.map((datum) => {
    const je = km.map((x) => x.tage.find((t) => t.datum === datum)).filter((t): t is Tageswert => !!t);
    const m = (k: keyof Omit<Tageswert, 'datum'>) => median(je.map((t) => t[k]));
    return {
      datum, neuschnee: m('neuschnee'), niederschlag: m('niederschlag'), tmin: m('tmin'), tmax: m('tmax'),
      boeenMax: m('boeenMax'), nullgradMin: m('nullgradMin'), wolkenTag: m('wolkenTag'), schneehoehe: m('schneehoehe'),
    };
  });
  return {
    modelle: km.length,
    n24: feld('n24'), n72: feld('n72'), n7: feld('n7'),
    f24: feld('f24'), f72: feld('f72'), f7: feld('f7'), f8bis14: feld('f8bis14'),
    spanne: { f72: spanne('f72'), f7: spanne('f7') },
    schneehoeheModell: feld('schneehoeheJetzt'),
    tage,
  };
}

/** Kennzahlen aller Modelle eines Orts zum Zeitpunkt `jetzt`. */
export function auswerten(o: OrtErgebnis, jetzt: Date): { jetztStunde: string; heute: string; modelle: ModellKennzahlen[]; konsens: Konsens } {
  const jetztStunde = ortsStunde(jetzt, o.utcOffsetSek);
  const modelle = o.modelle.map((r) => modellKennzahlen(r, jetztStunde));
  return { jetztStunde, heute: jetztStunde.slice(0, 10), modelle, konsens: konsens(modelle) };
}
