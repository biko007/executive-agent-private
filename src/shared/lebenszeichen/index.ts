/**
 * Lebenszeichen aller Dienste und Integrationen – EINE Quelle für Statusseite,
 * Zustandsprüfung (Health-Monitor), Tagesprüfung und „Jetzt handeln“.
 *
 * ANLASS (Owner-Auftrag 29.11.2026 12:06, Teil A und C): Die Statusseite zeigte
 * Core, Dashboard, Trading und n8n als „unbekannt“ mit gespeicherten Zuständen
 * vom Mai bis Oktober; nur Postgres und IB Gateway wurden live geprüft.
 * Instagram war monatelang ohne Abruf, ohne dass etwas meldete.
 *
 * REGELN:
 *   - Jeder Dienst wird live geprüft: systemd-Unit aktiv UND (falls vorhanden)
 *     HTTP-Antwort. Zustand nur up (läuft) | down (gestört) | paused (pausiert).
 *     Eine Prüfung, die selbst scheitert, ist „gestört“ – nie „unbekannt“.
 *   - Jede Integration hat ein letztes erfolgreiches Lebenszeichen aus ihrer
 *     eigenen Ablage (Stand-Datei, Token-Tabelle, Lauftabelle). Älter als
 *     `maxTage` oder keines → gestört. Owner-Aktion nur, wenn ein Zugang neu
 *     verbunden werden muss (Fehlertext nach Anmeldung/Token), mit Anleitung.
 *
 * Reine Funktionen mit eingereichtem Zugriff – testbar ohne Netz und DB.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { tradingPausiert, TRADING_PAUSE_TEXT } from '../trading-pause/index.js';

export type Zustand = 'up' | 'down' | 'paused';

export interface Befund {
  name: string;
  art: 'dienst' | 'integration';
  status: Zustand;
  /** Klartext: „läuft“, „Unit nicht aktiv“, „letzter Erfolg vor 5 Tagen“ … */
  detail: string;
  /** ISO-Zeit des letzten Erfolgs (Dienst: jetzt, wenn er läuft) */
  letzterErfolg: string | null;
  /** nur wenn der Owner handeln muss: was genau zu tun ist */
  ownerAktion?: string;
}

export interface Zugriff {
  unitAktiv(unit: string, system: boolean): Promise<boolean>;
  http(url: string): Promise<{ ok: boolean; json?: any }>;
  dbOk(): Promise<boolean>;
  query(sql: string, params?: unknown[]): Promise<any[]>;
  leseJson(pfad: string): any | null;
  jetzt?: Date;
  pausiert?: boolean;
  /** Umgebungsvariable lesen (Standard: process.env; Tests setzen sie selbst). */
  env?: (k: string) => string;
}

/* ── Dienste ─────────────────────────────────────────────────────────────── */

interface DienstDef {
  name: string;
  unit?: string;
  /** System-Unit statt User-Unit */
  system?: boolean;
  url?: string;
  db?: boolean;
  /** zur Trading-Pause gehörig */
  trading?: boolean;
  /** HTTP-Antwort muss `connected: true` enthalten */
  verbunden?: boolean;
}

export const DIENSTE: DienstDef[] = [
  { name: 'Core', unit: 'openclaw-gateway.service', url: 'http://127.0.0.1:18789/health' },
  { name: 'Dashboard', unit: 'openclaw-dashboard.service', url: 'http://127.0.0.1:18800/health' },
  { name: 'Banking FinTS', unit: 'openclaw-banking-fints.service', url: 'http://127.0.0.1:18794/health' },
  { name: 'PDF-Worker', unit: 'openclaw-pdf-worker.service' },
  { name: 'n8n', unit: 'n8n.service', system: true, url: 'http://127.0.0.1:5678/healthz' },
  { name: 'Postgres', db: true },
  { name: 'Trading', unit: 'openclaw-trading.service', url: 'http://127.0.0.1:18793/health', trading: true },
  { name: 'IB Gateway', unit: 'ibgateway.service', url: 'http://127.0.0.1:18793/health', trading: true, verbunden: true },
];

async function pruefeDienst(d: DienstDef, z: Zugriff, jetztIso: string): Promise<Befund> {
  const basis = { name: d.name, art: 'dienst' as const };
  if (d.trading && z.pausiert) return { ...basis, status: 'paused', detail: TRADING_PAUSE_TEXT, letzterErfolg: null };
  try {
    if (d.db) {
      return (await z.dbOk())
        ? { ...basis, status: 'up', detail: 'läuft (SELECT 1)', letzterErfolg: jetztIso }
        : { ...basis, status: 'down', detail: 'Datenbank antwortet nicht', letzterErfolg: null };
    }
    if (d.unit && !(await z.unitAktiv(d.unit, !!d.system))) {
      return { ...basis, status: 'down', detail: `Unit ${d.unit} nicht aktiv`, letzterErfolg: null };
    }
    if (d.url) {
      const r = await z.http(d.url);
      if (!r.ok) return { ...basis, status: 'down', detail: 'Unit aktiv, aber keine HTTP-Antwort', letzterErfolg: null };
      if (d.verbunden && r.json?.connected !== true) {
        return { ...basis, status: 'down', detail: 'Dienst antwortet, Verbindung zum Broker fehlt', letzterErfolg: null };
      }
    }
    return { ...basis, status: 'up', detail: d.url ? 'läuft (Unit aktiv, HTTP ok)' : 'läuft (Unit aktiv)', letzterErfolg: jetztIso };
  } catch (e: any) {
    return { ...basis, status: 'down', detail: `Prüfung fehlgeschlagen: ${String(e?.message ?? e).slice(0, 100)}`, letzterErfolg: null };
  }
}

export async function pruefeDienste(z: Zugriff): Promise<Befund[]> {
  const jetztIso = (z.jetzt ?? new Date()).toISOString();
  return Promise.all(DIENSTE.map((d) => pruefeDienst(d, z, jetztIso)));
}

/* ── Integrationen ───────────────────────────────────────────────────────── */

const ARTEFAKTE = path.join(process.env.HOME || '/root', '.openclaw/workspace/artifacts/personal');
export const INSTAGRAM_ABRUF_STAND = path.join(ARTEFAKTE, 'instagram/abruf-stand.json');

/** Owner-Vorschlag 29.11.2026: 3 Tage. FinTS läuft nur montags, daher 8. */
export const STANDARD_MAX_TAGE = 3;
/** Postfächer und Ablagen, die stündlich (data@: alle 5 min) gelesen werden: Alarm nach 6 Stunden ohne Erfolg
 *  (Owner 15.12.2026: „das Allerallerwichtigste ist, dass die Überwachung der Postfächer und Ablagen einwandfrei
 *  und immer funktioniert“). Vorher 3 Tage — ein stummes Postfach blieb bis zu drei Tage unbemerkt. 6 Stunden
 *  = sechs ausgefallene Stundenläufe; ein einzelner Graph-503 (wie am 13.12.) löst damit keinen Alarm aus. */
export const STUNDENLAUF_MAX_TAGE = 0.25;

/** Fehlertexte, die auf einen abgelaufenen oder entzogenen Zugang deuten. */
const ZUGANG_FEHLER = /401|403|invalid_grant|invalid.token|expired|abgelaufen|unauthori[sz]ed|OAuthException|token/i;

interface IntegrationDef {
  name: string;
  maxTage: number;
  /** letzter Erfolg (ISO) und – falls bekannt – letzter Fehlertext */
  lebenszeichen(z: Zugriff): Promise<{ erfolg: string | null; fehler?: string | null }>;
  /** Anleitung, wenn der Zugang neu verbunden werden muss */
  anleitung: string;
  /**
   * GMX Eltern (08.12.2026): Die Störung liegt meist beim Anbieter (IMAP abgeschaltet), nicht an
   * einem Zugangsfehler im Log — die Anleitung erscheint deshalb bei JEDER Störung, nicht nur bei
   * erkanntem Zugangsfehler.
   */
  anleitungBeiStoerung?: boolean;
  /**
   * Nur für Quellen, die der Owner erst einrichten muss (Gmail, 29.11.2026): Solange das
   * false liefert, gilt die Integration als „pausiert – nicht konfiguriert“ — kein Alarm.
   */
  konfiguriert?: (z: Zugriff) => boolean;
}

const isoVon = (v: unknown): string | null => {
  if (v === null || v === undefined || v === '') return null;
  const d = typeof v === 'number' ? new Date(v) : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

export const INTEGRATIONEN: IntegrationDef[] = [
  {
    name: 'Instagram', maxTage: STANDARD_MAX_TAGE,
    lebenszeichen: async (z) => {
      const s = z.leseJson(INSTAGRAM_ABRUF_STAND);
      const cache = z.leseJson(path.join(ARTEFAKTE, 'instagram/insights-cache.json'));
      return { erfolg: isoVon(s?.letzterErfolg) ?? isoVon(cache?.fetched_at), fehler: s?.letzterFehler ?? null };
    },
    anleitung: 'Instagram-Zugang neu verbinden: im Meta-Entwicklerportal (App „Hans_Dampf Social API“) ein neues Nutzer-Token mit den bisherigen Rechten erzeugen und cc geben; cc trägt es ein.',
  },
  {
    name: 'Withings', maxTage: STANDARD_MAX_TAGE,
    lebenszeichen: async (z) => {
      const [r] = await z.query(`SELECT last_sync, last_sync_error FROM health_withings_tokens WHERE active = true ORDER BY last_sync DESC NULLS LAST LIMIT 1`);
      return { erfolg: isoVon(r?.last_sync), fehler: r?.last_sync_error ?? null };
    },
    anleitung: 'Withings neu verbinden: in Telegram /withingsauth senden, den Link öffnen und mit dem Withings-Konto anmelden.',
  },
  {
    name: 'Oura', maxTage: STANDARD_MAX_TAGE,
    lebenszeichen: async (z) => {
      const [r] = await z.query(`SELECT last_sync, last_sync_error FROM health_oura_tokens WHERE active = true ORDER BY last_sync DESC NULLS LAST LIMIT 1`);
      return { erfolg: isoVon(r?.last_sync), fehler: r?.last_sync_error ?? null };
    },
    anleitung: 'Oura neu verbinden: in Telegram /ouraauth senden und den Link binnen 5 Minuten öffnen, oder cc „Oura neu verbinden“ beauftragen (Link per Telegram, 24 h gültig, fehlende Tage werden nachgeholt). Oura beendet die Anmeldung nach rund 180 Tagen.',
  },
  {
    name: 'Dropbox', maxTage: STUNDENLAUF_MAX_TAGE,
    lebenszeichen: async (z) => ({ erfolg: isoVon(z.leseJson(path.join(ARTEFAKTE, 'doc-register/stand.json'))?.quellen?.dropbox?.letzterLauf) }),
    anleitung: 'Dropbox-Zugang neu verbinden lassen: cc beauftragen („Dropbox-Token erneuern“), dafür einmal in Dropbox anmelden.',
  },
  /* SharePoint, OneDrive, iCloud-Spiegel (Owner 15.12.2026): dieselbe Stundenablage wie Dropbox, bis dahin ohne
     eigenes Lebenszeichen — ein Ausfall einer dieser Ablagen fiel nirgends auf. letzterLauf setzt
     doc-register/lauf.ts nur bei erfolgreichem Lesen der jeweiligen Quelle. */
  {
    name: 'SharePoint', maxTage: STUNDENLAUF_MAX_TAGE,
    lebenszeichen: async (z) => ({ erfolg: isoVon(z.leseJson(path.join(ARTEFAKTE, 'doc-register/stand.json'))?.quellen?.sharepoint?.letzterLauf) }),
    anleitung: 'Im Entra Admin Center das Client-Secret der App „bikosOpenClaw2“ und die Rechte Sites.Read.All prüfen; cc trägt ein neues Secret ein.',
  },
  {
    name: 'OneDrive', maxTage: STUNDENLAUF_MAX_TAGE,
    lebenszeichen: async (z) => ({ erfolg: isoVon(z.leseJson(path.join(ARTEFAKTE, 'doc-register/stand.json'))?.quellen?.onedrive?.letzterLauf) }),
    anleitung: 'Im Entra Admin Center das Client-Secret der App „bikosOpenClaw2“ und die Rechte Files.Read.All prüfen; cc trägt ein neues Secret ein.',
  },
  {
    name: 'iCloud-Spiegel', maxTage: STUNDENLAUF_MAX_TAGE,
    lebenszeichen: async (z) => ({ erfolg: isoVon(z.leseJson(path.join(ARTEFAKTE, 'doc-register/stand.json'))?.quellen?.icloud?.letzterLauf) }),
    anleitung: 'cc prüft das Lesen von ~/icloud-spiegel. Der Spiegel selbst kommt stündlich per rsync vom iMac; ob der iMac liefert, zeigt dieses Lebenszeichen nicht.',
  },
  /* data@ (Mieterpost, Owner 15.12.2026): eigener Poll alle 5 min (mail-eingang), bis dahin ohne Lebenszeichen. */
  {
    name: 'data@ (M365)', maxTage: STUNDENLAUF_MAX_TAGE,
    lebenszeichen: async (z) => ({ erfolg: isoVon(z.leseJson(path.join(ARTEFAKTE, 'mail-eingang/verarbeitet.json'))?.letzterLauf) }),
    anleitung: 'Im Entra Admin Center das Client-Secret der App „bikosOpenClaw2“ prüfen und bei Ablauf ein neues erzeugen; cc trägt es ein.',
  },
  {
    name: 'Microsoft 365 (Graph)', maxTage: STUNDENLAUF_MAX_TAGE,
    lebenszeichen: async (z) => ({ erfolg: isoVon(z.leseJson(path.join(ARTEFAKTE, 'mail-register/stunde-stand.json'))?.letzterLauf?.m365) }),
    anleitung: 'Im Entra Admin Center das Client-Secret der App „bikosOpenClaw2“ prüfen und bei Ablauf ein neues erzeugen; cc trägt es ein.',
  },
  {
    name: 'Yahoo', maxTage: STUNDENLAUF_MAX_TAGE,
    lebenszeichen: async (z) => ({ erfolg: isoVon(z.leseJson(path.join(ARTEFAKTE, 'mail-register/stunde-stand.json'))?.letzterLauf?.yahoo) }),
    anleitung: 'Bei Yahoo (Kontosicherheit) ein neues App-Passwort erzeugen und cc geben; cc trägt es ein.',
  },
  {
    /* Rechnungseingang aller Gesellschaften, im Stundenlauf seit 29.11.2026 (Graph, nur lesend). */
    name: 'rechnung@ (M365)', maxTage: STUNDENLAUF_MAX_TAGE,
    lebenszeichen: async (z) => ({ erfolg: isoVon(z.leseJson(path.join(ARTEFAKTE, 'mail-register/stunde-stand.json'))?.letzterLauf?.rechnung) }),
    anleitung: 'Im Entra Admin Center das Client-Secret der App „bikosOpenClaw2“ prüfen und bei Ablauf ein neues erzeugen; cc trägt es ein.',
  },
  {
    /* Privates Gmail per IMAP (nur lesend), aktiv erst mit GMAIL_USER + GMAIL_APP_PASSWORD. */
    name: 'Gmail', maxTage: STUNDENLAUF_MAX_TAGE,
    konfiguriert: (z) => {
      const env = z.env ?? ((k: string) => (process.env[k] ?? '').trim());
      return !!(env('GMAIL_USER') && env('GMAIL_APP_PASSWORD'));
    },
    lebenszeichen: async (z) => ({ erfolg: isoVon(z.leseJson(path.join(ARTEFAKTE, 'mail-register/stunde-stand.json'))?.letzterLauf?.gmail) }),
    anleitung: 'Bei Google (myaccount.google.com/apppasswords) ein neues App-Passwort erzeugen und per ssh -t vps mit „bash scripts/secret-setzen.sh GMAIL_APP_PASSWORD“ eintragen.',
  },
  {
    /* GMX-Postfach der Eltern (klaus.bickel@/waltraud.bickel@gmx.de, ein Login), IMAP nur lesend,
       aktiv erst mit GMX_USER + GMX_PASSWORD (Owner 08.12.2026). Alarm nach 3 Tagen ohne Abruf. */
    name: 'GMX Eltern', maxTage: 3, anleitungBeiStoerung: true,
    konfiguriert: (z) => {
      const env = z.env ?? ((k: string) => (process.env[k] ?? '').trim());
      return !!(env('GMX_USER') && env('GMX_PASSWORD'));
    },
    lebenszeichen: async (z) => ({ erfolg: isoVon(z.leseJson(path.join(ARTEFAKTE, 'mail-register/stunde-stand.json'))?.letzterLauf?.gmx) }),
    anleitung: 'GMX schaltet IMAP nach längerer Nichtnutzung oder nach Sicherheitsprüfungen ggf. selbst ab: bei GMX anmelden → E-Mail-Einstellungen → POP3/IMAP Abruf → „POP3 und IMAP Zugriff erlauben“ einschalten. Bei geändertem Passwort per ssh -t vps „bash scripts/gmx-einrichten.sh“ ausführen.',
  },
  {
    /* Global Snow Monitor (30.11.2026): Timer snow-lauf 05:15/17:15 Berlin. Grenze 1 Tag =
       zwei ausgefallene Läufe. Kein Zugang nötig (freie Quellen) → nie Owner-Aktion, nur dev. */
    name: 'Snow Monitor', maxTage: 1,
    lebenszeichen: async (z) => {
      const [r] = await z.query(`SELECT max(beendet_at) AS erfolg FROM snow_laeufe WHERE art = 'planlauf' AND status IN ('ok', 'teilweise')`);
      const [f] = await z.query(`SELECT zusammenfassung FROM snow_laeufe WHERE art = 'planlauf' AND status = 'fehler' ORDER BY id DESC LIMIT 1`);
      return { erfolg: isoVon(r?.erfolg), fehler: f?.zusammenfassung ?? null };
    },
    anleitung: 'Keine Owner-Aktion: cc prüft journalctl --user -u snow-lauf und den Reiter Snow Monitor → Datenstatus.',
  },
  {
    name: 'FinTS (Banking)', maxTage: 8,
    lebenszeichen: async (z) => {
      const [r] = await z.query(`SELECT max(finished_at) AS erfolg FROM banking_sync_runs WHERE status LIKE 'SUCCESS%'`);
      const [f] = await z.query(`SELECT error_message FROM banking_sync_runs WHERE status = 'IMPORT_FAILED' ORDER BY started_at DESC LIMIT 1`);
      return { erfolg: isoVon(r?.erfolg), fehler: f?.error_message ?? null };
    },
    anleitung: 'Im Dashboard Reiter „Banking“ → „Bank verbinden“ und den Abruf mit TAN bestätigen.',
  },
];

const TAG_MS = 86_400_000;

export async function pruefeIntegrationen(z: Zugriff): Promise<Befund[]> {
  const jetzt = z.jetzt ?? new Date();
  const out: Befund[] = [];
  for (const i of INTEGRATIONEN) {
    const basis = { name: i.name, art: 'integration' as const };
    if (i.konfiguriert && !i.konfiguriert(z)) {
      out.push({ ...basis, status: 'paused', detail: 'nicht konfiguriert – Zugang noch nicht eingetragen', letzterErfolg: null });
      continue;
    }
    try {
      const { erfolg, fehler } = await i.lebenszeichen(z);
      const alterTage = erfolg ? (jetzt.getTime() - new Date(erfolg).getTime()) / TAG_MS : null;
      if (alterTage !== null && alterTage <= i.maxTage) {
        out.push({ ...basis, status: 'up', detail: `letzter Erfolg vor ${alterText(alterTage)}`, letzterErfolg: erfolg });
        continue;
      }
      const zugang = !!fehler && ZUGANG_FEHLER.test(String(fehler));
      out.push({
        ...basis, status: 'down', letzterErfolg: erfolg,
        detail: (erfolg ? `seit ${alterText(alterTage!)} kein erfolgreicher Abruf (Grenze ${grenzeText(i.maxTage)})` : 'noch nie ein erfolgreicher Abruf erfasst')
          + (fehler ? ` · letzter Fehler: ${String(fehler).slice(0, 120)}` : ''),
        ...(zugang || i.anleitungBeiStoerung ? { ownerAktion: i.anleitung } : {}),
      });
    } catch (e: any) {
      out.push({ ...basis, status: 'down', detail: `Prüfung fehlgeschlagen: ${String(e?.message ?? e).slice(0, 100)}`, letzterErfolg: null });
    }
  }
  return out;
}

function grenzeText(tage: number): string {
  return tage < 1 ? `${Math.round(tage * 24)} Stunden` : `${tage} Tag${tage === 1 ? '' : 'e'}`;
}

function alterText(tage: number): string {
  if (tage < 1 / 24) return `${Math.max(1, Math.round(tage * 1440))} min`;
  if (tage < 1) return `${Math.round(tage * 24)} h`;
  return `${Math.round(tage)} Tag${Math.round(tage) === 1 ? '' : 'en'}`;
}

/* ── Standardzugriff (Produktion) ────────────────────────────────────────── */

export function standardZugriff(query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>): Zugriff {
  return {
    unitAktiv: (unit, system) => new Promise((ok) => {
      execFile('systemctl', [...(system ? [] : ['--user']), 'is-active', unit], { timeout: 5000 },
        (_e, stdout) => ok(String(stdout).trim() === 'active'));
    }),
    http: async (url) => {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
        const json = await r.json().catch(() => undefined);
        return { ok: r.ok, json };
      } catch { return { ok: false }; }
    },
    dbOk: async () => { try { await query('SELECT 1'); return true; } catch { return false; } },
    query: async (sql, params) => (await query(sql, params)).rows,
    leseJson: (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf-8')); } catch { return null; } },
    pausiert: tradingPausiert(),
  };
}
