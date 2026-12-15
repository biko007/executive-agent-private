/**
 * sekretariat/uebergaenge — die eine Übergangstabelle für den Vorgangsstatus.
 *
 * Owner-Freigabe 14.12.2026 „go Umbauplan Stufe 0–2“ (Report umbauplan-vorgangsverwaltung-20261214T1030Z).
 *
 * WARUM: Bis hierher schrieben 15 Stellen den Status, jede mit eigener Regel. Niemand konnte sagen, welche
 * Wechsel überhaupt vorkommen dürfen, und das Handbuch beschrieb Wechsel, die der Code anders machte
 * (Fehlerbild 14.12.: Knopf „Wartet…“). Diese Tabelle ist die eine Quelle: Aus ihr entstehen das
 * Handbuch-Schaubild (`uebergaengeMermaid`) und künftig die Knöpfe im Dashboard.
 *
 * STUFE 1 = BEOBACHTUNG: `beobachteUebergang` prüft jeden tatsächlichen Wechsel gegen die Tabelle und
 * schreibt das Ergebnis als Vermerk mit Akteur `uebergaenge` in `sek_ereignisse` (im Verlauf des Owners ausgeblendet;
 * eigene Ereignisart bewusst nicht, weil die Art per CHECK festliegt und eine Migration roter Pfad ist).
 * Er ändert NICHTS und wirft NIE — ein Fehler hier darf keinen Owner-Klick und keinen Stundenlauf
 * stören (eigener SAVEPOINT). Nach einer Woche zeigt `scripts/uebergaenge-bericht.ts`, welche Wechsel
 * gegen die Tabelle liefen; erst dann wird die Prüfung in Stufe 2 verbindlich, Schreiber für Schreiber.
 *
 * Die Status bleiben die heutigen sechs. „freigegeben“ heißt in der Zielsprache „in Ausführung“; der
 * Name in der Datenbank ändert sich erst in Stufe 2, damit Beobachtung und Betrieb dieselben Werte sehen.
 */
import type { Vorgang } from './lauf.js';

export type Status = Vorgang['status'];
/** Vor der Neuanlage gibt es keinen Status. */
export type VonStatus = Status | 'neu';

/**
 * Wer den Wechsel auslöst. Aus der Herkunft des Aufrufs, nie geraten: Jeder Schreiber gibt seinen
 * Akteur mit. Fehlt er (alter Aufrufer), steht `unbekannt` — dann wird nur geprüft, ob der Wechsel
 * überhaupt vorkommen darf, nicht wer ihn auslösen darf.
 */
export type Akteur =
  | 'owner'            // Dashboard, Telegram, Bewegung zuordnen
  | 'cc'               // cc-Report (rueckmeldung.ts) oder Kanal „agent“
  | 'stundenlauf'      // neue Post, eigene gesendete Antwort, Wecken aus warten/ruhend
  | 'terminueberwachung' // Termin oder Wiedervorlage erreicht
  | 'zahlungsabgleich' // Bankumsatz oder Buchung zum Vorgang
  | 'schlussregel'     // feste Abschlussregel
  | 'kalender'         // Termin im Kalender eingetragen
  | 'belegautomatik'
  | 'aktenpruefung'
  | 'korrektur'        // scripts/sekretariat-korrektur.ts mit Owner-Korrektur
  | 'skript'           // einmalige Bereinigungs-/Nachzugsskripte
  | 'unbekannt';

/** Regelbasierte Abschlüsse (Ziel 2b „Abschlussregel erfüllt“; Variante A/B entscheidet der Owner in Stufe 7). */
const REGEL: Akteur[] = ['schlussregel', 'zahlungsabgleich', 'kalender'];
const WECKER: Akteur[] = ['stundenlauf', 'terminueberwachung', 'zahlungsabgleich'];

export interface Uebergang {
  von: VonStatus;
  nach: Status;
  /** wer diesen Wechsel auslösen darf; `korrektur` darf immer (protokolliert) */
  akteure: Akteur[];
  /** Klartext für Handbuch und Bericht */
  anlass: string;
}

/**
 * DIE TABELLE (Ziel 2b des Umbauplans). Gleicher Status vor und nach ist kein Übergang.
 * Bewusst NICHT enthalten, obwohl der Code es heute tut — genau das soll die Beobachtung zählen:
 *   - freigegeben → offen durch neue Post (Ziel: Auftrag läuft weiter, die Post wird am Auftrag vermerkt)
 *   - Abschluss durch die Aktenprüfung (Handbuch: sie prüft, sie schließt nicht)
 *   - erledigt durch einen gefundenen Entwurf (Ziel: der Entwurf schließt nur den Schritt) — läuft als
 *     Akteur cc und ist darum erlaubt; gezählt wird er über `daten.anlass` im Bericht
 */
export const UEBERGAENGE: Uebergang[] = [
  { von: 'neu', nach: 'offen', akteure: ['stundenlauf'], anlass: 'Post ohne passenden Vorgang' },
  { von: 'neu', nach: 'abgelegt', akteure: ['stundenlauf'], anlass: 'nie ein Anliegen (Vorfilter, eigene Ablage)' },

  { von: 'offen', nach: 'freigegeben', akteure: ['owner'], anlass: 'Freigabe bestätigt → Auftrag an cc' },
  { von: 'offen', nach: 'wartet', akteure: ['owner', 'cc', 'stundenlauf'], anlass: 'wartet auf Dritte (worauf + Termin)' },
  { von: 'offen', nach: 'ruhend', akteure: ['owner'], anlass: 'Ruhen lassen (Bedingung + Wiedervorlage)' },
  { von: 'offen', nach: 'erledigt', akteure: ['owner', 'cc', ...REGEL], anlass: 'erledigt (Owner, Report, Abschlussregel)' },
  { von: 'offen', nach: 'abgelegt', akteure: ['owner'], anlass: 'nie ein Anliegen' },

  { von: 'freigegeben', nach: 'offen', akteure: ['cc', 'owner', 'terminueberwachung'], anlass: 'Report da (Ergebnis prüfen), fehlgeschlagen oder Auftrag abgelaufen (24 h)' },
  { von: 'freigegeben', nach: 'wartet', akteure: ['cc', 'owner', 'stundenlauf'], anlass: 'Report: nur noch Warten auf Dritte' },
  { von: 'freigegeben', nach: 'erledigt', akteure: ['cc', 'owner', ...REGEL], anlass: 'Report ok bzw. Abschlussregel' },
  { von: 'freigegeben', nach: 'ruhend', akteure: ['owner'], anlass: 'Ruhen lassen' },

  { von: 'wartet', nach: 'offen', akteure: ['owner', ...WECKER], anlass: 'Erwartetes eingetroffen, Termin erreicht oder wieder geöffnet' },
  { von: 'wartet', nach: 'freigegeben', akteure: ['owner'], anlass: 'Freigabe bestätigt' },
  { von: 'wartet', nach: 'ruhend', akteure: ['owner'], anlass: 'Ruhen lassen' },
  { von: 'wartet', nach: 'erledigt', akteure: ['owner', 'cc', ...REGEL], anlass: 'erledigt' },

  { von: 'ruhend', nach: 'offen', akteure: ['owner', 'stundenlauf', 'terminueberwachung'], anlass: 'Bedingung erfüllt, Wiedervorlage, neue Post' },
  { von: 'ruhend', nach: 'wartet', akteure: ['owner'], anlass: 'Wartet…' },
  { von: 'ruhend', nach: 'erledigt', akteure: ['owner'], anlass: 'erledigt' },

  { von: 'erledigt', nach: 'offen', akteure: ['owner', 'stundenlauf', 'zahlungsabgleich'], anlass: 'neue relevante Post (wiedereröffnet), wieder geöffnet oder Rücklastschrift (Zahlung nicht geleistet)' },
  { von: 'abgelegt', nach: 'offen', akteure: ['owner', 'stundenlauf'], anlass: 'doch ein Anliegen' },
];

export interface Pruefung {
  erlaubt: boolean;
  /** Klartextgründe, leer bei erlaubt */
  verstoesse: string[];
  /** passende Tabellenzeile, falls es eine gibt */
  zeile: Uebergang | null;
}

/**
 * Rein: prüft einen Wechsel gegen Tabelle, Akteur, Pflichtangaben des Zielstatus und Vorrang.
 * `ownerZuletzt`: Zeit (ISO) des jüngsten Owner-Ereignisses am Vorgang, falls bekannt.
 */
export function pruefeUebergang(p: {
  von: VonStatus; nach: Status; akteur: Akteur; v?: Partial<Vorgang> | null; jetzt?: string; ownerZuletzt?: string | null;
}): Pruefung {
  const verstoesse: string[] = [];
  const zeile = UEBERGAENGE.find((u) => u.von === p.von && u.nach === p.nach) ?? null;
  if (p.akteur !== 'korrektur') {
    if (!zeile) verstoesse.push(`Übergang ${p.von} → ${p.nach} steht nicht in der Tabelle`);
    else if (p.akteur !== 'unbekannt' && !zeile.akteure.includes(p.akteur)) {
      verstoesse.push(`${p.akteur} darf ${p.von} → ${p.nach} nicht auslösen (erlaubt: ${zeile.akteure.join(', ')})`);
    }
  }
  /* Pflichtangaben: Jeder Zustand braucht einen Ausgang (Ziel 2a). Gilt auch für Korrekturen. */
  const v = p.v ?? {};
  if (p.nach === 'wartet' && !(v as any).warten?.termin) verstoesse.push('wartet ohne Termin (kein Ausgang)');
  if (p.nach === 'ruhend' && !((v as any).ruhen?.bedingung && (v as any).ruhen?.wiedervorlage)) {
    verstoesse.push('ruhend ohne Bedingung und Wiedervorlage (kein Ausgang)');
  }
  /* Vorrang (Ziel 2b): Ein Owner-Ereignis der letzten 24 Stunden sperrt automatische Rückwechsel.
     Ausnahme: eine echte Zahlung (Zahlungsabgleich) — die zeigt der Vorgang dann als Hinweis. */
  const automatisch = !['owner', 'cc', 'korrektur', 'unbekannt', 'zahlungsabgleich'].includes(p.akteur);
  if (automatisch && p.ownerZuletzt && p.jetzt) {
    const abstand = Date.parse(p.jetzt) - Date.parse(p.ownerZuletzt);
    if (abstand >= 0 && abstand < 24 * 3600 * 1000) verstoesse.push(`Vorrang: Owner hat vor ${Math.round(abstand / 60000)} min entschieden`);
  }
  return { erlaubt: verstoesse.length === 0, verstoesse, zeile };
}

/** Minimaler Datenbankzugriff: Pool (`query`) oder Client in einer Transaktion. */
interface Abfrage { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }

/** Kennzeichen des Prüfprotokolls in sek_ereignisse (Spalte akteur). */
export const PROTOKOLL_AKTEUR = 'uebergaenge';

/**
 * Korrektur (Schreiber 15) mit der Tabelle in Einklang bringen, bevor gespeichert wird: Begleitfelder eines verlassenen
 * Zustands entfernen und „wartet“ ohne Termin einen Termin geben (künftige Frist, sonst 14 Tage) — statt einen Zustand
 * ohne Ausgang zu schreiben (Befund v-155237c8, 14.12.2026). Steht hier und nicht in korrektur.ts, weil jene Datei
 * zum KI-Stand gehört (regression.ts) und dies keine KI-Logik ist.
 */
export function ergaenzeKorrekturStatus(v: Record<string, any>, status: string | undefined, zeit: string): void {
  if (!status) return;
  if (status !== 'wartet') { delete v.warten; }
  delete v.ruhen;   // Korrektur kennt kein „ruhend“ (nur offen/wartet/erledigt)
  if (status === 'wartet' && !v.warten?.termin) {
    const heute = zeit.slice(0, 10);
    const plus14 = new Date(Date.parse(heute + 'T12:00:00Z') + 14 * 86400_000).toISOString().slice(0, 10);
    const frist = typeof v.frist === 'string' && v.frist.slice(0, 10) > heute ? v.frist.slice(0, 10) : null;
    const worauf = String(v.wartetAuf ?? '').trim() || 'Rückmeldung der Gegenseite';
    v.warten = { worauf: worauf.slice(0, 500), termin: frist ?? plus14, seit: zeit, betrag: null, worte: [], quelle: 'cc' };
    v.wartetAuf = v.warten.worauf;
  }
}

/**
 * Welche Owner-Knöpfe sind beim aktuellen Status erlaubt? (Umbau Stufe 2, Schreiber 7/8: Das Dashboard zeigt einen
 * Statusknopf nur, wenn die Tabelle den Übergang für den Owner zulässt — eine Quelle für Knopf und Prüfung.)
 * Pflichtangaben (Termin, Bedingung) prüft das Formular; hier zählt nur die Tabellenzeile.
 */
export function erlaubteOwnerAktionen(status: Status): { wartet: boolean; ruhend: boolean; erledigt: boolean; aufwecken: boolean; freigeben: boolean } {
  const darf = (nach: Status) => UEBERGAENGE.some((u) => u.von === status && u.nach === nach && (u.akteure as string[]).includes('owner'));
  return { wartet: darf('wartet'), ruhend: darf('ruhend'), erledigt: darf('erledigt'), aufwecken: darf('offen'), freigeben: darf('freigegeben') };
}

/**
 * STUFE 2 = VERBINDLICH, Schreiber für Schreiber (Owner-Freigabe 14.12.2026 17:40 „1. wird programmiert …“).
 * Steht die Quelle eines Schreibers hier, wird ein Wechsel, den die Tabelle nicht erlaubt, ABGEWIESEN:
 * Der Status und seine Begleitfelder bleiben wie vorher, alle übrigen Änderungen des Schreibers gelten.
 * Abgleich: Quelle gleich oder mit „:“ bzw. „.“ dahinter (akte.ereignis:wartet, rueckmeldung.report-ok). Reihenfolge laut Plan 14 → 9 → 1–6 → 10–13 → 7/8 → 15.
 */
export const VERBINDLICH: string[] = [
  'zahlungsabgleich.anwenden',   // 14: Zahlungsabgleich, Buchung nachziehen, Schlussregel, Bewegung zuordnen, Aktenprüfung, Kalender
  'rueckmeldung',                // 9: cc-Report (report, wartet, entwurf, report-ok)
  'lauf',                        // 1–6: Stundenlauf (neue Post: anlegen, wecken, wiederöffnen; nachholen)
  'gesendet',                    // 10: eigene Antwort gesendet → wartet (mit Termin)
  'warten.wecken',               // 11: Erwartetes eingetroffen / Termin erreicht
  'warten.lastschrift',          // 12: angekündigte Lastschrift → wartet
  'ruhen.wecken',                // 13: Bedingung erfüllt / Wiedervorlage
  'akte.ereignis',               // 7: Owner/cc im Dashboard (erledigt, ruhend, wartet, aufwecken)
  'akte.freigeben',              // 8: Owner-Freigabe → freigegeben
  'sekretariat-korrektur',       // 15: Korrekturskript (Owner/cc), Pflichtangaben gelten auch hier
  'altbestand',                  // Stufe 4: Owner-Entscheidung zum Altbestand ohne Ausgang
  'vorgaenge-bereinigen',        // Nachtrag 15.12.2026: Bereinigungsskript (cc auf Owner-Auftrag), lief vorher nur beobachtet
];
export function istVerbindlich(quelle: string): boolean {
  return VERBINDLICH.some((p) => quelle === p || quelle.startsWith(`${p}:`) || quelle.startsWith(`${p}.`));
}

/** Felder, die zum Status gehören: Bei einer Abweisung bleiben sie wie vorher. */
/** Wartedaten entfernen, wenn ein Vorgang „wartet“ verlässt (rein, getestet). */
export function raeumeWartedaten(v: Partial<Vorgang>, von: VonStatus, nach: Status): void {
  if (von !== 'wartet' || nach === 'wartet') return;
  delete (v as any).warten;
  delete (v as any).wartetAuf;
}

export const STATUS_FELDER = ['status', 'wartetAuf', 'warten', 'ruhen', 'geweckt', 'eigeneAntwort'] as const;
export function stelleStatusWiederHer(v: Vorgang, alt: Partial<Vorgang>): void {
  for (const f of STATUS_FELDER) {
    if ((alt as any)[f] === undefined) delete (v as any)[f];
    else (v as any)[f] = structuredClone((alt as any)[f]);
  }
}

/**
 * Prüfung im Betrieb: Tabelle + jüngstes Owner-Ereignis (Vorrang). Ein Lesefehler beim Owner-Ereignis
 * macht die Prüfung nicht unmöglich — dann gilt nur die reine Tabelle.
 */
export async function pruefeImBetrieb(c: Abfrage, p: {
  kennung: string; von: VonStatus; nach: Status; akteur: Akteur; v?: Partial<Vorgang> | null; jetzt?: string; inTransaktion?: boolean;
  /** streng: Lesefehler weiterwerfen (Beobachtung → null); sonst reine Tabelle als Rückfall (verbindliche Prüfung). */
  streng?: boolean;
}): Promise<Pruefung> {
  const jetzt = p.jetzt ?? new Date().toISOString();
  let ownerZuletzt: string | null = null;
  try {
    if (p.inTransaktion) await c.query('SAVEPOINT uebergang_vorrang');
    const { rows } = await c.query(
      `SELECT max(zeit) AS z FROM sek_ereignisse WHERE vorgang = $1 AND kanal IN ('dashboard','telegram') AND zeit > $2::timestamptz - interval '24 hours'`,
      [p.kennung, jetzt]);
    ownerZuletzt = rows[0]?.z ? new Date(rows[0].z).toISOString() : null;
    if (p.inTransaktion) await c.query('RELEASE SAVEPOINT uebergang_vorrang');
  } catch (err: any) {
    if (p.inTransaktion) await c.query('ROLLBACK TO SAVEPOINT uebergang_vorrang').catch(() => {});
    if (p.streng) throw err;
    console.error(`[sekretariat] Vorrang ${p.kennung} nicht lesbar: ${String(err?.message ?? err).slice(0, 160)}`);
  }
  return pruefeUebergang({ von: p.von, nach: p.nach, akteur: p.akteur, v: p.v, jetzt, ownerZuletzt });
}

export type Modus = 'beobachtung' | 'verbindlich' | 'abgewiesen';

/** Ergebnis als Vermerk (Akteur `uebergaenge`) festhalten. Wirft nie; in einer Transaktion im SAVEPOINT. */
export async function protokolliereUebergang(c: Abfrage, p: {
  kennung: string; von: VonStatus; nach: Status; akteur: Akteur; quelle: string; jetzt?: string; inTransaktion?: boolean;
}, r: Pruefung, modus: Modus): Promise<void> {
  const jetzt = p.jetzt ?? new Date().toISOString();
  const text = modus === 'abgewiesen'
    ? `${p.von} → ${p.nach} (${p.akteur}) – abgewiesen: ${r.verstoesse.join('; ')}`
    : `${p.von} → ${p.nach} (${p.akteur})${r.erlaubt ? '' : ` – Regelverstoß: ${r.verstoesse.join('; ')}`}`;
  try {
    if (p.inTransaktion) await c.query('SAVEPOINT uebergang_protokoll');
    try {
      await c.query(
        `INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,'vermerk','system','uebergaenge',$2,$3::jsonb,$4)`,
        [p.kennung, text, JSON.stringify({ von: p.von, nach: p.nach, akteur: p.akteur, quelle: p.quelle, erlaubt: r.erlaubt, verstoesse: r.verstoesse, modus }), jetzt]);
      if (p.inTransaktion) await c.query('RELEASE SAVEPOINT uebergang_protokoll');
    } catch (err) {
      if (p.inTransaktion) await c.query('ROLLBACK TO SAVEPOINT uebergang_protokoll').catch(() => {});
      throw err;
    }
  } catch (err: any) {
    console.error(`[sekretariat] Übergangsprotokoll ${p.kennung} ${p.von}→${p.nach}: ${String(err?.message ?? err).slice(0, 160)}`);
  }
}

/**
 * Für die Speicherschicht: VOR dem Schreiben prüfen (bei verbindlicher Quelle und Verstoß: abweisen),
 * NACH dem Schreiben `protokolliere()` aufrufen — das Protokoll verweist auf die Vorgangszeile, die bei
 * einer Neuanlage erst danach existiert.
 */
export async function pruefeVorSchreiben(c: Abfrage, p: {
  kennung: string; von: VonStatus; nach: Status; akteur: Akteur; quelle: string; v?: Partial<Vorgang> | null; jetzt?: string; inTransaktion?: boolean;
}): Promise<{ pruefung: Pruefung; abgewiesen: boolean; protokolliere: (o?: { nachRollback?: boolean }) => Promise<void> } | null> {
  if (p.von === p.nach) return null;
  const r = await pruefeImBetrieb(c, p);
  const verbindlich = istVerbindlich(p.quelle);
  const abgewiesen = !r.erlaubt && verbindlich;
  /* Fix c (Owner-Freigabe 15.12.2026 „ja, ausrollen.“): Wer „wartet“ verlässt, verliert die Wartedaten — hier, weil
     jeder Schreiber vor dem Schreiben durchkommt. Befund L19 W2 Rettenbacher: offen, aber `warten` stand noch da, der
     Dialog „Wartet…“ war mit der alten Bedingung vorbelegt. Bei Abweisung stellt der Aufrufer den Status her
     (stelleStatusWiederHer) oder verwirft das Objekt (ROLLBACK). */
  if (!abgewiesen && p.v) raeumeWartedaten(p.v, p.von, p.nach);
  return { pruefung: r, abgewiesen,
    /* nachRollback: der Aufrufer hat seine Transaktion schon zurückgerollt (Abweisung mit 409) — dann ohne SAVEPOINT. */
    protokolliere: (o) => protokolliereUebergang(c, o?.nachRollback ? { ...p, inTransaktion: false } : p, r,
      abgewiesen ? 'abgewiesen' : verbindlich ? 'verbindlich' : 'beobachtung') };
}

/**
 * Beobachtungsmodus (Stufe 1) für Aufrufer, die den Wechsel schon geschrieben haben. Ändert nichts, wirft nie.
 */
export async function beobachteUebergang(c: Abfrage, p: {
  kennung: string; von: VonStatus; nach: Status; akteur: Akteur; quelle: string; v?: Partial<Vorgang> | null; jetzt?: string; inTransaktion?: boolean;
}): Promise<Pruefung | null> {
  if (p.von === p.nach) return null;
  try {
    const r = await pruefeImBetrieb(c, { ...p, streng: true });
    await protokolliereUebergang(c, p, r, 'beobachtung');
    return r;
  } catch (err: any) {
    console.error(`[sekretariat] Übergangsbeobachtung ${p.kennung} ${p.von}→${p.nach}: ${String(err?.message ?? err).slice(0, 160)}`);
    return null;
  }
}

/** Handbuch-Schaubild aus der Tabelle (Doku-Gate: Test vergleicht mit docs/SYSTEMHANDBUCH.md). */
export function uebergaengeMermaid(): string {
  const name = (s: VonStatus) => (s === 'neu' ? '[*]' : s);
  const zeilen = UEBERGAENGE.map((u) => `  ${name(u.von)} --> ${u.nach}: ${u.akteure.join(', ')}`);
  return ['```mermaid', 'stateDiagram-v2', ...zeilen, '```'].join('\n');
}
