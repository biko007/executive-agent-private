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
/** Reiter „Sekretariat“ (Owner-Entscheidung 03.12.2026): dort werden Entscheidungen bearbeitet und freigegeben. */
export const SEKRETARIAT_URL = `${DASHBOARD_URL}?tab=sekretariat`;
/** Liste „Für Sie“ im Sekretariat — dieselbe Liste wie „Jetzt handeln“ (Owner 22.12.2026). */
export const FUER_SIE_URL = `${SEKRETARIAT_URL}&ansicht=fuer-sie`;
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
  /** Fingerabdruck für Statusänderung/Owner-Interaktion (z. B. Vorgangsstatus + aktualisiert) — reaktiviert ruhende Punkte (diaet.ts) */
  stand?: string;
  /**
   * Punkt aus dem Sekretariat (Owner 22.12.2026, `sekretariat/briefing-stand.ts`): schon nach den Regeln von „Für Sie“
   * ausgewählt. Die Textregeln für NK-, Info- und cc-Fristen gelten dafür nicht — ein N24-Vorgang zur Freigabe ist
   * keine NK-Timeline, sondern eine Owner-Entscheidung.
   */
  sek?: boolean;
}

/** Schlüssel eines „Jetzt handeln"-Punkts über Briefings hinweg (Telegram-Diät 29.11.2026). */
export function handelnSchluessel(f: Pick<HandelnFrist, 'bereich' | 'titel'>): string {
  return `${f.bereich}|${f.titel}`;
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

/** Sonne und Mond eines Ortskalendertags (aus astroOrtszeit). */
export interface KurzAstro {
  sonneAuf: string;
  sonneUnter: string;
  mondIcon: string;
  mondPhase: string;
  /** beleuchteter Anteil in % */
  prozent: number;
  mondAuf: string | null;
  mondUnter: string | null;
}

/** Wetter für morgen, fürs Abendbriefing (Owner-Wunsch 29.11.2026: morgens UND abends). */
export interface KurzWetterMorgen {
  /** Temperatur und Text zur Morgenstunde (07:00 Ortszeit); null = nicht in der Vorhersage */
  fruehTemp: number | null;
  fruehText: string | null;
  min: number;
  max: number;
  regenAb: number | null;
}

/** Zuordnungsfragen als Zähler (Telegram-Diät 29.11.2026). */
export interface ZuordnungZaehler {
  stand: VorbriefingStand | null;
  /** noch nie in einem zugestellten Briefing; null = unbekannt */
  neu: number | null;
  /** Bestand: alle offenen Vorgänge, die eine Freigabe brauchen (Review 29.11.2026); fehlt er, zählt das Vorlauf-Fenster */
  offen?: number | null;
  /** davon fällig: Frist ≤ 2 Tage oder abgelaufen (Owner 03.12.2026) */
  faellig?: number | null;
  /**
   * Stand „Für Sie“ aus dem Sekretariat (Owner 22.12.2026). Ist er da, zählt allein er — gleiche Zahl wie das Dashboard,
   * unabhängig von der Vorlauf-Suche. Die Vorlauf-Suche liefert dann nur noch die Zeile „Quellen nicht abrufbar“.
   */
  fuerSie?: { offen: number; faellig: number; neu: number } | null;
}

export interface MorgenKurzDaten {
  /** „So 15.11." */
  datumKurz: string;
  /** Zustellzeit „07:00 San Francisco (16:00 Berlin)" aus dem Ortszeit-Zeitplan */
  zustellung?: string;
  /** „Vancouver (Ortszeit, MEZ −9 h)" */
  ort: string;
  /** Sonne und Mond heute; null = nicht berechenbar */
  astro: KurzAstro | null;
  wetter: KurzWetter | null;
  /** null = Kalender nicht abrufbar */
  termineHeute: KurzTermin[] | null;
  termineMorgen: number | null;
  etappenHeute: KurzEtappe[];
  fristen: HandelnFrist[];
  /** Fristquellen, die nicht geantwortet haben */
  fristAusfall: string[];
  zuordnung: ZuordnungZaehler;
  /** Zahl ruhender „Jetzt handeln"-Punkte (gezeigt ≥ 3×), nur Zähler mit Link */
  ruhend?: number;
  /** Umbau Stufe 5: Wochenzähler des ältesten ruhenden Punkts */
  ruhendWochen?: number;
  /** fertige Zeilen, nur bei Handlungsbedarf */
  banking: string[];
  /** fertige Zeile, nur bei aktivem Alert */
  gesundheit: string | null;
  /** fertige Zeile, nur bei Fehler oder fehlender Verbindung */
  trading: string | null;
  /** fertige Zeile, nur bei Ablauf < 14 Tage oder Fehler */
  ccLogin: string | null;
  /** Snow Monitor (30.11.2026): Einschub an Berichtstagen, sonst null/fehlt */
  schnee?: string | null;
  /** Zahlungslauf (09.12.2026): montags die Woche, sonst nur bei fälligen Überweisungen; null/fehlt = keine Zeile */
  zahlungen?: string | null;
  /** Zahlungsquellen (Owner 10.12.2026, Punkt 3c): manuelle Quellen fällig — am Fälligkeitstag, sonst montags. */
  quellen?: string | null;
  /** Wochenkennzahlen Sekretariat (Owner 10.12.2026, Punkt 8): nur montags, sonst null/fehlt. */
  qualitaet?: string | null;
  /** Privatausgaben (Owner 10./11.12.2026): nur montags eine Zeile, keine eigene Meldung. */
  privat?: string | null;
  /** Vorwarnung 14 Tage vor Fristen, die bei Anlage > 30 Tage entfernt waren (Owner 11.12.2026; sekretariat/fristinfo.ts) */
  vorwarnung?: string[] | null;
}

export interface AbendKurzDaten {
  datumKurz: string;
  zustellung?: string;
  ort: string;
  /** Sonne und Mond MORGEN (Owner-Wunsch 29.11.2026) */
  astroMorgen?: KurzAstro | null;
  /** Wetter morgen früh und tagsüber */
  wetterMorgen?: KurzWetterMorgen | null;
  termineMorgen: KurzTermin[] | null;
  etappenMorgen: KurzEtappe[];
  fristen: HandelnFrist[];
  fristAusfall: string[];
  /**
   * ABEND = DELTA (Telegram-Diät 29.11.2026): Schlüssel der „Jetzt handeln"-Punkte, die das
   * Morgenbriefing desselben Tages gezeigt hat; sie kommen abends nicht wieder. null = kein
   * Morgenstand (dann wie bisher alle).
   */
  morgenGezeigt?: string[] | null;
  /** NK-Zählerstand des Morgens; die NK-Zeile kommt abends nur bei Änderung */
  nkMorgen?: number | null;
  /** seit dem Morgenbriefing erledigt; null/undefined = keine Zeile */
  erledigtSeitMorgen?: { fristen: number; vorgaenge: number } | null;
  /** cc-Reports seit dem Morgenbriefing (bzw. seit Tagesbeginn); null = Reportablage nicht lesbar */
  ccReports: CcReport[] | null;
  /** „seit dem Morgen" statt „heute" in der cc-Zeile */
  ccSeitMorgen?: boolean;
  /** Vorlauf-Suche — abends nur, wenn seit dem Morgen neue Fragen da sind */
  zuordnung?: ZuordnungZaehler;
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

/**
 * Titel in Telegram höchstens so lang (Telegram-Diät 29.11.2026): Die Bildunterschrift
 * fasst 1024 Zeichen; Sekretariat-Titel sind oft ganze Sätze. Der volle Text steht im Dashboard.
 */
export const HANDELN_TITEL_MAX = 70;

function kuerze(t: string, max: number): string {
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

/** Eine Fristzeile: Überfällige nur mit Tagen, ohne Wiederholungstext. */
export function handelnZeile(f: HandelnFrist): string {
  const symbol = f.tage < 0 ? '🔴' : f.tage === 0 ? '⚠️' : '•';
  const datum = f.tage > 0 ? ` (${tagMonat(f.termin)})` : '';
  const freigabe = f.freigabe ? ` → ${f.freigabe}` : '';
  return `${symbol} ${f.bereich} — ${kuerze(f.titel, HANDELN_TITEL_MAX)}: ${tageText(f.tage)}${datum}${freigabe}`;
}

/**
 * Was unter „Jetzt handeln" einzeln stehen darf (sortiert) und die NK-Fristen
 * für die Zählerzeile. Reihenfolge: heute, dann überfällig (die jüngsten
 * zuerst), dann die nächsten Tage; lange unbearbeitete ans Ende.
 */
export function handelnFaellig(fristen: HandelnFrist[]): { faellig: HandelnFrist[]; nk: HandelnFrist[] } {
  const rang = (f: HandelnFrist) => (f.veraltet ? 3 : f.tage === 0 ? 0 : f.tage < 0 ? 1 : 2);
  /* NK nie einzeln, Info nie (Owner-Vorgabe 15.11.2026: NK-Timelines nur als Link). */
  /* Nur Owner-Handlungen: Info- und cc-Prüffristen nie (Nachträge 2 und 3). */
  const imFenster = fristen.filter(f => f.tage <= HANDELN_TAGE && (f.sek || (!istInfoFrist(f.titel) && !istCcFrist(f.titel))));
  const istNk = (f: HandelnFrist) => !f.sek && (f.nk || istNkFrist(f));
  const nk = imFenster.filter(istNk);
  const faellig = imFenster.filter(f => !istNk(f))
    .sort((a, b) => rang(a) - rang(b) || (a.tage < 0 && b.tage < 0 ? b.tage - a.tage : a.tage - b.tage)
      || a.bereich.localeCompare(b.bereich));
  return { faellig, nk };
}

/** Optionen für „Jetzt handeln" (Telegram-Diät 29.11.2026). */
export interface HandelnOptionen {
  /** Zahl ruhender Punkte → eine Zeile „💤 n ruhend →" */
  ruhend?: number;
  /** Umbau Stufe 5 (Wochenzähler): ältester ruhender Punkt seit so vielen Wochen */
  ruhendWochen?: number;
  /** Diese Schlüssel nicht zeigen (abends: schon morgens gezeigt) */
  ohne?: Set<string>;
  /** NK-Zählerzeile zeigen (Standard ja) */
  nkZeile?: boolean;
  /** Überschrift (Standard „⚡ Jetzt handeln") */
  titel?: string;
}

/**
 * „Jetzt handeln": heute fällig, überfällig oder in höchstens HANDELN_TAGE.
 * Höchstens HANDELN_ZEILEN_MAX einzeln, der Rest als Zähler.
 */
export function handelnAbschnitt(fristen: HandelnFrist[], ausfall: string[], o: HandelnOptionen = {}): string[] {
  const { faellig: alle, nk } = handelnFaellig(fristen);
  const faellig = o.ohne ? alle.filter(f => !o.ohne!.has(handelnSchluessel(f))) : alle;
  const zeilen = faellig.slice(0, HANDELN_ZEILEN_MAX).map(handelnZeile);
  const mehr = faellig.length - HANDELN_ZEILEN_MAX;
  if (mehr > 0) zeilen.push(`+ ${mehr} weitere → ${FUER_SIE_URL}`);
  if (nk.length && o.nkZeile !== false) {
    const ueber = nk.filter(f => f.tage < 0).length;
    zeilen.push(`🏠 NK: ${nk.length} offen${ueber ? ` (${ueber} überfällig)` : ''} → ${FRISTEN_URL}`);
  }
  /* Telegram-Diät: schon dreimal gezeigte Punkte nur als Zähler. Nicht „ruhend“ nennen — das ist im Sekretariat
     ein eigener Status (Owner 22.12.2026: Zahlen wie im Dashboard). */
  if (o.ruhend) zeilen.push(`💤 ${o.ruhend} schon 3× gemeldet${o.ruhendWochen ? `, ältester seit ${o.ruhendWochen} Woche${o.ruhendWochen === 1 ? '' : 'n'}` : ''} → ${FUER_SIE_URL}`);
  if (ausfall.length) zeilen.push(ausfallZeile(ausfall.join(', ')));
  if (!zeilen.length) return [];
  return ['', `${RUBRIK}${o.titel ?? '⚡ Jetzt handeln'}`, ...zeilen];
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

/**
 * Zuordnungsfragen nur als Zähler (Telegram-Diät 29.11.2026), seit 03.12.2026
 * als „📋 19 Entscheidungen offen (2 fällig, 3 neu) →“ mit Link auf den Reiter
 * Sekretariat. Keine Einzelliste, keine Dropbox-Pfade; die Liste steht im Dashboard. Ausgefallene Quellen als eine Zeile.
 * `nurNeu` (abends): Zeile nur, wenn es neue gibt.
 */
export function zuordnungKurz(z: ZuordnungZaehler, nurNeu = false): { zeile: string | null; quellenZeile: string | null } {
  const st = z.stand;
  if (z.fuerSie) {
    const fehlend = st ? (st.quellen ?? []).filter(q => !q.ok).map(q => q.name) : [];
    if (st?.abbruch) fehlend.push(`Vorlauf-Suche (${st.abbruch})`);
    const { offen, faellig, neu } = z.fuerSie;
    const quellenZeile = fehlend.length ? `⚠️ Quellen nicht abrufbar: ${fehlend.join(', ')}` : null;
    if (!offen || (nurNeu && !neu)) return { zeile: null, quellenZeile };
    const zusatz = [faellig ? `${faellig} fällig` : '', neu ? `${neu} neu` : ''].filter(Boolean).join(', ');
    return {
      zeile: nurNeu ? `📋 Für Sie: ${neu} neu seit dem Morgen (${offen} insgesamt) → ${FUER_SIE_URL}`
        : `📋 Für Sie: ${offen}${zusatz ? ` (${zusatz})` : ''} → ${FUER_SIE_URL}`,
      quellenZeile,
    };
  }
  if (!st) return { zeile: null, quellenZeile: ausfallZeile('Vorlauf-Suche') };
  const fehlend = (st.quellen ?? []).filter(q => !q.ok).map(q => q.name);
  if (st.abbruch) fehlend.push(`Vorlauf-Suche (${st.abbruch})`);
  const quellenZeile = fehlend.length ? `⚠️ Quellen nicht abrufbar: ${fehlend.join(', ')}` : null;
  const n = Math.max(z.offen ?? 0, (st.fragen ?? []).length);
  const neu = z.neu ?? 0;
  if (!n || (nurNeu && !neu)) return { zeile: null, quellenZeile };
  /* Seit 03.12.2026 „Entscheidungen“ mit Link auf den Reiter Sekretariat — dort
     werden sie bearbeitet und freigegeben (Owner-Entscheidung 2: Telegram nur mit Link). */
  const wort = (k: number) => `Entscheidung${k === 1 ? '' : 'en'}`;
  const faellig = z.faellig ?? 0;
  const zusatz = [faellig ? `${faellig} fällig` : '', neu ? `${neu} neu` : ''].filter(Boolean).join(', ');
  const zeile = nurNeu
    ? `📋 ${neu} neue ${wort(neu)} seit dem Morgen (${n} offen) → ${SEKRETARIAT_URL}`
    : `📋 ${n} ${wort(n)} offen${zusatz ? ` (${zusatz})` : ''} → ${SEKRETARIAT_URL}`;
  return { zeile, quellenZeile };
}

/** „🌅 07:53 🌇 16:36 · 🌖 Abnehmender Mond 60 % · Mond 23:18–12:45" */
export function sonneMondZeile(a: KurzAstro | null, praefix = ''): string {
  if (!a) return ausfallZeile('Sonne/Mond');
  const mond = a.mondAuf && a.mondUnter ? ` · Mond ${a.mondAuf}–${a.mondUnter}`
    : a.mondAuf ? ` · Mond auf ${a.mondAuf}` : a.mondUnter ? ` · Mond unter ${a.mondUnter}` : '';
  return `🌅 ${praefix}${a.sonneAuf} 🌇 ${a.sonneUnter} · ${a.mondIcon} ${a.mondPhase} ${a.prozent} %${mond}`;
}

/** „🌡 morgen früh 2°C bedeckt · tagsüber 1–6°C · 🌧 ab 10:00" */
export function wetterMorgenZeile(w: KurzWetterMorgen | null | undefined): string {
  if (!w) return ausfallZeile('Wetter');
  const frueh = w.fruehTemp !== null ? `morgen früh ${w.fruehTemp}°C${w.fruehText ? ` ${w.fruehText}` : ''} · tagsüber` : 'morgen';
  const regen = w.regenAb !== null ? ` · 🌧 ab ${String(w.regenAb).padStart(2, '0')}:00` : '';
  return `🌡 ${frueh} ${w.min}–${w.max}°C${regen}`;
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
  zeilen.push(`📍 ${d.ort}`);
  zeilen.push(sonneMondZeile(d.astro));
  zeilen.push(wetterZeile(d.wetter));

  const morgen = d.termineMorgen === null ? undefined
    : `morgen: ${d.termineMorgen === 0 ? 'keine Termine' : `${d.termineMorgen} Termin${d.termineMorgen === 1 ? '' : 'e'}`}`;
  zeilen.push(...tagAbschnitt('📆 Heute', d.termineHeute, d.etappenHeute, morgen));

  zeilen.push(...handelnAbschnitt(d.fristen, d.fristAusfall, { ruhend: d.ruhend, ruhendWochen: d.ruhendWochen }));

  const z = zuordnungKurz(d.zuordnung);

  const sonstiges: string[] = [];
  if (d.vorwarnung?.length) sonstiges.push(...d.vorwarnung);
  if (z.zeile) sonstiges.push(z.zeile);
  if (d.zahlungen) sonstiges.push(d.zahlungen);
  if (d.quellen) sonstiges.push(d.quellen);
  if (d.qualitaet) sonstiges.push(d.qualitaet);
  if (d.privat) sonstiges.push(d.privat);
  if (d.banking.length) sonstiges.push(...d.banking);
  if (d.gesundheit) sonstiges.push(d.gesundheit);
  if (d.trading) sonstiges.push(d.trading);
  if (z.quellenZeile) sonstiges.push(z.quellenZeile);
  if (d.schnee) sonstiges.push(d.schnee);
  if (sonstiges.length) zeilen.push('', ...sonstiges);

  zeilen.push(...fussZeilen(d.ccLogin));
  return zeilen;
}

/** „cc heute: erledigt n / Fehler n", Fehler mit Reportname (die Ablage liegt in Dropbox). */
export function ccHeuteZeilen(reports: CcReport[] | null, seitMorgen = false): string[] {
  if (reports === null) return [ausfallZeile('Reportablage')];
  const erledigt = reports.filter(r => ccEinordnung(r.statusRoh) === 'erledigt').length;
  const fehler = reports.filter(r => /^(fehler|failed)/i.test(String(r.statusRoh || '').trim()));
  const zeilen = [`📋 cc ${seitMorgen ? 'seit dem Morgen' : 'heute'}: erledigt ${erledigt} / Fehler ${fehler.length}`];
  for (const r of fehler.slice(0, 2)) zeilen.push(`  ❌ ${r.titel || r.datei} → ${r.datei}`);
  if (fehler.length > 2) zeilen.push(`  + ${fehler.length - 2} weitere Fehler → ${DASHBOARD_URL}?tab=agents`);
  return zeilen;
}

/**
 * Abendbriefing = Delta (Telegram-Diät 29.11.2026): Termine morgen, was seit
 * dem Morgen neu oder erledigt ist, cc-Zähler. Nichts, was das Morgenbriefing
 * schon gezeigt hat. Ausnahme auf Owner-Wunsch: Sonne/Mond und Wetter für
 * morgen stehen auch abends.
 */
export function abendKurzZeilen(d: AbendKurzDaten): string[] {
  const zeilen = [`${RUBRIK}🌙 Abendbriefing ${d.datumKurz}${d.zustellung ? ` · ${d.zustellung}` : ''}`, `📍 ${d.ort}`];
  if (d.astroMorgen !== undefined) zeilen.push(sonneMondZeile(d.astroMorgen, 'morgen '));
  if (d.wetterMorgen !== undefined) zeilen.push(wetterMorgenZeile(d.wetterMorgen));
  zeilen.push(...tagAbschnitt('📆 Morgen', d.termineMorgen, d.etappenMorgen));

  const delta = Array.isArray(d.morgenGezeigt);
  if (delta) {
    const nkJetzt = handelnFaellig(d.fristen).nk.length;
    zeilen.push(...handelnAbschnitt(d.fristen, d.fristAusfall, {
      ohne: new Set(d.morgenGezeigt), nkZeile: d.nkMorgen == null || nkJetzt !== d.nkMorgen, titel: '⚡ Neu seit dem Morgen',
    }));
  } else {
    zeilen.push(...handelnAbschnitt(d.fristen, d.fristAusfall));
  }

  const sonstiges: string[] = [];
  const e = d.erledigtSeitMorgen;
  if (e && (e.fristen || e.vorgaenge)) {
    const teile = [e.fristen ? `${e.fristen} Frist${e.fristen === 1 ? '' : 'en'}` : '', e.vorgaenge ? `${e.vorgaenge} Vorgang${e.vorgaenge === 1 ? '' : 'e'}` : ''].filter(Boolean);
    sonstiges.push(`✅ Seit dem Morgen erledigt: ${teile.join(', ')}`);
  }
  /* Quellenausfälle der Vorlauf-Suche meldet nur das Morgenbriefing (einmal täglich). */
  if (d.zuordnung) {
    const z = zuordnungKurz(d.zuordnung, delta);
    if (z.zeile) sonstiges.push(z.zeile);
  }
  if (d.familie?.length) sonstiges.push(...d.familie);
  sonstiges.push(...ccHeuteZeilen(d.ccReports, !!d.ccSeitMorgen));
  zeilen.push('', ...sonstiges);
  /* Ablaufwarnung „läuft ab in n Tagen" steht schon morgens — abends nur Fehler (nichts zweimal am Tag). */
  zeilen.push(...fussZeilen(d.ccLogin && /läuft ab in/.test(d.ccLogin) ? null : d.ccLogin));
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

/* ── Bildunterschrift (Telegram-Diät 29.11.2026) ─────────────────────────── */

/** Telegram begrenzt die Bildunterschrift auf 1024 sichtbare Zeichen. */
export const CAPTION_MAX = 1024;

/**
 * Kurzfassung (fertiges Telegram-HTML) als Bildunterschrift: Dashboard-Links
 * werden zu antippbaren Pfeilen („→" mit Link), damit die langen Adressen
 * nicht gegen die 1024 Zeichen zählen. Nur Adressen des eigenen Dashboards.
 */
export function bildunterschrift(html: string): string {
  return html.replace(/→ (https:\/\/app\.bikobickel\.de\/dashboard\/[^\s<]*)/g, (_m, url: string) => `<a href="${url.replace(/"/g, '&quot;')}">→ öffnen</a>`);
}

/** Sichtbare Länge eines Telegram-HTML-Texts in UTF-16-Einheiten (Tags zählen nicht, Entitäten als ein Zeichen). */
export function sichtbareLaenge(html: string): number {
  const text = html.replace(/<[^>]+>/g, '').replace(/&(lt|gt|amp|quot);/g, '_');
  /* UTF-16-Einheiten wie Telegram: Emojis zählen doppelt (Review 29.11.2026). */
  return text.length;
}
