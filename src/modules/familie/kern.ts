/**
 * familie — Volksbank-Konten der Familie, getrennt von den Zahlen des Owners.
 *
 * Owner-Auftrag 29.11.2026 18:13 („ja, außerdem go bikosoc“). Unter dem Volksbank-Zugang
 * des Owners erscheinen Fremdkonten (Eltern, Schwiegereltern, Darlehen Claudia, Patenkind).
 * Regel vom 28.10.2026 bleibt: Sie zählen NICHT in Burn, Liquidität, Privatausgaben,
 * Monatsabschluss oder sonstige Auswertungen des Owners.
 *
 * WARUM eine eigene Ablage statt banking_transactions: Mehrere Auswertungen lesen
 * banking_transactions ohne Kontofilter (Mietzuordnung, Buchungsvorschläge, Pilot
 * Buchhaltung). Familienumsätze dort — etwa die Miete von Klaus an La Perla — würden als
 * Mieteingang oder Ausgabe des Owners erscheinen. Deshalb:
 *   - banking_accounts: die Konten bleiben `status = 'archived'` (überall ausgeschlossen),
 *     nur `account_type = 'familie'` markiert sie für den Abruf;
 *   - Stammdaten und manuelle Salden: artifacts/personal/familie/familie.json;
 *   - Umsätze und FinTS-Salden: artifacts/personal/familie/umsaetze/<kennung>.json.
 * Ausnahme: Claudias Kreditkarte (…2557) zahlt der Owner — sie bleibt sein Konto in
 * banking_accounts (aktiv) und wird hier nur ANGEZEIGT (`quelle: 'jb-konto'`).
 *
 * Später wandert das 1:1 in die geplanten Tabellen `mandanten` (Personen) und Konten
 * (SYSTEMHANDBUCH 5.2). Die Stammdatei führt Endziffern als Kennung; angezeigt wird die volle IBAN aus banking_accounts,
 * wo das Konto verknüpft ist (Owner 24.12.2026: Klartext).
 */
import fs from 'node:fs';
import path from 'node:path';

export const FAMILIE_DIR = path.join(process.env.HOME || '/root', '.openclaw/workspace/artifacts/personal/familie');
export const FAMILIE_DATEI = path.join(FAMILIE_DIR, 'familie.json');
export const UMSATZ_DIR = path.join(FAMILIE_DIR, 'umsaetze');

export type KontoArt = 'giro' | 'termingeld' | 'depot' | 'geschaeftsanteile' | 'darlehen' | 'kreditkarte' | 'sparkonto';

export interface FamPerson {
  id: string;
  name: string;
  rolle: string;
  kundennummer?: string;
  status: string;
  hinweis?: string;
}

export interface Dauerposten { text: string; betrag: number; rhythmus: string }

export interface FamKonto {
  kennung: string;
  person: string;
  art: KontoArt;
  bezeichnung: string;
  /** Endziffern als Kennung der Stammdatei */
  endziffern: string;
  /** fints = Abruf nach „Bank verbinden“; manuell = aus Online-Banking übernommen; jb-konto = Konto des Owners, hier nur Anzeige */
  quelle: 'fints' | 'manuell' | 'jb-konto';
  bankAccountId?: number | null;
  /** Stammdatensaldo (manuell); FinTS-Salden stehen in der Umsatzdatei */
  saldo: number | null;
  saldoDatum: string | null;
  saldoQuelle?: string;
  dauerposten?: Dauerposten[];
  hinweis?: string;
}

export interface FamilieDaten {
  schema: 'familie-v1';
  stand: string;
  regel: string;
  personen: FamPerson[];
  konten: FamKonto[];
}

export interface FamUmsatz {
  id: string;
  datum: string;
  betrag: number;
  gegenpartei: string;
  zweck: string;
}

export interface UmsatzDatei {
  saldo: number | null;
  saldoDatum: string | null;
  abgerufen: string | null;
  umsaetze: FamUmsatz[];
}

/* ── Ablage ──────────────────────────────────────────────────────────────── */

export function ladeFamilie(datei = FAMILIE_DATEI): FamilieDaten | null {
  try {
    const d = JSON.parse(fs.readFileSync(datei, 'utf-8'));
    return d?.schema === 'familie-v1' && Array.isArray(d.personen) && Array.isArray(d.konten) ? d as FamilieDaten : null;
  } catch { return null; }
}

/** Kennung landet im Dateinamen: nur Kleinbuchstaben, Ziffern, Bindestrich (kein Pfad). */
function pruefeKennung(kennung: string): void {
  if (!/^[a-z0-9-]{1,40}$/.test(kennung)) throw new Error(`Ungültige Konto-Kennung: ${kennung.slice(0, 40)}`);
}

export function ladeUmsaetze(kennung: string, dir = UMSATZ_DIR): UmsatzDatei {
  pruefeKennung(kennung);
  try { return JSON.parse(fs.readFileSync(path.join(dir, `${kennung}.json`), 'utf-8')) as UmsatzDatei; }
  catch { return { saldo: null, saldoDatum: null, abgerufen: null, umsaetze: [] }; }
}

/** Kennung zu einer Bankkonto-ID (banking_accounts.id) — nur Konten mit Quelle fints. */
export function kontoZuBankId(daten: FamilieDaten | null, bankAccountId: number): FamKonto | null {
  return daten?.konten.find((k) => k.quelle === 'fints' && Number(k.bankAccountId) === Number(bankAccountId)) ?? null;
}

/**
 * Abruf übernehmen: Umsätze über die Bank-ID entdoppeln (gleiche ID = gleiche Buchung),
 * Saldo setzen. Schreibt atomar (Temp-Datei + rename). Liefert die Zahl neuer Umsätze.
 */
export function speichereFamilienAbruf(
  kennung: string,
  abruf: { balance?: number | null; transactions: Array<Record<string, any>> },
  jetztIso: string,
  dir = UMSATZ_DIR,
): number {
  pruefeKennung(kennung);
  fs.mkdirSync(dir, { recursive: true });
  const alt = ladeUmsaetze(kennung, dir);
  const bekannt = new Set(alt.umsaetze.map((u) => u.id));
  let neu = 0;
  for (const tx of abruf.transactions ?? []) {
    const id = String(tx.bank_transaction_id ?? tx.legacy_transaction_id ?? '').trim()
      || `${tx.booking_date}|${tx.amount}|${String(tx.reference ?? '').slice(0, 40)}`;
    if (bekannt.has(id)) continue;
    bekannt.add(id);
    alt.umsaetze.push({
      id,
      datum: String(tx.value_date ?? tx.booking_date ?? '').slice(0, 10),
      betrag: Number(tx.amount),
      gegenpartei: String(tx.counterparty_name ?? ''),
      zweck: String(tx.reference ?? '').slice(0, 300),
    });
    neu++;
  }
  alt.umsaetze.sort((a, b) => a.datum.localeCompare(b.datum));
  if (abruf.balance != null) { alt.saldo = Number(abruf.balance); alt.saldoDatum = jetztIso.slice(0, 10); }
  alt.abgerufen = jetztIso;
  const ziel = path.join(dir, `${kennung}.json`);
  const tmp = `${ziel}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(alt, null, 1));
  fs.renameSync(tmp, ziel);
  return neu;
}

/* ── Auswertung (rein) ───────────────────────────────────────────────────── */

/** Einzelne Abbuchung ab diesem Betrag gilt als ungewöhnlich hoch (Owner-Vorgabe „ungewöhnlich hohe Abbuchung“). */
export const HOHE_ABBUCHUNG_EUR = 1500;
/** Kreditkarte Claudia: Belastungen über diesem Betrag im Monat sind auffällig (Owner 29.11.2026). */
export const KARTE_CLAUDIA_EUR = 2000;
const RUECKBUCHUNG = /r(ü|ue)ckbuch|r(ü|ue)cklast|r(ü|ue)ckforder|r(ü|ue)ck(ü|ue)berweis|storno|retour.*lastschrift/i;

export interface KontoMonat {
  kennung: string;
  bezeichnung: string;
  endziffern: string;
  /** volle IBAN zur Anzeige, wenn das Konto mit banking_accounts verknüpft ist */
  iban?: string;
  art: KontoArt;
  quelle: FamKonto['quelle'];
  saldo: number | null;
  saldoDatum: string | null;
  eingaenge: number;
  ausgaenge: number;
  anzahl: number;
  auffaellig: string[];
  dauerposten: Dauerposten[];
  hinweis?: string;
}

export interface PersonMonat {
  person: FamPerson;
  monat: string;
  /** Summe der Salden ohne die Kreditkarte, die der Owner zahlt */
  saldo: number;
  veraenderung: number;
  konten: KontoMonat[];
  auffaellig: string[];
}

const euro = (n: number) => `${n < 0 ? '−' : ''}${Math.abs(Math.round(n)).toLocaleString('de-DE')} €`;

/**
 * Monatsübersicht je Person. `umsaetzeVon` liefert die Umsätze eines Kontos (Familienablage
 * oder — für die Karte, die der Owner zahlt — gelesen aus banking_transactions).
 */
export function monatsuebersicht(
  daten: FamilieDaten,
  monat: string,
  umsaetzeVon: (k: FamKonto) => { saldo: number | null; saldoDatum: string | null; umsaetze: FamUmsatz[] },
): PersonMonat[] {
  return daten.personen.map((person) => {
    const konten: KontoMonat[] = daten.konten.filter((k) => k.person === person.id).map((k) => {
      const u = umsaetzeVon(k);
      const imMonat = u.umsaetze.filter((x) => x.datum.startsWith(monat));
      const eingaenge = imMonat.filter((x) => x.betrag > 0).reduce((s, x) => s + x.betrag, 0);
      const ausgaenge = imMonat.filter((x) => x.betrag < 0).reduce((s, x) => s + x.betrag, 0);
      const auffaellig: string[] = [];
      for (const x of imMonat) {
        if (RUECKBUCHUNG.test(`${x.gegenpartei} ${x.zweck}`)) auffaellig.push(`Rückbuchung ${euro(x.betrag)} (${x.datum.slice(8, 10)}.${x.datum.slice(5, 7)}.)`);
        else if (x.betrag <= -HOHE_ABBUCHUNG_EUR) auffaellig.push(`hohe Abbuchung ${euro(x.betrag)} ${x.gegenpartei.slice(0, 30)}`.trim());
      }
      if (k.art === 'kreditkarte' && -ausgaenge > KARTE_CLAUDIA_EUR) auffaellig.push(`Kreditkarte ${euro(-ausgaenge)} im Monat (über ${euro(KARTE_CLAUDIA_EUR)})`);
      const saldo = u.saldo ?? k.saldo;
      return {
        kennung: k.kennung, bezeichnung: k.bezeichnung, endziffern: k.endziffern, art: k.art, quelle: k.quelle,
        saldo, saldoDatum: u.saldoDatum ?? k.saldoDatum, eingaenge: rund(eingaenge), ausgaenge: rund(ausgaenge),
        anzahl: imMonat.length, auffaellig, dauerposten: k.dauerposten ?? [], hinweis: k.hinweis,
      };
    });
    const zaehlend = konten.filter((k) => k.quelle !== 'jb-konto');
    return {
      person, monat, konten,
      saldo: rund(zaehlend.reduce((s, k) => s + (k.saldo ?? 0), 0)),
      veraenderung: rund(zaehlend.reduce((s, k) => s + k.eingaenge + k.ausgaenge, 0)),
      auffaellig: konten.flatMap((k) => k.auffaellig),
    };
  });
}

function rund(n: number): number { return Math.round(n * 100) / 100; }

/** Vormonat eines Tages (YYYY-MM-DD) als YYYY-MM. */
export function vormonat(tag: string): string {
  const [j, m] = tag.split('-').map(Number);
  return m === 1 ? `${j - 1}-12` : `${j}-${String(m - 1).padStart(2, '0')}`;
}

const MONATE = ['Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sep.', 'Okt.', 'Nov.', 'Dez.'];

/**
 * Familienzeilen für das Abendbriefing — nur am 1. eines Monats, für den Vormonat
 * (Owner: „monatlich mit dem Monatsabschluss“; einen Monatsabschluss im Code gibt es noch
 * nicht, der Monatswechsel ist der Stichtag). Eine Zeile je Person (Summen je Person; Konten stehen im Reiter Familie).
 */
export function familieMonatszeilen(heute: string, uebersicht: PersonMonat[] | null): string[] {
  if (!heute.endsWith('-01') || !uebersicht) return [];
  const m = uebersicht[0]?.monat;
  if (!m) return [];
  const zeilen = [`👪 Familie ${MONATE[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`];
  for (const p of uebersicht) {
    if (!p.konten.length) continue;
    const auff = p.auffaellig.length ? ` · ⚠️ ${p.auffaellig.slice(0, 2).join('; ')}${p.auffaellig.length > 2 ? ` (+${p.auffaellig.length - 2})` : ''}` : '';
    zeilen.push(`  ${p.person.name}: ${euro(p.saldo)} (${p.veraenderung >= 0 ? '+' : ''}${euro(p.veraenderung)})${auff}`);
  }
  return zeilen.length > 1 ? zeilen : [];
}
