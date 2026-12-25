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

/** Art einer Nummer aus ihrer Bezeichnung („RE 2611…“, „Kundennummer …“, „Aktenzeichen …“); ohne Bezeichnung „Nummer“. */
export function nummernArt(bezeichnung: string): string {
  const b = String(bezeichnung ?? '').toLowerCase();
  const regeln: Array<[RegExp, string]> = [
    [/gutschrift|credit/, 'Gutschrift'], [/rechnung|^re\b|\bre[\s:#.-]*\d|invoice|\binv\b|\brg\b|beleg/, 'Rechnung'],
    [/aktenzeichen|\baz\b|forderung|geschäftszeichen|urkunde/, 'Aktenzeichen'], [/kunden|customer|account|konto/, 'Kundennummer'],
    [/vertrag|contract|police|versicherungs/, 'Vertragsnummer'], [/auftrag|bestell|order|retoure|lieferung/, 'Auftrag/Bestellung'],
    [/buchung|booking|reservat|confirmation|bestätigung|ticket/, 'Buchung'], [/zähler|zaehler|messstelle|marktlokation|malo/, 'Zähler'],
    [/angebot|an\s?\d|projekt/, 'Angebot/Projekt'], [/mandat|gläubiger/, 'Mandat'],
  ];
  return regeln.find(([r]) => r.test(b))?.[1] ?? 'Nummer';
}

/** Aussteller eines Elements: Absenderdomain einer Mail, sonst „Dokument“. */
function aussteller(von: string | null | undefined): string {
  const m = String(von ?? '').match(/@([a-z0-9.-]+)/i);
  if (m) return m[1].toLowerCase().replace(/^(mail|email|e|noreply|no-reply|info|news|notification[s]?|service)\./, '');
  return String(von ?? '').startsWith('/') ? 'Dokument' : (String(von ?? '').slice(0, 40) || '–');
}

const DATEIENDUNG = /\.(pdf|jpe?g|png|heic|docx?|xlsx?|eml|msg|txt|md|json|zip)\b/gi;

/**
 * Nummerntreffer als ausdrücklicher Beleg für die KI (Owner 25.12.2026, Zwillinge-Ursache): jeder Vorgang — gleich
 * welcher Status, auch offen, wartend, ruhend, erledigt —, in dem eine Nummer dieser Post schon liegt, mit Art der
 * Nummer, Aussteller, Element und Datum. Kein Automatismus: 4 von 15 Nummerntreffern der Zwillingssuche waren
 * Querverweise (Sammelbeleg, Antwort nennt fremde Rechnung, Kundennummer über viele Sachen); die KI entscheidet.
 * Bis 24.12.2026 nur erledigte/ruhende der letzten 365 Tage — darum fehlte der offene Erstvorgang (coeo, SWT 21568).
 * Zusammengeführte Vorgänge zählen nicht (ihr Ziel trägt die Elemente). Höchstens 8 Zeilen; trägt eine Nummer mehr
 * als 3 Vorgänge, steht das dabei (meist eine Kunden- oder Vertragsnummer, kein Zwilling).
 */
export function kandidatenNachNummer(
  neu: { titel?: string | null; text?: string | null },
  vorgaenge: Array<{ kennung: string; kurz?: string | null; titel: string; objekt?: string | null; status: string; aktualisiert?: string; mandant?: string | null; zusammengefuehrtIn?: string | null; testdaten?: boolean }>,
  elemente: Record<string, { vorgang?: string | null; titel?: string | null; datum?: string | null; von?: string | null; bewertung?: { fakten?: { nummern?: string[] } } | null }>,
  jetzt = new Date(),
): string[] {
  const NUMMER = /\b[A-Z]{0,4}[-_/]?\d[\dA-Z\-_/.]{4,}\b/gi;
  const ziffern = (n: string) => (n.match(/\d/g) ?? []).length;
  /* Datum („20261126“) auch mit Dateinamen-Kürzel („2026-11-26_YY“ → 20261126YY) ist keine Nummer (25.12.2026). */
  const tauglich = (n: string) => n.length >= 6 && ziffern(n) >= 5 && !/^20\d{6}[A-Z]{0,4}$/.test(n) && !/^\d{1,2}\d{2}20\d{2}$/.test(n);
  const inNeu = new Set<string>();
  const eingabe = `${neu.titel ?? ''}\n${String(neu.text ?? '').slice(0, 40000)}`;
  /* Dateinamen zusätzlich an „_“ getrennt („…_Maurer_26115558.pdf“), „DE_01984872“ bleibt über die erste Form. */
  for (const m of [...eingabe.matchAll(NUMMER), ...eingabe.replace(/_/g, ' ').replace(DATEIENDUNG, ' ').matchAll(NUMMER)]) {
    const n = nummerNorm(m[0]);
    if (tauglich(n)) inNeu.add(n);
  }
  if (!inNeu.size) return [];
  const grenze = new Date(jetzt.getTime() - 2 * 365 * 86_400_000).toISOString();
  const aktiv = new Map(vorgaenge.filter((v) => !v.zusammengefuehrtIn && !v.testdaten && (v.aktualisiert ?? '9') >= grenze).map((v) => [v.kennung, v]));
  type Treffer = { nummer: string; art: string; datum: string; element: string; aussteller: string };
  const treffer = new Map<string, Treffer>();
  const vorgaengeJeNummer = new Map<string, Set<string>>();
  for (const e of Object.values(elemente)) {
    const v = e.vorgang ? aktiv.get(e.vorgang) : undefined;
    if (!v) continue;
    const quellen = [...(e.bewertung?.fakten?.nummern ?? []).map(String), String(e.titel ?? '')];
    for (const q of quellen) {
      for (const m of [...q.matchAll(NUMMER), ...(q.includes('_') ? q.replace(/_/g, ' ').replace(DATEIENDUNG, ' ').matchAll(NUMMER) : [])]) {
        const n = nummerNorm(m[0]);
        if (!tauglich(n) || !inNeu.has(n)) continue;
        vorgaengeJeNummer.set(n, (vorgaengeJeNummer.get(n) ?? new Set()).add(v.kennung));
        const d = String(e.datum ?? '');
        if (!treffer.has(v.kennung) || d > treffer.get(v.kennung)!.datum) {
          treffer.set(v.kennung, { nummer: n, art: nummernArt(q === e.titel ? '' : q), datum: d, element: String(e.titel ?? '').slice(0, 70), aussteller: aussteller(e.von) });
        }
      }
    }
  }
  const offenZuerst = (st: string) => (['offen', 'wartet'].includes(st) ? 0 : 1);
  return [...treffer].sort((a, b) => offenZuerst(aktiv.get(a[0])!.status) - offenZuerst(aktiv.get(b[0])!.status) || b[1].datum.localeCompare(a[1].datum))
    .slice(0, 8).map(([k, t]) => {
      const v = aktiv.get(k)!;
      const viele = (vorgaengeJeNummer.get(t.nummer)?.size ?? 0);
      return `${v.kennung} | ${v.kurz ?? '–'} | ${v.titel} | ${v.objekt ?? (v.mandant === 'familie' ? 'Familie' : '–')} | ${v.status} | gleiche Nummer ${t.nummer} (${t.art}) in „${t.element}“ vom ${t.datum.slice(0, 10)}, Aussteller ${t.aussteller}${viele > 3 ? ` — diese Nummer steht in ${viele} Vorgängen` : ''}`;
    });
}
