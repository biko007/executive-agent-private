/**
 * sekretariat/lauf — Verstehen und Verknüpfen (Spec v1, Stufe 1 des Baus).
 *
 * Je Neuheit: Vorfilter (nur Offensichtliches, Gesundheit immer raus) →
 * zweites Netz (deterministisch) → KI-Bewertung mit Kontext → Vorgang
 * (Thread-IDs hart, sonst KI-Zuordnung oder neu) → Vorschlag. Was nicht
 * relevant ist, landet mit Begründung in der Nicht-relevant-Ablage.
 *
 * Speicher bis zur Migration (Tabellen `vorgaenge`, `vorgang_elemente`, Rote
 * Zone, wartet auf /arm): Dateien unter artifacts/personal/sekretariat/.
 *   elemente.json        Kennung → Element mit Statuskette und Bewertung
 *   vorgaenge.json       Vorgänge mit Elementen
 *   nicht-relevant.jsonl Ablage mit Begründung und Beleg
 *   kosten.jsonl         Tokens und geschätzte Kosten je Lauf
 *   laeufe.jsonl         Zähler je Stufe und Lauf (Statuskette)
 */

import { beendeWarten } from './warten.js';
import { istWiedervorlage, postWecktWiedervorlage } from './ruhen.js';
import { anschaffungAusBestellung, alsAnschaffung, type Anschaffung } from './anschaffung.js';
import { kandidatenNachNummer, vorgangPerNummer } from './nummern.js';
import { kandidatenNachGegenueber } from './kandidaten.js';
import { vorgangPerAnhang, betreffKern } from './gesendet.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ladeJson } from '../neuheiten/bericht.js';
import { vorfilter, zweitesNetz, type Element, type NetzTreffer } from './element.js';
import { bewerteMitKi, kostenUsd, SEK_MODELL, type Kontext, type KiClient } from './ki.js';
import { VORSCHLAG_TEXT, type Bewertung, type Vorschlag } from './schema.js';
import { vergibKurz } from './kurz.js';
import { ladeStand, sichereStand, type Stand } from './speicher.js';
import { bestimmeAbsender, persoenlicheNamen, type Absender } from '../absender/index.js';
import type { Regelwerk } from '../mail-register/relevanz.js';
import type { DokRegeln } from '../doc-register/relevanz.js';
import { findeEigeneAblage, type EigeneAblage } from '../doc-register/eigene-ablage.js';
import { eigenesArtefakt } from './eigene-artefakte.js';
import { vertragImText, vorgangZumVertrag, kurzMerkmal, titelMitObjekt, strasseVon, kurzMitObjekt, type VertragObjekt } from './vertrag-objekt.js';

export type Status = 'erfasst' | 'abgelegt' | 'wartet' | 'fehler' | 'vorschlag' | 'netz';

export interface ElementStand {
  kennung: string;
  typ: Element['typ'];
  quelle: string;
  datum: string;
  titel: string;
  von: string;
  messageId?: string;
  threadIds?: string[];
  status: Status;
  /** Zeitpunkte der Statuskette. */
  kette: Partial<Record<Status, string>>;
  vorfilter?: string;
  netz: NetzTreffer[];
  bewertung?: Bewertung;
  vorgang?: string;
  /** Ein Satz Begründung — Pflicht für jede Entscheidung (Spec, Sicherstellen 5). */
  begruendung: string;
  /** Mail-Kennung bzw. Dateipfad. */
  beleg: string;
  fehler?: string;
  /** KI-Versuche bisher (Obergrenze 3, dann Einzelmeldung). */
  versuche?: number;
  /** Solange nicht fertig bewertet: das Element selbst, damit ein späterer Lauf es bewerten kann. */
  wartend?: Element;
  /** Eigene Mail aus Gesendete Elemente (gesendet.ts, Owner 03.12.2026); sonst eingegangen. */
  richtung?: 'gesendet';
  /** Eigene Mail: Dateinamen der Anhänge ohne eingebettete Bilder (Owner 14.12.2026) — für die Anhang-Regel. */
  anhaenge?: string[];
}

export interface Vorgang {
  kennung: string;
  /** Sprechende Kurzbezeichnung (kurz.ts), stabil ab Anlage; fehlt nur bei alten, erledigten Vorgängen. */
  kurz?: string;
  /** Frühere Kurznamen nach einem Objektwechsel (einzelpruefung.ts) — Suchalias, z. B. „Freigabe Vorgang ZZ5-…“. */
  kurzFrueher?: string[];
  /** Merker: Vorgang im nächsten Stundenlauf einzeln prüfen (Owner-Objektwechsel oder -Kommentar, Owner 14.12.2026). */
  einzelpruefung?: import('./einzelpruefung.js').Einzelpruefung;
  /** Owner 16.12.2026: Text des nächsten Schritts, den zuletzt nur ein Owner-Kommentar (Einzelprüfung) umformuliert hat. */
  kommentarSchritt?: string;
  titel: string;
  objekt: string | null;
  /**
   * Gesellschaft/Owner ohne Objekt (z. B. „bikolino“; Owner 01.12.2026). Gesetzt nur per
   * Korrektur: Dann bleibt `objekt` leer und wird nicht mehr automatisch gefüllt —
   * die Objektzuordnung entscheidet die Buchhaltung.
   */
  mandant?: string;
  /** `wartet`: auf den Owner (z. B. Termin), Grund in `wartetAuf`; `erledigt`: Verweis in `verweis`. */
  /**
   * `ruhend` (Owner-Entscheidung 5, 03.12.2026): ohne Frist und über 30 Tage
   * unverändert — nicht mehr in „Für Sie“, aber jederzeit aufrufbar; neue Post
   * zum Vorgang weckt ihn (verarbeite).
   */
  status: 'offen' | 'wartet' | 'ruhend' | 'freigegeben' | 'erledigt' | 'abgelegt';
  /**
   * Altbestand (Umbau Stufe 2, 14.12.2026): ein Wecken, das die 24-h-Owner-Sperre abgewiesen hatte. Die Sperre ist
   * seit 15.12.2026 entfernt (Owner: „Ein neuer Fakt ist ein neuer Fakt und weckt immer.“); neue Merker entstehen
   * nicht mehr, vorhandene holt `zurueckgestellt.ts` sofort nach.
   */
  zurueckgestellt?: { nach: 'offen'; zeit: string; quelle: string; akteur: string; grund: string };
  /** Neue Post während eines laufenden cc-Auftrags (Stufe 2: öffnet den Vorgang nicht mehr, steht am Auftrag). */
  waehrendAuftrag?: Array<{ zeit: string; element: string; titel: string }>;
  /** Zuletzt durch neue Post wieder geöffnet (Owner 03.12.2026). */
  wiedereroeffnet?: { zeit: string; element: string; vorherVerweis: string | null };
  wartetAuf?: string;
  /** Ruhen mit Bedingung und Wiedervorlage (ruhen.ts, Owner 10.12.2026 Punkt 1); fehlt bei altem Bestand. */
  ruhen?: import('./ruhen.js').RuhenBedingung;
  /** Zuletzt durch Bedingung oder Wiedervorlage aus „ruhend“ geholt (ruhen.ts). */
  geweckt?: { zeit: string; grund: string; bedingung: string | null };
  /**
   * Abschlussvermerk (Gedächtnis, Owner 03.12.2026): zwei bis drei Sätze — was war, Ergebnis,
   * Kosten, Folgetermin. Von der KI beim Erledigen erzeugt (`abschluss.ts`), vom Owner änderbar.
   * `stand` = `aktualisiert` beim Erzeugen: Ändert sich der Vorgang danach, wird neu erzeugt
   * (außer der Owner hat den Text geschrieben).
   */
  abschluss?: { text: string; zeit: string; quelle: 'ki' | 'owner'; stand: string };
  /**
   * Belegautomatik (Owner-Plan 07.12.2026, `belegautomatik.ts`): Stand der automatischen Buchung
   * einer Objektrechnung. `gebucht`: gebucht (und abgelegt, soweit möglich); `offen`: nicht eindeutig,
   * `text` nennt den Grund; `zurueckgenommen`: vom Owner zurückgenommen — die Automatik bucht nicht erneut.
   */
  buchung?: { status: 'gebucht' | 'offen' | 'zurueckgenommen'; text: string; zeit: string; buchungId?: number; betrag?: number; kostenart?: string; ablage?: string;
    /** Kostenart von der KI bestimmt bzw. (bei offen) von der KI geprüft; `pruefen`: KI unsicher. */
    ki?: boolean; pruefen?: boolean;
    /** Zeitpunkt, zu dem der Vorgang die Buchung übernommen hat (zahlungsabgleich.ts, buchungenNachziehen). */
    nachgezogen?: string;
    /** Herkunft: fehlt = Belegautomatik; `bikosoc` = in bikosoc gebucht, vom Vorgang erkannt (rueckkanaele.ts, 09.12.2026). */
    quelle?: 'bikosoc';
    /** Variante A (Stufe 7): bestätigbarer Buchungsvorschlag (belegautomatik.ts alsVorschlag/vorschlagBuchen). */
    vorschlag?: { element: string; objekt: string; buchung: unknown; bankvorschlag?: number };
    /** Owner hat den Vorschlag bestätigt (Zeit) — zählt für die Schlussregel als Owner-Entscheidung. */
    bestaetigt?: string };
  /** Owner hat selbst geantwortet (gesendet.ts); Vorgang wartet auf die Gegenseite. */
  eigeneAntwort?: { zeit: string; element: string; postfach: string; vorherSchritt: string };
  /** „wartet“ mit Termin (warten.ts, Owner 11.12.2026): worauf, bis wann; fehlt beim alten Bestand „wartet“. */
  warten?: import('./warten.js').WartenBedingung;
  /** Angekündigte Zahlung einmal je Zahlungsplan auf „wartet“ gesetzt (warten.ts lastschriftenWarten, 14.12.2026). */
  lastschriftWarten?: { hash: string; zeit: string };
  /** Bestellung ab 500 € (anschaffung.ts, Owner 15.12.2026): Betrag, Händler, Nummer; `wartenGesetzt`, sobald „wartet“. */
  anschaffung?: Anschaffung;
  verweis?: string;
  erstellt: string;
  aktualisiert: string;
  /** Nächste Frist in der Zukunft; liegt keine mehr vor, steht die letzte vergangene in `fristAbgelaufen`. */
  frist: string | null;
  fristAbgelaufen?: string | null;
  /** Von Owner/cc gesetzte Fristen (Korrektur, Fristabgleich); offene zählen für `frist` mit. */
  fristen?: Array<{ termin: string; erledigt?: string }>;
  vorschlag: Vorschlag;
  naechsterSchritt: string;
  /** Eine Zeile für den Owner (09.12.2026); fehlt sie, zeigt das Dashboard den nächsten Schritt. */
  kurzfassung?: string | null;
  /** Zugeordneter Bankumsatz (zahlungsabgleich.ts, 09.12.2026). */
  zahlung?: { umsatz: number; datum: string; betrag: number; gegenueber: string; konto: string; gesehen: string; zuordnung?: 'betrag' | 'nummer' | 'owner'; sammel?: number; teil?: boolean };
  /** Beinahe-Treffer (Baustein 3, 13.12.2026): ≥ 3 von 4 Merkmalen, wartet auf Ja/Nein des Owners. */
  /** Stufe 6: Teilzahlungen (Rechnungsnummer im Zweck, weniger als der Betrag); Summe erreicht → `zahlung`. */
  teilzahlungen?: Array<{ umsatz: number; datum: string; betrag: number; gegenueber: string; konto: string; gesehen: string }>;
  /** Stufe 6: zurückgenommene Zahlungen (Rücklastschrift); die Umsätze bleiben vergeben. */
  zahlungZurueck?: Array<{ umsatz: number; datum: string; betrag: number; gegenueber: string; konto: string; ruecklastschrift: number; zeit: string }>;
  zahlungVorschlag?: { umsatz: number; datum: string; betrag: number; gegenueber: string; konto: string; merkmale: string[]; gesehen: string };
  /** Vom Owner abgelehnte Vorschläge (Umsatz-IDs) — werden nicht wieder vorgeschlagen. */
  zahlungAbgelehnt?: number[];
  /** Gelesene Zahlungsangabe für den Zahlungslauf (zahlungslauf.ts, Owner 09.12.2026); `hash` = Stand des Schritts. */
  zahlungsplan?: import('./zahlungslauf.js').Zahlungsplan;
  /** Im Kalender gefundener Termin zu „Termin eintragen“ (rueckkanaele.ts, 09.12.2026); `anzeige` „20.12.2026 19:30“. */
  termin?: { id: string; datum: string; anzeige: string; betreff: string; gesehen: string };
  begruendung: string;
  elemente: string[];
  /** Absender eines Entwurfs (Owner 28.11.2026): A Jürgen Bickel, B Hans Dampf (`modules/absender`). */
  absender?: Absender;
  absenderGrund?: string;
  /** Umstufung durch den Owner (Korrektur `aenderung.absender`) — bleibt über alle Läufe. */
  absenderOwner?: Absender;
}

interface Speicher {
  elemente: Record<string, ElementStand>;
  vorgaenge: Vorgang[];
}

export interface SekretariatDeps {
  zustand: string;
  regeln: Regelwerk;
  dokRegeln: DokRegeln;
  ki: KiClient;
  /** Kontext ohne die offenen Vorgänge — die ergänzt der Lauf. */
  kontext: Omit<Kontext, 'vorgaenge'>;
  /** Deckel: KI-Bewertungen je Stunde (Spec 60). `null` = ohne Deckel (Nachlauf). */
  deckelProStunde: number | null;
  /**
   * Kostendeckel je Lauf in $ (Vorlauf-Suche vor dem Briefing, Vorschlag 4a,
   * Vorgabe 1,50 $). Ist er erreicht, bleibt der Rest „wartet" — wie beim
   * Aufrufdeckel, ohne einen Fehlversuch zu zählen. Fehlt er: kein Deckel.
   */
  kostenDeckelUsd?: number;
  jetzt?: Date;
  probe?: boolean;
  bankVersicherer?: RegExp;
  log?: (m: string) => void;
  /**
   * Inhalt der PDF-Anhänge einer Mail — wird VOR der Bewertung an den Mailtext gehängt (Owner 07.12.2026:
   * „wir müssen immer die PDF-Anhänge lesen, das geht nie ohne“). Im Stundenlauf `pdfAnhaengeText`.
   */
  anhangLesen?: (e: Element) => Promise<string>;
  /**
   * Vermerke eigener Ablagen (doc-register/eigene-ablage.ts, Owner 10.12.2026). Ein Dokument, das
   * cc oder die Belegautomatik selbst abgelegt hat, ist keine neue Post: keine KI, kein neuer
   * Vorgang, kein Wiederöffnen — nur Zuordnung zum vermerkten Vorgang.
   */
  eigeneAblagen?: EigeneAblage[];
  /** Punkt 5 (Owner 10.12.2026): Dateinamen aus cc-Reports der letzten 14 Tage (eigene-artefakte.ts). */
  berichtsDateien?: Map<string, string>;
  /**
   * Verträge mit Objekt (vertrag-objekt.ts, Owner 14.12.2026 „a und b“): Ein Vertragsmerkmal im Beleg bestimmt das
   * Objekt vor der KI (Leistungsort statt Postanschrift). Fehlt die Liste, entscheidet wie bisher die KI.
   */
  vertraege?: VertragObjekt[];
  /** Vermerk am Vorgang schreiben (Stundenlauf: sek_ereignisse); ohne: nur Log. */
  vermerk?: (vorgang: string, text: string) => Promise<void>;
}

export interface Zaehler {
  erfasst: number;
  vorgefiltert: number;
  bewertet: number;
  abgelegtKi: number;
  vorschlag: number;
  netzEinzeln: number;
  wartet: number;
  fehler: number;
}

export interface LaufErgebnis {
  zaehler: Zaehler;
  /** Vorgänge, die in diesem Lauf neu entstanden oder ein Element bekamen. */
  vorgaenge: Vorgang[];
  /** Netz-Treffer ohne Vorgang (KI: nicht relevant) — immer melden. */
  einzeln: ElementStand[];
  tokensEin: number;
  tokensAus: number;
  /** Davon aus dem Prompt-Cache gelesen (in `tokensEin` enthalten). */
  cacheLesen?: number;
  cacheSchreiben?: number;
  kostenUsd: number;
  /** Lücke in der Statuskette oder KI-Fehler → Alarm. */
  alarm: string[];
  /** true, wenn der Kostendeckel dieses Laufs griff (`kostenDeckelUsd`). */
  kostendeckel?: boolean;
  elemente: ElementStand[];
}

const P = (z: string) => ({
  elemente: path.join(z, 'elemente.json'),
  vorgaenge: path.join(z, 'vorgaenge.json'),
  nichtRelevant: path.join(z, 'nicht-relevant.jsonl'),
  kosten: path.join(z, 'kosten.jsonl'),
  laeufe: path.join(z, 'laeufe.jsonl'),
});

/**
 * Nur lesend: liest das JSON-Abbild. Seit der Datenbank-Akte (03.12.2026)
 * schreibt speicher.ts die Dateien nach jedem Schreiben neu; wer ändern will,
 * nimmt ladeStand/sichereStand bzw. aendereVorgang aus speicher.ts.
 */
export function ladeSpeicher(zustand: string): Speicher {
  const p = P(zustand);
  return {
    elemente: ladeJson<Record<string, ElementStand>>(p.elemente, {}),
    vorgaenge: ladeJson<{ vorgaenge: Vorgang[] }>(p.vorgaenge, { vorgaenge: [] }).vorgaenge,
  };
}

/** Ist das Dokument die Datei, die der Vorgang selbst schon abgelegt hat (Ablagepfad oder Buchungstext nennt sie)? */
export function eigeneAblage(v: Pick<Vorgang, 'buchung'>, e: { typ: string; titel: string }): boolean {
  if (e.typ !== 'dokument' || !v.buchung || v.buchung.status !== 'gebucht' || e.titel.length < 12) return false;
  return `${v.buchung.ablage ?? ''} ${v.buchung.text ?? ''}`.includes(e.titel);
}

export function vorgangKennung(titel: string, erstellt: string): string {
  return 'v-' + crypto.createHash('sha1').update(`${titel}|${erstellt}`).digest('hex').slice(0, 8);
}

/** Vorgänge der letzten 90 Tage für den Prompt. */
/** Status, die noch eine Sache tragen — sie gehen in der KI-Liste vor erledigten. */
const LISTE_VORRANG = new Set(['offen', 'wartet', 'freigegeben', 'ruhend']);

export function vorgangsListe(s: Speicher, jetzt: Date): string[] {
  const grenze = new Date(jetzt.getTime() - 90 * 86_400_000).toISOString();
  /* Reihenfolge (Owner-Befund 14.12.2026, N24-Stromliefervertrag): Die KI liest höchstens 120 Zeilen (ki.ts).
     Bis dahin kam die Liste in Anlagereihenfolge, die älteste zuerst — seit 17.11.2026 (über 120 Einträge)
     waren alle jüngeren Vorgänge für die Zuordnung unsichtbar und neue Post wurde ein Doppel. Jetzt:
     offene, wartende, freigegebene und ruhende zuerst, darin der zuletzt bearbeitete oben. */
  const vorrang = (v: Vorgang) => (LISTE_VORRANG.has(v.status) ? 1 : 0);
  return s.vorgaenge.filter((v) => v.aktualisiert >= grenze && v.status !== 'abgelegt')
    .sort((a, b) => vorrang(b) - vorrang(a) || String(b.aktualisiert).localeCompare(String(a.aktualisiert)))
    .map((v) => {
    const el = v.elemente.slice(-4).map((k) => s.elemente[k]).filter(Boolean)
      .map((e) => `${e.datum.slice(0, 10)} ${e.typ === 'mail' ? 'Mail' : 'Dok'} „${e.titel.slice(0, 60)}"`).join('; ');
    return `${v.kennung} | ${v.kurz ?? '–'} | ${v.titel} | ${v.objekt ?? (v.mandant ? `Mandant ${v.mandant}` : '–')} | ${el}`;
  });
}

/** Kosten-/Deckelzählung: KI-Aufrufe in der letzten Stunde (aus kosten.jsonl). */
export function aufrufeLetzteStunde(zustand: string, jetzt: Date): number {
  try {
    const grenze = jetzt.getTime() - 3_600_000;
    /* Kaputte Zeilen einzeln überspringen — sonst wäre der Deckel offen. */
    return fs.readFileSync(P(zustand).kosten, 'utf-8').split('\n').filter(Boolean)
      .map((z) => { try { return JSON.parse(z); } catch { return null; } })
      .filter((k) => k && Date.parse(k.zeit) > grenze)
      .reduce((a, k) => a + (Number(k.aufrufe) || 0), 0);
  } catch { return 0; }
}

/**
 * Thread-Regel (hart): Verweist die Mail (In-Reply-To/References) auf die
 * Message-ID eines Elements, das schon in einem Vorgang steht, gehört sie
 * dazu.
 *
 * Geschwister (Owner „Freigabe Thread-Geschwister“, 15.12.2026): Zwei Mails, die
 * auf dieselbe Ursprungsmail verweisen, die selbst nie erfasst wurde (N24-Aufzug
 * 10.12.2026: „Fw:“ und „Re: Aufzug defekt“ von Bauser zur GMX-Mail der Mieterin),
 * gehören ebenfalls zusammen. Weil Ticketsysteme eine References-Kette über
 * verschiedene Anliegen weiterführen (Test „gemeinsame References-Kette … Ticketsysteme“),
 * zählt ein Geschwister nur mit demselben Betreff ohne Re/AW/Fw-Präfixe; außerdem
 * müssen (1) alle solchen Geschwister in genau einem Vorgang stehen und (2) das
 * jüngste davon höchstens GESCHWISTER_TAGE zurückliegen. Sonst entscheidet die KI.
 */
export const GESCHWISTER_TAGE = 60;
export function vorgangPerThread(e: Element, s: Speicher): string | null {
  const norm = (x: string) => x.trim().toLowerCase();
  const ids = new Set((e.threadIds ?? []).map(norm).filter(Boolean));
  if (!ids.size) return null;
  const alle = Object.values(s.elemente);
  const treffer = alle
    .filter((st) => st.vorgang && st.messageId && ids.has(norm(st.messageId)))
    .sort((a, b) => b.datum.localeCompare(a.datum));
  if (treffer[0]?.vorgang) return treffer[0].vorgang;
  return vorgangPerGeschwister(e, alle, ids);
}

function vorgangPerGeschwister(e: Element, alle: ElementStand[], ids: Set<string>): string | null {
  const eigene = e.messageId ? e.messageId.trim().toLowerCase() : null;
  const kern = betreffKern(e.titel);
  if (!kern) return null;
  const geschwister = alle.filter((st) => st.vorgang && st.kennung !== e.kennung && betreffKern(st.titel) === kern
    && (!eigene || !st.messageId || st.messageId.trim().toLowerCase() !== eigene)
    && (st.threadIds ?? []).some((t) => ids.has(t.trim().toLowerCase())));
  if (!geschwister.length) return null;
  const vorgaenge = new Set(geschwister.map((st) => st.vorgang));
  if (vorgaenge.size !== 1) return null;
  const juengstes = geschwister.map((st) => Date.parse(st.datum)).filter(Number.isFinite).sort((a, b) => b - a)[0];
  const neu = Date.parse(e.datum);
  if (Number.isFinite(juengstes) && Number.isFinite(neu) && Math.abs(neu - juengstes) > GESCHWISTER_TAGE * 86_400_000) return null;
  return geschwister[0].vorgang ?? null;
}

/**
 * Vorgangsfrist aus allen Elementen: die nächste Frist ab heute. Eine Frist
 * aus einem Dokument, die schon vorbei ist, ist keine Vorgangsfrist — sie wird
 * als „abgelaufen – prüfen" geführt (Chat-Review 27.10.2026: 31.12.2024,
 * 24.09.2025 standen als Frist).
 */
export function vorgangsFrist(elemente: Array<ElementStand | undefined>, jetztIso: string,
  eigene: Vorgang['fristen'] = []): { frist: string | null; fristAbgelaufen: string | null } {
  const heute = jetztIso.slice(0, 10);
  /* Offene Owner-/cc-Fristen zählen mit: ein neues Element darf sie nicht verdrängen (v-02785f44, 10.11.2026). */
  const offen = (Array.isArray(eigene) ? eigene : []).filter((f) => f && !f.erledigt).map((f) => f.termin?.slice(0, 10));
  const alle = [...elemente.flatMap((st) => st?.bewertung ? [st.bewertung.bis, ...st.bewertung.fakten.fristen.map((f) => f.datum)] : []), ...offen]
    .filter((x): x is string => !!x).sort();
  const kuenftig = alle.filter((d) => d >= heute);
  return { frist: kuenftig[0] ?? null, fristAbgelaufen: kuenftig.length ? null : alle[alle.length - 1] ?? null };
}

/** Zwischenstand sichern — nach jedem Element, damit ein Abbruch nichts verliert. */
async function sichere(d: SekretariatDeps, s: Stand): Promise<void> {
  if (d.probe) return;
  /* Datenbank-Akte (speicher.ts) oder, vor der Übernahme bzw. mit
     SEKRETARIAT_SPEICHER=json, die bisherigen Dateien. */
  const r = await sichereStand(d.zustand, s, { akteur: 'stundenlauf', quelle: 'lauf' });
  if (r.zusammengefuehrt.length) d.log?.(`[sekretariat] zusammengeführt mit Dashboard-Änderung: ${r.zusammengefuehrt.join(', ')}`);
}
function haenge(d: SekretariatDeps, datei: 'nichtRelevant' | 'kosten', zeile: unknown): void {
  if (d.probe) return;
  fs.mkdirSync(d.zustand, { recursive: true });
  fs.appendFileSync(P(d.zustand)[datei], JSON.stringify(zeile) + '\n');
}

const MAX_VERSUCHE = 3;

export async function verarbeite(neu: Element[], d: SekretariatDeps): Promise<LaufErgebnis> {
  const jetzt = d.jetzt ?? new Date();
  const zeit = jetzt.toISOString();
  const log = d.log ?? (() => {});
  const s = await ladeStand(d.zustand);
  const z: Zaehler = { erfasst: 0, vorgefiltert: 0, bewertet: 0, abgelegtKi: 0, vorschlag: 0, netzEinzeln: 0, wartet: 0, fehler: 0 };
  const ergebnis: LaufErgebnis = { zaehler: z, vorgaenge: [], einzeln: [], tokensEin: 0, tokensAus: 0, cacheLesen: 0, cacheSchreiben: 0, kostenUsd: 0, alarm: [], elemente: [] };
  const beruehrt = new Set<string>();
  /* Vertrag vor KI: je Element ein Vermerk, geschrieben nach dem Sichern (der Vorgang kann neu sein). */
  const vertragVermerke: Array<{ element: string; text: string; vorgang?: string }> = [];
  const laufKosten = () => kostenUsd(ergebnis.tokensEin, ergebnis.tokensAus, ergebnis.cacheLesen, ergebnis.cacheSchreiben);
  /* Vorgänge vom Laufbeginn bleiben im Prompt gleich (Cache); Geändertes kommt als kleiner Nachtrag. */
  const vorgaengeStart = vorgangsListe(s, jetzt);
  let aufrufe = 0;
  const schonAufrufe = d.deckelProStunde == null ? 0 : aufrufeLetzteStunde(d.zustand, jetzt);
  /* Mieter und andere persönliche Kontakte → Absender A (Owner 28.11.2026). */
  const persoenlich = persoenlicheNamen(d.kontext.kontakte ?? []);

  /* Offenes aus früheren Läufen (erfasst, wartet, fehler) kommt zuerst wieder
     dran; dann das Neue. Fertig Bewertetes wird nie zweimal angefasst. */
  const offen = Object.values(s.elemente).filter((x) => ['erfasst', 'wartet', 'fehler'].includes(x.status) && x.wartend)
    .map((x) => x.wartend!) as Element[];
  const liste = [...offen, ...neu.filter((e) => !s.elemente[e.kennung] || ['erfasst', 'wartet', 'fehler'].includes(s.elemente[e.kennung].status))]
    .filter((e, i, a) => a.findIndex((x) => x.kennung === e.kennung) === i)
    .map((e) => ({ ...e, titel: e.titel ?? '', datum: e.datum || zeit, text: e.text ?? '' }))
    .sort((a, b) => a.datum.localeCompare(b.datum));

  /* Erst alles als „erfasst" sichern — mit Inhalt. Bricht der Lauf danach ab,
     findet der nächste Lauf jede Neuheit wieder (Review 27.10.2026). */
  for (const e of liste) {
    const beleg = e.typ === 'mail' ? `${e.kennung} (${e.quelle})` : `${e.quelle}:${e.pfad ?? e.titel}`;
    s.elemente[e.kennung] ??= {
      kennung: e.kennung, typ: e.typ, quelle: e.quelle, datum: e.datum, titel: e.titel, von: e.von,
      messageId: e.messageId, threadIds: e.threadIds, status: 'erfasst', kette: { erfasst: zeit },
      netz: [], begruendung: '', beleg, wartend: e,
    };
    s.elemente[e.kennung].wartend = e;
  }
  await sichere(d, s);

  for (const e of liste) {
    z.erfasst++;
    const st = s.elemente[e.kennung];
    delete st.fehler;

    /* Eigene Ablage (Befund 09.12.2026: 49 eigene Belege als neue Post, 9 neue Vorgänge, 4 wieder
       geöffnet). Erkannt über Datei-ID oder Inhalts-Hash, nie über den Namen — SharePoint benennt im
       Monatsstapel nach dem Hochladen um. Gezählt als vorgefiltert, damit die Statuskette stimmt. */
    const eigenVermerk = e.typ === 'dokument' && d.eigeneAblagen?.length
      ? findeEigeneAblage(d.eigeneAblagen, { quelle: e.quelle, id: e.dateiId, hash: e.hash }) : null;
    if (eigenVermerk) {
      const v = eigenVermerk.vorgang ? s.vorgaenge.find((x) => x.kennung === eigenVermerk.vorgang) : undefined;
      if (v && !v.elemente.includes(e.kennung)) v.elemente.push(e.kennung);
      Object.assign(st, { status: 'abgelegt', vorfilter: 'eigene Ablage', vorgang: v?.kennung, wartend: undefined,
        begruendung: `Eigene Ablage (${eigenVermerk.durch}${eigenVermerk.anlass ? `, ${eigenVermerk.anlass}` : ''}) — keine neue Post`
          + (v ? `, zu ${v.kurz ?? v.kennung}` : '') });
      st.kette.abgelegt = zeit;
      z.vorgefiltert++;
      haenge(d, 'nichtRelevant', { zeit, kennung: e.kennung, titel: e.titel, von: e.von, grund: 'eigene Ablage', beleg: st.beleg });
      log(`[sekretariat] ${e.kennung} eigene Ablage${v ? ` → ${v.kennung}` : ''} (${eigenVermerk.durch})`);
      await sichere(d, s);
      continue;
    }

    /* Punkt 5 (Owner 10.12.2026): selbst erzeugte Artefakte ohne Vermerk (in cc-Report genannt, Auftrag mit QUELLE-Kopf)
       sind keine neue Post — kein neuer Vorgang, keine KI. */
    const artefakt = eigenesArtefakt(e, d.berichtsDateien ?? new Map());
    if (artefakt) {
      Object.assign(st, { status: 'abgelegt', vorfilter: 'eigenes Artefakt', begruendung: `Eigenes Artefakt: ${artefakt} — keine neue Post`, wartend: undefined });
      st.kette.abgelegt = zeit;
      z.vorgefiltert++;
      haenge(d, 'nichtRelevant', { zeit, kennung: e.kennung, titel: e.titel, von: e.von, grund: `eigenes Artefakt: ${artefakt}`, beleg: st.beleg });
      log(`[sekretariat] ${e.kennung} eigenes Artefakt (${artefakt.slice(0, 80)})`);
      await sichere(d, s);
      continue;
    }

    const vf = vorfilter(e, d.regeln, d.dokRegeln);
    if (vf) {
      Object.assign(st, { status: 'abgelegt', vorfilter: vf, begruendung: `Vorfilter: ${vf}`, wartend: undefined });
      st.kette.abgelegt = zeit;
      z.vorgefiltert++;
      haenge(d, 'nichtRelevant', { zeit, kennung: e.kennung, titel: e.titel, von: e.von, grund: `Vorfilter: ${vf}`, beleg: st.beleg });
      await sichere(d, s);
      continue;
    }
    st.netz = zweitesNetz(e, d.bankVersicherer);

    /* GMX Eltern, Spam und Papierkorb (Owner 08.12.2026): nur das zweite Netz, keine KI. Trifft es,
       wird die Mail als Einzelzeile gemeldet; sonst still abgelegt. */
    /* Seit 08.12.2026 für alle Postfächer. Ausnahme: Die Mail gehört über den Mailverlauf zu einem
       bekannten Vorgang (Antwort der Gegenseite im Spam) — dann normal bewerten. */
    if (e.typ === 'mail' && (e.ordner ?? '').includes('[Spam/Papierkorb]') && !gehoertZuVorgang(s, e)) {
      if (st.netz.length) {
        Object.assign(st, { status: 'netz', wartend: undefined,
          begruendung: `Netz (${e.quelle === 'gmx' ? 'GMX Eltern' : e.quelle}, ${e.ordner!.replace(' [Spam/Papierkorb]', '')}): ${st.netz.map((n) => n.grund).join(', ')}` });
        st.kette.netz = zeit;
        z.netzEinzeln++;
      } else {
        Object.assign(st, { status: 'abgelegt', vorfilter: 'Spam/Papierkorb', begruendung: 'Vorfilter: Spam/Papierkorb ohne Netz-Treffer', wartend: undefined });
        st.kette.abgelegt = zeit;
        z.vorgefiltert++;
        haenge(d, 'nichtRelevant', { zeit, kennung: e.kennung, titel: e.titel, von: e.von, grund: `Vorfilter: Spam/Papierkorb (${e.quelle})`, beleg: st.beleg });
      }
      await sichere(d, s);
      continue;
    }

    if (d.deckelProStunde != null && schonAufrufe + aufrufe >= d.deckelProStunde) {
      Object.assign(st, { status: 'wartet', begruendung: 'Deckel erreicht — nächster Lauf' });
      st.kette.wartet = zeit;
      z.wartet++;
      await sichere(d, s);
      continue;
    }

    if (d.kostenDeckelUsd != null && laufKosten() >= d.kostenDeckelUsd) {
      Object.assign(st, { status: 'wartet', begruendung: 'Kostendeckel des Laufs erreicht — nächster Lauf' });
      st.kette.wartet = zeit;
      z.wartet++;
      ergebnis.kostendeckel = true;
      await sichere(d, s);
      continue;
    }

    /* Thread-Regel VOR der Relevanz: eine Antwort im Thread gehört zum Vorgang,
       auch wenn das Modell sie für sich allein unwichtig findet. */
    const perThread = e.typ === 'mail' ? vorgangPerThread(e, s) : null;
    const kontext: Kontext = { ...d.kontext, vorgaenge: vorgaengeStart,
      vorgaengeNeu: vorgangsListe({ ...s, vorgaenge: s.vorgaenge.filter((v) => beruehrt.has(v.kennung)) }, jetzt) };
    /* PDF-Anhänge lesen, bevor bewertet wird: Lieferort, Betrag, Rechnungsnummer stehen oft nur dort.
       Ohne PDF im Anhangsnamen kein Abruf; ein Abruffehler wird in den Text geschrieben, nicht verschwiegen. */
    if (e.typ === 'mail' && d.anhangLesen && (e.anhaenge === undefined || e.anhaenge.some((n) => /\.pdf$/i.test(n)))) {
      try {
        const anhang = await d.anhangLesen(e);
        if (anhang) e.text = `${e.text ?? ''}\n\n${anhang}`;
      } catch (x: any) {
        e.text = `${e.text ?? ''}\n\n(PDF-Anhänge nicht lesbar: ${String(x?.message ?? x).slice(0, 80)})`;
      }
    }
    let antwort;
    try {
      antwort = await bewerteMitKi(e, kontext, d.ki, kandidatenNachNummer(e, s.vorgaenge, s.elemente),
        kandidatenNachGegenueber(e, s.vorgaenge, s.elemente as any, (d.kontext.objekte ?? []).map((o) => o.kuerzel)));
    } catch (x: any) {
      antwort = { bewertung: null, fehler: String(x?.message ?? x).slice(0, 200), tokensEin: 0, tokensAus: 0, aufrufe: 1 };
    }
    aufrufe += antwort.aufrufe;
    ergebnis.tokensEin += antwort.tokensEin;
    ergebnis.tokensAus += antwort.tokensAus;
    const lesen = (antwort as { cacheLesen?: number }).cacheLesen ?? 0;
    const schreiben = (antwort as { cacheSchreiben?: number }).cacheSchreiben ?? 0;
    ergebnis.cacheLesen! += lesen; ergebnis.cacheSchreiben! += schreiben;
    /* Laufzeit statt Wanduhr: dieselbe Uhr wie der Deckel in aufrufeLetzteStunde. */
    haenge(d, 'kosten', { zeit, kennung: e.kennung, aufrufe: antwort.aufrufe, tokensEin: antwort.tokensEin,
      tokensAus: antwort.tokensAus, cacheLesen: lesen, cacheSchreiben: schreiben,
      kostenUsd: kostenUsd(antwort.tokensEin, antwort.tokensAus, lesen, schreiben), modell: SEK_MODELL, deckel: d.deckelProStunde });

    if (!antwort.bewertung) {
      st.versuche = (st.versuche ?? 0) + 1;
      if (st.versuche >= MAX_VERSUCHE) {
        /* Nicht endlos wiederholen — aber auch nicht still verlieren: als
           Einzelmeldung mit dem Netz-Befund (Review 27.10.2026). */
        Object.assign(st, { status: 'netz', wartend: undefined, fehler: antwort.fehler ?? 'unbekannt',
          begruendung: `KI ${st.versuche}× nicht bewertbar${st.netz.length ? ` — Netz: ${st.netz.map((n) => n.grund).join(', ')}` : ''}` });
        st.kette.netz = zeit;
        z.netzEinzeln++;
        ergebnis.einzeln.push(st);
        ergebnis.alarm.push(`${e.kennung}: KI ${st.versuche}× fehlgeschlagen — als Einzelmeldung ausgegeben`);
      } else {
        Object.assign(st, { status: 'fehler', fehler: antwort.fehler ?? 'unbekannt', begruendung: 'KI-Bewertung fehlgeschlagen — nächster Lauf' });
        st.kette.fehler = zeit;
        z.fehler++;
      }
      await sichere(d, s);
      continue;
    }
    const b = antwort.bewertung;
    z.bewertet++;
    st.bewertung = b;
    st.begruendung = b.begruendung;
    /* Bestellung ab 500 € ist eine Anschaffung des Owners, nie „nicht relevant“ (Owner 15.12.2026, Befund Mac mini
       4.309 € aus Yahoo ohne Vorgang abgelegt). Deterministisch nach der KI; anschaffung.ts. */
    const anschaffung = perThread ? null : anschaffungAusBestellung(e, b, zeit);
    if (anschaffung) {
      alsAnschaffung(b, anschaffung);
      st.begruendung = b.begruendung;
      log(`[sekretariat] ${e.kennung}: Bestellung ${anschaffung.haendler} ${anschaffung.betrag} € als Anschaffung erfasst`);
    }

    if (!b.relevant && !st.netz.length && !perThread) {
      Object.assign(st, { status: 'abgelegt', wartend: undefined });
      st.kette.abgelegt = zeit;
      z.abgelegtKi++;
      haenge(d, 'nichtRelevant', { zeit, kennung: e.kennung, titel: e.titel, von: e.von, grund: `KI: ${b.begruendung}`, beleg: st.beleg });
      await sichere(d, s);
      continue;
    }
    if (!b.relevant && !perThread) {
      /* Zweites Netz schlägt an, die KI nicht: immer melden, als Einzelzeile. */
      Object.assign(st, { status: 'netz', wartend: undefined,
        begruendung: `Netz: ${st.netz.map((n) => n.grund).join(', ')} — KI: ${b.begruendung}` });
      st.kette.netz = zeit;
      /* Auch in die Nicht-relevant-Ablage, mit Netz-Vermerk (Chat-Review 27.10.2026). */
      haenge(d, 'nichtRelevant', { zeit, kennung: e.kennung, titel: e.titel, von: e.von, grund: `KI: ${b.begruendung}`,
        netz: st.netz.map((n) => n.grund), beleg: st.beleg });
      z.netzEinzeln++;
      ergebnis.einzeln.push(st);
      await sichere(d, s);
      continue;
    }

    /* Vertrag vor KI (Owner 14.12.2026 „a und b“, Punkt a3): Steht ein Vertragsmerkmal im Beleg, gilt das Objekt des
       Vertrags — die KI liest sonst die Postanschrift (Befund Telekom …0708: Zelterweg 5 → ZZ5 statt abc-raum). */
    const vt = d.vertraege?.length
      ? vertragImText([e.titel, e.pfad ?? '', (b.fakten?.nummern ?? []).join(' '), String(e.text ?? '').slice(0, 20_000)].join('\n'), d.vertraege)
      : null;
    if (vt && b.objekt !== vt.vertrag.objekt) {
      const kiObjekt = b.objekt;
      const alteStrasse = strasseVon(d.kontext.objekte?.find((o) => o.kuerzel === kiObjekt)?.adresse);
      b.objekt = vt.vertrag.objekt;
      b.vorgang = { ...b.vorgang, titel: titelMitObjekt(b.vorgang.titel, kiObjekt, vt.vertrag.objekt, alteStrasse),
        ...(b.vorgang.kurz ? { kurz: kurzMitObjekt(b.vorgang.kurz, kiObjekt, vt.vertrag.objekt) } : {}) };
      vertragVermerke.push({ element: e.kennung, text: `Objekt laut Vertrag ${vt.vertrag.titel} (${kurzMerkmal(vt.merkmal)}): ${vt.vertrag.objekt} statt ${kiObjekt ?? 'leer'} (KI)` });
    }
    /* Vorgang: Thread-ID hart, dann Rechnungsnummer hart (Owner 09.12.2026: dieselbe Rechnung ist derselbe
       Vorgang — Befund Maurer RE 26115817 als PDF-Scan und als Mail in zwei Vorgängen), sonst KI (nur
       bestehende Kennung), sonst gleicher Titel und Objekt, sonst neu. */
    const vStatus = new Map(s.vorgaenge.map((x) => [x.kennung, x.status] as const));
    const perNummer = perThread ? null : vorgangPerNummer({ titel: e.titel, nummern: b.fakten?.nummern },
      Object.values(s.elemente).map((x) => ({ vorgang: x.vorgang, titel: x.titel, nummern: x.bewertung?.fakten?.nummern, datum: x.datum })),
      (k) => vStatus.get(k));
    let perKi = b.vorgang.bestehend && s.vorgaenge.some((v) => v.kennung === b.vorgang.bestehend) ? b.vorgang.bestehend : null;
    /* Mit Vertrag: Ein KI-Vorgang mit anderem Objekt ist falsch; dann der offene Vorgang dieses Vertrags (oder neu). */
    if (vt) {
      const kiV = perKi ? s.vorgaenge.find((x) => x.kennung === perKi) : null;
      if (!kiV || (kiV.objekt ?? null) !== vt.vertrag.objekt) {
        const perVertrag = vorgangZumVertrag(vt.vertrag);
        perKi = perVertrag && s.vorgaenge.some((x) => x.kennung === perVertrag) ? perVertrag : null;
      }
    }
    const perTitel = s.vorgaenge.find((v) => v.titel.toLowerCase() === b.vorgang.titel.toLowerCase()
      && (v.objekt ?? '') === (b.objekt ?? ''))?.kennung ?? null;
    /* Anhang hart (Owner 14.12.2026, N24-Stromliefervertrag): Ein Dokument mit genau dem Dateinamen eines Anhangs
       einer eigenen gesendeten Mail (±48 h) gehört zu deren Vorgang — es ist dieselbe Datei. */
    const perAnhang = perThread ? null : vorgangPerAnhang(e, s.elemente);
    let v = s.vorgaenge.find((x) => x.kennung === (perThread ?? perAnhang ?? perNummer ?? perKi ?? perTitel));
    if (perAnhang && perAnhang !== perKi) d.log?.(`[sekretariat] ${e.kennung} über den Anhang einer eigenen Mail zu ${perAnhang}`);
    if (perNummer && !perThread && !perAnhang && perNummer !== perKi) d.log?.(`[sekretariat] ${e.kennung} über die Rechnungsnummer zu ${perNummer}`);
    if (!v) {
      v = { kennung: vorgangKennung(b.vorgang.titel, `${zeit}|${e.kennung}`),
        kurz: vergibKurz({ titel: b.vorgang.titel, objekt: b.objekt }, b.vorgang.kurz, s.vorgaenge), titel: b.vorgang.titel, objekt: b.objekt,
        status: 'offen', erstellt: zeit, aktualisiert: zeit, frist: null, vorschlag: b.vorschlag,
        naechsterSchritt: b.naechsterSchritt, kurzfassung: b.kurzfassung ?? null, begruendung: b.begruendung, elemente: [] };
      /* GMX Eltern (Owner 08.12.2026): Familienpost — Mandant „familie“, nie ein Objekt des Owners;
         der Mandant sperrt auch das spätere automatische Füllen des Objekts (unten). */
      if (e.quelle === 'gmx') { v.objekt = null; v.mandant = 'familie'; }
      s.vorgaenge.push(v);
    }
    if (!v.elemente.includes(e.kennung)) v.elemente.push(e.kennung);
    v.aktualisiert = zeit;
    /* Wiedervorlage (Owner 15.12.2026 22:40): Nur ein neuer Fakt weckt — relevante Post, keine eigene Ablage durch cc,
       kein Newsletter. Der Hinweis nennt den Fakt. */
    if (istWiedervorlage(v)) postWecktWiedervorlage(v, { titel: e.titel, datum: e.datum }, b.relevant && !eigeneAblage(v, e), zeit);
    /* Neue Post weckt einen ruhenden Vorgang (Owner-Entscheidung 5, 03.12.2026); die Bedingung ist damit erledigt (ruhen.ts). */
    else if (v.status === 'ruhend') {
      v.status = 'offen';
      if (v.ruhen) { v.geweckt = { zeit, grund: `Neue Post von ${e.von || 'unbekannt'} (${e.kennung})`, bedingung: v.ruhen.bedingung }; delete v.ruhen; }
    }
    /* Neue relevante Post öffnet auch einen erledigten Vorgang wieder (Owner 03.12.2026, z. B.
       Kündigungsbestätigung) — sonst läge sie still im erledigten Vorgang. Kenntnisnahmen landen
       über den Vorschlag f in „Kenntnis“. Der frühere Abschluss bleibt in `wiedereroeffnet` sichtbar. */
    /* Eigene Antwort erkannt (gesendet.ts) und jetzt meldet sich die Gegenseite: wieder offen. */
    if (v.status === 'wartet' && v.eigeneAntwort && b.relevant && e.datum >= v.eigeneAntwort.zeit) {
      v.status = 'offen'; delete v.eigeneAntwort; delete v.wartetAuf; delete v.warten;
    }
    /* Eigene Ablage ist keine neue Post (Befund 09.12.2026, N24 Rechnung 2026-0042): cc legte den Beleg in den
       Monatsstapel, das Dokumenten-Register meldete die Datei als neu, der erledigte Vorgang öffnete sich mit
       „Beleg ablegen“ wieder und der Owner bekam dieselbe Freigabe ein zweites Mal. */
    const eigen = eigeneAblage(v, e);
    /* Umbau Stufe 2 (Übergangstabelle, Plan 2b): Neue Post während eines laufenden cc-Auftrags öffnet den
       Vorgang NICHT mehr (bis 14.12.2026: Punkt 1 vom 10.12. → offen). Sie steht als neue Tatsache am Auftrag
       (`waehrendAuftrag`); der Report kommt an und setzt „Ergebnis prüfen“, der Ablauf ohne Report folgt in Stufe 4. */
    /* „wartet“ mit Termin (Owner 11.12.2026): Post zum Vorgang ist das erwartete Ereignis oder ändert die Lage → Ergebnis prüfen. */
    if (v.status === 'wartet' && v.warten && b.relevant && !eigen) beendeWarten(v, `Neue Post von ${e.von || 'unbekannt'} (${e.kennung})`, zeit, false);
    if (v.status === 'freigegeben' && b.relevant && !eigen) {
      const liste = v.waehrendAuftrag ?? [];
      if (!liste.some((x) => x.element === e.kennung)) liste.push({ zeit, element: e.kennung, titel: e.titel.slice(0, 120) });
      v.waehrendAuftrag = liste.slice(-20);
    }
    if (v.status === 'erledigt' && b.relevant && !eigen) {
      v.wiedereroeffnet = { zeit, element: e.kennung, vorherVerweis: v.verweis ?? null };
      v.status = 'offen';
    }
    /* Das jüngste relevante Element bestimmt den nächsten Schritt; die früheste Frist gilt. */
    const juengstes = v.elemente.map((k) => s.elemente[k]?.datum ?? '').sort().slice(-1)[0] ?? '';
    if (b.relevant && e.datum >= juengstes && !eigen) {
      v.vorschlag = b.vorschlag; v.naechsterSchritt = b.naechsterSchritt; v.kurzfassung = b.kurzfassung ?? null; v.begruendung = b.begruendung;
      const ab = bestimmeAbsender({ titel: `${v.titel} ${e.titel}`, gegenueber: e.typ === 'mail' ? `${e.vonName ?? ''} ${e.von}` : '',
        art: b.art, ki: b.absender ?? null, owner: v.absenderOwner ?? null, persoenlich });
      v.absender = ab.kategorie; v.absenderGrund = ab.grund;
    }
    Object.assign(v, vorgangsFrist(v.elemente.map((k) => (k === e.kennung ? { ...st, bewertung: b } : s.elemente[k])), zeit, v.fristen));
    if (!v.objekt && !v.mandant && b.objekt) v.objekt = b.objekt;
    /* Anschaffung merken: anschaffungenWarten setzt den Vorgang im selben Stundenlauf auf „wartet“ (Lieferung + Rechnung). */
    if (anschaffung && !v.anschaffung) v.anschaffung = anschaffung;
    Object.assign(st, { status: 'vorschlag', vorgang: v.kennung, wartend: undefined });
    st.kette.vorschlag = zeit;
    z.vorschlag++;
    beruehrt.add(v.kennung);
    await sichere(d, s);
    for (const x of vertragVermerke) if (x.element === e.kennung) { x.vorgang = v.kennung; log(`[sekretariat] ${e.kennung}: ${x.text}`); }
    log(`[sekretariat] ${e.kennung} → ${v.kennung} ${v.titel} (${b.vorschlag})${perThread ? ' [Thread]' : ''}`);
  }

  ergebnis.vorgaenge = s.vorgaenge.filter((v) => beruehrt.has(v.kennung));
  ergebnis.elemente = liste.map((e) => s.elemente[e.kennung]);
  ergebnis.kostenUsd = laufKosten();

  /* Statuskette: Jede erfasste Neuheit muss genau einen Ausgang haben. */
  const ausgang = z.vorgefiltert + z.abgelegtKi + z.vorschlag + z.netzEinzeln + z.wartet + z.fehler;
  if (ausgang !== z.erfasst) ergebnis.alarm.push(`Statuskette lückenhaft: erfasst ${z.erfasst}, Ausgänge ${ausgang}`);
  if (z.fehler) ergebnis.alarm.push(`${z.fehler} KI-Bewertung(en) fehlgeschlagen — werden im nächsten Lauf wiederholt`);
  const altWartend = Object.values(s.elemente).filter((x) => ['wartet', 'erfasst'].includes(x.status)
    && jetzt.getTime() - Date.parse(x.kette.wartet ?? x.kette.erfasst ?? zeit) > 3 * 3_600_000).length;
  if (altWartend) ergebnis.alarm.push(`${altWartend} Neuheit(en) warten länger als 3 h auf die Bewertung`);

  if (!d.probe) {
    await sichere(d, s);
    for (const x of vertragVermerke) {
      if (!x.vorgang || !d.vermerk) continue;
      try { await d.vermerk(x.vorgang, x.text); } catch (err: any) { log(`[sekretariat] Vermerk ${x.vorgang}: ${String(err?.message ?? err).slice(0, 120)}`); }
    }
    fs.appendFileSync(P(d.zustand).laeufe, JSON.stringify({ zeit, ...z, aufrufe, tokensEin: ergebnis.tokensEin,
      tokensAus: ergebnis.tokensAus, cacheLesen: ergebnis.cacheLesen, kostenUsd: ergebnis.kostenUsd, alarm: ergebnis.alarm }) + '\n');
  }
  return ergebnis;
}

/** Abgleich (Sicherstellen 1): Kennungen aus den Registern, die das Sekretariat nicht kennt. */
export function fehlendeKennungen(zustand: string, registerKennungen: string[]): string[] {
  const s = ladeSpeicher(zustand);
  return [...new Set(registerKennungen)].filter((k) => !s.elemente[k]);
}

export function vorschlagKurz(v: Pick<Vorgang, 'vorschlag'>): string {
  return `${v.vorschlag}) ${VORSCHLAG_TEXT[v.vorschlag]}`;
}

/** Steht eine der Verlaufs-IDs der Mail (In-Reply-To/References) bei einem Element, das zu einem Vorgang gehört? */
function gehoertZuVorgang(s: { elemente: Record<string, unknown> }, e: { threadIds?: string[] }): boolean {
  const ids = new Set((e.threadIds ?? []).map((x) => x.trim().toLowerCase()).filter(Boolean));
  if (!ids.size) return false;
  for (const el of Object.values(s.elemente) as Array<{ vorgang?: string; messageId?: string }>) {
    if (el?.vorgang && el.messageId && ids.has(el.messageId.trim().toLowerCase())) return true;
  }
  return false;
}
