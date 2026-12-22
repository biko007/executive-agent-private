/**
 * sekretariat/abmelde-mail — die einzige Sendefunktion des Sekretariats: Abmelde-Mail an die mailto-Adresse aus dem
 * List-Unsubscribe-Kopf (Owner-Entscheidung 22.12.2026 16:59, eng begrenzte Ausnahme von Grenze 1 „Mails nie selbst senden“;
 * für alle anderen Mails gilt die Grenze unverändert).
 *
 * Absicherung, damit die Ausnahme für nichts anderes nutzbar ist:
 *   - Eingabe ist allein die Kennung der Quell-Mail. Empfänger, Betreff und Text liest die Funktion selbst aus deren
 *     Abmelde-Kopf (mailto-Adresse und -Parameter; fehlen sie: Betreff „unsubscribe“, leerer Text). Kein Freitext, keine
 *     Signatur, kein Anhang, kein CC/BCC.
 *   - Auslöser nur der Owner-Klick „Spam“ im Dashboard: Akteur `dashboard:…` und das Element trägt genau diese
 *     Owner-Entscheidung „spam“ (gesetzt in derselben Anfrage, vor dem Senden).
 *   - Nur eigene Postfächer des Owners, gesendet aus dem Postfach und von der Adresse, an die der Newsletter ging; ging er
 *     an eine andere Adresse (z. B. Weiterleitung nach data@), wird nicht gesendet.
 *   - Höchstens eine Abmelde-Mail je Absender (auch nach „Kein Spam“), höchstens 100 je Tag.
 *   - Jede Abmelde-Mail steht in `abmelde-mails.jsonl` (Spam-Kasten) und im Audit.
 */
import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { query } from '../../shared/db/index.js';
import { log as auditLog } from '../../shared/audit/index.js';
import { graphToken } from '../../shared/m365/index.js';
import type { ElementStand } from './lauf.js';
import { abmeldeKopf, MAIL_GRAPH, type AbmeldeKopf } from './original.js';
import { abmeldeWeg, absenderAdresse, istEigenesPostfach } from './spam.js';

export const ABMELDE_MAILS_JE_TAG = 100;
const GRAPH = 'https://graph.microsoft.com/v1.0';
const env = (k: string) => process.env[k] ?? '';
const protokoll = (zustand: string) => path.join(zustand, 'abmelde-mails.jsonl');

export interface AbmeldeMailEintrag { zeit: string; datum: string; absender: string; an: string; postfach: string; element: string; von: string }
export interface AbmeldeNachricht { an: string; betreff: string; text: string }
export type Versand = (postfach: { quelle: string; adresse: string }, n: AbmeldeNachricht) => Promise<void>;

/** mailto-Adresse und -Parameter lesen (rein). Nur eine Adresse; Zeilenumbrüche entfernt (keine Kopfzeilen-Einschleusung). */
export function mailtoNachricht(mailto: string): AbmeldeNachricht | null {
  const m = /^mailto:([^?]*)(?:\?(.*))?$/i.exec(mailto.trim());
  if (!m) return null;
  let an: string;
  try { an = decodeURIComponent(m[1]).split(',')[0].trim().toLowerCase(); } catch { return null; }
  if (!/^[^@\s<>,;"]+@[^@\s<>,;"]+\.[a-z]{2,}$/i.test(an)) return null;
  const p = new URLSearchParams((m[2] ?? '').replace(/\+/g, '%2B'));
  const glatt = (s: string | null, max: number) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);
  const betreff = glatt(p.get('subject'), 200) || 'unsubscribe';
  const text = String(p.get('body') ?? '').replace(/\r/g, '').slice(0, 1000);
  return { an, betreff, text };
}

/** Postfach und Absendeadresse für die Quelle (nur eigene Postfächer). null = kein Sendeweg. */
export function sendePostfach(quelle: string): { quelle: string; adresse: string } | null {
  if (!istEigenesPostfach(quelle)) return null;
  const graph = MAIL_GRAPH[quelle]?.();
  if (graph) return { quelle, adresse: graph.toLowerCase() };
  if (quelle === 'yahoo' && env('YAHOO_USER')) return { quelle, adresse: env('YAHOO_USER').toLowerCase() };
  if (quelle === 'gmail' && env('GMAIL_USER')) return { quelle, adresse: env('GMAIL_USER').toLowerCase() };
  return null;
}

export function ladeAbmeldeMails(zustand: string): AbmeldeMailEintrag[] {
  try { return fs.readFileSync(protokoll(zustand), 'utf-8').split('\n').filter(Boolean).map((z) => JSON.parse(z)); } catch { return []; }
}

const berlinDatum = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });

/** Standard-Versand: Graph sendMail (M365) bzw. SMTP (Yahoo, Gmail). Nur aus `sendeAbmeldeMail` aufgerufen. */
const standardVersand: Versand = async (pf, n) => {
  if (MAIL_GRAPH[pf.quelle]) {
    const token = await graphToken(env('M365_TENANT_ID'), env('M365_CLIENT_ID'), env('M365_CLIENT_SECRET'));
    const r = await fetch(`${GRAPH}/users/${encodeURIComponent(pf.adresse)}/sendMail`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({ message: { subject: n.betreff, body: { contentType: 'Text', content: n.text }, toRecipients: [{ emailAddress: { address: n.an } }] }, saveToSentItems: true }),
    });
    if (!r.ok) throw new Error(`Graph ${r.status}`);
    return;
  }
  const smtp = smtpZugang(pf.quelle);
  if (!smtp) throw new Error('kein SMTP-Zugang');
  const t = nodemailer.createTransport({ ...smtp, connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 20_000 });
  await t.sendMail({ from: pf.adresse, to: n.an, subject: n.betreff, text: n.text });
};

/** SMTP-Zugang (Yahoo, Gmail) aus den vorhandenen App-Passwörtern. */
export function smtpZugang(quelle: string) {
  if (quelle === 'yahoo' && env('YAHOO_USER') && env('YAHOO_APP_PASSWORD')) {
    const port = Number(env('YAHOO_SMTP_PORT') || 465);
    return { host: env('YAHOO_SMTP_HOST') || 'smtp.mail.yahoo.com', port, secure: port === 465, requireTLS: port !== 465, auth: { user: env('YAHOO_USER'), pass: env('YAHOO_APP_PASSWORD') } };
  }
  if (quelle === 'gmail' && env('GMAIL_USER') && env('GMAIL_APP_PASSWORD')) {
    /* 587 mit STARTTLS: 465 scheitert unter Bun am TLS-Aufbau (Probe 22.12.2026). */
    return { host: 'smtp.gmail.com', port: 587, secure: false, requireTLS: true, auth: { user: env('GMAIL_USER'), pass: env('GMAIL_APP_PASSWORD') } };
  }
  return null;
}

export interface AbmeldeMailErgebnis { gesendet: boolean; grund?: string; an?: string; postfach?: string }

/**
 * Abmelde-Mail zur Quell-Mail `kennung` senden. `o` nur für Tests (Kopf und Versand als Doppel); Empfänger und Text
 * entstehen immer hier aus dem Kopf der Quell-Mail.
 */
export async function sendeAbmeldeMail(zustand: string, kennung: string, actor: string,
  o: { kopf?: (e: ElementStand) => Promise<AbmeldeKopf>; versand?: Versand; jetzt?: Date } = {}): Promise<AbmeldeMailErgebnis> {
  if (!/^dashboard:/.test(actor)) return { gesendet: false, grund: 'nur nach Owner-Klick im Dashboard' };
  const { rows } = await query<{ daten: ElementStand }>('SELECT daten FROM sek_elemente WHERE id = $1', [kennung]);
  const e = rows[0]?.daten as any;
  if (!e || e.typ !== 'mail') return { gesendet: false, grund: 'Quell-Mail unbekannt' };
  if (e.ownerEntscheidung?.art !== 'spam') return { gesendet: false, grund: 'keine Owner-Entscheidung „Spam“ an dieser Mail' };
  const absender = absenderAdresse(e.von);
  if (!absender) return { gesendet: false, grund: 'Absenderadresse fehlt' };
  const pf = sendePostfach(e.quelle);
  if (!pf) return { gesendet: false, grund: istEigenesPostfach(e.quelle) ? 'kein Sendeweg für dieses Postfach' : 'fremdes Postfach' };

  const jetzt = o.jetzt ?? new Date();
  const alle = ladeAbmeldeMails(zustand);
  const frueher = alle.find((x) => x.absender === absender);
  if (frueher) return { gesendet: false, grund: `schon eine Abmelde-Mail gesendet am ${frueher.zeit.slice(0, 10)}` };
  if (alle.filter((x) => x.datum === berlinDatum(jetzt)).length >= ABMELDE_MAILS_JE_TAG) return { gesendet: false, grund: `Tagesgrenze ${ABMELDE_MAILS_JE_TAG} Abmelde-Mails erreicht` };

  const kopf = await (o.kopf ?? abmeldeKopf)(e);
  const weg = abmeldeWeg(kopf);
  const mailto = weg.mailto ?? null;
  if (!mailto) return { gesendet: false, grund: 'keine mailto-Abmeldung im Kopf' };
  const n = mailtoNachricht(mailto);
  if (!n) return { gesendet: false, grund: 'mailto-Adresse ungültig' };
  /* Von der Adresse, an die der Newsletter ging — sonst greift die Abmeldung nicht. */
  if (!(kopf.an ?? []).includes(pf.adresse)) return { gesendet: false, grund: `Newsletter ging nicht an ${pf.adresse}` };

  await (o.versand ?? standardVersand)(pf, n);
  const eintrag: AbmeldeMailEintrag = { zeit: jetzt.toISOString(), datum: berlinDatum(jetzt), absender, an: n.an, postfach: pf.adresse, element: kennung, von: actor };
  fs.mkdirSync(zustand, { recursive: true });
  fs.appendFileSync(protokoll(zustand), `${JSON.stringify(eintrag)}\n`);
  await auditLog({ actor, module: 'sekretariat', action: 'spam.abmelde-mail', entityType: 'absender', entityId: absender,
    after: { an: n.an, postfach: pf.adresse, element: kennung, betreff: n.betreff }, source: 'dashboard' }).catch(() => {});
  return { gesendet: true, an: n.an, postfach: pf.adresse };
}
