/**
 * banking-wochencheck/logik — reine Rechenregeln des Montags-Wochenchecks.
 *
 * Kein Datenbankzugriff, keine Dateien: alles hier ist mit festen Eingaben
 * testbar. Das Skript `scripts/banking-wochencheck.ts` liest die Daten und
 * ruft diese Funktionen auf.
 */

/** Kurzbezeichnung „…1234“: lesbare Standardanzeige und Schlüssel für bekannte Anfangswerte und Mieterstrom-Konten.
    Kein Schutz (Owner 24.12.2026, Klarstellung Lesbarkeit) — die volle IBAN steht in der Detailansicht. */
export function kontoKurz(kennung: string | null | undefined): string {
  const s = String(kennung || '').replace(/\s+/g, '');
  return s.length > 4 ? '…' + s.slice(-4) : (s || '–');
}

/** Gegenpartei im Klartext, auch Privatpersonen und Gesundheit (Owner 22./24.12.2026: keine Sonderbehandlung). */
export function gegenparteiAnzeige(name: string | null | undefined): string {
  const s = String(name || '').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, 60) : '(ohne Gegenpartei)';
}

/* Gegenparteien, die erkennbar keine Privatperson sind — nur für den Vorschlag „Ihre Zuordnung“, nicht für die Anzeige.
   Alle Begriffe mit Wortgrenze, damit „Bankowski" keine Bank ist. */
const FIRMA = new RegExp(
  '\\b(gmbh|mbh|ag|kg|ohg|se|ug|e\\.?\\s?v\\.?|e\\.?\\s?k\\.?|gbr|ltd|limited|inc|llc|s\\.?a\\.?r\\.?l|'
  + 'b\\.?v\\.?|oy|ab|srl|spa|s\\.?p\\.?a\\.?|plc|sa|nv|d\\.?d\\.?|eg)\\b|'
  + '\\b(stadt|landkreis|gemeinde|finanzamt|bundeskasse|landesoberkasse|zollamt|'
  + 'sparkasse|volksbank|bank|versicherung|stadtwerke|paypal|amazon|apple|google|telekom|vodafone|'
  + 'energie|rundfunk|apothek|praxis|klinik|krankenkasse)\\b',
  'i',
);
/** Sieht die Gegenpartei nach einer Privatperson aus (kein Firmen- oder Behördenwort)? */
export function istPrivatperson(name: string | null | undefined): boolean {
  const s = String(name || '').trim();
  return !!s && !FIRMA.test(s) && !/\d{6,}/.test(s);
}

/** Verwendungszweck im Klartext, nur Leerraum zusammengezogen und gekürzt (Tabellenbreite). */
export function zweckAnzeige(zweck: string | null | undefined, max = 70): string {
  return String(zweck || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function euro(n: number): string {
  return n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
}

/**
 * Anzahl fälliger Monatsabschläge: fällig zum 1., gezählt erst ab dem
 * `nachfristTage`-ten Tag — sonst stünde am ersten Montag eines Monats ein
 * Rückstand im Report, der noch keiner ist.
 */
export function faelligeAbschlaege(ab: string, stichtag: string, nachfristTage = 5): number {
  const a = new Date(ab + 'T00:00:00Z');
  const s = new Date(stichtag + 'T00:00:00Z');
  if (s < a) return 0;
  let n = (s.getUTCFullYear() - a.getUTCFullYear()) * 12 + (s.getUTCMonth() - a.getUTCMonth()) + 1;
  if (s.getUTCDate() < nachfristTage) n -= 1;
  return Math.max(0, n);
}

/**
 * Offene Abschläge. Mahngebühren (8 € je Mahnung) laufen über dasselbe Konto
 * und würden einen Teilbetrag vortäuschen — deshalb zählt nur, wie viele
 * VOLLE Abschläge die Zahlungen abdecken.
 */
export function offeneAbschlaege(faellig: number, gezahlt: number, abschlag: number): { gedeckt: number; offen: number; offenEuro: number } {
  const gedeckt = Math.min(faellig, Math.floor((gezahlt + 0.005) / abschlag));
  const offen = Math.max(0, faellig - gedeckt);
  return { gedeckt, offen, offenEuro: Math.round(offen * abschlag * 100) / 100 };
}

export interface Umsatz {
  konto: number;
  datum: string;          // YYYY-MM-DD
  betrag: number;
  gegenpartei: string;
  zweck: string;
}

/**
 * Schlüssel einer wiederkehrenden Zahlung: Konto + Gegenpartei (verdichtet) + Betrag.
 * Dieselbe Gegenpartei kommt je nach Quelle verschieden geschrieben an
 * („AXA Lebensversicherung Aktiengesellschaft" aus dem PDF-Import,
 * „AXA Lebensversicherung AG" aus FinTS) — deshalb zählen nur die ersten
 * zwölf Buchstaben ohne Rechtsform.
 */
export function serienSchluessel(u: Umsatz): string {
  const g = (u.gegenpartei || u.zweck.slice(0, 30)).toLowerCase()
    .replace(/\b(gmbh|mbh|ag|aktiengesellschaft|kg|se|co|und|&|e\.?v\.?)\b/g, '')
    .replace(/[^a-z0-9äöüß]+/g, '')
    .slice(0, 12);
  return `${u.konto}|${g}|${u.betrag.toFixed(2)}`;
}

export interface Serie {
  schluessel: string;
  konto: number;
  gegenpartei: string;
  betrag: number;
  tag: number;            // typischer Buchungstag im Monat (Median)
  monate: string[];       // YYYY-MM, in denen sie lief
}

/** Typischer Tag im Monat `ym`, auf die Monatslänge begrenzt (Tag 31 im November → 30). */
function erwartetAm(ym: string, tag: number): Date {
  const [j, m] = ym.split('-').map(Number);
  const letzter = new Date(Date.UTC(j, m, 0)).getUTCDate();
  return new Date(Date.UTC(j, m - 1, Math.min(tag, letzter)));
}

function monatVersetzt(s: Date, k: number): string {
  return new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + k, 1)).toISOString().slice(0, 7);
}

/**
 * Erwartete monatliche Zahlungen: dieselbe Gegenpartei mit demselben Betrag in
 * drei aufeinanderfolgenden Monaten. Geprüft wird der laufende UND der
 * Vormonat: Eine Zahlung zum Monatsende (Tag 28) ist erst im Folgemonat
 * überfällig — würde nur der laufende Monat geprüft, fiele sie nie auf.
 */
export function ausgebliebeneSerien(umsaetze: Umsatz[], stichtag: string, toleranzTage = 5): Serie[] {
  const s = new Date(stichtag + 'T00:00:00Z');

  const gruppen = new Map<string, Umsatz[]>();
  for (const u of umsaetze) {
    const k = serienSchluessel(u);
    if (!gruppen.has(k)) gruppen.set(k, []);
    gruppen.get(k)!.push(u);
  }

  const fehlend: Serie[] = [];
  for (const [k, liste] of gruppen) {
    const monate = [...new Set(liste.map(u => u.datum.slice(0, 7)))].sort();
    for (const versatz of [0, -1]) {               // laufender Monat, dann Vormonat
      const pruefmonat = monatVersetzt(s, versatz);
      const vormonate = [-3, -2, -1].map(d => monatVersetzt(s, versatz + d));
      if (!vormonate.every(m => monate.includes(m))) continue;
      if (monate.includes(pruefmonat)) continue;
      const tage = liste.filter(u => vormonate.includes(u.datum.slice(0, 7)))
        .map(u => Number(u.datum.slice(8, 10))).sort((a, b) => a - b);
      const tag = tage[Math.floor(tage.length / 2)];
      const faelligBis = erwartetAm(pruefmonat, tag).getTime() + toleranzTage * 86_400_000;
      if (s.getTime() <= faelligBis) continue;
      fehlend.push({ schluessel: k, konto: liste[0].konto, gegenpartei: liste[0].gegenpartei, betrag: liste[0].betrag, tag, monate });
      break;
    }
  }
  return fehlend.sort((a, b) => a.betrag - b.betrag);
}

/**
 * Saldenprobe ohne bekannten Anfangsstand: „Anfangswert" = Banksaldo minus
 * Summe aller gespeicherten Umsätze. Er muss von Woche zu Woche gleich
 * bleiben. Ändert er sich, fehlen Umsätze oder sind doppelt — genau das
 * Muster der Schlüsselkollision vom 20.10.2026.
 */
export function anfangswert(banksaldo: number, summeUmsaetze: number): number {
  return Math.round((banksaldo - summeUmsaetze) * 100) / 100;
}

export function saldenUrteil(jetzt: number, vorher: number | undefined, erwartet?: number): string {
  /* Bei bekanntem Anfangsstand (Stromkonto MG24: 0,00 €) zählt nur dieser —
     der gespeicherte Bezug kann selbst schon eine Lücke enthalten. */
  if (erwartet !== undefined) {
    return Math.abs(jetzt - erwartet) < 0.01 ? 'stimmt' : `weicht um ${euro(jetzt - erwartet)} vom bekannten Anfangsstand ab`;
  }
  if (vorher === undefined) return 'erste Messung';
  if (Math.abs(jetzt - vorher) < 0.01) return 'stimmt';
  return `verschoben um ${euro(jetzt - vorher)} seit dem letzten Check`;
}

/**
 * Laufzeile der Montagserinnerung (Vorschlag 4e, 07.11.2026): Für die Volksbank
 * gibt es montags keinen Abgleich mehr, sondern eine Erinnerung — der
 * Wochencheck führt sie als „Erinnerung", nicht als Fehler. Liefert null für
 * jeden anderen Status.
 */
export function erinnerungsUrteil(status: string | null | undefined, vermerk: string | null | undefined): { urteil: 'Erinnerung'; text: string } | null {
  if (status !== 'REMINDER_SENT' && status !== 'REMINDER_SKIPPED') return null;
  const text = String(vermerk || '').trim()
    || (status === 'REMINDER_SENT' ? 'Erinnerung gesendet' : 'Erinnerung unterdrückt (frischer Abruf)');
  return { urteil: 'Erinnerung', text: `${text} — Abgleich nur über „Bank verbinden“` };
}
