/**
 * sekretariat/wartegrund — worauf ein offener Vorgang wartet, sichtbar schon in der Übersicht (Owner-Freigabe 17.12.2026
 * „Freigegeben, bauen – Wartegrund sichtbar und Wartet-Datum vorschlagen“).
 *
 * Anlass (Owner 17.12.2026 08:17): Porsche Connect stand als „Wartet auf Ihre Freigabe“; dass der Bankumsatz fehlt, zeigte
 * erst die Pflichtdaten-Warnung nach „Freigeben“. Für den Owner gibt es da nichts zu tun außer „Wartet…“.
 *
 * Regel (fest, keine KI): offener Vorgang mit Geldbezug (Vorschlag a oder Zahlungsplan mit Zahlungsart), ohne
 * zugeordneten Bankumsatz, keine eigene Überweisung (die ist Owner-Aufgabe, nie Warten — Owner 13.12.2026), Betrag bekannt.
 * Erwarteter Termin, nur aus Quellen, nie erfunden:
 *   1. Fälligkeit im Zahlungsplan (Lastschrift-/Einzugstermin, gelesen aus dem Beleg);
 *   2. Zahlungsverlauf: mindestens zwei gleich hohe Belastungen derselben Gegenstelle im Monatsabstand → nächster
 *      Monatstermin nach der letzten.
 *   Sonst kein Termin, mit Grund. Vorgeschlagenes Wartet-Datum = 1 Tag nach dem erwarteten Termin (frühestens morgen).
 * Gesetzt wird nichts: Der Owner bestätigt mit „Wartet…“ (Punkt 5 der Freigabe). Kommt der Umsatz früher, weckt ihn der
 * Zahlungsabgleich wie bisher (zahlungsabgleich.ts anwenden → beendeWarten).
 */
import { query } from '../../shared/db/index.js';

export interface Wartegrund {
  /** Kurztext für „Worauf“, z. B. „Kartenbelastung 13,19 € Porsche Connect Store“ */
  worauf: string;
  /** Anzeige: „Wartet auf: … – erwartet 17.12.2026 (…)“ bzw. „… – kein Termin: …“ */
  text: string;
  art: 'lastschrift' | 'karte' | 'paypal' | 'eingang' | 'umsatz';
  betrag: number;
  gegenueber: string | null;
  /** erwartete Buchung (JJJJ-MM-TT) oder null */
  erwartet: string | null;
  /** Vorschlag für „Wartet…“: erwartet + 1 Tag, frühestens morgen; null ohne Termin */
  termin: string | null;
  /** woher der Termin stammt, oder warum es keinen gibt */
  quelle: string;
}

export interface Umsatz { datum: string; betrag: number; name: string; zweck: string; konto: string }

/** Erwartete Zahlung (Erstattung) nur mit nahem Termin: ein Datum Jahre voraus ist eine Antragsfrist, keine Ankündigung
    (Probe Bestand 14.12.2026: CH-Quellensteuer „fällig 31.12.2029“ = Rückforderungsfrist, der Owner muss entscheiden). */
export const ERSTATTUNG_HOECHSTENS_TAGE = 45;
/** Verlangt der Schritt eine Handlung des Owners, wird nicht gewartet. */
export const OWNER_HANDLUNG = /(entscheid|einreich|beantrag|antrag stellen|zurückforder|zurueckforder|widerspruch|einspruch|kündig|kuendig)/i;

type WgVorgang = {
  status?: string; mandant?: string | null; kurz?: string | null; vorschlag?: string; zahlung?: unknown;
  zahlungsplan?: { art?: string | null; betrag?: number | null; empfaenger?: string | null; faellig?: string | null } | null;
  buchung?: { betrag?: number | null; text?: string | null } | null;
  naechsterSchritt?: string; kurzfassung?: string | null; titel?: string;
};

const ART_TEXT: Record<Wartegrund['art'], string> = {
  lastschrift: 'Lastschrift', karte: 'Kartenbelastung', paypal: 'PayPal-Abbuchung', eingang: 'Zahlungseingang', umsatz: 'Bankumsatz',
};
/** Wörter, die eine Gegenstelle nicht unterscheiden. */
const FUELL = new Set(['gmbh', 'store', 'shop', 'service', 'services', 'online', 'deutschland', 'europe', 'germany', 'kunden',
  'rechnung', 'zahlung', 'abonnement', 'bank']);

/* Eigene Tagesrechnung statt Import aus warten.ts: speicher.ts (Abbild) importiert dieses Modul, warten.ts importiert speicher.ts. */
const plusTage = (tag: string, n: number) => new Date(Date.parse(`${tag}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const tagDe = (t: string) => `${t.slice(8, 10)}.${t.slice(5, 7)}.${t.slice(0, 4)}`;
const euro = (b: number) => `${b.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const istDatum = (s: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(s ?? '').slice(0, 10)) && String(s).length >= 10;

/** Gleicher Tag im Folgemonat (31.01. → 28./29.02.). */
export function naechsterMonat(tag: string): string {
  const [j, m, t] = tag.split('-').map(Number);
  const jn = m === 12 ? j + 1 : j;
  const mn = m === 12 ? 1 : m + 1;
  const letzter = new Date(Date.UTC(jn, mn, 0)).getUTCDate();
  return `${jn}-${String(mn).padStart(2, '0')}-${String(Math.min(t, letzter)).padStart(2, '0')}`;
}

export function gegenstellenWorte(gegenueber: string | null | undefined): string[] {
  return [...new Set(String(gegenueber ?? '').toLowerCase().split(/[^a-zäöüß0-9]+/).filter((w) => w.length >= 4 && !FUELL.has(w)))];
}

function artVon(v: WgVorgang): Wartegrund['art'] {
  const plan = v.zahlungsplan?.art;
  if (plan === 'lastschrift') return 'lastschrift';
  if (plan === 'erstattung') return 'eingang';
  const t = `${v.buchung?.text ?? ''} ${v.naechsterSchritt ?? ''} ${v.kurzfassung ?? ''}`;
  if (/(mastercard|master card|visa|apple pay|amex|kreditkarte|kartenzahlung|kartenbelastung|per karte)/i.test(t)) return 'karte';
  if (/paypal/i.test(t)) return 'paypal';
  return 'umsatz';
}

/** Gilt der Wartegrund für diesen Vorgang? (ohne Termin) */
export function wartegrundGilt(v: WgVorgang, heute?: string): { betrag: number } | null {
  if (v.status !== 'offen' || v.zahlung) return null;
  /* Familie (Owner 29.11.2026): Familienumsätze kommen nie in banking_transactions — ein Umsatz käme also nie an. */
  /* Gleiche Erkennung wie zahlungslauf.ts istFamilie (Mandant oder Kurzbezeichnung „Fam-…“); kein Import wegen Zirkel über speicher.ts. */
  if (v.mandant === 'familie' || /^fam(ilie)?[-_]/i.test(v.kurz ?? '')) return null;
  const plan = v.zahlungsplan ?? null;
  const gilt = v.vorschlag === 'a' || (!!plan?.art && plan.art !== 'keine');
  if (!gilt || plan?.art === 'ueberweisen') return null;
  /* Erstattung mit Datum weit voraus = Antragsfrist, keine Ankündigung. */
  const faellig = String(plan?.faellig ?? '').slice(0, 10);
  if (plan?.art === 'erstattung' && heute && istDatum(faellig) && faellig > plusTage(heute, ERSTATTUNG_HOECHSTENS_TAGE)) return null;
  /* Erstattung, die der Owner erst beantragen/zurückfordern muss, ist keine Wartesache (Regel wie lastschriftWarten). Nur hier:
     bei Belegen trifft das Wort „entscheidet“ auch „Zuordnung entscheidet die Buchhaltung“ (Probe Bestand 17.12.2026, M365). */
  if (plan?.art === 'erstattung' && OWNER_HANDLUNG.test(String(v.naechsterSchritt ?? ''))) return null;
  const betrag = Number(plan?.betrag ?? v.buchung?.betrag ?? NaN);
  if (!Number.isFinite(betrag) || betrag <= 0) return null;
  return { betrag: Math.round(betrag * 100) / 100 };
}

/** Rein: Wartegrund aus Vorgang und Zahlungsverlauf (gleich hohe Umsätze), oder null. */
export function wartegrundVon(v: WgVorgang, umsaetze: Umsatz[], heute: string): Wartegrund | null {
  const g = wartegrundGilt(v, heute);
  if (!g) return null;
  const art = artVon(v);
  const gegenueber = String(v.zahlungsplan?.empfaenger ?? '').trim() || null;
  const worauf = `${ART_TEXT[art]} ${euro(g.betrag)}${gegenueber ? ` ${gegenueber}` : ''}`;
  let erwartet: string | null = null;
  let quelle = '';
  const faellig = String(v.zahlungsplan?.faellig ?? '').slice(0, 10);
  if (istDatum(faellig)) {
    erwartet = faellig;
    quelle = `Fälligkeit laut Beleg ${tagDe(faellig)}`;
  } else {
    const worte = gegenstellenWorte(gegenueber);
    const vorzeichen = art === 'eingang' ? 1 : -1;
    const passend = worte.length ? umsaetze
      .filter((u) => Math.sign(u.betrag) === vorzeichen && Math.abs(Math.abs(u.betrag) - g.betrag) < 0.005)
      .filter((u) => { const t = `${u.name} ${u.zweck}`.toLowerCase(); return worte.some((w) => t.includes(w)); })
      .sort((a, b) => a.datum.localeCompare(b.datum)) : [];
    const [vor, letzte] = passend.slice(-2);
    const abstand = vor && letzte ? (Date.parse(`${letzte.datum}T12:00:00Z`) - Date.parse(`${vor.datum}T12:00:00Z`)) / 86_400_000 : 0;
    if (letzte && abstand >= 26 && abstand <= 35) {
      erwartet = naechsterMonat(letzte.datum);
      quelle = `monatlich laut Zahlungsverlauf, zuletzt ${tagDe(letzte.datum)}${letzte.konto ? `, ${letzte.konto}` : ''}`;
    } else {
      quelle = 'weder Fälligkeit im Beleg noch regelmäßige Belastung im Zahlungsverlauf';
    }
  }
  const morgen = plusTage(heute, 1);
  const termin = erwartet ? [plusTage(erwartet, 1), morgen].sort().pop()! : null;
  const text = erwartet ? `Wartet auf: ${worauf} – erwartet ${tagDe(erwartet)} (${quelle})` : `Wartet auf: ${worauf} – kein Termin: ${quelle}`;
  return { worauf, text, art, betrag: g.betrag, gegenueber, erwartet, termin, quelle };
}

/** Zahlungsverlauf der betroffenen Beträge (13 Monate), ein Abruf für alle Vorgänge. */
export async function ladeUmsaetze(betraege: number[], heute: string): Promise<Umsatz[]> {
  const liste = [...new Set(betraege.map((b) => b.toFixed(2)))];
  if (!liste.length) return [];
  const { rows } = await query<{ datum: string; betrag: string; name: string; zweck: string; konto: string }>(
    `SELECT t.booking_date::date::text AS datum, t.amount::text AS betrag, coalesce(t.counterparty_name, '') AS name,
            coalesce(t.reference, '') AS zweck, coalesce(a.display_name, '') AS konto
       FROM banking_transactions t LEFT JOIN banking_accounts a ON a.id = t.account_id
      WHERE t.duplicate_of IS NULL AND t.booking_date >= ($2::date - 400)
        AND round(abs(t.amount)::numeric, 2) = ANY($1::numeric[])`, [liste, heute]);
  return rows.map((r) => ({ datum: r.datum, betrag: Number(r.betrag), name: r.name, zweck: r.zweck, konto: r.konto }));
}

/** Wartegründe für viele Vorgänge (Liste, Abbild, Hans Dampf). Fehler beim Lesen: leer, die Anzeige fällt nicht aus. */
export async function wartegruende<T extends WgVorgang & { kennung: string }>(vorgaenge: T[], heute: string): Promise<Map<string, Wartegrund>> {
  const kandidaten = vorgaenge.map((v) => ({ v, g: wartegrundGilt(v, heute) })).filter((x) => x.g);
  const umsaetze = await ladeUmsaetze(kandidaten.map((x) => x.g!.betrag), heute).catch(() => [] as Umsatz[]);
  const m = new Map<string, Wartegrund>();
  for (const { v } of kandidaten) { const w = wartegrundVon(v, umsaetze, heute); if (w) m.set(v.kennung, w); }
  return m;
}
