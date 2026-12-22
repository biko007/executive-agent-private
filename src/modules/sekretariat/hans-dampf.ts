/**
 * sekretariat/hans-dampf — allgemeines Eingabefeld „Hans Dampf“ oben im Reiter
 * Sekretariat (Owner 13.12.2026).
 *
 * Der Owner schreibt dort einen Auftrag, der an keinen einzelnen Vorgang
 * gebunden ist (Beispiel: „keine Kfz-Versicherung kündigen, alle weiterlaufen
 * lassen“). Die Funktion legt ihn als Auftragsdatei in die Prompt-Inbox; die
 * Inbox setzt die Kopfzeile `QUELLE: Dashboard-Owner` (prompt-inbox/herkunft.ts).
 *
 * Die zwei Einschränkungen des Owners:
 *  1. Kein Code, kein Commit, kein Deploy aus diesem Feld. Das steht als feste
 *     Regelzeile in jeder Auftragsdatei und in der Herkunftsregel (~/CLAUDE.md,
 *     executive-agent CLAUDE.md C9). Programmänderungen bleiben beim Terminal bzw. /arm.
 *  2. Sichtbarkeit: Jeder Auftrag erscheint mit Herkunft in der Quittung der
 *     Prompt-Inbox (Telegram „Aufgabe übernommen“ mit 🔖 Quelle) und im Report,
 *     dazu ein Audit-Eintrag mit Akteur und Sitzung.
 *
 * Geschrieben wird nur mit Akteur und Dashboard-Sitzung (beide setzt der
 * Dashboard-Proxy hinter Sitzungs- und CSRF-Prüfung); ohne sie lehnt die Funktion ab.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { log as auditLog } from '../../shared/audit/index.js';
import { AkteFehler, type Umgebung } from './akte.js';

export const HANS_DAMPF_MAX_ZEICHEN = 4000;

/** Feste Regelzeile in jedem Auftrag aus dem Feld (Einschränkung 1). */
export const HANS_DAMPF_REGEL =
  'Regel (Owner 13.12.2026; Hürdenabbau 22.12.2026): Auftrag direkt vom Owner aus dem Dashboard-Feld „Hans Dampf“. '
  + 'Er gilt wie eine Owner-Anweisung am Terminal: DB-Schreiben, Sekretariat-Entscheidungen über mehrere Vorgänge, '
  + 'Codeänderung mit Test, Deploy und Push grüner Commits – ohne weiteres Freigabewort. '
  + 'Ein eigenes Freigabewort braucht nur: roter Pfad (/arm), Zahlung oder Überweisung, Mailversand, endgültiges Löschen wesentlicher Daten. '
  + 'Keine Mail senden, keine Zahlung (C3 gilt unverändert).';

export interface HansDampfSitzung { actor: string; sessionId: string }

/** Dateiname `JJJJMMTT-HHMM-hansdampf-<nr>.txt` (UTC wie die Sekretariat-Aufträge). */
export function hansDampfDateiname(zeit: Date, nr: string): string {
  const s = zeit.toISOString();
  return `${s.slice(0, 10).replace(/-/g, '')}-${s.slice(11, 16).replace(':', '')}-hansdampf-${nr}.txt`;
}

/** Erste Textzeile, gekürzt — nur als lesbarer Titel für die Quittung. */
function titelAus(text: string): string {
  const zeile = text.split('\n').map((z) => z.trim()).find(Boolean) ?? '';
  return zeile.length > 70 ? `${zeile.slice(0, 69)}…` : zeile;
}

export function hansDampfText(o: { nr: string; text: string; actor: string; zeit: string }): string {
  return [
    `Hans-Dampf-Auftrag ${o.nr} – ${titelAus(o.text)}`,
    `Vom Owner geschrieben im Dashboard (Reiter Sekretariat, Feld „Hans Dampf“) von ${o.actor} am ${o.zeit}.`,
    HANS_DAMPF_REGEL,
    `Report nach ~/bikosoc-spec/ mit Kopfblock; zusätzlich im Kopfblock: auftrag: hansdampf-${o.nr}`,
    '',
    '<<< Owner-Text >>>',
    o.text,
    '<<< Ende Owner-Text >>>',
    '',
  ].join('\n');
}

export async function hansDampfAuftrag(eingabe: unknown, s: HansDampfSitzung, u: Umgebung) {
  if (!s.actor || !s.sessionId) throw new AkteFehler(403, 'SITZUNG_FEHLT', 'Nur aus einer Dashboard-Sitzung');
  const text = String((eingabe as any)?.text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!text) throw new AkteFehler(400, 'TEXT_FEHLT', 'Text fehlt');
  if (text.length > HANS_DAMPF_MAX_ZEICHEN) throw new AkteFehler(400, 'TEXT_ZU_LANG', `Höchstens ${HANS_DAMPF_MAX_ZEICHEN} Zeichen`);

  const jetzt = u.jetzt ?? new Date();
  const zeit = jetzt.toISOString();
  const nr = crypto.randomBytes(4).toString('hex');
  const name = hansDampfDateiname(jetzt, nr);
  fs.mkdirSync(u.inboxDir, { recursive: true });
  const datei = path.join(u.inboxDir, name);
  /* Atomar (tmp → .txt, nie überschreiben): Der Prompt-Eingang greift nur .txt. */
  const tmp = `${datei}.tmp`;
  fs.writeFileSync(tmp, hansDampfText({ nr, text, actor: s.actor, zeit }), { flag: 'wx' });
  if (fs.existsSync(datei)) { fs.unlinkSync(tmp); throw new AkteFehler(409, 'AUFTRAG_EXISTIERT', 'Auftragsdatei existiert schon'); }
  fs.renameSync(tmp, datei);

  await auditLog({ actor: s.actor, module: 'sekretariat', action: 'hansdampf.auftrag', entityType: 'auftrag', entityId: `hansdampf-${nr}`,
    after: { datei: name, zeichen: text.length }, source: 'dashboard' });
  return { ok: true, auftrag: `hansdampf-${nr}`, datei: name };
}
