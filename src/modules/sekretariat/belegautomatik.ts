/**
 * sekretariat/belegautomatik — eindeutige Objektrechnungen ohne Owner-Zutun buchen und ablegen
 * (Plan „Belegautomatik“, Owner-Freigabe 07.12.2026: „Alles, was eindeutig identifizierbar ist,
 * muss automatisch behandelt werden. Dann klicke ich auf erledigt und dann ist es auch erledigt.“).
 *
 * Gebucht wird nur, wenn ALLE Bedingungen zutreffen — sonst bleibt der Vorgang offen und trägt
 * einen Satz, was fehlt (`Vorgang.buchung`):
 *
 *   1. Objekt: aus der Bewertung des Belegs, und nur die Mietobjekte aus `OBJEKT_ORDNER`.
 *   2. Kostenart: eine aktive Ausgabenregel mit Sicherheit „hoch“ trifft den Lieferanten, oder
 *      derselbe Lieferant ist für dieses Objekt mindestens zweimal und IMMER mit derselben
 *      Kostenart gebucht. Ein Lieferant mit wechselnden Kostenarten (Maurer: Heizung, Reparatur,
 *      Betriebskosten) ist nicht eindeutig — die Kostenart verschiebt Geld zwischen Mietern.
 *   3. Rechnungsdaten: genau ein Bruttobetrag, genau eine Rechnungsnummer, ein Rechnungsdatum.
 *   4. Keine Doppelbuchung: gleiche Rechnungsnummer am Objekt, oder gleicher Betrag mit gleicher
 *      Kostenart binnen 60 Tagen. Ein offener Bankvorschlag zur selben Zahlung wird verworfen
 *      (mit Verweis auf die Buchung), damit er nicht später doppelt bestätigt wird.
 *   5. Plausibel: 0 < Betrag < 10.000 €; keine Gutschrift, NK-Abrechnung an Mieter,
 *      Ausgangsrechnung, Abschlag oder Jahresabrechnung (deren Leistungszeitraum ist nicht aus
 *      dem Beleg allein bestimmbar; sie laufen über den Bankabgleich).
 *
 * Ablage: Liegt der Beleg schon in SharePoint, gilt er als abgelegt (das Büro legt ab; nichts wird
 * verschoben). Kommt er per Mail oder aus Dropbox, wird das PDF nach Aktenplan v1 unter
 * `<Objektordner>/2-Rechnungen/` hochgeladen — nie überschrieben.
 *
 * Sicherheitsnetz statt Einzelklick: jede Buchung trägt `source_key` `auto-sek:…`, steht im
 * Audit-Protokoll und lässt sich zurücknehmen (`rueckgaengig`: archiviert, löscht nicht).
 * Den Abschluss der NK-Abrechnung macht weiterhin der Owner.
 */
import fs from 'node:fs';
import path from 'node:path';
import { query, getClient } from '../../shared/db/index.js';
import * as audit from '../../shared/audit/index.js';
import { graphToken } from '../../shared/m365/index.js';
import { ladeRegeln, verwirf, bestaetige, type AusgabenRegel } from '../assets/index.js';
import { upsertSingleFileAfterUpload } from '../sharepoint/index.js';
import { originalAnsicht, originalDatei, pdfText, pdfAnhaengeText } from './original.js';
import { aendereVorgang } from './speicher.js';
import { kostenUsd, type KiClient } from './ki.js';
import { maskiere } from '../mail-register/relevanz.js';
import type { ElementStand, Vorgang } from './lauf.js';
import { vermerkeEigeneAblage, quickXorHash } from '../doc-register/eigene-ablage.js';
import { pdfLesen, rechenpruefung, bildAbschrift, TEXT_MIN, type Belegdaten, type BildLeser, type Lesart } from './belegdaten.js';

/** Obergrenze je Rechnung (Owner-Plan 07.12.2026); darüber bleibt es eine Frage an den Owner. */
export const AUTO_GRENZE = 10_000;
/** Ab hier bucht der Stundenlauf neue Post selbst; ältere nur über den freigegebenen Nachlauf. */
export const AUTO_START = '2026-12-08T00:00:00Z';
/** Kennung der Buchungen dieser Automatik (Quelle in `expense_bookings.source_key`). */
export const AUTO_PRAEFIX = 'auto-sek:';
export const AKTEUR = 'belegautomatik';

/** Mietobjekte mit Ebene-1-Ordner nach Aktenplan v1. Andere Objekte bucht die Automatik nicht. */
export const OBJEKT_ORDNER: Record<string, string> = {
  mg24: '6-Marktgasse 24',
  n24: 'N24',
  l19: '5-L19',
  s28: '11-S28',
  i83: '12-I83',
  d4: '9.2 Daimlerstr. 4',
  zz5: '9.1-PV Zelterweg',
};

/* ── Reine Prüfungen (ohne Datenbank, einzeln getestet) ─────────────────────── */

/** Belege, die keine Kostenrechnung an das Objekt sind oder deren Zeitraum offen ist. */
const AUSSCHLUSS: Array<[RegExp, string]> = [
  [/gutschrift|erstattung|storno|storniert/i, 'Gutschrift, Erstattung oder Storno'],
  [/nebenkostenabrechnung|betriebskostenabrechnung|einzelabrechnung|\bNK[ _-]?20\d\d/i, 'Nebenkostenabrechnung an Mieter, keine Kostenrechnung'],
  [/ausgangsrechnung|ferienwohnung|übernachtung|einspeisevergütung/i, 'Ausgangsrechnung (Einnahme), keine Kosten'],
  [/mahnung|zahlungserinnerung/i, 'Mahnung: die Rechnung selbst wird gebucht'],
  [/angebot|kostenvoranschlag|auftragsbestätigung/i, 'Angebot oder Auftrag, keine Rechnung'],
  [/abschlag|abschläge|jahresabrechnung|jahresverbrauch|guthaben/i, 'Abschlag oder Jahresabrechnung: Leistungszeitraum läuft über den Bankabgleich'],
];

/** Verrät eine Betragszeile die Jahresabrechnung („abzüglich Abschläge“, „Guthaben“)? */
const JAHRESABRECHNUNG_ZEILE = /abschlag|abschläge|guthaben|jahresverbrauch/i;

export function ausschlussGrund(text: string, betragsZeilen: string[] = []): string | null {
  for (const [muster, grund] of AUSSCHLUSS) if (muster.test(text)) return grund;
  if (betragsZeilen.some((z) => JAHRESABRECHNUNG_ZEILE.test(z))) return 'Abschlag oder Jahresabrechnung: Leistungszeitraum läuft über den Bankabgleich';
  return null;
}

/**
 * Genau ein Bruttobetrag. Gesucht wird stufenweise: erst ausdrückliche Rechnungs-/Gesamtbeträge,
 * dann allgemeine „Brutto“-Angaben. Nennt die erste Stufe mit Treffern mehrere verschiedene Werte
 * (z. B. Teilbeträge), ist der Betrag nicht eindeutig. Angebots-, Anteils- und §35a-Beträge zählen nie.
 */
export function bruttoAus(betraege: Array<{ betrag: number; bezeichnung: string }>): number | null {
  const zulaessig = betraege.filter((b) => !/angebot|anteil|§\s?35a|vorjahr/i.test(b.bezeichnung));
  const stufen = [
    /gesamtbetrag|rechnungsbetrag|endbetrag/i,
    /brutto|zahlbetrag|zu zahlen/i,
  ];
  for (const stufe of stufen) {
    const treffer = zulaessig.filter((b) => stufe.test(b.bezeichnung) && !/netto(?!.*brutto)/i.test(b.bezeichnung));
    if (!treffer.length) continue;
    const werte = new Set(treffer.map((b) => Math.round(b.betrag * 100) / 100));
    return werte.size === 1 ? [...werte][0] : null;
  }
  // Ohne ausdrückliche Bruttoangabe nur, wenn der Beleg überhaupt nur einen Betrag nennt und der kein Netto ist.
  if (betraege.length === 1 && !/netto|mwst|ust/i.test(betraege[0].bezeichnung)) return Math.round(betraege[0].betrag * 100) / 100;
  return null;
}

// „RE“/„Rg“ nur als eigenes Kürzel — sonst bleibt das Muster am „Re“ von „Rechnungsnummer“ hängen.
const NR_MUSTER = /(?:^|[^a-z])(?:Rechnungs-?\s?(?:nr\.?|nummer)|Rechnung\s+Nr\.?|Rechnung|(?:RE|Rg)(?![a-z]))[\s_]*[:.#]?\s*(?:Nr\.?\s*)?([A-Z0-9][A-Z0-9\-\/]{4,})/i;

/** Normalform für den Vergleich: nur Ziffern und Buchstaben, klein. */
export function nrNorm(nr: string): string {
  return nr.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Genau eine Rechnungsnummer — aus den Nummern der Bewertung, sonst aus dem Titel. */
export function rechnungsnummerAus(nummern: string[], titel: string): string | null {
  const treffer = new Map<string, string>();
  for (const n of nummern) {
    const m = n.match(NR_MUSTER);
    if (m && /\d/.test(m[1])) treffer.set(nrNorm(m[1]), m[1]);
  }
  if (!treffer.size) {
    const m = titel.match(NR_MUSTER);
    if (m && /\d/.test(m[1])) treffer.set(nrNorm(m[1]), m[1]);
  }
  return treffer.size === 1 ? [...treffer.values()][0] : null;
}

/** Rechnungsdatum: Datumspräfix des Dateinamens (Ablagekonvention jjjj-mm-tt_), bei Mail das Eingangsdatum. */
export function rechnungsdatumAus(e: Pick<ElementStand, 'typ' | 'titel' | 'datum'>): string | null {
  const m = e.titel.match(/^(20\d\d-[01]\d-[0-3]\d)[_ ]/);
  if (m) return m[1];
  return e.typ === 'mail' && /^20\d\d-/.test(e.datum) ? e.datum.slice(0, 10) : null;
}

const STOPPWORTE = new Set([
  'gmbh', 'kg', 'ag', 'co', 'über', 'und', 'versicherung', 'versicherungs', 'energie', 'wasser',
  'tuttlingen', 'trossingen', 'landkreis', 'matthias', 'markus', 'jürgen', 'juergen', 'bickel',
  'noch', 'offen', 'beleg', 'nachzureichen', 'anteil', 'allgemeinstrom', 'hotboy', 'mieterstrom',
  'eigenbelieferung', 'sohn', 'abfallwirtschaft', 'amt', 'für', 'niederrhein',
]);

/** Kennworte eines Lieferantennamens, mit denen er im Beleg erkannt wird. */
export function kennworte(lieferant: string): string[] {
  return lieferant.split(/[^A-Za-zÄÖÜäöüß0-9]+/).map((w) => w.toLowerCase())
    .filter((w) => w.length >= 4 && !STOPPWORTE.has(w));
}

function enthaeltWort(text: string, wort: string): boolean {
  return new RegExp(`(^|[^a-zäöüß0-9])${wort.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-zäöüß0-9]|$)`, 'i').test(text);
}

export interface FruehereBuchung { lieferant: string; kostenart: string; umlagefaehig: boolean }
export interface Kostenart { kostenart: string; umlagefaehig: boolean; lieferant: string; grundlage: string }

/**
 * Kostenart aus Regel oder Historie. `null` + Grund, wenn nicht eindeutig.
 * Regeln für Abschläge (Leistungszeitraum ≠ Lieferdatum) gelten hier nicht: Sie laufen über den
 * Bankabgleich, eine Rechnungsbuchung daneben wäre doppelt.
 */
export function kostenartBestimmen(
  text: string, objekt: string, betrag: number, datum: string,
  regeln: AusgabenRegel[], historie: FruehereBuchung[],
): Kostenart | { grund: string } {
  const regelTreffer = regeln.filter((r) => r.aktiv !== false && r.property === objekt && !Array.isArray(r.rechnungen)
    && r.sicherheit === 'hoch' && r.match.counterparty && new RegExp(r.match.counterparty, 'i').test(text)
    && (r.match.amount_min == null || betrag >= r.match.amount_min)
    && (r.match.amount_max == null || betrag <= r.match.amount_max)
    && (r.match.date_min == null || datum >= r.match.date_min)
    && (r.match.date_max == null || datum <= r.match.date_max));
  if (regelTreffer.length) {
    const arten = new Set(regelTreffer.map((r) => `${r.cost_category}|${r.umlagefaehig}`));
    if (arten.size > 1) return { grund: `mehrere Ausgabenregeln mit verschiedener Kostenart (${regelTreffer.map((r) => r.id).join(', ')})` };
    const r = regelTreffer[0];
    if (r.service_period !== 'lieferdatum') return { grund: `Regel ${r.id} läuft über den Bankabgleich (Zeitraum ${r.service_period})` };
    return { kostenart: r.cost_category, umlagefaehig: r.umlagefaehig, lieferant: r.match.counterparty!, grundlage: `Ausgabenregel ${r.id}` };
  }

  const passend = historie.filter((h) => !/^noch offen/i.test(h.lieferant) && kennworte(h.lieferant).some((w) => enthaeltWort(text, w)));
  if (!passend.length) return { grund: 'Lieferant für dieses Objekt noch nie gebucht — Kostenart unbekannt' };
  const arten = new Map<string, number>();
  for (const h of passend) arten.set(`${h.kostenart}|${h.umlagefaehig}`, (arten.get(`${h.kostenart}|${h.umlagefaehig}`) ?? 0) + 1);
  const name = passend[0].lieferant;
  if (arten.size > 1) return { grund: `${name}: bisher mit ${arten.size} verschiedenen Kostenarten gebucht — Kostenart nicht eindeutig` };
  if (passend.length < 2) return { grund: `${name}: erst eine frühere Buchung — Kostenart noch nicht gesichert` };
  /* KI-first (Owner-Freigabe 17.12.2026 15:43, Punkt 7; Gutachten §6 B09): Frühere Buchungen desselben Lieferanten
     begründen keine feste Kostenart mehr — sie gehen als Vergleichsbelege an die KI (KI-Weg, „Bisherige Buchungen“),
     das Ergebnis ist ein Vorschlag, keine Selbstbuchung. Bis 17.12.2026 buchte eine einheitliche Historie (≥ 2) selbst. */
  const [art] = [...arten.keys()][0].split('|');
  return { grund: `Historie: ${passend.length} frühere Buchungen ${name} als ${art} — nur Vergleich, keine feste Kostenart` };
}

/* ── KI-Kostenart (Owner-Freigabe „KI-Kostenart ok“, 07.12.2026) ─────────────────
 *
 * Reichen Regel und Historie nicht, liest die KI den ganzen Rechnungstext und teilt den Betrag auf
 * Kostenarten auf (Jahresabrechnungen nach ihren Zeilen, wie bisher von Hand). Die Antwort wird
 * nicht geglaubt, sondern geprüft: bekannte Kostenarten, gültige Zeiträume, Summe der Positionen
 * = Bruttobetrag. Instandhaltung, Modernisierung, Verwaltung u. ä. sind nach BetrKV nie umlagefähig —
 * das setzt der Code, nicht die KI. Ist die KI unsicher, wird nicht umlagefähig gebucht und als
 * „Kostenart prüfen“ markiert: Im Zweifel landet nichts bei den Mietern.
 */

/** Nach § 1 Abs. 2 BetrKV keine Betriebskosten — unabhängig davon, was die KI meint. */
export const NIE_UMLAGEFAEHIG = new Set(['instandhaltung', 'modernisierung', 'verwaltung', 'schuldzinsen', 'afa', 'leerstand']);
/** Höchstens so viele KI-Aufrufe je Stundenlauf (Kosten); der Rest folgt im nächsten Lauf. */
export const KI_JE_LAUF = 20;

export interface Position { kostenart: string; umlagefaehig: boolean; betrag: number; von: string; bis: string; grund?: string }
export interface KiAntwort {
  rechnung: boolean; lieferant: string; rechnungsnummer: string; rechnungsdatum: string; brutto: number;
  /** Gedruckter Netto- und Steuerbetrag, falls im Beleg genannt (Rechenprüfung, Owner 13.12.2026). */
  netto?: number | null; ust?: number | null;
  positionen: Position[]; sicher: boolean; hinweis: string;
}

export function kiSystem(kategorien: Array<{ code: string; name: string }>): string {
  return [
    'Du ordnest eine Eingangsrechnung für ein vermietetes Objekt von Jürgen Bickel den Kostenarten zu.',
    'Kostenarten (Code: Bezeichnung):',
    ...kategorien.map((k) => `- ${k.code}: ${k.name}`),
    'Regeln:',
    '- Betriebskosten nach BetrKV sind umlagefähig; Reparatur/Instandhaltung, Modernisierung, Verwaltung sind es nie.',
    '- Wartung (Heizung, Aufzug, Brandschutz) ist umlagefähig; der Austausch defekter Teile ist Instandhaltung.',
    '- Jahres-/Verbrauchsabrechnung: je Kostenart eine Position mit den BRUTTO-Kosten des Abrechnungszeitraums (nicht Nachzahlung, nicht Abschläge, kein Guthaben); brutto = Summe der Positionen.',
    '- Normale Rechnung: brutto = Rechnungsbetrag; von/bis = Leistungszeitraum oder Leistungsdatum (sonst Rechnungsdatum).',
    '- brutto, netto, ust: genau die im Text gedruckten Beträge — nie selbst ausrechnen. Steht kein Bruttobetrag im Text (z. B. nur netto in einer Mail): rechnung=false, hinweis „Bruttobetrag fehlt im Text“. netto/ust null, wenn nicht gedruckt.',
    '- Gutschrift, Mahnung, Angebot, Abrechnung an Mieter, Einspeisevergütung oder keine Kostenrechnung: rechnung=false.',
    '- sicher=false, wenn die Zuordnung zur Kostenart oder zum Objekt nicht klar aus dem Text folgt.',
    '- Hat die Rechnung keine Rechnungsnummer (z. B. Privatverkauf): rechnungsnummer leer lassen.',
    '- Enthält das Dokument mehrere Rechnungen (verschiedene Rechnungsnummern): rechnung=false, hinweis „mehrere Rechnungen“.',
    '- hinweis höchstens 25 Wörter, grund höchstens 10 Wörter.',
    'Antworte ausschließlich mit dem JSON-Objekt, ohne Vorrede, ohne Herleitung, ohne Markdown: {"rechnung":bool,"lieferant":"…","rechnungsnummer":"…","rechnungsdatum":"JJJJ-MM-TT","brutto":Zahl,"netto":Zahl|null,"ust":Zahl|null,',
    '"positionen":[{"kostenart":"code","umlagefaehig":bool,"betrag":Zahl,"von":"JJJJ-MM-TT","bis":"JJJJ-MM-TT","grund":"kurz"}],"sicher":bool,"hinweis":"ein Satz"}',
  ].join('\n');
}

const ISO = /^20\d\d-[01]\d-[0-3]\d$/;
const tage = (von: string, bis: string) => (Date.parse(bis) - Date.parse(von)) / 86_400_000;

/**
 * Das JSON-Objekt aus der Antwort: Trotz Anweisung stellt das Modell bei langen Belegen manchmal eine
 * Herleitung voran (Befund Trockenlauf 07.12.2026, 16 von 37). Genommen wird der letzte ```json-Block,
 * sonst der Text von der ersten „{“ bis zur letzten „}“. Ist die Antwort abgeschnitten, scheitert JSON.parse.
 */
export function jsonAus(roh: string): string {
  const bloecke = [...roh.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)];
  if (bloecke.length) return bloecke[bloecke.length - 1][1].trim();
  const a = roh.indexOf('{');
  const e = roh.lastIndexOf('}');
  return a >= 0 && e > a ? roh.slice(a, e + 1) : roh;
}

const zahlOderNull = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? Math.round(x * 100) / 100 : null);

/** Prüft die KI-Antwort deterministisch; bei Fehlern ein Grund statt einer Buchung. */
export function kiAntwortPruefen(roh: string, codes: Set<string>): { antwort: KiAntwort } | { grund: string } {
  let a: any;
  try { a = JSON.parse(jsonAus(roh)); } catch { return { grund: 'KI-Antwort nicht lesbar' }; }
  if (!a || a.rechnung !== true) return { grund: `laut KI keine Kostenrechnung${a?.hinweis ? `: ${String(a.hinweis).slice(0, 120)}` : ''}` };
  const brutto = Math.round(Number(a.brutto) * 100) / 100;
  if (!(brutto > 0)) return { grund: 'Bruttobetrag nicht lesbar' };
  if (brutto >= AUTO_GRENZE) return { grund: `Betrag ${brutto.toFixed(2)} € über der Grenze von ${AUTO_GRENZE} €` };
  if (!ISO.test(String(a.rechnungsdatum ?? ''))) return { grund: 'Rechnungsdatum nicht lesbar' };
  /* Ohne Rechnungsnummer (Privatverkauf, Befund Hilliger 07.12.2026): Ersatznummer aus dem Datum.
     Doppelt gebucht wird trotzdem nicht — die Prüfung auf gleichen Betrag (±60 Tage) greift. */
  const gelesen = String(a.rechnungsnummer ?? '').trim();
  const nr = nrNorm(gelesen).length >= 3 ? gelesen : `ohne Nr. ${a.rechnungsdatum}`;
  if (!Array.isArray(a.positionen) || !a.positionen.length || a.positionen.length > 8) return { grund: 'keine gültigen Positionen' };
  const positionen: Position[] = [];
  for (const x of a.positionen) {
    const betrag = Math.round(Number(x.betrag) * 100) / 100;
    if (!codes.has(x.kostenart)) return { grund: `unbekannte Kostenart „${String(x.kostenart).slice(0, 30)}“` };
    if (!(betrag > 0)) return { grund: 'Position ohne positiven Betrag' };
    if (!ISO.test(String(x.von)) || !ISO.test(String(x.bis)) || tage(x.von, x.bis) < 0 || tage(x.von, x.bis) > 400) return { grund: 'Leistungszeitraum ungültig' };
    positionen.push({ kostenart: x.kostenart, umlagefaehig: x.umlagefaehig === true && !NIE_UMLAGEFAEHIG.has(x.kostenart), betrag, von: x.von, bis: x.bis, grund: String(x.grund ?? '').slice(0, 120) });
  }
  const summe = Math.round(positionen.reduce((s, x) => s + x.betrag, 0) * 100) / 100;
  if (Math.abs(summe - brutto) > 0.02) return { grund: `Positionen (${summe.toFixed(2)} €) ergeben nicht den Bruttobetrag (${brutto.toFixed(2)} €)` };
  const sicher = a.sicher === true;
  // Unsicher: nicht umlagefähig buchen — im Zweifel nichts zu Lasten der Mieter (Owner 07.12.2026).
  if (!sicher) for (const x of positionen) x.umlagefaehig = false;
  return { antwort: { rechnung: true, lieferant: String(a.lieferant ?? '').slice(0, 120) || 'unbekannt', rechnungsnummer: nr.slice(0, 60),
    rechnungsdatum: a.rechnungsdatum, brutto, netto: zahlOderNull(a.netto), ust: zahlOderNull(a.ust), positionen, sicher, hinweis: String(a.hinweis ?? '').slice(0, 200) } };
}

export type TextLesen = (e: ElementStand) => Promise<string>;

/** Adresse in Vergleichsform: klein, ß→ss, „Straße/Str.“ gleich, ohne Leerzeichen und Satzzeichen
 *  (PDFs liefern Sperrschrift wie „S ch ö n h a l d e 2 8“). */
export function adressNorm(s: string): string {
  return s.toLowerCase().replace(/ß/g, 'ss').replace(/strasse|str\./g, 'str').replace(/[^a-z0-9äöü]/g, '');
}

/** Liefer-/Leistungsort-Zeilen nennen das Objekt; die Anschrift des Empfängers (Zelterweg 5) nicht. */
const ORT_ZEILE = /liefer(ort|adresse|anschrift|stelle)|verbrauchsstelle|abnahmestelle|leistungsort|einsatzort|baustelle|objekt|liegenschaft|grundstück/i;

/**
 * Objekt aus der Adresse im Belegtext — deterministisch, nie geraten (Owner-Plan: „Objekt sicher:
 * Objektadresse“). Zuerst Liefer-/Leistungsort-Zeilen (mit Folgezeile), sonst der ganze Text; nur wenn
 * genau ein Objekt passt. Nach der Hausnummer darf keine weitere Ziffer folgen, außer Postleitzahl oder Stockwerk.
 */
export function objektAusAdresse(text: string, objekte: Array<{ code: string; street: string | null; postal_code: string | null }>): string | null {
  const treffer = (stelle: string): string[] => {
    const n = adressNorm(stelle);
    return objekte.filter((o) => {
      if (!o.street) return false;
      const k = adressNorm(o.street);
      for (let i = n.indexOf(k); i >= 0; i = n.indexOf(k, i + 1)) {
        const rest = n.slice(i + k.length);
        // „Marktgasse 245“ ist nicht „Marktgasse 24“; erlaubt sind Postleitzahl und Stockwerk („19, 2.OG“).
        if (!/^\d/.test(rest) || /^\d{5}(\D|$)/.test(rest) || /^\d{1,2}(og|eg|dg|ug|ob|stock|etage|whg|wohnung)/.test(rest)) return true;
      }
      return false;
    }).map((o) => o.code);
  };
  const zeilen = text.split('\n');
  const ort = new Set<string>();
  zeilen.forEach((z, i) => { if (ORT_ZEILE.test(z)) for (const c of treffer(`${z} ${zeilen[i + 1] ?? ''}`)) ort.add(c); });
  if (ort.size === 1) return [...ort][0];
  if (ort.size > 1) return null;
  const ganz = new Set(treffer(text));
  return ganz.size === 1 ? [...ganz][0] : null;
}

/** Volltext eines Belegs: PDF-Text, bei Mail Mailtext plus alle PDF-Anhänge. Nur lesend aus der Quelle. */
export const belegText: TextLesen = async (e) => belegTextMit(e);
/** Wie belegText; mit Bildabschrift für Anhänge ohne Textebene (Owner 17.12.2026, SWT im S/MIME-Container). */
export async function belegTextMit(e: ElementStand, bildText?: (pdf: Buffer) => Promise<string>): Promise<string> {
  if (e.typ === 'mail') {
    const a = await originalAnsicht(e.kennung);
    // Alle PDF-Anhänge (Owner 07.12.2026); mehrere Rechnungen darin lehnt die KI ab.
    return `${a.text ?? ''}\n\n${await pdfAnhaengeText(e, { bildText })}`;
  }
  const d = await originalDatei(e.kennung);
  return /\.pdf$/i.test(d.name) ? pdfText(d.inhalt) : '';
}

/**
 * Erstes Lesen eines Belegs mit Herkunft (Owner 13.12.2026, `belegdaten.ts`): PDF → ZUGFeRD, Text, sonst Bildabschrift;
 * Mail → Mailtext plus PDF-Anhänge. Was hier nicht gelesen wird, kann die Rechenprüfung nicht bestehen.
 */
export async function belegLesen(e: ElementStand, bildLeser?: BildLeser, ablage?: string): Promise<Belegdaten> {
  /* Belegdatensatz (Owner 13.12.2026: „beim ersten Lesen eine Art Metadatei“): Ein PDF wird einmal gelesen —
     offene Belege prüft der Stundenlauf jede Stunde erneut, die Bildabschrift kostete dann jedes Mal. */
  const datei = ablage && e.typ !== 'mail' ? path.join(ablage, `${e.kennung.replace(/[^a-z0-9-]/gi, '')}.json`) : null;
  if (datei) {
    try {
      const alt = JSON.parse(fs.readFileSync(datei, 'utf-8')) as Belegdaten & { zeit?: string };
      return { lesart: alt.lesart, text: alt.text, eingebettet: alt.eingebettet ?? null, kostenUsd: 0 };
    } catch { /* noch nicht gelesen */ }
  }
  const d0 = await belegLesenFrisch(e, bildLeser);
  /* „leer“ nur festhalten, wenn die Bildabschrift schon versucht wurde — sonst später mit Bildleser erneut. */
  if (datei && (d0.lesart !== 'leer' || bildLeser)) {
    fs.mkdirSync(path.dirname(datei), { recursive: true });
    fs.writeFileSync(datei, JSON.stringify({ ...d0, zeit: new Date().toISOString() }));
  }
  return d0;
}

async function belegLesenFrisch(e: ElementStand, bildLeser?: BildLeser): Promise<Belegdaten> {
  if (e.typ === 'mail') {
    const text = await belegTextMit(e, bildLeser ? bildAbschrift(bildLeser) : undefined);
    return { lesart: text.replace(/\s+/g, ' ').trim().length >= TEXT_MIN ? 'text' : 'leer', text, eingebettet: null, kostenUsd: 0 };
  }
  const d = await originalDatei(e.kennung);
  if (!/\.pdf$/i.test(d.name)) return { lesart: 'leer', text: '', eingebettet: null, kostenUsd: 0 };
  return pdfLesen(Buffer.from(d.inhalt), (b) => pdfText(b), bildLeser);
}

/* ── Prüfung eines Belegs gegen die Datenbank ───────────────────────────────── */

export interface Pruefung {
  element: string;
  vorgang: string | null;
  objekt: string | null;
  titel: string;
  ergebnis: 'buchen' | 'bereits-gebucht' | 'offen' | 'nicht-betroffen';
  grund: string;
  buchung?: {
    property_id: number; lieferant: string; nr: string; datum: string; betrag: number; grundlage: string;
    /** KI hat die Kostenart bestimmt; `pruefen`: KI war unsicher (nicht umlagefähig gebucht). */
    ki: boolean; pruefen: boolean;
    /** Woraus der Betrag gelesen und geprüft wurde (fehlt: Original nicht abrufbar, Betrag aus der Bewertung). */
    lesart?: Lesart;
    positionen: Array<Position & { cost_category_id: number }>;
  };
  vorhandeneBuchung?: number;
  /** Variante A (Stufe 7): fertige Buchung, die eine Bedingung verfehlt — Vorschlag zum Bestätigen statt Buchung. */
  vorschlag?: Pruefung['buchung'];
  bankvorschlag?: number;
  /** KI aufgerufen (für Kostendeckel und Kostenprotokoll) */
  kiKosten?: number;
}

const EIGENE_ABSENDER = /^(juergen\.bickel|data|rechnung|hans\.dampf|matthias\.bauser|doris\.[a-z]+)@bikolino\.com$/i;
/** Ausschlüsse, bei denen auch die KI nicht weiterhilft: Das ist keine Kostenrechnung an das Objekt. */
const HARTER_AUSSCHLUSS = /Gutschrift|Nebenkostenabrechnung an Mieter|Ausgangsrechnung|Mahnung|Angebot/;

export interface KiZugang { ki: KiClient; textLesen?: TextLesen; /** Abschrift gescannter PDFs (Owner 13.12.2026). */ bildLeser?: BildLeser }

export async function pruefeBeleg(e: ElementStand, regeln: AusgabenRegel[], kiZugang?: KiZugang, o: { adresseSuchen?: boolean; /** Ordner der Belegdatensätze */ belegdaten?: string } = {}): Promise<Pruefung> {
  /* GMX Eltern (Owner 08.12.2026): Familienpost geht nie in die Buchhaltung der Gesellschaften —
     auch nicht, wenn die KI ein Objekt nennt oder eine Adresse passt. */
  if (e.quelle === 'gmx') {
    return { element: e.kennung, vorgang: e.vorgang ?? null, objekt: null, titel: e.titel, ergebnis: 'nicht-betroffen', grund: 'Familienpost (GMX Eltern) — nie Buchhaltung' };
  }
  const b = e.bewertung;
  let objekt = String(b?.objekt ?? '').toLowerCase() || null;
  let objektGrund = '';
  /* Ein Lesen je Prüfung: Adresse, Rechenprüfung und KI nutzen denselben Text. `textLesen` ersetzt es in Tests. */
  let gelesen: Belegdaten | null = null;
  const lies = async (): Promise<Belegdaten> => {
    if (gelesen) return gelesen;
    if (kiZugang?.textLesen) {
      const text = await kiZugang.textLesen(e);
      gelesen = { lesart: text.replace(/\s+/g, ' ').trim().length >= TEXT_MIN ? 'text' : 'leer', text, eingebettet: null, kostenUsd: 0 };
    } else gelesen = await belegLesen(e, kiZugang?.bildLeser, o.belegdaten);
    return gelesen;
  };
  if (b?.art === 'rechnung' && !objekt) {
    /* Ohne Objekt in der Bewertung: erst das vom Owner am Vorgang gesetzte Objekt, dann die Adresse im
       Beleg (Befund 07.12.2026: Hilliger-Heizöl, Lieferort Schönhalde 28 nur im PDF-Anhang). */
    if (e.vorgang) {
      const { rows } = await query<{ objekt: string | null }>(`SELECT lower(daten->>'objekt') AS objekt FROM sek_vorgaenge WHERE id = $1`, [e.vorgang]);
      if (rows[0]?.objekt) { objekt = rows[0].objekt; objektGrund = ' (Objekt vom Vorgang)'; }
    }
    if (!objekt && kiZugang && o.adresseSuchen) {
      const volltextVorab = (await lies()).text;
      const { rows: objekte } = await query<{ code: string; street: string | null; postal_code: string | null }>(
        'SELECT code, street, postal_code FROM properties WHERE code = ANY($1::text[])', [Object.keys(OBJEKT_ORDNER)]);
      objekt = objektAusAdresse(volltextVorab, objekte);
      if (objekt) objektGrund = ' (Objekt aus der Lieferadresse)';
    }
  }
  const basis: Pruefung = { element: e.kennung, vorgang: e.vorgang ?? null, objekt, titel: e.titel, ergebnis: 'nicht-betroffen', grund: '' };
  if (!b || b.art !== 'rechnung' || !objekt || !OBJEKT_ORDNER[objekt]) return { ...basis, grund: 'keine Objektrechnung' };
  const offen = (grund: string): Pruefung => ({ ...basis, ergebnis: 'offen', grund });

  const { rows: prop } = await query<{ id: number }>('SELECT id FROM properties WHERE code = $1', [objekt]);
  if (!prop[0]) return offen(`Objekt ${objekt.toUpperCase()} nicht in den Stammdaten`);
  const propertyId = prop[0].id;

  const text = `${e.titel} ${e.beleg} ${EIGENE_ABSENDER.test(e.von) ? '' : e.von}`;
  const nr = rechnungsnummerAus(b.fakten?.nummern ?? [], e.titel);

  // Doppelbuchung zuerst: Eine weitergeleitete Mail zur schon gebuchten Rechnung ist erledigt, auch ohne Betrag.
  if (nr) {
    const schon = await buchungMitNummer(propertyId, nr);
    if (schon) return { ...basis, ergebnis: 'bereits-gebucht', grund: `Rechnung ${nr} ist bereits gebucht`, vorhandeneBuchung: schon };
  }

  // Die Bezeichnungen der Beträge zählen nur für die Jahresabrechnung („abzüglich Abschläge“, „Guthaben“).
  const aus = ausschlussGrund(`${e.titel} ${e.beleg}`, (b.fakten?.betraege ?? []).map((x) => x.bezeichnung));
  if (aus && HARTER_AUSSCHLUSS.test(aus)) return offen(aus);

  const { rows: hist } = await query<FruehereBuchung>(
    `SELECT b.vendor_name AS lieferant, c.code AS kostenart, b.umlagefaehig
       FROM expense_bookings b JOIN cost_categories c ON c.id = b.cost_category_id
      WHERE b.archived_at IS NULL AND b.property_id = $1 AND b.vendor_name IS NOT NULL`, [propertyId]);

  /* 1. Fester Weg: nur ausdrückliche Ausgabenregel (Historie seit 17.12.2026 nur Vergleich, B09). */
  let grundFest = aus;
  if (!grundFest) {
    const betrag = bruttoAus(b.fakten?.betraege ?? []);
    const datum = rechnungsdatumAus(e);
    if (betrag == null) grundFest = 'Bruttobetrag nicht eindeutig';
    else if (betrag <= 0) return offen('Betrag ≤ 0 (Gutschrift?)');
    else if (betrag >= AUTO_GRENZE) return offen(`Betrag ${betrag.toFixed(2)} € über der Grenze von ${AUTO_GRENZE} €`);
    else if (!nr) grundFest = 'Rechnungsnummer nicht eindeutig';
    else if (!datum) grundFest = 'Rechnungsdatum fehlt';
    else {
      const k = kostenartBestimmen(text, objekt, betrag, datum, regeln, hist);
      if ('grund' in k) grundFest = k.grund;
      else {
        const katId = await kostenartId(k.kostenart);
        if (!katId) return offen(`Kostenart ${k.kostenart} unbekannt`);
        /* Rechenprüfung auch hier: Der Betrag stammt aus der Bewertung — er muss im Beleg selbst stehen.
           Ist das Original nicht abrufbar, bleibt es beim bisherigen Weg (Betrag aus der Bewertung). */
        let d: Belegdaten | null = null;
        try { d = await lies(); } catch { d = null; }
        const rp = d ? rechenpruefung({ brutto: betrag }, d) : null;
        if (rp) grundFest = rp;
        else {
          const p0 = await abschliessen(basis, propertyId, {
            lieferant: k.lieferant, nr, datum, betrag, grundlage: k.grundlage + objektGrund, ki: false, pruefen: false, lesart: d?.lesart,
            positionen: [{ kostenart: k.kostenart, umlagefaehig: k.umlagefaehig, betrag, von: datum, bis: datum, cost_category_id: katId }],
          });
          /* Variante A (Owner 14.12.2026): selbst gebucht wird nur ein maschinell belegter Betrag — eingebettete
             Rechnungsdaten (ZUGFeRD) oder Text mit Rechenprüfung. Original nicht lesbar oder nur Bildabschrift → Vorschlag. */
          const belegt = d && (d.lesart === 'zugferd' || d.lesart === 'text');
          const p = belegt ? p0 : alsVorschlag(p0, d ? 'Betrag nur aus der Bildabschrift (Scan)' : 'Original nicht lesbar, Betrag nur aus der Bewertung');
          return d?.kostenUsd ? { ...p, kiKosten: d.kostenUsd } : p;
        }
      }
    }
  }

  /* 2. KI-Weg: ganzer Rechnungstext, Antwort deterministisch geprüft. */
  if (!kiZugang) return offen(grundFest!);
  const d = await lies();
  const lesKosten = d.kostenUsd;
  const volltext = d.text.replace(/[ \t]+/g, ' ').trim();
  if (d.lesart === 'leer' || volltext.length < TEXT_MIN) {
    const r = offen(`${grundFest} — Rechnungstext nicht lesbar (Scan ohne Text?)${kiZugang.bildLeser ? ', auch die Bildabschrift nicht' : ''} — Betrag bitte am Original prüfen`);
    return lesKosten ? { ...r, kiKosten: lesKosten } : r;
  }
  const { rows: kats } = await query<{ id: number; code: string; name: string }>('SELECT id, code, name FROM cost_categories WHERE active ORDER BY id');
  const bisher = [...new Set(hist.map((h) => `${h.lieferant}: ${h.kostenart}${h.umlagefaehig ? '' : ' (nicht umlagefähig)'}`))].slice(0, 40);
  const nutzer = [
    `Objekt: ${objekt.toUpperCase()}`,
    bisher.length ? `Bisherige Buchungen an diesem Objekt (Lieferant: Kostenart):\n${bisher.join('\n')}` : '',
    `Dateiname/Betreff: ${maskiere(e.titel)}`,
    'Rechnungstext:',
    maskiere(volltext).slice(0, 15_000),
  ].filter(Boolean).join('\n\n');
  const antwort = await kiZugang.ki(kiSystem(kats), nutzer);
  const kiKosten = kostenUsd(antwort.tokensEin, antwort.tokensAus, antwort.cacheLesen, antwort.cacheSchreiben) + lesKosten;
  const g = kiAntwortPruefen(antwort.text, new Set(kats.map((k) => k.code)));
  if ('grund' in g) return { ...offen(`KI: ${g.grund}`), kiKosten };
  const a = g.antwort;
  /* Rechenprüfung (Owner 13.12.2026, Befund Holzmanufaktur): Brutto wörtlich im Beleg, Netto + USt = Brutto. */
  const rp = rechenpruefung({ brutto: a.brutto, netto: a.netto, ust: a.ust }, d);
  if (rp) return { ...offen(rp), kiKosten };

  const schon = await buchungMitNummer(propertyId, a.rechnungsnummer);
  if (schon) return { ...basis, ergebnis: 'bereits-gebucht', grund: `Rechnung ${a.rechnungsnummer} ist bereits gebucht`, vorhandeneBuchung: schon, kiKosten };
  const idNach = new Map(kats.map((k) => [k.code, k.id]));
  const p0 = await abschliessen(basis, propertyId, {
    lieferant: a.lieferant, nr: a.rechnungsnummer, datum: a.rechnungsdatum, betrag: a.brutto,
    lesart: d.lesart,
    grundlage: (a.sicher ? `KI aus dem Rechnungstext${a.hinweis ? ` (${a.hinweis})` : ''}` : `KI unsicher — Kostenart prüfen${a.hinweis ? ` (${a.hinweis})` : ''}`) + objektGrund,
    ki: true, pruefen: !a.sicher,
    positionen: a.positionen.map((x) => ({ ...x, cost_category_id: idNach.get(x.kostenart)! })),
  });
  /* Variante A (Owner 14.12.2026): Kostenart aus einer Regel, nicht von der KI — die KI-Lesung wird ein Vorschlag. */
  return { ...alsVorschlag(p0, a.sicher ? 'Kostenart von der KI' : 'Kostenart von der KI, unsicher'), kiKosten };
}

/**
 * Variante A (Umbau Stufe 7, Owner-Entscheidung 14.12.2026 „Variante A für Belegautomatik UND Schlussregel“):
 * Eine Buchung, die alle Prüfungen bestanden hat, aber eine der Bedingungen von A verfehlt (Betrag nicht maschinell
 * * belegt, Kostenart von der KI; die 24-h-Owner-Bedingung entfiel am 15.12.2026), wird ein Vorschlag mit „Buchen“-Knopf statt einer Buchung.
 */
export function alsVorschlag(p: Pruefung, warum: string): Pruefung {
  if (p.ergebnis !== 'buchen' || !p.buchung) return p;
  const b = p.buchung;
  const euro = (n: number) => n.toFixed(2).replace('.', ',') + ' €';
  return { ...p, ergebnis: 'offen', vorschlag: b, buchung: undefined,
    grund: `Vorschlag (${warum}): ${b.positionen.map((x) => x.kostenart).join(' + ')}, ${euro(b.betrag)}, Rechnung ${b.nr} — bitte „Buchen“ bestätigen · ${p.grund}` };
}

async function kostenartId(code: string): Promise<number | null> {
  const { rows } = await query<{ id: number }>('SELECT id FROM cost_categories WHERE code = $1', [code]);
  return rows[0]?.id ?? null;
}

async function buchungMitNummer(propertyId: number, nr: string): Promise<number | null> {
  const { rows } = await query<{ id: number }>(
    `SELECT id FROM expense_bookings WHERE archived_at IS NULL AND property_id = $1
        AND regexp_replace(lower(coalesce(invoice_number, '')), '[^a-z0-9]', '', 'g') = $2 LIMIT 1`,
    [propertyId, nrNorm(nr)]);
  return rows[0]?.id ?? null;
}

/**
 * Gemeinsame Schlussprüfung beider Wege: Doppelbuchung je Position, abgeschlossenes NK-Jahr,
 * früher zurückgenommen, passender offener Bankvorschlag.
 *
 * Doppelt ist eine Position bei gleicher Kostenart und gleichem Betrag (±60 Tage) oder bei
 * überlappendem Zeitraum, wenn BEIDE Zeiträume mindestens 28 Tage umfassen — sonst würde eine
 * eintägige Reparatur mit einem Jahreswartungsvertrag derselben Kostenart „kollidieren“.
 */
async function abschliessen(basis: Pruefung, propertyId: number, ohneObjekt: Omit<NonNullable<Pruefung['buchung']>, 'property_id'>): Promise<Pruefung> {
  const buchung = { ...ohneObjekt, property_id: propertyId };
  const offen = (grund: string): Pruefung => ({ ...basis, ergebnis: 'offen', grund });
  /* Dieselbe Rechnung (Nummer und Betrag) bei einem ANDEREN Objekt: Das Sekretariat hat zwei Belege
     verschiedenen Objekten zugeordnet (Befund 07.12.2026: Maurer 26115558 bei N24 und D4). Welches
     stimmt, entscheidet der Owner — gebucht wird nicht. */
  const { rows: anderes } = await query<{ code: string }>(
    `SELECT p.code FROM expense_bookings b JOIN properties p ON p.id = b.property_id
      WHERE b.archived_at IS NULL AND b.property_id <> $1 AND abs(b.amount_gross - $3) < 0.005
        AND regexp_replace(lower(coalesce(b.invoice_number, '')), '[^a-z0-9]', '', 'g') = $2 LIMIT 1`,
    [propertyId, nrNorm(buchung.nr), buchung.betrag]);
  if (anderes[0]) return offen(`dieselbe Rechnung ist schon bei Objekt ${anderes[0].code.toUpperCase()} gebucht — Objekt prüfen`);
  const doppelt: number[] = [];
  for (const x of buchung.positionen) {
    /* „Zeiträume getrennt“: beide Buchungen umfassen ≥ 28 Tage und überlappen nicht — dann ist gleicher
       Betrag kein Doppel (Befund 07.12.2026: Vodafone 77,97 € im Oktober und im November). */
    const { rows } = await query<{ id: number; gleicheArt: boolean; gleicherBetrag: boolean; mitNummer: boolean }>(
      `SELECT id, cost_category_id = $2 AS "gleicheArt", abs(amount_gross - $3) < 0.005 AS "gleicherBetrag",
              coalesce(invoice_number, '') <> '' AS "mitNummer" FROM expense_bookings
        WHERE archived_at IS NULL AND property_id = $1
          AND (
            (cost_category_id = $2 AND $6::date - $5::date >= 27 AND service_period_end - service_period_start >= 27
              AND daterange(service_period_start, service_period_end, '[]') && daterange($5::date, $6::date, '[]'))
            OR (abs(amount_gross - $3) < 0.005
              AND coalesce(invoice_date, payment_date, service_period_start) BETWEEN $4::date - 60 AND $4::date + 60
              AND NOT ($6::date - $5::date >= 27 AND coalesce(service_period_end - service_period_start, 0) >= 27
                       AND NOT daterange(service_period_start, service_period_end, '[]') && daterange($5::date, $6::date, '[]'))))
        ORDER BY (abs(amount_gross - $3) < 0.005) DESC, (coalesce(invoice_number, '') = '') DESC, (cost_category_id = $2) DESC LIMIT 1`,
      [propertyId, x.cost_category_id, x.betrag, buchung.datum, x.von, x.bis]);
    if (!rows[0]) continue;
    /* Gleicher Betrag unter einer ANDEREN Kostenart: Storno und Ersatzrechnung oder dieselbe Leistung
       anders eingeordnet (Befund 07.12.2026: Maurer 26115621 storniert, 26115817 gleicher Betrag). */
    if (!rows[0].gleicheArt) return offen(`gleicher Betrag ${x.betrag.toFixed(2)} € schon unter anderer Kostenart gebucht (#${rows[0].id}) — Storno/Ersatzrechnung? Bitte prüfen`);
    /* Nur überlappender Zeitraum, anderer Betrag. Trägt die vorhandene Buchung eine Rechnungsnummer, ist
       es eine andere Rechnung (gleiche Nummer fing `buchungMitNummer` ab) — z. B. ein zweiter Zähler
       (Befund 07.12.2026: L19 hat mehrere Stromzähler mit eigener Jahresabrechnung): kein Doppel.
       Ohne Nummer kann es eine anders aufgeteilte Handbuchung derselben Abrechnung sein: offen. */
    if (!rows[0].gleicherBetrag) {
      if (rows[0].mitNummer) continue;
      return offen(`Zeitraum überlappt mit Buchung #${rows[0].id} gleicher Kostenart (ohne Rechnungsnummer), anderer Betrag — schon von Hand gebucht? Bitte prüfen`);
    }
    doppelt.push(rows[0].id);
  }
  if (doppelt.length === buchung.positionen.length) {
    return { ...basis, ergebnis: 'bereits-gebucht', grund: `schon gebucht (#${doppelt[0]})`, vorhandeneBuchung: doppelt[0] };
  }
  if (doppelt.length) return offen(`teilweise schon gebucht (#${doppelt.join(', #')}) — bitte prüfen`);
  for (const jahr of new Set(buchung.positionen.map((x) => Number(x.bis.slice(0, 4))))) {
    if (await abrechnungAbgeschlossen(propertyId, jahr)) return offen(`NK-Abrechnung ${jahr} ist bereits abgeschlossen`);
  }
  const zurueck = await zurueckgenommeneBuchung(propertyId, buchung.betrag, buchung.datum);
  if (zurueck) return offen(`gleicher Betrag wurde schon einmal gebucht und zurückgenommen (#${zurueck}) — Ihre Entscheidung`);

  const { rows: bank } = await query<{ id: number }>(
    `SELECT id FROM expense_booking_proposals WHERE status = 'offen' AND property_id = $1
        AND abs(amount_gross - $2) < 0.005 AND booking_date BETWEEN $3::date - 10 AND $3::date + 60
      ORDER BY abs(booking_date - $3::date) LIMIT 1`, [propertyId, buchung.betrag, buchung.datum]);
  const arten = buchung.positionen.map((x) => x.kostenart).join(' + ');
  return { ...basis, ergebnis: 'buchen', grund: `${arten} über ${buchung.grundlage}`, buchung, bankvorschlag: bank[0]?.id };
}

/** Ist die NK-Abrechnung dieses Objekts für das Jahr schon abgeschlossen? Dann bucht die Automatik nichts mehr hinein. */
async function abrechnungAbgeschlossen(propertyId: number, jahr: number): Promise<boolean> {
  const { rows } = await query(
    `SELECT 1 FROM nk_statement_runs WHERE property_id = $1 AND period_year = $2 AND finalized_at IS NOT NULL AND superseded_at IS NULL LIMIT 1`,
    [propertyId, jahr]);
  return rows.length > 0;
}

/**
 * Eine archivierte Buchung mit gleichem Betrag am Objekt heißt: Jemand hat sie bewusst zurückgenommen
 * (Befund 07.12.2026: Pellet-Lieferung 1.695,84 € am 14.10.2026 archiviert). Die Automatik bucht sie
 * nicht wieder ein — das bleibt eine Entscheidung des Owners.
 */
async function zurueckgenommeneBuchung(propertyId: number, betrag: number, datum: string): Promise<number | null> {
  const { rows } = await query<{ id: number }>(
    `SELECT id FROM expense_bookings WHERE archived_at IS NOT NULL AND property_id = $1 AND abs(amount_gross - $2) < 0.005
        AND coalesce(invoice_date, payment_date, service_period_start) BETWEEN $3::date - 60 AND $3::date + 60 LIMIT 1`,
    [propertyId, betrag, datum]);
  return rows[0]?.id ?? null;
}

/* ── Ablage in SharePoint ───────────────────────────────────────────────────── */

export interface AblageZiel { siteId: string; driveId: string; siteName: string; driveName: string }

/** Ziel der Ablage: dieselbe Bibliothek, in der der Objektordner schon liegt. */
export async function ablageZiel(ordner: string): Promise<AblageZiel | null> {
  const { rows } = await query<{ site_id: string; drive_id: string; site_name: string; drive_name: string }>(
    `SELECT site_id, drive_id, site_name, drive_name FROM sharepoint_files
      WHERE split_part(path, '/', 1) = $1 AND missing_since IS NULL LIMIT 1`, [ordner]);
  return rows[0] ? { siteId: rows[0].site_id, driveId: rows[0].drive_id, siteName: rows[0].site_name, driveName: rows[0].drive_name } : null;
}

/** Dateiname nach Aktenplan: jjjj-mm-tt_<Kürzel> <Inhalt>.pdf, ohne Zeichen, die SharePoint ablehnt. */
export function ablageName(datum: string, objekt: string, lieferant: string, nr: string): string {
  const sauber = (s: string) => s.replace(/["*:<>?/\\|#%~&{}]+/g, ' ').replace(/\s+/g, ' ').trim();
  const kurz = sauber(lieferant).split(' ').slice(0, 3).join(' ');
  return `${datum}_${objekt.toUpperCase()} ${kurz} Rechnung ${sauber(nr)}.pdf`;
}

export type Hochladen = (ziel: AblageZiel, pfad: string, inhalt: Buffer) => Promise<{ webUrl: string; id?: string; size?: number; createdDateTime?: string; lastModifiedDateTime?: string }>;

/** Echter Upload über Microsoft Graph; vorhandene Dateien werden nie überschrieben (conflictBehavior=fail). */
export const graphHochladen: Hochladen = async (ziel, pfad, inhalt) => {
  if (inhalt.length > 4 * 1024 * 1024) throw new Error('Datei größer als 4 MB');
  const token = await graphToken(process.env.M365_TENANT_ID!, process.env.M365_CLIENT_ID!, process.env.M365_CLIENT_SECRET!);
  const teile = pfad.split('/').map(encodeURIComponent).join('/');
  const url = `https://graph.microsoft.com/v1.0/sites/${encodeURIComponent(ziel.siteId)}/drives/${encodeURIComponent(ziel.driveId)}`
    + `/root:/${teile}:/content?@microsoft.graph.conflictBehavior=fail`;
  const r = await fetch(url, { method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/pdf' }, body: new Uint8Array(inhalt), signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new Error(`SharePoint-Upload ${r.status}`);
  return r.json();
};

/**
 * Legt den Beleg ab und liefert den SharePoint-Pfad. Liegt er schon in SharePoint, bleibt er, wo er ist.
 * Liegt eine Datei mit derselben Rechnungsnummer schon im Objektordner, wird nichts hochgeladen.
 */
export async function ablegen(e: ElementStand, objekt: string, lieferant: string, nr: string, datum: string, hochladen: Hochladen,
  /** Eigene Ablage vermerken (Owner 10.12.2026) — sonst liest der Stundenlauf den Beleg als neue Post. */
  vermerken?: (x: { id?: string; hash: string; pfad: string }) => void): Promise<{ pfad: string | null; grund: string }> {
  if (e.beleg.startsWith('sharepoint:')) return { pfad: e.beleg.slice('sharepoint:'.length).replace(/^\//, ''), grund: 'liegt bereits in SharePoint' };
  const ordner = OBJEKT_ORDNER[objekt];
  const { rows: da } = await query<{ path: string }>(
    `SELECT path FROM sharepoint_files WHERE missing_since IS NULL AND (split_part(path, '/', 1) = $1 OR path LIKE 'Scans/%')
        AND regexp_replace(lower(name), '[^a-z0-9]', '', 'g') LIKE '%' || $2 || '%' LIMIT 1`, [ordner, nrNorm(nr)]);
  if (da[0]) return { pfad: da[0].path, grund: 'gleichnamige Rechnung liegt bereits in SharePoint' };

  let datei: { name: string; inhalt: Buffer };
  if (e.typ === 'mail') {
    const ansicht = await originalAnsicht(e.kennung);
    const alle = ansicht.anhaenge.filter((a) => /\.pdf$/i.test(a.name));
    // Rechnung + Prüfbericht o. ä.: abgelegt wird das eine PDF mit „Rechnung“ im Namen.
    const rechnung = alle.filter((a) => /rechnung|invoice|faktura/i.test(a.name));
    const pdfs = alle.length > 1 && rechnung.length === 1 ? rechnung : alle;
    if (pdfs.length !== 1) return { pfad: null, grund: pdfs.length ? 'mehrere PDF-Anhänge — Ablage offen' : 'kein PDF-Anhang — Ablage offen' };
    datei = await originalDatei(e.kennung, pdfs[0].nr);
  } else {
    datei = await originalDatei(e.kennung);
    if (!/\.pdf$/i.test(datei.name)) return { pfad: null, grund: 'Beleg ist kein PDF — Ablage offen' };
  }
  const ziel = await ablageZiel(ordner);
  if (!ziel) return { pfad: null, grund: `Objektordner ${ordner} nicht im SharePoint-Index — Ablage offen` };
  const pfad = `${ordner}/2-Rechnungen/${ablageName(datum, objekt, lieferant, nr)}`;
  const item = await hochladen(ziel, pfad, datei.inhalt);
  /* Vermerk direkt nach dem Hochladen, vor allem anderen: Scheitert danach etwas, ist die Datei
     trotzdem als eigene erkannt. Ein Fehler beim Vermerken darf die Buchung nicht kippen. */
  try { vermerken?.({ id: item.id, hash: quickXorHash(datei.inhalt), pfad }); } catch { /* nur Erkennung */ }
  await upsertSingleFileAfterUpload({
    name: pfad.split('/').pop()!, webUrl: item.webUrl, size: item.size ?? datei.inhalt.length,
    lastModifiedDateTime: item.lastModifiedDateTime ?? new Date().toISOString(),
    createdDateTime: item.createdDateTime ?? new Date().toISOString(), id: item.id,
    file: { mimeType: 'application/pdf' }, ...ziel, path: pfad,
  });
  return { pfad, grund: 'nach Aktenplan abgelegt' };
}

/* ── Buchen ─────────────────────────────────────────────────────────────────── */

/** Schlüssel einer Rechnung; bei mehreren Positionen je Position `:p1`, `:p2` … */
export function buchungsSchluessel(objekt: string, nr: string, position: number, anzahl: number): string {
  return `${AUTO_PRAEFIX}${objekt}:${nrNorm(nr)}${anzahl > 1 ? `:p${position + 1}` : ''}`;
}

/**
 * Bucht jede Position genau einmal (eindeutiger `source_key`), alle Positionen einer Rechnung in einer
 * Transaktion. Liefert die Buchungsnummern; `neu` = false, wenn schon alles gebucht war.
 */
export async function buchen(p: Pruefung, ablagePfad: string | null): Promise<{ ids: number[]; neu: boolean }> {
  const b = p.buchung!;
  const marke = b.pruefen ? ' Kostenart prüfen (KI unsicher, nicht umlagefähig gebucht).' : b.ki ? ' Kostenart KI.' : '';
  const ids: number[] = [];
  let neu = false;
  const c = await getClient();
  try {
    await c.query('BEGIN');
    for (const [i, x] of b.positionen.entries()) {
      const key = buchungsSchluessel(p.objekt!, b.nr, i, b.positionen.length);
      const notiz = `Automatisch gebucht (Belegautomatik) aus Vorgang ${p.vorgang ?? '–'}, Beleg ${p.element}; Kostenart über ${b.grundlage}.${marke}${x.grund ? ` Position: ${x.grund}.` : ''}`;
      const ins = await c.query<{ id: number }>(
        `INSERT INTO expense_bookings (source_key, property_id, cost_category_id, vendor_name, invoice_number, invoice_date,
                service_period_start, service_period_end, amount_gross, umlagefaehig, document_path, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (source_key) WHERE source_key IS NOT NULL DO NOTHING RETURNING id`,
        [key, b.property_id, x.cost_category_id, b.lieferant, b.nr, b.datum, x.von, x.bis, x.betrag, x.umlagefaehig, ablagePfad, notiz]);
      if (ins.rows[0]) { ids.push(ins.rows[0].id); neu = true; continue; }
      const { rows } = await c.query<{ id: number }>('SELECT id FROM expense_bookings WHERE source_key = $1', [key]);
      ids.push(rows[0].id);
    }
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    c.release();
  }
  if (neu) {
    await audit.log({
      actor: AKTEUR, module: 'assets', action: 'expense_booking.auto',
      entityType: 'expense_booking', entityId: ids.join(','),
      after: { objekt: p.objekt, nr: b.nr, betrag: b.betrag, ki: b.ki, pruefen: b.pruefen, grundlage: b.grundlage,
        positionen: b.positionen.map((x) => ({ kostenart: x.kostenart, umlagefaehig: x.umlagefaehig, betrag: x.betrag, von: x.von, bis: x.bis })),
        vorgang: p.vorgang, element: p.element },
    });
  }
  return { ids, neu };
}

/**
 * Nimmt eine automatische Buchung zurück: archiviert sie (nichts wird gelöscht) und vermerkt es am Vorgang.
 *
 * Der `source_key` bekommt den Zusatz `:zurueck-<Zeit>` — sonst könnte derselbe Schlüssel nie wieder
 * gebucht werden, wenn der Owner die Buchung später von Hand bestätigt. Ein automatisch bestätigter
 * Bankvorschlag geht wieder auf „offen“ und behält den Verweis auf die archivierte Buchung; daran
 * erkennt die Automatik, dass sie ihn nicht noch einmal bestätigen darf.
 */
export async function rueckgaengig(zustand: string, buchungId: number, akteur = 'owner'): Promise<boolean> {
  // Eine Rechnung mit mehreren Positionen (`…:p1`, `…:p2`) wird als Ganzes zurückgenommen.
  const { rows: eine } = await query<{ source_key: string | null }>(
    'SELECT source_key FROM expense_bookings WHERE id = $1 AND archived_at IS NULL', [buchungId]);
  const basisKey = eine[0]?.source_key?.startsWith(AUTO_PRAEFIX) ? eine[0].source_key.replace(/:p\d+$/, '') : null;
  const { rows } = await query<{ id: number; source_key: string }>(
    `UPDATE expense_bookings SET archived_at = now(), updated_at = now(),
            source_key = source_key || ':zurueck-' || to_char(now(), 'YYYYMMDDHH24MISS'),
            notes = coalesce(notes, '') || ' Zurückgenommen am ' || to_char(now(), 'DD.MM.YYYY') || '.'
      WHERE archived_at IS NULL
        AND ((id = $1 AND id IN (SELECT expense_booking_id FROM expense_booking_proposals WHERE entschieden_von = $3))
          OR (id = $1 AND source_key LIKE $2)
          OR ($4::text IS NOT NULL AND (source_key = $4 OR source_key LIKE $4 || ':p%')))
      RETURNING id, source_key`,
    [buchungId, `${AUTO_PRAEFIX}%`, AKTEUR, basisKey]);
  if (!rows[0]) return false;
  await query(`UPDATE expense_booking_proposals SET status = 'offen', entschieden_am = now(), entschieden_von = $2,
                      notiz = 'Automatische Bestätigung zurückgenommen', updated_at = now()
                WHERE expense_booking_id = $1 AND entschieden_von = $3`, [buchungId, akteur, AKTEUR]);
  await audit.log({ actor: akteur, module: 'assets', action: 'expense_booking.auto-undo', entityType: 'expense_booking', entityId: String(buchungId), after: { archiviert: true } });
  const { rows: vg } = await query<{ id: string }>(`SELECT id FROM sek_vorgaenge WHERE (daten->'buchung'->>'buchungId')::int = $1`, [buchungId]);
  for (const v of vg) {
    await aendereVorgang(zustand, v.id, (x) => {
      x.buchung = { ...x.buchung!, status: 'zurueckgenommen', text: `Buchung #${buchungId} zurückgenommen — bitte selbst buchen`, zeit: new Date().toISOString() };
    }, { akteur: 'belegautomatik', quelle: 'belegautomatik.zuruecknehmen' });
    await query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten) VALUES ($1,'entscheidung','dashboard',$2,$3,$4::jsonb)`,
      [v.id, akteur, `Automatische Buchung #${buchungId} zurückgenommen`, JSON.stringify({ buchungId })]);
  }
  return true;
}

/** Automatisch gebuchte Rechnungen und Bankvorschläge der letzten `tage` Tage, für die Übersicht im Dashboard. */
export async function autoBuchungen(tage: number): Promise<Array<{
  id: number; objekt: string; kostenart: string; lieferant: string | null; nr: string | null; datum: string | null;
  betrag: number; zurueckgenommen: boolean; vorgang: string | null; quelle: 'rechnung' | 'bank'; erstellt: string;
  umlagefaehig: boolean; herkunft: 'regel' | 'ki' | 'pruefen';
}>> {
  const { rows } = await query<any>(
    `SELECT b.id, upper(p.code) AS objekt, c.name AS kostenart, b.vendor_name, b.invoice_number,
            coalesce(b.invoice_date, b.payment_date)::text AS datum, b.amount_gross, b.archived_at IS NOT NULL AS zurueck,
            b.source_key, b.created_at, b.umlagefaehig, b.notes,
            (SELECT v.id FROM sek_vorgaenge v WHERE (v.daten->'buchung'->>'buchungId')::int = b.id
                OR v.id = substring(b.notes from 'aus Vorgang (v-[0-9a-f]+)') LIMIT 1) AS vorgang
       FROM expense_bookings b JOIN properties p ON p.id = b.property_id LEFT JOIN cost_categories c ON c.id = b.cost_category_id
      WHERE b.created_at > now() - make_interval(days => $1)
        AND (b.source_key LIKE $2 OR b.id IN (SELECT expense_booking_id FROM expense_booking_proposals WHERE entschieden_von = $3))
      ORDER BY b.created_at DESC`, [tage, `${AUTO_PRAEFIX}%`, AKTEUR]);
  return rows.map((r) => ({
    id: r.id, objekt: r.objekt, kostenart: r.kostenart ?? '', lieferant: r.vendor_name, nr: r.invoice_number, datum: r.datum,
    betrag: Number(r.amount_gross), zurueckgenommen: r.zurueck, vorgang: r.vorgang,
    quelle: String(r.source_key ?? '').startsWith(AUTO_PRAEFIX) ? 'rechnung' : 'bank', erstellt: new Date(r.created_at).toISOString(),
    umlagefaehig: r.umlagefaehig,
    herkunft: /Kostenart prüfen \(KI/.test(r.notes ?? '') ? 'pruefen' : /Kostenart KI\./.test(r.notes ?? '') ? 'ki' : 'regel',
  }));
}

/**
 * Tagesliste der Automatik (Variante A, Stufe 7): automatisch geschlossene Vorgänge (Schlussregel, Zahlungsabgleich,
 * Buchung nachziehen) der letzten `tage` Tage — mit aktuellem Status, damit „Wieder öffnen“ angeboten werden kann.
 */
export async function autoSchluesse(tage: number): Promise<Array<{ vorgang: string; kurz: string | null; titel: string; zeit: string; text: string; status: string }>> {
  const { rows } = await query<any>(
    /* Quelle ist das Übergangsprotokoll (uebergaenge.ts protokolliereUebergang): jeder Statuswechsel auf
       „erledigt“, den nicht der Owner ausgelöst hat und den die Tabelle nicht abgewiesen hat. */
    `SELECT e.vorgang, v.kurz, v.daten->>'titel' AS titel, e.zeit, e.daten->>'akteur' AS akteur, v.daten->>'verweis' AS verweis, v.status
       FROM sek_ereignisse e JOIN sek_vorgaenge v ON v.id = e.vorgang
      WHERE e.art = 'vermerk' AND e.akteur = 'uebergaenge' AND e.daten->>'nach' = 'erledigt'
        AND e.daten->>'akteur' <> 'owner' AND coalesce(e.daten->>'modus', '') <> 'abgewiesen'
        AND e.zeit > now() - make_interval(days => $1)
      ORDER BY e.zeit DESC LIMIT 200`, [tage]);
  return rows.map((r) => ({ vorgang: r.vorgang, kurz: r.kurz, titel: r.titel ?? '', zeit: new Date(r.zeit).toISOString(),
    text: `${r.akteur}${r.verweis ? `: ${String(r.verweis).slice(0, 240)}` : ''}`, status: r.status }));
}

/* ── Lauf ───────────────────────────────────────────────────────────────────── */

export interface LaufErgebnis { geprueft: number; gebucht: number; bereits: number; offen: number; fehler: number; zeilen: Pruefung[]; kiAufrufe: number; kostenUsd: number }

/**
 * Prüft Objektrechnungen und bucht die eindeutigen.
 *  - `seit`: nur Belege ab diesem Zeitpunkt (Stundenlauf: `AUTO_START`).
 *  - `nurOffeneVorgaenge`: Nachlauf über den Bestand offener Vorgänge.
 *  - `trocken`: nur prüfen, nichts buchen, nichts ablegen, nichts am Vorgang ändern.
 */
export async function belegautomatik(o: {
  zustand: string; seit?: string; nurOffeneVorgaenge?: boolean; trocken?: boolean;
  hochladen?: Hochladen; log?: (s: string) => void;
  /** Ordner des Dokumenten-Registers für die Vermerke eigener Ablagen; Vorgabe: neben `zustand`. */
  dokZustand?: string;
  /** KI-Kostenart (Owner 07.12.2026); ohne: nur Regel und Historie. */
  ki?: KiZugang;
  /** Höchstzahl KI-Aufrufe (Vorgabe KI_JE_LAUF; Nachlauf: unbegrenzt). */
  kiGrenze?: number;
  /** Nachlauf: nur diese Belege (vom Owner freigegebene Liste aus dem Trockenlauf). */
  nurElemente?: string[];
}): Promise<LaufErgebnis> {
  const bedingungen = [`daten->'bewertung'->>'art' = 'rechnung'`,
    `(lower(daten->'bewertung'->>'objekt') = ANY($1::text[]) OR coalesce(daten->'bewertung'->>'objekt', '') = '')`];
  const werte: unknown[] = [Object.keys(OBJEKT_ORDNER)];
  if (o.seit) { werte.push(o.seit); bedingungen.push(`daten->>'datum' >= $${werte.length}`); }
  if (o.nurElemente) { werte.push(o.nurElemente); bedingungen.push(`daten->>'kennung' = ANY($${werte.length}::text[])`); }
  if (o.nurOffeneVorgaenge) bedingungen.push(`daten->>'vorgang' IN (SELECT id FROM sek_vorgaenge WHERE status IN ('offen','wartet','ruhend'))`);
  // Dokumente vor Mails: Die weitergeleitete Mail zur selben Rechnung findet dann die Buchung schon vor.
  const { rows } = await query<{ daten: ElementStand }>(
    `SELECT daten FROM sek_elemente WHERE ${bedingungen.join(' AND ')}
      ORDER BY (daten->>'typ' = 'mail'), daten->>'datum'`, werte);
  const regeln = await ladeRegeln();
  const erg: LaufErgebnis = { geprueft: 0, gebucht: 0, bereits: 0, offen: 0, fehler: 0, zeilen: [], kiAufrufe: 0, kostenUsd: 0 };
  const kiGrenze = o.kiGrenze ?? KI_JE_LAUF;
  /* Ein Vorgang, dessen Stand sich seit der letzten KI-Prüfung nicht geändert hat, wird nicht erneut
     an die KI gegeben (Kosten): Sein Grund steht schon am Vorgang. */
  const { rows: schonGeprueft } = await query<{ id: string }>(
    `SELECT id FROM sek_vorgaenge WHERE daten->'buchung'->>'status' = 'offen' AND daten->'buchung'->>'ki' = 'true'
        AND daten->'buchung'->>'zeit' >= daten->>'aktualisiert'`);
  const kiErledigt = new Set(schonGeprueft.map((r) => r.id));
  const geplant = new Map<string, string>();   // Trockenlauf: Rechnung → Objekt, damit dieselbe Rechnung nicht zweimal als „buchen“ zählt

  for (const { daten: e } of rows) {
    erg.geprueft++;
    let p: Pruefung;
    const kiErlaubt = o.ki && erg.kiAufrufe < kiGrenze && !(e.vorgang && kiErledigt.has(e.vorgang) && !o.trocken);
    /* Adresse lesen kostet einen Abruf aus der Quelle: im Stundenlauf nur für Belege der letzten 3 Tage,
       im Nachlauf (ohne `seit`) immer. Private Rechnungen ohne Objekt bleiben so nicht ewig im Lauf. */
    const adresseSuchen = !o.seit || Date.parse(e.datum) > Date.now() - 3 * 86_400_000;
    try { p = await pruefeBeleg(e, regeln, kiErlaubt ? o.ki : undefined, { adresseSuchen, belegdaten: path.join(o.zustand, 'belegdaten') }); } catch (err: any) {
      erg.fehler++; o.log?.(`[belegautomatik] ${e.kennung}: ${String(err?.message ?? err).slice(0, 160)}`); continue;
    }
    if (p.ergebnis === 'buchen' && o.trocken) {
      // Dieselbe Rechnung über zwei Belege — im echten Lauf fängt das die Datenbankprüfung ab.
      const k = `${nrNorm(p.buchung!.nr)}:${p.buchung!.betrag.toFixed(2)}`;
      const frueher = geplant.get(k);
      if (frueher === p.objekt) p = { ...p, ergebnis: 'bereits-gebucht', grund: `Rechnung ${p.buchung!.nr} wird über einen anderen Beleg gebucht` };
      else if (frueher) p = { ...p, ergebnis: 'offen', grund: `dieselbe Rechnung ist auch Objekt ${frueher.toUpperCase()} zugeordnet — Objekt prüfen` };
      else geplant.set(k, p.objekt!);
    }
    /* Bedingung (e) „Owner-Ereignis < 24 h → nur Vorschlag“ entfällt (Owner-Freigabe 15.12.2026 23:01 „24h-Sperre überall entfernen“). */
    if (p.kiKosten != null) { erg.kiAufrufe++; erg.kostenUsd = Math.round((erg.kostenUsd + p.kiKosten) * 10000) / 10000; }
    erg.zeilen.push(p);
    if (p.ergebnis === 'offen') erg.offen++;
    if (p.ergebnis === 'bereits-gebucht') erg.bereits++;
    if (o.trocken || p.ergebnis === 'nicht-betroffen') { if (p.ergebnis === 'buchen') erg.gebucht++; continue; }

    try {
      let marke: NonNullable<Vorgang['buchung']>;
      const zeit = new Date().toISOString();
      if (p.ergebnis === 'buchen') {
        const r = await buchungAusfuehren(e, p, { zustand: o.zustand, dokZustand: o.dokZustand, hochladen: o.hochladen }, zeit);
        if (r.neu) erg.gebucht++; else erg.bereits++;
        marke = r.marke;
      } else if (p.ergebnis === 'bereits-gebucht') {
        marke = { status: 'gebucht', zeit, buchungId: p.vorhandeneBuchung, text: `✓ ${p.grund}` };
      } else {
        marke = { status: 'offen', zeit, text: `Nicht automatisch gebucht: ${p.grund}`, ki: p.kiKosten != null,
          ...(p.vorschlag ? { vorschlag: { element: e.kennung, objekt: p.objekt!, buchung: p.vorschlag, ...(p.bankvorschlag ? { bankvorschlag: p.bankvorschlag } : {}) } } : {}) };
      }
      if (p.vorgang) {
        await aendereVorgang(o.zustand, p.vorgang, (v) => {
          // Eine Buchung, die schon steht, wird nicht von einem späteren „offen“ (z. B. der Mail dazu) verdeckt.
          if (v.buchung?.status === 'gebucht' && marke.status !== 'gebucht') return false;
          // Der ausführliche Eintrag der Buchung (mit Betrag) bleibt; „bereits gebucht“ der Mail dazu ersetzt ihn nicht.
          if (v.buchung?.status === 'gebucht' && v.buchung.betrag != null && marke.betrag == null) return false;
          if (v.buchung?.status === 'zurueckgenommen') return false;
          if (v.buchung?.text === marke.text) return false;
          v.buchung = marke;
        }, { abbild: false, akteur: 'belegautomatik', quelle: 'belegautomatik.buchung' });
      }
    } catch (err: any) {
      erg.fehler++;
      o.log?.(`[belegautomatik] ${e.kennung}: ${String(err?.message ?? err).slice(0, 160)}`);
    }
  }
  return erg;
}

/** Ablegen und buchen einer geprüften Buchung — gemeinsam für die Automatik und den bestätigten Vorschlag (Stufe 7). */
export async function buchungAusfuehren(e: ElementStand, p: Pruefung, o: { zustand: string; dokZustand?: string; hochladen?: Hochladen }, zeit: string):
  Promise<{ marke: NonNullable<Vorgang['buchung']>; neu: boolean; ids: number[] }> {
  const b = p.buchung!;
  let ablage: { pfad: string | null; grund: string };
  const dokZustand = o.dokZustand ?? path.join(path.dirname(o.zustand), 'doc-register');
  const vermerken = (x: { id?: string; hash: string; pfad: string }) => vermerkeEigeneAblage(dokZustand, {
    zeit: new Date().toISOString(), quelle: 'sharepoint', id: x.id, hash: x.hash, pfad: x.pfad,
    vorgang: e.vorgang, durch: 'belegautomatik', anlass: `Rechnung ${b.nr}`,
  });
  try { ablage = await ablegen(e, p.objekt!, b.lieferant, b.nr, b.datum, o.hochladen ?? graphHochladen, vermerken); } catch (err: any) {
    ablage = { pfad: null, grund: `Ablage fehlgeschlagen: ${String(err?.message ?? err).slice(0, 80)}` };
  }
  const gebucht = await buchen(p, ablage.pfad);
  if (p.bankvorschlag && gebucht.neu) {
    await verwirf(p.bankvorschlag, `durch Rechnungsbuchung #${gebucht.ids.join(', #')} erfasst (Belegautomatik)`, AKTEUR).catch(() => {});
  }
  const euro = (n: number) => n.toFixed(2).replace('.', ',') + ' €';
  const arten = b.positionen.map((x) => `${x.kostenart}${b.positionen.length > 1 ? ` ${euro(x.betrag)}` : ''}${x.umlagefaehig ? '' : ' (nicht umlagefähig)'}`).join(' + ');
  const marke: NonNullable<Vorgang['buchung']> = {
    status: 'gebucht', zeit, buchungId: gebucht.ids[0], betrag: b.betrag, kostenart: b.positionen.map((x) => x.kostenart).join(' + '),
    ablage: ablage.pfad ?? undefined, ki: b.ki, pruefen: b.pruefen,
    text: `${ablage.pfad ? '✓ abgelegt' : `Ablage offen (${ablage.grund})`} · ✓ gebucht: ${arten}, ${euro(b.betrag)}, Rechnung ${b.nr}`
      + (b.pruefen ? ' · Kostenart bitte in der NK-Abrechnung prüfen (KI unsicher)' : b.ki ? ' · Kostenart von der KI' : '')
      + (b.lesart === 'zugferd' ? ' · Betrag aus den eingebetteten Rechnungsdaten (ZUGFeRD)' : b.lesart === 'bild' ? ' · Scan: Betrag aus der Bildabschrift, im Beleg geprüft' : ''),
  };
  return { marke, neu: gebucht.neu, ids: gebucht.ids };
}

/**
 * Owner bestätigt einen Vorschlag (Variante A, Stufe 7): dieselben Schlussprüfungen noch einmal (Doppelbuchung,
 * NK-Jahr, zurückgenommen) — die Lage kann sich seit dem Vorschlag geändert haben —, dann ablegen und buchen wie die
 * Automatik. Die Buchung steht danach in „Automatisch gebucht“ mit „Rückgängig“.
 */
export async function vorschlagBuchen(zustand: string, vorgang: string, actor: string, o: { hochladen?: Hochladen; dokZustand?: string } = {}):
  Promise<{ ok: true; buchungId: number } | { ok: false; grund: string }> {
  const { rows } = await query<{ daten: Vorgang }>(`SELECT daten FROM sek_vorgaenge WHERE id = $1 OR kurz = $1 ORDER BY (id = $1) DESC LIMIT 1`, [vorgang]);
  const v = rows[0]?.daten;
  const vs = v?.buchung?.status === 'offen' ? v.buchung.vorschlag : undefined;
  if (!v || !vs) return { ok: false, grund: 'Kein Buchungsvorschlag am Vorgang' };
  const { rows: el } = await query<{ daten: ElementStand }>(`SELECT daten FROM sek_elemente WHERE id = $1`, [vs.element]);
  if (!el[0]) return { ok: false, grund: 'Beleg nicht mehr in der Akte' };
  const e = el[0].daten;
  const b = vs.buchung as NonNullable<Pruefung['buchung']>;
  const basis: Pruefung = { element: e.kennung, vorgang: v.kennung, objekt: vs.objekt, titel: e.titel, ergebnis: 'nicht-betroffen', grund: '' };
  const { property_id, ...ohne } = b;
  const p = await abschliessen(basis, property_id, { ...ohne, grundlage: `${b.grundlage} (vom Owner bestätigt)` });
  if (p.ergebnis !== 'buchen') return { ok: false, grund: p.grund };
  const zeit = new Date().toISOString();
  const r = await buchungAusfuehren(e, p, { zustand, dokZustand: o.dokZustand, hochladen: o.hochladen }, zeit);
  await aendereVorgang(zustand, v.kennung, (x) => { x.buchung = { ...r.marke, bestaetigt: zeit }; }, { abbild: true, akteur: 'owner', quelle: 'belegautomatik.vorschlag' });
  await audit.log({ actor, module: 'sekretariat', action: 'buchung.vorschlag-bestaetigt', entityType: 'vorgang', entityId: v.kennung,
    after: { buchung: r.ids, betrag: b.betrag, nr: b.nr }, source: 'dashboard' });
  return { ok: true, buchungId: r.ids[0] };
}

/* ── Buchungsvorschläge aus Bankumsätzen ────────────────────────────────────── */

export interface VorschlagPruefung { id: number; regel: string; betrag: number; datum: string; ergebnis: 'buchen' | 'offen'; grund: string }

/**
 * Bestätigt eindeutige Bankvorschläge selbst (Plan Belegautomatik, Punkt 4). Eindeutig heißt:
 * Regel mit Sicherheit „hoch“, kein Abschlag (Leistungszeitraum „rechnungsmonat“ — die Kosten kommen
 * mit der Jahresabrechnung, beides zu buchen wäre doppelt), 0 < Betrag < Grenze, und am Objekt liegt
 * für dieselbe Kostenart weder eine Buchung mit überlappendem Zeitraum noch derselbe Betrag binnen 60 Tagen.
 */
export async function bankvorschlaegeAutomatik(o: { seit?: string; trocken?: boolean; log?: (s: string) => void; /** vom Owner ausgenommene Vorschläge (Nachlauf) */ ausser?: number[] }): Promise<{ zeilen: VorschlagPruefung[]; gebucht: number; fehler: number }> {
  const regeln = new Map((await ladeRegeln()).map((r) => [r.id, r]));
  const werte: unknown[] = [];
  let seit = '';
  if (o.seit) { werte.push(o.seit); seit = `AND created_at >= $1`; }
  const { rows } = await query<{ id: number; rule_id: string; sicherheit: string; amount_gross: string; booking_date: Date; property_id: number; cost_category_id: number; service_period_start: Date; service_period_end: Date }>(
    `SELECT id, rule_id, sicherheit, amount_gross, booking_date, property_id, cost_category_id, service_period_start, service_period_end
       FROM expense_booking_proposals
      -- expense_booking_id bei „offen“: früher bestätigt und vom Owner zurückgenommen — nie wieder automatisch.
      WHERE status = 'offen' AND expense_booking_id IS NULL ${seit} ORDER BY booking_date`, werte);
  const zeilen: VorschlagPruefung[] = [];
  let gebucht = 0, fehler = 0;
  for (const v of rows) {
    const betrag = Number(v.amount_gross);
    const datum = v.booking_date.toISOString().slice(0, 10);
    const z = (ergebnis: 'buchen' | 'offen', grund: string) => zeilen.push({ id: v.id, regel: v.rule_id, betrag, datum, ergebnis, grund });
    const regel = regeln.get(v.rule_id);
    if (o.ausser?.includes(v.id)) { z('offen', 'vom Owner ausgenommen'); continue; }
    if (v.sicherheit !== 'hoch') { z('offen', `Regel mit Sicherheit „${v.sicherheit}“`); continue; }
    if (!regel) { z('offen', 'Regel nicht mehr vorhanden'); continue; }
    if (regel.service_period === 'rechnungsmonat') { z('offen', 'Abschlag: wird mit der Jahresabrechnung erfasst'); continue; }
    if (!(betrag > 0) || betrag >= AUTO_GRENZE) { z('offen', `Betrag ${betrag.toFixed(2)} € außerhalb 0–${AUTO_GRENZE} €`); continue; }
    const { rows: konflikt } = await query<{ id: number }>(
      `SELECT id FROM expense_bookings WHERE archived_at IS NULL AND property_id = $1 AND cost_category_id = $2
          AND (daterange(service_period_start, service_period_end, '[]') && daterange($3::date, $4::date, '[]')
               OR (abs(amount_gross - $5) < 0.005
                   AND coalesce(payment_date, invoice_date, service_period_start) BETWEEN $6::date - 60 AND $6::date + 60))
        LIMIT 1`,
      [v.property_id, v.cost_category_id, v.service_period_start, v.service_period_end, betrag, datum]);
    // Buchungen aus Bestandsrechnungen (z. B. Pellet-Anfangsbestand) tragen kein Zahl-/Rechnungsdatum —
    // deshalb zählt dort der Leistungsbeginn, sonst bliebe die Doppelbuchung unerkannt (Befund 07.12.2026).
    if (konflikt[0]) { z('offen', `Zeitraum oder Betrag schon gebucht (#${konflikt[0].id})`); continue; }
    const jahr = v.service_period_start.getUTCFullYear();
    if (await abrechnungAbgeschlossen(v.property_id, jahr)) { z('offen', `NK-Abrechnung ${jahr} ist bereits abgeschlossen`); continue; }
    const zurueck = await zurueckgenommeneBuchung(v.property_id, betrag, datum);
    if (zurueck) { z('offen', `gleicher Betrag wurde schon einmal gebucht und zurückgenommen (#${zurueck}) — Ihre Entscheidung`); continue; }
    z('buchen', `Regel ${v.rule_id}`);
    if (o.trocken) continue;
    try {
      const r = await bestaetige(v.id, { notiz: 'Automatisch bestätigt (Belegautomatik).' }, AKTEUR);
      if (r && !r.bereits_bestaetigt) gebucht++;
    } catch (err: any) {
      fehler++; o.log?.(`[belegautomatik] Vorschlag ${v.id}: ${String(err?.message ?? err).slice(0, 160)}`);
    }
  }
  return { zeilen, gebucht, fehler };
}
