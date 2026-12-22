/**
 * sekretariat/vorbriefing — Vorlauf-Suche 15 Minuten vor jedem Briefing
 * (Vorschlag 4a, Owner-Freigabe 07.11.2026 11:53).
 *
 * Zwei Bausteine für `scripts/neuheiten-stunde.ts --vorbriefing`:
 *   - Kostendeckel je Lauf (Vorgabe 1,50 $): `VORBRIEFING_DECKEL_USD`, geprüft
 *     in `verarbeite` (`kostenDeckelUsd`) vor jedem KI-Aufruf; der Rest bleibt
 *     „wartet" und kommt im nächsten Lauf dran. Das Briefing meldet den Abbruch.
 *   - Zuordnungsfragen: Vorgänge, die in diesem Lauf neu entstanden oder ein
 *     Element bekamen und eine Freigabe brauchen, als kurze Zeilen mit
 *     Freigabewort. Die Detailauswertung macht weiter der Chat anhand der
 *     Stundenreports — hier nur die Erfassung.
 */
import { VORSCHLAG_TEXT } from './schema.js';
import { anzeigeName } from './kurz.js';
import { absenderVermerk } from './bericht.js';
import type { Vorgang } from './lauf.js';

export const VORBRIEFING_DECKEL_USD = 20;   // nur Schutz gegen Endlosschleifen (Owner 22.12.2026; vorher 1,50 $)

/** Zeilen für den Briefing-Abschnitt; nur Vorgänge, die eine Freigabe brauchen. */
/**
 * `unplausibel(v)`: größter unplausibler Betrag (> 100.000 €) aus den Elementen
 * des Vorgangs, sonst 0 — dann steht „Betrag prüfen" vorn (Telegram-Diät 29.11.2026).
 */
export function zuordnungsFragen(vorgaenge: Vorgang[], textSicher: (t: string) => string = (t) => t, unplausibel: (v: Vorgang) => number = () => 0) {
  return vorgaenge
    .filter((v) => v.status === 'offen' && v.vorschlag !== 'f')
    .map((v) => {
      const kurz = anzeigeName(v);
      const schritt = String(v.naechsterSchritt || '').replace(/\s+/g, ' ').trim();
      const ab = absenderVermerk(v);
      const zuHoch = unplausibel(v);
      const pruefen = zuHoch > 0 ? `Betrag prüfen (${zuHoch.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} € unplausibel) · ` : '';
      const frage = `${pruefen}${VORSCHLAG_TEXT[v.vorschlag] ?? v.vorschlag}${ab ? ` · ${ab}` : ''}${schritt ? ` – ${schritt.slice(0, 110)}${schritt.length > 110 ? '…' : ''}` : ''}`;
      return { kurz: textSicher(kurz), frage: textSicher(frage), freigabe: `Freigabe Vorgang ${kurz}` };
    });
}

/** Ohne früheren Stand: so weit zurück sammeln. */
export const SAMMEL_STUNDEN = 24;

/**
 * Vorgänge für die Zuordnungsfragen (Auftrag 15.11.2026): die dieses Laufs und
 * alle, die seit der letzten Vorlauf-Suche (`seitIso`, sonst 24 h) neu
 * entstanden oder ein Element bekamen — die Stundenläufe melden nicht mehr
 * selbst, also sammelt das Briefing. Ohne Doppel, Reihenfolge: dieser Lauf zuerst.
 */
export function vorgaengeSeitVorlauf(lauf: Vorgang[], alle: Vorgang[], seitIso: string | null, jetzt = new Date()): Vorgang[] {
  const seit = seitIso && Number.isFinite(Date.parse(seitIso)) ? seitIso : new Date(jetzt.getTime() - SAMMEL_STUNDEN * 3600_000).toISOString();
  const gesehen = new Set<string>();
  const out: Vorgang[] = [];
  for (const v of [...lauf, ...alle.filter((x) => String(x.aktualisiert || '') >= seit)]) {
    if (gesehen.has(v.kennung)) continue;
    gesehen.add(v.kennung);
    out.push(v);
  }
  return out;
}
