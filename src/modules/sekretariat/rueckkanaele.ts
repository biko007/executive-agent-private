/**
 * sekretariat/rueckkanaele — die zwei letzten offenen Rückkanäle (Owner 09.12.2026, CLAUDE.md
 * „jeder nächste Schritt braucht seinen Rückkanal“):
 *
 *   1. Buchung in bikosoc: Ein Beleg wurde nicht von der Belegautomatik gebucht, sondern auf anderem Weg
 *      (Kostenbuchung im Objekt-Reiter, bestätigter Buchungsvorschlag aus dem Bankumsatz, Buchung durch cc
 *      im Auftrag). Der Vorgang sagte weiter „Beleg buchen“. Jetzt: Buchung zuordnen → `buchung` mit
 *      `quelle: 'bikosoc'`; den Schritt schreibt danach `buchungenNachziehen` neu (ein Weg für alle).
 *   2. Kalender: Schritt „Termin … im Kalender eintragen“ — steht der Termin im Kalender (M365
 *      juergen.bickel@, nur lesend), ist das erledigt.
 *
 * Beide nur bei eindeutigem Treffer; sonst geschieht nichts.
 */
import { query } from '../../shared/db/index.js';
import { log as auditLog } from '../../shared/audit/index.js';
import { aendereVorgang, schreibeAbbild } from './speicher.js';
import { kurzfassungKuerzen } from './schema.js';
import {
  anwenden, belegBetraege, betraegeAusText, neuerSchritt, norm, tatsachenVon, unterscheidendeWorte,
  type AbgleichOptionen, type ElementAuszug,
} from './zahlungsabgleich.js';
import type { Vorgang } from './lauf.js';

const TAG = 86_400_000;
const cent = (b: number) => Math.round(Math.abs(b) * 100);
const euro = (b: number) => `${b.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

/* ---------------------------------------------------------------- 1. Buchung in bikosoc */

export interface Fremdbuchung {
  id: number; objekt: string; lieferant: string; nr: string; betrag: number; erstellt: string; notiz: string;
  /** Kurzbezeichnung des Vorgangs, an dem die Buchung schon hängt (Doppelvorgang). */
  anderer?: string | null;
  /** Belegpfad der Buchung: gesetzt = Beleg ist auch abgelegt. */
  ablage?: string | null;
}

/** Schritt verlangt eine Buchung (buchen, Buchungsvorschlag, verbuchen). */
export const BUCHUNG_VERLANGT = /buch(en|ung)|verbuch/i;

const nrNorm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Buchungen zu einem Vorgang, leer wenn nichts eindeutig ist. Rein (getestet).
 *   - Rechnungsnummer (mind. 5 Zeichen, mit Ziffer) steht im Vorgang (Titel, Schritt, Belegtitel, Nummern): alle
 *     solchen Buchungen (ein Vorgang kann mehrere Rechnungen sammeln);
 *   - sonst: Betrag auf den Cent gleich dem Hauptbetrag UND ein unterscheidendes Wort im Lieferanten/der Notiz UND
 *     gebucht frühestens 5 Tage vor dem ersten Beleg mit diesem Betrag (sonst nähme ein Monatsabo den Vormonat);
 *     nur bei genau einem Kandidaten.
 * Eine Buchung darf schon an einem anderen Vorgang hängen (Befund 09.12.2026: Doppelvorgänge Maurer MG24,
 * Heizöl S28 — der zweite Vorgang sagte weiter „buchen“).
 */
export function findeBuchungen(
  m: {
    /** Titel und Kurzbezeichnung: eine Rechnungsnummer hier ist eindeutig. */
    kopf: string;
    /** Schritt, Belegtitel, Nummern aus den Belegen: hier genügt die Nummer nur zusammen mit einem passenden Betrag. */
    text: string; nummern: string[];
    betraege: Map<number, { frueh: string; spaet: string }>;
    /** Alle Beträge der Belege und des Schritts (Cent). */
    alleBetraege: Set<number>;
    worte: string[]; erstellt: string;
  },
  buchungen: Fremdbuchung[],
): Fremdbuchung[] {
  /* Ganze Zeichenfolgen („341-R0050“) und ihre Teile zwischen Bindestrichen (Kurzbezeichnung „MG24-Rechnung-26115817-Maurer“). */
  const nummernIn = (t: string[]) => new Set(t.flatMap((x) => x.match(/[A-Za-z0-9][A-Za-z0-9\-/.]{3,}/g) ?? [])
    .flatMap((z) => [z, ...z.split('-')]).map(nrNorm)
    .filter((n) => n.length >= 5 && /\d/.test(n)));
  const imKopf = nummernIn([m.kopf]);
  const imText = new Set([...nummernIn([m.text]), ...m.nummern.map(nrNorm)]);
  const gueltigeNr = (b: Fremdbuchung) => !/^ohne/i.test(b.nr.trim()) && nrNorm(b.nr).length >= 5;
  const perNummer = buchungen.filter((b) => {
    if (!gueltigeNr(b) || Date.parse(b.erstellt) < Date.parse(m.erstellt) - 365 * TAG) return false;
    const nr = nrNorm(b.nr);
    return imKopf.has(nr) || (imText.has(nr) && m.alleBetraege.has(cent(b.betrag)));
  });
  /* Mehr als drei Rechnungen: ein Sammeldokument (NK-Abrechnung, Kontoliste) nennt fremde Rechnungen — nicht zuordnen
     (Befund Trockenlauf 09.12.2026: MG24-NK2025-Casameta mit sechs Rechnungen der Abrechnung). */
  if (perNummer.length > 3) return [];
  if (perNummer.length) return perNummer;
  const perBetrag = buchungen.filter((b) => {
    const beleg = m.betraege.get(cent(b.betrag));
    if (!beleg || Date.parse(b.erstellt) < Date.parse(beleg.frueh) - 5 * TAG) return false;
    const text = norm(`${b.lieferant} ${b.notiz}`);
    return m.worte.some((w) => text.includes(w));
  });
  return perBetrag.length === 1 ? perBetrag : [];
}

export function buchungText(b: Fremdbuchung): string {
  return [b.objekt, b.lieferant, b.nr && `Rechnung ${b.nr}`, `${euro(b.betrag)} brutto`, `Buchung #${b.id}`,
    b.ablage ? `Beleg abgelegt (${b.ablage.split('/').slice(-2).join('/')})` : 'Ablage nicht vermerkt',
    b.anderer && `gebucht über Vorgang ${b.anderer}`].filter(Boolean).join(', ');
}

/** Buchungen in bikosoc (nicht von der Belegautomatik am Vorgang vermerkt) den offenen Vorgängen zuordnen. */
export async function fremdbuchungenAbgleichen(o: AbgleichOptionen): Promise<{ zugeordnet: number }> {
  const log = o.log ?? (() => {});
  const zeit = (o.jetzt ?? new Date()).toISOString();
  const { rows: vorgaenge } = await query<{ daten: Vorgang }>(
    `SELECT daten FROM sek_vorgaenge WHERE status IN ('offen','wartet','freigegeben','ruhend')
        AND coalesce(daten->'buchung'->>'status','') NOT IN ('gebucht','zurueckgenommen')`);
  const kandidatenV = vorgaenge.map((r) => r.daten).filter((v) => BUCHUNG_VERLANGT.test(`${v.naechsterSchritt} ${v.kurzfassung ?? ''}`));
  if (!kandidatenV.length) return { zugeordnet: 0 };
  const { rows: elemente } = await query<ElementAuszug & { nummern: string[] | null; titel: string | null }>(
    `SELECT daten->>'vorgang' AS vorgang, daten->>'datum' AS datum, daten->>'von' AS von,
            daten->'bewertung'->'fakten'->'betraege' AS betraege, daten->'bewertung'->'fakten'->'nummern' AS nummern, daten->>'titel' AS titel
       FROM sek_elemente WHERE daten->>'vorgang' = ANY($1::text[])`, [kandidatenV.map((v) => v.kennung)]);
  /* Alle Buchungen der letzten 400 Tage; hängt eine schon an einem anderen Vorgang, wird er genannt. */
  const { rows: roh } = await query<{ id: number; objekt: string | null; vendor_name: string | null; invoice_number: string | null; amount_gross: string; created_at: Date; notes: string | null; anderer: string | null; document_path: string | null }>(
    `SELECT b.id, upper(p.code) AS objekt, b.vendor_name, b.invoice_number, b.amount_gross, b.created_at, b.notes, b.document_path,
            (SELECT coalesce(v.daten->>'kurz', v.id) FROM sek_vorgaenge v WHERE (v.daten->'buchung'->>'buchungId')::int = b.id LIMIT 1) AS anderer
       FROM expense_bookings b LEFT JOIN properties p ON p.id = b.property_id
      WHERE b.archived_at IS NULL AND b.created_at > now() - interval '400 days'`);
  const buchungen: Fremdbuchung[] = roh.map((r) => ({
    id: Number(r.id), objekt: r.objekt ?? '', lieferant: r.vendor_name ?? '', nr: r.invoice_number ?? '',
    betrag: Number(r.amount_gross), erstellt: new Date(r.created_at).toISOString(), notiz: r.notes ?? '', anderer: r.anderer, ablage: r.document_path,
  }));
  let zugeordnet = 0;
  for (const v of kandidatenV) {
    const eigene = elemente.filter((e) => e.vorgang === v.kennung);
    const treffer = findeBuchungen({
      kopf: `${v.titel} ${v.kurz ?? ''}`,
      text: [v.naechsterSchritt, ...eigene.map((e) => e.titel ?? '')].join(' '),
      nummern: eigene.flatMap((e) => (e.nummern ?? []).map((n) => String(n).replace(/^[^:]*:\s*/, ''))),
      alleBetraege: new Set([...eigene.flatMap((e) => (e.betraege ?? []).map((x) => cent(Number(x.betrag) || 0))),
        ...betraegeAusText(v.naechsterSchritt).map(cent)]),
      betraege: belegBetraege(v, eigene), worte: unterscheidendeWorte(v, eigene.map((e) => e.von ?? '')), erstellt: v.erstellt,
    }, buchungen);
    if (!treffer.length) continue;
    const text = treffer.map(buchungText).join('; ');
    if (o.trocken) { log(`[trocken] Buchung bikosoc ${v.kurz ?? v.kennung}: ${text}`); zugeordnet++; continue; }
    /* Nur vermerken; den Schritt schreibt buchungenNachziehen (läuft direkt danach) wie bei der Belegautomatik neu.
       buchungId nur, wenn die Buchung noch keinem Vorgang gehört — sonst bliebe die Rücknahme dort eindeutig. */
    const eigen = treffer.find((b) => !b.anderer);
    await aendereVorgang(o.zustand, v.kennung, (x) => {
      x.buchung = { status: 'gebucht', text, zeit, ...(eigen ? { buchungId: eigen.id } : {}),
        betrag: treffer.reduce((a, b) => a + b.betrag, 0), quelle: 'bikosoc' };
    }, { abbild: false, akteur: 'zahlungsabgleich', quelle: 'rueckkanaele.fremdbuchung' });
    await auditLog({ actor: 'system', module: 'sekretariat', action: 'vorgang.buchung-bikosoc', entityType: 'vorgang', entityId: v.kennung,
      after: { buchungen: treffer.map((b) => b.id) }, source: 'rueckkanaele' });
    zugeordnet++;
    log(`[sekretariat] Buchung in bikosoc erkannt ${v.kurz ?? v.kennung}: ${text}`);
  }
  return { zugeordnet };
}

/* ---------------------------------------------------------------- 2. Kalender */

export interface KalenderTermin { id: string; betreff?: string; text: string; startUtc?: string; ganztags?: boolean }
export type KalenderLesen = (vonIso: string, bisIso: string) => Promise<KalenderTermin[]>;

/** Schritt verlangt einen Kalendereintrag. */
export const KALENDER_VERLANGT = /(kalender|termin)[^.;]{0,160}(eintrag|eintragen|anleg|vormerk|notier|blocken)|(eintrag|anleg|vormerk)[^.;]{0,60}kalender/i;

const MONATE_TAGE = (j: number, m: number, t: number) => `${j}-${String(m).padStart(2, '0')}-${String(t).padStart(2, '0')}`;

/** Erstes Datum im Satz mit dem Kalender-/Terminwunsch (ISO oder TT.MM.[JJJJ]); ohne Jahr das nächstliegende. */
export function terminDatum(schritt: string, heute: string): string | null {
  const satz = String(schritt ?? '').split(/(?<=[.;])\s+(?=[A-ZÄÖÜ0-9])/).find((s) => KALENDER_VERLANGT.test(s)) ?? '';
  const iso = satz.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const de = satz.match(/\b(\d{1,2})\.(\d{1,2})\.(20\d{2})?/);
  if (!de) return null;
  const t = Number(de[1]), m = Number(de[2]);
  if (t < 1 || t > 31 || m < 1 || m > 12) return null;
  if (de[3]) return MONATE_TAGE(Number(de[3]), m, t);
  const j = Number(heute.slice(0, 4));
  const kand = MONATE_TAGE(j, m, t);
  /* Ohne Jahr: liegt das Datum mehr als 60 Tage zurück, ist das nächste Jahr gemeint. */
  return Date.parse(kand) < Date.parse(heute) - 60 * TAG ? MONATE_TAGE(j + 1, m, t) : kand;
}

const berlinTag = (utc: string) => new Date(utc).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
const berlinZeit = (utc: string) => new Date(utc).toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' });

/** Eindeutiger Kalendertermin am Datum, dessen Betreff/Text ein unterscheidendes Wort des Vorgangs trägt. Rein (getestet). */
export function findeTermin(worte: string[], datum: string, termine: KalenderTermin[]): KalenderTermin | null {
  if (!worte.length) return null;
  const treffer = termine.filter((e) => {
    if (!e.startUtc) return false;
    const tag = e.ganztags ? e.startUtc.slice(0, 10) : berlinTag(e.startUtc);
    if (tag !== datum) return false;
    const roh = norm(`${e.betreff ?? ''} ${String(e.text ?? '').replace(/<[^>]+>/g, ' ').slice(0, 2000)}`);
    const dicht = roh.replace(/[^a-z0-9]/g, '');
    return worte.some((w) => roh.includes(w) || dicht.includes(w));
  });
  return treffer.length === 1 ? treffer[0] : null;
}

/** Ersatzregel ohne KI: Sätze mit dem Kalenderwunsch entfallen, der Termin wird genannt. */
export function schrittNachTerminOhneKi(v: Pick<Vorgang, 'naechsterSchritt' | 'kurzfassung'>, anzeige: string): { naechsterSchritt: string; kurzfassung: string } {
  const rest = String(v.naechsterSchritt ?? '').split(/(?<=[.;])\s+/).filter((s) => !KALENDER_VERLANGT.test(s)).join(' ').trim();
  const k = String(v.kurzfassung ?? '').replace(/…$/, '').split(/\s+[–-]\s+/).filter((t) => !KALENDER_VERLANGT.test(t)).join(' – ');
  return {
    naechsterSchritt: `${rest}${rest ? ' ' : ''}Termin steht im Kalender (${anzeige}).`,
    kurzfassung: kurzfassungKuerzen(`${k}${k ? ' – ' : ''}im Kalender ${anzeige.slice(0, 6)}`),
  };
}

export async function termineAbgleichen(o: AbgleichOptionen & { kalender: KalenderLesen }): Promise<{ geprueft: number; gefunden: number; kostenUsd: number }> {
  const log = o.log ?? (() => {});
  const jetzt = o.jetzt ?? new Date();
  const heute = jetzt.toISOString().slice(0, 10);
  const { rows } = await query<{ daten: Vorgang }>(
    `SELECT daten FROM sek_vorgaenge WHERE status IN ('offen','wartet','freigegeben','ruhend') AND NOT (daten ? 'termin')`);
  let geprueft = 0, gefunden = 0, kosten = 0;
  for (const { daten: v } of rows) {
    if (!KALENDER_VERLANGT.test(v.naechsterSchritt ?? '')) continue;
    const datum = terminDatum(v.naechsterSchritt, heute);
    if (!datum) continue;
    geprueft++;
    const von = new Date(Date.parse(datum) - TAG).toISOString();
    const bis = new Date(Date.parse(datum) + 2 * TAG).toISOString();
    let termine: KalenderTermin[];
    try { termine = await o.kalender(von, bis); } catch (e: any) {
      log(`[sekretariat] Kalender nicht abrufbar: ${String(e?.message ?? e).slice(0, 120)}`);
      return { geprueft, gefunden, kostenUsd: kosten };
    }
    const e = findeTermin(unterscheidendeWorte(v), datum, termine);
    if (!e) continue;
    const anzeige = `${datum.slice(8, 10)}.${datum.slice(5, 7)}.${datum.slice(0, 4)}${e.ganztags ? '' : ` ${berlinZeit(e.startUtc!)}`}`;
    const termin = { id: e.id, datum, anzeige, betreff: String(e.betreff ?? '').slice(0, 200), gesehen: jetzt.toISOString() };
    if (o.trocken) { log(`[trocken] Termin ${v.kurz ?? v.kennung}: „${termin.betreff}“ ${anzeige}`); gefunden++; continue; }
    const r = await neuerSchritt(v, tatsachenVon({ ...v, termin }), schrittNachTerminOhneKi(v, anzeige), o.ki, log);
    kosten += r.kosten;
    await anwenden(o.zustand, v, r.neu, r.erledigt, `Termin im Kalender: ${termin.betreff} am ${anzeige}`, (x) => { x.termin = termin; }, jetzt.toISOString(), 'kalender');
    await auditLog({ actor: 'system', module: 'sekretariat', action: 'vorgang.termin', entityType: 'vorgang', entityId: v.kennung,
      after: { datum, erledigt: r.erledigt }, source: 'rueckkanaele' });
    gefunden++;
    log(`[sekretariat] Termin ${v.kurz ?? v.kennung}: ${anzeige}${r.erledigt ? ' → erledigt' : ''}`);
  }
  if (gefunden && !o.trocken) await schreibeAbbild(o.zustand);
  return { geprueft, gefunden, kostenUsd: Math.round(kosten * 1000) / 1000 };
}
