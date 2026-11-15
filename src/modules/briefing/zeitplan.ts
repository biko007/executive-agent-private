/**
 * briefing/zeitplan — Sendezeitpunkte der Briefings in der Ortszeit des
 * Aufenthaltsorts (Owner-Vorgabe 15.11.2026 13:20 Vancouver, Nachtrag 22:27).
 *
 * ANLASS: Morgen- und Abendbriefing kamen zu festen Berliner Zeiten — in
 * Vancouver um 23:00 am Vorabend und um 13:00. Jetzt gelten 07:00 und 21:00
 * (Einstellungen `briefingTime`/`abendBriefingTime`) als ORTSZEIT.
 *
 * WOHER DER ORT KOMMT: aus den Flügen der Reisen (artifacts/personal/travel,
 * Segmente `flight` mit „ABC → XYZ" im Titel; Zone je Flughafen aus
 * reise-import/kalender.ts FLUGHAEFEN). Für einen Tag D gilt
 *   - Morgen: Ankunftsort des letzten Flugs, der VOR D abgeflogen ist;
 *   - Abend:  Ankunftsort des letzten Flugs, der AM ODER VOR D abgeflogen ist.
 * Am Reisetag ist der Ort morgens also der Abflugort, abends der Ankunftsort.
 * Vor dem ersten Flug einer Reise gilt dessen Abflugort; außerhalb einer Reise
 * (und ab dem Tag nach dem Reiseende) Europe/Berlin, Tuttlingen.
 *
 * Der GPS-Standort aus /location (Grundlage für Wetter und Sonne seit f17b30d)
 * taugt dafür nicht: Er sagt nur, wo der Owner gerade ist, nicht, wo er morgen
 * früh sein wird.
 *
 * DOPPELSENDUNG: Die Marke ist (Art, Datum D) in der Tabelle `briefings`. Für
 * jedes D gibt es genau einen Sendezeitpunkt; wird D's Briefing gesendet,
 * kommt es kein zweites Mal — auch wenn sich die Zone danach ändert. Eine
 * Lücke bei einer Reise nach Osten ist zulässig (Owner-Vorgabe).
 *
 * Reine Funktionen; Zeitzonenabstand aus dem System-tzdata (versatzMin), weil
 * die ICU-Daten der Laufzeit die Dauer-Sommerzeit von Manitoba und British
 * Columbia nicht kennen.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FLUGHAEFEN, ortszeitNachUtc, versatzMin } from '../reise-import/index.js';

export interface Aufenthalt {
  /** IANA-Zone */
  zone: string;
  /** Ortsname für den Kopf („San Francisco") */
  ort: string;
}

export const HEIMAT: Aufenthalt = { zone: 'Europe/Berlin', ort: 'Tuttlingen' };

/** Vorlauf-Suche (4a) so viele Minuten vor dem Briefing. */
export const VORLAUF_MINUTEN = 15;
/** Danach startet die Vorlauf-Suche nicht mehr — sie bräuchte bis zu 10 min. */
export const VORLAUF_SPAETESTENS_MINUTEN = 3;

export interface ReiseFluege {
  start: string;
  ende: string;
  fluege: Array<{ abTag: string; abUtc: number; von: Aufenthalt; nach: Aufenthalt }>;
}

/** „Flughafen Zürich" → „Zürich", „San Francisco International" → „San Francisco". */
function stadt(name: string): string {
  return name.replace(/^Flughafen\s+/, '').replace(/\s+(International|Pearson|Richardson|Mineta)$/, '').trim();
}

function flughafen(iata: string): Aufenthalt | null {
  const f = FLUGHAEFEN[iata];
  return f ? { zone: f.zone, ort: stadt(f.name) } : null;
}

/** Flüge mit bekannten Flughäfen aus den Reisen; Unbekanntes fällt heraus (gleiche Zone wie ein Nachbar oder ohne Wirkung). */
export function reiseFluege(reisen: Array<{ start_date: string; end_date: string; segments?: Array<{ type: string; datetime_local: string; title: string }> }>): ReiseFluege[] {
  return reisen.map((r) => ({
    start: r.start_date,
    ende: r.end_date || r.start_date,
    fluege: (r.segments ?? []).flatMap((s) => {
      if (s.type !== 'flight') return [];
      const m = /\b([A-Z]{3})\s*→\s*([A-Z]{3})\b/.exec(s.title || '');
      const von = m && flughafen(m[1]);
      const nach = m && flughafen(m[2]);
      const [tag, uhr] = String(s.datetime_local || '').split(' ');
      if (!von || !nach || !/^\d{4}-\d{2}-\d{2}$/.test(tag || '')) return [];
      return [{ abTag: tag, abUtc: Date.parse(ortszeitNachUtc(tag, /^\d{2}:\d{2}$/.test(uhr || '') ? uhr : '12:00', von.zone)), von, nach }];
    }).sort((a, b) => a.abUtc - b.abUtc),
  }));
}

/** Aufenthaltsort für das Briefing `art` am Tag `tag` (YYYY-MM-DD). */
export function aufenthalt(tag: string, art: 'morgen' | 'abend', reisen: ReiseFluege[]): Aufenthalt {
  const reise = reisen.find((r) => r.start <= tag && tag <= r.ende && r.fluege.length);
  if (!reise) return HEIMAT;
  const vorher = reise.fluege.filter((f) => (art === 'morgen' ? f.abTag < tag : f.abTag <= tag));
  return vorher.length ? vorher[vorher.length - 1].nach : reise.fluege[0].von;
}

export interface PlanEintrag {
  art: 'morgen' | 'abend';
  /** Briefingtag D (Ortsdatum) — zugleich die Marke gegen Doppelsendung */
  datum: string;
  zone: string;
  ort: string;
  /** Sollzeit HH:MM Ortszeit */
  sollzeit: string;
  sollUtc: string;
  vorlaufUtc: string;
}

/** Ein Planeintrag für Art und Tag. */
export function planEintrag(art: 'morgen' | 'abend', tag: string, sollzeit: string, reisen: ReiseFluege[]): PlanEintrag {
  const a = aufenthalt(tag, art, reisen);
  const soll = ortszeitNachUtc(tag, sollzeit, a.zone);
  return {
    art, datum: tag, zone: a.zone, ort: a.ort, sollzeit, sollUtc: soll,
    vorlaufUtc: new Date(Date.parse(soll) - VORLAUF_MINUTEN * 60_000).toISOString().replace('.000Z', 'Z'),
  };
}

function tagPlus(tag: string, n: number): string {
  return new Date(Date.parse(`${tag}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** Plan für die Tage um `jetzt` (gestern bis übermorgen nach UTC), aufsteigend nach Sollzeit. */
export function tagesplan(jetzt: Date, zeiten: { morgen: string; abend: string }, reisen: ReiseFluege[]): PlanEintrag[] {
  const heute = jetzt.toISOString().slice(0, 10);
  const liste: PlanEintrag[] = [];
  for (const n of [-1, 0, 1, 2]) {
    const tag = tagPlus(heute, n);
    liste.push(planEintrag('morgen', tag, zeiten.morgen, reisen), planEintrag('abend', tag, zeiten.abend, reisen));
  }
  return liste.sort((a, b) => a.sollUtc.localeCompare(b.sollUtc));
}

/**
 * Welcher Eintrag ist für `art` gerade dran, und wie viele Minuten nach der
 * Sollzeit? Nur Einträge im Fenster [Sollzeit, Sollzeit + fensterMin); sonst null.
 */
export function faelligerEintrag(plan: PlanEintrag[], art: 'morgen' | 'abend', jetzt: Date, fensterMin: number): { eintrag: PlanEintrag; verspaetungMin: number } | null {
  for (const e of [...plan].reverse()) {
    if (e.art !== art) continue;
    const v = Math.floor((jetzt.getTime() - Date.parse(e.sollUtc)) / 60_000);
    if (v >= 0 && v < fensterMin) return { eintrag: e, verspaetungMin: v };
  }
  return null;
}

/** Vorlauf-Suche jetzt fällig? Fenster [Sollzeit − 15, Sollzeit − 3) Minuten. */
export function faelligerVorlauf(plan: PlanEintrag[], jetzt: Date): PlanEintrag | null {
  const t = jetzt.getTime();
  return plan.find((e) => t >= Date.parse(e.vorlaufUtc) && t < Date.parse(e.sollUtc) - VORLAUF_SPAETESTENS_MINUTEN * 60_000) ?? null;
}

/** Zone des Planeintrags im Format der Ortszeit-Helfer (ortszeit.ts). */
export function ortsZoneVon(e: PlanEintrag, at: Date): { zeitzone: string; utcOffsetMin: number } {
  return { zeitzone: e.zone, utcOffsetMin: versatzMin(e.zone, at.getTime()) };
}

function uhrIn(zone: string, utcIso: string): string {
  const ms = Date.parse(utcIso);
  return new Date(ms + versatzMin(zone, ms) * 60_000).toISOString().slice(11, 16);
}

/** „07:00 San Francisco (16:00 Berlin)"; bei Berliner Uhrzeit ohne Klammer. */
export function zustellText(e: PlanEintrag): string {
  const berlin = uhrIn('Europe/Berlin', e.sollUtc);
  const ort = uhrIn(e.zone, e.sollUtc);
  return berlin === ort ? `${ort} ${e.ort}` : `${ort} ${e.ort} (${berlin} Berlin)`;
}

/** Zeile für Report und Protokoll: „morgen 16.11.: 15:00 UTC · 07:00 San Francisco (16:00 Berlin)". */
export function planZeile(e: PlanEintrag): string {
  return `${e.art} ${e.datum.slice(8, 10)}.${e.datum.slice(5, 7)}.: ${e.sollUtc.slice(11, 16)} UTC · ${zustellText(e)} · Vorlauf ${e.vorlaufUtc.slice(11, 16)} UTC`;
}

/* ── Plandatei (Gateway schreibt, Vorlauf-Suche und NK-Tageslauf lesen) ──── */

export const ZEITPLAN_DATEI = path.join(os.homedir(), '.openclaw', 'workspace', 'artifacts', 'personal', 'briefing', 'zeitplan.json');
/** Älter als das, und die Plandatei gilt als verwaist (Gateway aus). */
export const ZEITPLAN_ALT_STUNDEN = 26;
/** So weit voraus zählt ein geplantes Morgenbriefing als „kommt heute noch". */
export const NOCH_GEPLANT_STUNDEN = 12;

export interface ZeitplanStand { erstellt: string; eintraege: PlanEintrag[] }

/** Schreibt nur, wenn sich die Einträge geändert haben oder der Stand älter als 1 h ist. true = geschrieben. */
export function schreibeZeitplan(plan: PlanEintrag[], jetzt: Date, datei = ZEITPLAN_DATEI): boolean {
  const alt = leseZeitplan(datei);
  const gleich = alt && JSON.stringify(alt.eintraege) === JSON.stringify(plan);
  if (gleich && jetzt.getTime() - Date.parse(alt!.erstellt) < 3600_000) return false;
  fs.mkdirSync(path.dirname(datei), { recursive: true });
  const tmp = `${datei}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ erstellt: jetzt.toISOString(), eintraege: plan }, null, 1));
  fs.renameSync(tmp, datei);
  return !gleich;
}

export function leseZeitplan(datei = ZEITPLAN_DATEI): ZeitplanStand | null {
  try {
    const j = JSON.parse(fs.readFileSync(datei, 'utf-8'));
    return j && Array.isArray(j.eintraege) ? j : null;
  } catch { return null; }
}

/**
 * Kommt das Morgenbriefing für den Ortstag noch (Sollzeit in der Zukunft)?
 * Für den NK-Tageslauf: Er meldet selbst nur, wenn das Briefing des Tages
 * weder zugestellt ist noch noch aussteht.
 */
export function morgenNochGeplant(stand: ZeitplanStand | null, jetzt: Date): boolean {
  if (!stand || jetzt.getTime() - Date.parse(stand.erstellt) > ZEITPLAN_ALT_STUNDEN * 3600_000) return false;
  const t = jetzt.getTime();
  /* 12 h: In Berlin liegt das nächste Briefing um 08:00 schon 23 h voraus (heutiges zählt
     dann über „zugestellt"), in Kalifornien steht das heutige noch 8 h aus. */
  return stand.eintraege.some((e) => e.art === 'morgen' && Date.parse(e.sollUtc) > t && Date.parse(e.sollUtc) - t < NOCH_GEPLANT_STUNDEN * 3600_000);
}
