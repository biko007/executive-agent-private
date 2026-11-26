/**
 * Report-Ablage — alte Reports aus /bikosoc-reports/ nach ALTE REPORTS/.
 *
 * Owner-Freigabe 26.11.2026, 22:45 („Freigabe Report-Ablage automatisch“),
 * Vorschlag aus report-alte-reports-verschieben-20261126.md, Abschnitt 4:
 *
 *   - taeglich 03:00 Europe/Berlin
 *   - nur die OBERSTE Ebene von /bikosoc-reports/; Unterordner (inbox/, docs/,
 *     transfer/, casameta/, ALTE REPORTS/) und ihr Inhalt werden nie angefasst
 *   - verschoben wird, was aelter als 7 Tage ist. Alter nach dem Datum im
 *     Dateinamen (JJJJMMTT); ohne Datum im Namen nach dem Dropbox-
 *     Aenderungsdatum, beides als Berliner Kalendertag
 *   - nie loeschen, nie ueberschreiben: move_batch_v2 mit autorename=false;
 *     ein Name, der im Ziel schon liegt, bleibt in der Quelle und steht im
 *     Protokoll
 *   - hoechstens 1.000 Dateien je Lauf (Grenze von move_batch_v2); der Rest
 *     kommt im naechsten Lauf
 *   - Protokoll je Lauf im Journal; Telegram nur bei Fehlern
 *
 * Warum gefahrlos: Kein Prozess liest alte Reports aus Dropbox (Pruefung
 * 26.11.2026). Der Report-Watcher schreibt nur, die Prompt-Inbox prueft lokal
 * in ~/bikosoc-spec/, und das Dokumentregister schliesst /apps/bikosoc-reports/
 * und .md-Dateien aus — die Verschiebungen erzeugen dort keine Neuheiten.
 */
import type { DropboxAdapter, DropboxEntry, DropboxMoveErgebnis } from '../../adapters/dropbox.js';

export const ABLAGE_QUELLE = '/bikosoc-reports';
export const ABLAGE_ZIEL = '/bikosoc-reports/ALTE REPORTS';
export const ABLAGE_ALTER_TAGE = 7;
export const ABLAGE_MAX_JE_LAUF = 1000;
export const ABLAGE_UHRZEIT = '03:00';

/** Berliner Kalendertag eines Zeitpunkts als JJJJ-MM-TT. */
export function berlinTag(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(d);
}

/** Tage zwischen zwei Kalendertagen (JJJJ-MM-TT), b − a. */
function tageZwischen(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/**
 * Erstes gueltiges Datum JJJJMMTT im Namen, als JJJJ-MM-TT — oder null.
 * Ziffernfolgen, die laenger als acht sind (Zeitstempel, Rechnungsnummern),
 * zaehlen nicht; ebenso unmoegliche Tage wie 20261131.
 */
export function datumAusName(name: string): string | null {
  for (const m of name.matchAll(/(?<!\d)(20\d{2})(\d{2})(\d{2})(?!\d)/g)) {
    const iso = `${m[1]}-${m[2]}-${m[3]}`;
    const d = new Date(`${iso}T00:00:00Z`);
    if (!Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso) return iso;
  }
  return null;
}

export interface AblageKandidat {
  readonly name: string;
  readonly tag: string;           // Berliner Kalendertag, nach dem gemessen wurde
  readonly quelle: 'name' | 'geaendert';
  readonly alterTage: number;
}

export interface AblageAuswahl {
  /** Zu verschieben, aelteste zuerst, hoechstens ABLAGE_MAX_JE_LAUF. */
  readonly verschieben: AblageKandidat[];
  /** Name liegt im Ziel schon — bleibt liegen. */
  readonly konflikte: AblageKandidat[];
  /** Alt genug, aber ueber der Laufgrenze — naechster Lauf. */
  readonly zurueckgestellt: AblageKandidat[];
  /** Jung genug oder ohne bestimmbares Alter — bleibt. */
  readonly bleiben: Array<{ name: string; grund: string }>;
  /** Unterordner — werden nie angefasst. */
  readonly ordner: string[];
}

/**
 * Die Auswahlregel, rein und ohne Dropbox.
 * `oben` ist der Inhalt von /bikosoc-reports/ (nicht rekursiv),
 * `imZiel` die Namen, die in ALTE REPORTS/ schon liegen.
 */
export function waehleAblage(
  oben: Pick<DropboxEntry, 'tag' | 'name' | 'serverModified'>[],
  imZiel: string[],
  jetzt: Date,
  opts: { alterTage?: number; max?: number } = {},
): AblageAuswahl {
  const grenze = opts.alterTage ?? ABLAGE_ALTER_TAGE;
  const max = opts.max ?? ABLAGE_MAX_JE_LAUF;
  const heute = berlinTag(jetzt);
  const belegt = new Set(imZiel.map((n) => n.toLowerCase()));

  const alt: AblageKandidat[] = [];
  const konflikte: AblageKandidat[] = [];
  const bleiben: Array<{ name: string; grund: string }> = [];
  const ordner: string[] = [];

  for (const e of oben) {
    if (e.tag === 'folder') { ordner.push(e.name); continue; }
    if (e.tag !== 'file') continue;
    const ausName = datumAusName(e.name);
    const geaendert = e.serverModified ? berlinTag(new Date(e.serverModified)) : null;
    const tag = ausName ?? (geaendert && /^\d{4}-\d{2}-\d{2}$/.test(geaendert) ? geaendert : null);
    if (!tag) { bleiben.push({ name: e.name, grund: 'kein Datum bestimmbar' }); continue; }
    const alterTage = tageZwischen(tag, heute);
    if (alterTage <= grenze) {
      bleiben.push({ name: e.name, grund: alterTage < 0 ? 'Datum in der Zukunft' : `${alterTage} Tage alt` });
      continue;
    }
    const k: AblageKandidat = { name: e.name, tag, quelle: ausName ? 'name' : 'geaendert', alterTage };
    if (belegt.has(e.name.toLowerCase())) konflikte.push(k); else alt.push(k);
  }

  alt.sort((a, b) => b.alterTage - a.alterTage || a.name.localeCompare(b.name));
  return {
    verschieben: alt.slice(0, max),
    zurueckgestellt: alt.slice(max),
    konflikte, bleiben, ordner,
  };
}

export interface AblageErgebnis {
  readonly trocken: boolean;
  readonly auswahl: AblageAuswahl;
  readonly verschoben: number;
  /** Fehlgeschlagene Eintraege, auch Namenskonflikte, die erst Dropbox meldet. */
  readonly fehler: Array<{ name: string; fehler: string }>;
}

/** Ein Lauf. `trocken` listet nur die Auswahl und verschiebt nichts. */
export async function ablageLauf(opts: {
  adapter: DropboxAdapter;
  jetzt?: Date;
  trocken?: boolean;
}): Promise<AblageErgebnis> {
  const { adapter } = opts;
  const oben = await adapter.listFolder(ABLAGE_QUELLE);
  const ziel = await adapter.listFolder(ABLAGE_ZIEL);
  const auswahl = waehleAblage(oben, ziel.map((e) => e.name), opts.jetzt ?? new Date());
  if (opts.trocken || auswahl.verschieben.length === 0) {
    return { trocken: !!opts.trocken, auswahl, verschoben: 0, fehler: [] };
  }
  if (!adapter.moveBatch) throw new Error('Dropbox-Adapter ohne moveBatch');
  const erg: DropboxMoveErgebnis[] = await adapter.moveBatch(auswahl.verschieben.map((k) => ({
    from: `${ABLAGE_QUELLE}/${k.name}`, to: `${ABLAGE_ZIEL}/${k.name}`,
  })));
  const fehler = erg.filter((e) => !e.ok)
    .map((e) => ({ name: e.from.slice(ABLAGE_QUELLE.length + 1), fehler: e.fehler ?? 'unbekannt' }));
  return { trocken: false, auswahl, verschoben: erg.filter((e) => e.ok).length, fehler };
}

/** Protokollzeile fuer das Journal. */
export function ablageProtokoll(e: AblageErgebnis): string {
  const a = e.auswahl;
  const teile = [
    e.trocken ? 'TROCKENLAUF' : 'Lauf',
    `${e.trocken ? a.verschieben.length + ' ausgewählt' : e.verschoben + ' verschoben'}`,
    `${a.bleiben.length} bleiben`,
    `${a.ordner.length} Ordner unberührt`,
  ];
  if (a.konflikte.length) teile.push(`${a.konflikte.length} Namenskonflikt(e) bleiben liegen: ${a.konflikte.map((k) => k.name).join(', ')}`);
  if (a.zurueckgestellt.length) teile.push(`${a.zurueckgestellt.length} über der Laufgrenze, nächster Lauf`);
  if (e.fehler.length) teile.push(`${e.fehler.length} Fehler: ${e.fehler.slice(0, 10).map((f) => `${f.name} (${f.fehler})`).join(', ')}`);
  return `[report-ablage] ${teile.join(' · ')}`;
}
