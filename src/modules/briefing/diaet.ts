/**
 * briefing/diaet — Gedächtnis der Telegram-Briefings (Owner-Freigabe
 * „Telegram-Diät" 29.11.2026 22:05).
 *
 * ANLASS: Am 29.11. kamen 16 Bot-Nachrichten; Morgen- und Abendbriefing
 * zeigten dieselbe „Jetzt handeln"-Liste (5 Punkte, 5–13 Tage überfällig)
 * und dieselben Zuordnungsfragen. Damit sich nichts wiederholt, merkt sich
 * das Briefing, was es schon gezeigt hat:
 *
 *  - ZOMBIES RUHEN (seit 14.12.2026 mit Staffel, siehe zombieAuswahl): Ein „Jetzt handeln"-Punkt erscheint dreimal
 *    (= 3 Briefings), danach ist er „ruhend": Telegram zeigt nur den Zähler
 *    „💤 n ruhend →", das Dashboard (Reiter Heute) die Liste. Er wird wieder
 *    aktiv bei neuer Frist (anderer Termin) oder Statusänderung/Owner-
 *    Interaktion (anderer `stand`, z. B. Vorgang aktualisiert). Verschwindet
 *    er aus den Fristen (erledigt), fällt er aus dem Gedächtnis.
 *  - ABEND = DELTA: Das Morgenbriefing hinterlegt, welche Punkte es gezeigt
 *    hat; abends erscheinen nur neue, dazu „seit dem Morgen erledigt".
 *  - ZUORDNUNGSFRAGEN: nur als Zähler; „neu" = nicht im letzten Briefing.
 *
 * Reine Funktionen plus Lesen/Schreiben der Datei. Geschrieben wird erst
 * NACH erfolgreicher Zustellung (der Aufrufer); die Probe-Route schreibt nie.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { handelnFaellig, handelnSchluessel, HANDELN_ZEILEN_MAX, type HandelnFrist } from './kurz.js';

export const DIAET_DATEI = path.join(os.homedir(), '.openclaw', 'workspace', 'artifacts', 'personal', 'briefing', 'telegram-diaet.json');
/** So oft erscheint ein „Jetzt handeln"-Punkt, danach ruht er. */
export const ZOMBIE_MAX = 3;

export interface HandelnZaehler {
  bereich: string;
  titel: string;
  termin: string;
  tage: number;
  freigabe?: string;
  /** Fingerabdruck für Statusänderung/Owner-Interaktion */
  stand: string;
  /** Wie oft in einem zugestellten Briefing gezeigt */
  anzahl: number;
  zuletzt: string;
  ruhendSeit?: string;
}

export interface MorgenStand {
  /** Briefingtag YYYY-MM-DD */
  datum: string;
  /** ISO, Zeitpunkt der Erzeugung */
  zeit: string;
  /** Schlüssel der einzeln gezeigten „Jetzt handeln"-Punkte */
  handeln: string[];
  /** NK-Zählerstand der Zeile „🏠 NK" */
  nk: number;
}

export interface DiaetStand {
  handeln: Record<string, HandelnZaehler>;
  /** Kurzbezeichnungen der Zuordnungsfragen im letzten zugestellten Briefing */
  zuordnungGezeigt: string[];
  morgen: MorgenStand | null;
}

export const LEER: DiaetStand = { handeln: {}, zuordnungGezeigt: [], morgen: null };

export function leseDiaet(datei = DIAET_DATEI): DiaetStand {
  try {
    const d = JSON.parse(fs.readFileSync(datei, 'utf-8'));
    return {
      handeln: d && typeof d.handeln === 'object' && d.handeln ? d.handeln : {},
      zuordnungGezeigt: Array.isArray(d?.zuordnungGezeigt) ? d.zuordnungGezeigt : [],
      morgen: d?.morgen && typeof d.morgen.datum === 'string' ? d.morgen : null,
    };
  } catch { return { ...LEER, handeln: {} }; }
}

export function schreibeDiaet(stand: DiaetStand, datei = DIAET_DATEI): void {
  fs.mkdirSync(path.dirname(datei), { recursive: true });
  const tmp = `${datei}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(stand, null, 1));
  fs.renameSync(tmp, datei);
}

const standVon = (f: HandelnFrist) => String(f.stand ?? '');

/** Gilt der gespeicherte Zähler noch für diese Frist? Neuer Termin oder neuer Stand → nein (reaktiviert). */
function zaehlerGilt(e: HandelnZaehler | undefined, f: HandelnFrist): e is HandelnZaehler {
  return !!e && e.termin === f.termin && e.stand === standVon(f);
}

/**
 * Eskalationsstaffel (Umbau Stufe 5, Owner-Freigabe 14.12.2026 17:40; Plan: „Ungelöste Pflichten verstummen nicht“):
 * Nach ZOMBIE_MAX Briefings ruht ein Punkt nicht mehr dauerhaft, sondern
 *   1. täglich: die ersten ZOMBIE_MAX Briefings (wie bisher),
 *   2. montags: im Montags-Morgenbriefing wieder einzeln, STAFFEL_MONTAG_WOCHEN Wochen lang ab Ruhebeginn,
 *   3. Wochenzähler: danach nur in der Zeile „💤 n ruhend, ältester seit W Wochen →“ — bis er erledigt ist.
 * Wochentag Berlin (die Briefings kommen zur Ortszeit; Abweichung auf Reisen höchstens ein Tag, Arbeitsannahme).
 */
export const STAFFEL_MONTAG_WOCHEN = 4;

function istMontagBerlin(jetzt: Date): boolean {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', weekday: 'short' }).format(jetzt) === 'Mon';
}

/** Trennt ruhende Punkte ab. NK-Fristen und alles außerhalb von „Jetzt handeln" bleiben unberührt. */
export function zombieAuswahl(fristen: HandelnFrist[], stand: DiaetStand, o: { jetzt?: Date; morgen?: boolean } = {}):
  { aktiv: HandelnFrist[]; ruhend: HandelnFrist[]; wochen: number } {
  const ruhend: HandelnFrist[] = [];
  const faellig = new Set(handelnFaellig(fristen).faellig);
  const jetzt = o.jetzt ?? new Date();
  const montag = !!o.morgen && istMontagBerlin(jetzt);
  let wochen = 0;
  const aktiv = fristen.filter((f) => {
    if (!faellig.has(f)) return true;
    const e = stand.handeln[handelnSchluessel(f)];
    if (zaehlerGilt(e, f) && e.anzahl >= ZOMBIE_MAX) {
      const seitW = Math.floor((jetzt.getTime() - Date.parse(e.ruhendSeit ?? e.zuletzt)) / (7 * 86_400_000));
      if (montag && seitW < STAFFEL_MONTAG_WOCHEN) return true;   // Stufe 2 der Staffel
      wochen = Math.max(wochen, seitW);
      ruhend.push(f); return false;
    }
    return true;
  });
  return { aktiv, ruhend, wochen };
}

/** Die Punkte, die `handelnAbschnitt` einzeln zeigt (höchstens HANDELN_ZEILEN_MAX). */
export function handelnGezeigt(fristen: HandelnFrist[]): HandelnFrist[] {
  return handelnFaellig(fristen).faellig.slice(0, HANDELN_ZEILEN_MAX);
}

/**
 * Neuer Stand nach einem zugestellten Briefing: Gezeigte zählen +1 (neu
 * begonnen, wenn Termin oder Stand sich geändert haben); Einträge, deren
 * Frist nicht mehr fällig ist (erledigt, verschoben), fallen heraus.
 * `alle` = alle Fristen dieses Briefings (vor dem Ruhen), `gezeigt` = einzeln gezeigt.
 */
export function zaehleGezeigt(stand: DiaetStand, alle: HandelnFrist[], gezeigt: HandelnFrist[], jetzt: Date): Record<string, HandelnZaehler> {
  const neu: Record<string, HandelnZaehler> = {};
  const jetztIso = jetzt.toISOString();
  for (const f of handelnFaellig(alle).faellig) {
    const k = handelnSchluessel(f);
    const e = stand.handeln[k];
    if (zaehlerGilt(e, f)) neu[k] = { ...e, tage: f.tage, freigabe: f.freigabe };
  }
  for (const f of gezeigt) {
    const k = handelnSchluessel(f);
    const alt = neu[k];
    const anzahl = (alt?.anzahl ?? 0) + 1;
    neu[k] = {
      bereich: f.bereich, titel: f.titel, termin: f.termin, tage: f.tage, stand: standVon(f),
      ...(f.freigabe ? { freigabe: f.freigabe } : {}),
      anzahl, zuletzt: jetztIso,
      ...(anzahl >= ZOMBIE_MAX ? { ruhendSeit: alt?.ruhendSeit ?? jetztIso } : {}),
    };
  }
  return neu;
}

/** Gibt es schon ein Gedächtnis? (Erster Lauf nach der Einführung → Grundstand.) */
export function diaetVorhanden(datei = DIAET_DATEI): boolean {
  return fs.existsSync(datei);
}

/**
 * Grundstand beim ersten Morgenbriefing nach der Einführung: Die Punkte, die
 * jetzt einzeln unter „Jetzt handeln" stünden, gelten als schon zweimal gezeigt.
 * Beleg: Owner-Befund 29.11.2026 — Morgen- und Abendbriefing des 29.11. zeigten
 * dieselbe Liste (5 Punkte, 5–13 Tage überfällig). Sie erscheinen damit noch
 * genau einmal und ruhen danach.
 */
export function grundstandDiaet(fristen: HandelnFrist[], jetzt: Date, schon = ZOMBIE_MAX - 1): DiaetStand {
  const handeln: Record<string, HandelnZaehler> = {};
  for (const f of handelnGezeigt(fristen)) {
    handeln[handelnSchluessel(f)] = {
      bereich: f.bereich, titel: f.titel, termin: f.termin, tage: f.tage, stand: standVon(f),
      ...(f.freigabe ? { freigabe: f.freigabe } : {}), anzahl: schon, zuletzt: jetzt.toISOString(),
    };
  }
  return { handeln, zuordnungGezeigt: [], morgen: null };
}

/** Ruhende Punkte für das Dashboard (Reiter Heute), älteste Frist zuerst. */
export function ruhendeListe(stand: DiaetStand): HandelnZaehler[] {
  return Object.values(stand.handeln).filter((e) => e.anzahl >= ZOMBIE_MAX)
    .sort((a, b) => a.termin.localeCompare(b.termin) || a.bereich.localeCompare(b.bereich));
}

/** Zuordnungsfragen: wie viele standen noch in keinem zugestellten Briefing? */
export function zuordnungNeu(kurz: string[], stand: DiaetStand): number {
  const alt = new Set(stand.zuordnungGezeigt);
  return kurz.filter((k) => !alt.has(k)).length;
}

/** Höchstens so viele gezeigte Kurzbezeichnungen merken (älteste fallen heraus). */
export const ZUORDNUNG_MERKEN_MAX = 3000;

/** Gezeigte Zuordnungsfragen fortschreiben (Vereinigung, Reihenfolge alt → neu). */
export function zuordnungGezeigtNeu(stand: DiaetStand, kurz: string[]): string[] {
  const alle = [...stand.zuordnungGezeigt.filter((k) => !kurz.includes(k)), ...kurz];
  return alle.slice(-ZUORDNUNG_MERKEN_MAX);
}

/** Gilt der Morgenstand für diesen Abend (gleicher Briefingtag)? */
export function morgenVon(stand: DiaetStand, tag: string): MorgenStand | null {
  return stand.morgen && stand.morgen.datum === tag ? stand.morgen : null;
}
