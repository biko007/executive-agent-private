/**
 * banking/kreditkarte-csv — Kartenumsätze aus dem CSV-Export des Kartenausstellers (Owner 10.12.2026,
 * Mastercard …3125, Kartenkonto …1642; Datei /Austausch/privat/Bank/transactions.csv).
 *
 * Format: Latin-1, Semikolon, erste Zeile „sep=;“, Kopf
 *   Kontonummer;Kartennummer;Konto-/Karteninhaber;Einkaufsdatum;Buchungstext;Branche;Betrag;
 *   Originalwährung;Kurs;Währung;Belastung;Gutschrift;Buchung
 * danach Umsätze bis zur Leerzeile, dann Summenzeilen („Total …“).
 *
 * Schlüssel (duplikatsicher bei überlappenden Exporten): Einkaufsdatum + Buchungstext + Betrag +
 * Buchungsdatum + laufende Nummer gleicher Zeilen in der Datei. Die laufende Nummer ist nötig:
 * Der Export enthält echte, völlig gleiche Zeilen (z. B. vier Hotelumsätze am selben Tag mit
 * demselben Betrag) — ohne sie würden drei davon als Dublette verworfen.
 *
 * Vorgemerkte Zeilen (noch ohne Buchungsdatum) bekommen einen eigenen Schlüssel mit „vorgemerkt“.
 * Erscheint derselbe Umsatz in einem späteren Export gebucht, wird die vorgemerkte Zeile über
 * `vormerkSchluessel` gefunden und überschrieben statt doppelt angelegt.
 *
 * Kartenausgleich: „2002 LSV-ZAHLUNG“ (Abbuchung der Kartenabrechnung vom Bankkonto) und
 * „2007 UEBERTRAG VON KONTO“ (Überträge) sind Geldbewegungen zwischen eigenen Konten — keine
 * Ausgabe und keine Einnahme. Sie werden mit `art = 'ausgleich'` markiert.
 *
 * Nur Endziffern von Karte und Kartenkonto werden gespeichert (C5).
 */
import crypto from 'node:crypto';

export type KartenArt = 'umsatz' | 'gutschrift' | 'ausgleich' | 'gebuehr' | 'bonus';

export interface KartenZeile {
  einkauf: string;            // JJJJ-MM-TT
  buchung: string | null;     // JJJJ-MM-TT, null = vorgemerkt
  text: string;               // Buchungstext, Mehrfach-Leerzeichen zusammengezogen
  branche: string;
  betragOriginal: number;
  waehrungOriginal: string;
  kurs: number | null;
  /** EUR, Belastung negativ, Gutschrift positiv. Bei vorgemerkten Fremdwährungsumsätzen null. */
  betragEur: number | null;
  art: KartenArt;
  /** n-te gleiche Zeile (Einkauf, Text, Betrag, Buchung) in dieser Datei, ab 1 */
  nr: number;
  kartenEnde: string;
  kontoEnde: string;
}

function datum(s: string): string | null {
  const m = s.trim().match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}
function zahl(s: string): number | null {
  const t = s.trim();
  if (!t) return null;
  const n = Number(t.replace(/'/g, ''));
  return Number.isFinite(n) ? n : null;
}

export function kartenArt(text: string, belastung: number | null, gutschrift: number | null): KartenArt {
  if (/^2002\s+LSV-ZAHLUNG/i.test(text) || /^2007\s+UEBERTRAG VON KONTO/i.test(text)) return 'ausgleich';
  if (/^6039\s+JAHRESPREIS/i.test(text)) return 'gebuehr';
  if (/^6130\s+BONUS/i.test(text)) return 'bonus';
  if (gutschrift != null && gutschrift > 0 && (belastung == null || belastung === 0)) return 'gutschrift';
  return 'umsatz';
}

/** Liest den Export (Text bereits aus Latin-1 dekodiert). Wirft bei unbekanntem Kopf. */
export function leseKartenCsv(text: string): KartenZeile[] {
  const zeilen = text.replace(/\r/g, '').split('\n');
  let i = 0;
  if (/^sep=/i.test(zeilen[0] ?? '')) i++;
  const kopf = (zeilen[i] ?? '').split(';').map((s) => s.trim());
  const erwartet = ['Kontonummer', 'Kartennummer', 'Konto-/Karteninhaber', 'Einkaufsdatum', 'Buchungstext', 'Branche', 'Betrag',
    'Originalwährung', 'Kurs', 'Währung', 'Belastung', 'Gutschrift', 'Buchung'];
  if (erwartet.some((k, j) => kopf[j] !== k)) throw new Error(`Unbekannter Kopf: ${kopf.join(';').slice(0, 160)}`);
  i++;
  const aus: KartenZeile[] = [];
  const zaehler = new Map<string, number>();
  for (; i < zeilen.length; i++) {
    const z = zeilen[i];
    if (!z.trim()) break; // Leerzeile vor den Summen
    const f = z.split(';');
    if (f.length < 13) throw new Error(`Zeile ${i + 1}: ${f.length} Felder statt 13`);
    const einkauf = datum(f[3]);
    if (!einkauf) throw new Error(`Zeile ${i + 1}: Einkaufsdatum „${f[3]}“ unlesbar`);
    const buchung = f[12].trim() ? datum(f[12]) : null;
    if (f[12].trim() && !buchung) throw new Error(`Zeile ${i + 1}: Buchungsdatum „${f[12]}“ unlesbar`);
    const text = f[4].replace(/\s+/g, ' ').trim();
    const betragOriginal = zahl(f[6]);
    if (betragOriginal == null) throw new Error(`Zeile ${i + 1}: Betrag „${f[6]}“ unlesbar`);
    const waehrungOriginal = f[7].trim() || 'EUR';
    const belastung = zahl(f[10]);
    const gutschrift = zahl(f[11]);
    let betragEur: number | null;
    if (belastung != null) betragEur = -belastung;
    else if (gutschrift != null) betragEur = gutschrift;
    else betragEur = waehrungOriginal === 'EUR' ? -betragOriginal : null; // vorgemerkt: Belastung steht noch aus
    const art = kartenArt(text, belastung, gutschrift);
    const basis = `${einkauf}|${text}|${betragOriginal.toFixed(2)}|${buchung ?? 'vorgemerkt'}`;
    const nr = (zaehler.get(basis) ?? 0) + 1;
    zaehler.set(basis, nr);
    aus.push({
      einkauf, buchung, text, branche: f[5].trim(), betragOriginal, waehrungOriginal, kurs: zahl(f[8]),
      betragEur: betragEur == null ? null : Math.round(betragEur * 100) / 100, art, nr,
      kartenEnde: f[1].replace(/\D/g, '').slice(-4), kontoEnde: f[0].replace(/\D/g, '').slice(-4),
    });
  }
  return aus;
}

const h = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 24);

/** bank_transaction_id: eindeutig je Kartenkonto und Umsatz, stabil über überlappende Exporte.
 *  Kartenkonto statt Karte: Kontobewegungen (LSV, Übertrag, Jahrespreis) tragen keine Kartennummer. */
export function kartenSchluessel(z: KartenZeile): string {
  return `kk${z.kontoEnde}:${h(`${z.einkauf}|${z.text}|${z.betragOriginal.toFixed(2)}|${z.buchung ?? 'vorgemerkt'}|${z.nr}`)}`;
}
/** Schlüssel, unter dem dieser Umsatz als vorgemerkte Zeile gespeichert wäre. */
export function vormerkSchluessel(z: KartenZeile): string {
  return kartenSchluessel({ ...z, buchung: null });
}
