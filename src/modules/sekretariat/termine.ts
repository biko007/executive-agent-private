/**
 * sekretariat/termine — eine Terminüberwachung (Umbau Vorgangsverwaltung Stufe 5,
 * Owner-Freigabe 14.12.2026 17:40: „1. wird programmiert und wir programmieren bis zum Ziel ohne Unterbrechung!“).
 *
 * ANLASS (Plan, Abschnitt 1/3): Frist laut Akte, angelegte Fristen, Wiedervorlage, Wartet-Termin und
 * Ruhen-Wiedervorlage lagen in fünf Feldern mit vier Prüfstellen. Überfällige Fristen lösten nie „Dringend“ aus
 * (nur künftige ≤ 3 Tage), und eine KI-Frist eines Vorgangs, den kein Lauf mehr berührte, meldete sich nie.
 *
 * Jetzt:
 *  - `terminliste` legt alle Termine eines Vorgangs mit Art in EINE Liste. Die Bedeutungen bleiben getrennt
 *    (Frist = Owner muss handeln; Wartet/Ruhen = Wecken; Wiedervorlage = wieder vorlegen), die Mechanik ist eine.
 *  - `termineFaelligPruefen` ist der eine Prüfer im Stundenlauf (Ruhen → Warten → Nachholen, wie bisher in dieser
 *    Reihenfolge; die Einzelprüfer bleiben, damit ihre Tests und Rückwege gelten).
 *  - `terminDringend` meldet je Vorgang und Termin genau einmal „bald“ (≤ 3 Tage) und genau einmal „überfällig“,
 *    über ALLE offenen und wartenden Vorgänge — nicht nur die des Laufs. Ruhende nicht (der Owner hat sie bewusst
 *    zurückgestellt; ihre Wiedervorlage weckt sie). Höchstens DRINGEND_ZEILEN_MAX Zeilen, der Rest als Zähler.
 */
import { anzeigeName } from './kurz.js';
import type { Vorgang } from './lauf.js';
import { ruhendePruefen } from './ruhen.js';
import { wartendePruefen } from './warten.js';
import { zurueckgestellteNachholen } from './zurueckgestellt.js';

export type TerminArt = 'frist' | 'frist-angelegt' | 'delegation' | 'wiedervorlage' | 'wartet' | 'ruhen';

export interface Termin {
  vorgang: string;
  kurz: string;
  art: TerminArt;
  /** JJJJ-MM-TT */
  termin: string;
  was: string;
  /** Owner muss bis dahin handeln (Frist/Delegation) — nur diese können „Dringend“ sein. */
  ownerPflicht: boolean;
  /** Eintrag auch im M365-Kalender (Häkchen) */
  kalender: boolean;
}

/** Tage, ab denen eine künftige Frist dringend ist (wie bericht.ts DRINGEND_TAGE). */
export const TERMIN_DRINGEND_TAGE = 3;
export const DRINGEND_ZEILEN_MAX = 5;

const TAG = /^\d{4}-\d{2}-\d{2}$/;

/** Alle offenen Termine der nicht abgeschlossenen Vorgänge, früheste zuerst. */
export function terminliste(vorgaenge: Vorgang[]): Termin[] {
  const out: Termin[] = [];
  for (const v of vorgaenge) {
    if (v.status === 'erledigt' || v.status === 'abgelegt') continue;
    const kurz = anzeigeName(v);
    const basis = { vorgang: v.kennung, kurz };
    if (v.frist && TAG.test(v.frist)) out.push({ ...basis, art: 'frist', termin: v.frist, was: 'Frist laut Akte', ownerPflicht: true, kalender: false });
    for (const f of (v.fristen ?? []) as Array<{ termin: string; erledigt?: string; was?: string; quelle?: string; kalender?: unknown }>) {
      if (f.erledigt || !TAG.test(String(f.termin ?? ''))) continue;
      const was = String(f.was ?? 'Frist');
      const art: TerminArt = f.quelle === 'delegation' ? 'delegation' : /^wiedervorlage/i.test(was) ? 'wiedervorlage' : 'frist-angelegt';
      /* Gleiche Frist wie laut Akte nicht doppelt. */
      if (art === 'frist-angelegt' && f.termin === v.frist) continue;
      out.push({ ...basis, art, termin: f.termin, was, ownerPflicht: art !== 'wiedervorlage', kalender: !!f.kalender });
    }
    if (v.status === 'wartet' && v.warten?.termin) out.push({ ...basis, art: 'wartet', termin: v.warten.termin, was: `wartet auf ${v.warten.worauf}`, ownerPflicht: false, kalender: !!v.warten.kalender });
    if (v.status === 'ruhend' && v.ruhen?.wiedervorlage) out.push({ ...basis, art: 'ruhen', termin: v.ruhen.wiedervorlage, was: `ruht: ${v.ruhen.bedingung}`, ownerPflicht: false, kalender: false });
  }
  return out.sort((a, b) => a.termin.localeCompare(b.termin) || a.vorgang.localeCompare(b.vorgang));
}

/** Der eine Prüfer im Stundenlauf: fällige Wecktermine (Ruhen, Warten) und zurückgestellte Weckungen. */
export async function termineFaelligPruefen(o: { zustand: string; jetzt: Date; log?: (m: string) => void }):
  Promise<{ ruhend: { geweckt: unknown[]; geprueft: number }; wartet: { geweckt: unknown[]; geprueft: number }; nachgeholt: number; verworfen: number; gesperrt: number }> {
  const ruhend = await ruhendePruefen(o);
  const wartet = await wartendePruefen(o);
  const zn = await zurueckgestellteNachholen(o);
  return { ruhend: { geweckt: ruhend.geweckt, geprueft: ruhend.geprueft }, wartet: { geweckt: wartet.geweckt, geprueft: wartet.geprueft },
    nachgeholt: zn.nachgeholt.length, verworfen: zn.verworfen.length, gesperrt: zn.offen };
}

/** Merker je Vorgang/Termin/Phase: `<kennung>#<termin>#bald|ueberfaellig` → Zeit der Meldung. */
export type TerminMerker = Record<string, string>;

function tagKurz(t: string): string { return `${t.slice(8, 10)}.${t.slice(5, 7)}.`; }

/**
 * Dringend aus der Terminliste. `schonGemeldet(kennung, termin)` = der bisherige Lauf-Merker (bericht.ts) kennt
 * diese Frist schon als „bald“ — dann nicht doppelt. Rein: Der Aufrufer speichert `merker` nach dem Versand.
 */
export function terminDringend(p: { vorgaenge: Vorgang[]; jetzt: Date; merker: TerminMerker; schonGemeldet?: (kennung: string, termin: string) => boolean }):
  { zeilen: string[]; merker: TerminMerker; gemeldet: string[] } {
  const heute = p.jetzt.toISOString().slice(0, 10);
  const grenze = new Date(Date.parse(`${heute}T00:00:00Z`) + TERMIN_DRINGEND_TAGE * 86_400_000).toISOString().slice(0, 10);
  const merker: TerminMerker = { ...p.merker };
  const status = new Map(p.vorgaenge.map((v) => [v.kennung, v.status]));
  const treffer: Array<{ t: Termin; phase: 'bald' | 'ueberfaellig' }> = [];
  for (const t of terminliste(p.vorgaenge)) {
    if (!t.ownerPflicht) continue;
    const st = status.get(t.vorgang);
    if (st !== 'offen' && st !== 'wartet') continue;   // freigegeben: cc arbeitet; ruhend: bewusst zurückgestellt
    const phase = t.termin < heute ? 'ueberfaellig' : t.termin <= grenze ? 'bald' : null;
    if (!phase) continue;
    const k = `${t.vorgang}#${t.termin}#${phase}`;
    if (merker[k]) continue;
    if (phase === 'bald' && p.schonGemeldet?.(t.vorgang, t.termin)) { merker[k] = p.jetzt.toISOString(); continue; }
    treffer.push({ t, phase });
    merker[k] = p.jetzt.toISOString();
  }
  const zeilen = treffer.slice(0, DRINGEND_ZEILEN_MAX).map(({ t, phase }) =>
    `⚠️ Dringend: ${t.kurz} – ${t.art === 'delegation' ? t.was : 'Frist'} ${phase === 'ueberfaellig' ? `überfällig seit ${tagKurz(t.termin)}` : tagKurz(t.termin)}`
    + (status.get(t.vorgang) === 'wartet' ? '' : ` – Freigabe Vorgang ${t.kurz}`));
  if (treffer.length > DRINGEND_ZEILEN_MAX) zeilen.push(`… und ${treffer.length - DRINGEND_ZEILEN_MAX} weitere Frist(en) → Dashboard, Sekretariat`);
  return { zeilen, merker, gemeldet: [...new Set(treffer.map((x) => x.t.vorgang))] };
}
