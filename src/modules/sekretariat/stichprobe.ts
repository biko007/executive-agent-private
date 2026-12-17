/**
 * sekretariat/stichprobe — wöchentliche Zufallsstichprobe stiller Ablagen mit KI-Zweitprüfung (KI-first, Owner-Freigabe
 * 17.12.2026 15:43, Punkt 9; Panel-Gutachten §8).
 *
 * Still abgelegt = ohne Vorgang, ohne Netz-Treffer, KI „unwichtig“ oder technischer Vorfilter. Je Woche bis zu 35 solcher
 * Elemente aus allen Quellen, zufällig gezogen (fester Startwert je Woche — wiederholbar). Je Element liest die Prüfung das
 * Original (Mailtext und PDF-Anhänge) und fragt die KI unabhängig von der ersten Bewertung: Ist etwas für den Owner zu
 * tun oder zu wissen? Ergebnis im Dashboard („Stichprobe stille Ablagen“): Zahl geprüft, Verdachtsfälle mit Grund.
 *
 * Grenzen: Gesundheitspost wird nie gezogen (lokal, gemeinsame Sperre im KI-Client); eigene Ablagen und Artefakte auch
 * nicht. Eine KI-Zweitprüfung ist ein Warnindikator, kein Beweis (Gutachten §8) — Verdachtsfälle prüft der Owner.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { KiClient } from './ki.js';

export const STICHPROBE_MAX = 35;
export const STICHPROBE_TAGE = 7;
export const stichprobeDatei = (zustand: string) => path.join(zustand, 'stichprobe.json');

export interface StillElement { id: string; typ: string; quelle: string; datum: string; titel: string; von: string; begruendung: string; vorfilter?: string | null }
export interface StichprobenFall { element: string; titel: string; von: string; quelle: string; datum: string; ablage: string; urteil: 'unwichtig' | 'relevant' | 'unklar' | 'fehler'; grund: string }
export interface Stichprobe { woche: string; zeit: string; grundgesamtheit: number; geprueft: number; relevant: number; unklar: number; fehler: number; faelle: StichprobenFall[]; kostenUsd: number }

/** ISO-Woche „JJJJ-Www“. */
export function isoWoche(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const tag = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - tag);
  const jahr = t.getUTCFullYear();
  const woche = Math.ceil(((t.getTime() - Date.UTC(jahr, 0, 1)) / 86_400_000 + 1) / 7);
  return `${jahr}-W${String(woche).padStart(2, '0')}`;
}

/** Ist das Element eine stille Ablage im Sinne der Stichprobe? (rein) */
export function istStill(e: { status?: string | null; vorgang?: string | null; vorfilter?: string | null; begruendung?: string | null }): boolean {
  if (e.status !== 'abgelegt' || e.vorgang) return false;
  if (e.vorfilter && /^(Gesundheit|eigene Ablage|eigenes Artefakt)$/.test(e.vorfilter)) return false;
  if (/^Eigene Ablage|^Eigenes Artefakt|^Gesundheit/i.test(String(e.begruendung ?? ''))) return false;
  return true;
}

/** Zufällige, je Woche wiederholbare Auswahl (rein): sortiert nach Hash(Woche + Kennung). */
export function waehle<T extends { id: string }>(still: T[], woche: string, n = STICHPROBE_MAX): T[] {
  const h = (id: string) => crypto.createHash('sha1').update(`${woche}|${id}`).digest('hex');
  return [...still].sort((a, b) => h(a.id).localeCompare(h(b.id))).slice(0, n);
}

const FRAGE = [
  'Du prüfst für Jürgen Bickel (Owner; vermietet Immobilien, führt Firmen) eine Nachricht, die sein Sekretariat still abgelegt hat.',
  'Frage: Verlangt sie eine Handlung, Zahlung, Frist, Entscheidung oder Ablage, oder enthält sie eine wichtige Tatsache zu Objekten, Verträgen, Behörden, Banken, Versicherungen, Familie oder Firmen?',
  'Werbung, Newsletter, Benachrichtigungen ohne Handlungsbedarf und reine Lieferinformation ohne Problem sind unwichtig.',
  'Antworte NUR mit JSON: {"urteil": "unwichtig" | "relevant" | "unklar", "grund": "ein Satz"}',
].join('\n');

/** Eine Woche prüfen. `lesen` liefert den Originaltext (Mail + PDF-Anhänge bzw. Dateitext). */
export async function stichprobePruefen(o: {
  still: StillElement[]; ki: KiClient; lesen: (e: StillElement) => Promise<string>; jetzt?: Date; n?: number;
  kosten?: (ein: number, aus: number, cl: number, cs: number) => number; log?: (m: string) => void;
}): Promise<Stichprobe> {
  const jetzt = o.jetzt ?? new Date();
  const woche = isoWoche(jetzt);
  const auswahl = waehle(o.still, woche, o.n ?? STICHPROBE_MAX);
  const faelle: StichprobenFall[] = [];
  let kosten = 0;
  for (const e of auswahl) {
    const basis = { element: e.id, titel: e.titel.slice(0, 120), von: e.von.slice(0, 120), quelle: e.quelle, datum: e.datum, ablage: e.begruendung.slice(0, 200) };
    try {
      const text = (await o.lesen(e)).slice(0, 30_000);
      const r = await o.ki(FRAGE, [`Quelle: ${e.quelle}`, `Absender/Ablageort: ${e.von}`, `Betreff/Dateiname: ${e.titel}`, '', text || '(kein Text lesbar)'].join('\n'));
      kosten += o.kosten ? o.kosten(r.tokensEin, r.tokensAus, r.cacheLesen ?? 0, r.cacheSchreiben ?? 0) : 0;
      const j = JSON.parse(r.text.match(/\{[\s\S]*\}/)?.[0] ?? '{}');
      const urteil = ['unwichtig', 'relevant', 'unklar'].includes(j.urteil) ? j.urteil : 'unklar';
      faelle.push({ ...basis, urteil, grund: String(j.grund ?? '').slice(0, 240) });
    } catch (x: any) {
      faelle.push({ ...basis, urteil: 'fehler', grund: String(x?.message ?? x).slice(0, 160) });
    }
  }
  const zahl = (u: StichprobenFall['urteil']) => faelle.filter((f) => f.urteil === u).length;
  const sp: Stichprobe = { woche, zeit: jetzt.toISOString(), grundgesamtheit: o.still.length, geprueft: faelle.length - zahl('fehler'),
    relevant: zahl('relevant'), unklar: zahl('unklar'), fehler: zahl('fehler'), faelle, kostenUsd: Math.round(kosten * 100) / 100 };
  o.log?.(`[sekretariat] Stichprobe ${woche}: ${sp.geprueft}/${auswahl.length} geprüft, ${sp.relevant} relevant, ${sp.unklar} unklar (Grundgesamtheit ${o.still.length})`);
  return sp;
}

/** Gespeicherte Stichproben (jüngste zuerst). */
export function ladeStichproben(zustand: string): Stichprobe[] {
  try { return JSON.parse(fs.readFileSync(stichprobeDatei(zustand), 'utf-8')); } catch { return []; }
}
export function speichereStichprobe(zustand: string, sp: Stichprobe): void {
  const alle = [sp, ...ladeStichproben(zustand).filter((x) => x.woche !== sp.woche)].slice(0, 26);
  fs.mkdirSync(zustand, { recursive: true });
  fs.writeFileSync(stichprobeDatei(zustand), JSON.stringify(alle, null, 1));
}
/** Fällig, wenn für die laufende Woche noch keine Stichprobe vorliegt. */
export function stichprobeFaellig(zustand: string, jetzt = new Date()): boolean {
  return !ladeStichproben(zustand).some((x) => x.woche === isoWoche(jetzt));
}
