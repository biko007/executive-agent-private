/**
 * ki-sperre — Guthaben-Alarm für die Anthropic-API (Owner-Freigabe 17.12.2026 22:21 „Freigabe Guthaben-Alarm“).
 *
 * WARUM: Am 17.12.2026 lehnte die API zweimal alle Aufrufe ab — 19:45–20:20 UTC „credit balance is too low“, ab 22:50 UTC
 * „You have reached your specified API usage limits“ (Monatslimit). Gemerkt hat es niemand: Der Stundenlauf zeigte nur
 * „Fehler 4“, Elemente zählten Fehlversuche bis zur Einzelmeldung, Hans Dampf antwortete nicht.
 *
 * Ablauf: Jeder KI-Weg (Sekretariat-Client, Bildleser, Hans-Dampf-Vermittler) ruft bei einer Ablehnung `vermerkeSperre`
 * und bei Erfolg `vermerkeErfolg`. Der Zustand liegt in einer Datei (Skripte und Gateway sind getrennte Prozesse). Gemeldet
 * wird nur vom Gateway-Taktgeber (`meldungFaellig` → Telegram ⚠️ Dringend, höchstens 1× je Stunde; Entwarnung einmal).
 * Diese Datei sendet nichts und speichert keinen Schlüssel.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* Tests (OPENCLAW_TEST=1) schreiben nie in die echte Datei — sonst meldete der Gateway eine erfundene Sperre. */
export const KI_SPERRE_DATEI = process.env.KI_SPERRE_DATEI
  || (process.env.OPENCLAW_TEST === '1' ? path.join(os.tmpdir(), `ki-sperre-test-${process.pid}.json`)
    : path.join(os.homedir(), '.openclaw', 'workspace', 'artifacts', 'personal', 'ki-sperre.json'));
/** Mindestabstand zwischen zwei Alarmen derselben Sperre. */
export const ALARM_ABSTAND_MS = 60 * 60_000;
/** Kennzeichen im Fehlertext, an dem der Sekretariat-Lauf „nicht bewertet (Guthaben)“ erkennt. */
export const SPERRE_MARKE = 'KI-Sperre';

export interface KiSperre {
  seit: string;
  grund: string;
  quelle: string;
  /** Letzter Alarm per Telegram (null = noch keiner). */
  gemeldet: string | null;
  /** Erster erfolgreicher Aufruf danach; gesetzt = Entwarnung fällig. */
  aufgehoben?: string | null;
}

/**
 * Ist die Ablehnung eine Abrechnungs- oder Kontosperre? Liefert den Grund in Klartext, sonst null.
 * Nur 400/402/403/429 mit eindeutigem Text — ein gewöhnlicher Ratenlimit- oder Formatfehler ist keine Sperre.
 */
export function abrechnungsSperre(status: number, text: string): string | null {
  if (![400, 402, 403, 429].includes(status)) return null;
  const t = String(text ?? '');
  if (/credit balance/i.test(t)) return 'Guthaben leer';
  if (/(specified )?API usage limits|spend(ing)? limit/i.test(t)) return 'Monatslimit erreicht';
  if (/billing/i.test(t)) return 'Abrechnung gesperrt';
  if (/(workspace|organization|organisation)[^.]{0,60}(disabled|archived|suspended|deactivated|inactive)/i.test(t)) return 'Arbeitsbereich gesperrt';
  return null;
}

export function ladeSperre(datei = KI_SPERRE_DATEI): KiSperre | null {
  try {
    const z = JSON.parse(fs.readFileSync(datei, 'utf-8'));
    return z && typeof z.seit === 'string' ? z : null;
  } catch { return null; }
}

function schreibe(datei: string, z: KiSperre | null): void {
  if (!z) { fs.rmSync(datei, { force: true }); return; }
  fs.mkdirSync(path.dirname(datei), { recursive: true });
  fs.writeFileSync(`${datei}.tmp`, JSON.stringify(z, null, 2));
  fs.renameSync(`${datei}.tmp`, datei);
}

/** Ablehnung vermerken. Eine laufende Sperre behält Beginn und Meldezeit; eine aufgehobene beginnt neu. */
export function vermerkeSperre(grund: string, quelle: string, jetzt = new Date(), datei = KI_SPERRE_DATEI): void {
  try {
    const z = ladeSperre(datei);
    if (z && !z.aufgehoben) {
      if (z.grund !== grund) schreibe(datei, { ...z, grund });
      return;
    }
    schreibe(datei, { seit: jetzt.toISOString(), grund, quelle, gemeldet: null, aufgehoben: null });
  } catch { /* Vermerk darf den Aufruf nie stören */ }
}

/** Erfolgreicher Aufruf: eine laufende Sperre gilt als aufgehoben (Entwarnung fällig). Ohne Sperre: nichts. */
export function vermerkeErfolg(jetzt = new Date(), datei = KI_SPERRE_DATEI): void {
  try {
    if (!fs.existsSync(datei)) return;
    const z = ladeSperre(datei);
    if (!z || z.aufgehoben) return;
    /* Nie gemeldet → auch keine Entwarnung nötig. */
    if (!z.gemeldet) { schreibe(datei, null); return; }
    schreibe(datei, { ...z, aufgehoben: jetzt.toISOString() });
  } catch { /* s. o. */ }
}

const uhr = (iso: string) => {
  const d = new Date(iso);
  return `${d.toLocaleString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} Berlin`;
};

/** Was der Taktgeber jetzt senden soll (null = nichts). Rein; `quittiere` hält das Senden fest. */
export function meldungFaellig(z: KiSperre | null, jetzt = new Date()): { art: 'alarm' | 'entwarnung'; text: string } | null {
  if (!z) return null;
  if (z.aufgehoben) {
    return { art: 'entwarnung', text: `✅ Entwarnung: Die Anthropic-API antwortet wieder (gesperrt seit ${uhr(z.seit)}, ${z.grund}). Nicht bewertete Post wird im nächsten Stundenlauf nachgeholt.` };
  }
  if (z.gemeldet && jetzt.getTime() - Date.parse(z.gemeldet) < ALARM_ABSTAND_MS) return null;
  const hilfe = z.grund === 'Monatslimit erreicht' ? 'Monatslimit im Anthropic-Konsolenkonto (Settings → Limits) anheben.'
    : z.grund === 'Guthaben leer' ? 'Guthaben im Anthropic-Konsolenkonto (Billing) aufladen.'
      : 'Anthropic-Konsolenkonto prüfen (Billing, Limits, Arbeitsbereich).';
  return { art: 'alarm', text: `⚠️ Dringend: Anthropic-KI gesperrt (${z.grund}) – KI-Bewertung steht seit ${uhr(z.seit)}. Sekretariat, Belegautomatik, Zahlungslauf und Hans Dampf bewerten nicht; nichts wird still abgelegt. ${hilfe}` };
}

/** Nach erfolgreichem Senden: Alarm-Zeit festhalten bzw. nach der Entwarnung den Zustand löschen. */
export function quittiere(art: 'alarm' | 'entwarnung', jetzt = new Date(), datei = KI_SPERRE_DATEI): void {
  const z = ladeSperre(datei);
  if (!z) return;
  if (art === 'entwarnung') { schreibe(datei, null); return; }
  schreibe(datei, { ...z, gemeldet: jetzt.toISOString() });
}

/** Fehler eines KI-Aufrufs mit Sperre: Text beginnt mit SPERRE_MARKE (Sekretariat-Lauf zählt ihn nicht als Fehlversuch). */
export class KiSperreFehler extends Error {
  constructor(public grund: string, detail: string) { super(`${SPERRE_MARKE} (${grund}): ${detail}`); }
}
export const istSperreFehler = (text: unknown): boolean => String(text ?? '').startsWith(SPERRE_MARKE);

/** Abstand der kostenlosen Freigabeprüfung (count_tokens) während einer Sperre. */
export const PROBE_ABSTAND_MS = 10 * 60_000;

/**
 * Ein Takt des Gateway-Taktgebers (jede Minute). Während einer Sperre prüft er höchstens alle 10 Minuten mit
 * count_tokens (kein Modelllauf, kostenlos), ob die API wieder antwortet — sonst käme die Entwarnung erst mit dem
 * nächsten Stundenlauf. Dann sendet er, was fällig ist. `senden` liefert true bei Zustellung.
 */
export async function kiSperreTakt(o: {
  senden: (text: string) => Promise<boolean>;
  probe?: () => Promise<number | null>;
  jetzt?: Date; datei?: string; letzteProbe?: { zeit: number };
}): Promise<'alarm' | 'entwarnung' | null> {
  const jetzt = o.jetzt ?? new Date();
  const datei = o.datei ?? KI_SPERRE_DATEI;
  let z = ladeSperre(datei);
  if (!z) return null;
  if (!z.aufgehoben && o.probe && o.letzteProbe && jetzt.getTime() - o.letzteProbe.zeit >= PROBE_ABSTAND_MS) {
    o.letzteProbe.zeit = jetzt.getTime();
    const status = await o.probe().catch(() => null);
    if (status === 200) { vermerkeErfolg(jetzt, datei); z = ladeSperre(datei); }
  }
  const m = meldungFaellig(z, jetzt);
  if (!m) return null;
  if (!(await o.senden(m.text).catch(() => false))) return null;
  quittiere(m.art, jetzt, datei);
  return m.art;
}

/** Freigabeprüfung über count_tokens mit dem Sekretariat-Schlüssel; HTTP-Status oder null. */
export async function countTokensProbe(apiKey: string, model: string): Promise<number | null> {
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages/count_tokens', {
      method: 'POST', signal: AbortSignal.timeout(20_000),
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Probe' }] }),
    });
    return r.status;
  } catch { return null; }
}
