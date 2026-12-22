/**
 * sekretariat/fristart — Ist ein Datum aus der Akte ein Handlungstermin des Owners?
 *
 * ANLASS (Owner 22.12.2026 13:13 zu sechs „⚠️ Dringend“-Meldungen: „Zuviel Alarm. Warum?“): Die KI schreibt jedes
 * Datum eines Belegs in `fakten.fristen` — Anreise und Abreise im Hotel, den Beginn einer Wartung durch die Firma,
 * das Zahlungsziel einer eigenen Ausgangsrechnung. Die früheste davon wurde „Frist laut Akte“ und damit Dringend-
 * und Briefing-Anlass, obwohl der Owner an diesem Tag nichts tun muss.
 *
 * Drei Arten:
 *   - `owner`        — der Owner muss bis dahin handeln (zahlen, einreichen, antworten, widersprechen …). Standard.
 *   - `dritter`      — Ereignis oder Termin eines Dritten (Anreise/Abreise, Beginn einer Wartung durch eine Firma,
 *                      Zahlungseingang eines Kunden). Steht in der Akte als Information, ist keine Frist.
 *   - `nachfassen`   — ein Warten ist abgelaufen („Überfällig: … ist nicht eingetroffen“, warten.ts). Gehört ins
 *                      Briefing (nachfassen oder neu warten), ist aber nie ein Alarm.
 *
 * Feste Wortregeln statt KI: billig, prüfbar, ohne Regressionslauf. Im Zweifel `owner` (eine Frist zu viel im
 * Briefing ist harmloser als eine verlorene).
 */

/** Owner-Handlung im Text: dann bleibt es eine Frist, auch wenn ein Ereigniswort danebensteht („Check-out, Saldo zahlen“). */
const OWNER_HANDLUNG = /(?<![\p{L}\d])(zahlen|bezahlen|überweis\w*|ueberweis\w*|begleichen|einreich\w*|einspruch|widerspruch|antwort(en)?(?![\p{L}\d])|beantwort\w*|bestätig\w*|bestaetig\w*|kündig\w*|kuendig\w*|unterschreib\w*|unterzeichn\w*|abgeben|melden|mitteilen|zurücksenden|zuruecksenden|vorleg\w*|nachreich\w*|freigeb\w*|entscheid\w*|anmeld\w*|beantrag\w*)/iu;

/** Ereignis/Termin eines Dritten: Reisezeiten, Arbeitsbeginn einer Firma, Zahlungseingang von Kunden. */
const DRITTER = [
  /(?<![\p{L}\d])(anreise|abreise|check-?in|check-?out|ankunft|abflug|abfahrt)(?![\p{L}\d])/iu,
  /(?<![\p{L}\d])(beginn\w*|start\w*)(?![\p{L}\d]).*(?<![\p{L}\d])(wartung|überprüfung|ueberpruefung|prüfung|pruefung|arbeiten|montage|reparatur|installation|ablesung)(?![\p{L}\d])/iu,
  /(?<![\p{L}\d])(wartung|überprüfung|ueberpruefung|montage|reparatur|installation)(?![\p{L}\d]).*(?<![\p{L}\d])durch(?![\p{L}\d])/iu,
  /(?<![\p{L}\d])zahlungseingang(?![\p{L}\d])/iu,
  /(?<![\p{L}\d])eingang(?![\p{L}\d]).*(?<![\p{L}\d])(prüfen|pruefen|überwachen|ueberwachen)(?![\p{L}\d])/iu,
];

/** Abgelaufenes Warten (warten.ts beendeWarten; Texte „Überfällig: … ist nicht eingetroffen“, „Zahlung nicht erfolgt: …“). */
const NACHFASSEN = /(ist nicht eingetroffen|^lastschrift nicht eingegangen|^zahlung nicht erfolgt)/i;

/** Geld kommt herein (Kunde zahlt) — dann ist „prüfen“ kein Owner-Handeln. */
const EINGANG = /(?<![\p{L}\d])(zahlungs)?eingang(?![\p{L}\d])/iu;

export type FristArt = 'owner' | 'dritter' | 'nachfassen';

export function fristArt(was: unknown): FristArt {
  const t = String(was ?? '').trim();
  if (!t) return 'owner';
  if (NACHFASSEN.test(t)) return 'nachfassen';
  /* „Zahlungseingang … prüfen“ ist keine Owner-Zahlung, obwohl „prüfen“ dasteht; nur echte Handlungsverben zählen. */
  if (DRITTER.some((r) => r.test(t)) && !(OWNER_HANDLUNG.test(t) && !EINGANG.test(t))) return 'dritter';
  return 'owner';
}

export const istOwnerFrist = (was: unknown): boolean => fristArt(was) === 'owner';
