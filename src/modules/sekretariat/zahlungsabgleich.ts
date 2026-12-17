/**
 * sekretariat/zahlungsabgleich — Bankumsätze gegen offene Vorgänge (Owner 09.12.2026).
 *
 * Anlass: Vorgang „S28 Heizöl Sambale“ stand auf „Überweisung veranlassen“, obwohl die
 * Überweisung (4.860,00 €) schon im Umsatz des Mietkontos stand; ebenso warteten Vorgänge auf
 * Lastschriften, die längst gebucht waren. Der Umsatz ist eine neue Tatsache zum Vorgang wie eine
 * neue Mail — der Vorgang muss sie sehen und seinen nächsten Schritt anpassen.
 *
 * Zuordnung, nur eindeutig:
 *   - Betrag: der Umsatz (Betrag ohne Vorzeichen) gleicht einem Betrag aus den Belegen des Vorgangs
 *     oder aus dem nächsten Schritt, auf den Cent;
 *   - Gegenüber: ein Name aus dem Vorgang (Kürzel, Titel, Absenderdomain) steht im Namen oder
 *     Verwendungszweck des Umsatzes, oder die letzten vier Stellen der IBAN stimmen;
 *   - Zeit: ab drei Tage vor dem Beleg mit diesem Betrag, höchstens 120 Tage danach. Bei
 *     Monatsabos (gleicher Betrag jeden Monat) gilt der erste Umsatz nur, wenn der nächste
 *     mindestens 20 Tage später kommt; sonst ist es nicht eindeutig und es geschieht nichts.
 *   - Ein Umsatz gehört höchstens einem Vorgang.
 *
 * Folge eines Treffers: Vermerk im Verlauf, `zahlung` am Vorgang, nächster Schritt und Kurzfassung
 * neu (KI, sonst feste Regel), ein Warten auf diese Zahlung endet, und ein offener Freigabeschritt
 * erlischt — er bezog sich auf den alten Schritt; stelleSchritteSicher legt einen neuen an.
 */
import { beendeWarten } from './warten.js';
import { istWiedervorlage, faktGrund, wecken } from './ruhen.js';
import { query } from '../../shared/db/index.js';
import { log as auditLog } from '../../shared/audit/index.js';
import { aendereVorgang, schreibeAbbild } from './speicher.js';
import type { Akteur } from './uebergaenge.js';
import { jsonAus } from './belegautomatik.js';
import { KURZFASSUNG_REGEL, kurzfassungKuerzen } from './schema.js';
import { kostenUsd, type KiClient } from './ki.js';
import type { Vorgang } from './lauf.js';
import { teilzahlungFinden, sammelzahlungenFinden, ruecklastschriftFinden } from './zahlungsfaelle.js';
import { schlussVorbehalt, mandantPasst, vorgangMandant, kontoMandant, ladeObjektTraeger, ladeGemischteKonten, centGleich, type KontoMandant, type VorgangMandant, type ObjektTraeger } from './sperren.js';

export interface Umsatz {
  id: number; datum: string; betrag: number; gegenueber: string; ibanEnde: string; text: string; konto: string;
  /** banking_accounts.id (Owner 14.12.2026: Konten umbenannt — Vergleiche über die ID, nicht den Namen). */
  kontoId?: number;
  /** Stufe 6 (a): Rechtsträger des Kontos (sperren.ts kontoMandant). Alle Betriebsaufrufer setzen ihn. */
  mandant?: KontoMandant;
}
export interface Merkmale {
  kennung: string;
  /** Betrag in Cent → frühestes und jüngstes Belegdatum (YYYY-MM-DD), an dem er auftaucht. */
  betraege: Map<number, { frueh: string; spaet: string }>;
  /** Erwartete Richtung: Abgang (wir zahlen) oder Eingang (Erstattung, Mieteinnahme, Gutschrift). */
  richtung: 'aus' | 'ein';
  worte: string[];
  ibanEnden: string[];
  /** Rechnungsnummern des Vorgangs, normiert (nur a-z0-9). Steht eine im Verwendungszweck, genügt ein Betrag in ±2 %. */
  nummern?: string[];
  /** Stufe 6 (a): Rechtsträger des Vorgangs aus den Stammdaten (sperren.ts vorgangMandant). */
  mandant?: VorgangMandant;
}
/** `zuordnung` (Stufe 6, c): wie der Umsatz gefunden wurde — nur „nummer“ und „owner“ erlauben ±2 % in der Schlussregel. */
export interface Zahlung { umsatz: number; datum: string; betrag: number; gegenueber: string; konto: string; gesehen: string; zuordnung?: 'betrag' | 'nummer' | 'owner'; sammel?: number; teil?: boolean }

/**
 * Stufe 6 (a): Mandantensperre. Fehlt eine Seite (reine Funktionstests, alte Aufrufer), wird nicht gesperrt;
 * Stundenlauf, Rückblick und Rückwärtsprüfung setzen beide Seiten.
 */
/** Genau ein belegter Betrag in Cent, sonst null (Teilzahlung: Rest). */
function einzigerBetrag(m: Merkmale): number | null { return m.betraege.size === 1 ? [...m.betraege.keys()][0] : null; }

function gesperrt(m: Merkmale, u: Umsatz): boolean {
  return !!(m.mandant && u.mandant && !mandantPasst(u.mandant, m.mandant));
}

const TAG = 86_400_000;
const cent = (b: number) => Math.round(Math.abs(b) * 100);
export const norm = (s: string) => s.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');

/* Wörter, die in fast jedem Vorgang oder Umsatz stehen und darum nichts zuordnen. */
const ALLGEMEIN = new Set(['privat', 'rechnung', 'rechnungen', 'beleg', 'lieferung', 'abrechnung', 'monatsrechnung', 'gutschrift',
  'versicherung', 'zahlung', 'ueberweisung', 'lastschrift', 'november', 'dezember', 'oktober', 'januar', 'februar', 'september',
  'nebenkosten', 'betriebskosten', 'kosten', 'vertrag', 'konto', 'kunde', 'mieter', 'wohnung', 'objekt', 'internet', 'service', 'services',
  'gmbh', 'limited', 'europe', 'deutschland', 'germany', 'online', 'paypal', 'amazon', 'mail', 'noreply', 'reply', 'info', 'rechnung',
  'heizoel', 'strom', 'wasser', 'abschlag', 'jahresabrechnung', 'beitrag', 'praemie', 'mitgliedschaft']);

/** Unterscheidende Wörter aus Kürzel, Titel und Absenderdomains (mind. 5 Zeichen, keine Zahlen, nichts Allgemeines). */
export function unterscheidendeWorte(v: Pick<Vorgang, 'kurz' | 'titel'>, absender: string[] = []): string[] {
  const domains = absender.map((a) => (a.match(/@([^>\s]+)/)?.[1] ?? '').split('.').slice(-2, -1)[0] ?? '');
  const roh = [...String(v.kurz ?? '').split(/[-_\s]+/), ...String(v.titel ?? '').split(/[\s,;:()/–-]+/), ...domains];
  return [...new Set(roh.map(norm).filter((w) => w.length >= 5 && /^[a-z]+$/.test(w) && !ALLGEMEIN.has(w)))];
}

/**
 * Zusätzliche Merkmale aus dem geprüften Zahlungsplan (zahlungslauf.ts), rein und getestet (Owner 13.12.2026: ista 256,53 €
 * und Mieter-Guthaben 499,41 € am Sonntag überwiesen, aber nicht zugeordnet — „ista“ war kein Suchwort, der Betrag stand
 * nur im Schritt). Nur bei sicherem Plan für eine eigene Zahlung: Empfänger-Wörter ab 4 Zeichen und der Betrag, der dort
 * wörtlich belegt ist (pruefePlan).
 */
const PLAN_FUELL = new Set(['herr', 'frau', 'und', 'gmbh', 'co', 'kg', 'mbh', 'firma', 'stadt']);
export function planMerkmale(v: Pick<Vorgang, 'zahlungsplan' | 'erstellt'>): { worte: string[]; betrag: number | null; datum: string } {
  const p = v.zahlungsplan;
  const datum = String(v.erstellt ?? '').slice(0, 10);
  /* Art „keine“ zählt mit (Owner-Freigabe 15.12.2026 „ja, ausrollen.“, Fix a): Der geprüfte Betrag ist auch dann
     belegt, wenn der Owner selbst nichts zahlt (Befund L19 W2 Rettenbacher: Nachzahlung 237,51 € am 08.12. eingegangen,
     gesucht wurde der größte Belegbetrag 4.200 € = Vorauszahlungen 2025). Erstattung bleibt außen vor. */
  if (!p || !p.sicher || (p.art !== 'ueberweisen' && p.art !== 'lastschrift' && p.art !== 'keine')) return { worte: [], betrag: null, datum };
  const worte = [...new Set(norm(p.empfaenger ?? '').split(/[^a-z]+/).filter((w) => w.length >= 4 && !ALLGEMEIN.has(w) && !PLAN_FUELL.has(w)))];
  return { worte, betrag: typeof p.betrag === 'number' && p.betrag > 0 ? p.betrag : null, datum };
}

/** Beträge aus dem nächsten Schritt („4.860,00 €“, „50,00 €“). */
export function betraegeAusText(t: string): number[] {
  return [...String(t ?? '').matchAll(/(\d{1,3}(?:\.\d{3})*,\d{2})\s*(?:€|EUR)/g)].map((m) => Number(m[1].replace(/\./g, '').replace(',', '.')));
}

/** Element-Auszug, wie ihn die Abgleiche lesen. */
export interface ElementAuszug { vorgang: string; datum: string | null; von: string | null; betraege: Array<{ betrag: number }> | null }

/** Beträge eines Vorgangs mit Belegdatum (Cent → frühestes/jüngstes Datum); gemeinsam für Zahlungs- und Buchungsabgleich. */
export function belegBetraege(v: Pick<Vorgang, 'naechsterSchritt' | 'erstellt'>, eigene: ElementAuszug[]): Map<number, { frueh: string; spaet: string }> {
  const betraege = new Map<number, { frueh: string; spaet: string }>();
  const merke = (b: number, d: string) => {
    const c = cent(b);
    if (c <= 0) return;
    const x = betraege.get(c);
    betraege.set(c, x ? { frueh: d < x.frueh ? d : x.frueh, spaet: d > x.spaet ? d : x.spaet } : { frueh: d, spaet: d });
  };
  /* Maßgeblich ist der Hauptbetrag (der größte) des JÜNGSTEN Belegs mit Beträgen: Vorgänge sammeln oft
     mehrere Monate (Befund 09.12.2026: Telekom ZZ5 mit November- und Dezember-Rechnung; Starlink privat
     mit einer falsch zugeordneten 50-€-Mail). Gezahlt sein muss, worum es jetzt geht. */
  const mitBetrag = eigene.filter((e) => (e.betraege ?? []).some((b) => typeof b?.betrag === 'number' && b.betrag !== 0))
    .sort((x, y) => String(x.datum ?? '').localeCompare(String(y.datum ?? '')));
  const juengster = mitBetrag.at(-1);
  if (juengster) {
    const haupt = Math.max(...(juengster.betraege ?? []).map((b) => Math.abs(Number(b.betrag) || 0)));
    for (const e of mitBetrag) if ((e.betraege ?? []).some((b) => cent(Number(b.betrag)) === cent(haupt))) merke(haupt, (e.datum ?? v.erstellt).slice(0, 10));
  }
  /* Beträge aus dem Text nur, wenn die Belege keine haben: Dort stehen auch Beträge fremder
     Vorgänge (Befund: „anderes Starlink-Konto … 50,00 €“ im privaten Starlink-Vorgang). */
  if (!betraege.size) {
    const ersterBeleg = eigene.map((e) => (e.datum ?? '').slice(0, 10)).filter(Boolean).sort()[0] ?? v.erstellt.slice(0, 10);
    for (const b of betraegeAusText(v.naechsterSchritt)) merke(b, ersterBeleg);
  }
  return betraege;
}

/**
 * Eindeutiger Umsatz zu einem Vorgang, oder null. Rein, ohne Datenbank (getestet).
 *
 * Zeitfenster je Betrag: ab 3 Tage vor dem frühesten Beleg, bis 123 Tage danach, und nicht mehr als
 * 15 Tage vor dem jüngsten Beleg — sonst nähme ein Monatsabo die Abbuchung des Vormonats (Befund
 * Trockenlauf 09.12.2026: Telekom ZZ5, Samsung). Mehrere Kandidaten: der dem jüngsten Beleg nächste,
 * wenn der zweitnächste mindestens 10 Tage weiter weg liegt; sonst nichts.
 */
/** Spätester Buchungstag, der noch zählt: heute + 5 Tage (Wochenende und Feiertage bis zum nächsten Bankarbeitstag). */
export function bisVorlauf(heute: string): string {
  return new Date(Date.parse(`${heute}T00:00:00Z`) + 5 * TAG).toISOString().slice(0, 10);
}

/** Normierte Nummer: nur Kleinbuchstaben und Ziffern, damit „R26.0234“ und „ReNr R260234“ zusammenpassen. */
const nummerNorm = (t: string) => norm(t).replace(/[^a-z0-9]/g, '');

/**
 * Rechnungsnummern eines Vorgangs: aus der eigenen Buchung („Rechnung R26.0234“), dem Verwendungszweck des
 * Zahlungsplans und „Rechnung/RE/Rg …“ im Schritt. Nur Nummern mit mindestens 4 Ziffern und 6 Zeichen —
 * kürzere träfen fremde Umsätze.
 * WARUM (Owner 13.12.2026): Holzmanufaktur R26.0234 überwiesen mit „ReNr R26.0234“, aber die Automatik hatte
 * 1.876,08 statt 1.875,98 € gelesen — der Cent-genaue Betragsvergleich fand die Zahlung nie.
 */
export function rechnungsNummern(v: Pick<Vorgang, 'naechsterSchritt'> & { buchung?: { text?: string } | null; zahlungsplan?: { zweck?: string | null } | null }): string[] {
  const roh: string[] = [];
  const muster = /(?<![a-zäöüß])(?:rechnung(?:snummer)?|re(?:-?nr)?|rg(?:-?nr)?|renr)\.?:?\s+([A-Za-z]{0,4}[0-9][A-Za-z0-9./-]{4,})/gi;
  for (const t of [v.buchung?.text ?? '', v.naechsterSchritt ?? '']) for (const x of String(t).matchAll(muster)) roh.push(x[1]);
  if (v.zahlungsplan?.zweck) roh.push(...String(v.zahlungsplan.zweck).split(/[\s,;]+/));
  /* Daten sind keine Rechnungsnummern („Rechnung 2026-11-11“, „RE 11.11.2026“). */
  const datum = /^(\d{4}-\d{2}-\d{2}|\d{1,2}\.\d{1,2}\.\d{2,4})$/;
  return [...new Set(roh.map((x) => x.replace(/[.,;:]+$/, '')).filter((x) => !datum.test(x)).map(nummerNorm).filter((x) => x.length >= 6 && (x.match(/[0-9]/g) ?? []).length >= 4))];
}

/** Umsatz, dessen Verwendungszweck eine Rechnungsnummer des Vorgangs nennt: eindeutig, Richtung und Betrag (±2 %, falls bekannt) passen. */
function findeNachNummer(m: Merkmale, umsaetze: Umsatz[], vergeben: Set<number>, heute: string): Umsatz | null {
  if (!m.nummern?.length) return null;
  const fruehestes = [...m.betraege.values()].map((b) => b.frueh).sort()[0];
  const betraege = [...m.betraege.keys()];
  const treffer = umsaetze.filter((u) => {
    if (vergeben.has(u.id) || u.datum > bisVorlauf(heute) || gesperrt(m, u)) return false;
    if ((m.richtung === 'ein') !== (u.betrag > 0)) return false;
    if (fruehestes && Date.parse(u.datum) < Date.parse(fruehestes) - 3 * TAG) return false;
    const text = nummerNorm(`${u.text} ${u.gegenueber}`);
    if (!m.nummern!.some((n) => text.includes(n))) return false;
    /* Stufe 6 (c): mit Rechnungsnummer ±2 % (eine Regel, sperren.ts). */
    return !betraege.length || betraege.some((c) => centGleich(cent(u.betrag), c, { nummer: true }));
  });
  return treffer.length === 1 ? treffer[0] : null;
}

/** Merkmale eines Vorgangs für den Abgleich (gemeinsam für Stundenlauf und Rückblick-Test). */
export function merkmaleVon(v: Vorgang, eigene: ElementAuszug[], objekte?: ObjektTraeger): Merkmale {
  const betraege = belegBetraege(v, eigene);
  /* Geprüfter Zahlungsplan: Empfänger als Suchwort, belegter Betrag als weiterer Kandidat (Owner 13.12.2026). */
  const plan = planMerkmale(v);
  if (plan.betrag != null && plan.datum && !betraege.has(cent(plan.betrag))) betraege.set(cent(plan.betrag), { frueh: plan.datum, spaet: plan.datum });
  /* Eigene Buchung: deren Betrag ist belegt (Belegautomatik oder cc) — auch wenn der Beleg selbst nicht lesbar war. */
  if (v.buchung?.status === 'gebucht' && typeof v.buchung.betrag === 'number' && v.buchung.betrag > 0 && !betraege.has(cent(v.buchung.betrag))) {
    const d = String(v.buchung.zeit ?? v.erstellt).slice(0, 10);
    const frueh = [...betraege.values()].map((b) => b.frueh).sort()[0] ?? String(v.erstellt).slice(0, 10);
    betraege.set(cent(v.buchung.betrag), { frueh: frueh < d ? frueh : d, spaet: d });
  }
  return {
    kennung: v.kennung, betraege, richtung: erwarteteRichtung(`${v.titel} ${v.kurz ?? ''} ${v.naechsterSchritt} ${v.kurzfassung ?? ''}`),
    worte: [...new Set([...unterscheidendeWorte(v, eigene.map((e) => e.von ?? '')), ...plan.worte])],
    ibanEnden: [...String(v.naechsterSchritt ?? '').matchAll(/DE\d{2}\s?…\s?(\d{4})/g)].map((x) => x[1]),
    nummern: rechnungsNummern(v),
    ...(objekte ? { mandant: vorgangMandant(v, objekte) } : {}),
  };
}

/**
 * Beinahe-Treffer (Owner 13.12.2026, Baustein 3): Ein Umsatz, bei dem mindestens drei von vier Merkmalen passen —
 * Name (Gegenüber/IBAN-Ende), Rechnungsnummer, Betrag (±2 %), Datum (Fenster wie findeZahlung) — und der Betrag
 * höchstens 10 % abweicht. Nur eindeutig, sonst nichts. Er wird NICHT zugeordnet, sondern dem Owner mit Ja/Nein
 * gezeigt (Vorgang und Liste „Bewegungen ohne Vorgang“). WARUM: Bisher geschah bei knapp verfehlten Treffern gar
 * nichts (Holzmanufaktur: Name, Datum, Nummer passten, Betrag um 0,10 € daneben).
 */
export function beinaheTreffer(m: Merkmale, umsaetze: Umsatz[], vergeben: Set<number>, heute: string, abgelehnt: Set<number> = new Set()):
  { u: Umsatz; merkmale: string[] } | null {
  const betraege = [...m.betraege.entries()];
  if (!betraege.length && !m.nummern?.length) return null;
  const kandidaten: Array<{ u: Umsatz; merkmale: string[] }> = [];
  for (const u of umsaetze) {
    if (vergeben.has(u.id) || abgelehnt.has(u.id) || u.datum > bisVorlauf(heute) || gesperrt(m, u)) continue;
    if ((m.richtung === 'ein') !== (u.betrag > 0)) continue;
    const c = cent(u.betrag);
    const naechster = betraege.map(([b, d]) => ({ b, d, ab: Math.abs(b - c) })).sort((x, y) => x.ab - y.ab)[0];
    if (naechster && naechster.ab > naechster.b * 0.1) continue;
    if (!naechster && !m.nummern?.length) continue;
    const merkmale: string[] = [];
    const text = norm(`${u.gegenueber} ${u.text}`);
    /* Nur ein unterscheidendes Wort (≥ 6 Zeichen) zählt als Name: Live-Befund 13.12.2026 „Hotel Stadt Tuttlingen“
       ↔ „Fairmont Hotels“ hing allein an „hotel“. */
    if (m.worte.some((w) => w.length >= 6 && text.includes(w)) || (u.ibanEnde && m.ibanEnden.includes(u.ibanEnde))) merkmale.push('Name');
    const nr = nummerNorm(`${u.text} ${u.gegenueber}`);
    if (m.nummern?.some((n) => nr.includes(n))) merkmale.push('Rechnungsnummer');
    /* Stufe 6 (c): „Betrag“ nur exakt; „Betrag (fast)“ = ±2 % — zählt als Merkmal eines VORSCHLAGS, den der Owner
       bestätigt (dann gilt die Owner-Toleranz). Die 10 %-Suche bleibt: Beinahe-Treffer zeigen gerade knapp Verfehltes. */
    if (naechster && centGleich(c, naechster.b, { owner: true })) merkmale.push(naechster.ab === 0 ? 'Betrag' : 'Betrag (fast)');
    if (naechster) {
      const t = Date.parse(u.datum), frueh = Date.parse(naechster.d.frueh), spaet = Date.parse(naechster.d.spaet);
      if (!(t < frueh - 3 * TAG || t > frueh + 123 * TAG || t < spaet - 15 * TAG)) merkmale.push('Datum');
    }
    if (merkmale.length >= 3) kandidaten.push({ u, merkmale });
  }
  return kandidaten.length === 1 ? kandidaten[0] : null;
}

export function findeZahlung(m: Merkmale, umsaetze: Umsatz[], vergeben: Set<number>, heute: string): Umsatz | null {
  const perNummer = findeNachNummer(m, umsaetze, vergeben, heute);
  if (perNummer) return perNummer;
  if (!m.betraege.size || (!m.worte.length && !m.ibanEnden.length)) return null;
  const kandidaten: Array<{ u: Umsatz; abstand: number }> = [];
  for (const u of umsaetze) {
    /* Vorgemerkte Umsätze mit Buchungstag bis 5 Tage nach heute zählen (Owner 13.12.2026: am Sonntag überwiesen,
       Buchungstag Montag — die Zahlung ist geleistet und sollte sofort aus Vorgang und Liste fallen). */
    if (vergeben.has(u.id) || u.datum > bisVorlauf(heute) || gesperrt(m, u)) continue;
    if ((m.richtung === 'ein') !== (u.betrag > 0)) continue;
    const beleg = m.betraege.get(cent(u.betrag));
    if (!beleg) continue;
    const t = Date.parse(u.datum);
    const frueh = Date.parse(beleg.frueh);
    const spaet = Date.parse(beleg.spaet);
    if (t < frueh - 3 * TAG || t > frueh + 123 * TAG || t < spaet - 15 * TAG) continue;
    const text = norm(`${u.gegenueber} ${u.text}`);
    if (!m.worte.some((w) => text.includes(w)) && !(u.ibanEnde && m.ibanEnden.includes(u.ibanEnde))) continue;
    kandidaten.push({ u, abstand: Math.abs(t - spaet) });
  }
  kandidaten.sort((x, y) => x.abstand - y.abstand);
  if (!kandidaten.length) return null;
  if (kandidaten.length > 1 && kandidaten[1].abstand - kandidaten[0].abstand < 10 * TAG) return null;
  return kandidaten[0].u;
}

/** Eingang erwartet? Erstattung, Gutschrift, Rückzahlung, Mieteinnahme, Ausgangsrechnung — außer es wird ausgezahlt. */
export function erwarteteRichtung(text: string): 'aus' | 'ein' {
  const t = norm(text);
  /* NK-Abrechnung an den Mieter mit Nachzahlung: der Mieter zahlt, also Eingang (Fix a, 15.12.2026) — vor der
     „zahlung bis“-Regel, denn „Nachzahlung 237,51 € bis 14.12.“ hieß bisher Ausgang. Guthaben/Auszahlung bleibt Ausgang. */
  if (NK_NACHZAHLUNG_MIETER(t)) return 'ein';
  if (/auszahl|ueberweisung (an|veranlass)|zahlung (an|bis)/.test(t)) return 'aus';
  return /erstatt|gutschrift|rueckzahl|zahlungseingang|ausgangsrechnung|mieterloes|mieteinnahme|einnahme/.test(t) ? 'ein' : 'aus';
}

/** NK-, Heiz- oder Betriebskostenabrechnung an einen Mieter (Mieter, Versand oder Wohnung „W1“…) mit Nachzahlung,
    ohne Guthaben/Auszahlung/Erstattung. `t` ist normalisiert (klein, Umlaute aufgelöst). */
function NK_NACHZAHLUNG_MIETER(t: string): boolean {
  /* \bauszahl: „Vorauszahlung“ (neue monatliche Vorauszahlung im selben Schreiben) ist keine Auszahlung. */
  if (!/nachzahlung/.test(t) || /guthaben|\bauszahl|erstatt/.test(t)) return false;
  const abrechnung = /(nk|neben ?kosten|heiz ?kosten|betriebs ?kosten)[- ]?abrechnung|\bnk ?20\d\d\b/.test(t);
  return abrechnung && /mieter|versand|\bw\d+\b/.test(t);
}

const euro = (b: number) => `${b.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const tagText = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' });
const tagKurz = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit' }).replace(/\.?$/, '.');

export function zahlungText(z: Zahlung): string {
  return `${z.betrag < 0 ? 'Abgang' : 'Eingang'} ${euro(Math.abs(z.betrag))} am ${tagText(z.datum)}${z.gegenueber ? ` (${z.gegenueber})` : ''}, ${z.konto}`;
}

const ZAHLUNG_WORT = /überweis|ueberweis|zahl|lastschrift|abbuch|begleich|erstatt|gutschrift|eingang|fällig|faellig/i;

/** Feste Regel ohne KI: Sätze und Teilsätze über das Zahlen entfallen, die Zahlung wird genannt. */
export function schrittOhneKi(v: Pick<Vorgang, 'naechsterSchritt' | 'kurzfassung'>, z: Zahlung): { naechsterSchritt: string; kurzfassung: string } {
  const saetze = String(v.naechsterSchritt ?? '').split(/(?<=[.;])\s+/).filter((s) => !ZAHLUNG_WORT.test(s));
  /* Kurzfassung: Abschnitte („ – “) und darin Teilsätze („, “); der erste Teilsatz (die Handlung) bleibt immer. */
  const k = String(v.kurzfassung ?? '').replace(/…$/, '').split(/\s+[–-]\s+/)
    .map((abschnitt, i) => abschnitt.split(/,\s+/).filter((t, j) => (i === 0 && j === 0) || !ZAHLUNG_WORT.test(t)).join(', '))
    .filter(Boolean).join(' – ').replace(/[.,;\s]+$/, '');
  const wort = z.betrag > 0 ? 'eingegangen' : 'bezahlt';
  return {
    naechsterSchritt: [...saetze, `Zahlung erledigt: ${zahlungText(z)}.`].join(' ').trim(),
    kurzfassung: kurzfassungKuerzen(`${k}${k ? ' – ' : ''}${wort} ${tagKurz(z.datum)}`),
  };
}

/**
 * Ersatztext bei KI-Ausfall (KI-first, Owner-Freigabe 17.12.2026 15:43, Punkt 7; Gutachten §6 P04): Eine Wortliste löscht
 * keine Zahlungssätze mehr — der bisherige Schritt bleibt vollständig stehen, die gesehene Zahlung kommt als Tatsache
 * dazu, mit „prüfen“. Ob die Zahlung die Pflicht erfüllt, entscheidet erst die KI im nächsten Lauf oder der Owner.
 * (`schrittOhneKi` mit Streichen bleibt für die ausdrückliche Owner-Zuordnung, bewegungen.ts.)
 */
export function ersatzOhneKi(v: Pick<Vorgang, 'naechsterSchritt' | 'kurzfassung'>, z: Zahlung): { naechsterSchritt: string; kurzfassung: string } {
  const wort = z.betrag > 0 ? 'Eingang' : 'Abgang';
  const k = String(v.kurzfassung ?? '').replace(/…$/, '').replace(/[.,;\s]+$/, '');
  return {
    naechsterSchritt: `${String(v.naechsterSchritt ?? '').trim()} Zahlung gesehen: ${zahlungText(z)} — prüfen, ob damit erledigt.`.trim(),
    kurzfassung: kurzfassungKuerzen(`${k}${k ? ' – ' : ''}${wort} ${tagKurz(z.datum)} gesehen, prüfen`),
  };
}

/**
 * Neue Tatsachen → Vorgang neu bewerten (Owner 09.12.2026: „der einfachste Standard“). Bankumsatz und Buchung
 * sind Tatsachen wie neue Post; was sie erledigen, verschwindet aus dem nächsten Schritt. Ein Weg für alle,
 * damit nicht jede Quelle ihre eigene Sonderregel braucht.
 */
export const KI_SYSTEM = `Ein Vorgang im Sekretariat eines Unternehmers hat neue Tatsachen (Bankumsatz, Buchung in der Buchhaltung, Ablage).
Passe den nächsten Schritt an: Was durch die Tatsachen erledigt ist, entfällt — Zahlung gesehen: nichts mehr zu zahlen,
zu überweisen oder abzuwarten; Beleg gebucht: nicht mehr ablegen oder buchen; Termin im Kalender: nicht mehr eintragen. Was sonst noch zu tun ist, bleibt —
insbesondere bleibt eine Zahlung (Überweisung, Zahlungsziel) offen, solange keine Zahlung unter den Tatsachen steht.
Ist danach nichts mehr zu tun, setze "erledigt": true.
"kurzfassung": ${KURZFASSUNG_REGEL}
In der Kurzfassung: das Objekt aus dem Titel (z. B. S28, N24, abc-raum, privat) immer nennen; eine Zahlung genau als
„bezahlt TT.MM.“ (Abgang) bzw. „eingegangen TT.MM.“ (Eingang), eine Buchung als „verbucht“, ein Kalendertermin als „im Kalender TT.MM.“ — Zahlung nie „gebucht“ nennen.
Antworte nur mit JSON: {"naechsterSchritt": "...", "kurzfassung": "...", "erledigt": true|false}`;

/** Alle bekannten Tatsachen eines Vorgangs, für die KI (Zahlung und Buchung kennen sich gegenseitig). */
export function tatsachenVon(v: Pick<Vorgang, 'zahlung' | 'buchung' | 'termin'>): string[] {
  const t: string[] = [];
  if (v.zahlung) t.push(`Zahlung gesehen: ${zahlungText(v.zahlung)}`);
  if (v.buchung?.status === 'gebucht') {
    t.push(v.buchung.quelle === 'bikosoc'
      ? `Beleg in der Buchhaltung (bikosoc) gebucht: ${v.buchung.text}`
      : `Beleg abgelegt und gebucht (Belegautomatik): ${v.buchung.text}`);
  }
  if (v.termin) t.push(`Termin steht im Kalender: ${v.termin.betreff} am ${v.termin.anzeige}`);
  return t;
}

/** Nächster Schritt nach neuen Tatsachen: KI, wenn vorhanden; sonst und bei Fehlern die feste Ersatzregel. */
export async function neuerSchritt(v: Vorgang, tatsachen: string[], ersatz: { naechsterSchritt: string; kurzfassung: string },
  ki: KiClient | undefined, log: (s: string) => void = () => {}) {
  let neu = ersatz;
  let erledigt = false;
  let kosten = 0;
  if (ki) {
    try {
      const r = await ki(KI_SYSTEM, JSON.stringify({ titel: v.titel, naechsterSchritt: v.naechsterSchritt, wartetAuf: v.wartetAuf ?? null, tatsachen }));
      kosten = kostenUsd(r.tokensEin, r.tokensAus, r.cacheLesen, r.cacheSchreiben);
      const a = JSON.parse(jsonAus(r.text));
      if (typeof a?.naechsterSchritt === 'string' && a.naechsterSchritt.trim()) {
        neu = { naechsterSchritt: a.naechsterSchritt.trim().slice(0, 1500), kurzfassung: kurzfassungKuerzen(a.kurzfassung) || ersatz.kurzfassung };
        erledigt = a.erledigt === true;
        const g = zahlungBleibtOffen(v, tatsachen, neu);
        if (g) { neu = g; erledigt = false; }
      }
    } catch (e: any) { log(`[sekretariat] Neubewertung KI ${v.kennung}: ${String(e?.message ?? e).slice(0, 120)} — feste Regel`); }
  }
  return { neu, erledigt, kosten };
}

/**
 * Schutz gegen das Streichen offener Zahlungen (Befund 09.12.2026, ista S28: Nach „Beleg gebucht“ strich die KI
 * auch „Überweisung an ista SE“, obwohl kein Umsatz da war). Ohne Zahlungs-Tatsache bleibt eine verlangte Zahlung stehen.
 */
const ZAHLUNG_VERLANGT = /überweis|ueberweis|zahlungsziel|zahlung bis|zahlen bis|begleichen|zahlung (an|veranlass|freigeben)/i;
export function zahlungBleibtOffen(v: Pick<Vorgang, 'naechsterSchritt' | 'kurzfassung'>, tatsachen: string[],
  neu: { naechsterSchritt: string; kurzfassung: string }): { naechsterSchritt: string; kurzfassung: string } | null {
  if (tatsachen.some((t) => t.startsWith('Zahlung gesehen'))) return null;
  if (!ZAHLUNG_VERLANGT.test(`${v.naechsterSchritt} ${v.kurzfassung ?? ''}`)) return null;
  if (ZAHLUNG_VERLANGT.test(`${neu.naechsterSchritt} ${neu.kurzfassung}`)) return null;
  return {
    naechsterSchritt: `${neu.naechsterSchritt} Zahlung noch offen (kein Bankumsatz gesehen).`,
    kurzfassung: kurzfassungKuerzen(`${neu.kurzfassung.replace(/[.\s]+$/, '')} – Zahlung offen`),
  };
}

/** Ersatzregel Buchung ohne KI: Handlung „Beleg … buchen“ wird „Verbucht“, Hinweis im Schritt. */
export function schrittNachBuchungOhneKi(v: Pick<Vorgang, 'naechsterSchritt' | 'kurzfassung' | 'buchung'>): { naechsterSchritt: string; kurzfassung: string } {
  const k = String(v.kurzfassung ?? '').replace(/^Beleg[^:]*buchen[^:]*:\s*/i, '');
  const wer = v.buchung?.quelle === 'bikosoc' ? 'in bikosoc gebucht' : 'abgelegt und gebucht (Belegautomatik)';
  return {
    naechsterSchritt: `${String(v.naechsterSchritt ?? '').trim()} Beleg ist ${wer}.`.trim(),
    kurzfassung: kurzfassungKuerzen(`Verbucht: ${k}`),
  };
}

/** Gemeinsamer Abschluss einer Neubewertung: Felder setzen, Warten beenden, alten Freigabeschritt löschen, Vermerk. */
export async function anwenden(zustand: string, v: Vorgang, neu: { naechsterSchritt: string; kurzfassung: string }, erledigt: boolean,
  vermerk: string, setze: (x: Vorgang) => void, zeit: string,
  /** wer abschließt (Übergangsbeobachtung, Umbauplan Stufe 1): Zahlungsabgleich, Schlussregel, Aktenprüfung, Kalender, Owner */
  akteur: Akteur = 'zahlungsabgleich') {
  /* Stufe 2 (verbindlich): Weist die Übergangstabelle den Statuswechsel ab (z. B. Aktenprüfung schließt oder
     Pflichtangaben fehlen; die 24-h-Owner-Sperre ist seit 15.12.2026 entfernt), bleibt der Status; Schritt und Fakten gelten trotzdem. Ein
     abgewiesener Abschluss wird zum Vorschlag an den Owner statt still zu verschwinden. */
  let abgewiesen: string[] | null = null;
  /* Variante A (Stufe 7): Ein automatischer Abschluss (KI-Neubewertung nach Zahlung/Buchung, Schlussregel, Kalender)
     schließt nur unter den Bedingungen von A — sonst wird er ein Vorschlag wie bei einer Abweisung durch die Tabelle. */
  let vorbehalt: string | null = null;
  let wvGeweckt = false;
  await aendereVorgang(zustand, v.kennung, (x) => {
    setze(x);
    /* Wiedervorlage (Owner 15.12.2026 22:40): Eine dem Vorgang zugeordnete Zahlung/Buchung ist ein neuer Fakt. Geweckt
       wird gleich danach über ruhen.wecken (Akteur stundenlauf, Übergangstabelle unverändert); ein ruhender Vorgang
       wird hier nie abgeschlossen (unten), der Owner sieht ihn also wieder. */
    if (istWiedervorlage(x)) { wvGeweckt = true; if (erledigt && akteur !== 'owner') { vorbehalt = 'Vorgang lag auf Wiedervorlage'; erledigt = false; } }
    if (erledigt && akteur !== 'owner') { vorbehalt = schlussVorbehalt(x); if (vorbehalt) erledigt = false; }
    x.naechsterSchritt = vorbehalt ? `Abschluss vorgeschlagen (${vorbehalt}) – bitte „Erledigt“ bestätigen. ${neu.naechsterSchritt}`.slice(0, 1500) : neu.naechsterSchritt;
    x.kurzfassung = neu.kurzfassung;
    /* Warten auf diese Zahlung ist vorbei. Ruhende Vorgänge bleiben ruhend (Owner-Entscheidung). */
    if (x.status === 'wartet' && x.warten) beendeWarten(x, vermerk, zeit, false);   // „wartet“ mit Termin (warten.ts): eingetroffen
    else if (x.status === 'wartet' && (!x.wartetAuf || ZAHLUNG_WORT.test(x.wartetAuf))) { x.status = 'offen'; delete x.wartetAuf; }
    if (erledigt && x.status !== 'ruhend') { x.status = 'erledigt'; x.verweis = vermerk; }
    /* Punkt 1 (Owner 10.12.2026): neue Zahlung oder Buchung zu einem freigegebenen Vorgang → wieder offen. */
    else if (x.status === 'freigegeben') { x.status = 'offen'; x.geweckt = { zeit, grund: vermerk, bedingung: null }; }
    x.aktualisiert = zeit;
  }, { abbild: false, akteur: akteur, quelle: 'zahlungsabgleich.anwenden', beiAbweisung: (g) => { abgewiesen = g; } });
  if (abgewiesen && erledigt) {
    await aendereVorgang(zustand, v.kennung, (x) => {
      x.naechsterSchritt = `Abschluss vorgeschlagen – bitte „Erledigt“ bestätigen. ${neu.naechsterSchritt}`.slice(0, 1500);
      if ('verweis' in x && x.verweis === vermerk) delete x.verweis;
    }, { abbild: false, akteur: akteur, quelle: 'zahlungsabgleich.anwenden:vorschlag' });
  }
  if (wvGeweckt) await wecken(zustand, v, faktGrund(vermerk, zeit), zeit);
  /* Ein offener Freigabeschritt bezog sich auf den alten Schritt; stelleSchritteSicher legt bei Bedarf einen neuen an. */
  await query(`UPDATE sek_schritte SET status = 'erloschen', updated_at = now() WHERE vorgang = $1 AND status = 'offen'`, [v.kennung]);
  const abschluss = erledigt && !abgewiesen;
  const zusatz = abgewiesen ? ` — Statuswechsel nicht übernommen (${(abgewiesen as string[]).join('; ')})${erledigt ? ', Abschluss als Vorschlag' : ''}` : '';
  await query(
    `INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,$2,'system','sekretariat',$3,'{}'::jsonb,$4)`,
    [v.kennung, abschluss ? 'abschluss' : 'vermerk', `${vermerk}${abschluss ? ' — nichts mehr zu tun' : ''}${zusatz}`, zeit]);
}

/**
 * Buchungen nachziehen: Die Belegautomatik bucht und legt ab, der Vorgang sagte aber weiter „Beleg buchen“
 * (Befund 09.12.2026: 5 offene Vorgänge, u. a. Maurer MG24, ista S28). Je Buchung einmal (`buchung.nachgezogen`).
 */
export async function buchungenNachziehen(o: AbgleichOptionen): Promise<{ nachgezogen: number; erledigt: number; kostenUsd: number }> {
  const log = o.log ?? (() => {});
  const zeit = (o.jetzt ?? new Date()).toISOString();
  const { rows } = await query<{ daten: Vorgang }>(
    `SELECT daten FROM sek_vorgaenge WHERE status IN ('offen','wartet','freigegeben','ruhend')
        AND daten->'buchung'->>'status' = 'gebucht' AND NOT (daten->'buchung' ? 'nachgezogen')`);
  let erledigtZahl = 0, kosten = 0;
  for (const { daten: v } of rows) {
    if (o.trocken) { log(`[trocken] Buchung ${v.kurz ?? v.kennung}: ${v.buchung!.text.slice(0, 100)}`); continue; }
    const r = await neuerSchritt(v, tatsachenVon(v), schrittNachBuchungOhneKi(v), o.ki, log);
    kosten += r.kosten;
    await anwenden(o.zustand, v, r.neu, r.erledigt, `Beleg verbucht${v.buchung!.quelle === 'bikosoc' ? ' (bikosoc)' : ''}: ${v.buchung!.text.slice(0, 200)}`,
      (x) => { if (x.buchung) (x.buchung as any).nachgezogen = zeit; }, zeit);
    if (r.erledigt) erledigtZahl++;
    log(`[sekretariat] Buchung nachgezogen ${v.kurz ?? v.kennung}${r.erledigt ? ' → erledigt' : ''}`);
  }
  if (rows.length && !o.trocken) await schreibeAbbild(o.zustand);
  return { nachgezogen: o.trocken ? 0 : rows.length, erledigt: erledigtZahl, kostenUsd: Math.round(kosten * 1000) / 1000 };
}

export interface AbgleichOptionen { zustand: string; ki?: KiClient; jetzt?: Date; log?: (s: string) => void; /** nur zeigen, nichts schreiben, keine KI */ trocken?: boolean }
export interface AbgleichTreffer { vorgang: string; kurz: string | null; zahlung: Zahlung; erledigt: boolean }

export async function zahlungsabgleich(o: AbgleichOptionen): Promise<{ geprueft: number; treffer: AbgleichTreffer[]; kostenUsd: number }> {
  const log = o.log ?? (() => {});
  const jetzt = o.jetzt ?? new Date();
  const heute = jetzt.toISOString().slice(0, 10);
  const { rows: vorgaenge } = await query<{ daten: Vorgang }>(
    `SELECT daten FROM sek_vorgaenge WHERE status IN ('offen','wartet','freigegeben','ruhend')`);
  const { rows: elemente } = await query<ElementAuszug>(
    `SELECT daten->>'vorgang' AS vorgang, daten->>'datum' AS datum, daten->>'von' AS von, daten->'bewertung'->'fakten'->'betraege' AS betraege
       FROM sek_elemente WHERE daten->>'vorgang' IN (SELECT id FROM sek_vorgaenge WHERE status IN ('offen','wartet','freigegeben','ruhend'))`);
  const { rows: roh } = await query<{ id: string; booking_date: Date; amount: string; counterparty_name: string | null; counterparty_iban: string | null; reference: string | null; konto: string | null; inhaber: string | null; konto_id: string | null }>(
    `SELECT t.id, t.booking_date, t.amount, t.counterparty_name, t.counterparty_iban, t.reference, a.display_name AS konto, a.owner_name AS inhaber, a.id AS konto_id
       FROM banking_transactions t LEFT JOIN banking_accounts a ON a.id = t.account_id
      WHERE t.duplicate_of IS NULL AND t.booking_date >= now() - interval '200 days'`);
  const objekte = await ladeObjektTraeger(query as any);
  const gemischt = await ladeGemischteKonten(query as any);
  const umsaetze: Umsatz[] = roh.map((r) => ({
    id: Number(r.id), datum: new Date(r.booking_date).toISOString().slice(0, 10), betrag: Number(r.amount),
    gegenueber: r.counterparty_name ?? '', ibanEnde: (r.counterparty_iban ?? '').replace(/\s/g, '').slice(-4), text: r.reference ?? '', konto: r.konto ?? 'Bankkonto',
    kontoId: r.konto_id != null ? Number(r.konto_id) : undefined,
    mandant: kontoMandant(r.inhaber, r.konto_id != null ? Number(r.konto_id) : null, gemischt.has(Number(r.konto_id))),
  }));

  const vergeben = new Set<number>(vorgaenge.map((r) => r.daten.zahlung?.umsatz).filter((x): x is number => typeof x === 'number'));
  const { rows: frueher } = await query<{ u: string }>(`SELECT (daten->'zahlung'->>'umsatz') AS u FROM sek_vorgaenge WHERE daten ? 'zahlung'`);
  for (const r of frueher) if (r.u) vergeben.add(Number(r.u));
  /* Stufe 6: Teilzahlungen und zurückgenommene Zahlungen (samt Rücklastschrift) bleiben vergeben. */
  const { rows: weitere } = await query<{ u: string }>(
    `SELECT x->>'umsatz' AS u FROM sek_vorgaenge, jsonb_array_elements(coalesce(daten->'teilzahlungen','[]'::jsonb)) x
     UNION ALL SELECT x->>'umsatz' FROM sek_vorgaenge, jsonb_array_elements(coalesce(daten->'zahlungZurueck','[]'::jsonb)) x
     UNION ALL SELECT x->>'ruecklastschrift' FROM sek_vorgaenge, jsonb_array_elements(coalesce(daten->'zahlungZurueck','[]'::jsonb)) x`);
  for (const r of weitere) if (r.u) vergeben.add(Number(r.u));

  /* Stufe 6 (d) Rücklastschrift: zugeordnete Abbuchungen der letzten 60 Tage (auch erledigt) gegen Rückgaben prüfen. */
  const { rows: mitZahlung } = await query<{ daten: Vorgang }>(
    `SELECT daten FROM sek_vorgaenge WHERE daten ? 'zahlung' AND (daten->'zahlung'->>'datum')::date >= now() - interval '60 days'`);
  let zurueck = 0;
  for (const { daten: v } of mitZahlung) {
    const rl = ruecklastschriftFinden(v.zahlung!, umsaetze, vergeben);
    if (!rl) continue;
    vergeben.add(rl.id);
    zurueck++;
    if (o.trocken) { log(`[trocken] Rücklastschrift ${v.kurz ?? v.kennung}: ${rl.datum} ${rl.betrag} €`); continue; }
    const zeit = jetzt.toISOString();
    const text = `Rücklastschrift ${rl.datum.split('-').reverse().join('.')} (+${rl.betrag.toFixed(2).replace('.', ',')} € auf ${rl.konto}) – die Zahlung vom ${v.zahlung!.datum.split('-').reverse().join('.')} ist nicht geleistet.`;
    await aendereVorgang(o.zustand, v.kennung, (x) => {
      if (!x.zahlung || x.zahlung.umsatz !== v.zahlung!.umsatz) return false;
      x.zahlungZurueck = [...(x.zahlungZurueck ?? []), { ...x.zahlung, ruecklastschrift: rl.id, zeit }];
      delete x.zahlung;
      x.naechsterSchritt = `${text} Zahlung erneut veranlassen oder klären. ${x.naechsterSchritt ?? ''}`.trim();
      x.kurzfassung = kurzfassungKuerzen(`Rücklastschrift – ${x.kurzfassung ?? ''}`);
      if (x.status === 'erledigt' || x.status === 'freigegeben') { x.status = 'offen'; delete x.verweis; }
      else if (x.status === 'wartet') { x.status = 'offen'; delete x.warten; delete x.wartetAuf; }
      x.aktualisiert = zeit;
    }, { abbild: false, akteur: 'zahlungsabgleich', quelle: 'zahlungsabgleich.ruecklastschrift' });
    await query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,'vermerk','system','sekretariat',$2,$3::jsonb,$4)`,
      [v.kennung, text, JSON.stringify({ ruecklastschrift: rl.id, umsatz: v.zahlung!.umsatz }), zeit]);
    await auditLog({ actor: 'system', module: 'sekretariat', action: 'vorgang.ruecklastschrift', entityType: 'vorgang', entityId: v.kennung,
      before: { umsatz: v.zahlung!.umsatz }, after: { ruecklastschrift: rl.id }, source: 'zahlungsabgleich' });
    log(`[sekretariat] Rücklastschrift ${v.kurz ?? v.kennung}: ${rl.datum} ${rl.betrag} € → Zahlung zurückgenommen`);
  }

  const treffer: AbgleichTreffer[] = [];
  let vorschlaegeGeaendert = false;
  let kostenUsd = 0;
  let geprueft = 0;
  for (const { daten: v } of vorgaenge) {
    if (v.zahlung) continue;
    geprueft++;
    const eigene = elemente.filter((e) => e.vorgang === v.kennung);
    const m = merkmaleVon(v, eigene, objekte);
    const u = findeZahlung(m, umsaetze, vergeben, heute);
    if (!u) {
      /* Stufe 6 (d) Teilzahlung: Rechnungsnummer im Zweck, weniger als der belegte Betrag. */
      const tz = teilzahlungFinden(m, umsaetze, vergeben, heute, v.teilzahlungen ?? []);
      if (tz) {
        vergeben.add(tz.u.id);
        const teil = { umsatz: tz.u.id, datum: tz.u.datum, betrag: tz.u.betrag, gegenueber: tz.u.gegenueber, konto: tz.u.konto, gesehen: jetzt.toISOString() };
        if (o.trocken) { log(`[trocken] Teilzahlung ${v.kurz ?? v.kennung}: ${zahlungText(teil)} (Summe ${tz.summe} €)`); continue; }
        if (tz.vollstaendig) {
          /* Summe erreicht: Zahlung = Summe aller Teile (Schlussregel vergleicht mit der Buchung). */
          const z: Zahlung = { ...teil, betrag: Math.sign(tz.u.betrag) * tz.summe, zuordnung: 'nummer', teil: true };
          const { neu, erledigt, kosten } = await neuerSchritt(v, tatsachenVon({ ...v, zahlung: z }), ersatzOhneKi(v, z), o.ki, log);
          kostenUsd += kosten;
          await anwenden(o.zustand, v, neu, erledigt, `Restzahlung gesehen: ${zahlungText(teil)} – Summe ${tz.summe.toFixed(2).replace('.', ',')} € bezahlt`,
            (x) => { x.teilzahlungen = [...(x.teilzahlungen ?? []), teil]; x.zahlung = z; delete x.zahlungVorschlag; }, jetzt.toISOString());
          treffer.push({ vorgang: v.kennung, kurz: v.kurz ?? null, zahlung: z, erledigt });
        } else {
          const rest = ((einzigerBetrag(m) ?? 0) - tz.summe * 100) / 100;
          await aendereVorgang(o.zustand, v.kennung, (x) => {
            x.teilzahlungen = [...(x.teilzahlungen ?? []), teil];
            x.naechsterSchritt = `Teilzahlung ${zahlungText(teil)}; bisher ${tz.summe.toFixed(2).replace('.', ',')} €, Rest ${rest.toFixed(2).replace('.', ',')} € offen. ${String(x.naechsterSchritt ?? '').replace(/^Teilzahlung [^;]*;[^.]*offen\.\s*/, '')}`.trim();
            if (x.status === 'freigegeben') x.status = 'offen';
            x.aktualisiert = jetzt.toISOString();
          }, { abbild: false, akteur: 'zahlungsabgleich', quelle: 'zahlungsabgleich.teilzahlung' });
          vorschlaegeGeaendert = true;
        }
        log(`[sekretariat] Teilzahlung ${v.kurz ?? v.kennung}: ${zahlungText(teil)} (Summe ${tz.summe} €${tz.vollstaendig ? ', vollständig' : ''})`);
        continue;
      }
      /* Baustein 3 (Owner 13.12.2026): kein sicherer Treffer — ein eindeutiger Beinahe-Treffer wird dem Owner gezeigt. */
      const b = o.trocken ? null : beinaheTreffer(m, umsaetze, vergeben, heute, new Set(v.zahlungAbgelehnt ?? []));
      const alt = v.zahlungVorschlag?.umsatz ?? null;
      if ((b?.u.id ?? null) !== alt) {
        await aendereVorgang(o.zustand, v.kennung, (x) => {
          if (b) x.zahlungVorschlag = { umsatz: b.u.id, datum: b.u.datum, betrag: b.u.betrag, gegenueber: b.u.gegenueber, konto: b.u.konto, merkmale: b.merkmale, gesehen: jetzt.toISOString() };
          else delete x.zahlungVorschlag;
        }, { abbild: false, akteur: 'zahlungsabgleich', quelle: 'zahlungsabgleich.vorschlag' });
        vorschlaegeGeaendert = true;
        if (b) log(`[sekretariat] Beinahe-Treffer ${v.kurz ?? v.kennung}: ${b.u.betrag} € ${b.u.datum} ${b.u.gegenueber} (${b.merkmale.join(', ')})`);
      }
      continue;
    }
    vergeben.add(u.id);
    if (o.trocken) {
      const z0: Zahlung = { umsatz: u.id, datum: u.datum, betrag: u.betrag, gegenueber: u.gegenueber, konto: u.konto, gesehen: jetzt.toISOString() };
      treffer.push({ vorgang: v.kennung, kurz: v.kurz ?? null, zahlung: z0, erledigt: false });
      log(`[trocken] ${v.kurz ?? v.kennung} (${v.status}): ${zahlungText(z0)} | vorher: ${v.kurzfassung ?? v.naechsterSchritt.slice(0, 100)}`);
      continue;
    }
    const z: Zahlung = { umsatz: u.id, datum: u.datum, betrag: u.betrag, gegenueber: u.gegenueber, konto: u.konto, gesehen: jetzt.toISOString(),
      zuordnung: m.nummern?.some((n) => nummerNorm(`${u.text} ${u.gegenueber}`).includes(n)) ? 'nummer' : 'betrag' };

    const { neu, erledigt, kosten } = await neuerSchritt(v, tatsachenVon({ ...v, zahlung: z }), ersatzOhneKi(v, z), o.ki, log);
    kostenUsd += kosten;
    const zeit = jetzt.toISOString();
    await anwenden(o.zustand, v, neu, erledigt, `Zahlung gesehen: ${zahlungText(z)}`, (x) => { x.zahlung = z; delete x.zahlungVorschlag; }, zeit);
    await auditLog({ actor: 'system', module: 'sekretariat', action: 'vorgang.zahlung', entityType: 'vorgang', entityId: v.kennung,
      after: { umsatz: u.id, betrag: u.betrag, datum: u.datum, erledigt }, source: 'zahlungsabgleich' });
    treffer.push({ vorgang: v.kennung, kurz: v.kurz ?? null, zahlung: z, erledigt });
    log(`[sekretariat] Zahlung ${v.kurz ?? v.kennung}: ${zahlungText(z)}${erledigt ? ' → erledigt' : ''}`);
  }
  /* Stufe 6 (d) Sammelzahlung: ein Umsatz, mehrere Rechnungsnummern, Betrag = Summe — nach den Einzeltreffern. */
  const ohneZahlung = vorgaenge.map((r) => r.daten).filter((v) => !v.zahlung && !treffer.some((t) => t.vorgang === v.kennung) && !(v.teilzahlungen ?? []).length);
  const merk = new Map(ohneZahlung.map((v) => [v.kennung, merkmaleVon(v, elemente.filter((e) => e.vorgang === v.kennung), objekte)]));
  for (const sz of sammelzahlungenFinden([...merk.values()], umsaetze, vergeben, heute)) {
    vergeben.add(sz.u.id);
    for (const a of sz.anteile) {
      const v = ohneZahlung.find((x) => x.kennung === a.kennung)!;
      const z: Zahlung = { umsatz: sz.u.id, datum: sz.u.datum, betrag: a.betrag, gegenueber: sz.u.gegenueber, konto: sz.u.konto, gesehen: jetzt.toISOString(), zuordnung: 'nummer', sammel: sz.anteile.length };
      if (o.trocken) { log(`[trocken] Sammelzahlung ${v.kurz ?? v.kennung}: Anteil ${a.betrag} € von ${sz.u.betrag} €`); treffer.push({ vorgang: v.kennung, kurz: v.kurz ?? null, zahlung: z, erledigt: false }); continue; }
      const { neu, erledigt, kosten } = await neuerSchritt(v, tatsachenVon({ ...v, zahlung: z }), ersatzOhneKi(v, z), o.ki, log);
      kostenUsd += kosten;
      await anwenden(o.zustand, v, neu, erledigt, `Sammelzahlung gesehen: ${zahlungText(z)} (Anteil an ${sz.u.betrag.toFixed(2).replace('.', ',')} € für ${sz.anteile.length} Rechnungen)`,
        (x) => { x.zahlung = z; delete x.zahlungVorschlag; }, jetzt.toISOString());
      treffer.push({ vorgang: v.kennung, kurz: v.kurz ?? null, zahlung: z, erledigt });
      log(`[sekretariat] Sammelzahlung ${v.kurz ?? v.kennung}: Anteil ${a.betrag} € von ${sz.u.betrag} €`);
    }
  }
  if (zurueck) vorschlaegeGeaendert = true;
  if ((treffer.length || vorschlaegeGeaendert) && !o.trocken) await schreibeAbbild(o.zustand);
  return { geprueft, treffer, kostenUsd: Math.round(kostenUsd * 1000) / 1000 };
}
