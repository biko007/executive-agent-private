/**
 * sekretariat/element — eine Neuheit (Mail oder Dokument), Vorfilter und das
 * zweite, deterministische Netz.
 *
 * Spec v1, „Sicherstellen" 2: Unabhängig von der KI werden Frist + Aufforderung,
 * Betrag + Rechnung/Mahnung, Behördenabsender, Vertrag/Kündigung und
 * Bank/Versicherung erkannt. Nur wenn KI UND Netz „unwichtig" sagen, bleibt es
 * still. Der Vorfilter nimmt nur Offensichtliches heraus — und Gesundheitspost
 * immer, sie geht nie an das Modell.
 */

import { belegMerkmal, type Regelwerk } from '../mail-register/relevanz.js';
import { ausschluss as inventarAusschluss } from '../mail/index.js';
import { dokAusschluss, type DokRegeln } from '../doc-register/relevanz.js';

export interface Element {
  typ: 'mail' | 'dokument';
  /** m-… oder d-… (wie im Register). */
  kennung: string;
  /** m365 | yahoo | data | sharepoint | onedrive | dropbox | icloud */
  quelle: string;
  datum: string;
  /** Betreff bzw. Dateiname. */
  titel: string;
  /** Absenderadresse bzw. Ordnerpfad. */
  von: string;
  vonName?: string;
  /** Mailtext (seit 17.12.2026 ungekürzt) bzw. PDF-Text. */
  text: string;
  /** Inhalt (Text oder Anhang) nicht vollständig lesbar — dann nie still ablegen (KI-first 17.12.2026). */
  lesefehler?: string;
  /** Anhänge sind schon an `text` gehängt (lauf.ts). */
  anhaengeGelesen?: boolean;
  anhaenge?: string[];
  /** Mail: eigene Message-ID und die Thread-Kopfzeilen. */
  messageId?: string;
  threadIds?: string[];
  /** Mail: Ordner und Kopfzeilen für den Vorfilter. */
  ordner?: string;
  kopf?: Record<string, string>;
  /** Dokument: Pfad. */
  pfad?: string;
  kopie?: boolean;
  /** Dokument: Datei-ID und Inhalts-Hash der Ablage (Register) — Erkennung eigener Ablagen (10.12.2026). */
  dateiId?: string;
  hash?: string;
}

/**
 * Vorfilter — KI-first (Owner-Freigabe 17.12.2026 15:43, Panel-Gutachten §1): Ohne KI wird nur noch abgeschlossen, was
 * sich TECHNISCH beweisen lässt. Fachliche Ausschlüsse (Newsletter, Paketstatus, Systemmeldung, Social, Werbung, Verein,
 * Eltern-Pfad, Dateityp) entscheiden nichts mehr; das bewertet die KI, das zweite Netz läuft daneben.
 *
 * Bleibt ohne KI:
 *   - eigene Mail — nur aus einem Gesendet-Ordner (die eigene Absenderadresse allein beweist keinen Versand, V02);
 *   - Gesundheit — lokal, nie an das Modell, aber sichtbar („Privat/Gesundheit (ungeprüft)“), siehe gesundheitBefund;
 *   - Dokumente: System-/temporäre Datei, eigener Kanal/cc-Ablage, inhaltsgleiche Kopie (SHA-256, V18), Foto im Fotoordner.
 * Eigene Ablagen und Artefakte (Datei-ID/Hash) sowie unveränderte Wiederholungen erkennt lauf.ts vorher.
 *
 * `kopfAusschluss` (mail-register) bleibt unverändert für das Mail-Register und den Stundenbericht; im Sekretariat
 * ist sein Ergebnis nur noch ein Hinweis.
 */
/** Familienpost (Mandant „familie“): GMX-Postfach der Eltern oder Dokument unter dem Eltern-Pfad. Hart, nie von der KI
    entschieden (Owner 08.12.2026 / 27.10.2026). Seit KI-first (17.12.2026) gehen Eltern-Dokumente zur KI, bleiben aber
    im Mandanten „familie“ — nie ein Objekt, nie ein Vorgang des Owners. */
export function istFamilie(e: Pick<Element, 'typ' | 'quelle' | 'pfad' | 'von'>, dok: DokRegeln): boolean {
  if (e.quelle === 'gmx') return true;
  return e.typ === 'dokument' && new RegExp(dok.elternMuster, 'i').test(String(e.pfad ?? e.von ?? '').toLowerCase());
}

export function vorfilter(e: Element, regeln: Regelwerk, dok: DokRegeln): string | null {
  const g = gesundheitBefund(e, regeln);
  if (e.typ === 'mail') {
    if (GESENDET_ORDNER.test((e.ordner ?? '').split('/').pop()?.trim() ?? '')) return 'eigene Mail';
    return g ? 'Gesundheit' : null;
  }
  const aus = dokAusschluss({ name: e.titel, pfad: e.pfad ?? e.von }, dok, e.kopie);
  if (aus && DOK_TECHNISCH.has(aus)) return aus;
  return g ? 'Gesundheit' : null;
}

/** Gesendet-Ordner (M365 deutsch/englisch, IMAP). */
const GESENDET_ORDNER = /^(sent items|sent|gesendete elemente|gesendet|gesendete objekte|\[gmail\]\/gesendet)$/i;
/** Technisch beweisbare Dokument-Ausschlüsse (dokAusschluss); „Privat (Eltern)“ und „Dateityp“ gehen seit 17.12.2026 zur KI. */
const DOK_TECHNISCH = new Set(['System/temporär', 'eigener Kanal/cc-Ablage', 'Kopie aus anderer Ablage', 'Foto']);

/**
 * Gesundheitspost (Owner-Freigabe 17.12.2026, Punkt 3): eindeutige Quellen sind hart („sicher“); Wortanfänge, Betreff-
 * und Anhangwörter sowie gemischte Versicherer sind nur ein Warnsignal („verdacht“). Beides bleibt LOKAL — kein
 * Modellaufruf — und erscheint im Dashboard als „Privat/Gesundheit (ungeprüft)“. Der Mailtext allein zählt nicht
 * (Chat-Review 27.10.2026: „Befund: 165 kWh Wärme …“).
 */
export function gesundheitBefund(e: Pick<Element, 'titel'> & { von?: string; vonName?: string; anhaenge?: string[]; typ?: Element['typ']; pfad?: string },
  regeln?: Regelwerk): { art: 'sicher' | 'verdacht'; grund: string } | null {
  const von = (e.von ?? '').toLowerCase();
  if (e.typ !== 'dokument' && von) {
    if (GESUNDHEIT_SICHER.test(von)) return { art: 'sicher', grund: 'Absender Arztpraxis/Klinik/Labor/Apotheke/Krankenkasse' };
    if (regeln?.ausschluss?.gesundheitAbsender && new RegExp(regeln.ausschluss.gesundheitAbsender, 'i').test(von)) {
      return { art: 'sicher', grund: 'Absender aus der Gesundheitsliste der Regeldatei' };
    }
    if (GESUNDHEIT_MISCH.test(von)) return { art: 'verdacht', grund: 'Absender Kranken-/Mischversicherer' };
  }
  if (GESUNDHEIT_BETREFF.test(`${e.titel}\n${(e.anhaenge ?? []).join('\n')}`)) return { art: 'verdacht', grund: 'Gesundheitswort in Betreff/Anhang' };
  const feld = e.typ === 'dokument' ? `${e.pfad ?? ''} ${e.titel}` : `${e.titel} ${von} ${e.vonName ?? ''}`;
  if (inventarAusschluss({ betreff: feld, adresse: '', name: '' }) === 'gesundheit') return { art: 'verdacht', grund: 'Gesundheits-Wortanfang' };
  return null;
}

/** Abwärtskompatibel: true, sobald ein Gesundheits-Befund (sicher oder Verdacht) vorliegt. */
export function gesundheitImText(e: Pick<Element, 'titel'> & { von?: string; anhaenge?: string[] }): boolean {
  return !!gesundheitBefund(e);
}

/**
 * Eine gemeinsame technische Sperre vor JEDEM Modellaufruf des Sekretariats (Owner-Freigabe 17.12.2026, Punkt 3):
 * anthropicClient und die Bildabschrift prüfen den gesamten Nutzertext. Hart gesperrt wird, was eindeutig ist — eine
 * Absenderadresse einer Gesundheitsquelle oder eines Krankenversicherers irgendwo im Text, oder eine Zeile
 * „Betreff:/Dateiname:/Anhänge:“ mit Gesundheitsbefund. Wirft `GesundheitsSperre`.
 */
export class GesundheitsSperre extends Error {
  constructor(grund: string) { super(`Gesundheitssperre: ${grund} — kein Modellaufruf`); this.name = 'GesundheitsSperre'; }
}
export function pruefeModellEingabe(text: string): void {
  for (const adr of text.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) ?? []) {
    if (GESUNDHEIT_SICHER.test(adr) || GESUNDHEIT_MISCH.test(adr)) throw new GesundheitsSperre('Adresse einer Gesundheitsquelle');
  }
  for (const z of text.split('\n')) {
    const m = z.match(/^(Betreff|Dateiname|Anhänge):\s*(.*)$/);
    if (m && gesundheitBefund({ titel: m[2], typ: m[1] === 'Dateiname' ? 'dokument' : 'mail' })) throw new GesundheitsSperre(`${m[1]} mit Gesundheitsbefund`);
  }
}

const GESUNDHEIT_SICHER = /@([a-z0-9-]+\.)*(praxis[a-z-]*|arztpraxis[a-z-]*|[a-z-]*klinik[a-z-]*|[a-z-]*klinikum[a-z-]*|krankenhaus[a-z-]*|[a-z-]*labor[a-z-]*|apotheke[a-z-]*|aok|tk|barmer|dak|ikk[a-z-]*|bkk[a-z-]*|beihilfe[a-z-]*)\.[a-z.]+$/i;
/* Gemischte Versicherer (Kranken- und Sachversicherung): Warnsignal, nie pauschal frei (Gutachten V05). */
const GESUNDHEIT_MISCH = /@([a-z0-9-]+\.)*(debeka|dkv|signal-iduna|hallesche|barmenia|lkh)\.[a-z.]+$/i;
const GESUNDHEIT_BETREFF = /\b(arztbrief|arztpraxis|praxis dr|dr\. med|zahnarzt|hausarzt|facharzt|klinik|krankenhaus|laborbefund|laborwert|blutbild|krankenkasse|krankenversicherung|pflegekasse|beihilfe|rezept|apotheke|patient(?:in|en)?|arzttermin|impfung)(?![a-zäöüß])/i;

// ── Zweites Netz ───────────────────────────────────────────────────────────

const DATUM = /\b(\d{1,2}\.\s?\d{1,2}\.\s?(20)?\d{2}|\d{1,2}\.\s?(januar|februar|märz|maerz|april|mai|juni|juli|august|september|oktober|november|dezember)(\s?20\d{2})?|20\d{2}-\d{2}-\d{2})\b/i;
const AUFFORDERUNG = /\b(bis (zum|spätestens|spaetestens)?|spätestens|spaetestens|frist|innerhalb von|bitten wir|fordern|auffordern|aufgefordert|einzureichen|vorzulegen|nachzuweisen|zu zahlen|zu überweisen|zu ueberweisen|zahlbar)\b/i;
const BETRAG = /(\d{1,3}(\.\d{3})*,\d{2}\s?(€|eur\b|euro\b))|((€|eur)\s?\d{1,3}(\.\d{3})*,\d{2})/i;
const RECHNUNG = /\b(rechnung|mahnung|zahlungserinnerung|forderung|offener betrag|gutschrift|abschlag|invoice|receipt)\b/i;
const BEHOERDE_ABSENDER = /@([a-z0-9-]+\.)*(tuttlingen\.de|landkreis-[a-z-]+\.de|lra-?[a-z]*\.de|finanzamt[a-z-]*\.de|[a-z-]+\.bund\.de|bzst\.de|elster\.de|[a-z-]*\.bwl\.de|bw\.de|stadt-[a-z-]+\.de|gemeinde-[a-z-]+\.de|amtsgericht[a-z-]*\.de|justiz\.[a-z-]+\.de|zoll\.de|drv-[a-z-]+\.de|deutsche-rentenversicherung[a-z-]*\.de|drv\.de|rentenservice\.de)$/i;
/* Rente und Nachlass seit 08.12.2026 (GMX-Postfach der Eltern: DRV, Nachlassgericht, Erbschein). */
const BEHOERDE_TEXT = /\b(finanzamt|landratsamt|stadtverwaltung|bauamt|bescheid|aktenzeichen|kassenzeichen|steuernummer|ordnungsamt|amtsgericht|grundbuchamt|nachlassgericht|nachlass|erbschein|testament|rentenversicherung|rentenbescheid|rentenzahlung|witwenrente|sterbevierteljahr|versicherungsnummer)\b/i;
const VERTRAG = /\b(vertrag|kündigung|kuendigung|gekündigt|kündigen|vertragsende|verlängerung|verlaengerung|laufzeit)\b/i;
const BANK_VERSICHERUNG = /\b(bank|sparkasse|volksbank|kontoauszug|lastschrift|darlehen|kredit|versicherung|police|schadenmeldung|schadennummer|beitragsrechnung)\b/i;

const RELATIVE_FRIST = /\b(innerhalb (von )?(\d+|einer|eines|zwei|drei|vier|fünf|sechs|sieben|acht|zehn|vierzehn) (werk)?(tag|tagen|woche|wochen|monat|monaten)|binnen (\d+|einer|eines|zwei|drei|vier|vierzehn) (werk)?(tag|tagen|woche|wochen|monat|monaten))\b/i;

export interface NetzTreffer { grund: string; beleg: string }

/** Deterministische Erkennung — unabhängig von der KI. */
export function zweitesNetz(e: Element, bankVersichererAbsender?: RegExp): NetzTreffer[] {
  /* KI-first (17.12.2026): das Netz liest den ganzen verfügbaren Inhalt einschließlich gelesener Anhänge — unabhängig
     davon, wie viel davon die KI sieht (bis dahin nur die ersten 3.000 Zeichen). */
  const t = `${e.titel}\n${e.text ?? ''}`;
  const raus: NetzTreffer[] = [];
  const stelle = (re: RegExp) => (t.match(re)?.[0] ?? '').trim().slice(0, 40);
  if (DATUM.test(t) && AUFFORDERUNG.test(t)) raus.push({ grund: 'Frist/Datum mit Aufforderung', beleg: `${stelle(AUFFORDERUNG)} … ${stelle(DATUM)}` });
  /* Relative Frist ohne Datum („innerhalb von zwei Wochen nach Zugang“): Der Zugangstag wird nicht erfunden, der
     Treffer macht die Post nur sichtbar (Gutachten §2). */
  else if (RELATIVE_FRIST.test(t)) raus.push({ grund: 'Relative Frist', beleg: stelle(RELATIVE_FRIST) });
  /* Beleg-Merkmal (Rechnung, Zahlung, Vertrag in Betreff, Absender, Anhang oder Rechnungsangaben im Text, V11). */
  if (e.typ === 'mail' && !raus.some((n) => n.grund.startsWith('Betrag'))) {
    const bm = belegMerkmal({ absender: e.von, betreff: e.titel, text: e.text, anhaenge: e.anhaenge });
    if (bm) raus.push({ grund: 'Beleg-Merkmal', beleg: bm });
  }
  if (BETRAG.test(t) && RECHNUNG.test(t)) raus.push({ grund: 'Betrag mit Rechnung/Mahnung', beleg: `${stelle(RECHNUNG)} … ${stelle(BETRAG)}` });
  if (e.typ === 'mail' && BEHOERDE_ABSENDER.test(e.von)) raus.push({ grund: 'Behördenabsender', beleg: e.von });
  else if (BEHOERDE_TEXT.test(e.titel)) raus.push({ grund: 'Behördenbezug', beleg: stelle(BEHOERDE_TEXT) });
  if (VERTRAG.test(e.titel)) raus.push({ grund: 'Vertrag/Kündigung', beleg: stelle(VERTRAG) });
  if ((e.typ === 'mail' && bankVersichererAbsender?.test(e.von)) || BANK_VERSICHERUNG.test(e.titel)) {
    raus.push({ grund: 'Bank/Versicherung', beleg: e.typ === 'mail' && bankVersichererAbsender?.test(e.von) ? e.von : stelle(BANK_VERSICHERUNG) });
  }
  return raus;
}

/**
 * Wen betrifft eine Mail im GMX-Postfach? Der Adressat (To/Cc) entscheidet; stehen beide oder
 * keiner darin (z. B. Bcc, Verteiler), gilt sie für beide Eltern.
 */
export function gmxAdressat(kopf: Record<string, string> | undefined): 'Klaus Bickel' | 'Waltraud Bickel' | 'Klaus und Waltraud Bickel' {
  const an = `${kopf?.['to'] ?? ''} ${kopf?.['cc'] ?? ''}`.toLowerCase();
  const k = an.includes('klaus.bickel@gmx.de'), w = an.includes('waltraud.bickel@gmx.de');
  if (k && !w) return 'Klaus Bickel';
  if (w && !k) return 'Waltraud Bickel';
  return 'Klaus und Waltraud Bickel';
}
