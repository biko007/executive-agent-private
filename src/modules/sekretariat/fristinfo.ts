/**
 * sekretariat/fristinfo — Wo steht eine Frist, wann wird erinnert, was passiert danach (Owner 11.12.2026 10:42).
 *
 * Anlass: Vorgang v-835d99df (M365 SMS-Authentifizierung, 01.02.2027). Der Owner konnte im Freigabefenster nicht
 * erkennen, wo die Frist angelegt wird und wann erinnert wird. Dieses Modul rechnet beides fest (keine KI) und ist
 * die eine Quelle für Dashboard (Vorgang, Freigabefenster) und Morgenbriefing (Vorwarnung).
 *
 * Erinnerungswege einer angelegten Frist (`fristen[]` am Vorgang):
 *   1. Vollfassung des Briefings und Dashboard ab Vorlauf (`vorlaufTage`, sonst 14 Tage; briefing/quellen.ts).
 *   2. NEU Vorwarnung: Frist, die bei Anlage mehr als 30 Tage entfernt war → 14 Tage vorher EINMAL eine Zeile im
 *      Morgenbriefing (Telegram, keine eigene Nachricht). Gilt auch für bestehende Fristen (ohne `angelegt` zählt
 *      die Anlage des Vorgangs).
 *   3. „⚡ Jetzt handeln“ in Telegram ab 2 Tage vorher und überfällig (briefing/kurz.ts HANDELN_TAGE), ruht nach
 *      3 zugestellten Briefings (Telegram-Diät, briefing/diaet.ts ZOMBIE_MAX).
 *   4. Nur mit Häkchen: Eintrag im M365-Kalender mit Outlook-Erinnerung einen Tag vorher (kalender.ts).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ERINNERUNG_MIN } from './kalender.js';

/** Vorwarnung: Frist bei Anlage weiter als 30 Tage entfernt → 14 Tage vorher. */
export const VORWARNUNG_AB_TAGE = 30;
export const VORWARNUNG_TAGE = 14;
/** Wie briefing/kurz.ts HANDELN_TAGE (Modulgrenze: Wert hier gespiegelt, Test hält beide gleich). */
export const HANDELN_TAGE = 2;
/** Wie briefing/quellen.ts SEKRETARIAT_VORLAUF_TAGE. */
export const VORLAUF_STANDARD = 14;
/** Wie briefing/diaet.ts ZOMBIE_MAX. */
export const RUHT_NACH_BRIEFINGS = 3;

export interface FristEintrag {
  termin: string; was?: string; angelegt?: string; vorlaufTage?: number | string | null; erledigt?: string;
  /** Kalendereintrag per Häkchen (kalender.ts) */
  kalender?: { id: string; angelegt: string } | null;
}
export interface VorgangFuerFrist {
  kennung: string; kurz?: string | null; titel: string; status: string; vorschlag?: string; erstellt: string;
  frist?: string | null; fristen?: FristEintrag[];
  ruhen?: { bedingung: string; wiedervorlage: string; art?: string } | null;
  warten?: { worauf: string; termin: string; kalender?: unknown } | null;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const tag = (d: string) => Date.parse(`${d.slice(0, 10)}T00:00:00Z`);
export const tageZwischen = (von: string, bis: string) => Math.round((tag(bis) - tag(von)) / 86_400_000);
const minus = (d: string, n: number) => new Date(tag(d) - n * 86_400_000).toISOString().slice(0, 10);
const dm = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;

/** Anlage der Frist; fehlt sie (Altbestand), die Anlage des Vorgangs. */
export function angelegtAm(f: FristEintrag, v: Pick<VorgangFuerFrist, 'erstellt'>): string {
  return String(f.angelegt || v.erstellt || '').slice(0, 10);
}

/** Bekommt diese Frist eine Vorwarnung (bei Anlage > 30 Tage entfernt)? */
export function mitVorwarnung(f: FristEintrag, v: Pick<VorgangFuerFrist, 'erstellt'>): boolean {
  const an = angelegtAm(f, v);
  return ISO.test(f.termin) && ISO.test(an) && tageZwischen(an, f.termin) > VORWARNUNG_AB_TAGE;
}

export const vorwarnungSchluessel = (v: Pick<VorgangFuerFrist, 'kennung'>, f: FristEintrag) => `${v.kennung}|${f.termin}|${String(f.was ?? '').slice(0, 60)}`;

export interface Vorwarnung { schluessel: string; kurz: string; was: string; termin: string; tage: number }

/**
 * Vorwarnungen für heute (rein, getestet): offene Fristen nicht erledigter Vorgänge mit Vorwarnung, 14 bis 3 Tage
 * vorher (ab 2 Tagen greift „Jetzt handeln“), noch nicht gemeldet. Fällt der 14. Tag aus (kein Briefing, Einführung),
 * kommt die Vorwarnung am nächsten Morgen — einmal.
 */
export function vorwarnungen(vorgaenge: VorgangFuerFrist[], heute: string, gemeldet: Set<string>): Vorwarnung[] {
  const raus: Vorwarnung[] = [];
  for (const v of vorgaenge) {
    if (!v || v.status === 'erledigt' || !Array.isArray(v.fristen)) continue;
    for (const f of v.fristen) {
      if (!f || f.erledigt || !ISO.test(String(f.termin)) || !mitVorwarnung(f, v)) continue;
      const tage = tageZwischen(heute, f.termin);
      if (tage > VORWARNUNG_TAGE || tage <= HANDELN_TAGE) continue;
      const schluessel = vorwarnungSchluessel(v, f);
      if (gemeldet.has(schluessel)) continue;
      raus.push({ schluessel, kurz: v.kurz || v.kennung, was: String(f.was || v.titel).replace(/\s+/g, ' ').trim(), termin: f.termin, tage });
    }
  }
  return raus.sort((a, b) => a.termin.localeCompare(b.termin));
}

/** Zeilen fürs Morgenbriefing (Telegram-Diät: höchstens 3, Rest als Zähler mit Link). */
export function vorwarnungZeilen(l: Vorwarnung[], link: string): string[] {
  if (!l.length) return [];
  const kuerzen = (s: string) => (s.length > 70 ? `${s.slice(0, 69)}…` : s);
  const zeilen = l.slice(0, 3).map((w) => `⏳ Vorwarnung: ${w.kurz} – ${kuerzen(w.was)} am ${dm(w.termin).slice(0, 6)} (in ${w.tage} Tagen)`);
  if (l.length > 3) zeilen.push(`⏳ + ${l.length - 3} weitere Vorwarnungen → ${link}`);
  return zeilen;
}

export interface Erinnerung { datum: string; was: string; vorbei: boolean }
export interface FristInfo {
  datum: string; was: string; wo: string; kalender: boolean; erinnerungen: Erinnerung[]; danach: string; erledigt: string | null;
}

/** Erinnerungen und Folgen einer (angelegten oder geplanten) Frist. */
export function fristErklaerung(f: FristEintrag, v: Pick<VorgangFuerFrist, 'erstellt' | 'status'>, heute: string, kalender: boolean): FristInfo {
  const roh = f.vorlaufTage;
  const vorlauf = roh !== null && roh !== undefined && roh !== '' && Number.isFinite(Number(roh)) ? Number(roh) : VORLAUF_STANDARD;
  const e: Erinnerung[] = [];
  const add = (datum: string, was: string) => e.push({ datum, was, vorbei: datum < heute });
  add(minus(f.termin, vorlauf), `Dashboard und Briefing-Vollfassung ab ${vorlauf} Tagen vorher (bis erledigt)`);
  if (mitVorwarnung(f, v)) add(minus(f.termin, VORWARNUNG_TAGE), 'Vorwarnung einmal im Morgenbriefing (Telegram), 14 Tage vorher');
  add(minus(f.termin, HANDELN_TAGE), `„⚡ Jetzt handeln“ im Telegram-Briefing ab 2 Tagen vorher; ruht nach ${RUHT_NACH_BRIEFINGS} Briefings ohne Änderung`);
  if (kalender) add(minus(f.termin, ERINNERUNG_MIN / 1440), 'Outlook-Erinnerung des Kalendereintrags, 1 Tag vorher');
  e.sort((a, b) => a.datum.localeCompare(b.datum));
  const wv = /^wiedervorlage/i.test(String(f.was ?? ''));
  return {
    datum: f.termin, was: String(f.was || (wv ? 'Wiedervorlage' : 'Frist')), erledigt: f.erledigt ? String(f.erledigt).slice(0, 10) : null,
    wo: kalender ? 'im Vorgang (bikosoc) und im M365-Kalender juergen.bickel@' : 'im Vorgang (bikosoc); kein Kalendereintrag',
    kalender, erinnerungen: e,
    danach: wv
      ? `Der Status bleibt „${v.status}“; die Wiedervorlage ist eine Frist. Danach steht sie als überfällig unter „Jetzt handeln“, bis der Vorgang erledigt ist.`
      : 'Danach steht die Frist als überfällig unter „Jetzt handeln“, bis der Vorgang oder die Frist erledigt ist (Fristen-Abgleich erledigt Fristen mit Mail-Bezug selbst).',
  };
}

export interface VorgangFristInfo {
  fristen: FristInfo[];
  /** Frist laut Akte (KI), die noch nicht angelegt ist — z. B. vor der Freigabe „Frist anlegen“. */
  akte: { datum: string; hinweis: string; beiFreigabe: FristInfo } | null;
  ruhen: string | null;
  /** „wartet“ mit Termin (warten.ts): worauf, wann es zurückkommt, was dann passiert. */
  warten: string | null;
}

/** Alles für die Anzeige am Vorgang und im Freigabefenster (rein, getestet). */
export function vorgangFristInfo(v: VorgangFuerFrist, heute: string): VorgangFristInfo {
  const offen = (v.fristen ?? []).filter((f) => f && ISO.test(String(f.termin)) && !f.erledigt);
  const fristen = offen.map((f) => fristErklaerung(f, v, heute, !!f.kalender)).sort((a, b) => a.datum.localeCompare(b.datum));
  const akteDatum = typeof v.frist === 'string' && ISO.test(v.frist.slice(0, 10)) ? v.frist.slice(0, 10) : null;
  const akte = akteDatum && !offen.some((f) => f.termin === akteDatum)
    ? {
      datum: akteDatum,
      hinweis: v.vorschlag === 'd'
        ? 'Frist laut Akte, noch nicht angelegt. Mit der Freigabe legt cc sie im Vorgang an; bis dahin erinnert nur der Zähler „📋 Entscheidungen“ ab 2 Tagen vorher.'
        : 'Frist laut Akte, nicht als Frist angelegt; es erinnert nur der Zähler „📋 Entscheidungen“ ab 2 Tagen vorher.',
      /* So sähe es nach der Freigabe aus: Anlage heute, Vorlauf Standard. */
      beiFreigabe: fristErklaerung({ termin: akteDatum, angelegt: heute }, v, heute, false),
    }
    : null;
  const ruhen = v.status === 'ruhend' && v.ruhen?.art === 'wiedervorlage'
    ? `Wiedervorlage: ruht bis ${dm(v.ruhen.wiedervorlage)} und erscheint dann wieder normal. Ein neuer Fakt (neue Post, zugeordnete Zahlung, Ihr Kommentar oder Ihre Anweisung) weckt sofort. Bis dahin nicht im Briefing; nur eine harte Frist vor dem Datum erscheint als „ruht, aber Frist“.`
    : v.status === 'ruhend' && v.ruhen
    ? `Ruht. Wieder offen spätestens am ${dm(v.ruhen.wiedervorlage)} (Stundenlauf) oder früher, sobald die Bedingung erfüllt ist („${v.ruhen.bedingung}“) – dann steht der Vorgang wieder unter „Für Sie“. Fristen vor dem Wiedervorlagedatum erinnern während des Ruhens als „ruht, aber Frist“, spätere erst nach dem Wecken.`
    : null;
  const warten = v.status === 'wartet' && v.warten
    ? `Wartet auf „${v.warten.worauf}“ – Termin ${dm(v.warten.termin)}${v.warten.kalender ? ' (auch im M365-Kalender)' : ''}. `
      + 'Trifft es ein (passender Umsatz ±2 % mit Stichwort oder Post zum Vorgang, Stundenlauf), steht der Vorgang mit Hinweis wieder unter „Für Sie“ (Ergebnis prüfen). '
      + `Sonst am ${dm(v.warten.termin)} wieder offen als „Überfällig: … ist nicht eingetroffen“ unter „⚡ Jetzt handeln“. Fristen des Vorgangs erinnern weiter.`
    : null;
  return { fristen, akte, ruhen, warten };
}

// ── Gedächtnis der Vorwarnungen (nur nach Zustellung geschrieben, wie die Telegram-Diät) ──

const PERSONAL = path.join(os.homedir(), '.openclaw', 'workspace', 'artifacts', 'personal');
export const VORWARNUNG_DATEI = path.join(PERSONAL, 'briefing', 'vorwarnung-gemeldet.json');
export const ABBILD = path.join(PERSONAL, 'sekretariat', 'vorgaenge.json');

export function leseGemeldet(datei = VORWARNUNG_DATEI): Set<string> {
  try { const d = JSON.parse(fs.readFileSync(datei, 'utf-8')); return new Set(Array.isArray(d?.gemeldet) ? d.gemeldet.map((x: any) => String(x.schluessel ?? x)) : []); }
  catch { return new Set(); }
}

/** Vorwarnungen für heute aus dem Lese-Abbild des Sekretariats. Fehlt das Abbild: keine. */
export function vorwarnungenHeute(heute: string, abbild = ABBILD, datei = VORWARNUNG_DATEI): Vorwarnung[] {
  if (!fs.existsSync(abbild)) return [];
  const d = JSON.parse(fs.readFileSync(abbild, 'utf-8'));
  return vorwarnungen(Array.isArray(d?.vorgaenge) ? d.vorgaenge : [], heute, leseGemeldet(datei));
}

/** Nach Zustellung: gezeigte Vorwarnungen merken (alte nach 60 Tagen raus). */
export function vermerkeGemeldet(schluessel: string[], jetzt: Date, datei = VORWARNUNG_DATEI): void {
  if (!schluessel.length) return;
  let alt: Array<{ schluessel: string; zeit: string }> = [];
  try { const d = JSON.parse(fs.readFileSync(datei, 'utf-8')); alt = Array.isArray(d?.gemeldet) ? d.gemeldet : []; } catch { /* erste Meldung */ }
  const grenze = new Date(jetzt.getTime() - 60 * 86_400_000).toISOString();
  const neu = [...alt.filter((x) => x?.zeit >= grenze && !schluessel.includes(x.schluessel)), ...schluessel.map((s) => ({ schluessel: s, zeit: jetzt.toISOString() }))];
  fs.mkdirSync(path.dirname(datei), { recursive: true });
  const tmp = `${datei}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ gemeldet: neu }, null, 1));
  fs.renameSync(tmp, datei);
}
