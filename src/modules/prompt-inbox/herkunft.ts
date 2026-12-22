/**
 * Herkunft eines Inbox-Auftrags (Owner-Auftrag 10.12.2026).
 *
 * Die Prompt-Inbox setzt jedem zugestellten Auftrag eine Kopfzeile voran,
 * damit Claude Code weiß, woher er kommt:
 *
 *   QUELLE: Claude-Chat <präfix>   Datei kam über Dropbox
 *                                  /Apps/bikosoc-reports/bikosoc-reports/inbox
 *                                  (Vorsatz `dropbox-` der Dropbox-Inbox)
 *   QUELLE: Dashboard-Freigabe     Sekretariat-Auftrag aus dem Reiter
 *                                  Sekretariat (`JJJJMMTT-HHMM-sekretariat-…`,
 *                                  erste Zeile „Sekretariat-Auftrag <Kennung>")
 *   QUELLE: Dashboard-Owner        allgemeines Eingabefeld „Hans Dampf“ oben im
 *                                  Reiter Sekretariat (Owner 13.12.2026;
 *                                  `JJJJMMTT-HHMM-hansdampf-<nr>.txt`, erste
 *                                  Zeile „Hans-Dampf-Auftrag <nr>“). Gilt wie
 *                                  das Terminal (seit 22.12.2026 auch Code/Deploy).
 *   QUELLE: Telegram-Owner         Auftrag des Owners an Hans Dampf in Telegram
 *                                  (Owner 15.12.2026 „Convenience is king“;
 *                                  `JJJJMMTT-HHMM-telegram-<nr>.txt`, erste Zeile
 *                                  „Telegram-Auftrag <nr>“, geschrieben nur vom
 *                                  Werkzeug auftrag_an_cc nach Owner-Prüfung).
 *                                  Rechte wie Dashboard-Owner.
 *
 * Ohne Kennzeichnung bleibt alles andere (Owner-Mail „Auftrag:“, sonstige
 * lokale Dateien). Direkte Terminal-Eingaben laufen nicht durch die Inbox.
 *
 * Die Regel dazu steht in ~/CLAUDE.md („Herkunft von Aufträgen“):
 * Chat-Aufträge (auch ohne Owner-Zitat, seit 22.12.2026) dürfen DB-Schreiben, Code, Deploy und Push grüner Commits
 * (Hürdenabbau 22.12.2026); ein eigenes Freigabewort nur für roten Pfad, Geld, Mailversand, endgültiges Löschen.
 *
 * FÄLSCHUNGSSCHUTZ: Die Herkunft entscheidet allein der Transportweg
 * (Dateiname), nie der Inhalt. Ein Chat-Auftrag mit „sekretariat“ im Namen
 * bleibt Chat, weil der Vorsatz `dropbox-` zuerst geprüft wird. Steht im
 * Auftragstext selbst eine Zeile „QUELLE: …“, wird sie als Zitat
 * entschärft — maßgeblich ist nur die erste Zeile, die die Inbox setzt.
 */
import { routingPraefix } from './routing.js';

export type Herkunft =
  | { art: 'chat'; kennung: string }
  | { art: 'dashboard' }
  | { art: 'owner-dashboard' }
  | { art: 'owner-telegram' }
  | null;

/** Zeitstempel des Pollers vor dem Namen in done/ (für Namen aus done/). */
const POLLER_STEMPEL = /^\d{4}-\d{2}-\d{2}T[\d-]+Z-/;

export function herkunftAus(dateiname: string, text: string): Herkunft {
  const name = dateiname.replace(POLLER_STEMPEL, '');
  if (/^dropbox-/.test(name)) {
    const praefix = routingPraefix(name);
    const stamm = name
      .replace(/^dropbox-(\d{8}-\d{6}-)?/, '')
      .replace(/^\d{8}-\d{4}-/, '')
      .replace(/\.txt$/i, '');
    return { art: 'chat', kennung: (praefix ?? stamm) || 'unbekannt' };
  }
  if (/^\d{8}-\d{4}-sekretariat-[^/]+\.txt$/.test(name)
      && /^Sekretariat-Auftrag\s+\S+/.test(text.replace(/^﻿/, ''))) {
    return { art: 'dashboard' };
  }
  /* Eingabefeld „Hans Dampf“: Name UND erste Zeile müssen passen (wie beim Sekretariat). */
  if (/^\d{8}-\d{4}-hansdampf-[a-z0-9]{4,16}\.txt$/.test(name)
      && /^Hans-Dampf-Auftrag\s+\S+/.test(text.replace(/^\uFEFF/, ''))) {
    return { art: 'owner-dashboard' };
  }
  /* Telegram über Hans Dampf: dieselbe Doppelprüfung (Name UND erste Zeile). */
  if (/^\d{8}-\d{4}-telegram-[a-z0-9]{4,16}\.txt$/.test(name)
      && /^Telegram-Auftrag\s+\S+/.test(text.replace(/^\uFEFF/, ''))) {
    return { art: 'owner-telegram' };
  }
  return null;
}

/** Klartext der Quelle für Kopfzeile, Quittung und Telegram. */
export function quellenText(h: Herkunft): string | null {
  if (!h) return null;
  if (h.art === 'chat') return `Claude-Chat ${h.kennung}`;
  if (h.art === 'owner-telegram') return 'Telegram-Owner';
  return h.art === 'owner-dashboard' ? 'Dashboard-Owner' : 'Dashboard-Freigabe';
}

/**
 * Der Text, der in tmux eingetippt wird: Kopfzeile + Auftrag.
 * Ohne Herkunft unverändert.
 */
export function mitQuelle(text: string, h: Herkunft): string {
  const q = quellenText(h);
  if (!q) return text;
  const entschaerft = text.replace(/^([ \t]*)(QUELLE\s*:)/gim, '$1(im Auftragstext zitiert) $2');
  return `QUELLE: ${q}\n${entschaerft}`;
}
