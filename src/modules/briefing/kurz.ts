/**
 * briefing/kurz — Telegram-Kurzfassung von Morgen- und Abendbriefing.
 *
 * ANLASS (Owner-Rüge 15.11.2026 13:19 Vancouver, Auftrag 15.11. 22:25): Der
 * Telegram-Kanal ist überfrachtet. NK-Fristen über 30 Tage, Fuhrpark-Fristen
 * über Monate, Kontensummen, Gesundheitswerte und Zähler offener cc-Aufträge
 * kamen jeden Tag wieder. Telegram bekommt jetzt nur, was heute zu tun ist; die
 * Vollfassung bleibt unverändert in `briefings.text_html` und im Dashboard.
 *
 * Reine Funktionen: fertige Daten rein, Zeilen raus. Abruf in index.ts und
 * quellen.ts. Zeilen mit RUBRIK am Anfang sind Überschriften; `alsTelegramHtml()`
 * maskiert und setzt nur sie fett.
 */
import { RUBRIK, tagMonat, ausfallZeile, type VorbriefingStand, type CcReport, ccEinordnung } from './abschnitte.js';

/** Fristen bis so viele Tage voraus stehen unter „Jetzt handeln" (heute, morgen, übermorgen). */
export const HANDELN_TAGE = 2;
/** Höchstens so viele Fristzeilen einzeln, der Rest als Zähler mit Link. */
export const HANDELN_ZEILEN_MAX = 5;
/** Höchstens so viele Zuordnungsfragen einzeln (wie Vorschlag 4a). */
export const ZUORDNUNG_KURZ_MAX = 5;
/** Höchstens so viele Termine und Reise-Etappen eines Tages einzeln. */
export const TERMINE_KURZ_MAX = 6;
/** cc-Login erscheint nur, wenn er in weniger als so vielen Tagen abläuft oder fehlerhaft ist. */
export const CC_LOGIN_WARN_TAGE = 14;
/** Richtwerte des Owners für die Länge (nicht leere Zeilen). */
export const MORGEN_ZEILEN_ZIEL = 25;
export const ABEND_ZEILEN_ZIEL = 12;

/** Dashboard-Links absolut, damit Telegram sie antippbar macht. */
export const DASHBOARD_URL = 'https://app.bikobickel.de/dashboard/';
/** Fristen- und Aufgabenliste: die Tagesübersicht (Prioritäten mit allen Fristen). Einen eigenen Bereich „fristen" gibt es nicht. */
export const FRISTEN_URL = `${DASHBOARD_URL}?tab=heute`;
export const BANKING_URL = `${DASHBOARD_URL}?tab=banking`;

/* ── Daten ───────────────────────────────────────────────────────────────── */

export interface KurzTermin {
  /** „09:30–10:00", „ganztägig" */
  zeit: string;
  titel: string;
}

export interface KurzEtappe {
  /** „12:25" (Ortszeit Abflug) */
  zeit: string;
  titel: string;
  /** ✈️, 🚆 … */
  symbol: string;
}

/** Eine Frist aus beliebigem Bereich (NK, Objekt, Fuhrpark, Sekretariat/privat). */
export interface HandelnFrist {
  /** Objektkürzel, „Fuhrpark", „privat" */
  bereich: string;
  titel: string;
  /** YYYY-MM-DD */
  termin: string;
  /** Tage bis zum Termin, negativ = überfällig */
  tage: number;
  /** Freigabewort, wenn es eines gibt („Freigabe Vorgang ZZ5-Sole") */
  freigabe?: string;
  /** lange überfällig und unbearbeitet — rückt ans Ende */
  veraltet?: boolean;
  /** NK-/Objektfrist: erscheint nie einzeln, nur in der Zählerzeile „🏠 NK" (Nachtrag 15.11.2026 22:50) */
  nk?: boolean;
}

/**
 * Mietobjekte, deren Fristen Nebenkosten-/Objektverwaltung sind (Kürzel laut
 * PROJECT_OVERLAY.md). ZZ5 und „privat" gehören nicht dazu: Sie bleiben
 * einzeln unter „Jetzt handeln".
 */
export const NK_OBJEKTE = ['MG24', 'N24', 'L19', 'S28', 'I83', 'D4'];
/** Stichworte für NK-Themen ohne Mietobjekt-Kürzel (z. B. abc-raum/N24 SWT-EEG). */
const NK_STICHWORTE = /\b(NK|Nebenkosten|Casameta|energiekonzept|EEG|SWT)\b/i;

/** Sekretariat-Frist eines Mietobjekts oder mit NK-Stichwort? (NK-Tageslauf-Fristen setzt der Aufrufer selbst auf nk.) */
export function istNkFrist(f: Pick<HandelnFrist, 'bereich' | 'titel'>): boolean {
  const objekte = String(f.bereich || '').toUpperCase().split(/[\/,\s]+/);
  return objekte.some(o => NK_OBJEKTE.includes(o)) || NK_STICHWORTE.test(`${f.bereich} ${f.titel}`);
}

/**
 * Prüffrist, die cc ausführt („Banking-Prüfung: …", „Kontoeingang … prüfen") —
 * kein Owner-Handeln, läuft im Hintergrund und in der Vollfassung weiter
 * (Nachtrag 3, 15.11.2026 23:25). Was mit „Owner" beginnt, bleibt immer.
 * Ein Feld „verantwortlich" haben die Sekretariat-Fristen nicht, deshalb die Textregel.
 */
export function istCcFrist(titel: string): boolean {
  const t = String(titel || '');
  if (/^\s*Owner\b/i.test(t)) return false;
  return /^\s*Banking-Prüfung\b/i.test(t) || /\b(Konto)?[Ee]ingang\b[^;]{0,80}\bprüfen\b/.test(t);
}

/** Reine Info-Frist („Info: Fertigstellung …", „Hinweis – …") — kein Handlungsbedarf, nur Vollfassung. */
export function istInfoFrist(titel: string): boolean {
  return /^\s*(Info|Hinweis)\b\s*[:\-–]/i.test(String(titel || ''));
}

export interface KurzWetter {
  jetztTemp: number;
  jetztText: string;
  min: number;
  max: number;
  /** Stunde, ab der es regnet; null = kein Regen */
  regenAb: number | null;
}

export interface MorgenKurzDaten {
  /** „So 15.11." */
  datumKurz: string;
  /** Zustellzeit „07:00 San Francisco (16:00 Berlin)" aus dem Ortszeit-Zeitplan */
  zustellung?: string;
  /** „Vancouver (Ortszeit, MEZ −9 h)" */
  ort: string;
  sonne: { auf: string; unter: string } | null;
  wetter: KurzWetter | null;
  /** null = Kalender nicht abrufbar */
  termineHeute: KurzTermin[] | null;
  termineMorgen: number | null;
  etappenHeute: KurzEtappe[];
  fristen: HandelnFrist[];
  /** Fristquellen, die nicht geantwortet haben */
  fristAusfall: string[];
  zuordnung: VorbriefingStand | null;
  /** fertige Zeilen, nur bei Handlungsbedarf */
  banking: string[];
  /** fertige Zeile, nur bei aktivem Alert */
  gesundheit: string | null;
  /** fertige Zeile, nur bei Fehler oder fehlender Verbindung */
  trading: string | null;
  /** fertige Zeile, nur bei Ablauf < 14 Tage oder Fehler */
  ccLogin: string | null;
}

export interface AbendKurzDaten {
  datumKurz: string;
  zustellung?: string;
  ort: string;
  termineMorgen: KurzTermin[] | null;
  etappenMorgen: KurzEtappe[];
  fristen: HandelnFrist[];
  fristAusfall: string[];
  /** null = Reportablage nicht lesbar */
  ccReports: CcReport[] | null;
  /** Vorlauf-Suche 20:45 — neue Vorgänge des Tages; erscheint nur, wenn es Fragen gibt */
  zuordnung?: VorbriefingStand | null;
  ccLogin: string | null;
  /** Monatszeilen Familie (nur am 1., Vormonat; Owner-Auftrag 29.11.2026) — leer an allen anderen Tagen */
  familie?: string[];
}

/* ── Bausteine ───────────────────────────────────────────────────────────── */

function tageText(t: number): string {
  if (t < 0) return `${Math.abs(t)} Tg. überfällig`;
  if (t === 0) return 'heute';
  if (t === 1) return 'morgen';
  return 'übermorgen';
}

/** Eine Fristzeile: Überfällige nur mit Tagen, ohne Wiederholungstext. */
export function handelnZeile(f: HandelnFrist): string {
  const symbol = f.tage < 0 ? '🔴' : f.tage === 0 ? '⚠️' : '•';
  const datum = f.tage > 0 ? ` (${tagMonat(f.termin)})` : '';
  const freigabe = f.freigabe ? ` → ${f.freigabe}` : '';
  return `${symbol} ${f.bereich} — ${f.titel}: ${tageText(f.tage)}${datum}${freigabe}`;
}

/**
 * „Jetzt handeln": heute fällig, überfällig oder in höchstens HANDELN_TAGE.
 * Reihenfolge: heute, dann überfällig (die jüngsten zuerst), dann die nächsten
 * Tage; lange unbearbeitete ans Ende. Höchstens HANDELN_ZEILEN_MAX einzeln.
 */
export function handelnAbschnitt(fristen: HandelnFrist[], ausfall: string[]): string[] {
  const rang = (f: HandelnFrist) => (f.veraltet ? 3 : f.tage === 0 ? 0 : f.tage < 0 ? 1 : 2);
  /* NK nie einzeln, Info nie (Owner-Vorgabe 15.11.2026: NK-Timelines nur als Link). */
  /* Nur Owner-Handlungen: Info- und cc-Prüffristen nie (Nachträge 2 und 3). */
  const imFenster = fristen.filter(f => f.tage <= HANDELN_TAGE && !istInfoFrist(f.titel) && !istCcFrist(f.titel));
  const nk = imFenster.filter(f => f.nk || istNkFrist(f));
  const faellig = imFenster.filter(f => !(f.nk || istNkFrist(f)))
    .sort((a, b) => rang(a) - rang(b) || (a.tage < 0 && b.tage < 0 ? b.tage - a.tage : a.tage - b.tage)
      || a.bereich.localeCompare(b.bereich));
  const zeilen = faellig.slice(0, HANDELN_ZEILEN_MAX).map(handelnZeile);
  const mehr = faellig.length - HANDELN_ZEILEN_MAX;
  if (mehr > 0) zeilen.push(`+ ${mehr} weitere → ${FRISTEN_URL}`);
  if (nk.length) {
    const ueber = nk.filter(f => f.tage < 0).length;
    zeilen.push(`🏠 NK: ${nk.length} offen${ueber ? ` (${ueber} überfällig)` : ''} → ${FRISTEN_URL}`);
  }
  if (ausfall.length) zeilen.push(ausfallZeile(ausfall.join(', ')));
  if (!zeilen.length) return [];
  return ['', `${RUBRIK}⚡ Jetzt handeln`, ...zeilen];
}

function tagAbschnitt(titel: string, termine: KurzTermin[] | null, etappen: KurzEtappe[], zusatz?: string): string[] {
  const zeilen: string[] = [];
  /* Der Reise-Import legt Flüge zusätzlich als Kalendertermin an („✈ AC564 YVR → SFO"):
     steht die Flugnummer schon als Etappe da, entfällt der Termin. */
  const nummern = etappen.map(e => e.titel.split(' ')[0]).filter(Boolean);
  const ohneDoppel = (termine ?? []).filter(t => !(/^✈/.test(t.titel) && nummern.some(n => t.titel.includes(n))));
  const eintraege = [
    ...etappen.map(e => `${e.symbol} ${e.zeit} ${e.titel}`),
    ...ohneDoppel.map(t => `• ${t.zeit} ${t.titel}`),
  ];
  zeilen.push(...eintraege.slice(0, TERMINE_KURZ_MAX));
  if (eintraege.length > TERMINE_KURZ_MAX) zeilen.push(`+ ${eintraege.length - TERMINE_KURZ_MAX} weitere → ${DASHBOARD_URL}?tab=calendar`);
  if (termine === null) zeilen.push(ausfallZeile('Kalender'));
  else if (!eintraege.length) zeilen.push('• keine Termine');
  if (zusatz) zeilen.push(zusatz);
  return ['', `${RUBRIK}${titel}`, ...zeilen];
}

/** Zuordnungsfragen nur, wenn es welche gibt; ausgefallene Quellen als eine Zeile. */
export function zuordnungKurz(st: VorbriefingStand | null): { abschnitt: string[]; quellenZeile: string | null } {
  if (!st) return { abschnitt: [], quellenZeile: ausfallZeile('Vorlauf-Suche') };
  const fehlend = (st.quellen ?? []).filter(q => !q.ok).map(q => q.name);
  if (st.abbruch) fehlend.push(`Vorlauf-Suche (${st.abbruch})`);
  const quellenZeile = fehlend.length ? `⚠️ Quellen nicht abrufbar: ${fehlend.join(', ')}` : null;
  const fragen = st.fragen ?? [];
  if (!fragen.length) return { abschnitt: [], quellenZeile };
  const zeilen = fragen.slice(0, ZUORDNUNG_KURZ_MAX).map(f => `• ${f.kurz}: ${f.frage} → ${f.freigabe}`);
  if (fragen.length > ZUORDNUNG_KURZ_MAX) zeilen.push(`+ ${fragen.length - ZUORDNUNG_KURZ_MAX} weitere → ${DASHBOARD_URL}`);
  return { abschnitt: ['', `${RUBRIK}🧩 Zuordnungsfragen / Freigaben`, ...zeilen], quellenZeile };
}

function wetterZeile(w: KurzWetter | null): string {
  if (!w) return ausfallZeile('Wetter');
  const regen = w.regenAb !== null ? ` · 🌧 ab ${String(w.regenAb).padStart(2, '0')}:00` : '';
  return `🌡 jetzt ${w.jetztTemp}°C ${w.jetztText} · heute ${w.min}–${w.max}°C${regen}`;
}

function fussZeilen(ccLogin: string | null): string[] {
  return ['', `Vollansicht → ${DASHBOARD_URL}`, ...(ccLogin ? [ccLogin] : [])];
}

/* ── Morgen und Abend ────────────────────────────────────────────────────── */

export function morgenKurzZeilen(d: MorgenKurzDaten): string[] {
  const zeilen = [`${RUBRIK}☀️ Morgenbriefing ${d.datumKurz}${d.zustellung ? ` · ${d.zustellung}` : ''}`];
  zeilen.push(`📍 ${d.ort}${d.sonne ? ` · 🌅 ${d.sonne.auf} 🌇 ${d.sonne.unter}` : ''}`);
  zeilen.push(wetterZeile(d.wetter));

  const morgen = d.termineMorgen === null ? undefined
    : `morgen: ${d.termineMorgen === 0 ? 'keine Termine' : `${d.termineMorgen} Termin${d.termineMorgen === 1 ? '' : 'e'}`}`;
  zeilen.push(...tagAbschnitt('📆 Heute', d.termineHeute, d.etappenHeute, morgen));

  zeilen.push(...handelnAbschnitt(d.fristen, d.fristAusfall));

  const z = zuordnungKurz(d.zuordnung);
  zeilen.push(...z.abschnitt);

  const sonstiges: string[] = [];
  if (d.banking.length) sonstiges.push(...d.banking);
  if (d.gesundheit) sonstiges.push(d.gesundheit);
  if (d.trading) sonstiges.push(d.trading);
  if (z.quellenZeile) sonstiges.push(z.quellenZeile);
  if (sonstiges.length) zeilen.push('', ...sonstiges);

  zeilen.push(...fussZeilen(d.ccLogin));
  return zeilen;
}

/** „cc heute: erledigt n / Fehler n", Fehler mit Reportname (die Ablage liegt in Dropbox). */
export function ccHeuteZeilen(reports: CcReport[] | null): string[] {
  if (reports === null) return [ausfallZeile('Reportablage')];
  const erledigt = reports.filter(r => ccEinordnung(r.statusRoh) === 'erledigt').length;
  const fehler = reports.filter(r => /^(fehler|failed)/i.test(String(r.statusRoh || '').trim()));
  const zeilen = [`📋 cc heute: erledigt ${erledigt} / Fehler ${fehler.length}`];
  for (const r of fehler.slice(0, 2)) zeilen.push(`  ❌ ${r.titel || r.datei} → ${r.datei}`);
  if (fehler.length > 2) zeilen.push(`  + ${fehler.length - 2} weitere Fehler → ${DASHBOARD_URL}?tab=agents`);
  return zeilen;
}

export function abendKurzZeilen(d: AbendKurzDaten): string[] {
  const zeilen = [`${RUBRIK}🌙 Abendbriefing ${d.datumKurz}${d.zustellung ? ` · ${d.zustellung}` : ''}`, `📍 ${d.ort}`];
  zeilen.push(...tagAbschnitt('📆 Morgen', d.termineMorgen, d.etappenMorgen));
  zeilen.push(...handelnAbschnitt(d.fristen, d.fristAusfall));
  /* Quellenausfälle der Vorlauf-Suche meldet nur das Morgenbriefing (einmal täglich). */
  if (d.zuordnung !== undefined) zeilen.push(...zuordnungKurz(d.zuordnung).abschnitt);
  if (d.familie?.length) zeilen.push('', ...d.familie);
  zeilen.push('', ...ccHeuteZeilen(d.ccReports));
  zeilen.push(...fussZeilen(d.ccLogin));
  return zeilen;
}

/** Zeilen mit Inhalt — so zählt der Owner auf dem Telefon. */
export function zeilenZahl(zeilen: string[]): number {
  return zeilen.join('\n').split('\n').filter(z => z.trim() !== '').length;
}

/* ── Umrechnungen für den Aufrufer ───────────────────────────────────────── */

const ETAPPEN_TYPEN: Record<string, string> = { flight: '✈️', transfer: '🚆' };

/**
 * Flüge und Umstiege eines Ortskalendertags aus den Reisesegmenten.
 * `datetime_local` ist „YYYY-MM-DD HH:MM" in Ortszeit der Abfahrt — genau so
 * steht sie auf der Buchung.
 */
export function etappenAm(segmente: Array<{ type: string; datetime_local: string; title: string }>, tag: string): KurzEtappe[] {
  return segmente
    .filter(s => ETAPPEN_TYPEN[s.type] && String(s.datetime_local || '').slice(0, 10) === tag)
    .sort((a, b) => a.datetime_local.localeCompare(b.datetime_local))
    .map(s => ({ symbol: ETAPPEN_TYPEN[s.type], zeit: String(s.datetime_local).slice(11, 16) || '–', titel: s.title }));
}

/** cc-Login-Zeile nur, wenn sie warnt: Fehler oder Ablauf in weniger als 14 Tagen. */
export function ccLoginKurz(zeile: string | null, ablauf: string | null, heute: string): string | null {
  if (zeile === null) return ausfallZeile('cc-Login');
  if (!/^🔑/.test(zeile)) return zeile;
  if (!ablauf || !/^\d{4}-\d{2}-\d{2}$/.test(ablauf)) return zeile;
  const tage = Math.round((Date.parse(`${ablauf}T00:00:00Z`) - Date.parse(`${heute}T00:00:00Z`)) / 86_400_000);
  return tage < CC_LOGIN_WARN_TAGE ? `⚠️ cc-Login: läuft ab in ${tage} Tagen (${ablauf.split('-').reverse().join('.')})` : null;
}
