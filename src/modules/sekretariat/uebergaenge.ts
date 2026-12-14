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

  { von: 'freigegeben', nach: 'offen', akteure: ['cc', 'owner'], anlass: 'Report da (Ergebnis prüfen) oder fehlgeschlagen' },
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

  { von: 'erledigt', nach: 'offen', akteure: ['owner', 'stundenlauf'], anlass: 'neue relevante Post (wiedereröffnet) oder wieder geöffnet' },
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
 * Beobachtungsmodus (Stufe 1): Wechsel prüfen und als Vermerk mit Akteur `uebergaenge` festhalten.
 * Ändert den Vorgang nicht, wirft nie. Mit einem Client in offener Transaktion läuft alles in einem
 * SAVEPOINT — scheitert das Vermerken, bleibt die eigentliche Änderung unberührt.
 */
export async function beobachteUebergang(c: Abfrage, p: {
  kennung: string; von: VonStatus; nach: Status; akteur: Akteur; quelle: string; v?: Partial<Vorgang> | null; jetzt?: string; inTransaktion?: boolean;
}): Promise<Pruefung | null> {
  if (p.von === p.nach) return null;
  const jetzt = p.jetzt ?? new Date().toISOString();
  try {
    if (p.inTransaktion) await c.query('SAVEPOINT uebergang_beobachtung');
    try {
      const { rows } = await c.query(
        `SELECT max(zeit) AS z FROM sek_ereignisse WHERE vorgang = $1 AND kanal IN ('dashboard','telegram') AND zeit > $2::timestamptz - interval '24 hours'`,
        [p.kennung, jetzt]);
      const ownerZuletzt = rows[0]?.z ? new Date(rows[0].z).toISOString() : null;
      const r = pruefeUebergang({ von: p.von, nach: p.nach, akteur: p.akteur, v: p.v, jetzt, ownerZuletzt });
      await c.query(
        `INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,'vermerk','system','uebergaenge',$2,$3::jsonb,$4)`,
        [p.kennung, `${p.von} → ${p.nach} (${p.akteur})${r.erlaubt ? '' : ` – Regelverstoß: ${r.verstoesse.join('; ')}`}`,
          JSON.stringify({ von: p.von, nach: p.nach, akteur: p.akteur, quelle: p.quelle, erlaubt: r.erlaubt, verstoesse: r.verstoesse, modus: 'beobachtung' }), jetzt]);
      if (p.inTransaktion) await c.query('RELEASE SAVEPOINT uebergang_beobachtung');
      return r;
    } catch (err) {
      if (p.inTransaktion) await c.query('ROLLBACK TO SAVEPOINT uebergang_beobachtung').catch(() => {});
      throw err;
    }
  } catch (err: any) {
    /* Beobachtung darf den Betrieb nie stören. Sichtbar bleibt der Fehler im Log des Aufrufers. */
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
