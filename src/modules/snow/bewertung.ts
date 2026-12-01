/**
 * snow/bewertung — Snow & Ski Score, Travel Opportunity Score, Snow Anomaly Score.
 *
 * Deterministisch, ohne KI, vollständig nachvollziehbar: jede Bewertung legt
 * ihre Teilwerte, Gewichte, Deckel und Hinweise in `begruendung` ab; die
 * Rechenregeln stehen in docs/snow-monitor.md, Abschnitt „Bewertung".
 *
 * Fehlende Daten:
 *   - Ein fehlender Eingangswert ist NIE 0. Der zugehörige Teil fällt aus der
 *     Gewichtung, die übrigen Teile werden neu normiert.
 *   - Damit Lücken nicht zu hohen Werten führen, wird das Ergebnis mit der
 *     Abdeckung q (Anteil der vorhandenen Gewichte) gedämpft:
 *       Score = Rohwert × (0,6 + 0,4 × q)
 *     Bei voller Abdeckung bleibt der Rohwert, bei halber sinkt er um 20 %.
 *
 * Lawinen: Die Warnstufe deckelt NUR den Tiefschnee-Teil (Stufe 3 → max. 75,
 * Stufe 4 → max. 45, Stufe 5 → max. 25). Neuschnee kann das nicht ausgleichen.
 */
import type { Tageswert } from './aggregation.js';
import { istFernreise, type Gebiet } from './stammdaten.js';
import type { Gewichte } from './einstellungen.js';

export interface Kennzahlen {
  datum: string;                 // Ortsdatum des Gebiets
  inSaison: boolean;
  hoeheBezug: number;
  modell: {
    anzahl: number;
    n24: number | null; n72: number | null; n7: number | null;
    f24: number | null; f72: number | null; f7: number | null; f8bis14: number | null;
    spanneF72: number | null; spanneF7: number | null;
    schneehoehe: number | null;
    /** Einzelwerte je Modell für die Anzeige */
    jeModell: Array<{ modell: string; n72: number | null; f72: number | null; f7: number | null }>;
  };
  messung: {
    station: { netz: string; id: string; name: string; km: number; hoehe: number } | null;
    schneehoehe: number | null;
    /** Zuwachs der gemessenen Schneehöhe (nur positiv, ohne Setzung bereinigt) */
    zuwachs72: number | null;
    zuwachs7: number | null;
    /** gemessener Neuschnee 24 h (nur JMA) */
    neuschnee24: number | null;
    messDatum: string | null;
  };
  /** Konsens-Tageswerte ab heute (Prognose) */
  tage: Tageswert[];
  lawine: { stufe: number | null; quelle: string | null; region: string | null; dienstVorhanden: boolean };
  klima: { perzentilN7: number | null; saisonSumme: number | null; saisonMittelBisher: number | null; saisonVerhaeltnis: number | null } | null;
  datenAlterStunden: number;
}

export interface Fenster {
  guteTage: number;
  powderTage: number;
  /** bester Skitag (Ortsdatum) innerhalb 7 Tagen */
  besterTag: string | null;
  anreiseTag: string | null;
  aufenthaltTage: number;
  tage: Array<{ datum: string; gut: boolean; powder: boolean; regen: boolean; grund: string }>;
}

export interface Teil { gewicht: number; wert: number | null; text: string }
export interface Bewertung {
  ski: number; piste: number; tiefschnee: number; travel: number;
  anomalie: number | null;
  datenqualitaet: number;
  prognosesicherheit: number | null;
  fenster: Fenster;
  begruendung: {
    piste: Record<string, Teil>;
    tiefschnee: Record<string, Teil>;
    travel: Record<string, Teil>;
    anomalie: Record<string, Teil> | null;
    abdeckung: { piste: number; tiefschnee: number; travel: number };
    deckel: string[];
    hinweise: string[];
  };
}

/* ── Hilfen ───────────────────────────────────────────────────────────── */

export const begrenze = (x: number, a = 0, b = 1): number => Math.min(b, Math.max(a, x));
/** Linear zwischen (x0 → 0) und (x1 → 1); x1 < x0 kehrt die Richtung um. */
export const linear = (x: number, x0: number, x1: number): number => begrenze((x - x0) / (x1 - x0));

/** Gewichtete Summe nur über vorhandene Teile; liefert Rohwert (0–100) und Abdeckung q. */
export function gewichtet(teile: Record<string, Teil>): { roh: number; q: number } {
  let s = 0; let w = 0; let alle = 0;
  for (const t of Object.values(teile)) {
    alle += t.gewicht;
    if (t.wert === null) continue;
    s += t.gewicht * t.wert; w += t.gewicht;
  }
  if (w === 0 || alle === 0) return { roh: 0, q: 0 };
  return { roh: (s / w) * 100, q: w / alle };
}

export const gedaempft = (roh: number, q: number): number => Math.round(roh * (0.6 + 0.4 * q));

const r1 = (x: number | null) => (x === null ? 'fehlt' : `${Math.round(x)}`);

/** Beste verfügbare Schneehöhe: Messung vor Modell. */
export function besteSchneehoehe(k: Kennzahlen): { wert: number | null; art: 'gemessen' | 'modelliert' | null } {
  const mess = k.messung.schneehoehe;
  const modell = k.modell.schneehoehe;
  /* Station mehr als 400 m unter der Bezugshöhe (typisch JMA im Tal): die
     Messung ist eine Untergrenze für den Berg, kein Ersatz. */
  const tal = k.messung.station !== null && k.messung.station.hoehe < k.hoeheBezug - 400;
  if (mess !== null && tal && modell !== null && modell > mess) return { wert: modell, art: 'modelliert' };
  if (mess !== null) return { wert: mess, art: 'gemessen' };
  if (modell !== null) return { wert: modell, art: 'modelliert' };
  return { wert: null, art: null };
}

/** Regen an der Bezugshöhe: nennenswerter Niederschlag bei Nullgradgrenze deutlich darüber. */
export function regenTag(t: Tageswert, hoeheBezug: number): boolean {
  if (t.niederschlag === null || t.niederschlag < 3) return false;
  if (t.nullgradMin !== null) return t.nullgradMin > hoeheBezug + 200;
  return t.tmax !== null && t.tmax > 2;
}

/* ── Skifenster ───────────────────────────────────────────────────────── */

export function skifenster(k: Kennzahlen, fern: boolean): Fenster {
  const hsBest = besteSchneehoehe(k);
  const hs = hsBest.wert;
  const ab = k.tage.filter((t) => t.datum >= k.datum).slice(0, 7);
  const tage = ab.map((t, i) => {
    const regen = regenTag(t, k.hoeheBezug);
    /* Neuschnee der 48 h vor dem Skitag. Für heute zählt der modellierte
       Neuschnee der letzten 24 h; für morgen dazu der Schneefall von heute. */
    const n24 = k.modell.n24 ?? 0;
    const vorher = i === 0 ? n24
      : i === 1 ? (ab[0].neuschnee ?? 0) + n24
      : (ab[i - 1].neuschnee ?? 0) + (ab[i - 2].neuschnee ?? 0);
    const windOk = t.boeenMax === null || t.boeenMax <= 70;
    const warmOk = t.tmax === null || t.tmax <= 3;
    /* Modellierte Schneehöhe ist ein Gitterzellenwert und im Gebirge oft zu
       niedrig; ohne Messung gilt deshalb eine mildere Schwelle, oder frischer
       Schnee (≥ 30 cm in 7 Tagen) trägt allein. */
    const basisOk = hs === null ? true
      : hsBest.art === 'gemessen' ? hs >= 40
      : hs >= 20 || (k.modell.n7 ?? 0) >= 30;
    const gut = k.inSaison && windOk && warmOk && basisOk && !regen;
    const powder = gut && vorher >= 15 && (t.wolkenTag === null || t.wolkenTag <= 50);
    const grund = !k.inSaison ? 'außerhalb Saison' : regen ? 'Regen' : !windOk ? `Böen ${t.boeenMax} km/h` : !warmOk ? `Tmax ${t.tmax} °C` : !basisOk ? 'zu wenig Schnee' : powder ? `Powder (${Math.round(vorher)} cm in 48 h, sonnig)` : 'gut';
    return { datum: t.datum, gut, powder, regen, grund };
  });
  const guteTage = tage.filter((t) => t.gut).length;
  const powderTage = tage.filter((t) => t.powder).length;
  const bester = tage.find((t) => t.powder) ?? tage.find((t) => t.gut) ?? null;
  const versatz = fern ? 2 : 1;
  const anreise = bester ? new Date(Date.parse(`${bester.datum}T00:00:00Z`) - versatz * 86_400_000).toISOString().slice(0, 10) : null;
  return {
    guteTage, powderTage,
    besterTag: bester?.datum ?? null,
    // Anreise nie in der Vergangenheit
    anreiseTag: anreise && anreise < k.datum ? k.datum : anreise,
    aufenthaltTage: fern ? Math.max(7, guteTage) : Math.max(2, Math.min(5, guteTage)),
    tage,
  };
}

/* ── Snow & Ski Score ─────────────────────────────────────────────────── */

export function teileNeuschnee(k: Kennzahlen): number | null {
  const { n72, n7 } = k.modell;
  if (n72 === null && n7 === null) return null;
  return begrenze(0.6 * ((n72 ?? 0) / 50) + 0.4 * ((n7 ?? n72 ?? 0) / 100));
}

export function teilQualitaet(k: Kennzahlen): { wert: number | null; text: string } {
  const drei = k.tage.filter((t) => t.datum >= k.datum).slice(0, 3);
  const tmax = drei.map((t) => t.tmax).filter((x): x is number => x !== null);
  if (!tmax.length) return { wert: null, text: 'Temperatur fehlt' };
  const mittel = tmax.reduce((a, b) => a + b, 0) / tmax.length;
  let w = linear(mittel, 4, -3);
  const regen = drei.some((t) => regenTag(t, k.hoeheBezug));
  if (regen) w *= 0.4;
  return { wert: w, text: `Tmax Ø ${mittel.toFixed(1)} °C an ${k.hoeheBezug} m${regen ? ', Regenrisiko' : ''}` };
}

export function teilWind(k: Kennzahlen): { wert: number | null; text: string } {
  const boe = k.tage.filter((t) => t.datum >= k.datum).slice(0, 3).map((t) => t.boeenMax).filter((x): x is number => x !== null);
  if (!boe.length) return { wert: null, text: 'Wind fehlt' };
  const max = Math.max(...boe);
  return { wert: linear(max, 100, 40), text: `Böen bis ${Math.round(max)} km/h (3 Tage)` };
}

export function lawinenDeckel(stufe: number | null): number {
  if (stufe === null) return 100;
  return stufe >= 5 ? 25 : stufe === 4 ? 45 : stufe === 3 ? 75 : 100;
}

export function sicherheitPrognose(k: Kennzahlen): number | null {
  const m = k.modell.anzahl;
  if (m === 0) return null;
  let s = m >= 3 ? 85 : m === 2 ? 70 : 45;
  if (k.modell.spanneF72 !== null) {
    const rel = k.modell.spanneF72 / ((k.modell.f72 ?? 0) + 10);
    s -= Math.min(40, rel * 40);
  }
  if (k.datenAlterStunden > 18) s -= 20;
  return Math.round(begrenze(s, 0, 100));
}

export function datenqualitaet(k: Kennzahlen): number {
  let q = 0;
  if (k.modell.anzahl >= 2) q += 30; else if (k.modell.anzahl === 1) q += 15;
  if (k.messung.schneehoehe !== null || k.messung.neuschnee24 !== null) q += 25;
  if (!k.lawine.dienstVorhanden || k.lawine.stufe !== null) q += 15;
  if (k.klima?.perzentilN7 != null) q += 15;
  if (k.datenAlterStunden <= 18) q += 15;
  return q;
}

export function anomalie(k: Kennzahlen): { wert: number | null; teile: Record<string, Teil> | null } {
  if (!k.klima) return { wert: null, teile: null };
  const p = k.klima.perzentilN7;
  const r = k.klima.saisonVerhaeltnis;
  const mittel = k.klima.saisonMittelBisher ?? 0;
  // Frühe Saison: Verhältnis auf kleinem Mittel ist unzuverlässig → geringeres Gewicht
  const wSaison = 0.4 * begrenze(mittel / 50);
  const teile: Record<string, Teil> = {
    neuschnee7: { gewicht: 0.6, wert: p === null ? null : p / 100, text: p === null ? 'fehlt' : `7-Tage-Neuschnee im ${p}. Perzentil der Saisonzeit (ERA5 2011–2026)` },
    saison: { gewicht: wSaison, wert: r === null ? null : begrenze(0.5 + (r - 1) * 0.5), text: r === null ? 'fehlt' : `Saison bisher ${Math.round((r) * 100)} % des Mittels (${Math.round(k.klima.saisonSumme ?? 0)} / ${Math.round(mittel)} cm)` },
  };
  const { roh, q } = gewichtet(teile);
  if (q === 0) return { wert: null, teile };
  let wert = Math.round(roh);
  // Hohes Perzentil auf sehr kleinen Mengen ist nicht außergewöhnlich für eine Reise
  if ((k.modell.n7 ?? 0) < 15) wert = Math.min(wert, 60);
  return { wert, teile };
}

/** Reisezeit → Erreichbarkeit 0–1 (≤ 3 h = 1, 8 h = 0,6, 16 h = 0,35, ≥ 24 h = 0,2). */
export function erreichbarkeit(stunden: number): number {
  const punkte: Array<[number, number]> = [[0, 1], [3, 1], [8, 0.6], [16, 0.35], [24, 0.2]];
  for (let i = 1; i < punkte.length; i++) {
    const [x0, y0] = punkte[i - 1]; const [x1, y1] = punkte[i];
    if (stunden <= x1) return y0 + ((stunden - x0) / (x1 - x0)) * (y1 - y0);
  }
  return 0.2;
}

export function bewerte(g: Gebiet, k: Kennzahlen, gw: Gewichte): Bewertung {
  const deckel: string[] = [];
  const hinweise: string[] = [];
  const fern = istFernreise(g);
  const hs = besteSchneehoehe(k);
  const neu = teileNeuschnee(k);
  const qual = teilQualitaet(k);
  const wind = teilWind(k);
  const basis = hs.wert === null ? null : linear(hs.wert, 20, 150);
  const prognose = k.modell.f7 === null ? null : begrenze(k.modell.f7 / 80);
  const saisonWert = !k.inSaison ? 0 : hs.wert !== null && hs.wert < 30 ? 0.3 : 1;
  const hsText = hs.wert === null ? 'fehlt' : `${Math.round(hs.wert)} cm (${hs.art})`;

  const piste: Record<string, Teil> = {
    basis: { gewicht: 35, wert: basis, text: `Schneehöhe ${hsText}` },
    qualitaet: { gewicht: 20, wert: qual.wert, text: qual.text },
    wind: { gewicht: 15, wert: wind.wert, text: wind.text },
    betrieb: { gewicht: 15, wert: saisonWert, text: k.inSaison ? 'in typischer Saison (Öffnungsgrad nicht maschinenlesbar verfügbar)' : 'außerhalb der typischen Saison' },
    neuschnee: { gewicht: 15, wert: k.modell.n7 === null ? null : begrenze(k.modell.n7 / 40), text: `Neuschnee 7 T ${r1(k.modell.n7)} cm (modelliert)` },
  };
  const freerideFaktor = 0.6 + 0.1 * g.freeride; // 0,7 … 1,1
  const tief: Record<string, Teil> = {
    neuschnee: { gewicht: 45, wert: neu === null ? null : begrenze(neu * freerideFaktor), text: `Neuschnee 72 h ${r1(k.modell.n72)} cm, 7 T ${r1(k.modell.n7)} cm (modelliert); Freeride-Gelände ${g.freeride}/5` },
    qualitaet: { gewicht: 20, wert: qual.wert, text: qual.text },
    prognose: { gewicht: 15, wert: prognose, text: `Prognose 7 T ${r1(k.modell.f7)} cm` },
    basis: { gewicht: 10, wert: basis, text: `Schneehöhe ${hsText}` },
    wind: { gewicht: 10, wert: wind.wert, text: wind.text },
  };
  const p = gewichtet(piste);
  const t = gewichtet(tief);
  let pisteScore = gedaempft(p.roh, p.q);
  let tiefScore = gedaempft(t.roh, t.q);

  const ld = lawinenDeckel(k.lawine.stufe);
  if (tiefScore > ld) {
    deckel.push(`Tiefschnee auf ${ld} gedeckelt: Lawinenwarnstufe ${k.lawine.stufe} (${k.lawine.quelle ?? 'Warndienst'})`);
    tiefScore = ld;
  }
  if (k.lawine.stufe !== null && k.lawine.stufe >= 3) hinweise.push(`Lawinenstufe ${k.lawine.stufe}: Tiefschnee nur im gesicherten Gelände bzw. mit Ausbildung/Führung`);
  if (k.lawine.dienstVorhanden === false) hinweise.push('Keine maschinenlesbare offizielle Lawinenwarnung für diese Region – vor Ort prüfen');

  if (!k.inSaison) {
    deckel.push('Außerhalb der typischen Saison: Ski- und Travel-Score stark gedeckelt');
    pisteScore = Math.min(pisteScore, 30);
    tiefScore = Math.min(tiefScore, 30);
  }
  const a = gw.tiefschneeAnteil;
  const ski = Math.round((1 - a) * pisteScore + a * tiefScore);

  const sicher = sicherheitPrognose(k);
  const dq = datenqualitaet(k);
  const an = anomalie(k);
  const fenster = skifenster(k, fern);

  const tw = gw.travel;
  const travel: Record<string, Teil> = {
    ski: { gewicht: tw.ski, wert: ski / 100, text: `Snow & Ski Score ${ski}` },
    fenster: { gewicht: tw.fenster, wert: begrenze(fenster.guteTage / 5) * 0.7 + begrenze(fenster.powderTage / 2) * 0.3, text: `${fenster.guteTage} gute Skitage, ${fenster.powderTage} Powdertage in 7 Tagen` },
    groesse: { gewicht: tw.groesse, wert: ((g.groesse - 1) / 4) * 0.6 + ((g.infrastruktur - 1) / 4) * 0.4, text: `Größe ${g.groesse}/5, Infrastruktur ${g.infrastruktur}/5` },
    erreichbarkeit: { gewicht: tw.erreichbarkeit, wert: erreichbarkeit(g.reiseStunden), text: `ca. ${g.reiseStunden} h ab Tuttlingen` },
    sicherheit: { gewicht: tw.sicherheit, wert: sicher === null ? null : (sicher * 0.6 + dq * 0.4) / 100, text: `Prognosesicherheit ${sicher ?? 'fehlt'}, Datenqualität ${dq}` },
    besonderheit: { gewicht: tw.besonderheit, wert: an.wert === null ? null : an.wert / 100, text: an.wert === null ? 'Anomalie fehlt (keine Klimatologie)' : `Snow Anomaly Score ${an.wert}` },
  };
  const tr = gewichtet(travel);
  let travelScore = gedaempft(tr.roh, tr.q);

  if (!k.inSaison) travelScore = Math.min(travelScore, 20);
  if (travelScore > ski + 15) {
    deckel.push(`Travel auf Ski-Score + 15 gedeckelt (${ski + 15}): Reise lohnt nicht ohne gute Skibedingungen`);
    travelScore = ski + 15;
  }
  if (fern) {
    const nachhaltig = ((hs.wert ?? 0) >= 80 || (k.klima?.saisonVerhaeltnis ?? 0) >= 1) && fenster.guteTage >= 4;
    if (!nachhaltig && travelScore > 60) {
      deckel.push('Fernreise auf 60 gedeckelt: keine Woche mit tragfähiger Basis und ≥ 4 guten Skitagen absehbar');
      travelScore = 60;
    }
    hinweise.push('Fernreise: Aufenthalt ≥ 1 Woche; einzelner Schneetag reicht nicht');
  }
  if (g.kategorie === 'hidden_gem') hinweise.push('Weniger bekanntes Ziel: Einreise, Sicherheitslage (Auswärtiges Amt), Unterkunft und Liftbetrieb vor Buchung prüfen');
  if (k.datenAlterStunden > 18) hinweise.push(`Daten ${Math.round(k.datenAlterStunden)} h alt – veraltet`);

  return {
    ski, piste: pisteScore, tiefschnee: tiefScore, travel: Math.max(0, Math.min(100, travelScore)),
    anomalie: an.wert, datenqualitaet: dq, prognosesicherheit: sicher, fenster,
    begruendung: {
      piste, tiefschnee: tief, travel, anomalie: an.teile,
      abdeckung: { piste: Math.round(p.q * 100), tiefschnee: Math.round(t.q * 100), travel: Math.round(tr.q * 100) },
      deckel, hinweise,
    },
  };
}
