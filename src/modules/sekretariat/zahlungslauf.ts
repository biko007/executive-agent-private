/**
 * sekretariat/zahlungslauf — Liste aller Zahlungen, die der Owner leisten muss (Owner 09.12.2026: „Zahlungslauf bauen“,
 * Plan ~/.claude/plans/plan-zahlungslauf-20261209.md).
 *
 * Nur lesend: Es wird keine Zahlung angelegt und kein Geld bewegt (C3). Die Liste zeigt, was zu überweisen ist,
 * was abgebucht wird und was unklar ist; Bezahltes fällt heraus, sobald der Zahlungsabgleich den Umsatz zuordnet.
 *
 * Warum KI: Zahlungen stehen nur als Freitext im nächsten Schritt („Rechnung 26115817 bis 08.12.2026 an H. Maurer
 * überweisen: 274,81 €“); eine Wortsuche traf 17 Vorgänge, viele davon falsch („Zahlung 19.11. via PayPal“ = bezahlt).
 * Die KI liest einmal je Stand des Schritts (`hash`); gerechnet wird nie von der KI: ein Betrag zählt nur, wenn er
 * wörtlich im Schritt oder in den Belegbeträgen steht. Gesundheit geht nie an das Modell.
 */
import crypto from 'node:crypto';
import { query } from '../../shared/db/index.js';
import { aendereVorgang, schreibeAbbild } from './speicher.js';
import { jsonAus } from './belegautomatik.js';
import { kostenUsd, ohneZugangsdaten, type KiClient } from './ki.js';
import { gesundheitImText } from './element.js';
import { maskiere } from '../mail-register/relevanz.js';
import { KARTEN_LASTSCHRIFT } from './bewegungen.js';
import type { Vorgang } from './lauf.js';

export type ZahlungsArt = 'ueberweisen' | 'lastschrift' | 'karte' | 'erstattung' | 'keine';
export interface Zahlungsplan {
  hash: string; art: ZahlungsArt; betrag: number | null; empfaenger: string | null; faellig: string | null;
  /** letzte vier Ziffern des Zahlungskontos, falls genannt */
  konto: string | null; zweck: string | null; sicher: boolean; gelesen: string; quelle: 'ki' | 'regel';
  /** Grund, warum die Angabe unklar ist (Frage an den Owner) */
  frage?: string | null;
  /** Stand der Belegbeträge beim Lesen (P08, 17.12.2026): neuer Beleg mit Betrag → neu lesen */
  belege?: string;
}

/** Fassung der Anweisung an das Modell: Erhöhen liest alle Vorgänge neu (planHash). */
const ANWEISUNG_FASSUNG = 2;

/** Stand des Schritts und der Anweisung: ändert sich eins, wird neu gelesen. */
export function planHash(v: Pick<Vorgang, 'naechsterSchritt' | 'kurzfassung'>): string {
  return crypto.createHash('sha256').update(`${ANWEISUNG_FASSUNG}\n${v.naechsterSchritt ?? ''}\n${v.kurzfassung ?? ''}`).digest('hex').slice(0, 16);
}

/** Vorfilter: Ohne eines dieser Wörter ist keine Zahlung im Schritt — kein KI-Aufruf. */
const ZAHLWORT = /zahl|überweis|ueberweis|lastschrift|abbuch|abgebucht|einzug|eingezogen|begleich|fällig|faellig|erstatt|rückzahl|rueckzahl|auszahl|gutschrift|kaution|€|eur\b/i;

export const KI_SYSTEM = `Du liest den nächsten Schritt eines Vorgangs im Sekretariat eines Unternehmers und sagst, ob der Owner noch Geld zahlen muss.
Arten:
- "ueberweisen": der Owner muss selbst überweisen oder eine Zahlung anweisen (auch Auszahlung eines Guthabens oder einer Kaution an einen Mieter).
  Auch wenn noch unklar ist, ob überwiesen oder abgebucht wird, oder wenn der Owner noch entscheiden muss, ob er zahlt: dann "ueberweisen" mit sicher=false und einer Frage.
- "lastschrift": wird per Lastschrift oder Einzug vom Konto abgebucht, der Owner muss nichts tun.
- "karte": wird per Kreditkarte, PayPal oder Apple Pay belastet bzw. ist so bezahlt und die Belastung steht aus.
- "erstattung": der Owner erwartet Geld zurück (Erstattung, Gutschrift, Rückzahlung).
- "keine": nur wenn der Owner sicher nichts zahlen muss: schon bezahlt, nur ablegen/buchen, Geld kommt von Dritten (Mieter-Nachzahlung = keine), reine Information.
Felder: betrag (Zahl in Euro, nur wenn er im Text steht, sonst null; bei mehreren Rechnungen die Summe NICHT bilden, sondern null und in "frage" erklären),
empfaenger (Name), faellig (JJJJ-MM-TT oder null; „sofort fällig“ = Rechnungsdatum), konto (letzte 4 Ziffern des Kontos, von dem gezahlt wird, sonst null),
zweck (Rechnungs- oder Vertragsnummer, sonst null), sicher (true nur, wenn Art und Betrag eindeutig sind), frage (ein kurzer Satz, was fehlt, sonst null).
Antworte nur mit JSON: {"art": "...", "betrag": 0, "empfaenger": "...", "faellig": null, "konto": null, "zweck": null, "sicher": true, "frage": null}`;

/* Strenger als gesundheitImText (das nur eindeutige Absender/Betreffe kennt): Hier liest das Modell den Schritt und den
   Titel, dort stehen Wörter wie „Arztrechnung“ oder „Gesundheitskosten“ (Buchungsvorschlag DoktorABC). Im Zweifel draußen. */
const GESUNDHEIT_VORGANG = /arzt|ärzt|aerzt|zahnarzt|klinik|krankenhaus|apothek|krankenkasse|krankenversicherung|\bpkv\b|\blkh\b|gesundheit|medizin|therapie|doktorabc|labor|rezept|patient/i;
export function gesundheitsVorgang(v: Pick<Vorgang, 'titel' | 'naechsterSchritt' | 'kurz'> & { kurzfassung?: string | null }): boolean {
  return GESUNDHEIT_VORGANG.test(`${v.titel ?? ''} ${v.kurz ?? ''} ${v.naechsterSchritt ?? ''} ${v.kurzfassung ?? ''}`) || gesundheitImText({ titel: v.titel });
}

const ARTEN: ZahlungsArt[] = ['ueberweisen', 'lastschrift', 'karte', 'erstattung', 'keine'];
const cent = (b: number) => Math.round(Math.abs(b) * 100);

/** Beträge, die wörtlich im Text stehen („1.876,08 €“, „274,81 EUR“, „20,00“). */
export function betraegeImText(t: string): number[] {
  return [...String(t ?? '').matchAll(/(\d{1,3}(?:\.\d{3})*|\d+),(\d{2})(?!\d)/g)].map((m) => Number(`${m[1].replace(/\./g, '')}.${m[2]}`));
}

/** KI-Antwort prüfen: Art aus der Liste, Betrag wörtlich belegt, Datum und Konto im Format; sonst unsicher. */
export function pruefePlan(roh: any, text: string, belegBetraege: number[], hash: string, zeit: string): Zahlungsplan {
  const art: ZahlungsArt = ARTEN.includes(roh?.art) ? roh.art : 'keine';
  const belegt = new Set([...betraegeImText(text), ...belegBetraege].map(cent));
  let betrag = typeof roh?.betrag === 'number' && roh.betrag > 0 ? Math.round(roh.betrag * 100) / 100 : null;
  let frage: string | null = typeof roh?.frage === 'string' && roh.frage.trim() ? roh.frage.trim().slice(0, 200) : null;
  let sicher = roh?.sicher === true;
  if (betrag != null && !belegt.has(cent(betrag))) { betrag = null; sicher = false; frage = frage ?? 'Betrag steht so nicht in Schritt oder Beleg.'; }
  if (art !== 'keine' && betrag == null) { sicher = false; frage = frage ?? 'Betrag fehlt.'; }
  const faellig = typeof roh?.faellig === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(roh.faellig) ? roh.faellig : null;
  const konto = typeof roh?.konto === 'string' && /^\d{4}$/.test(roh.konto.trim()) ? roh.konto.trim() : null;
  const s = (x: unknown, n: number) => (typeof x === 'string' && x.trim() ? x.trim().slice(0, n) : null);
  return { hash, art, betrag, empfaenger: s(roh?.empfaenger, 80), faellig, konto, zweck: s(roh?.zweck, 60), sicher, gelesen: zeit, quelle: 'ki',
    frage: sicher ? null : frage ?? 'Angabe unsicher.' };
}

export interface PlanOptionen { zustand: string; ki?: KiClient; jetzt?: Date; log?: (s: string) => void; max?: number }

/** Zahlungsangaben aller offenen Vorgänge auf den Stand ihres Schritts bringen (Stundenlauf, höchstens `max` KI-Aufrufe). */
export async function zahlungsplaeneAktualisieren(o: PlanOptionen): Promise<{ gelesen: number; ki: number; kostenUsd: number }> {
  const log = o.log ?? (() => {});
  const zeit = (o.jetzt ?? new Date()).toISOString();
  const { rows } = await query<{ daten: Vorgang }>(`SELECT daten FROM sek_vorgaenge WHERE status IN ('offen','wartet','freigegeben')`);
  const { rows: el } = await query<{ vorgang: string; betraege: Array<{ betrag: number }> | null; titel: string | null; von: string | null }>(
    `SELECT daten->>'vorgang' AS vorgang, daten->'bewertung'->'fakten'->'betraege' AS betraege, daten->>'titel' AS titel, daten->>'von' AS von
       FROM sek_elemente WHERE daten->>'vorgang' IN (SELECT id FROM sek_vorgaenge WHERE status IN ('offen','wartet','freigegeben'))`);
  let gelesen = 0; let kiAufrufe = 0; let kosten = 0;
  for (const { daten: v } of rows) {
    if (v.zahlung) continue;
    const text = `${v.naechsterSchritt ?? ''}\n${v.kurzfassung ?? ''}`;
    const eigene = el.filter((e) => e.vorgang === v.kennung);
    const belegBetraege = eigene.flatMap((e) => (e.betraege ?? []).map((b) => Number(b.betrag)).filter((b) => b > 0));
    const hash = planHash(v);
    /* KI-first (Owner-Freigabe 17.12.2026 15:43, Punkt 7; Gutachten §6 P08): Auch ein neuer Beleg mit Betrag löst das Lesen
       aus, nicht nur ein geänderter Schritt mit Zahlwort. Der Belegstand steht neben dem Schritt-Hash im Plan. */
    const belege = belegBetraege.length ? crypto.createHash('sha256').update(eigene.filter((e) => (e.betraege ?? []).length)
      .map((e) => `${e.titel ?? ''}:${(e.betraege ?? []).map((b) => b.betrag).join(',')}`).sort().join('|')).digest('hex').slice(0, 12) : undefined;
    if (v.zahlungsplan?.hash === hash && (v.zahlungsplan.belege ?? undefined) === belege) continue;
    let plan: Zahlungsplan;
    /* Ohne Zahlwort im Schritt UND ohne Beleg mit Betrag: keine Zahlung (P08: ein Beleg mit Betrag geht an die KI). */
    if (!ZAHLWORT.test(text) && !belegBetraege.length) {
      plan = { hash, art: 'keine', betrag: null, empfaenger: null, faellig: null, konto: null, zweck: null, sicher: true, gelesen: zeit, quelle: 'regel' };
    } else if (gesundheitsVorgang(v) || eigene.some((e) => gesundheitImText({ titel: e.titel ?? '', von: e.von ?? '' }))) {
      /* Gesundheit nie an das Modell: als unklar zeigen, Owner entscheidet. */
      plan = { hash, art: 'keine', betrag: null, empfaenger: null, faellig: null, konto: null, zweck: null, sicher: false, gelesen: zeit, quelle: 'regel',
        frage: 'Gesundheitsvorgang — nicht automatisch gelesen; bitte selbst prüfen, ob eine Zahlung offen ist.' };
    } else {
      if (!o.ki) continue;
      if (kiAufrufe >= (o.max ?? 30)) continue;
      kiAufrufe++;
      try {
        const nutzer = JSON.stringify({ titel: v.titel, objekt: v.objekt ?? v.mandant ?? null, naechsterSchritt: ohneZugangsdaten(maskiere(v.naechsterSchritt ?? '')),
          kurzfassung: v.kurzfassung ?? null, wartetAuf: v.wartetAuf ?? null, belegBetraege, frist: v.frist ?? null });
        const r = await o.ki(KI_SYSTEM, nutzer);
        kosten += kostenUsd(r.tokensEin, r.tokensAus, r.cacheLesen, r.cacheSchreiben);
        plan = pruefePlan(JSON.parse(jsonAus(r.text)), text, belegBetraege, hash, zeit);
      } catch (e: any) { log(`[sekretariat] Zahlungsangabe ${v.kurz ?? v.kennung}: ${String(e?.message ?? e).slice(0, 120)}`); continue; }
    }
    await aendereVorgang(o.zustand, v.kennung, (x) => { x.zahlungsplan = belege ? { ...plan, belege } : plan; }, { abbild: false, akteur: 'stundenlauf', quelle: 'zahlungslauf' });
    gelesen++;
  }
  if (gelesen) await schreibeAbbild(o.zustand);
  return { gelesen, ki: kiAufrufe, kostenUsd: Math.round(kosten * 1000) / 1000 };
}

// ── Liste ────────────────────────────────────────────────────────────────

export interface ZahlungsZeile {
  vorgang: string; kurz: string | null; titel: string; objekt: string | null; art: ZahlungsArt; betrag: number | null; empfaenger: string | null;
  faellig: string | null; ueberfaellig: boolean; konto: string | null; zweck: string | null; frage: string | null;
  /** Konto nicht aus dem Schritt, sondern aus der letzten Zahlung an denselben Empfänger (Liquidität, Owner 13.12.2026) */
  kontoVermutet?: boolean;
  /** Fälligkeit nicht aus dem Zahlungsplan, sondern aus der Frist des Vorgangs (Owner 15.12.2026) */
  faelligAusFrist?: boolean;
  /** Zeile ohne Vorgang, aus den Bankumsätzen hochgerechnet (Owner 15.12.2026): wiederkehrende Lastschrift bzw. Kartenabrechnung */
  ausBank?: 'wiederkehrend' | 'karte';
}
export interface KontoSumme { konto: string; name: string | null; summe: number; saldo: number | null; stand: string | null; reicht: boolean | null }
export interface Zahlungsliste {
  stand: string; ueberweisen: ZahlungsZeile[]; abbuchung: ZahlungsZeile[]; eingang: ZahlungsZeile[]; unklar: ZahlungsZeile[];
  /** Erwartete Abbuchungen ohne Vorgang aus den Bankumsätzen (wiederkehrende Lastschriften, Kartenabrechnungen; Owner 15.12.2026) */
  wiederkehrend: ZahlungsZeile[];
  konten: KontoSumme[]; woche: { anzahl: number; summe: number; ueberfaellig: number };
}

/** Frühere Abgänge: Gegenüber und letzte vier Ziffern des eigenen Kontos, neueste zuerst. */
export interface ZahlungsHistorie { name: string; ende: string; datum: string; /** Inhaber des eigenen Kontos, normiert (inhaberSchluessel) */ inhaber: string }

/** Inhaber normieren: Bankbezeichnungen wie „Bickel / Jürgen“ oder „Jürgen Bickel (zahlt)“ sind dieselbe Person. */
export function inhaberSchluessel(name: string | null | undefined): string | null {
  const t = String(name ?? '').toLowerCase();
  if (!t.trim()) return null;
  if (t.includes('la perla')) return 'la perla gmbh';
  if (t.includes('sängerheim') || t.includes('saengerheim')) return 'sängerheim holding gmbh';
  if (t.includes('bikolino')) return 'bikolino gmbh';
  if (t.includes('bickel') && !/gmbh|\bkg\b|\bag\b/.test(t)) return 'jürgen bickel';
  return t.trim();
}

/** Wörter, die keinen Empfänger unterscheiden. */
const KONTO_FUELL = new Set(['gmbh', 'co.', 'kg', 'mbh', 'gbr', 'ohg', 'und', 'der', 'die', 'das', 'firma', 'herr', 'frau']);

/**
 * Konto aus der letzten Zahlung an denselben Empfänger (rein, getestet). Geprüft wird je Wort des Empfängers ab
 * 4 Zeichen, längstes zuerst, als ganzes Wort im Gegenüber der Bank („H. Maurer GmbH“ → „maurer“). Nur Konten des Inhabers,
 * dem das Objekt gehört. Kein Treffer → null.
 */
export function vermuteKonto(empfaenger: string | null, historie: ZahlungsHistorie[], inhaber: string | null): string | null {
  /* Owner 13.12.2026: nie ein Konto eines anderen Inhabers (MG24 privat ≠ La Perla GmbH); Inhaber unbekannt → kein Vorschlag. */
  if (!empfaenger || !inhaber) return null;
  historie = historie.filter((h) => h.inhaber === inhaber);
  const worte = [...new Set(empfaenger.toLowerCase().split(/[^a-zäöüß0-9.]+/).map((w) => w.replace(/\.$/, '')))]
    .filter((w) => w.length >= 4 && !KONTO_FUELL.has(w)).sort((a, b) => b.length - a.length);
  for (const w of worte) {
    const re = new RegExp(`(^|[^a-zäöüß])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-zäöüß])`, 'i');
    const treffer = historie.find((h) => re.test(h.name));
    if (treffer) return treffer.ende;
  }
  return null;
}

/** Familien-Vorgang: Mandant „familie“ oder Kurzname „Fam-…“/„Familie-…“ (Owner 15.12.2026). */
export function istFamilie(v: Pick<Vorgang, 'mandant' | 'kurz'>): boolean {
  return v.mandant === 'familie' || /^fam(ilie)?[-_]/i.test(v.kurz ?? '');
}

/** Wörter eines Empfängers ab 4 Zeichen ohne Füllwörter. */
function empfaengerWorte(t: string | null): string[] {
  return [...new Set(String(t ?? '').toLowerCase().split(/[^a-zäöüß0-9]+/))].filter((w) => w.length >= 4 && !KONTO_FUELL.has(w));
}
/** Derselbe Empfänger: gleiches erstes kennzeichnendes Wort ab 4 Zeichen („Zisch-Frisch“ ↔ „Zisch Frisch Getränke“).
    Nicht jedes gemeinsame Wort: „Stadt Tuttlingen Forstamt“ ist nicht „Stadtwerke Tuttlingen“. „SWT“ = Stadtwerke Tuttlingen. */
export function gleicherEmpfaenger(a: string | null, b: string | null): boolean {
  const kurz = (t: string | null) => String(t ?? '').toLowerCase().replace(/stadtwerke tuttlingen/g, 'swt');
  if (/\bswt\b/.test(kurz(a)) && /\bswt\b/.test(kurz(b))) return true;
  const wa = empfaengerWorte(a)[0], wb = empfaengerWorte(b)[0];
  return !!wa && wa === wb;
}

// ── Aus der Bank hochgerechnet (Owner 15.12.2026: „Ja, Behebung bauen, alle vier Punkte“) ──────────────────────

export interface Abgang { ende: string; gegenueber: string; betrag: number; datum: string; referenz: string; code: string; ibanGegen: string }

/** Kartenzahlung, Kartenabrechnung oder Bankentgelt: nie „wiederkehrende Lastschrift“. */
const KEINE_LASTSCHRIFT = /\bECTL\b|\bum \d\d:\d\d(:\d\d)? Uhr|girocard|Abrechnung EREF: KK[VM]|Entgeltabrechnung/i;

function plusMonat(datum: string, n = 1): string {
  const [j, m, t] = datum.split('-').map(Number);
  const ziel = new Date(Date.UTC(j, m - 1 + n, 1));
  const letzter = new Date(Date.UTC(ziel.getUTCFullYear(), ziel.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(ziel.getUTCFullYear(), ziel.getUTCMonth(), Math.min(t, letzter))).toISOString().slice(0, 10);
}

/**
 * Wiederkehrende Abbuchungen (rein, getestet). Je Konto und Gegenüber: Abgänge in mindestens 3 der letzten 4 Monate, je
 * Monat höchstens 2 Buchungstage, Tag im Monat schwankt höchstens 6 Tage. So fallen Einkäufe (Milkau, Amazon, PayPal:
 * viele Tage je Monat) heraus, Abschläge mit vielen Lastschriften am selben Tag (SWT) zählen als eine Zahlung.
 * Betrag = Summe des letzten Monats, Fälligkeit = letzte Buchung + 1 Monat (bis sie nicht mehr in der Vergangenheit liegt).
 * Ohne eigene Konten (Umbuchungen), ohne Kartenzahlungen und Bankentgelte. Gerechnet wird nur aus Bankdaten, keine KI.
 */
export function wiederkehrendeAbbuchungen(abgaenge: Abgang[], heute: string, eigeneIbans: Set<string> = new Set()): ZahlungsZeile[] {
  const ab = new Date(Date.parse(`${heute}T00:00:00Z`) - 125 * 86_400_000).toISOString().slice(0, 10);
  const gruppen = new Map<string, Abgang[]>();
  for (const a of abgaenge) {
    if (a.betrag >= 0 || a.datum < ab || a.datum > heute || !a.gegenueber.trim()) continue;
    if (KEINE_LASTSCHRIFT.test(a.referenz) || /KARTE/i.test(a.code) || eigeneIbans.has(a.ibanGegen)) continue;
    if (inhaberSchluessel(a.gegenueber) === 'jürgen bickel') continue;   // Umbuchung an sich selbst
    /* Lastschriften und Überweisungen an dasselbe Gegenüber getrennt: eine einzelne Überweisung (SWT …9268 am 14.12.) stört
       sonst das Muster der Abschläge. Daueraufträge der KSK heißen „EINZELUEBERWEISUNG“ und bleiben Überweisungen. */
    const klasse = /LASTSCHRIFT|EINZUG/i.test(a.code) ? 'ls' : /UEBERWEISUNG|DAUERAUFTRAG/i.test(a.code) ? 'ue' : '';
    const k = `${a.ende}|${a.gegenueber.trim().toLowerCase()}|${klasse}`;
    (gruppen.get(k) ?? gruppen.set(k, []).get(k)!).push(a);
  }
  const raus: ZahlungsZeile[] = [];
  for (const liste of gruppen.values()) {
    const monate = new Map<string, Abgang[]>();
    for (const a of liste) (monate.get(a.datum.slice(0, 7)) ?? monate.set(a.datum.slice(0, 7), []).get(a.datum.slice(0, 7))!).push(a);
    if (monate.size < 3) continue;
    if ([...monate.values()].some((m) => new Set(m.map((a) => a.datum)).size > 2)) continue;
    const tage = liste.map((a) => Number(a.datum.slice(8, 10)));
    if (Math.max(...tage) - Math.min(...tage) > 6) continue;
    const letzterMonat = [...monate.keys()].sort().at(-1)!;
    const im = monate.get(letzterMonat)!;
    const letzte = im.map((a) => a.datum).sort().at(-1)!;
    let faellig = plusMonat(letzte);
    for (let i = 2; faellig < heute && i < 6; i++) faellig = plusMonat(letzte, i);
    const betrag = Math.round(-im.reduce((s, a) => s + a.betrag, 0) * 100) / 100;
    raus.push({ vorgang: '', kurz: null, titel: 'wiederkehrend', objekt: null, art: 'lastschrift', betrag, empfaenger: im[0].gegenueber.trim(),
      faellig, ueberfaellig: false, konto: im[0].ende,
      zweck: `wiederkehrend, ${monate.size} Monate, zuletzt ${letzte.split('-').reverse().join('.')}${im.length > 1 ? ` (${im.length} Lastschriften)` : ''}`,
      frage: null, ausBank: 'wiederkehrend' });
  }
  return raus;
}

/** Nächster Abrechnungstag der Volksbank-Karten: erster Bankarbeitstag des Folgemonats (Bankumsätze: 01.09., 01.10., 02.11., 01.12.). */
export function naechsterKartentag(heute: string): string {
  const [j, m] = heute.split('-').map(Number);
  const d = new Date(Date.UTC(j, m, 1));
  const frei = (x: Date) => x.getUTCDay() === 0 || x.getUTCDay() === 6 || (x.getUTCMonth() === 0 && x.getUTCDate() === 1);
  while (frei(d)) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Kartenabrechnungen (rein, getestet): Kartensaldo als Abbuchung zum nächsten Abrechnungstag auf dem Belastungskonto. */
export function kartenabrechnungen(karten: Array<{ karte: string; belastung: string; name: string | null; saldo: number | null; stand: string | null }>, heute: string): ZahlungsZeile[] {
  const tag = naechsterKartentag(heute);
  return karten.filter((k) => k.saldo != null && k.saldo < 0).map((k) => ({
    vorgang: '', kurz: null, titel: 'Kartenabrechnung', objekt: null, art: 'karte' as ZahlungsArt, betrag: Math.round(-k.saldo! * 100) / 100,
    empfaenger: `Kartenabrechnung ${k.name ?? k.karte}`, faellig: tag, ueberfaellig: false, konto: k.belastung,
    zweck: `ca., Kartensaldo${k.stand ? ` Stand ${k.stand.split('-').reverse().join('.')}` : ''}`, frage: null, ausBank: 'karte' as const }));
}

/** Blöcke bilden (rein, getestet). `heute` JJJJ-MM-TT. */
export function bildeListe(vorgaenge: Vorgang[], heute: string, konten: Array<{ ende: string; name: string | null; saldo: number | null; stand: string | null }> = [],
  historie: ZahlungsHistorie[] = [], objektInhaber: Record<string, string> = {}, bank: ZahlungsZeile[] = []): Zahlungsliste {
  const zeilen: Array<ZahlungsZeile & { sicher: boolean }> = [];
  for (const v of vorgaenge) {
    const p = v.zahlungsplan;
    if (!p || v.zahlung || !['offen', 'wartet', 'freigegeben'].includes(v.status)) continue;
    /* Bereich Familie (Owner 29.11.2026) zählt nie in die Liquidität des Owners — auch nicht, wenn der Mandant fehlt und nur
       der Kurzname „Fam-…“ ihn verrät (Befund 15.12.2026: Fam-Waltraud-Rundfunkbeitrag ohne Mandant). */
    if (istFamilie(v)) continue;
    if (p.hash !== planHash(v)) continue;   // veraltet: nächster Stundenlauf liest neu
    /* „keine“ vom Modell fällt heraus, auch wenn es unsicher ist (Erstlauf 09.12.2026: Leiber „bereits bezahlt“, I83 „Owner
       erhält Geld“ standen sonst unter „unklar“). Nur die feste Regel (Gesundheit) bleibt als Frage stehen. */
    if (p.art === 'keine' && (p.sicher || p.quelle === 'ki')) continue;
    /* Ohne Fälligkeit im Schritt: die Frist des Vorgangs (Owner 15.12.2026: nur 4 von 47 Plänen hatten ein Datum). */
    const faellig = p.faellig ?? v.frist ?? v.fristAbgelaufen ?? null;
    zeilen.push({ vorgang: v.kennung, kurz: v.kurz ?? null, titel: v.titel, objekt: v.objekt ?? v.mandant ?? null, art: p.art, betrag: p.betrag,
      empfaenger: p.empfaenger, faellig, ueberfaellig: !!faellig && faellig < heute, konto: p.konto, zweck: p.zweck,
      frage: p.frage ?? null, sicher: p.sicher, ...(faellig && !p.faellig ? { faelligAusFrist: true } : {}) });
  }
  /* Fehlt das Konto im Schritt: das Konto der letzten Zahlung an denselben Empfänger, als „vermutet“ gekennzeichnet. */
  for (const z of zeilen) {
    if (z.konto || (z.art !== 'ueberweisen' && z.art !== 'lastschrift')) continue;
    const ende = vermuteKonto(z.empfaenger, historie, z.objekt ? objektInhaber[z.objekt.toLowerCase()] ?? null : null);
    if (ende) { z.konto = ende; z.kontoVermutet = true; }
  }
  const nachFrist = (a: ZahlungsZeile, b: ZahlungsZeile) => (a.faellig ?? '9999').localeCompare(b.faellig ?? '9999') || (b.betrag ?? 0) - (a.betrag ?? 0);
  const ohne = ({ sicher: _s, ...z }: ZahlungsZeile & { sicher: boolean }): ZahlungsZeile => z;
  const unklar = zeilen.filter((z) => !z.sicher || z.betrag == null);
  const klar = zeilen.filter((z) => z.sicher && z.betrag != null);
  const ueberweisen = klar.filter((z) => z.art === 'ueberweisen').sort(nachFrist).map(ohne);
  const abbuchung = klar.filter((z) => z.art === 'lastschrift' || z.art === 'karte').sort(nachFrist).map(ohne);
  const eingang = klar.filter((z) => z.art === 'erstattung').sort(nachFrist).map(ohne);
  /* Aus der Bank hochgerechnet, ohne die, die schon als Vorgang dastehen (sonst doppelt). */
  const wiederkehrend = bank.filter((b) => ![...ueberweisen, ...abbuchung, ...unklar].some((z) => (!z.konto || z.konto === b.konto) && gleicherEmpfaenger(z.empfaenger, b.empfaenger)))
    .sort(nachFrist);
  /* Summe je Zahlungskonto (Überweisungen, Abbuchungen, wiederkehrend) gegen den Kontostand. */
  const je = new Map<string, number>();
  for (const z of [...ueberweisen, ...abbuchung, ...wiederkehrend]) if (z.konto && z.betrag) je.set(z.konto, (je.get(z.konto) ?? 0) + z.betrag);
  const kontenSummen: KontoSumme[] = [...je].map(([ende, summe]) => {
    const k = konten.find((x) => x.ende === ende);
    const s = Math.round(summe * 100) / 100;
    return { konto: `…${ende}`, name: k?.name ?? null, summe: s, saldo: k?.saldo ?? null, stand: k?.stand ?? null, reicht: k?.saldo == null ? null : k.saldo >= s };
  });
  const bis = new Date(Date.parse(`${heute}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
  const woche = ueberweisen.filter((z) => !z.faellig || z.faellig <= bis);
  return {
    stand: heute, ueberweisen, abbuchung, eingang, unklar: unklar.sort(nachFrist).map(ohne), wiederkehrend, konten: kontenSummen,
    woche: { anzahl: woche.length, summe: Math.round(woche.reduce((a, z) => a + (z.betrag ?? 0), 0) * 100) / 100, ueberfaellig: woche.filter((z) => z.ueberfaellig).length },
  };
}

/**
 * Konten, die nie „vermutetes Zahlungskonto“ für eine Überweisung sind: Karten, Darlehen, Wallets. Nach Kontotyp und
 * banking_accounts.id, nicht nach Bezeichnung (Owner 14.12.2026: alle Konten umbenannt). IDs ohne passenden Kontotyp:
 * 134 VOBA Visa …6047, 135 VOBA Mastercard …7303, 137 VOBA Visa …6411 (Claudia), 534 Revolut.
 */
export const KEIN_ZAHLUNGSKONTO = [134, 135, 137, 534];

/** Liste aus der Akte und den Kontoständen (Dashboard, Briefing). */
export async function zahlungsliste(jetzt = new Date()): Promise<Zahlungsliste> {
  const heute = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(jetzt);
  const { rows } = await query<{ daten: Vorgang }>(`SELECT daten FROM sek_vorgaenge WHERE status IN ('offen','wartet','freigegeben') AND daten ? 'zahlungsplan'`);
  const { rows: k } = await query<{ iban: string | null; display_name: string | null; current_balance: string | null; last_sync_at: Date | null }>(
    `SELECT iban, display_name, current_balance, last_sync_at FROM banking_accounts WHERE status = 'active' AND COALESCE(account_type,'') <> 'familie'`);
  const konten = k.filter((x) => x.iban).map((x) => ({ ende: String(x.iban).replace(/\s/g, '').slice(-4), name: x.display_name,
    saldo: x.current_balance == null ? null : Number(x.current_balance), stand: x.last_sync_at ? new Date(x.last_sync_at).toISOString().slice(0, 10) : null }));
  /* Abgänge der letzten 18 Monate (aktive Konten, ohne Familie) für das vermutete Zahlungskonto. */
  /* Fehlt die Umsatztabelle (Test-DB) oder scheitert die Abfrage, bleibt das Konto leer – die Liste kommt trotzdem. */
  const h = await query<{ name: string; iban: string; datum: Date; inhaber: string | null }>(
    `SELECT t.counterparty_name AS name, a.iban, t.booking_date AS datum, a.owner_name AS inhaber FROM banking_transactions t JOIN banking_accounts a ON a.id = t.account_id
      WHERE t.amount < 0 AND t.counterparty_name IS NOT NULL AND a.iban IS NOT NULL AND a.status = 'active' AND COALESCE(a.account_type,'') <> 'familie'
        AND COALESCE(a.account_type,'') NOT IN ('credit_card','darlehen','wallet') AND a.id <> ALL($1::int[])
        AND t.duplicate_of IS NULL AND t.booking_date > now() - interval '18 months' ORDER BY t.booking_date DESC`, [KEIN_ZAHLUNGSKONTO])
    .then((r) => r.rows, () => [] as Array<{ name: string; iban: string; datum: Date; inhaber: string | null }>);
  const historie = h.map((x) => ({ name: x.name, ende: String(x.iban).replace(/\s/g, '').slice(-4), datum: new Date(x.datum).toISOString().slice(0, 10),
    inhaber: inhaberSchluessel(x.inhaber) ?? '' }));
  /* Inhaber je Objekt aus den Stammdaten; „privat“ ist der Owner. */
  const obj = await query<{ code: string; owner: string | null; legal_owner: string | null }>(`SELECT code, owner, legal_owner FROM properties`)
    .then((r) => r.rows, () => [] as Array<{ code: string; owner: string | null; legal_owner: string | null }>);
  const objektInhaber: Record<string, string> = { privat: 'jürgen bickel' };
  for (const o of obj) {
    const i = inhaberSchluessel(o.legal_owner ?? (o.owner === 'personal' ? 'Jürgen Bickel' : o.owner?.replace(/_/g, ' ')));
    if (i) objektInhaber[o.code.toLowerCase()] = i;
  }
  /* Aus der Bank hochgerechnet (Owner 15.12.2026). Scheitert die Abfrage (Test-DB), bleibt der Block leer. */
  const bank: ZahlungsZeile[] = [];
  try {
    const { rows: ab } = await query<{ iban: string; g: string | null; amount: string; datum: Date; ref: string | null; code: string | null; ig: string | null }>(
      `SELECT a.iban, t.counterparty_name AS g, t.amount, t.booking_date AS datum, t.reference AS ref, t.transaction_code AS code, t.counterparty_iban AS ig
         FROM banking_transactions t JOIN banking_accounts a ON a.id = t.account_id
        WHERE t.amount < 0 AND a.iban IS NOT NULL AND a.status = 'active' AND COALESCE(a.account_type,'') NOT IN ('familie','credit_card','darlehen','wallet')
          AND a.id <> ALL($1::int[]) AND t.duplicate_of IS NULL AND t.booking_date > now() - interval '130 days'`, [KEIN_ZAHLUNGSKONTO]);
    const { rows: eig } = await query<{ iban: string }>(`SELECT iban FROM banking_accounts WHERE iban IS NOT NULL`);
    const eigene = new Set(eig.map((x) => String(x.iban).replace(/\s/g, '').toUpperCase()));
    bank.push(...wiederkehrendeAbbuchungen(ab.map((x) => ({ ende: String(x.iban).replace(/\s/g, '').slice(-4), gegenueber: x.g ?? '', betrag: Number(x.amount),
      datum: new Date(x.datum).toISOString().slice(0, 10), referenz: x.ref ?? '', code: x.code ?? '', ibanGegen: String(x.ig ?? '').replace(/\s/g, '').toUpperCase() })), heute, eigene));
    /* Volksbank-Karten mit Belastungskonto aus KARTEN_LASTSCHRIFT (bewegungen.ts): Visa …6047 und Mastercard …7303 → …0001, Visa …6411 → …0028. */
    const { rows: kk } = await query<{ id: number; display_name: string | null; current_balance: string | null; last_sync_at: Date | null }>(
      `SELECT id, display_name, current_balance, last_sync_at FROM banking_accounts WHERE id = ANY($1::int[]) AND status = 'active'`, [KEIN_ZAHLUNGSKONTO]);
    const karten = KARTEN_LASTSCHRIFT.map((m) => {
      const ziffern = m.karte.replace(/\D/g, '');
      const a = kk.find((x) => (x.display_name ?? '').replace(/\s/g, '').endsWith(ziffern));
      return a ? { karte: m.karte, belastung: m.konto.replace(/\D/g, '').slice(-4), name: a.display_name,
        saldo: a.current_balance == null ? null : Number(a.current_balance), stand: a.last_sync_at ? new Date(a.last_sync_at).toISOString().slice(0, 10) : null } : null;
    }).filter((x): x is NonNullable<typeof x> => !!x);
    bank.push(...kartenabrechnungen(karten, heute));
  } catch { /* Liste ohne Bankblock */ }
  return bildeListe(rows.map((r) => r.daten), heute, konten, historie, objektInhaber, bank);
}

const euro = (n: number) => `${n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

/** Briefingzeile: montags die Woche, sonst nur bei heute fälligen oder überfälligen Überweisungen; sonst null. */
export function zahlungsZeile(l: Zahlungsliste, wochentag: number, link: string): string | null {
  if (wochentag === 1) {
    if (!l.woche.anzahl && !l.unklar.length) return null;
    return `💶 Zahlungen diese Woche: ${l.woche.anzahl} · ${euro(l.woche.summe)}${l.woche.ueberfaellig ? ` (davon ${l.woche.ueberfaellig} überfällig)` : ''}${l.unklar.length ? ` · ${l.unklar.length} unklar` : ''} → ${link}`;
  }
  const faellig = l.ueberweisen.filter((z) => z.faellig && z.faellig <= l.stand);
  if (!faellig.length) return null;
  const summe = faellig.reduce((a, z) => a + (z.betrag ?? 0), 0);
  return `💶 Zahlungen heute fällig/überfällig: ${faellig.length} · ${euro(summe)} → ${link}`;
}

/** Wochentag in Berlin, 0 = Sonntag … 1 = Montag (wie Date.getDay). */
export function wochentagBerlin(d: Date): number {
  const kurz = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Berlin', weekday: 'short' }).format(d);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(kurz);
}
