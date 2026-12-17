/**
 * sekretariat/ruhen — Jeder Zustand hat einen Ausgang (Owner-Freigabe 10.12.2026, Punkt 1).
 *
 * Befund: SWISS YV6ZJL ruhte „bis die Kartenabrechnung da ist“ — als die Karte importiert war, merkte das
 * niemand, weil „ruhend“ nur durch neue Post zum selben Vorgang endete. Darum:
 *
 *   - „Ruhen lassen“ nur mit Bedingung (Freitext, z. B. „Kartenumsatz SWISS ~7.561 € in Import“) und
 *     Wiedervorlagedatum. Aus dem Freitext werden Betrag und Stichworte fest gelesen (keine KI).
 *   - Jeder Stundenlauf prüft ruhende Vorgänge gegen neue Daten seit Beginn des Ruhens:
 *     Bankumsätze (alle Konten inkl. Karte) und neue Post. Erfüllt → wieder offen mit Hinweis.
 *   - Spätestens am Wiedervorlagedatum wieder offen.
 *   - Ruhende Vorgänge ohne Bedingung (Altbestand) bleiben unverändert; sie stehen im Report und in den
 *     Qualitätskennzahlen (Punkt 8), damit der Owner ihnen eine Bedingung gibt.
 *
 * Zuordnung nur eindeutig: Mit Betrag zählt ein Umsatz nur bei höchstens 2 % Abweichung („~“) UND, wenn
 * Stichworte da sind, einem Stichwort im Namen/Verwendungszweck. Ohne Betrag braucht es ein Stichwort mit
 * mindestens 5 Zeichen. Im Zweifel geschieht nichts — die Wiedervorlage fängt es auf.
 */
import { query } from '../../shared/db/index.js';
import { log as auditLog } from '../../shared/audit/index.js';
import { aendereVorgang, schreibeAbbild } from './speicher.js';
import { betragGleich, nummernIn } from './sperren.js';
import { kurzfassungKuerzen } from './schema.js';
import type { Vorgang } from './lauf.js';

export interface RuhenBedingung {
  /** Owner-Text: worauf gewartet wird */
  bedingung: string;
  /** JJJJ-MM-TT, spätestens dann wieder offen */
  wiedervorlage: string;
  /** Beginn des Ruhens (ISO); nur Daten danach zählen */
  seit: string;
  /** aus dem Text gelesen: Betrag in Euro, falls genannt */
  betrag: number | null;
  /** aus dem Text gelesen: unterscheidende Stichworte, klein geschrieben */
  worte: string[];
  /** Owner 15.12.2026 22:36/22:40: „Wiedervorlage“ = ruht bis zum Datum; nur ein neuer Fakt (Post, Zahlung,
      Owner-Angabe) weckt früher — keine Bedingungsprüfung. Fehlt bei „Ruhen lassen“ mit Bedingung. */
  art?: 'wiedervorlage';
  /** Owner 16.12.2026 („Ruhen-Kommentar weckt nicht“): Kommentare, die der Owner beim Setzen dazu schreibt (bis
      BEGRUENDUNG_MIN davor oder danach) — Begründung des Ruhens, kein neuer Fakt. */
  begruendung?: string[];
}

/** Fenster, in dem ein Owner-Kommentar zum Setzen von „Ruhen lassen“/„Wiedervorlage“ gehört (Owner 16.12.2026: der Cursor
    sprang ins Notizfeld, der Owner speicherte dort seine Begründung als Kommentar). Danach ist ein Kommentar ein neuer Fakt. */
export const BEGRUENDUNG_MIN = 15;
/** Gehört ein Owner-Kommentar zum Ruhen (zeitnah zu `seit`)? Rein, getestet. */
export function istBegruendung(seit: string | undefined, zeit: string): boolean {
  if (!seit) return false;
  const d = Date.parse(zeit) - Date.parse(seit);
  return Number.isFinite(d) && Math.abs(d) <= BEGRUENDUNG_MIN * 60_000;
}

export class RuhenFehler extends Error {
  constructor(public code: 'BEDINGUNG_FEHLT' | 'DATUM_FEHLT' | 'DATUM_VERGANGEN', msg: string) { super(msg); }
}

/* Wörter, die in fast jeder Bedingung stehen und nichts unterscheiden. */
const FUELLWORTE = new Set(['bis', 'wenn', 'sobald', 'auf', 'der', 'die', 'das', 'den', 'dem', 'des', 'ein', 'eine', 'einer', 'und', 'oder',
  'mit', 'von', 'vom', 'für', 'fuer', 'in', 'im', 'ist', 'sind', 'da', 'neue', 'neuer', 'neues', 'import', 'importiert', 'eingang', 'eingeht',
  'eingegangen', 'kommt', 'liegt', 'vor', 'nach', 'warten', 'wartet', 'zahlung', 'umsatz', 'kartenumsatz', 'bankumsatz', 'beleg', 'rechnung',
  'betrag', 'euro', 'eur', 'abrechnung', 'kartenabrechnung', 'konto', 'karte', 'antwort', 'post', 'mail', 'noch', 'nicht', 'erst', 'dann']);

/** Betrag aus dem Freitext: „~7.561 €“, „7561,44 EUR“, „€ 1.200“. Nur der erste; ohne Währung kein Betrag. */
export function betragAus(text: string): number | null {
  const m = text.match(/(?:~\s*)?(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?\s*(?:€|eur\b)/i)
    ?? text.match(/(?:€|eur)\s*(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?/i);
  if (!m) return null;
  const n = Number(`${m[1].replace(/\./g, '')}.${m[2] ?? '0'}`);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function worteAus(text: string): string[] {
  const roh = text.toLowerCase().replace(/[^a-z0-9äöüß\- ]+/g, ' ').split(/[\s-]+/);
  return [...new Set(roh.filter((w) => w.length >= 4 && !/^\d+$/.test(w) && !FUELLWORTE.has(w)))].slice(0, 8);
}

/** Prüft die Eingabe und baut die Bedingung. Wirft RuhenFehler mit Code für die Schnittstelle. */
export function ruhenBedingung(text: string | undefined, datum: string | undefined, zeit: string): RuhenBedingung {
  const bedingung = String(text ?? '').trim();
  if (bedingung.length < 5) throw new RuhenFehler('BEDINGUNG_FEHLT', 'Ruhen lassen braucht eine Bedingung: worauf wird gewartet?');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(datum ?? ''))) throw new RuhenFehler('DATUM_FEHLT', 'Ruhen lassen braucht ein Wiedervorlagedatum (JJJJ-MM-TT)');
  if (datum! <= zeit.slice(0, 10)) throw new RuhenFehler('DATUM_VERGANGEN', 'Das Wiedervorlagedatum muss nach heute liegen');
  return { bedingung: bedingung.slice(0, 500), wiedervorlage: datum!, seit: zeit, betrag: betragAus(bedingung), worte: worteAus(bedingung) };
}

/** Wiedervorlage als Ruhen (Owner 15.12.2026): Datum muss nach heute liegen, Text ist optional. */
export function wiedervorlageRuhen(text: string | undefined, datum: string, zeit: string): RuhenBedingung {
  const t = String(text ?? '').trim().slice(0, 400);
  return { bedingung: `Wiedervorlage (Owner)${t ? `: ${t}` : ''}`, wiedervorlage: datum, seit: zeit, betrag: null, worte: [], art: 'wiedervorlage' };
}
export const istWiedervorlage = (v: { status?: string; ruhen?: { art?: string } | null }): boolean =>
  v.status === 'ruhend' && v.ruhen?.art === 'wiedervorlage';
/** Hinweistext beim Wecken einer Wiedervorlage durch einen neuen Fakt. */
export function faktGrund(was: string, zeit: string, art: 'wiedervorlage' | 'ruhen' = 'wiedervorlage'): string {
  const d = new Date(zeit);
  const wann = `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}.${d.getUTCFullYear()}`;
  return `${art === 'ruhen' ? 'Ruhen' : 'Wiedervorlage'} beendet durch neuen Fakt: ${was.slice(0, 120)} (${wann})`;
}

/** Neue Post zu einer Wiedervorlage (lauf.ts): nur relevante Post, keine eigene Ablage von cc, weckt — rein, getestet. */
export function postWecktWiedervorlage(v: Pick<Vorgang, 'status' | 'ruhen' | 'geweckt'>, e: { titel: string; datum?: string | null },
  istFakt: boolean, zeit: string): boolean {
  if (!istWiedervorlage(v) || !istFakt) return false;
  v.status = 'offen';
  v.geweckt = { zeit, grund: faktGrund(`neue Post „${e.titel.slice(0, 80)}“`, e.datum || zeit), bedingung: v.ruhen!.bedingung };
  delete v.ruhen;
  return true;
}

export interface NeuerUmsatz { id: number; betrag: number; text: string; datum: string; konto: string }
/* `vorgang`: Vorgang, dem die Post schon zugeordnet ist; `absender`: Absender nur für den Anlasstext (warten.ts leert `von`,
   damit der Absender nicht als Stichwort zählt — der Anlass nannte dann „von unbekannt“, Befund 17.12.2026 m-ac668ce7). */
export interface NeuePost { kennung: string; titel: string; von: string; betraege: number[]; vorgang?: string | null; absender?: string | null }

/* Stufe 6 (c): die eine Betragsregel auch beim Wecken — exakt; ±2 % nur, wenn eine Nummer aus der Bedingung
   (≥ 4 Ziffern) im Text steht. Bis 14.12.2026 ±2 % immer; die Wiedervorlage fängt verfehlte Wecker auf.
   Ein Betrag, den der Owner selbst in die Bedingung geschrieben hat („~7.561 €“), ist eine Owner-Angabe: dann ±2 %
   (Owner-Toleranz der einen Regel). Von cc gesetzte Warte-Bedingungen (Lastschrift-Wartelogik: Betrag aus dem
   Beleg) brauchen den exakten Betrag. */
const passtBetrag = (soll: number, ist: number, worte: string[] = [], text = '', owner = true) =>
  betragGleich(ist, soll, { owner, nummer: nummernIn(worte).some((n) => text.toLowerCase().includes(n)) });
/* Suchwort nur am Wortanfang (Owner 17.12.2026, ZZ5: „stand“ aus „Erlaubnis – Stand?“ traf „Instandhaltungsleitung“ in einem
   Newsletter). Zusammensetzungen wie „Porsche“ in „PorscheConnect“ treffen weiter, Wortinneres nicht. */
const wortAnfang = (w: string) => new RegExp(`(^|[^a-z0-9äöüß])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i');
export const hatWort = (worte: string[], text: string, minLaenge = 4) => worte.some((w) => w.length >= minLaenge && wortAnfang(w.toLowerCase()).test(text.toLowerCase()));

/** Ist die Bedingung durch einen neuen Umsatz oder neue Post erfüllt? Liefert den Anlass oder null. */
export function bedingungErfuellt(r: RuhenBedingung & { quelle?: string }, umsaetze: NeuerUmsatz[], post: NeuePost[]): string | null {
  const owner = r.quelle !== 'cc';   // Ruhen setzt immer der Owner; Warten: owner/bestand ja, cc nein
  for (const u of umsaetze) {
    if (r.betrag != null) {
      if (passtBetrag(r.betrag, u.betrag, r.worte, u.text, owner) && (r.worte.length === 0 || hatWort(r.worte, u.text))) {
        return `Umsatz ${u.datum} ${u.betrag.toFixed(2).replace('.', ',')} € (${u.konto}): ${u.text.slice(0, 80)}`;
      }
    }
    /* Umsatz nur mit Stichwort, ohne Betrag (R03): weckt seit 17.12.2026 nicht mehr — Bank weckt über den Betrag oder
       den Zahlungsabgleich (KI-first, Owner-Freigabe 17.12.2026 15:43, Punkt 6). */
  }
  for (const p of post) {
    const text = `${p.titel} ${p.von}`;
    const wort = r.worte.length ? hatWort(r.worte, text, 5) : false;
    if (!wort) continue;
    /* Kein Betreff im Anlass (Owner 17.12.2026: Text des nächsten Schritts nicht aus Betreffen zusammenstückeln) —
       der Anlass nennt Absender und Element; der Betreff steht im Verlauf beim Element selbst. */
    if (r.betrag == null || p.betraege.some((b) => passtBetrag(r.betrag!, b, r.worte, text, owner))) return `Neue Post von ${p.absender || p.von || 'unbekannt'} (${p.kennung})`;
  }
  return null;
}

/** Wieder offen mit Hinweis — gemeinsam für Bedingung und Wiedervorlage. */
export async function wecken(zustand: string, v: Vorgang, grund: string, zeit: string): Promise<boolean> {
  /* Weist die Übergangstabelle ab, bleibt der Vorgang ruhend (die 24-h-Sperre ist seit 15.12.2026 entfernt). */
  let abgewiesen = false;
  await aendereVorgang(zustand, v.kennung, (x) => {
    if (x.status !== 'ruhend') return false;
    x.status = 'offen';
    x.geweckt = { zeit, grund, bedingung: x.ruhen?.bedingung ?? null };
    delete x.ruhen;
    x.kurzfassung = kurzfassungKuerzen(`Wieder offen – ${grund}. ${x.kurzfassung ?? ''}`);
    x.aktualisiert = zeit;
  }, { abbild: false, akteur: 'stundenlauf', quelle: 'ruhen.wecken', beiAbweisung: () => { abgewiesen = true; } });
  if (abgewiesen) return false;
  await query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,'statuswechsel','system','zustandsregel',$2,$3::jsonb,$4)`,
    [v.kennung, `Ruhen beendet: ${grund}`, JSON.stringify({ von: 'ruhend', nach: 'offen', bedingung: v.ruhen?.bedingung ?? null }), zeit]);
  await auditLog({ actor: 'system', module: 'sekretariat', action: 'vorgang.geweckt', entityType: 'vorgang', entityId: v.kennung,
    before: { status: 'ruhend' }, after: { status: 'offen', grund }, source: 'zustandsregel' });
  return true;
}

/** Neue Umsätze und neue Post seit `aeltester` — einmal laden, dann je Vorgang ab seinem `seit` filtern (auch warten.ts). */
export interface NeueDaten {
  u: Array<{ id: string; amount: string; counterparty_name: string | null; reference: string | null; booking_date: Date; konto: string | null; imported_at: Date }>;
  e: Array<{ kennung: string; titel: string | null; von: string | null; betraege: any; erfasst: string | null; vorgang?: string | null; absender?: string | null }>;
}
export async function ladeNeueDaten(aeltester: string): Promise<NeueDaten> {
  const { rows: u } = await query<NeueDaten['u'][number]>(
    `SELECT t.id, t.amount, t.counterparty_name, t.reference, t.booking_date, a.display_name AS konto, t.imported_at
       FROM banking_transactions t LEFT JOIN banking_accounts a ON a.id = t.account_id
      WHERE t.duplicate_of IS NULL AND t.imported_at >= $1`, [aeltester]);
  const { rows: e } = await query<NeueDaten['e'][number]>(
    `SELECT id AS kennung, daten->>'titel' AS titel, daten->>'von' AS von, daten->'bewertung'->'fakten'->'betraege' AS betraege,
            daten->>'datum' AS erfasst, nullif(daten->>'vorgang', '') AS vorgang
       FROM sek_elemente WHERE updated_at >= $1 AND daten->>'datum' >= $2
        /* Aussortierte Post weckt nie (Owner 17.12.2026, ZZ5: Spam-Newsletter weckte einen wartenden Vorgang):
           ohne Vorgang abgelegt = Vorfilter, Newsletter, Spam, Kopie. Eigene Mails sind keine Post der Gegenseite. */
        AND NOT (daten->>'status' = 'abgelegt' AND coalesce(daten->>'vorgang', '') = '')
        AND coalesce(daten->>'richtung', '') <> 'gesendet'`, [aeltester, aeltester.slice(0, 10)]);
  return { u, e };
}

/** Anlass aus den Daten seit `r.seit` oder null (gleiche Regel für Ruhen und Warten). */
export function anlassSeit(r: Pick<RuhenBedingung, 'seit' | 'betrag' | 'worte'>, d: NeueDaten, eigenerVorgang?: string, postWecken = false): string | null {
  const neuU: NeuerUmsatz[] = d.u.filter((x) => new Date(x.imported_at).toISOString() >= r.seit).map((x) => ({
    id: Number(x.id), betrag: Number(x.amount), text: `${x.counterparty_name ?? ''} ${x.reference ?? ''}`.trim(),
    datum: new Date(x.booking_date).toISOString().slice(0, 10), konto: x.konto ?? 'Konto' }));
  /* Ein neuer Fakt weckt nur, wenn er ZUM VORGANG gehört (Owner 15.12.2026; Fehlweckung 17.12.2026: die Verbandsmail
     m-ac668ce7, richtig v-cc9be6d1 zugeordnet, weckte über das Wort „Rückmeldung“ zwei wartende MG24-Vorgänge).
     Post, die schon einem ANDEREN Vorgang zugeordnet ist, weckt keinen fremden Vorgang; Post zum eigenen Vorgang weckt
     ohnehin beim Zuordnen (lauf.ts). Stichwort-Wecken bleibt für Post ohne Vorgang. */
  /* KI-first (Owner-Freigabe 17.12.2026 15:43, Punkt 6): Post weckt nicht mehr über Wortlisten (R02–R04, R09, R10).
     Post zum Vorgang ordnet lauf.ts zu, und die KI entscheidet dort, ob die Wartebedingung erfüllt oder die Lage
     geändert ist (erfuellt/geaendert/info/unklar). Die Stichworte der Bedingung bleiben Suchhilfe (Kandidatensuche
     zeigt der KI die Bedingung). `postWecken` = true nur für Altaufrufer/Tests. */
  const neuP: NeuePost[] = !postWecken ? [] : d.e.filter((x) => (x.erfasst ?? '') >= r.seit)
    .filter((x) => !x.vorgang || !eigenerVorgang || x.vorgang === eigenerVorgang).map((x) => ({
    kennung: x.kennung, titel: x.titel ?? '', von: x.von ?? '', absender: x.absender ?? null, vorgang: x.vorgang ?? null,
    betraege: (Array.isArray(x.betraege) ? x.betraege : []).map((b: any) => Number(b?.betrag)).filter((n: number) => Number.isFinite(n)) }));
  return bedingungErfuellt(r as RuhenBedingung, neuU, neuP);
}

/** Frist so nah → ruhender Vorgang wird geweckt (wie „Dringend“: 3 Tage). */
export const FRIST_WECKT_TAGE = 3;
const plusTageIso = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const tageBis = (von: string, bis: string) => Math.round((Date.parse(`${bis}T00:00:00Z`) - Date.parse(`${von}T00:00:00Z`)) / 86_400_000);

/** Stundenlauf: ruhende Vorgänge mit Bedingung prüfen. Ohne Bedingung: nur zählen. */
export async function ruhendePruefen(o: { zustand: string; jetzt?: Date; log?: (s: string) => void }):
  Promise<{ geprueft: number; geweckt: { kennung: string; kurz: string | null; grund: string }[]; ohneBedingung: number }> {
  const log = o.log ?? (() => {});
  const jetzt = o.jetzt ?? new Date();
  const zeit = jetzt.toISOString();
  const heute = zeit.slice(0, 10);
  const { rows } = await query<{ daten: Vorgang }>(`SELECT daten FROM sek_vorgaenge WHERE status = 'ruhend'`);
  const alle = rows.map((r) => r.daten);
  const mit = alle.filter((v) => v.ruhen?.seit);
  const geweckt: { kennung: string; kurz: string | null; grund: string }[] = [];
  const daten = mit.length ? await ladeNeueDaten(mit.map((v) => v.ruhen!.seit).sort()[0]) : null;
  for (const v of alle) {
    const r = v.ruhen;
    let grund: string | null = null;
    if (r?.seit && r.wiedervorlage <= heute) grund = r.art === 'wiedervorlage' ? `Wiedervorlage ${r.wiedervorlage} erreicht` : `Wiedervorlage ${r.wiedervorlage} erreicht (Bedingung: ${r.bedingung})`;
    /* Fristen in ruhenden Akten werden überwacht (KI-first 17.12.2026, Gutachten R12/Q05–Q07): Eine Frist, die in
       höchstens FRIST_WECKT_TAGE Tagen fällig ist, holt den Vorgang zurück — auch vor der Wiedervorlage und auch ohne
       Ruhe-Bedingung. */
    else if (v.frist && v.frist >= heute && v.frist <= plusTageIso(heute, FRIST_WECKT_TAGE)) grund = `Frist ${v.frist} in ${tageBis(heute, v.frist)} Tag(en) — ruhende Akte`;
    else if (r?.seit && r.art !== 'wiedervorlage' && daten) {   // Wiedervorlage: nur Datum oder neuer Fakt (lauf.ts, zahlungsabgleich.ts, akte.ts)
      const anlass = anlassSeit(r, daten, v.kennung);
      if (anlass) grund = `Bedingung erfüllt (${r.bedingung}): ${anlass}`;
    }
    if (!grund) continue;
    if (!(await wecken(o.zustand, v, grund, zeit))) { log(`[sekretariat] ${v.kurz ?? v.kennung}: Wecken abgewiesen (Übergangstabelle)`); continue; }
    geweckt.push({ kennung: v.kennung, kurz: v.kurz ?? null, grund });
    log(`[sekretariat] ${v.kurz ?? v.kennung} wieder offen: ${grund}`);
  }
  if (geweckt.length) await schreibeAbbild(o.zustand);
  return { geprueft: mit.length, geweckt, ohneBedingung: rows.length - mit.length };
}
