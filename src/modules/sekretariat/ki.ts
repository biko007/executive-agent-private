/**
 * sekretariat/ki — Kontext aus bikosoc, Prompt und Aufruf des Modells.
 *
 * Modell: der bereits konfigurierte Anbieter Anthropic mit ANTHROPIC_MODEL
 * (seit 09.12.2026 `SEK_MODELL` claude-sonnet-5-5 nach Vergleichstest an 61 Mails, Owner „ja, umstellen“;
 * vorher claude-sonnet-4-6 wie Reise-Anreicherung und Trading). Kein neuer Anbieter.
 * Gesundheitspost wird seit 22.12.2026 wie jede andere Post bewertet (Owner: Sperre aufgehoben).
 */

import { ANTHROPIC_MODEL, fetchWithTimeout } from '../../shared/utils/index.js';
import { SCHEMA_TEXT, pruefeBewertung, type Bewertung } from './schema.js';
import { gmxAdressat, type Element } from './element.js';
import { abrechnungsSperre, vermerkeSperre, vermerkeErfolg, KiSperreFehler } from '../../shared/ki-sperre.js';

export interface Kontext {
  objekte: Array<{ kuerzel: string; adresse: string }>;
  /** „Name — Rolle (Objekt)" */
  kontakte: string[];
  /** „YYYY-MM-DD Objekt: was" */
  fristen: string[];
  /** Offene Vorgänge der letzten 90 Tage: „v-… | Titel | Objekt | letzte Elemente" */
  vorgaenge: string[];
  /**
   * In diesem Lauf neu angelegte oder ergänzte Vorgänge, aktueller Stand. `vorgaenge`
   * bleibt dann der Stand vom Laufbeginn — so bleibt der lange Teil des Prompts im
   * Lauf gleich und wird aus dem Cache gelesen (Kosten 01.12.2026: 1,16 $ je Lauf).
   */
  vorgaengeNeu?: string[];
  /** Owner-Vorgaben, die die KI kennen muss (Privatkäufe, Vereine, Eltern …). */
  vorgaben: string[];
  /** Bekannte Bezüge „art: Titel“ (Gedächtnis, bezug.ts) — ohne Firmen, die kommen aus der Absender-Domain. */
  bezuege?: string[];
}

export interface KiAntwort {
  bewertung: Bewertung | null;
  fehler: string | null;
  tokensEin: number;
  tokensAus: number;
  /** API-Aufrufe (1 oder 2) — zählt für den Deckel. */
  aufrufe: number;
  /** Davon aus dem Prompt-Cache gelesen bzw. in ihn geschrieben (in `tokensEin` enthalten). */
  cacheLesen?: number;
  cacheSchreiben?: number;
}

/** `system` als Blöcke: Cache-Grenze hinter jedem Block außer dem letzten (höchstens zwei). */
export type KiClient = (system: string | string[], nutzer: string) => Promise<{
  text: string; tokensEin: number; tokensAus: number; cacheLesen?: number; cacheSchreiben?: number;
}>;

/** Anthropic Messages API, wie in travel/enrichment.ts. */
/** Modell des Sekretariats (Owner 09.12.2026: Test 61 Mails — Zuordnung gleich, Objekt besser, 20 % billiger, halbe Zeit). */
/* KI-first (Owner-Freigabe 17.12.2026 15:43, Punkt 4: Modell nach Messung, Kosten kein Kriterium): Opus 5.5 — Messung auf
   gleichem KI-Stand: Opus Objekt 185/195, Vorgang 175/195, Pflicht 48/48; Sonnet 187/195, 172/195, 47/48 (Vereinsfrist übersehen). */
export const SEK_MODELL = 'claude-opus-5-5';

/** `maxTokens`: Sonnet/Opus 5.x denken immer mit; 1500 reichte nur für Sonnet 4.6. */
export function anthropicClient(apiKey: string, model = SEK_MODELL, maxTokens = 8000): KiClient {
  return async (system, nutzer) => {
    const res = await fetchWithTimeout('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      /* System-Prompt mit Prompt-Caching: Der Cache greift nur, wenn der Anfang
         Zeichen für Zeichen gleich bleibt. Deshalb Blöcke — fester Teil, Vorgänge
         vom Laufbeginn (je mit Cache-Grenze), dann das im Lauf Geänderte ohne. */
      body: JSON.stringify({ model, max_tokens: maxTokens,
        system: systemBloeckeApi(system),
        messages: [{ role: 'user', content: nutzer }] }),
    }, 60_000);
    if (!res.ok) {
      const f = await res.text().catch(() => '');
      /* Guthaben-Alarm (17.12.2026): Abrechnungs-/Kontosperre vermerken und eigens kennzeichnen (kein Fehlversuch). */
      const sperre = abrechnungsSperre(res.status, f);
      if (sperre) { vermerkeSperre(sperre, 'sekretariat'); throw new KiSperreFehler(sperre, `Anthropic ${res.status}: ${f.slice(0, 160)}`); }
      throw new Error(`Anthropic ${res.status}: ${f.slice(0, 160)}`);
    }
    vermerkeErfolg();
    const d: any = await res.json();
    const u = d?.usage ?? {};
    return {
      /* Erster Textblock — bei Modellen mit Denken steht davor ein thinking-Block. */
      text: String((d?.content ?? []).find((b: any) => b?.type === 'text')?.text ?? ''),
      tokensEin: Number(u.input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0) + Number(u.cache_read_input_tokens ?? 0),
      tokensAus: Number(u.output_tokens ?? 0),
      cacheLesen: Number(u.cache_read_input_tokens ?? 0),
      cacheSchreiben: Number(u.cache_creation_input_tokens ?? 0),
    };
  };
}

/** Blöcke für die API: leere weg, Cache-Grenze hinter allen außer dem letzten (max. 2). */
export function systemBloeckeApi(system: string | string[]): Array<Record<string, unknown>> {
  const bloecke = (Array.isArray(system) ? system : [system]).filter((b) => b.trim());
  if (bloecke.length === 1) return [{ type: 'text', text: bloecke[0], cache_control: { type: 'ephemeral' } }];
  return bloecke.map((text, i) => (i < bloecke.length - 1 && i < 2
    ? { type: 'text', text, cache_control: { type: 'ephemeral' } } : { type: 'text', text }));
}

/**
 * System-Prompt in drei Blöcken (Reihenfolge = Cache-Reihenfolge):
 * 1. fest im Lauf: Anweisungen, Objekte, Kontakte, Fristen, Owner-Vorgaben;
 * 2. Vorgänge vom Laufbeginn; 3. im Lauf neu/ergänzte Vorgänge (klein, ungecacht).
 */
export function systemBloecke(k: Kontext): string[] {
  const fest = [
    'Du bist das Sekretariat von Jürgen Bickel (Owner). Er besitzt und vermietet Immobilien (Objekte unten) und führt Firmen.',
    'Du bewertest EINE neue Mail oder EIN neues Dokument: Ist es für den Owner relevant, zu welchem Objekt und Vorgang gehört es, was wird erwartet, bis wann, und was ist der konkrete nächste Schritt.',
    /* KI-first (Owner-Freigabe 17.12.2026 15:43, Punkt 8): wenige feste Grundsätze statt wachsender Einzelregeln. */
    'Grundsätze: (1) Du entscheidest, was die Post bedeutet; ausgeführt wird nichts ohne Freigabe des Owners. (2) Im Zweifel relevant — eine übersehene Rechnung, Frist, Zahlung oder Behördenpost wiegt schwerer als eine überflüssige Meldung. (3) Rechnungen, Belege, Gutschriften, Erstattungen und Zahlungsbestätigungen sind immer relevant, auch im Gewand eines Newsletters oder einer Systemmail. (4) Was unsicher ist, kennzeichnest du (zuordnung „unklar“, wirkung „unklar“) statt zu raten. (5) Werbung, Newsletter und Benachrichtigungen ohne Handlungsbedarf sind nicht relevant. '
    /* Grundsatz 6 (Owner 24.12.2026, Auftrag sekretariat-offen-und-folgepost; gemessen als Variante „folgepost“ 23./24.12.2026). */
    + '(6) Folgepost gehört zur Sache, nicht zum Status des Vorgangs: Neue Post zur selben Sache wie ein bestehender '
    + 'Vorgang ordnest du diesem Vorgang zu, auch wenn er erledigt ist oder ruht — etwa ein Folgebeleg oder eine Folgerechnung, '
    + 'eine Zahlungs-, Versand- oder Eingangsbestätigung, die Absage oder Änderung eines Termins, eine Rückfrage zur selben Sache. '
    + 'Einen neuen Vorgang legst du nur an, wenn die Sache selbst neu ist. '
    /* Schärfung (Restfehler-Klassen 25.12.2026; Owner 25.12.2026: wiederkehrende Reihen gehören in einen Vorgang). */
    + 'Das gilt auch für wiederkehrende Post einer Reihe — Monats- oder Abo-Rechnung samt Gutschrift, Stundenliste, '
    + 'Kontoauszug, Bericht an Beteiligte, Terminserie, Portalmitteilung derselben Stelle, Belege derselben Reise: Sie gehört '
    + 'in den Vorgang, der die Reihe trägt, auch wenn dessen Titel nur einen früheren Monat oder Anlass nennt. Was ein '
    + 'Kandidat schon enthält, steht in seiner Zeile („enthält …“).',
    'Relevant ist, was eine Handlung, Entscheidung, Zahlung, Frist oder Ablage verlangt oder Fakten zu Objekten, Verträgen, Behörden, Banken, Versicherungen enthält. Nicht relevant: Werbung, Newsletter, reine Information ohne Bezug, Privates ohne Handlungsbedarf.',
    'Quellen (Zeile „Art“): rechnung = Postfach rechnung@bikolino.com, Rechnungseingang aller Gesellschaften und des Owners (meist Vorschlag a: Beleg ablegen + Buchungsvorschlag; Gesellschaft aus dem Empfänger, Objekt aus dem Leistungsort ableiten — Anschluss-, Liefer- oder Verbrauchsstelle, nie aus der Rechnungs- oder Postanschrift); gmail = privates Gmail des Owners (vor allem Buchungsbestätigungen, Reisen, Konferenzen — Termine und Fristen sind wichtig, Werbung nicht); gmx = Postfach der Eltern des Owners (Klaus Bickel, verstorben Oktober 2026, und Waltraud Bickel), das der Owner verwaltet: Nachlass, Umschreibung auf Waltraud, Rente (DRV), Daueraufträge, Bank, Versicherungen, Behörden — Zeile „Adressat“ sagt, wen es betrifft; Objekt immer leer; Titel beginnt mit „Familie Klaus Bickel“ bzw. „Familie Waltraud Bickel“; bestehende Familien-Vorgänge (Bezug Klaus Bickel bzw. Waltraud Bickel) bevorzugen.',
    'Ordne einem BESTEHENDEN Vorgang zu, wenn Objekt und Thema passen (auch bei anderem Absender, z. B. Behörde und Handwerker zum selben Nachweis). Sonst neuer Vorgang mit kurzem Titel „<Objekt> <Thema>".',
    'Vorschlag: a Beleg ablegen + Buchungsvorschlag (Objekt, Kostenart, Betrag) · b Fakten in bikosoc einarbeiten (Zählerstände, Vertragsdaten) · c Antwortentwurf (Kernpunkte des Textes) · d Frist/Termin anlegen (Datum, Quelle) · e Reklamation/Widerspruch · f nur zur Kenntnis.',
    'Absender eines Entwurfs (nur bei c/e): A = Jürgen Bickel selbst (Behörden, Verträge/Kündigungen, Anwalt, Bank, Vermögen, Familie, persönliche Beziehungen, Mieter); B = Hans Dampf, Agent von Jürgen Bickel (Routine: Belege nachfordern, Termine abstimmen, Rückfragen bei Dienstleistern/Shops, Erinnerungen an Mitarbeiter, Statusabfragen). Im Zweifel B, bei Persönlichem oder rechtlich Bindendem A.',
    'Ablage: Nenne keine Dropbox-Pfade (/Austausch/…, /transfer/…) — die Dropbox-Ablage ist überholt. Belege für die Buchhaltung gehen in den Monatsstapel „SharePoint Scans/Austausch_SP/Buchhaltung JJJJ-MM <Mandant>“; alles andere „Ablage nach Aktenplan v1 (Mandant, Sachgruppe)“. Ist die Firma (Mandant) klar, das Objekt aber nicht, bleibt das Objekt leer — die Zuordnung entscheidet die Buchhaltung.',
    'Gib nie Passwörter, PINs oder andere Zugangsdaten wieder — schreibe stattdessen „Zugangsdaten liegen in der Mail".',
    'Erfinde nichts: Fakten nur, wenn sie im Text stehen. Datum immer YYYY-MM-DD. Antworte NUR mit JSON nach diesem Schema, ohne Erklärtext:',
    SCHEMA_TEXT,
    '',
    '## Objekte',
    ...k.objekte.map((o) => `- ${o.kuerzel}: ${o.adresse}`),
    '',
    '## Kontakte',
    ...k.kontakte.slice(0, 300).map((c) => `- ${c}`),
    '',
    '## Laufende Fristen',
    ...(k.fristen.length ? k.fristen.slice(0, 40).map((f) => `- ${f}`) : ['- keine']),
    '',
    '## Owner-Vorgaben',
    ...k.vorgaben.map((v) => `- ${v}`),
    '',
    '## Bekannte Bezüge (Feld „bezuege“: alles, woran der Vorgang hängt, außer Objekt und Absenderfirma — Fahrzeug, Vertrag, Einheit, Person, Thema; bekannte mit genau diesem Titel, sonst neu; Mieter nie als Person, sondern als Einheit; Thema: bekanntes Thema bevorzugen, neue nur übergeordnet wie „Jagd“, nie für einen einzelnen Beleg)',
    ...(k.bezuege?.length ? k.bezuege.slice(0, 400).map((b) => `- ${b}`) : ['- noch keine']),
  ].join('\n');
  const vorgaenge = [
    '## Offene Vorgänge (letzte 90 Tage) — Kennung | Kurzbezeichnung | Titel | Objekt | Elemente',
    ...(k.vorgaenge.length ? k.vorgaenge.slice(0, 120).map((v) => `- ${v}`) : ['- keine']),
  ].join('\n');
  const neu = k.vorgaengeNeu?.length
    ? ['## In diesem Lauf neu oder ergänzt (aktueller Stand; ersetzt eine gleiche Kennung oben)',
      ...k.vorgaengeNeu.map((v) => `- ${v}`)].join('\n')
    : '';
  return [fest, vorgaenge, neu].filter(Boolean);
}

export function systemPrompt(k: Kontext): string {
  return systemBloecke(k).join('\n\n');
}

/** Höchstlänge des Textes für die KI (vorher 12.000). */
export const KI_TEXT_MAX = 60_000;

export function nutzerPrompt(e: Element): string {
  return [
    `Art: ${e.typ === 'mail' ? 'Mail' : 'Dokument'} (${e.quelle})`,
    e.quelle === 'gmx' ? `Adressat: ${gmxAdressat(e.kopf)} (Postfach der Eltern)` : '',
    `Datum: ${e.datum.slice(0, 16).replace('T', ' ')} UTC`,
    e.typ === 'mail' ? `Absender: ${e.vonName ? `${e.vonName} <${e.von}>` : e.von}` : `Ablageort: ${e.von}`,
    `${e.typ === 'mail' ? 'Betreff' : 'Dateiname'}: ${ohneZugangsdaten(e.titel)}`,
    e.anhaenge?.length ? `Anhänge: ${e.anhaenge.join(', ')}` : '',
    '',
    /* KI-first (17.12.2026, Kosten kein Kriterium): bis KI_TEXT_MAX Zeichen Mailtext plus Inhalt der Anhänge; was darüber
       liegt, gilt als „nicht vollständig gelesen“ und wird nie still abgelegt (lauf.ts). */
    e.text ? `Text${e.text.length > KI_TEXT_MAX ? ' (gekürzt)' : ''}, mit Inhalt der PDF-Anhänge:\n${ohneZugangsdaten(e.text.slice(0, KI_TEXT_MAX))}` : 'Text: (keiner lesbar)',
  ].filter((z) => z !== '').join('\n');
}

/** Eine Neuheit bewerten. Ungültiges JSON → ein zweiter Versuch mit Hinweis. */
export async function bewerteMitKi(e: Element, k: Kontext, client: KiClient, kandidaten0: string[] = [], passende0: string[] = [], beispiele: string[] = [],
  inhalt?: (kennung: string) => string): Promise<KiAntwort> {
  const system = systemBloecke(k);
  /* Je Kandidat, was er schon enthält (kandidatensuche.ts vorgangsInhalt, 25.12.2026). */
  const mit = (z: string) => { const x = inhalt?.(z.split(' | ')[0].trim()); return x ? `${z} | ${x}` : z; };
  const kandidaten = kandidaten0.map(mit); const passende = passende0.map(mit);
  /* Nummerntreffer aus Vorgängen jedes Status (nummern.ts, seit 25.12.2026 auch offene und wartende) — in der
     Nutzernachricht, der Systemteil bleibt im Cache. Starker Hinweis, kein Automatismus (Querverweise). */
  const zusatz = kandidaten.length
    ? `\n\n## Nummerntreffer: Vorgänge (jeder Status), in denen eine Nummer dieser Post schon liegt — Kennung | Kurzbezeichnung | Titel | Objekt | Status | welche Nummer, welche Art, in welchem Element, Aussteller\nDieselbe Rechnungs-, Buchungs-, Auftrags- oder Aktenzeichennummer beim selben Aussteller ist ein starker Hinweis auf dieselbe Sache — dann diese Kennung als „bestehend“ wählen (ein erledigter oder ruhender Vorgang wird dann wieder geöffnet), auch wenn die Post über einen anderen Eingangsweg kommt (Mail und abgelegtes Dokument desselben Belegs). Kein Beweis: Nennt die Post die Nummer nur als Querverweis (Sammelbeleg, Antwort auf eine andere Sache, Kunden-, Vertrags- oder Zählernummer, die viele Sachen tragen), gilt sie nicht.\n${kandidaten.join('\n')}`
    : '';
  /* Offene Vorgänge mit gleichem Gegenüber oder Objekt (kandidaten.ts, Owner 14.12.2026): auch die, die in der
     auf 120 Zeilen gekürzten Liste im Systemteil fehlen. */
  const zusatzPassend = passende.length
    ? `\n\n## Vorgänge, die zu dieser Post passen könnten (Suche über ALLE Vorgänge, auch wartende, ruhende und erledigte) — Kennung | Kurzbezeichnung | Titel | Objekt | Status | Grund\nGeht es um dieselbe Sache, diese Kennung als „bestehend“ wählen (zuordnung „bestehend“) und angeben, was die Post für diese Akte bedeutet („wirkung“); passt keine, „neu“; sind mehrere möglich oder ist die Identität nicht sicher, „unklar“.\n${passende.join('\n')}`
    : '';
  /* Lernschleife (Punkt 8): die 3–5 passenden früheren Korrekturen/Bestätigungen — Hinweise, keine Regeln. */
  const zusatzBeispiele = beispiele.length
    ? `\n\n## Frühere Entscheidungen des Owners in ähnlichen Fällen (Hinweise)\n${beispiele.map((b) => `- ${b}`).join('\n')}`
    : '';
  let nutzer = nutzerPrompt(e) + zusatz + zusatzPassend + zusatzBeispiele;
  let ein = 0; let aus = 0; let lesen = 0; let schreiben = 0; let letzterFehler = ''; let aufrufe = 0;
  for (let versuch = 0; versuch < 2; versuch++) {
    aufrufe++;
    const r = await client(system, nutzer);
    ein += r.tokensEin; aus += r.tokensAus; lesen += r.cacheLesen ?? 0; schreiben += r.cacheSchreiben ?? 0;
    const m = r.text.match(/\{[\s\S]*\}/);
    let roh: unknown = null;
    try { roh = m ? JSON.parse(m[0]) : null; } catch (x: any) { letzterFehler = `JSON: ${x.message}`; }
    if (roh) {
      const p = pruefeBewertung(roh);
      if (p.ok) return { bewertung: maskiereBewertung(p.wert), fehler: null, tokensEin: ein, tokensAus: aus, aufrufe, cacheLesen: lesen, cacheSchreiben: schreiben };
      letzterFehler = p.fehler.join('; ');
    } else if (!letzterFehler) letzterFehler = 'kein JSON in der Antwort';
    /* Wiederholung mit DERSELBEN Kandidatenliste (Gutachten §6 Nr. 11; bis 17.12.2026 fehlte die Liste der passenden
       offenen Vorgänge beim zweiten Versuch). */
    nutzer = `${nutzerPrompt(e)}${zusatz}${zusatzPassend}${zusatzBeispiele}\n\nDeine letzte Antwort war ungültig (${letzterFehler}). Antworte nur mit gültigem JSON nach Schema.`;
  }
  return { bewertung: null, fehler: letzterFehler, tokensEin: ein, tokensAus: aus, aufrufe, cacheLesen: lesen, cacheSchreiben: schreiben };
}

/**
 * Zugangsdaten (Passwort, PIN, Kennwort …) verlassen den Server nicht und
 * stehen in keinem Report (C5). Nachlauf 27.10.2026: Ein weitergeleitetes
 * Portal-Passwort stand im Vorschlag. Ersetzt wird der Wert hinter dem Stichwort.
 */
const ZUGANG = /\b(pw|passwort|kennwort|password|passcode|pin|zugangscode|freischaltcode|tan|code|einmalcode|anmeldecode|bestätigungscode|bestaetigungscode|sicherheitscode|verifizierungscode|verification code|security code|otp)(\s*[:=]\s*|\s+(?:lautet|ist)\s+)("[^"]*"|'[^']*'|[^\s,;)]+)/gi;
export function ohneZugangsdaten(t: string): string {
  return t.replace(ZUGANG, (_m, wort, trenn) => `${wort}${trenn}[entfernt]`);
}

/**
 * Überholte Dropbox-Ablagepfade aus Vorschlägen entfernen (Owner 01.12.2026):
 * Seit der SharePoint-Ablage (Austausch_SP, Aktenplan v1) nennt kein Vorschlag
 * mehr „/Austausch/…“ oder „/transfer/…“ als Ablageort. Die Anweisung steht im
 * Prompt; dies ist die Sperre für den Fall, dass das Modell sie übergeht.
 * „Scans/Austausch_SP/…“ bleibt stehen (kein Schrägstrich nach „Austausch“).
 */
const DROPBOX_ABLAGE = /(?:(?:unter|nach|in)\s+)?(?<![\w_])\/?(?:Austausch|transfer)\/[^\s;,)„“"]*/g;
export const ABLAGE_ERSATZ = 'in den SharePoint-Monatsstapel (Scans/Austausch_SP/Buchhaltung JJJJ-MM <Mandant>) bzw. nach Aktenplan v1';
export function ohneDropboxAblage(t: string): string {
  return t.replace(DROPBOX_ABLAGE, ABLAGE_ERSATZ);
}

/** Alles, was das Modell schreibt, geht in Report, Dropbox und Telegram — ohne Zugangsdaten (Passwort, PIN, TAN, Code).
    IBAN und Kontonummern im Klartext (Owner 22.12.2026: keine Maskierung). */
export function maskiereBewertung(b: Bewertung): Bewertung {
  const z = (t: string) => ohneZugangsdaten(t);
  return {
    ...b,
    begruendung: z(b.begruendung),
    vorgang: { ...b.vorgang, titel: z(b.vorgang.titel), kurz: b.vorgang.kurz ? z(b.vorgang.kurz) : null },
    fakten: { ...b.fakten, nummern: b.fakten.nummern.map(z), betraege: b.fakten.betraege.map((x) => ({ ...x, bezeichnung: z(x.bezeichnung) })) },
    erwartet: b.erwartet ? z(b.erwartet) : null,
    naechsterSchritt: ohneDropboxAblage(z(b.naechsterSchritt)),
    kurzfassung: b.kurzfassung ? z(b.kurzfassung) : null,
    ...(b.bezuege ? { bezuege: b.bezuege.map((x) => ({ ...x, titel: z(x.titel), merkmal: x.merkmal ? z(x.merkmal) : null })) } : {}),
  };
}

/**
 * Geschätzte Kosten (Listenpreis claude-sonnet-5-5: 2 $ / 10 $ je Mio. Tokens;
 * Cache lesen 0,10 $, Cache schreiben 2,50 $). `ein` enthält die Cache-Tokens.
 */
/** Preise je Mio. Tokens: Eingabe, Cache lesen, Cache schreiben, Ausgabe. */
export const MODELL_PREISE: Record<string, [number, number, number, number]> = {
  'claude-sonnet-5-5': [2, 0.1, 2.5, 10],
  'claude-opus-5-5': [4, 0.2, 5, 20],
};
export function kostenUsd(ein: number, aus: number, cacheLesen = 0, cacheSchreiben = 0, modell = SEK_MODELL): number {
  const [pe, pl, ps, pa] = MODELL_PREISE[modell] ?? MODELL_PREISE['claude-sonnet-5-5'];
  const normal = Math.max(0, ein - cacheLesen - cacheSchreiben);
  return Math.round(((normal * pe + cacheLesen * pl + cacheSchreiben * ps + aus * pa) / 1_000_000) * 10000) / 10000;
}
