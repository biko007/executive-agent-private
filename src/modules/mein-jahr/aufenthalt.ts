/**
 * mein-jahr/aufenthalt — jeder Tag genau ein Ort: Zuhause, Boot oder Reise (Owner-Auftrag 30.12.2026).
 *
 * OBERSTE REGEL „Es muss stimmen“: Ein Tag bekommt nur dann einen Ort, wenn eine benennbare Quelle ihn trägt;
 * sonst bleibt er „offen“. Eine Eingabe des Owners geht jeder Ableitung vor.
 *
 * Quellen (in dieser Reihenfolge):
 *   1. Owner-Eingabe im Reiter „Mein Jahr“ (system_settings „mein_jahr“)
 *   2. iPhone-Standortpunkte (location_events, Kurzbefehl, ab 26.02.2026)
 *   3. Reise im Reiter „Reisen“ (artifacts/personal/travel) — nur für Tage ohne Standortpunkte
 *   Kartenumsätze im Ausland sind nur ein HINWEIS auf offenen Tagen (Online-Kauf oder Vorkasse möglich), nie eine Ableitung.
 *
 * Regel (in einem Satz auf der Seite, Owner entscheidet, ob sie bleibt):
 *   Ein Tag zählt als Reise, wenn die Nacht davor oder danach auswärts war (An- und Abreisetag sind Reisetage);
 *   sonst als Boot, wenn Sie an dem Tag auf dem Bodensee oder am Liegeplatz waren; sonst als Zuhause, wenn die Nacht zu Hause war.
 *
 * Nachtort = erster Standortpunkt des Folgetags vor 10:00, ersatzweise letzter Punkt des Tags ab 20:00 (Europe/Berlin).
 */
import { aufBodensee, km, landVon } from './geo.js';

export type Ort = 'zuhause' | 'boot' | 'reise';
export type TagOrt = Ort | 'offen' | 'kuenftig';
export type NachtArt = 'zuhause' | 'boot' | 'auswaerts';

export interface Punkt { datum: string; uhr: string; lat: number; lon: number; hoehe: number | null; label: string }
export interface ReiseEintrag { id: string; name: string; start: string; ende: string; land: string | null }
export interface Korrektur { ort: Ort; zeit: string; von: string }
export interface Konfig {
  zuhause: { lat: number; lon: number; radiusKm: number; name: string };
  liegeplatz: { lat: number; lon: number; radiusKm: number; name: string };
}

export interface Tag {
  datum: string;
  ort: TagOrt;
  /** Was die Daten allein ergeben hätten (bei Owner-Eingabe zum Vergleich). */
  abgeleitet: TagOrt;
  quelle: string;
  korrigiert: boolean;
  nacht: { art: NachtArt; uhr: string; datum: string; label: string } | null;
  laender: { iso: string; name: string }[];
  orte: string[];
  punkte: number;
  aufWasser: { uhr: string; label: string; kmVomLiegeplatz: number }[];
  hinweise: string[];
}

export const REGEL_SATZ = 'Ein Tag zählt als Reise, wenn die Nacht davor oder danach auswärts war – An- und Abreisetag sind also beide Reisetage. '
  + 'Sonst zählt er als Boot, wenn Sie an dem Tag auf dem Bodensee oder am Liegeplatz waren, sonst als Zuhause, wenn die Nacht zu Hause war. '
  + 'Ohne solche Angaben bleibt der Tag offen.';

/** Ort des Owners: Zelterweg 5, Tuttlingen (Rechnungsanschrift, z. B. Hetzner 085001486030); häufigster Nachtpunkt der Standortdaten. */
export const VORGABE_KONFIG: Konfig = {
  zuhause: { lat: 47.98526, lon: 8.84492, radiusKm: 3, name: 'Tuttlingen, Zelterweg 5' },
  /* Liegeplatz Cranchi T 43: häufigster Standortpunkt auf dem Wasser (47,8023 / 9,0353, Bodman); Beiboot-Stammdaten:
     „gewöhnlicher Standort Bodman, Gräfliches Rentamt“. 300 m Umkreis fassen Steg und Hafenmole. */
  liegeplatz: { lat: 47.8023, lon: 9.0353, radiusKm: 0.3, name: 'Liegeplatz Bodman' },
};

export const naechsterTag = (d: string, n = 1): string => {
  const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10);
};
export function tageDesJahres(jahr: number): string[] {
  const aus: string[] = [];
  for (let d = `${jahr}-01-01`; d.startsWith(String(jahr)); d = naechsterTag(d)) aus.push(d);
  return aus;
}
const dt = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.`;

export function amBoot(p: { lat: number; lon: number }, k: Konfig): boolean {
  return aufBodensee(p.lat, p.lon) || km(p, k.liegeplatz) <= k.liegeplatz.radiusKm;
}
export function nachtArt(p: Punkt, k: Konfig): NachtArt {
  if (amBoot(p, k)) return 'boot';
  return km(p, k.zuhause) <= k.zuhause.radiusKm ? 'zuhause' : 'auswaerts';
}

/** Nachtort zum Tag d (Nacht von d auf d+1). */
export function nachtpunkt(d: string, jeTag: Map<string, Punkt[]>): Punkt | null {
  const morgen = (jeTag.get(naechsterTag(d)) ?? []).filter((p) => p.uhr < '10:00');
  if (morgen.length) return morgen[0];
  const abend = (jeTag.get(d) ?? []).filter((p) => p.uhr >= '20:00');
  return abend.length ? abend[abend.length - 1] : null;
}

/** Minuten seit Epoche für Datum + Uhrzeit (Berliner Wanduhr; für Geschwindigkeiten genügt das). */
const minuten = (p: Punkt) => Date.parse(`${p.datum}T${p.uhr}:00Z`) / 60000;
/**
 * Verwirft einzelne Fehlortungen: Ein Punkt, der einen Umweg über mehr als das Doppelte der direkten Strecke erzwingt
 * und dafür schneller als ein Flugzeug (> 1.000 km/h) wäre, ist keine echte Position.
 * Befund 25.11.2026 15:00: Punkt in Myanmar zwischen Los Angeles (03:41) und Tuttlingen (18:00).
 */
export function ohneAusreisser(punkte: Punkt[]): Punkt[] {
  return punkte.filter((p, i) => {
    const a = punkte[i - 1]; const b = punkte[i + 1];
    if (!a || !b) return true;
    const d1 = km(a, p); const d2 = km(p, b);
    const v = Math.max(d1 / Math.max((minuten(p) - minuten(a)) / 60, 0.1), d2 / Math.max((minuten(b) - minuten(p)) / 60, 0.1));
    return !(d1 + d2 > 2 * km(a, b) + 300 && v > 1000);
  });
}
const ortText = (p: Punkt) => p.label || `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}`;

export function tageAbleiten(eingabe: {
  jahr: number; heute: string; punkte: Punkt[]; reisen: ReiseEintrag[];
  korrekturen: Record<string, Korrektur>; hinweise: Record<string, string[]>; konfig?: Konfig;
}): Tag[] {
  const k = eingabe.konfig ?? VORGABE_KONFIG;
  const jeTag = new Map<string, Punkt[]>();
  for (const p of ohneAusreisser([...eingabe.punkte].sort((a, b) => (a.datum + a.uhr).localeCompare(b.datum + b.uhr)))) {
    const l = jeTag.get(p.datum) ?? []; l.push(p); jeTag.set(p.datum, l);
  }
  const nacht = (d: string) => { const p = nachtpunkt(d, jeTag); return p ? { p, art: nachtArt(p, k) } : null; };

  return tageDesJahres(eingabe.jahr).map((d): Tag => {
    const pk = jeTag.get(d) ?? [];
    const n = nacht(d); const v = nacht(naechsterTag(d, -1));
    const laender = new Map<string, { iso: string; name: string }>();
    for (const p of pk) { const l = landVon(p.lat, p.lon); if (l) laender.set(l.iso, l); }
    const aufWasser = pk.filter((p) => amBoot(p, k)).map((p) => ({ uhr: p.uhr, label: ortText(p), kmVomLiegeplatz: Math.round(km(p, k.liegeplatz) * 10) / 10 }));
    const reise = eingabe.reisen.find((r) => r.start <= d && d <= r.ende);
    let ort: TagOrt = 'offen'; let quelle = '';
    if (d > eingabe.heute) { ort = 'kuenftig'; quelle = reise ? `geplant: Reise „${reise.name}“ (Reiter Reisen)` : 'liegt in der Zukunft'; }
    else if (n?.art === 'auswaerts' || v?.art === 'auswaerts') {
      ort = 'reise';
      quelle = n?.art === 'auswaerts'
        ? `Nacht auswärts: ${ortText(n.p)} (Standort ${dt(n.p.datum)} ${n.p.uhr})`
        : `${n ? 'Rückreisetag' : 'Reisetag'} – Nacht davor in ${ortText(v!.p)} (Standort ${dt(v!.p.datum)} ${v!.p.uhr})${n ? '' : '; Nacht danach noch ohne Standort'}`;
    } else if (aufWasser.length || n?.art === 'boot') {
      ort = 'boot';
      const w = aufWasser[0];
      quelle = w ? `Standort ${w.uhr} auf dem Bodensee/am Liegeplatz (${w.label})` : `Nacht an Bord (Standort ${dt(n!.p.datum)} ${n!.p.uhr})`;
    } else if (n?.art === 'zuhause') {
      ort = 'zuhause'; quelle = `Nacht zu Hause (Standort ${dt(n.p.datum)} ${n.p.uhr})`;
    } else if (!n && pk.length && nachtArt(pk[pk.length - 1], k) === 'zuhause' && v?.art !== 'boot') {
      ort = 'zuhause'; quelle = `letzter Standort des Tages zu Hause (${pk[pk.length - 1].uhr}), Nacht ohne Standortpunkt`;
    } else if (!pk.length && !n && reise) {
      ort = 'reise'; quelle = `Reise „${reise.name}“ im Reiter Reisen (${dt(reise.start)}–${dt(reise.ende)}), keine Standortpunkte`;
      if (reise.land) laender.set(reise.land, { iso: reise.land, name: reise.land });
    } else {
      quelle = pk.length ? 'Standortpunkte vorhanden, aber kein Nachtort – nicht sicher ableitbar' : 'keine Standortpunkte';
    }
    const abgeleitet = ort;
    const kor = eingabe.korrekturen[d];
    if (kor && d <= eingabe.heute) { ort = kor.ort; quelle = `von Ihnen gesetzt (${dt(kor.zeit.slice(0, 10))}${kor.zeit.slice(0, 4)})`; }
    const hinweise = ort === 'offen' ? [...(eingabe.hinweise[d] ?? [])] : [];
    if (ort === 'offen' && reise) hinweise.unshift(`Reiter Reisen: „${reise.name}“`);
    return {
      datum: d, ort, abgeleitet, quelle, korrigiert: !!kor && d <= eingabe.heute,
      nacht: n ? { art: n.art, uhr: n.p.uhr, datum: n.p.datum, label: ortText(n.p) } : null,
      laender: [...laender.values()], orte: [...new Set(pk.map(ortText))].slice(0, 6), punkte: pk.length, aufWasser, hinweise,
    };
  });
}

/** Auswertung der Tage (nur vergangene und heutige Tage zählen). */
export function auswerten(tage: Tag[], k: Konfig = VORGABE_KONFIG) {
  const gezaehlt = tage.filter((t) => t.ort !== 'kuenftig');
  const zahl = (o: TagOrt) => gezaehlt.filter((t) => t.ort === o).length;
  /* Nacht auswärts: Standort-Nacht auswärts oder an Bord; ohne Nachtpunkt zählt eine Nacht zwischen zwei Reisetagen. */
  let naechteAus = 0; let naechteBord = 0; let naechteAusAbgeleitet = 0;
  gezaehlt.forEach((t, i) => {
    if (t.nacht?.art === 'auswaerts') naechteAus++;
    else if (t.nacht?.art === 'boot') naechteBord++;
    else if (!t.nacht && t.ort === 'reise' && gezaehlt[i + 1]?.ort === 'reise') naechteAusAbgeleitet++;
  });
  const laender = new Map<string, { iso: string; name: string; tage: number }>();
  for (const t of gezaehlt) for (const l of t.laender) {
    const e = laender.get(l.iso) ?? { ...l, tage: 0 }; e.tage++; laender.set(l.iso, e);
  }
  const fahrtage = gezaehlt.filter((t) => t.aufWasser.some((w) => w.kmVomLiegeplatz > 1)).length;
  void k;
  return {
    zuhause: zahl('zuhause'), boot: zahl('boot'), reise: zahl('reise'), offen: zahl('offen'),
    gezaehlt: gezaehlt.length, korrigiert: gezaehlt.filter((t) => t.korrigiert).length,
    abgeleitet: gezaehlt.filter((t) => !t.korrigiert && t.ort !== 'offen').length,
    naechteAuswaerts: naechteAus + naechteBord + naechteAusAbgeleitet, naechteBord, naechteAusAbgeleitet,
    laender: [...laender.values()].sort((a, b) => b.tage - a.tage || a.name.localeCompare(b.name)),
    bootFahrtage: fahrtage,
    reisen: reiseBloecke(gezaehlt),
  };
}

/** Zusammenhängende Reisetage = eine Reise (für „Kosten je Reise“ und Anzahl). */
export function reiseBloecke(tage: Tag[]): { von: string; bis: string; tage: number; laender: string[] }[] {
  const aus: { von: string; bis: string; tage: number; laender: string[] }[] = [];
  let akt: { von: string; bis: string; tage: number; laender: Set<string> } | null = null;
  for (const t of tage) {
    if (t.ort === 'reise') {
      if (!akt) akt = { von: t.datum, bis: t.datum, tage: 0, laender: new Set() };
      akt.bis = t.datum; akt.tage++; t.laender.forEach((l) => akt!.laender.add(l.name));
    } else if (akt) { aus.push({ ...akt, laender: [...akt.laender] }); akt = null; }
  }
  if (akt) aus.push({ ...akt, laender: [...akt.laender] });
  return aus;
}
