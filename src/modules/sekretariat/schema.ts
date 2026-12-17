/**
 * sekretariat/schema — was die KI je Neuheit liefert, und die Prüfung dazu.
 *
 * Spec Neuheiten-Sekretariat v1 (Owner-Freigabe 27.10.2026, 12:11), Stufe 2
 * „Verstehen": relevant ja/nein mit Begründung, Objekt, Vorgang (bestehend
 * oder neu), Art, Fakten, was erwartet wird und bis wann, Vorschlag a–f mit
 * nächstem Schritt. Jede Antwort wird gegen dieses Schema geprüft; eine
 * ungültige Antwort zählt als Fehler und wird nicht verwendet.
 */

export const ARTEN = [
  'rechnung', 'mahnung', 'bescheid', 'anfrage', 'antwort', 'vertrag', 'kuendigung',
  'angebot', 'auftragsbestaetigung', 'lieferschein', 'zaehlerstand', 'protokoll',
  'information', 'termin', 'sonstiges',
] as const;
export type Art = typeof ARTEN[number];

export const VORSCHLAEGE = ['a', 'b', 'c', 'd', 'e', 'f'] as const;
export type Vorschlag = typeof VORSCHLAEGE[number];

export const VORSCHLAG_TEXT: Record<Vorschlag, string> = {
  a: 'Beleg ablegen + Buchungsvorschlag',
  b: 'Fakten in bikosoc einarbeiten',
  c: 'Antwortentwurf',
  d: 'Frist/Termin anlegen',
  e: 'Reklamation/Widerspruch',
  f: 'nur zur Kenntnis',
};

export interface Bewertung {
  relevant: boolean;
  /** Ein Satz, warum. */
  begruendung: string;
  /** Objektkürzel (MG24, N24 …), „privat" oder null. */
  objekt: string | null;
  vorgang: {
    /** Kennung eines bestehenden Vorgangs (v-…) oder null für neu. */
    bestehend: string | null;
    /** Titel, kurz: „MG24 EWärmeG-Erfüllungsnachweis". */
    titel: string;
    /** Kurzbezeichnung `<Objekt>-<Thema>-<Gegenüber>` für einen NEUEN Vorgang (kurz.ts), sonst null. */
    kurz?: string | null;
  };
  art: Art;
  fakten: {
    betraege: Array<{ betrag: number; bezeichnung: string }>;
    nummern: string[];
    fristen: Array<{ datum: string; was: string }>;
    zaehlerstaende: Array<{ zaehler: string; stand: number; datum: string | null }>;
  };
  /** Was der Absender bzw. das Dokument vom Owner erwartet, oder null. */
  erwartet: string | null;
  /** Bis wann (YYYY-MM-DD) oder null. */
  bis: string | null;
  vorschlag: Vorschlag;
  /** Konkreter nächster Schritt, ein bis drei Sätze. */
  naechsterSchritt: string;
  /** Für den Owner (09.12.2026): eine Zeile, was geschieht + nur das Entscheidende. Optional, ältere Bewertungen haben sie nicht. */
  kurzfassung?: string | null;
  /** Absender eines Entwurfs (Owner 28.11.2026): A Jürgen Bickel, B Hans Dampf; optional, fehlt → Regeln. */
  absender?: 'A' | 'B' | null;
  /**
   * Bezüge über das Objekt hinaus (Gedächtnis, Owner 03.12.2026): Fahrzeug, Vertrag (mit Nummer),
   * Person, Thema, Einheit. Optional; unbekannte legt bezug.ts als neuen Bezug an.
   */
  bezuege?: Array<{ art: 'einheit' | 'fahrzeug' | 'vertrag' | 'firma' | 'person' | 'thema'; titel: string; merkmal: string | null }>;
  /**
   * KI-first (Owner-Freigabe 17.12.2026 15:43): Ergebnis der Zuordnung — bestehend (Kennung in vorgang.bestehend), neu oder
   * unklar (mehrere Akten möglich; dann wird nicht still zugeordnet). Optional, ältere Bewertungen haben es nicht.
   */
  zuordnung?: 'bestehend' | 'neu' | 'unklar' | null;
  /** Begründung der Zuordnung bzw. Kennungen der möglichen Akten bei „unklar“. */
  zuordnungGrund?: string | null;
  /**
   * Was die Post für eine BESTEHENDE Akte bedeutet (Punkt 6): erfuellt = worauf gewartet wurde, ist eingetroffen;
   * geaendert = neue Sachlage, Handlung nötig; info = nur Information, nichts zu tun; unklar. Entscheidet über das Wecken.
   */
  wirkung?: 'erfuellt' | 'geaendert' | 'info' | 'unklar' | null;
  /** Fundstelle für die Wirkung: kurzes wörtliches Zitat aus der Post. */
  fundstelle?: string | null;
}

export const ZUORDNUNGEN = ['bestehend', 'neu', 'unklar'] as const;
export const WIRKUNGEN = ['erfuellt', 'geaendert', 'info', 'unklar'] as const;

const BEZUG_ARTEN_KI = ['einheit', 'fahrzeug', 'vertrag', 'firma', 'person', 'thema'] as const;

/** Kurzfassung für den Owner (Owner 09.12.2026, Starlink abc-raum: „so kompakt wie möglich, die richtigen Details“). */
export const KURZFASSUNG_MAX = 140;
export const KURZFASSUNG_REGEL = 'eine Zeile für den Owner, höchstens 110 Zeichen: was geschieht, dann nur das Entscheidende – Objekt, Gegenüber/Zweck, Betrag brutto, Datum oder Frist. '
  + 'Keine Konto-, Kunden-, Rechnungs- oder Vertragsnummern, keine Ablagepfade, keine Netto/MwSt-Aufteilung, keine Wiederholung des Titels. '
  + 'Beispiele: „Beleg buchen: abc-raum, Internet (Starlink), 50,00 € brutto, Lastschrift 19.11.“ · „Frist 26.12.: Sonderkündigung Kfz-Versicherung TUT-ZZ 3 (+123 €/Jahr) – entscheiden“';

/** Auf KURZFASSUNG_MAX kürzen, an der Wortgrenze und mit „…“ (nie mitten im Wort). */
export function kurzfassungKuerzen(s: unknown): string {
  const t = typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '';
  if (t.length <= KURZFASSUNG_MAX) return t;
  const schnitt = t.slice(0, KURZFASSUNG_MAX - 1);
  const wort = schnitt.lastIndexOf(' ');
  return (wort > KURZFASSUNG_MAX * 0.6 ? schnitt.slice(0, wort) : schnitt).replace(/[\s,;:–-]+$/, '') + '…';
}

const istDatum = (s: unknown) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const text = (s: unknown, max = 2000) => typeof s === 'string' ? s.trim().slice(0, max) : '';

/**
 * Antwort prüfen und in Form bringen. Liefert die Bewertung oder eine Liste
 * von Fehlern. Kleinigkeiten (fehlende Listen, Leerzeichen) werden geglättet,
 * Fehlendes in Pflichtfeldern nicht.
 */
export function pruefeBewertung(roh: unknown): { ok: true; wert: Bewertung } | { ok: false; fehler: string[] } {
  const f: string[] = [];
  const o: any = roh;
  if (!o || typeof o !== 'object') return { ok: false, fehler: ['keine Objektantwort'] };
  if (typeof o.relevant !== 'boolean') f.push('relevant fehlt oder ist kein Wahrheitswert');
  if (!text(o.begruendung)) f.push('begruendung fehlt');
  if (o.objekt !== null && o.objekt !== undefined && typeof o.objekt !== 'string') f.push('objekt muss Text oder null sein');
  /* Bei „nicht relevant" lässt das Modell Vorgangstitel und Schritt oft leer —
     sie werden dann nicht gebraucht (Nachlauf 27.10.2026: 10 von 158). */
  const nichtRelevant = o.relevant === false;
  if (!nichtRelevant && (!o.vorgang || typeof o.vorgang !== 'object' || !text(o.vorgang.titel))) f.push('vorgang.titel fehlt');
  if (o.vorgang && o.vorgang.bestehend !== null && o.vorgang.bestehend !== undefined
    && !(typeof o.vorgang.bestehend === 'string' && /^v-[0-9a-f]{8}$/.test(o.vorgang.bestehend))) {
    f.push('vorgang.bestehend muss v-xxxxxxxx oder null sein');
  }
  if (!ARTEN.includes(o.art)) f.push(`art unbekannt (${o.art})`);
  if (!VORSCHLAEGE.includes(o.vorschlag)) f.push(`vorschlag muss a–f sein (${o.vorschlag})`);
  if (!nichtRelevant && !text(o.naechsterSchritt)) f.push('naechsterSchritt fehlt');
  if (o.bis !== null && o.bis !== undefined && !istDatum(o.bis)) f.push('bis muss YYYY-MM-DD oder null sein');
  const fk = o.fakten ?? {};
  const liste = (x: unknown) => Array.isArray(x) ? x : [];
  const fristen = liste(fk.fristen).filter((x: any) => istDatum(x?.datum));
  if (f.length) return { ok: false, fehler: f };
  return {
    ok: true,
    wert: {
      relevant: o.relevant,
      begruendung: text(o.begruendung, 400),
      objekt: o.objekt ? text(o.objekt, 40) : null,
      vorgang: { bestehend: o.vorgang?.bestehend ?? null, titel: text(o.vorgang?.titel, 120), kurz: text(o.vorgang?.kurz, 60) || null },
      art: o.art,
      fakten: {
        betraege: liste(fk.betraege).filter((x: any) => typeof x?.betrag === 'number')
          .map((x: any) => ({ betrag: x.betrag, bezeichnung: text(x.bezeichnung, 120) })),
        nummern: liste(fk.nummern).filter((x: any) => typeof x === 'string').map((x: string) => x.slice(0, 60)).slice(0, 20),
        fristen: fristen.map((x: any) => ({ datum: x.datum, was: text(x.was, 160) })),
        zaehlerstaende: liste(fk.zaehlerstaende).filter((x: any) => typeof x?.stand === 'number')
          .map((x: any) => ({ zaehler: text(x.zaehler, 40), stand: x.stand, datum: istDatum(x.datum) ? x.datum : null })),
      },
      erwartet: o.erwartet ? text(o.erwartet, 400) : null,
      bis: o.bis ?? null,
      vorschlag: o.vorschlag,
      naechsterSchritt: text(o.naechsterSchritt, 1500),
      kurzfassung: kurzfassungKuerzen(o.kurzfassung) || null,
      absender: o.absender === 'A' || o.absender === 'B' ? o.absender : null,
      /* Ungültige Einträge fallen still weg — Bezüge sind Zusatz, kein Pflichtteil der Bewertung. */
      bezuege: liste(o.bezuege).filter((x: any) => BEZUG_ARTEN_KI.includes(x?.art) && text(x?.titel))
        .slice(0, 6).map((x: any) => ({ art: x.art, titel: text(x.titel, 80), merkmal: text(x.merkmal, 60) || null })),
      /* Ungültige Werte fallen still weg (alte Logik greift dann); „bestehend“ ohne Kennung ist kein bestehend. */
      zuordnung: ZUORDNUNGEN.includes(o.zuordnung) && !(o.zuordnung === 'bestehend' && !o.vorgang?.bestehend) ? o.zuordnung : null,
      zuordnungGrund: text(o.zuordnungGrund, 300) || null,
      wirkung: WIRKUNGEN.includes(o.wirkung) ? o.wirkung : null,
      fundstelle: text(o.fundstelle, 200) || null,
    },
  };
}

/** Das JSON-Muster, das dem Modell im Prompt gezeigt wird. */
export const SCHEMA_TEXT = `{
  "relevant": true | false,
  "begruendung": "ein Satz, warum relevant oder nicht",
  "objekt": "Kürzel aus der Objektliste (z. B. MG24) | \\"privat\\" | null",
  "vorgang": { "bestehend": "v-xxxxxxxx aus der Liste offener Vorgänge | null", "titel": "<Objekt> <Thema>, kurz; <Objekt> ist genau der Wert aus \"objekt\" — Objekt ist die Anschluss-, Liefer- oder Verbrauchsstelle (Leistungsort) — die Rechnungs- oder Postanschrift (z. B. Zelterweg 5) bestimmt nie das Objekt (Handy, Abos, private Versicherungen des Owners sind privat, auch mit Adresse Zelterweg 5; Festnetz, Internet, Strom nach Anschluss- bzw. Lieferstelle)", "kurz": "nur bei neuem Vorgang: <Objekt>-<Thema>-<Gegenüber>, ohne Umlaute/Leerzeichen, max. 40 Zeichen, z. B. S28-Zaehlerstand-SWT, Privat-Abo-DAZN, Anker-51854-Klimek; keine Mieternamen (Wohnung W1 …) | null" },
  "art": "${ARTEN.join(' | ')}",
  "fakten": {
    "betraege": [ { "betrag": 123.45, "bezeichnung": "…" } ],
    "nummern": [ "Rechnungs-, Kunden-, Akten-, Auftragsnummern" ],
    "fristen": [ { "datum": "YYYY-MM-DD", "was": "…" } ],
    "zaehlerstaende": [ { "zaehler": "…", "stand": 123.4, "datum": "YYYY-MM-DD | null" } ]
  },
  "erwartet": "was vom Owner erwartet wird | null",
  "bis": "YYYY-MM-DD | null",
  "vorschlag": "a | b | c | d | e | f",
  "naechsterSchritt": "konkret: bei c der Antworttext in Stichpunkten, bei a Objekt/Kostenart/Betrag, bei d Datum und Quelle",
  "kurzfassung": "${KURZFASSUNG_REGEL.replace(/"/g, "'")}",
  "bezuege": [ { "art": "einheit | fahrzeug | vertrag | firma | person | thema", "titel": "bekannter Bezug: genau der Titel aus der Bezugsliste; neu: kurz, z. B. Vertrag „Vodafone Kabel L19“; Thema nur das große, dauerhafte Thema, z. B. „Heizung MG24“ (alles zu Kessel, Pellets, Heizöl, Wärmepumpe, Sole/Erdwärme, Heizungsteilen), „Jagd“, „Buchhaltung“, „Steuererklärung 2025“ – je Objekt ein Thema Heizung; nie Bauteile, Seriennummern, Einzelaufträge oder eine Bestell-, Rechnungs- oder Belegnummer als Thema", "merkmal": "Kennzeichen, Vertrags-/Kunden-/Policennummer | null" } ],
  "zuordnung": "bestehend (Kennung steht in vorgang.bestehend) | neu (keine passende Akte unter allen angebotenen, auch erledigten/ruhenden) | unklar (mehrere Akten möglich oder Identität nicht sicher)",
  "zuordnungGrund": "ein Satz: welches Merkmal die Akte trägt (Nummer, Gegenüber, Objekt, Verlauf) bzw. bei unklar die möglichen Kennungen",
  "wirkung": "nur bei bestehend: erfuellt (worauf die Akte wartet, ist eingetroffen) | geaendert (neue Sachlage, Handlung nötig) | info (nur Information, z. B. Danke, Eingangsbestätigung, Werbung desselben Absenders — nichts zu tun) | unklar | null",
  "fundstelle": "kurzes wörtliches Zitat aus der Post, das die Wirkung belegt | null",
  "absender": "nur bei c/e: A (Jürgen Bickel: Behörde, Vertrag/Kündigung, Anwalt, Bank, Vermögen, Familie, persönliche Beziehung, Mieter) | B (Hans Dampf, Agent: Routine – Belege nachfordern, Termine, Rückfragen bei Dienstleistern/Shops, Erinnerungen an Mitarbeiter, Statusabfragen) | null"
}`;
