/**
 * sekretariat/pflichtdaten — Pflichtdaten vor „Freigeben“ (Owner-Freigabe 10.12.2026, Punkt 4).
 *
 * Gilt für Vorgänge mit Geldbezug: Vorschlag a (Beleg ablegen + Buchung) oder ein Zahlungsplan mit Zahlungsart.
 * Pflicht: Betrag, Gegenkonto/Quelle, Beleg. Fehlt etwas, zeigt die Vorschau den Grund; freigegeben wird dann
 * nur mit ausdrücklicher Bestätigung im Dashboard („trotzdem freigeben“), die im Verlauf und im Audit steht.
 * WARUM warnen statt hart sperren: Ein Teil der offenen Belegvorgänge hat (noch) keinen gelesenen Betrag;
 * hart gesperrt bliebe er liegen — genau das, was die Zustandsregeln verhindern sollen.
 *
 * Fest und nachvollziehbar, keine KI:
 *   - Betrag: Zahlungsplan, zugeordneter Bankumsatz oder ein Betrag aus den Fakten der Post zum Vorgang.
 *   - Gegenkonto/Quelle: zugeordneter Bankumsatz, im Zahlungsplan genanntes Konto, bei Überweisung der Empfänger.
 *   - Beleg: ein Dokument in der Akte oder eine Mail mit gelesenem Betrag (Rechnung im Text).
 */
export type Pflichtfeld = 'betrag' | 'gegenkonto' | 'beleg';
export const PFLICHT_TEXT: Record<Pflichtfeld, string> = {
  betrag: 'Betrag fehlt – weder im Zahlungsplan noch in Umsatz oder Post gelesen',
  gegenkonto: 'Gegenkonto/Quelle fehlt – kein Bankumsatz zugeordnet, kein Konto oder Empfänger genannt',
  beleg: 'Beleg fehlt – kein Dokument und keine Mail mit Betrag in der Akte',
};

/** Kurzform für die Übersicht (Owner 17.12.2026: „Es fehlt: …“ schon in Karte/Liste/Detail, nicht erst nach „Freigeben“). */
export const PFLICHT_KURZ: Record<Pflichtfeld, string> = {
  betrag: 'Betrag',
  gegenkonto: 'Bankumsatz/Gegenkonto',
  beleg: 'Beleg/Rechnung',
};
/** Was in der Übersicht als „Es fehlt“ erscheint: nur für Vorgänge, die noch etwas vom Owner oder cc brauchen. */
export function fehltKurz(v: PflichtVorgang & { status?: string; mandant?: string | null; kurz?: string | null }, elemente: PflichtElement[]): string[] {
  if (!['offen', 'freigegeben'].includes(String(v.status ?? ''))) return [];
  /* Familie: deren Umsätze liegen getrennt, der Zahlungsabgleich liest sie nicht (Bereich Familie, 29.11.2026) — ein fehlender
     Bankumsatz wäre dort Dauerzustand, kein Hinweis. Gleiche Erkennung wie wartegrund.ts. */
  const familie = v.mandant === 'familie' || /^fam(ilie)?[-_]/i.test(v.kurz ?? '');
  return pruefePflichtdaten(v, elemente).fehlt.filter((f) => !(familie && f === 'gegenkonto')).map((f) => PFLICHT_KURZ[f]);
}

export interface PflichtVorgang {
  vorschlag?: string;
  zahlungsplan?: { art?: string; betrag?: number | null; konto?: string | null; empfaenger?: string | null } | null;
  zahlung?: { betrag?: number; konto?: string } | null;
}
export interface PflichtElement { typ?: string; bewertung?: { fakten?: { betraege?: { betrag?: unknown }[] } } }
export interface PflichtErgebnis { gilt: boolean; fehlt: Pflichtfeld[]; gruende: string[] }

const hatBetrag = (e: PflichtElement) => (e.bewertung?.fakten?.betraege ?? []).some((b) => typeof b?.betrag === 'number');

export function pruefePflichtdaten(v: PflichtVorgang, elemente: PflichtElement[]): PflichtErgebnis {
  const plan = v.zahlungsplan ?? null;
  const gilt = v.vorschlag === 'a' || (!!plan?.art && plan.art !== 'keine');
  if (!gilt) return { gilt: false, fehlt: [], gruende: [] };
  const fehlt: Pflichtfeld[] = [];
  if (plan?.betrag == null && v.zahlung?.betrag == null && !elemente.some(hatBetrag)) fehlt.push('betrag');
  if (!v.zahlung && !plan?.konto && !(plan?.art === 'ueberweisen' && plan?.empfaenger)) fehlt.push('gegenkonto');
  if (!elemente.some((e) => e.typ === 'dokument' || (e.typ === 'mail' && hatBetrag(e)))) fehlt.push('beleg');
  return { gilt, fehlt, gruende: fehlt.map((f) => PFLICHT_TEXT[f]) };
}

/** Bestätigung passt nur, wenn sie genau die fehlenden Felder nennt (Reihenfolge egal). */
export function bestaetigungPasst(fehlt: Pflichtfeld[], bestaetigt: unknown): boolean {
  if (!fehlt.length) return true;
  if (!Array.isArray(bestaetigt)) return false;
  return [...fehlt].sort().join(',') === [...bestaetigt].map(String).sort().join(',');
}
