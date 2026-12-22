/**
 * absender — Kategorie A/B für jeden Mailentwurf (Owner-Freigabe 28.11.2026, 22:45,
 * „Freigabe Absender A/B Hans-Dampf-Postfach").
 *
 *   A „Jürgen Bickel"  Behörden, Verträge/Kündigungen, Anwalt, Bank, Vermögen,
 *                       Familie und persönliche Beziehungen (auch Mieter) oder auf
 *                       Owner-Wunsch. Entwurf im Owner-Postfach, Versand nur Owner.
 *   B „Hans Dampf – Agent von Jürgen Bickel"
 *                       Routine: Belege nachfordern, Termine abstimmen, Rückfragen
 *                       bei Dienstleistern/Shops, Erinnerungen an Doris,
 *                       Statusabfragen. Eigenes Postfach, Owner immer in BCC.
 *                       Antworten gehen an hans.dampf@ (Stundenlauf liest es).
 *
 * Standard ist B; A, sobald eine Regel, die KI-Einschätzung oder der Owner es
 * sagt. Der Owner kann umstufen (Vorrang vor allem anderen).
 *
 * Probephase: NUR Entwurf. Dieses Modul kennt keinen Versand.
 */

export type Absender = 'A' | 'B';
export type AbsenderKennzeichnung = 'A' | 'B' | 'B (Postfach fehlt)';

export const OWNER_POSTFACH = 'juergen.bickel@bikolino.com';
/** Vorschlag für das Postfach; gilt erst, wenn HANS_DAMPF_POSTFACH gesetzt ist. */
export const HANS_DAMPF_VORSCHLAG = 'hans.dampf@bikolino.com';
export const HANS_DAMPF_ANZEIGE = 'Hans Dampf – Agent von Jürgen Bickel';

/**
 * Signatur B — Owner-Korrektur 29.11.2026 16:21–16:22, fest vereinbart: ausschließlich
 * diese eine Zeile. Kein KI-Hinweis-Satz und keine Rückfragen-Zeile mehr (die Fassung
 * vom 28.11.2026 hatte beides); Antworten sollen bei hans.dampf@ landen, nicht beim
 * Owner. Gleichlautend als OWA-Signatur im Postfach hans.dampf@ gesetzt (Chat, 16:22).
 * Änderungen nur nach neuer Owner-Freigabe.
 */
export const SIGNATUR_B: readonly string[] = [HANS_DAMPF_ANZEIGE];

/** Regeln für A: Name und Muster (Kleinschreibung, auf Titel + Text + Gegenüber). */
const REGELN_A: ReadonlyArray<{ grund: string; muster: RegExp }> = [
  { grund: 'Behörde', muster: /finanzamt|hauptzollamt|\bzoll\b|landratsamt|landkreis|stadtverwaltung|\bstadt\b|\bgemeinde\b|b(ü|ue)rgeramt|ordnungsamt|bauamt|grundbuchamt|amtsgericht|landgericht|\bgericht|beh(ö|oe)rde|elster|bundeszentralamt|rentenversicherung|familienkasse|agentur f(ü|ue)r arbeit|zulassungsstelle|polizei|bu(ß|ss)geld|verwarnungsgeld|bescheid|grundsteuer|genehmigung|wasserrecht|steuererstattung|einkommensteuer|k(ö|oe)rperschaftsteuer|\bekst\b|\bkst\b/ },
  /* „Ankündigung" ist keine Kündigung; „Vertragsnummer" steht auf jeder Rechnung. */
  { grund: 'Vertrag/Kündigung', muster: /(?<!an)k(ü|ue)ndig|vertrag(?!s-?n(umme)?r|skonto)|widerruf/ },
  { grund: 'Anwalt/Notar', muster: /rechtsanw|\banwalt|anwält|notar|mahnbescheid|\bklage\b/ },
  { grund: 'Bank', muster: /(?<!daten)bank\b|sparkasse|\bksk\b|darlehen|\bkredit(?!karte)|bausparkasse|\bdepot\b|\bdkb\b|\bing\b|raiffeisen|\bkfw\b|\bn26\b|interactive ?brokers|comdirect|revolut|\bubs\b/ },
  { grund: 'Vermögen', muster: /beteiligung|gesellschafter|gesch(ä|ae)ftsanteil|anteilskauf|erbschaft|nachlass|verm(ö|oe)gen|private equity/ },
  { grund: 'Familie/persönlich', muster: /trauer|beerdigung|beisetzung|kondolenz|hochzeit|geburtstag|taufe|\bfamilie\b/ },
  { grund: 'Mieter', muster: /\bmieter(in)?\b|mieterh(ö|oe)hung|kaution|wohnungs(ü|ue)bergabe|\bmiete\b|mietzahlung|mietr(ü|ue)ckstand|mietschuld|\bwohnung ?w?\d|\bw\d\b/ },
];

/** Art aus dem Sekretariat-Schema, die immer A ist. */
const ARTEN_A: Record<string, string> = { bescheid: 'Behörde (Bescheid)', vertrag: 'Vertrag/Kündigung', kuendigung: 'Vertrag/Kündigung' };

export interface AbsenderEingabe {
  /** Titel des Vorgangs bzw. Betreff. Die Regeln prüfen nur Titel und Gegenüber —
   *  im Mailtext steht fast immer irgendwo „Bank" (IBAN) oder „Vertrag". */
  titel?: string | null;
  /** Absender bzw. Empfänger: Adresse und/oder Name. */
  gegenueber?: string | null;
  /** Art laut Sekretariat-Schema (rechnung, bescheid, vertrag …). */
  art?: string | null;
  /** Einschätzung der KI, falls geliefert. */
  ki?: Absender | null;
  /** Umstufung durch den Owner — hat Vorrang. */
  owner?: Absender | null;
  /**
   * Namen persönlicher Beziehungen (Familie, Freunde, Mieter). Treffer im
   * Gegenüber oder Titel → A. Kleinschreibung egal; Einträge unter 4 Zeichen
   * werden ignoriert, damit kein Allerweltswort trifft.
   */
  persoenlich?: readonly string[];
}

export interface AbsenderEntscheidung {
  kategorie: Absender;
  grund: string;
}

/** Interne Mitarbeiter (Domain bikolino.com außer Owner und Funktionspostfächern): Erinnerungen an Doris u. ä. sind Routine. */
const INTERN = /@bikolino\.com\b/i;
const KEIN_MITARBEITER = /juergen\.bickel|\bdata@|hans\.dampf@|buchhaltung@|info@/i;

/** Kategorie bestimmen: Owner → Art (Bescheid/Vertrag) → intern (B) → persönlich → Regeln → KI → Standard B. */
export function bestimmeAbsender(e: AbsenderEingabe): AbsenderEntscheidung {
  if (e.owner === 'A' || e.owner === 'B') return { kategorie: e.owner, grund: 'Owner-Umstufung' };
  const gegen = String(e.gegenueber ?? '').toLowerCase();
  const art = String(e.art ?? '').toLowerCase();
  if (ARTEN_A[art]) return { kategorie: 'A', grund: ARTEN_A[art] };
  if (INTERN.test(gegen) && !KEIN_MITARBEITER.test(gegen)) return { kategorie: 'B', grund: 'intern (Mitarbeiter)' };
  const kopf = `${e.titel ?? ''} ${gegen}`.toLowerCase();
  for (const n of e.persoenlich ?? []) {
    const name = String(n).trim().toLowerCase();
    if (name.length >= 4 && kopf.includes(name)) return { kategorie: 'A', grund: 'persönliche Beziehung' };
  }
  for (const r of REGELN_A) if (r.muster.test(kopf)) return { kategorie: 'A', grund: r.grund };
  if (e.ki === 'A') return { kategorie: 'A', grund: 'KI-Einschätzung' };
  return { kategorie: 'B', grund: 'Routine (Standard)' };
}

const FIRMA_ODER_EIGEN = /gmbh|\bag\b|\bkg\b|\bohg\b|\bug\b|e\.\s?v\.|\bgbr\b|\binc\b|stadt|gemeinde|landkreis|verwaltung|bank|sparkasse|versicherung|bickel|haustechnik|service|bau\b|holding/i;

/** Namen persönlicher Beziehungen aus den Kontaktzeilen des Sekretariats („Name — Mieter …"). */
export function persoenlicheNamen(kontakte: readonly string[]): string[] {
  const out = new Set<string>();
  for (const z of kontakte) {
    const m = /^(.+?) — (Mieter|Familie|Privat|persönlich)/i.exec(z);
    if (!m) continue;
    const name = m[1].replace(/\s*<[^>]*>\s*$/, '').trim();   // „Name <mail>“ (Mieter mit Mailadresse, 22.12.2026)
    /* Firmen, Behörden und der Owner selbst sind keine persönliche Beziehung (Review 28.11.2026). */
    if (FIRMA_ODER_EIGEN.test(name)) continue;
    out.add(name);
    /* Nachname allein, wenn lang genug . */
    const teile = name.split(/\s+/);
    if (teile.length > 1 && teile[teile.length - 1].length >= 4) out.add(teile[teile.length - 1]);
  }
  return [...out];
}

/** Postfach von Hans Dampf aus der Umgebung; null, solange es nicht eingerichtet ist. */
export function hansDampfPostfach(env: (k: string) => string | undefined = (k) => process.env[k]): string | null {
  const v = String(env('HANS_DAMPF_POSTFACH') ?? '').trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(v) ? v : null;
}

export interface EntwurfZiel {
  kategorie: Absender;
  kennzeichnung: AbsenderKennzeichnung;
  /** Postfach, in dem der Entwurf angelegt wird. */
  postfach: string;
  /** BCC (bei B immer der Owner). */
  bcc: string[];
  /** Signatur, die angehängt wird (nur B). */
  signatur: readonly string[] | null;
}

/** Wo und wie ein Entwurf entsteht. B ohne eingerichtetes Postfach: Owner-Postfach, „B (Postfach fehlt)". */
export function entwurfZiel(kategorie: Absender, hansDampf: string | null): EntwurfZiel {
  if (kategorie === 'A') return { kategorie, kennzeichnung: 'A', postfach: OWNER_POSTFACH, bcc: [], signatur: null };
  if (!hansDampf) return { kategorie, kennzeichnung: 'B (Postfach fehlt)', postfach: OWNER_POSTFACH, bcc: [], signatur: SIGNATUR_B };
  return { kategorie, kennzeichnung: 'B', postfach: hansDampf, bcc: [OWNER_POSTFACH], signatur: SIGNATUR_B };
}

/** Die Zeile für Report und Vorgang. */
export function absenderZeile(k: AbsenderKennzeichnung | Absender): string {
  return `Absender: ${k}`;
}

/** Vorschläge, die einen Mailentwurf bedeuten (c Antwortentwurf, e Reklamation). */
export function brauchtEntwurf(vorschlag: string | null | undefined): boolean {
  return vorschlag === 'c' || vorschlag === 'e';
}
