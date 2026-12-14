/**
 * sekretariat/fakten — Geschäftsfakten eines Vorgangs als belegte Felder (Umbau Stufe 6 (d),
 * Owner-Freigabe 14.12.2026 17:40).
 *
 * ANLASS (Plan, Einzelbefund ChatGPT): Zahlungsart, Betrag und Fälligkeit wurden aus dem Text des nächsten Schritts
 * gelesen; ein neu formulierter Schritt änderte damit die Fakten. Jetzt hat jedes Feld seinen Wert UND seine
 * Quelle, in dieser Rangfolge: Buchung (Buchhaltung) > Beleg (Rechnungsdaten des Elements) > Zahlungsplan
 * (geprüfte Lesung, `sicher`) > Stammdaten. Ohne Quelle bleibt ein Feld leer — es wird nichts geraten.
 * Der Abgleich liest den alten Weg eine Woche parallel (Plan: „Felder zusätzlich, alter Weg eine Woche parallel“).
 */
import type { Vorgang } from './lauf.js';
import { vorgangMandant, type ObjektTraeger, type Traeger } from './sperren.js';

export interface Fakt<T> { wert: T; quelle: string }
export interface Geschaeftsfakten {
  zahlungsart: Fakt<string> | null;
  betrag: Fakt<number> | null;
  faelligkeit: Fakt<string> | null;
  gegenpartei: Fakt<string> | null;
  mandant: Fakt<Traeger> | null;
}

export interface ElementFakten { kennung: string; von?: string | null; betraege?: Array<{ betrag: number }> | null; faellig?: string | null }

export function geschaeftsfakten(v: Pick<Vorgang, 'buchung' | 'zahlungsplan' | 'objekt' | 'mandant'>, elemente: ElementFakten[], objekte?: ObjektTraeger): Geschaeftsfakten {
  const plan = v.zahlungsplan?.sicher ? v.zahlungsplan : null;
  const buchungBetrag = v.buchung?.status === 'gebucht' && typeof v.buchung.betrag === 'number' && v.buchung.betrag > 0 ? v.buchung.betrag : null;
  /* Beleg: nur ein eindeutiger Betrag über alle Elemente zählt (mehrere = Rechnung + Mahnung + Gutschrift → unklar). */
  const belegBetraege = [...new Set(elemente.flatMap((e) => (e.betraege ?? []).map((b) => Math.round(Math.abs(Number(b.betrag)) * 100))).filter((c) => c > 0))];
  const belegEl = belegBetraege.length === 1 ? elemente.find((e) => (e.betraege ?? []).some((b) => Math.round(Math.abs(Number(b.betrag)) * 100) === belegBetraege[0])) : null;
  const betrag: Fakt<number> | null = buchungBetrag != null ? { wert: buchungBetrag, quelle: `Buchung ${v.buchung?.buchungId ?? ''}`.trim() }
    : belegEl ? { wert: belegBetraege[0] / 100, quelle: `Beleg ${belegEl.kennung}` }
    : plan?.betrag != null ? { wert: plan.betrag, quelle: 'Zahlungsplan (geprüft)' } : null;
  const faelligEl = elemente.find((e) => e.faellig);
  const faelligkeit: Fakt<string> | null = faelligEl?.faellig ? { wert: faelligEl.faellig, quelle: `Beleg ${faelligEl.kennung}` }
    : plan?.faellig ? { wert: plan.faellig, quelle: 'Zahlungsplan (geprüft)' } : null;
  const gegenEl = elemente.find((e) => e.von);
  const gegenpartei: Fakt<string> | null = plan?.empfaenger ? { wert: plan.empfaenger, quelle: 'Zahlungsplan (geprüft)' }
    : gegenEl?.von ? { wert: String(gegenEl.von), quelle: `Absender ${gegenEl.kennung}` } : null;
  const m = objekte ? vorgangMandant(v, objekte).traeger : null;
  return {
    zahlungsart: plan?.art ? { wert: plan.art, quelle: 'Zahlungsplan (geprüft)' } : null,
    betrag, faelligkeit, gegenpartei,
    mandant: m && m !== 'unbekannt' ? { wert: m, quelle: v.mandant && v.mandant !== 'privat' ? 'Vorgang (Mandant)' : v.objekt && v.objekt !== 'privat' ? `Stammdaten Objekt ${v.objekt}` : 'Vorgang privat' } : null,
  };
}
