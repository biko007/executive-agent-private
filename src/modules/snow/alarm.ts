/**
 * snow/alarm — Powder Alerts: Entscheidung (reine Funktionen) und Text.
 *
 * Vier Arten (Owner-Auftrag Abschnitt 9):
 *   fruehwarnung  außergewöhnliche Schneemenge zeichnet sich ab, Modelle uneins
 *   gelegenheit   Prognose belastbar (≥ 2 unabhängige Modelle) ODER Schnee liegt
 *                 schon, und der Travel Score trägt eine Reise
 *   bestaetigung  nach Frühwarnung/Gelegenheit ist der Schnee eingetreten, belegt
 *                 durch Messung oder ≥ 2 Modellanalysen
 *   aenderung     eine gemeldete Gelegenheit trägt nicht mehr (Prognose
 *                 eingebrochen oder Travel Score deutlich gefallen)
 *
 * Dublettenschutz: Je Gebiet und Art höchstens eine Meldung innerhalb
 * `sperrTage`, außer die Menge hat sich um ≥ 50 % geändert. Je Lauf genau EINE
 * Telegram-Nachricht (gebündelt, höchstens drei Gebiete), je Tag höchstens
 * `maxNachrichtenProTag` (Telegram-Diät 29.11.2026).
 * Kein Alarm bei veralteten Daten (> 18 h), Datenqualität < 45 oder außerhalb
 * der Saison.
 */
import type { Bewertung, Kennzahlen } from './bewertung.js';
import { istFernreise, type Gebiet } from './stammdaten.js';
import type { SnowEinstellungen } from './einstellungen.js';

export type AlarmTyp = 'fruehwarnung' | 'gelegenheit' | 'bestaetigung' | 'aenderung';

export interface FruehererAlarm { gebiet: string; typ: AlarmTyp; erstellt_at: string; gesendet: boolean; menge: number | null; test: boolean }

export interface AlarmKandidat {
  gebiet: Gebiet;
  typ: AlarmTyp;
  lage: string;
  grund: string;
  menge: number | null;
  /** null = senden; sonst Grund der Unterdrückung */
  unterdrueckt: string | null;
  bewertung: Bewertung;
  kennzahlen: Kennzahlen;
}

const TAG_MS = 86_400_000;
const GEMELDET_FENSTER_TAGE = 10;

/** ISO-Kalenderwoche „2026-W49" — Kennung der Wetterlage. */
export function isoWoche(datum: string): string {
  const d = new Date(`${datum}T00:00:00Z`);
  const tag = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - tag + 3);
  const ersterDo = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const woche = 1 + Math.round(((d.getTime() - ersterDo.getTime()) / TAG_MS - 3 + ((ersterDo.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(woche).padStart(2, '0')}`;
}

/** Wie viele Modelle sehen einzeln mindestens 70 % der Schwelle? */
export function modelleEinig(k: Kennzahlen, s: SnowEinstellungen['alarm']): number {
  return k.modell.jeModell.filter((m) => (m.f72 ?? 0) >= 0.7 * s.neuschnee72Cm || (m.f7 ?? 0) >= 0.7 * s.neuschnee7Cm).length;
}

/** Zweite, unabhängige Bestätigung für GEFALLENEN Schnee. */
export function gefallenBelegt(k: Kennzahlen, s: SnowEinstellungen['alarm']): { ja: boolean; wie: string } {
  if ((k.messung.zuwachs72 ?? 0) >= 0.4 * s.neuschnee72Cm) return { ja: true, wie: `Messstation ${k.messung.station?.name}: +${Math.round(k.messung.zuwachs72!)} cm Schneehöhe in 72 h` };
  if ((k.messung.zuwachs7 ?? 0) >= 0.4 * s.neuschnee7Cm) return { ja: true, wie: `Messstation ${k.messung.station?.name}: +${Math.round(k.messung.zuwachs7!)} cm Schneehöhe in 7 Tagen` };
  if ((k.messung.neuschnee24 ?? 0) >= 0.4 * s.neuschnee72Cm) return { ja: true, wie: `JMA-Station ${k.messung.station?.name}: ${k.messung.neuschnee24} cm Neuschnee in 24 h` };
  const analysen = k.modell.jeModell.filter((m) => (m.n72 ?? 0) >= 0.7 * s.neuschnee72Cm).length;
  if (analysen >= 2) return { ja: true, wie: `${analysen} Modellanalysen ≥ ${Math.round(0.7 * s.neuschnee72Cm)} cm in 72 h (keine Messstation)` };
  return { ja: false, wie: 'keine zweite Quelle' };
}

export function pruefeAlarme(p: {
  gebiet: Gebiet; k: Kennzahlen; b: Bewertung; travelVorher: number | null;
  frueher: FruehererAlarm[]; e: SnowEinstellungen; jetzt: Date;
}): AlarmKandidat[] {
  const { gebiet: g, k, b, e } = p;
  const s = e.alarm;
  const out: AlarmKandidat[] = [];
  if (!s.aktiv) return out;
  const fern = istFernreise(g);
  const travelMin = fern ? s.travelMinFern : s.travelMin;
  const lage = `${g.id}:${isoWoche(k.datum)}`;
  const kandidat = (typ: AlarmTyp, grund: string, menge: number | null) =>
    out.push({ gebiet: g, typ, lage, grund, menge, unterdrueckt: null, bewertung: b, kennzahlen: k });

  // Grundvoraussetzungen: frische, ausreichend gute Daten in der Saison
  if (!k.inSaison || k.datenAlterStunden > 18 || b.datenqualitaet < 45) return out;

  const prog = Math.max(k.modell.f72 ?? 0, (k.modell.f7 ?? 0) * (s.neuschnee72Cm / s.neuschnee7Cm));
  const progSchwelle = (k.modell.f72 ?? 0) >= s.neuschnee72Cm || (k.modell.f7 ?? 0) >= s.neuschnee7Cm;
  const gefallenSchwelle = (k.modell.n72 ?? 0) >= s.neuschnee72Cm || (k.modell.n7 ?? 0) >= s.neuschnee7Cm;
  const einig = modelleEinig(k, s);
  const mengeProg = Math.max(k.modell.f72 ?? 0, k.modell.f7 ?? 0);
  const mengeGef = Math.max(k.modell.n72 ?? 0, k.modell.n7 ?? 0);
  const minFenster = fern ? 4 : 2;

  const vorher = (typen: AlarmTyp[]) => p.frueher.filter((a) => !a.test && a.gesendet && a.gebiet === g.id && typen.includes(a.typ)
    && p.jetzt.getTime() - Date.parse(a.erstellt_at) < GEMELDET_FENSTER_TAGE * TAG_MS);
  const gemeldet = vorher(['fruehwarnung', 'gelegenheit']);
  const gelegenheitGemeldet = vorher(['gelegenheit']);

  if (gefallenSchwelle && gemeldet.length) {
    const beleg = gefallenBelegt(k, s);
    if (beleg.ja) kandidat('bestaetigung', `Eingetreten: ${Math.round(mengeGef)} cm (Modellanalyse); ${beleg.wie}`, mengeGef);
  }

  if (b.travel >= travelMin) {
    if (progSchwelle && einig >= 2 && (b.prognosesicherheit ?? 0) >= 60 && b.fenster.guteTage >= minFenster) {
      kandidat('gelegenheit', `${einig} von ${k.modell.anzahl} Modellen erwarten ≥ ${Math.round(0.7 * s.neuschnee72Cm)} cm (72 h) bzw. ≥ ${Math.round(0.7 * s.neuschnee7Cm)} cm (7 T)`, mengeProg);
    } else if (gefallenSchwelle && gefallenBelegt(k, s).ja && b.fenster.guteTage >= minFenster) {
      kandidat('gelegenheit', `${Math.round(mengeGef)} cm gefallen, ${b.fenster.guteTage} gute Skitage folgen`, mengeGef);
    } else if (p.travelVorher !== null && b.travel - p.travelVorher >= 20) {
      kandidat('gelegenheit', `Travel Score sprunghaft verbessert (${p.travelVorher} → ${b.travel})`, mengeProg || mengeGef);
    }
  }
  if (g.kategorie !== 'kern' && (b.anomalie ?? 0) >= s.anomalieMin && b.travel >= travelMin - 10 && !out.some((x) => x.typ === 'gelegenheit')) {
    kandidat('gelegenheit', `Außergewöhnliche Schneelage für die Region (Snow Anomaly Score ${b.anomalie})`, mengeGef || mengeProg);
  }
  if (progSchwelle && !out.some((x) => x.typ === 'gelegenheit') && (einig < 2 || (b.prognosesicherheit ?? 0) < 60) && (g.groesse >= 3 || g.kategorie === 'hidden_gem')) {
    kandidat('fruehwarnung', `Modelle sehen bis ${Math.round(mengeProg)} cm, aber uneinig (${einig} von ${k.modell.anzahl} einig, Sicherheit ${b.prognosesicherheit ?? '–'})`, mengeProg);
  }
  if (gelegenheitGemeldet.length && !out.some((x) => x.typ === 'gelegenheit' || x.typ === 'bestaetigung')) {
    const alt = gelegenheitGemeldet[0].menge ?? 0;
    if (b.travel < travelMin - 15 || (alt > 0 && prog < 0.5 * alt && !gefallenSchwelle)) {
      kandidat('aenderung', `Gemeldete Gelegenheit trägt nicht mehr: Travel ${b.travel}, Prognose jetzt ${Math.round(mengeProg)} cm (vorher ${Math.round(alt)} cm)`, mengeProg);
    }
  }

  // Dublettenschutz je Gebiet und Art
  for (const a of out) {
    const gleich = p.frueher.filter((f) => !f.test && f.gesendet && f.gebiet === g.id && f.typ === a.typ
      && p.jetzt.getTime() - Date.parse(f.erstellt_at) < s.sperrTage * TAG_MS);
    if (gleich.length) {
      const alt = gleich[0].menge ?? 0;
      const wesentlich = alt > 0 && a.menge !== null && Math.abs(a.menge - alt) / alt >= 0.5;
      if (!wesentlich) a.unterdrueckt = `bereits gemeldet am ${gleich[0].erstellt_at.slice(0, 10)} (gleiche Wetterlage)`;
    }
  }
  return out;
}

/**
 * Enge Schwelle für eine Telegram-Meldung (Owner 22.12.2026). ALLE Bedingungen müssen gelten:
 *   1. Art „Reisegelegenheit“ oder „Bestätigt“ — keine Frühwarnung (Modelle uneins), keine Änderungsmeldung;
 *   2. Snow Anomaly Score ≥ AUSSERGEWOEHNLICH.anomalieMin (95: Schneelage am obersten Rand dessen, was die Region
 *      in 30 Jahren ERA5 kennt);
 *   3. der Schnee ist GEFALLEN und zweifach belegt (Messstation oder ≥ 2 Modellanalysen, `gefallenBelegt`) —
 *      eine Prognose allein reicht nicht;
 *   4. die gefallene Menge liegt beim Anderthalbfachen der Alarmschwelle: ≥ 75 cm in 72 h oder ≥ 150 cm in 7 Tagen
 *      (bei den Vorgaben 50/100 cm);
 *   5. Datenqualität ≥ 60.
 * Probe am Bestand 01.–22.12.2026: 43 gesendete Meldungen, davon hätte keine diese Schwelle erreicht (Erciyes:
 * Anomalie 97, aber 26 cm; Madonna di Campiglio: 78 cm, aber Anomalie 67).
 */
export const AUSSERGEWOEHNLICH = { anomalieMin: 95, mengenFaktor: 1.5, datenqualitaetMin: 60 } as const;

export function aussergewoehnlich(a: Pick<AlarmKandidat, 'typ' | 'bewertung' | 'kennzahlen'>, s: SnowEinstellungen['alarm']): boolean {
  if (a.typ !== 'gelegenheit' && a.typ !== 'bestaetigung') return false;
  const { bewertung: b, kennzahlen: k } = a;
  if ((b.anomalie ?? 0) < AUSSERGEWOEHNLICH.anomalieMin) return false;
  if (b.datenqualitaet < AUSSERGEWOEHNLICH.datenqualitaetMin) return false;
  const viel = (k.modell.n72 ?? 0) >= AUSSERGEWOEHNLICH.mengenFaktor * s.neuschnee72Cm
    || (k.modell.n7 ?? 0) >= AUSSERGEWOEHNLICH.mengenFaktor * s.neuschnee7Cm;
  return viel && gefallenBelegt(k, s).ja;
}

export const TYP_TEXT: Record<AlarmTyp, string> = {
  fruehwarnung: '🌨️ Frühwarnung',
  gelegenheit: '❄️ Reisegelegenheit',
  bestaetigung: '✅ Bestätigt',
  aenderung: '↩️ Änderung',
};

const tagMonat = (iso: string | null) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.` : '–');
const cm = (x: number | null) => (x === null ? '–' : `${Math.round(x)} cm`);

/** Zeilen einer Alarmmeldung — beantwortet Wo, Wie viel, Wann, Verlässlichkeit, Anreise, Fenster, Warum. */
export function alarmZeilen(a: AlarmKandidat, link: string | null): string[] {
  const { gebiet: g, kennzahlen: k, bewertung: b } = a;
  const z = [
    `${TYP_TEXT[a.typ]}: ${g.name} (${g.land})`,
    `Schnee: gefallen 72 h ${cm(k.modell.n72)} / 7 T ${cm(k.modell.n7)} · erwartet 72 h ${cm(k.modell.f72)} / 7 T ${cm(k.modell.f7)} (an ${k.hoeheBezug} m)`,
  ];
  if (k.messung.station) z.push(`Messung: ${k.messung.station.name} (${k.messung.station.hoehe} m) Schneehöhe ${cm(k.messung.schneehoehe)}`);
  z.push(`Verlässlichkeit: Prognosesicherheit ${b.prognosesicherheit ?? '–'}/100, Datenqualität ${b.datenqualitaet}/100`);
  if (a.typ !== 'aenderung') {
    z.push(`Anreise: ${tagMonat(b.fenster.anreiseTag)} · bester Tag ${tagMonat(b.fenster.besterTag)} · ${b.fenster.guteTage} gute Tage in 7 · Aufenthalt ${b.fenster.aufenthaltTage} Tage`);
  }
  z.push(`Warum: ${a.grund}. Ski ${b.ski} · Travel ${b.travel}${b.anomalie !== null ? ` · Anomalie ${b.anomalie}` : ''}`);
  if (k.lawine.stufe !== null && k.lawine.stufe >= 3) z.push(`⚠️ Lawinenstufe ${k.lawine.stufe} – Tiefschnee nur gesichert/geführt`);
  if (link) z.push(`→ ${link}`);
  return z;
}
