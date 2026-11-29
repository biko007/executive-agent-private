/**
 * banking/inhaber.ts — Abweichender Kontoinhaber laut Bank (Owner-Freigabe 29.11.2026 20:09
 * „go Inhaberabweichung melden").
 *
 * Der Sidecar liefert beim „Bank verbinden" den Inhaber aus den UPD. `upsertAccount` füllt nur
 * leere Felder. Steht schon ein Inhaber, wird der Bankwert hier verglichen — nach Normalisierung
 * der Schreibweise (Groß/klein, Umlaute, Anrede, Satzzeichen, KSK „Nachname / Vorname"):
 *   - gleich          → nichts; eine offene Abweichung desselben Kontos gilt als behoben
 *   - abweichend, neu → Eintrag + Audit `account.owner_mismatch`, Meldung im nächsten Wochencheck
 *   - abweichend, schon bekannt (gleicher Bankwert) → nichts (nur einmal melden)
 * Bestätigt der Owner den gespeicherten Inhaber (PATCH owner_name), wird der aktuelle Bankwert
 * als bestätigt vermerkt und nicht erneut gemeldet; setzt er den Bankwert, ist sie behoben.
 *
 * Ablage: artifacts/personal/banking-inhaber/abweichungen.json (Borg-gesichert, kein Schema).
 */
import fs from 'node:fs';
import path from 'node:path';
import * as audit from '../../shared/audit/index.js';

export const INHABER_DATEI = path.join(process.env.HOME || '/root',
  '.openclaw/workspace/artifacts/personal/banking-inhaber/abweichungen.json');
/* Tests setzen BANKING_INHABER_DATEI, damit nie die echte Ablage beschrieben wird. */
const datei0 = (): string => process.env.BANKING_INHABER_DATEI || INHABER_DATEI;

export interface Abweichung {
  kontoId: number;
  endziffern: string;
  gespeichert: string;
  bank: string;
  seit: string;            // ISO, erste Feststellung dieses Bankwerts
  gemeldetAm: string | null;
  bestaetigt: boolean;     // Owner hat den gespeicherten Inhaber gegen diesen Bankwert bestätigt
}

/** Vergleichsschlüssel: Wörter sortiert, damit „Bickel / Jürgen" = „Jürgen Bickel". */
export function inhaberNorm(s: string | null | undefined): string {
  return String(s || '').toLowerCase()
    .replace(/\([^)]*\)/g, ' ') // Zusätze wie „(zahlt)“ zählen nicht (Review 29.11.2026)
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/\b(herrn?|frau|firma|eheleute)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ').trim()
    .split(' ').filter(Boolean).sort().join(' ');
}

export function gleicherInhaber(a: string | null | undefined, b: string | null | undefined): boolean {
  return inhaberNorm(a) === inhaberNorm(b);
}

function lade(datei: string): Abweichung[] {
  try {
    const d = JSON.parse(fs.readFileSync(datei, 'utf8'));
    return Array.isArray(d) ? d : [];
  } catch { return []; }
}

function speichere(datei: string, liste: Abweichung[]): void {
  fs.mkdirSync(path.dirname(datei), { recursive: true });
  const tmp = `${datei}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(liste, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, datei);
}

/** Beim Abruf: gespeicherten Inhaber gegen den Bankwert prüfen. Schreibt nie in die DB. */
export async function pruefeInhaber(
  konto: { id: number; iban: string | null; gespeichert: string | null },
  bank: string | null | undefined,
  datei = datei0(),
): Promise<'neu' | 'bekannt' | 'behoben' | null> {
  if (!konto.gespeichert || !bank || !String(bank).trim()) return null;
  const liste = lade(datei);
  const i = liste.findIndex((a) => a.kontoId === konto.id);
  if (gleicherInhaber(konto.gespeichert, bank)) {
    if (i < 0) return null;
    liste.splice(i, 1);
    speichere(datei, liste);
    await audit.log({ module: 'banking', action: 'account.owner_mismatch_resolved', entityType: 'banking_account', entityId: String(konto.id), after: { owner_name: konto.gespeichert } });
    return 'behoben';
  }
  if (i >= 0 && gleicherInhaber(liste[i].bank, bank) && gleicherInhaber(liste[i].gespeichert, konto.gespeichert)) return 'bekannt';
  const eintrag: Abweichung = {
    kontoId: konto.id, endziffern: String(konto.iban || '').slice(-4),
    gespeichert: konto.gespeichert, bank: String(bank).trim(),
    seit: new Date().toISOString(), gemeldetAm: null, bestaetigt: false,
  };
  if (i >= 0) liste[i] = eintrag; else liste.push(eintrag);
  /* Audit zuerst: scheitert es, steht nichts in der Ablage und der nächste Abruf versucht es erneut. */
  await audit.log({
    module: 'banking', action: 'account.owner_mismatch', entityType: 'banking_account', entityId: String(konto.id),
    before: { owner_name: konto.gespeichert }, after: { bank_owner_name: eintrag.bank, festgestellt: eintrag.seit },
  });
  speichere(datei, liste);
  return 'neu';
}

/** Owner setzt den Inhaber (PATCH): Bankwert übernommen → behoben; sonst gilt die Abweichung als bestätigt. */
export function bestaetigeInhaber(kontoId: number, neu: string, datei = datei0()): 'behoben' | 'bestaetigt' | null {
  const liste = lade(datei);
  const i = liste.findIndex((a) => a.kontoId === kontoId);
  if (i < 0) return null;
  if (gleicherInhaber(liste[i].bank, neu)) { liste.splice(i, 1); speichere(datei, liste); return 'behoben'; }
  liste[i] = { ...liste[i], gespeichert: neu, bestaetigt: true };
  speichere(datei, liste);
  return 'bestaetigt';
}

/** Für den Wochencheck: noch nicht gemeldete, nicht bestätigte Abweichungen. */
export function offeneAbweichungen(datei = datei0()): Abweichung[] {
  return lade(datei).filter((a) => !a.bestaetigt && !a.gemeldetAm);
}

/** Nur genau die gemeldeten Einträge (Konto + Zeitpunkt der Feststellung) — ein inzwischen neuer Bankwert bleibt offen. */
export function markiereGemeldet(gemeldet: Array<Pick<Abweichung, 'kontoId' | 'seit'>>, datei = datei0()): void {
  if (gemeldet.length === 0) return;
  const jetzt = new Date().toISOString();
  const passt = (a: Abweichung) => gemeldet.some((g) => g.kontoId === a.kontoId && g.seit === a.seit);
  speichere(datei, lade(datei).map((a) => (passt(a) ? { ...a, gemeldetAm: jetzt } : a)));
}

/** Anzeige im Report: Firmen und der Owner im Klartext, andere Privatpersonen nur mit Initialen. */
export function inhaberAnzeige(name: string): string {
  if (/\b(gmbh|ag|eg|kg|ug|mbh|ohg|gbr|holding|e\.?\s?v\.?)\b/i.test(name)) return name;
  if (gleicherInhaber(name, 'Jürgen Bickel')) return name; // nur exakt der Owner, nie ein gemeinsamer Inhaber
  const init = name.split(/[\s/,]+/).filter((w) => /^[A-Za-zÄÖÜäöü]/.test(w)).map((w) => w[0].toUpperCase() + '.').join(' ');
  return `Privatperson (${init || '?'})`;
}
