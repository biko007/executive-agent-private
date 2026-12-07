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
import { query, getClient } from '../../shared/db/index.js';
import * as audit from '../../shared/audit/index.js';
import { graphToken } from '../../shared/m365/index.js';
import { ladeRegeln, verwirf, bestaetige, type AusgabenRegel } from '../assets/index.js';
import { upsertSingleFileAfterUpload } from '../sharepoint/index.js';
import { originalAnsicht, originalDatei } from './original.js';
import { aendereVorgang } from './speicher.js';
import type { ElementStand, Vorgang } from './lauf.js';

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
  const [art, umlage] = [...arten.keys()][0].split('|');
  return { kostenart: art, umlagefaehig: umlage === 'true', lieferant: name, grundlage: `${passend.length} frühere Buchungen ${name}` };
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
    property_id: number; cost_category_id: number; kostenart: string; umlagefaehig: boolean;
    lieferant: string; nr: string; datum: string; betrag: number; grundlage: string;
  };
  vorhandeneBuchung?: number;
  bankvorschlag?: number;
}

const EIGENE_ABSENDER = /^(juergen\.bickel|data|rechnung|hans\.dampf|matthias\.bauser|doris\.[a-z]+)@bikolino\.com$/i;

export async function pruefeBeleg(e: ElementStand, regeln: AusgabenRegel[]): Promise<Pruefung> {
  const b = e.bewertung;
  const objekt = String(b?.objekt ?? '').toLowerCase() || null;
  const basis: Pruefung = { element: e.kennung, vorgang: e.vorgang ?? null, objekt, titel: e.titel, ergebnis: 'nicht-betroffen', grund: '' };
  if (!b || b.art !== 'rechnung' || !objekt || !OBJEKT_ORDNER[objekt]) return { ...basis, grund: 'keine Objektrechnung' };
  const offen = (grund: string): Pruefung => ({ ...basis, ergebnis: 'offen', grund });

  const { rows: prop } = await query<{ id: number }>('SELECT id FROM properties WHERE code = $1', [objekt]);
  if (!prop[0]) return offen(`Objekt ${objekt.toUpperCase()} nicht in den Stammdaten`);

  const text = `${e.titel} ${e.beleg} ${EIGENE_ABSENDER.test(e.von) ? '' : e.von}`;
  const nr = rechnungsnummerAus(b.fakten?.nummern ?? [], e.titel);

  // Doppelbuchung zuerst: Eine weitergeleitete Mail zur schon gebuchten Rechnung ist erledigt, auch ohne Betrag.
  if (nr) {
    const { rows } = await query<{ id: number }>(
      `SELECT id FROM expense_bookings WHERE archived_at IS NULL AND property_id = $1
          AND regexp_replace(lower(coalesce(invoice_number, '')), '[^a-z0-9]', '', 'g') = $2 LIMIT 1`,
      [prop[0].id, nrNorm(nr)]);
    if (rows[0]) return { ...basis, ergebnis: 'bereits-gebucht', grund: `Rechnung ${nr} ist bereits gebucht`, vorhandeneBuchung: rows[0].id };
  }

  // Die Bezeichnungen der Beträge zählen nur für die Jahresabrechnung („abzüglich Abschläge“, „Guthaben“).
  const aus = ausschlussGrund(`${e.titel} ${e.beleg}`, (b.fakten?.betraege ?? []).map((x) => x.bezeichnung));
  if (aus) return offen(aus);
  const betrag = bruttoAus(b.fakten?.betraege ?? []);
  if (betrag == null) return offen('Bruttobetrag nicht eindeutig');
  if (betrag <= 0) return offen('Betrag ≤ 0 (Gutschrift?)');
  if (betrag >= AUTO_GRENZE) return offen(`Betrag ${betrag.toFixed(2)} € über der Grenze von ${AUTO_GRENZE} €`);
  if (!nr) return offen('Rechnungsnummer nicht eindeutig');
  const datum = rechnungsdatumAus(e);
  if (!datum) return offen('Rechnungsdatum fehlt');

  const { rows: hist } = await query<FruehereBuchung>(
    `SELECT b.vendor_name AS lieferant, c.code AS kostenart, b.umlagefaehig
       FROM expense_bookings b JOIN cost_categories c ON c.id = b.cost_category_id
      WHERE b.archived_at IS NULL AND b.property_id = $1 AND b.vendor_name IS NOT NULL`, [prop[0].id]);
  const k = kostenartBestimmen(text, objekt, betrag, datum, regeln, hist);
  if ('grund' in k) return offen(k.grund);

  const { rows: kat } = await query<{ id: number }>('SELECT id FROM cost_categories WHERE code = $1', [k.kostenart]);
  if (!kat[0]) return offen(`Kostenart ${k.kostenart} unbekannt`);

  const { rows: gleich } = await query<{ id: number }>(
    `SELECT id FROM expense_bookings WHERE archived_at IS NULL AND property_id = $1 AND cost_category_id = $2
        AND abs(amount_gross - $3) < 0.005
        AND coalesce(invoice_date, payment_date, service_period_start) BETWEEN $4::date - 60 AND $4::date + 60 LIMIT 1`,
    [prop[0].id, kat[0].id, betrag, datum]);
  if (gleich[0]) return { ...basis, ergebnis: 'bereits-gebucht', grund: `gleicher Betrag ${betrag.toFixed(2)} € schon gebucht (#${gleich[0].id})`, vorhandeneBuchung: gleich[0].id };

  if (await abrechnungAbgeschlossen(prop[0].id, Number(datum.slice(0, 4)))) return offen(`NK-Abrechnung ${datum.slice(0, 4)} ist bereits abgeschlossen`);
  const zurueck = await zurueckgenommeneBuchung(prop[0].id, betrag, datum);
  if (zurueck) return offen(`gleicher Betrag wurde schon einmal gebucht und zurückgenommen (#${zurueck}) — Ihre Entscheidung`);

  const { rows: bank } = await query<{ id: number }>(
    `SELECT id FROM expense_booking_proposals WHERE status = 'offen' AND property_id = $1
        AND abs(amount_gross - $2) < 0.005 AND booking_date BETWEEN $3::date - 10 AND $3::date + 60
      ORDER BY abs(booking_date - $3::date) LIMIT 1`, [prop[0].id, betrag, datum]);

  return {
    ...basis, ergebnis: 'buchen', grund: `${k.kostenart} über ${k.grundlage}`,
    buchung: {
      property_id: prop[0].id, cost_category_id: kat[0].id, kostenart: k.kostenart, umlagefaehig: k.umlagefaehig,
      lieferant: k.lieferant, nr, datum, betrag, grundlage: k.grundlage,
    },
    bankvorschlag: bank[0]?.id,
  };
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
async function ablageZiel(ordner: string): Promise<AblageZiel | null> {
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
export async function ablegen(e: ElementStand, objekt: string, lieferant: string, nr: string, datum: string, hochladen: Hochladen): Promise<{ pfad: string | null; grund: string }> {
  if (e.beleg.startsWith('sharepoint:')) return { pfad: e.beleg.slice('sharepoint:'.length).replace(/^\//, ''), grund: 'liegt bereits in SharePoint' };
  const ordner = OBJEKT_ORDNER[objekt];
  const { rows: da } = await query<{ path: string }>(
    `SELECT path FROM sharepoint_files WHERE missing_since IS NULL AND (split_part(path, '/', 1) = $1 OR path LIKE 'Scans/%')
        AND regexp_replace(lower(name), '[^a-z0-9]', '', 'g') LIKE '%' || $2 || '%' LIMIT 1`, [ordner, nrNorm(nr)]);
  if (da[0]) return { pfad: da[0].path, grund: 'gleichnamige Rechnung liegt bereits in SharePoint' };

  let datei: { name: string; inhalt: Buffer };
  if (e.typ === 'mail') {
    const ansicht = await originalAnsicht(e.kennung);
    const pdfs = ansicht.anhaenge.filter((a) => /\.pdf$/i.test(a.name));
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
  await upsertSingleFileAfterUpload({
    name: pfad.split('/').pop()!, webUrl: item.webUrl, size: item.size ?? datei.inhalt.length,
    lastModifiedDateTime: item.lastModifiedDateTime ?? new Date().toISOString(),
    createdDateTime: item.createdDateTime ?? new Date().toISOString(), id: item.id,
    file: { mimeType: 'application/pdf' }, ...ziel, path: pfad,
  });
  return { pfad, grund: 'nach Aktenplan abgelegt' };
}

/* ── Buchen ─────────────────────────────────────────────────────────────────── */

/** Bucht genau einmal (eindeutiger `source_key`); liefert die Buchungsnummer. */
export async function buchen(p: Pruefung, ablagePfad: string | null): Promise<{ id: number; neu: boolean }> {
  const b = p.buchung!;
  const key = `${AUTO_PRAEFIX}${p.objekt}:${nrNorm(b.nr)}`;
  const notiz = `Automatisch gebucht (Belegautomatik) aus Vorgang ${p.vorgang ?? '–'}, Beleg ${p.element}; Kostenart über ${b.grundlage}.`;
  const c = await getClient();
  try {
    await c.query('BEGIN');
    const ins = await c.query<{ id: number }>(
      `INSERT INTO expense_bookings (source_key, property_id, cost_category_id, vendor_name, invoice_number, invoice_date,
              service_period_start, service_period_end, amount_gross, umlagefaehig, document_path, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$6,$6,$7,$8,$9,$10)
       ON CONFLICT (source_key) WHERE source_key IS NOT NULL DO NOTHING RETURNING id`,
      [key, b.property_id, b.cost_category_id, b.lieferant, b.nr, b.datum, b.betrag, b.umlagefaehig, ablagePfad, notiz]);
    if (!ins.rows[0]) {
      const { rows } = await c.query<{ id: number }>('SELECT id FROM expense_bookings WHERE source_key = $1', [key]);
      await c.query('COMMIT');
      return { id: rows[0].id, neu: false };
    }
    await c.query('COMMIT');
    await audit.log({
      actor: AKTEUR, module: 'assets', action: 'expense_booking.auto',
      entityType: 'expense_booking', entityId: String(ins.rows[0].id),
      after: { source_key: key, objekt: p.objekt, kostenart: b.kostenart, betrag: b.betrag, nr: b.nr, vorgang: p.vorgang, element: p.element, grundlage: b.grundlage },
    });
    return { id: ins.rows[0].id, neu: true };
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    c.release();
  }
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
  const { rows } = await query<{ id: number; source_key: string }>(
    `UPDATE expense_bookings SET archived_at = now(), updated_at = now(),
            source_key = source_key || ':zurueck-' || to_char(now(), 'YYYYMMDDHH24MISS'),
            notes = coalesce(notes, '') || ' Zurückgenommen am ' || to_char(now(), 'DD.MM.YYYY') || '.'
      WHERE id = $1 AND archived_at IS NULL
        AND (source_key LIKE $2 OR id IN (SELECT expense_booking_id FROM expense_booking_proposals WHERE entschieden_von = $3))
      RETURNING id, source_key`,
    [buchungId, `${AUTO_PRAEFIX}%`, AKTEUR]);
  if (!rows[0]) return false;
  await query(`UPDATE expense_booking_proposals SET status = 'offen', entschieden_am = now(), entschieden_von = $2,
                      notiz = 'Automatische Bestätigung zurückgenommen', updated_at = now()
                WHERE expense_booking_id = $1 AND entschieden_von = $3`, [buchungId, akteur, AKTEUR]);
  await audit.log({ actor: akteur, module: 'assets', action: 'expense_booking.auto-undo', entityType: 'expense_booking', entityId: String(buchungId), after: { archiviert: true } });
  const { rows: vg } = await query<{ id: string }>(`SELECT id FROM sek_vorgaenge WHERE (daten->'buchung'->>'buchungId')::int = $1`, [buchungId]);
  for (const v of vg) {
    await aendereVorgang(zustand, v.id, (x) => {
      x.buchung = { ...x.buchung!, status: 'zurueckgenommen', text: `Buchung #${buchungId} zurückgenommen — bitte selbst buchen`, zeit: new Date().toISOString() };
    });
    await query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten) VALUES ($1,'entscheidung','dashboard',$2,$3,$4::jsonb)`,
      [v.id, akteur, `Automatische Buchung #${buchungId} zurückgenommen`, JSON.stringify({ buchungId })]);
  }
  return true;
}

/** Automatisch gebuchte Rechnungen und Bankvorschläge der letzten `tage` Tage, für die Übersicht im Dashboard. */
export async function autoBuchungen(tage: number): Promise<Array<{
  id: number; objekt: string; kostenart: string; lieferant: string | null; nr: string | null; datum: string | null;
  betrag: number; zurueckgenommen: boolean; vorgang: string | null; quelle: 'rechnung' | 'bank'; erstellt: string;
}>> {
  const { rows } = await query<any>(
    `SELECT b.id, upper(p.code) AS objekt, c.name AS kostenart, b.vendor_name, b.invoice_number,
            coalesce(b.invoice_date, b.payment_date)::text AS datum, b.amount_gross, b.archived_at IS NOT NULL AS zurueck,
            b.source_key, b.created_at,
            (SELECT v.id FROM sek_vorgaenge v WHERE (v.daten->'buchung'->>'buchungId')::int = b.id LIMIT 1) AS vorgang
       FROM expense_bookings b JOIN properties p ON p.id = b.property_id LEFT JOIN cost_categories c ON c.id = b.cost_category_id
      WHERE b.created_at > now() - make_interval(days => $1)
        AND (b.source_key LIKE $2 OR b.id IN (SELECT expense_booking_id FROM expense_booking_proposals WHERE entschieden_von = $3))
      ORDER BY b.created_at DESC`, [tage, `${AUTO_PRAEFIX}%`, AKTEUR]);
  return rows.map((r) => ({
    id: r.id, objekt: r.objekt, kostenart: r.kostenart ?? '', lieferant: r.vendor_name, nr: r.invoice_number, datum: r.datum,
    betrag: Number(r.amount_gross), zurueckgenommen: r.zurueck, vorgang: r.vorgang,
    quelle: String(r.source_key ?? '').startsWith(AUTO_PRAEFIX) ? 'rechnung' : 'bank', erstellt: new Date(r.created_at).toISOString(),
  }));
}

/* ── Lauf ───────────────────────────────────────────────────────────────────── */

export interface LaufErgebnis { geprueft: number; gebucht: number; bereits: number; offen: number; fehler: number; zeilen: Pruefung[] }

/**
 * Prüft Objektrechnungen und bucht die eindeutigen.
 *  - `seit`: nur Belege ab diesem Zeitpunkt (Stundenlauf: `AUTO_START`).
 *  - `nurOffeneVorgaenge`: Nachlauf über den Bestand offener Vorgänge.
 *  - `trocken`: nur prüfen, nichts buchen, nichts ablegen, nichts am Vorgang ändern.
 */
export async function belegautomatik(o: {
  zustand: string; seit?: string; nurOffeneVorgaenge?: boolean; trocken?: boolean;
  hochladen?: Hochladen; log?: (s: string) => void;
}): Promise<LaufErgebnis> {
  const bedingungen = [`daten->'bewertung'->>'art' = 'rechnung'`, `lower(daten->'bewertung'->>'objekt') = ANY($1::text[])`];
  const werte: unknown[] = [Object.keys(OBJEKT_ORDNER)];
  if (o.seit) { werte.push(o.seit); bedingungen.push(`daten->>'datum' >= $${werte.length}`); }
  if (o.nurOffeneVorgaenge) bedingungen.push(`daten->>'vorgang' IN (SELECT id FROM sek_vorgaenge WHERE status IN ('offen','wartet','ruhend'))`);
  // Dokumente vor Mails: Die weitergeleitete Mail zur selben Rechnung findet dann die Buchung schon vor.
  const { rows } = await query<{ daten: ElementStand }>(
    `SELECT daten FROM sek_elemente WHERE ${bedingungen.join(' AND ')}
      ORDER BY (daten->>'typ' = 'mail'), daten->>'datum'`, werte);
  const regeln = await ladeRegeln();
  const erg: LaufErgebnis = { geprueft: 0, gebucht: 0, bereits: 0, offen: 0, fehler: 0, zeilen: [] };
  const geplant = new Set<string>();   // Trockenlauf: dieselbe Rechnung nicht zweimal als „buchen“ zählen

  for (const { daten: e } of rows) {
    erg.geprueft++;
    let p: Pruefung;
    try { p = await pruefeBeleg(e, regeln); } catch (err: any) {
      erg.fehler++; o.log?.(`[belegautomatik] ${e.kennung}: ${String(err?.message ?? err).slice(0, 160)}`); continue;
    }
    if (p.ergebnis === 'buchen' && o.trocken) {
      const k = `${p.objekt}:${nrNorm(p.buchung!.nr)}`;
      if (geplant.has(k)) p = { ...p, ergebnis: 'bereits-gebucht', grund: `Rechnung ${p.buchung!.nr} wird über einen anderen Beleg gebucht` };
      geplant.add(k);
    }
    erg.zeilen.push(p);
    if (p.ergebnis === 'offen') erg.offen++;
    if (p.ergebnis === 'bereits-gebucht') erg.bereits++;
    if (o.trocken || p.ergebnis === 'nicht-betroffen') { if (p.ergebnis === 'buchen') erg.gebucht++; continue; }

    try {
      let marke: NonNullable<Vorgang['buchung']>;
      const zeit = new Date().toISOString();
      if (p.ergebnis === 'buchen') {
        const b = p.buchung!;
        let ablage: { pfad: string | null; grund: string };
        try { ablage = await ablegen(e, p.objekt!, b.lieferant, b.nr, b.datum, o.hochladen ?? graphHochladen); } catch (err: any) {
          ablage = { pfad: null, grund: `Ablage fehlgeschlagen: ${String(err?.message ?? err).slice(0, 80)}` };
        }
        const gebucht = await buchen(p, ablage.pfad);
        if (gebucht.neu) erg.gebucht++; else erg.bereits++;
        if (p.bankvorschlag && gebucht.neu) {
          await verwirf(p.bankvorschlag, `durch Rechnungsbuchung #${gebucht.id} erfasst (Belegautomatik)`, AKTEUR).catch(() => {});
        }
        marke = {
          status: 'gebucht', zeit, buchungId: gebucht.id, betrag: b.betrag, kostenart: b.kostenart, ablage: ablage.pfad ?? undefined,
          text: `${ablage.pfad ? '✓ abgelegt' : `Ablage offen (${ablage.grund})`} · ✓ gebucht: ${b.kostenart}, ${b.betrag.toFixed(2).replace('.', ',')} €, Rechnung ${b.nr}`,
        };
      } else if (p.ergebnis === 'bereits-gebucht') {
        marke = { status: 'gebucht', zeit, buchungId: p.vorhandeneBuchung, text: `✓ ${p.grund}` };
      } else {
        marke = { status: 'offen', zeit, text: `Nicht automatisch gebucht: ${p.grund}` };
      }
      if (p.vorgang) {
        await aendereVorgang(o.zustand, p.vorgang, (v) => {
          // Eine Buchung, die schon steht, wird nicht von einem späteren „offen“ (z. B. der Mail dazu) verdeckt.
          if (v.buchung?.status === 'gebucht' && marke.status !== 'gebucht') return false;
          if (v.buchung?.status === 'zurueckgenommen') return false;
          if (v.buchung?.text === marke.text) return false;
          v.buchung = marke;
        }, { abbild: false });
      }
    } catch (err: any) {
      erg.fehler++;
      o.log?.(`[belegautomatik] ${e.kennung}: ${String(err?.message ?? err).slice(0, 160)}`);
    }
  }
  return erg;
}

/* ── Buchungsvorschläge aus Bankumsätzen ────────────────────────────────────── */

export interface VorschlagPruefung { id: number; regel: string; betrag: number; datum: string; ergebnis: 'buchen' | 'offen'; grund: string }

/**
 * Bestätigt eindeutige Bankvorschläge selbst (Plan Belegautomatik, Punkt 4). Eindeutig heißt:
 * Regel mit Sicherheit „hoch“, kein Abschlag (Leistungszeitraum „rechnungsmonat“ — die Kosten kommen
 * mit der Jahresabrechnung, beides zu buchen wäre doppelt), 0 < Betrag < Grenze, und am Objekt liegt
 * für dieselbe Kostenart weder eine Buchung mit überlappendem Zeitraum noch derselbe Betrag binnen 60 Tagen.
 */
export async function bankvorschlaegeAutomatik(o: { seit?: string; trocken?: boolean; log?: (s: string) => void }): Promise<{ zeilen: VorschlagPruefung[]; gebucht: number; fehler: number }> {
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
