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

import { istOwnerFrist } from './fristart.js';
import { sperrFolge } from './wiederaufnahme.js';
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
import { vorfilter, zweitesNetz, gesundheitBefund, istFamilie, type Element, type NetzTreffer } from './element.js';
import { sucheKandidaten, type Vektorisierer, type VektorSpeicher } from './kandidatensuche.js';
import { kurzfassungKuerzen } from './schema.js';
import { passendeKorrekturen, type Korrektur } from './korrektur.js';
import { bewerteMitKi, kostenUsd, SEK_MODELL, KI_TEXT_MAX, type Kontext, type KiClient } from './ki.js';
import { VORSCHLAG_TEXT, type Bewertung, type Vorschlag } from './schema.js';
import { vergibKurz } from './kurz.js';
import { ladeStand, sichereStand, type Stand } from './speicher.js';
import { bestimmeAbsender, persoenlicheNamen, type Absender } from '../absender/index.js';
import type { Regelwerk } from '../mail-register/relevanz.js';
import type { DokRegeln } from '../doc-register/relevanz.js';
import { findeEigeneAblage, type EigeneAblage } from '../doc-register/eigene-ablage.js';
import { eigenesArtefakt } from './eigene-artefakte.js';
import { vertragImText, vorgangZumVertrag, kurzMerkmal, titelMitObjekt, strasseVon, kurzMitObjekt, type VertragObjekt } from './vertrag-objekt.js';
import { istSperreFehler } from '../../shared/ki-sperre.js';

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
  kette: Partial<Record<Status, string>> & { wiederaufnahme?: string };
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
  /** Gesundheitspost (lokal, nie an die KI): sicher oder Verdacht, mit Grund — für „Privat/Gesundheit (ungeprüft)“. */
  gesundheit?: { art: 'sicher' | 'verdacht'; grund: string };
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
  /** Kandidatensuche (Punkt 5): Einbettung über den Hans-Dampf-Dienst (bge-m3); fehlt sie, nur Volltext. */
  vektor?: Vektorisierer | null;
  vektorSpeicher?: VektorSpeicher;
  /** Lernschleife (Punkt 8): Owner-Korrekturen; je Post gehen die 3–5 passenden als Hinweise mit (korrektur.ts). */
  korrekturen?: Korrektur[];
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
    /* KI-first (Punkt 6): Status mit Warte-/Ruhebedingung, damit die KI über „wirkung“ entscheiden kann. */
    const st = v.status === 'wartet' && v.warten?.worauf ? ` [wartet auf: ${v.warten.worauf.slice(0, 80)}]`
      : v.status === 'ruhend' && v.ruhen?.bedingung ? ` [ruhend: ${v.ruhen.bedingung.slice(0, 80)}]` : v.status === 'offen' ? '' : ` [${v.status}]`;
    return `${v.kennung} | ${v.kurz ?? '–'} | ${v.titel}${st} | ${v.objekt ?? (v.mandant ? `Mandant ${v.mandant}` : '–')} | ${el}`;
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
 * Owner-Handlungstermine eines Elements: Fristen mit Owner-Handlung (fristart.ts) und `bis` — `bis` aber nicht, wenn
 * die KI dort nur das Datum eines Dritten übernommen hat (gleiches Datum wie ein Termin eines Dritten und keine
 * Owner-Frist an dem Tag; Befund 22.12.2026: MG24 WMZ „Beginn Überprüfung … durch Fa. Maurer“, N24 Zahlungseingang).
 */
export function ownerDaten(st: ElementStand | undefined): string[] {
  if (!st?.bewertung) return [];
  const fr = st.bewertung.fakten?.fristen ?? [];
  const owner = fr.filter((f) => istOwnerFrist(f.was)).map((f) => f.datum);
  const dritte = new Set(fr.filter((f) => !istOwnerFrist(f.was)).map((f) => f.datum));
  const bis = st.bewertung.bis;
  return [...(bis && !(dritte.has(bis) && !owner.includes(bis)) ? [bis] : []), ...owner].filter(Boolean) as string[];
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
  /* Nur Owner-Handlungstermine (fristart.ts, Owner 22.12.2026 13:13 „Zuviel Alarm“): Anreise/Abreise, Arbeitsbeginn einer
     Firma oder der Zahlungseingang eines Kunden sind Daten in der Akte, keine Frist. */
  const alle = [...elemente.flatMap((st) => ownerDaten(st)), ...offen]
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

/** Mindestwert eines Treffers der zweiten Suche vor „neu“ (Kandidatensuche: Nummer 2, Text 0,12–1, Bedeutung bis ~0,9). */
export const ZWEITE_SUCHE_MIN = 0.35;

export const WIRKUNG_TEXT: Record<'erfuellt' | 'geaendert' | 'info' | 'unklar', string> = {
  erfuellt: 'erwartetes Ereignis eingetroffen', geaendert: 'neue Sachlage', info: 'nur Information', unklar: 'Bedeutung unklar',
};

/** Gesundheitsinhalt in einem Anhang (eindeutige Wörter; der Mailtext allein zählt weiterhin nicht). */
export const ANHANG_GESUNDHEIT = /\b(diagnose[n]?|icd-?10|arztbrief|befundbericht|anamnese|medikation|krankschreibung|arbeitsunf(ä|ae)higkeitsbescheinigung|(ü|ue)berweisungsschein|laborbefund|blutbild|patient(in|en)?)\b/i;

/* Anhänge, die das Sekretariat nicht liest (keine PDF-Textebene): ein Grund, nicht still abzulegen. Eingebettete
   Bilder (image001.png, Logos) zählen nicht. */
const UNGELESEN_ANHANG = /\.(docx?|xlsx?|odt|ods|pptx?|zip|rar|7z|pages|numbers|tiff?|heic)$/i;
const BILD_ANHANG = /\.(jpe?g|png|gif|webp)$/i;
const DEKOR_BILD = /^(image|logo|icon|banner|bild|img_?\d|outlook|signature|signatur|footer|header|spacer)/i;

/** Warum ist der Inhalt nicht vollständig gelesen? null = vollständig. */
export function inhaltUnvollstaendig(e: Pick<Element, 'text' | 'lesefehler' | 'anhaenge' | 'typ'> & { titel?: string }): string | null {
  if (e.lesefehler) return e.lesefehler;
  const marke = (e.text ?? '').match(/\((PDF ohne Textebene — Scan, nicht lesbar|nicht lesbar: [^)]{0,60}|weitere \d+ PDF-Anhänge nicht gelesen)\)/);
  if (marke) return `Anhang: ${marke[1]}`;
  if ((e.text ?? '').length > KI_TEXT_MAX) return `Text länger als ${KI_TEXT_MAX.toLocaleString('de-DE')} Zeichen`;
  if (e.typ === 'mail') {
    /* Ein Bildanhang mit eigenem Abschnitt „--- Anhang <Name> ---“ im Text ist gelesen (Bildleser, 17.12.2026); ein
       nicht lesbarer trägt dort „(nicht lesbar: …)“ und fällt oben unter `marke`. */
    const gelesen = (n: string) => (e.text ?? '').includes(`--- Anhang ${n} ---`);
    const offen = (e.anhaenge ?? []).filter((n) => UNGELESEN_ANHANG.test(n) || (BILD_ANHANG.test(n) && !DEKOR_BILD.test(n) && !gelesen(n)));
    if (offen.length) return `Anhang nicht gelesen: ${offen.slice(0, 3).join(', ')}`;
  }
  /* Dokument ohne gelesenen Inhalt (Office, Bild, Archiv, leere Textebene): die KI kennt nur den Namen (V19). */
  if (e.typ === 'dokument' && !(e.text ?? '').trim()) return `Dateiinhalt nicht gelesen${e.titel ? ` (${e.titel.split('.').pop()})` : ''}`;
  return null;
}

/** Aussteller einer Mail: Domain (Allerwelts-Postfächer mit voller Adresse). */
export function absenderDomain(von?: string | null): string | null {
  const a = String(von ?? '').toLowerCase().trim();
  if (!a.includes('@')) return null;
  return /@(gmail|googlemail|yahoo|gmx|web|t-online|outlook|hotmail|icloud|me|live|aol|freenet|posteo|mail)\.[a-z.]+$/.test(a) ? a : a.split('@')[1].split('.').slice(-2).join('.');
}


export async function verarbeite(neu: Element[], d: SekretariatDeps): Promise<LaufErgebnis> {
  const jetzt = d.jetzt ?? new Date();
  const zeit = jetzt.toISOString();
  const log = d.log ?? (() => {});
  const s = await ladeStand(d.zustand);
  /** Fehlertext der ersten Abrechnungssperre dieses Laufs (Guthaben-Alarm 17.12.2026). */
  let kiGesperrt: string | null = null;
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
  /* Wiederaufnahme (19.12.2026, wiederaufnahme.ts): Post, die nur an einer KI-Sperre scheiterte (`netz`, nie bewertet),
     kommt neu geholt wieder herein; die Fehlversuche der Sperrzeit zählen nicht. */
  const wiederauf = new Set(neu.filter((e) => sperrFolge(s.elemente[e.kennung] as any)).map((e) => e.kennung));
  for (const k of wiederauf) {
    const st = s.elemente[k];
    Object.assign(st, { status: 'fehler', versuche: 0, begruendung: 'Wiederaufnahme nach KI-Sperre' });
    st.kette.wiederaufnahme = zeit;
    log(`[sekretariat] ${k}: Wiederaufnahme nach KI-Sperre (${String(st.fehler).slice(0, 60)})`);
  }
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
    const familie = istFamilie(e, d.dokRegeln);
    /* Gesundheit (Owner-Freigabe 17.12.2026, Punkt 3): lokal, nie an das Modell — aber nicht unsichtbar. Das Netz läuft
       lokal auf Betreff und Mailtext (ohne Anhänge, ohne Bildabschrift); die Liste „Privat/Gesundheit (ungeprüft)“ im
       Dashboard zeigt Datum, Absender und Grund (nicht-zugeordnet.ts). */
    if (vf === 'Gesundheit') {
      const g = gesundheitBefund(e, d.regeln) ?? { art: 'verdacht' as const, grund: 'Gesundheitsbefund' };
      st.netz = zweitesNetz({ ...e, text: e.text ?? '' }, d.bankVersicherer);
      Object.assign(st, { status: 'abgelegt', vorfilter: 'Gesundheit', gesundheit: g, wartend: undefined,
        begruendung: `Gesundheit (${g.art === 'sicher' ? 'sicher' : 'Verdacht'}: ${g.grund}) — lokal, nicht an die KI${st.netz.length ? `; Netz: ${st.netz.map((n) => n.grund).join(', ')}` : ''}` });
      st.kette.abgelegt = zeit;
      z.vorgefiltert++;
      haenge(d, 'nichtRelevant', { zeit, kennung: e.kennung, titel: e.titel, von: e.von, grund: 'Vorfilter: Gesundheit (lokal)', beleg: st.beleg });
      await sichere(d, s);
      continue;
    }
    if (vf) {
      Object.assign(st, { status: 'abgelegt', vorfilter: vf, begruendung: `Vorfilter: ${vf}`, wartend: undefined });
      st.kette.abgelegt = zeit;
      z.vorgefiltert++;
      haenge(d, 'nichtRelevant', { zeit, kennung: e.kennung, titel: e.titel, von: e.von, grund: `Vorfilter: ${vf}`, beleg: st.beleg });
      await sichere(d, s);
      continue;
    }
    /* Anhänge VOR Netz und KI lesen (KI-first 17.12.2026): Das Netz durchsucht den ganzen Inhalt einschließlich der
       lesbaren Anhänge. Ein Abruffehler macht das Element „nicht vollständig gelesen“ (nie still abgelegt). */
    if (e.typ === 'mail' && d.anhangLesen && !e.anhaengeGelesen && (e.anhaenge === undefined || e.anhaenge.some((n) => /\.pdf$/i.test(n) || (BILD_ANHANG.test(n) && !DEKOR_BILD.test(n))))) {
      try {
        const anhang = await d.anhangLesen(e);
        if (anhang) {
          /* Gesundheitsinhalt im Anhang (eindeutige Wörter): lokal behalten wie Gesundheitspost. */
          if (ANHANG_GESUNDHEIT.test(anhang)) {
            Object.assign(st, { status: 'abgelegt', vorfilter: 'Gesundheit', gesundheit: { art: 'verdacht', grund: 'Gesundheitsinhalt im Anhang' }, wartend: undefined,
              begruendung: 'Gesundheit (Verdacht: Gesundheitsinhalt im Anhang) — lokal, nicht an die KI' });
            st.kette.abgelegt = zeit;
            z.vorgefiltert++;
            haenge(d, 'nichtRelevant', { zeit, kennung: e.kennung, titel: e.titel, von: e.von, grund: 'Vorfilter: Gesundheit im Anhang (lokal)', beleg: st.beleg });
            await sichere(d, s);
            continue;
          }
          e.text = `${e.text ?? ''}\n\n${anhang}`;
        }
        /* Merker: ein späterer Lauf (Element wartete) hängt die Anhänge nicht noch einmal an. */
        e.anhaengeGelesen = true;
      } catch (x: any) {
        e.lesefehler = `PDF-Anhänge nicht lesbar: ${String(x?.message ?? x).slice(0, 80)}`;
        e.text = `${e.text ?? ''}\n\n(PDF-Anhänge nicht lesbar: ${String(x?.message ?? x).slice(0, 80)})`;
      }
    }
    /* Zweites Netz auf ALLEM (KI-first): auch Spam und Papierkorb, auf dem vollen Inhalt, parallel zur KI. */
    st.netz = zweitesNetz(e, d.bankVersicherer);
    /* Spam/Papierkorb gehen seit 17.12.2026 auch zur KI (nur als Daten, das Modell hat keine Werkzeuge). Wecken, Buchen
       oder Schließen aus Spam nur mit unabhängiger Bestätigung: Verlauf zu einem Vorgang — sonst Prüfposition. */
    const ausSpam = e.typ === 'mail' && (e.ordner ?? '').includes('[Spam/Papierkorb]');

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

    /* Guthaben-Alarm (17.12.2026): Ist die API in diesem Lauf schon gesperrt, wird nicht weiter angefragt
       (vor der Kandidatensuche: die lokale Einbettung ist langsam). */
    if (kiGesperrt) {
      Object.assign(st, { status: 'fehler', fehler: kiGesperrt, begruendung: 'nicht bewertet (Guthaben) — nächster Lauf' });
      st.kette.fehler = zeit;
      z.fehler++;
      await sichere(d, s);
      continue;
    }
    /* Thread-Regel VOR der Relevanz: eine Antwort im Thread gehört zum Vorgang,
       auch wenn das Modell sie für sich allein unwichtig findet. */
    const perThread = e.typ === 'mail' ? vorgangPerThread(e, s) : null;
    const kontext: Kontext = { ...d.kontext, vorgaenge: vorgaengeStart,
      vorgaengeNeu: vorgangsListe({ ...s, vorgaenge: s.vorgaenge.filter((v) => beruehrt.has(v.kennung)) }, jetzt) };
    /* Kandidaten (Punkt 5, Hybridsuche über alle zulässigen Vorgänge, auch ruhende/erledigte und die dieses Laufs).
       Exakte Hinweise immer dabei: gleiche Nummer (nummern.ts) und Anhang einer eigenen gesendeten Mail (gesendet.ts,
       seit 17.12.2026 nur noch Hinweis an die KI statt harter Zuordnung). */
    const perAnhangHinweis = perThread ? null : vorgangPerAnhang(e, s.elemente);
    const kandidatenNummer = kandidatenNachNummer(e, s.vorgaenge, s.elemente);
    const passend = kandidatenNachGegenueber(e, s.vorgaenge, s.elemente as any, (d.kontext.objekte ?? []).map((o) => o.kuerzel));
    const gesehen = new Set([...kandidatenNummer, ...passend].map((z) => z.split(' | ')[0].trim()));
    const suche = await sucheKandidaten({ typ: e.typ, quelle: e.quelle, titel: e.titel, von: e.von, text: e.text, familie }, s.vorgaenge as any,
      s.elemente as any, { vektor: d.vektor ?? null, speicher: d.vektorSpeicher, log });
    const hybrid = suche.filter((k) => !gesehen.has(k.kennung)).map((k) => k.zeile);
    if (perAnhangHinweis) {
      const av = s.vorgaenge.find((x) => x.kennung === perAnhangHinweis);
      if (av) hybrid.unshift(`${av.kennung} | ${av.kurz ?? '–'} | ${av.titel} | ${av.objekt ?? '–'} | ${av.status} | gleiche Datei wie Anhang einer eigenen gesendeten Mail (±48 h)`);
    }
    const beispiele = d.korrekturen?.length ? passendeKorrekturen(d.korrekturen, { titel: e.titel, text: e.text, von: e.von }) : [];
    let antwort;
    try {
      antwort = await bewerteMitKi(e, kontext, d.ki, kandidatenNummer, [...passend, ...hybrid], beispiele);
    } catch (x: any) {
      /* Gemeinsame Gesundheitssperre (Punkt 3) hat den Aufruf verhindert: nichts ging an das Modell. Sofort lokal und
         sichtbar als „Privat/Gesundheit (ungeprüft)“ — kein Wiederholen, kein KI-Fehler. */
      if (x?.name === 'GesundheitsSperre') {
        Object.assign(st, { status: 'abgelegt', vorfilter: 'Gesundheit', gesundheit: { art: 'verdacht', grund: String(x.message).slice(0, 120) },
          wartend: undefined, begruendung: `Gesundheit (Verdacht: ${String(x.message).slice(0, 120)}) — lokal, nicht an die KI${st.netz.length ? `; Netz: ${st.netz.map((n) => n.grund).join(', ')}` : ''}` });
        st.kette.abgelegt = zeit;
        z.vorgefiltert++;
        haenge(d, 'nichtRelevant', { zeit, kennung: e.kennung, titel: e.titel, von: e.von, grund: 'Gesundheitssperre vor dem Modellaufruf (lokal)', beleg: st.beleg });
        await sichere(d, s);
        continue;
      }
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

    /* Abrechnungs-/Kontosperre: kein Fehlversuch (sonst nach drei gesperrten Läufen Einzelmeldung), Status
       „nicht bewertet (Guthaben)“; der Gateway-Taktgeber meldet die Sperre einmal je Stunde (shared/ki-sperre.ts). */
    if (!antwort.bewertung && istSperreFehler(antwort.fehler)) {
      kiGesperrt = String(antwort.fehler);
      Object.assign(st, { status: 'fehler', fehler: kiGesperrt, begruendung: 'nicht bewertet (Guthaben) — nächster Lauf' });
      st.kette.fehler = zeit;
      z.fehler++;
      /* Nur Protokoll: `ergebnis.alarm` ginge jede Stunde an Telegram; gemeldet wird allein über den Taktgeber. */
      d.log?.(`[sekretariat] KI gesperrt: ${kiGesperrt.slice(0, 120)} — restliche Post dieses Laufs nicht bewertet`);
      await sichere(d, s);
      continue;
    }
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

    /* Ergebnis-Matrix (KI-first, Panel-Gutachten §2):
         KI relevant                         → Akte (bestehend oder neu); ein fehlender Netztreffer hat kein Veto.
         KI unwichtig, Aktenbezug (Verlauf)  → als Information an die Akte, ohne Statuswirkung.
         KI unwichtig, Netz schlägt an       → sichtbare Prüfposition (Dashboard „Nicht zugeordnet“), Grund + Fundstelle.
         KI unwichtig, Inhalt unvollständig  → sichtbare Prüfposition, nie still.
         KI unwichtig, Netz negativ, voll    → still ablegen, mit Grund, Original auffindbar.
       Spam/Papierkorb: KI relevant ohne Verlauf → Prüfposition (keine Akte, kein Wecken, keine Buchung aus Spam). */
    const unvollstaendig = inhaltUnvollstaendig(e);
    if (!b.relevant && perThread) {
      const v = s.vorgaenge.find((x) => x.kennung === perThread);
      if (v) {
        if (!v.elemente.includes(e.kennung)) v.elemente.push(e.kennung);
        Object.assign(st, { status: 'abgelegt', vorgang: v.kennung, wartend: undefined,
          begruendung: `Information zur Akte (Verlauf), ohne Statuswirkung — KI: ${b.begruendung}${st.netz.length ? `; Netz: ${st.netz.map((n) => n.grund).join(', ')}` : ''}` });
        st.kette.abgelegt = zeit;
        z.abgelegtKi++;
        beruehrt.add(v.kennung);
        await sichere(d, s);
        log(`[sekretariat] ${e.kennung} → ${v.kennung} nur Information (Verlauf)`);
        continue;
      }
    }
    if (!b.relevant && !st.netz.length && !unvollstaendig) {
      Object.assign(st, { status: 'abgelegt', wartend: undefined });
      st.kette.abgelegt = zeit;
      z.abgelegtKi++;
      haenge(d, 'nichtRelevant', { zeit, kennung: e.kennung, titel: e.titel, von: e.von, grund: `KI: ${b.begruendung}`, beleg: st.beleg });
      await sichere(d, s);
      continue;
    }
    const spamOhneBestaetigung = ausSpam && b.relevant && !perThread;
    if (!b.relevant || spamOhneBestaetigung) {
      /* Sichtbare Prüfposition (N07/Q03/Q06 geändert): auch ohne Vorgang und ohne Rechnungswort im Betreff. */
      const gruende = [
        spamOhneBestaetigung ? `aus ${e.ordner!.replace(' [Spam/Papierkorb]', '')} — KI hält für relevant` : '',
        st.netz.length ? `Netz: ${st.netz.map((n) => `${n.grund} („${n.beleg}“)`).join(', ')}` : '',
        unvollstaendig ? `nicht vollständig gelesen: ${unvollstaendig}` : '',
      ].filter(Boolean);
      Object.assign(st, { status: 'netz', wartend: undefined, begruendung: `${gruende.join('; ')} — KI: ${b.begruendung}` });
      st.kette.netz = zeit;
      haenge(d, 'nichtRelevant', { zeit, kennung: e.kennung, titel: e.titel, von: e.von, grund: `KI: ${b.begruendung}`,
        netz: st.netz.map((n) => n.grund), pruefposition: gruende, beleg: st.beleg });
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
    /* Vorgang (KI-first, Owner-Freigabe 17.12.2026 15:43, Punkt 5): Harte Schlüssel bleiben — Verlauf (Thread),
       Belegnummer mit gleichem Aussteller (Owner 09.12.2026, Befund Maurer RE 26115817), gültiger Vertrag für den
       Leistungsort. Sonst entscheidet die KI aus den Kandidaten (bestehend/neu/unklar). Entfallen als Entscheidung:
       gleicher Titel (Z07) und die starre Rangfolge darüber (Z08); der Anhang einer eigenen Mail (Z03) ist ein Hinweis
       in der Kandidatenliste. */
    const vStatus = new Map(s.vorgaenge.map((x) => [x.kennung, x.status] as const));
    const aussteller = e.typ === 'mail' ? absenderDomain(e.von) : null;
    const perNummer = perThread || !aussteller ? null : vorgangPerNummer({ titel: e.titel, nummern: b.fakten?.nummern },
      Object.values(s.elemente).filter((x) => x.typ === 'mail' && absenderDomain(x.von) === aussteller)
        .map((x) => ({ vorgang: x.vorgang, titel: x.titel, nummern: x.bewertung?.fakten?.nummern, datum: x.datum })),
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
    /* Vor „neu“ erneut suchen (Punkt 5): mit dem Titel, den die KI dem neuen Vorgang geben will. Taucht dabei eine Akte
       auf, die die KI noch nicht gesehen hat, fragt der Lauf die KI einmal mit dieser erweiterten Liste. */
    if (!perThread && !perNummer && !perKi && b.zuordnung !== 'unklar') {
      const zweite = await sucheKandidaten({ typ: e.typ, quelle: e.quelle, familie, titel: `${b.vorgang.titel} ${b.vorgang.kurz ?? ''}`, von: e.von,
        text: `${b.begruendung}\n${e.text.slice(0, 1500)}` }, s.vorgaenge as any, s.elemente as any, { vektor: d.vektor ?? null, speicher: d.vektorSpeicher, log });
      const angeboten = new Set([...kandidatenNummer, ...passend, ...hybrid].map((z) => z.split(' | ')[0].trim()));
      const neuGefunden = zweite.filter((k) => !angeboten.has(k.kennung) && k.wert >= ZWEITE_SUCHE_MIN).slice(0, 8);
      if (neuGefunden.length) {
        try {
          const nochmal = await bewerteMitKi(e, kontext, d.ki, kandidatenNummer, [...passend, ...hybrid, ...neuGefunden.map((k) => k.zeile)], beispiele);
          aufrufe += nochmal.aufrufe; ergebnis.tokensEin += nochmal.tokensEin; ergebnis.tokensAus += nochmal.tokensAus;
          ergebnis.cacheLesen! += nochmal.cacheLesen ?? 0; ergebnis.cacheSchreiben! += nochmal.cacheSchreiben ?? 0;
          const k2 = nochmal.bewertung?.vorgang.bestehend;
          if (nochmal.bewertung && k2 && s.vorgaenge.some((v) => v.kennung === k2) && (!vt || s.vorgaenge.find((v) => v.kennung === k2)?.objekt === vt.vertrag.objekt)) {
            perKi = k2;
            b.zuordnung = 'bestehend'; b.zuordnungGrund = nochmal.bewertung.zuordnungGrund ?? 'zweite Suche';
            b.wirkung = nochmal.bewertung.wirkung ?? null; b.fundstelle = nochmal.bewertung.fundstelle ?? null;
            log(`[sekretariat] ${e.kennung}: zweite Suche vor „neu“ fand ${k2}`);
          }
        } catch (x: any) { log(`[sekretariat] ${e.kennung}: zweite Suche ohne Ergebnis (${String(x?.message ?? x).slice(0, 80)})`); }
      }
    }
    if (perNummer && !perThread && perNummer !== perKi) d.log?.(`[sekretariat] ${e.kennung} über die Rechnungsnummer (gleicher Aussteller) zu ${perNummer}`);
    let v = s.vorgaenge.find((x) => x.kennung === (perThread ?? perNummer ?? perKi));
    /* Mandantgrenze hart (Owner 08.12.2026): Familienpost nie in eine Akte des Owners, Owner-Post nie in eine Familienakte —
       gleich, was die KI oder ein Schlüssel sagt. */
    if (v && (v.mandant === 'familie') !== familie) {
      d.log?.(`[sekretariat] ${e.kennung}: Zuordnung zu ${v.kennung} verworfen (Mandantgrenze familie)`);
      v = undefined;
    }
    /* „unklar“ (mehrere Akten möglich): nicht still zuordnen — neue Akte mit sichtbarem Hinweis auf die möglichen Akten. */
    const unklar = !v && b.zuordnung === 'unklar';
    if (!v) {
      v = { kennung: vorgangKennung(b.vorgang.titel, `${zeit}|${e.kennung}`),
        kurz: vergibKurz({ titel: b.vorgang.titel, objekt: b.objekt }, b.vorgang.kurz, s.vorgaenge), titel: b.vorgang.titel, objekt: b.objekt,
        status: 'offen', erstellt: zeit, aktualisiert: zeit, frist: null, vorschlag: b.vorschlag,
        naechsterSchritt: b.naechsterSchritt, kurzfassung: b.kurzfassung ?? null, begruendung: b.begruendung, elemente: [] };
      if (unklar) {
        v.kurzfassung = kurzfassungKuerzen(`Zuordnung prüfen: ${b.zuordnungGrund ?? 'mehrere Akten möglich'}. ${b.kurzfassung ?? ''}`);
        v.begruendung = `Zuordnung unklar (KI): ${b.zuordnungGrund ?? '–'}. ${b.begruendung}`;
      }
      /* GMX Eltern (Owner 08.12.2026): Familienpost — Mandant „familie“, nie ein Objekt des Owners;
         der Mandant sperrt auch das spätere automatische Füllen des Objekts (unten). */
      if (familie) { v.objekt = null; v.mandant = 'familie'; }
      s.vorgaenge.push(v);
    }
    if (!v.elemente.includes(e.kennung)) v.elemente.push(e.kennung);
    v.aktualisiert = zeit;
    /* KI weckt (Owner-Freigabe 17.12.2026 15:43, Punkt 6): Für eine BESTEHENDE Akte sagt die KI, was die Post bedeutet —
       erfüllt / geändert / nur Information / unklar, mit Fundstelle. „Nur Information“ (Danke, Eingangsbestätigung)
       hängt die Post an, weckt aber nicht und ändert den Schritt nicht. Fehlt die Angabe (alte Antwortform), gilt
       wie bisher: relevante Post weckt. Owner-Grundsätze 15.12.2026 bleiben: ein neuer Fakt zum Vorgang weckt; Post,
       die einem anderen Vorgang gehört, weckt nicht (ruhen.ts anlassSeit). */
    const eigen = eigeneAblage(v, e);
    const nurInfo = b.wirkung === 'info';
    const wirkt = b.relevant && !eigen && !nurInfo;
    if (nurInfo && !eigen) {
      vertragVermerke.push({ element: e.kennung, vorgang: v.kennung, text: `Neue Post nur zur Information (KI): ${e.titel.slice(0, 80)}${b.fundstelle ? ` — „${b.fundstelle.slice(0, 120)}“` : ''}` });
    }
    /* Wiedervorlage (Owner 15.12.2026 22:40): Nur ein neuer Fakt weckt — keine eigene Ablage durch cc, kein Newsletter. */
    if (istWiedervorlage(v)) postWecktWiedervorlage(v, { titel: e.titel, datum: e.datum }, wirkt, zeit);
    /* Ruhend: Bis 17.12.2026 weckte JEDE zugeordnete Post (W02); jetzt nur, was die KI als neuen Fakt sieht. */
    else if (v.status === 'ruhend' && wirkt) {
      v.status = 'offen';
      if (v.ruhen) { v.geweckt = { zeit, grund: `Neue Post von ${e.von || 'unbekannt'} (${e.kennung})${b.wirkung ? ` — ${WIRKUNG_TEXT[b.wirkung]}` : ''}`, bedingung: v.ruhen.bedingung }; delete v.ruhen; }
    }
    /* Eigene Antwort erkannt (gesendet.ts) und jetzt meldet sich die Gegenseite: wieder offen. */
    if (v.status === 'wartet' && v.eigeneAntwort && wirkt && e.datum >= v.eigeneAntwort.zeit) {
      v.status = 'offen'; delete v.eigeneAntwort; delete v.wartetAuf; delete v.warten;
    }
    /* Umbau Stufe 2: Neue Post während eines laufenden cc-Auftrags öffnet den Vorgang NICHT (waehrendAuftrag). */
    /* „wartet“ mit Termin (Owner 11.12.2026): Post zum Vorgang ist das erwartete Ereignis oder ändert die Lage → Ergebnis prüfen. */
    if (v.status === 'wartet' && v.warten && wirkt) beendeWarten(v, `Neue Post von ${e.von || 'unbekannt'} (${e.kennung})${b.wirkung ? ` — ${WIRKUNG_TEXT[b.wirkung]}` : ''}`, zeit, false);
    if (v.status === 'freigegeben' && wirkt) {
      const liste = v.waehrendAuftrag ?? [];
      if (!liste.some((x) => x.element === e.kennung)) liste.push({ zeit, element: e.kennung, titel: e.titel.slice(0, 120) });
      v.waehrendAuftrag = liste.slice(-20);
    }
    /* Neue Post mit neuem Fakt öffnet auch einen erledigten Vorgang wieder (Owner 03.12.2026, z. B. Kündigungsbestätigung). */
    if (v.status === 'erledigt' && wirkt) {
      v.wiedereroeffnet = { zeit, element: e.kennung, vorherVerweis: v.verweis ?? null };
      v.status = 'offen';
    }
    /* Das jüngste relevante Element bestimmt den nächsten Schritt; die früheste Frist gilt. */
    const juengstes = v.elemente.map((k) => s.elemente[k]?.datum ?? '').sort().slice(-1)[0] ?? '';
    if (wirkt && e.datum >= juengstes) {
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
