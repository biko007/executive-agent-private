/**
 * sekretariat/nummern — Rechnungsnummern eines Elements (Owner 09.12.2026: „Maurer Klappenmotor RE 26115817 und
 * Maurer Rechnung 26115817 — wieso wird nicht erkannt, dass das ein Vorgang ist?“).
 *
 * Eine Rechnungsnummer ist ein harter Schlüssel wie die Mail-Kette: Dieselbe Rechnung ist derselbe Vorgang.
 * Nur Rechnungsnummern zählen — Kunden-, Projekt- und Vertragsnummern verbinden viele verschiedene Vorgänge
 * (alle Maurer-Rechnungen tragen Projekt-Nr. 261108000).
 */

/** „RE 26115817“, „Rechnung Nr. 26115980“, „Rechnungsnummer: X“, „Invoice INV-…“, „RE26115817“. */
const RECHNUNG = /\b(?:RE|Rg\.?|Rech(?:nung)?s?\.?(?:-?(?:nummer|nr\.?))?|Rechnung\s+Nr\.?|Invoice(?:\s+(?:No\.?|number))?|INV)\s*[:#.-]?\s*([A-Z]{0,4}[-/]?\d[\dA-Z\-/.]{3,})/gi;

/** Normalform: nur Buchstaben/Ziffern, groß, ohne führende „RE“. */
export function nummerNorm(s: string): string {
  return String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^RE(?=\d)/, '');
}

/** Rechnungsnummern aus Titel und erkannten Nummern; stornierte zählen nicht (die neue Rechnung ersetzt sie). */
export function rechnungsnummern(e: { titel?: string | null; nummern?: string[] | null }): string[] {
  const roh = [String(e.titel ?? ''), ...(e.nummern ?? []).map(String)];
  const raus = new Set<string>();
  for (const t0 of roh) {
    if (/storn/i.test(t0)) continue;
    /* Antwort-/Weiterleitungs-Vorsätze („RE: …“, „AW: …“) sind keine Rechnungskennung. */
    const t = t0.replace(/\b(?:RE|AW|WG|FW|FWD|WTR)\s*:\s*/gi, ' ');
    for (const m of t.matchAll(RECHNUNG)) {
      const n = nummerNorm(m[1]);
      /* mindestens 6 Zeichen und 4 Ziffern — „RE 2025“ oder „Rg. 12“ sind keine Schlüssel */
      if (n.length >= 6 && (n.match(/\d/g) ?? []).length >= 4 && !/^20\d{2}(0[1-9]|1[0-2])(\d{2})?$/.test(n)) raus.add(n);
    }
  }
  return [...raus];
}

/**
 * Schlüssel eines Elements: seine Rechnungsnummern, aber nur bis zu zwei. Mehr Nummern hat ein Sammeldokument
 * (NK-Abrechnung, Kontoliste, Buchungsübersicht) — das nennt fremde Rechnungen und darf keine Vorgänge verbinden.
 */
export function rechnungsSchluessel(e: { titel?: string | null; nummern?: string[] | null }): string[] {
  const r = rechnungsnummern(e);
  return r.length <= 2 ? r : [];
}

/**
 * Vorgang zu einem neuen Element über die Rechnungsnummer: genau ein Vorgang trägt sie → dieser; mehrere →
 * der jüngste nicht erledigte, sonst der jüngste. `bekannt`: Elemente mit Vorgang und Datum.
 */
export function vorgangPerNummer(neu: { titel?: string | null; nummern?: string[] | null },
  bekannt: Array<{ vorgang?: string | null; titel?: string | null; nummern?: string[] | null; datum?: string | null }>,
  status: (vorgang: string) => string | undefined): string | null {
  const s = new Set(rechnungsSchluessel(neu));
  if (!s.size) return null;
  const treffer = new Map<string, string>();
  for (const e of bekannt) {
    if (!e.vorgang || !status(e.vorgang)) continue;
    if (!rechnungsSchluessel(e).some((n) => s.has(n))) continue;
    const d = String(e.datum ?? '');
    if (!treffer.has(e.vorgang) || d > treffer.get(e.vorgang)!) treffer.set(e.vorgang, d);
  }
  const liste = [...treffer].sort((a, b) => b[1].localeCompare(a[1])).map(([v]) => v);
  return liste.find((v) => status(v) !== 'erledigt') ?? liste[0] ?? null;
}
