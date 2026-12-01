/**
 * snow/einstellungen — konfigurierbare Werte des Snow Monitors.
 *
 * Ablage: artifacts/personal/snow/einstellungen.json (eine Datei, für den
 * Owner lesbar). Fehlt sie oder ein Feld, gelten die Vorgaben unten. Änderung
 * über das Dashboard (Reiter Snow Monitor → Einstellungen, mit Audit) oder
 * direkt in der Datei. Jede Eingabe wird geprüft; Ungültiges fällt auf die
 * Vorgabe zurück, statt den Lauf zu stoppen.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const SNOW_ORDNER = path.join(homedir(), '.openclaw/workspace/artifacts/personal/snow');
export const EINSTELLUNGEN_DATEI = path.join(SNOW_ORDNER, 'einstellungen.json');

export type Zustellung = 'briefing' | 'telegram' | 'beide' | 'aus';

export interface Gewichte {
  /** Snow & Ski Score: Anteil Tiefschnee (Rest = Piste), 0–1 */
  tiefschneeAnteil: number;
  /** Travel Score: Anteile, Summe wird auf 1 normiert */
  travel: { ski: number; fenster: number; groesse: number; erreichbarkeit: number; sicherheit: number; besonderheit: number };
}

export interface SnowEinstellungen {
  /** Wochentage des regulären Snow Briefings, 1 = Montag … 7 = Sonntag */
  berichtTage: number[];
  /** briefing = im Morgenbriefing von Hans Dampf; telegram = eigene Nachricht; beide; aus */
  zustellung: Zustellung;
  /** Powder Alerts */
  alarm: {
    aktiv: boolean;
    neuschnee72Cm: number;
    neuschnee7Cm: number;
    /** Travel Score ab dem eine Reisegelegenheit gemeldet wird (Europa / Fernreise) */
    travelMin: number;
    travelMinFern: number;
    /** Snow Anomaly Score für weniger bekannte Regionen */
    anomalieMin: number;
    /** Höchstens so viele Alarm-Nachrichten je Tag (Telegram-Diät) */
    maxNachrichtenProTag: number;
    /** Gleiche Wetterlage im selben Gebiet frühestens nach so vielen Tagen erneut */
    sperrTage: number;
  };
  /** bevorzugte Gebiete (id) — im Dashboard markiert, leichter Bonus nur in der Sortierung */
  bevorzugt: string[];
  /** ausgeschlossene Gebiete (id) — werden nicht abgerufen */
  ausgeschlossen: string[];
  /** KI-Einordnung im Snow Briefing (Anthropic, wie Sekretariat); ohne KI bleibt der Bericht vollständig */
  ki: boolean;
  gewichte: Gewichte;
}

export const VORGABE: SnowEinstellungen = {
  berichtTage: [1, 4],
  /* Projektregel 15.11.2026: Übersichten gehören ins Dashboard, Telegram nur
     mit Handlungsbedarf. Deshalb Vorgabe „briefing" (zwei Zeilen im
     Morgenbriefing + vollständiger Bericht im Dashboard); Powder Alerts gehen
     immer als eigene Nachricht. */
  zustellung: 'briefing',
  alarm: {
    aktiv: true,
    neuschnee72Cm: 50,
    neuschnee7Cm: 100,
    travelMin: 72,
    travelMinFern: 78,
    anomalieMin: 85,
    maxNachrichtenProTag: 2,
    sperrTage: 5,
  },
  bevorzugt: [],
  ausgeschlossen: [],
  /* Aus (Befund 01.12.2026): Die KI nannte modellierte Schneehöhen „gemessen" und
     las den Anomalie-Score als Schneehöhen-Vergleich — trotz ausgeschriebener
     Feldnamen. Zahlen und Empfehlungen kommen deterministisch; die Einordnung
     bleibt als Option in den Einstellungen. */
  ki: false,
  gewichte: {
    tiefschneeAnteil: 0.5,
    travel: { ski: 0.40, fenster: 0.15, groesse: 0.12, erreichbarkeit: 0.10, sicherheit: 0.10, besonderheit: 0.13 },
  },
};

const zahl = (v: unknown, min: number, max: number, vorgabe: number): number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : vorgabe;

/** Führt eine (Teil-)Eingabe mit den Vorgaben zusammen und prüft jedes Feld. */
export function normiere(e: any): SnowEinstellungen {
  const v = VORGABE;
  const a = e?.alarm ?? {};
  const t = e?.gewichte?.travel ?? {};
  const tage = Array.isArray(e?.berichtTage)
    ? [...new Set(e.berichtTage.filter((x: unknown) => Number.isInteger(x) && (x as number) >= 1 && (x as number) <= 7))] as number[]
    : v.berichtTage;
  const ids = (x: unknown) => Array.isArray(x) ? x.filter((s) => typeof s === 'string' && /^[a-z0-9-]{2,40}$/.test(s)) : [];
  return {
    berichtTage: tage.length ? tage.sort() : v.berichtTage,
    zustellung: ['briefing', 'telegram', 'beide', 'aus'].includes(e?.zustellung) ? e.zustellung : v.zustellung,
    alarm: {
      aktiv: typeof a.aktiv === 'boolean' ? a.aktiv : v.alarm.aktiv,
      neuschnee72Cm: zahl(a.neuschnee72Cm, 10, 300, v.alarm.neuschnee72Cm),
      neuschnee7Cm: zahl(a.neuschnee7Cm, 20, 500, v.alarm.neuschnee7Cm),
      travelMin: zahl(a.travelMin, 30, 100, v.alarm.travelMin),
      travelMinFern: zahl(a.travelMinFern, 30, 100, v.alarm.travelMinFern),
      anomalieMin: zahl(a.anomalieMin, 30, 100, v.alarm.anomalieMin),
      maxNachrichtenProTag: zahl(a.maxNachrichtenProTag, 0, 10, v.alarm.maxNachrichtenProTag),
      sperrTage: zahl(a.sperrTage, 1, 30, v.alarm.sperrTage),
    },
    bevorzugt: ids(e?.bevorzugt),
    ausgeschlossen: ids(e?.ausgeschlossen),
    ki: typeof e?.ki === 'boolean' ? e.ki : v.ki,
    gewichte: {
      tiefschneeAnteil: zahl(e?.gewichte?.tiefschneeAnteil, 0, 1, v.gewichte.tiefschneeAnteil),
      travel: {
        ski: zahl(t.ski, 0, 1, v.gewichte.travel.ski),
        fenster: zahl(t.fenster, 0, 1, v.gewichte.travel.fenster),
        groesse: zahl(t.groesse, 0, 1, v.gewichte.travel.groesse),
        erreichbarkeit: zahl(t.erreichbarkeit, 0, 1, v.gewichte.travel.erreichbarkeit),
        sicherheit: zahl(t.sicherheit, 0, 1, v.gewichte.travel.sicherheit),
        besonderheit: zahl(t.besonderheit, 0, 1, v.gewichte.travel.besonderheit),
      },
    },
  };
}

export function ladeEinstellungen(datei = EINSTELLUNGEN_DATEI): SnowEinstellungen {
  if (!existsSync(datei)) return normiere({});
  try {
    return normiere(JSON.parse(readFileSync(datei, 'utf-8')));
  } catch {
    // Kaputte Datei: Vorgaben gelten, Datei bleibt zur Ansicht liegen.
    return normiere({});
  }
}

/** Schreibt atomar (tmp + rename) und liefert den normierten Stand. */
export function speichereEinstellungen(e: unknown, datei = EINSTELLUNGEN_DATEI): SnowEinstellungen {
  const n = normiere(e);
  mkdirSync(path.dirname(datei), { recursive: true });
  const tmp = `${datei}.tmp`;
  writeFileSync(tmp, JSON.stringify(n, null, 2) + '\n');
  renameSync(tmp, datei);
  return n;
}
