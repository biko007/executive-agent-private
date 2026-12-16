/**
 * banking/quellen — Quellenregister der Zahlungskanäle und Bankordner-Lauf
 * (Owner-Freigabe 10.12.2026, Punkt 3 mit Vertiefung: „Jeder Zahlungskanal ist angebunden oder als Lücke sichtbar“).
 *
 * Register: je Quelle Art (automatisch/manuell), letzter Import, Zeitraum abgedeckt bis, Status.
 *   - automatisch: Volksbank und Kreissparkasse per FinTS (Erinnerung „Bank verbinden“ läuft wie bisher);
 *   - manuell: Mastercard …3125 dauerhaft (Owner: „Karte ...3125 werde ich immer manuell liefern“),
 *     PayPal und Revolut (beide Privatkonten, Owner 10.12.2026: keine Umwandlung, keine API, kein Aggregator), Amazon.
 * 14-Tage-Aufforderung: eine manuelle Quelle ist „fällig“, wenn ihr letzter Import 14 Tage zurückliegt
 * (nie geliefert: ab Einführung). Sichtbar auf der Statusseite und als eine Zeile im Morgenbriefing — am Tag,
 * an dem sie fällig wird, danach montags, bis geliefert ist. Kein eigenes Telegram (Telegram-Diät).
 *
 * Bankordner-Lauf (stündlich im Neuheiten-Lauf): neue CSV-Dateien in Dropbox `/Austausch/privat/Bank/` erkennen,
 * Quelle am Dateikopf bestimmen, duplikatsicher importieren (Schlüssel je Umsatz). Das Original wird nie
 * gelöscht, verschoben oder umbenannt; vermerkt wird nur im Journal `artifacts/personal/banking-quellen/importe.json`.
 * Unbekanntes Format: kein Raten — Vermerk „Format unbekannt“ (Quelle nach Dateiname, falls erkennbar),
 * die Datei dient als Muster für einen Importer.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { query } from '../../shared/db/index.js';
import { leseKartenCsv } from './kreditkarte-csv.js';
import { importiereKartenCsv, KONTO as KARTE_3125 } from './kreditkarte-import.js';
import { istPaypal, istRevolut, lesePaypal, leseRevolut } from './fremd-csv.js';
import { importiereNormiert, PAYPAL_KONTO, REVOLUT_KONTO } from './konto-import.js';

export const BANK_ORDNER = '/Austausch/privat/Bank';
export const INTERVALL_TAGE = 14;
/** Ab diesem Tag gelten nie gelieferte manuelle Quellen als fällig. */
export const EINFUEHRUNG = '2026-12-11';
export const QUELLEN_ABLAGE = path.join(process.env.HOME || '/root', '.openclaw/workspace/artifacts/personal/banking-quellen');

export interface QuelleDef {
  kennung: string; name: string; art: 'automatisch' | 'manuell';
  /** Konten in banking_accounts: Institutsname (Präfix) oder feste Kennung. Leer = noch kein Konto. */
  institut?: string; iban?: string;
  /** Dateiname enthält das Wort → Quelle (nur für Dateien ohne Importer). */
  dateiwort?: RegExp;
  importer: boolean;
  anleitung: string;
  hinweis?: string;
}

export const QUELLEN: QuelleDef[] = [
  { kennung: 'volksbank', name: 'Volksbank (FinTS)', art: 'automatisch', institut: 'Volksbank', importer: true,
    anleitung: 'Automatisch. Bei Erinnerung im Dashboard „Bank verbinden“ (pushTAN).' },
  { kennung: 'ksk', name: 'Kreissparkasse (FinTS)', art: 'automatisch', institut: 'Kreissparkasse', importer: true,
    anleitung: 'Automatisch über den Montagsabgleich.' },
  { kennung: 'mc3125', name: 'Mastercard …3125', art: 'manuell', iban: KARTE_3125.iban, importer: true,
    anleitung: 'Beim Kartenaussteller Umsätze als CSV exportieren (ab letztem Stand, Überschneidung schadet nicht) und die Datei unverändert nach Dropbox /Austausch/privat/Bank/ legen. Der Stundenlauf importiert sie.' },
  /* Dateinamen wie vom Owner am 10.12. geliefert: PayPal-Berichte „<Konto-ID>-CSR-…“, Revolut „account-statement_…“. */
  { kennung: 'paypal', name: 'PayPal', art: 'manuell', iban: PAYPAL_KONTO.iban, dateiwort: /paypal|-CSR-\d{14}|-BALANCE_RECONCILIATION_REPORT-/i, importer: true,
    anleitung: 'paypal.com → Berichte → Aktivitätenbericht (CSV), Zeitraum ab letztem Stand (Überschneidung schadet nicht). Datei unverändert nach /Austausch/privat/Bank/.',
    hinweis: 'Privatkonto, dauerhaft manuell (keine API). Bankgutschrift/Abbuchung = Ausgleich, keine Ausgabe.' },
  { kennung: 'revolut', name: 'Revolut', art: 'manuell', iban: REVOLUT_KONTO.iban, dateiwort: /revolut|^account-statement_/i, importer: true,
    anleitung: 'Revolut-App → Konto → Kontoauszug → Format CSV, Zeitraum ab letztem Stand. Datei unverändert nach /Austausch/privat/Bank/.',
    hinweis: 'Privatkonto (Tarif Metal), dauerhaft manuell; ein Aggregator nur mit eigener Freigabe. Einzahlung (Aufladung) = Ausgleich, keine Ausgabe.' },
  { kennung: 'amazon', name: 'Amazon', art: 'manuell', dateiwort: /amazon/i, importer: false,
    anleitung: 'Bestell- bzw. Zahlungsübersicht als CSV, ab letztem Stand. Datei mit „amazon“ im Namen nach /Austausch/privat/Bank/.',
    hinweis: 'Erste Datei dient als Muster für den Import.' },
];

export type ImportStatus = 'importiert' | 'bereits-importiert' | 'format-unbekannt' | 'kein-umsatz' | 'fehler';
const FERTIG: ImportStatus[] = ['importiert', 'bereits-importiert', 'kein-umsatz'];
export interface JournalEintrag {
  datei: string; groesse: number; geaendert: string; sha256: string; quelle: string | null; zeit: string;
  status: ImportStatus; gelesen?: number; neu?: number; vorhanden?: number; meldung?: string;
}

const journalDatei = (ablage: string) => path.join(ablage, 'importe.json');
export function leseJournal(ablage = QUELLEN_ABLAGE): JournalEintrag[] {
  try { return JSON.parse(fs.readFileSync(journalDatei(ablage), 'utf-8')); } catch { return []; }
}
function schreibeJournal(ablage: string, j: JournalEintrag[]): void {
  fs.mkdirSync(ablage, { recursive: true });
  const tmp = `${journalDatei(ablage)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(j, null, 1));
  fs.renameSync(tmp, journalDatei(ablage));
}

const tag = (iso: string) => iso.slice(0, 10);
const plusTage = (datum: string, n: number) => new Date(Date.parse(`${datum}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const tageZwischen = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);

export type QuellenStatus = 'ok' | 'faellig' | 'luecke' | 'veraltet' | 'format-offen';
export interface QuelleStand {
  kennung: string; name: string; art: QuelleDef['art']; letzterImport: string | null; abgedecktBis: string | null;
  status: QuellenStatus; statusText: string; faelligAb: string | null; anleitung: string; hinweis?: string;
  dateienOhneImporter: string[];
}

/** Status einer Quelle (rein, getestet). */
export function bewerte(def: QuelleDef, letzterImport: string | null, abgedecktBis: string | null, dateienOhneImporter: string[], heute: string): QuelleStand {
  const basis = { kennung: def.kennung, name: def.name, art: def.art, letzterImport, abgedecktBis, anleitung: def.anleitung, hinweis: def.hinweis, dateienOhneImporter };
  if (def.art === 'automatisch') {
    if (!letzterImport) return { ...basis, status: 'luecke', statusText: 'noch nie abgerufen', faelligAb: null };
    const alt = tageZwischen(tag(letzterImport), heute);
    return alt <= 7 ? { ...basis, status: 'ok', statusText: `automatisch, zuletzt vor ${alt} T.`, faelligAb: null }
      : { ...basis, status: 'veraltet', statusText: `letzter Abruf vor ${alt} Tagen – Bank verbinden`, faelligAb: null };
  }
  /* Manuell: Abstand ab letzter Lieferung (auch einer Datei, für die der Importer noch fehlt). */
  const geliefert = [letzterImport].filter(Boolean).map((x) => tag(x!)).sort().pop() ?? null;
  const faelligAb = geliefert ? plusTage(geliefert, INTERVALL_TAGE) : EINFUEHRUNG;
  if (dateienOhneImporter.length) {
    return { ...basis, status: 'format-offen', statusText: `${dateienOhneImporter.length} Datei(en) in unbekanntem Format – Importer fehlt`, faelligAb };
  }
  if (!geliefert) return { ...basis, status: heute >= faelligAb ? 'faellig' : 'luecke', statusText: 'nicht angebunden – noch nie geliefert', faelligAb };
  if (heute >= faelligAb) return { ...basis, status: 'faellig', statusText: `fällig seit ${faelligAb} (letzte Lieferung ${geliefert})`, faelligAb };
  return { ...basis, status: 'ok', statusText: `geliefert ${geliefert}, nächste Lieferung ab ${faelligAb}`, faelligAb };
}

export async function quellenStand(jetzt = new Date(), ablage = QUELLEN_ABLAGE): Promise<{ stand: string; ordner: string; quellen: QuelleStand[]; journal: JournalEintrag[] }> {
  const heute = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(jetzt);
  const journal = leseJournal(ablage);
  const quellen: QuelleStand[] = [];
  for (const def of QUELLEN) {
    let letzter: string | null = null;
    let bis: string | null = null;
    if (def.institut || def.iban) {
      const { rows } = await query<{ letzter: Date | null; bis: Date | null }>(
        `SELECT max(t.imported_at) AS letzter, max(t.booking_date) AS bis
           FROM banking_transactions t JOIN banking_accounts a ON a.id = t.account_id JOIN banking_institutions i ON i.id = a.institution_id
          WHERE a.status = 'active' AND coalesce(a.account_type, '') <> 'familie' AND t.duplicate_of IS NULL
            AND ${def.iban ? 'a.iban = $1' : 'i.name LIKE $1'}`, [def.iban ?? `${def.institut}%`]);
      letzter = rows[0]?.letzter ? new Date(rows[0].letzter).toISOString() : null;
      bis = rows[0]?.bis ? new Date(rows[0].bis).toISOString().slice(0, 10) : null;
    }
    /* Lieferzeit aus dem Journal zählt mit: imported_at kann bei Rückimporten auf das Buchungsdatum gesetzt sein. */
    /* Fehler und Summenberichte ohne Einzelumsätze zählen nicht als Lieferung. */
    const eigene = journal.filter((j) => j.quelle === def.kennung && j.status !== 'fehler' && j.status !== 'kein-umsatz');
    const geliefert = eigene.map((j) => j.zeit).sort().pop() ?? null;
    if (geliefert && (!letzter || geliefert > letzter)) letzter = geliefert;
    /* Ungelesene Dateien nach dem letzten erfolgreichen Import (neues Format, noch kein Importer). */
    const letzterErfolg = eigene.filter((j) => j.status === 'importiert' || j.status === 'bereits-importiert').map((j) => j.zeit).sort().pop() ?? '';
    const ohne = eigene.filter((j) => j.status === 'format-unbekannt' && j.zeit > letzterErfolg
      && !journal.some((k) => k.datei === j.datei && FERTIG.includes(k.status) && k.zeit > j.zeit)).map((j) => j.datei);
    quellen.push(bewerte(def, letzter, bis, ohne, heute));
  }
  return { stand: jetzt.toISOString(), ordner: BANK_ORDNER, quellen, journal: journal.slice(-20) };
}

/** Briefingzeile: am Tag, an dem eine Quelle fällig wird, sonst montags; nur fällige manuelle Quellen. */
export function quellenZeile(q: QuelleStand[], heute: string, wochentag: number, link: string): string | null {
  const faellig = q.filter((x) => x.art === 'manuell' && x.status === 'faellig');
  if (!faellig.length) return null;
  if (wochentag !== 1 && !faellig.some((x) => x.faelligAb === heute)) return null;
  return `🏦 Umsätze liefern: ${faellig.map((x) => x.name).join(', ')} → ${link}`;
}

export type Format = 'mc3125' | 'paypal' | 'revolut' | 'kein-umsatz';
/** Quelle einer Datei am Inhalt bestimmen (rein, getestet). Kein Raten: unbekannter Kopf → null. */
export function formatErkennen(text: string): Format | null {
  if (istPaypal(text)) return 'paypal';
  if (istRevolut(text)) return 'revolut';
  /* PayPal-Saldenabgleich (Zeilenkennungen RH/RD/RF): Summenbericht ohne Einzelumsätze. */
  if (/^\uFEFF?"RH","Name des Berichts"/.test(text)) return 'kein-umsatz';
  try {
    const z = leseKartenCsv(text);
    return z.length && z.every((x) => x.kontoEnde === KARTE_3125.nummer) ? 'mc3125' : null;
  } catch (e: any) {
    if (/^Unbekannter Kopf/.test(String(e?.message))) return null;
    throw e; // Kopf passt, Inhalt kaputt → Fehler, nicht „unbekannt“
  }
}

export interface OrdnerAdapter {
  listFolder(p: string): Promise<{ tag: string; pathDisplay: string; name: string; size: number; serverModified?: string }[]>;
  downloadFile(p: string): Promise<Buffer>;
}

/**
 * Ein Lauf über den Bankordner. Eine Datei, die mit gleicher Größe und gleichem Änderungsdatum schon im Journal
 * steht, wird nicht erneut geladen. Ladefehler werden nicht vermerkt (nächster Lauf versucht es wieder).
 */
export async function bankOrdnerLauf(o: { adapter: OrdnerAdapter; jetzt?: Date; ablage?: string; log?: (s: string) => void;
  importieren?: typeof importiereKartenCsv }): Promise<{ geprueft: number; neu: JournalEintrag[] }> {
  const ablage = o.ablage ?? QUELLEN_ABLAGE;
  const imp = o.importieren ?? importiereKartenCsv;
  const journal = leseJournal(ablage);
  const eintraege = (await o.adapter.listFolder(BANK_ORDNER)).filter((e) => e.tag === 'file' && /\.csv$/i.test(e.name));
  const neu: JournalEintrag[] = [];
  for (const e of eintraege) {
    const geaendert = e.serverModified ?? '';
    /* Fertige Vermerke überspringen. „Format unbekannt“ und „Fehler“ werden erneut geprüft — ein neuer Importer
       (Befund 10.12.2026: PayPal/Revolut lagen vor dem Importer im Ordner) soll sie ohne Handgriff übernehmen. */
    const gleich = journal.filter((j) => j.datei === e.pathDisplay && j.groesse === e.size && j.geaendert === geaendert);
    if (gleich.some((j) => FERTIG.includes(j.status))) continue;
    const vorherStatus = gleich.length ? gleich[gleich.length - 1].status : null;
    let roh: Buffer;
    try { roh = await o.adapter.downloadFile(e.pathDisplay); }
    catch (err: any) { o.log?.(`bankordner: ${e.name} nicht ladbar: ${String(err?.message ?? err).slice(0, 120)}`); continue; }
    const sha256 = crypto.createHash('sha256').update(roh).digest('hex');
    const basis = { datei: e.pathDisplay, groesse: e.size, geaendert, sha256, zeit: (o.jetzt ?? new Date()).toISOString() };
    let eintrag: JournalEintrag;
    try {
      const vorher = await query<{ n: string }>(`SELECT count(*) AS n FROM banking_transactions WHERE raw_payload->>'datei_sha256' = $1`, [sha256]);
      /* Kartenaussteller liefert Latin-1, PayPal/Revolut UTF-8. */
      const utf8 = roh.toString('utf-8');
      const format = istPaypal(utf8) || istRevolut(utf8) || /^\uFEFF?"RH"/.test(utf8) ? formatErkennen(utf8) : formatErkennen(new TextDecoder('latin1').decode(roh));
      if (format === 'kein-umsatz') {
        eintrag = { ...basis, quelle: QUELLEN.find((q) => q.dateiwort?.test(e.name))?.kennung ?? null, status: 'kein-umsatz', meldung: 'Summenbericht ohne Einzelumsätze – nicht importiert' };
      } else if (format && Number(vorher.rows[0]?.n) > 0) {
        /* Inhalt schon importiert (z. B. Erstimport vom 10.12. per Skript) — nur vermerken. */
        eintrag = { ...basis, quelle: format, status: 'bereits-importiert', neu: 0, vorhanden: Number(vorher.rows[0].n) };
      } else if (format === 'paypal' || format === 'revolut') {
        const gelesen = format === 'paypal' ? lesePaypal(utf8) : leseRevolut(utf8);
        const r = await importiereNormiert(format === 'paypal' ? PAYPAL_KONTO : REVOLUT_KONTO, gelesen, `dropbox:${e.pathDisplay}`, sha256, { actor: 'bankordner', jetzt: o.jetzt });
        eintrag = { ...basis, quelle: format, status: 'importiert', gelesen: r.gelesen, neu: r.neu, vorhanden: r.vorhanden,
          meldung: Object.keys(r.uebersprungen).length ? `übersprungen: ${Object.entries(r.uebersprungen).map(([k, v]) => `${k} ${v}`).join(', ')}` : undefined };
      } else if (format === 'mc3125') {
        const r = await imp(roh, `dropbox:${e.pathDisplay}`, { actor: 'bankordner' });
        eintrag = { ...basis, quelle: 'mc3125', status: 'importiert', gelesen: r.gelesen, neu: r.neu + r.vormerkungGebucht, vorhanden: r.vorhanden };
      } else {
        const def = QUELLEN.find((q) => q.dateiwort?.test(e.name));
        eintrag = { ...basis, quelle: def?.kennung ?? null, status: 'format-unbekannt', meldung: 'Dateikopf keiner bekannten Quelle – Importer fehlt' };
      }
    } catch (err: any) {
      eintrag = { ...basis, quelle: null, status: 'fehler', meldung: String(err?.message ?? err).slice(0, 200) };
    }
    if (vorherStatus === eintrag.status) continue; // unverändert unbekannt/fehlerhaft: kein neuer Vermerk je Stunde
    journal.push(eintrag);
    neu.push(eintrag);
    schreibeJournal(ablage, journal);
    o.log?.(`bankordner: ${e.name} → ${eintrag.status}${eintrag.neu != null ? ` (neu ${eintrag.neu})` : ''}`);
  }
  return { geprueft: eintraege.length, neu };
}
