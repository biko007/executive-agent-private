/**
 * sekretariat/dringend — „⚠️ Dringend“ in Telegram, neu gefasst (Owner 22.12.2026 13:13: „Zuviel Alarm. Warum?“).
 *
 * ANLASS: Am 22.12. kamen sechs Dringend-Meldungen (08:13 fünf, 12:04 eine), keine war dringend. Fünf stammten aus
 * der eigenen Terminliste des Stundenlaufs (termine.ts `terminDringend`: jede Frist ≤ 3 Tage oder überfällig, auch bei
 * „wartet“ und „zur Kenntnis“), eine aus der Betragsregel (bericht.ts `dringendAuswahl`: ≥ 5.000 € mit irgendeiner
 * künftigen Frist — hier das Zahlungsziel einer eigenen Ausgangsrechnung in drei Wochen). Zwei standen schon im
 * Morgenbriefing.
 *
 * Jetzt dieselbe Quelle wie Briefing und Dashboard (`akte.liste`) und ALLE Bedingungen zugleich:
 *   1. Ansicht „Für Sie“ — nicht Wartet, Ruhend, Kenntnis, In Arbeit, Weitere, Erledigt;
 *   2. Frist HEUTE (Berlin) — nicht morgen, nicht in Wochen, nicht schon vorbei (Versäumtes zeigt das Briefing);
 *   3. die Frist ist ein Owner-Handlungstermin (fristart.ts) — kein Termin eines Dritten, kein abgelaufenes Warten;
 *   4. es droht ein nicht nachholbarer Schaden: Rechtsfolge (Einspruch, Widerspruch, Klage, Bescheid, Kündigung,
 *      Verjährung), Mahn-/Sperrfolge einer Zahlung (Mahnung, Säumnis, Sperre, Inkasso, Vollstreckung),
 *      Sicherheitsvorfall, oder ein Termin bei Bank/Behörde/Gericht/Notar heute;
 *   5. nicht schon im Briefing: Vorgänge, die vor dem letzten zugestellten Briefing angelegt wurden, standen dort
 *      (Für Sie mit Frist ≤ 2 Tage);
 *   6. je Vorgang höchstens einmal (Merker).
 * Alles andere gehört ins Briefing. Rein: der Aufrufer speichert den Merker.
 */
import { fristArt } from './fristart.js';
import { liste, type ListenZeile } from './akte.js';

/** Rechtsfolge, Mahn-/Sperrfolge, Sicherheitsvorfall, Termin bei Bank/Behörde — nur dann ist heute „dringend“. */
export const DRINGEND_FOLGE: Array<{ grund: string; muster: RegExp }> = [
  { grund: 'Rechtsfolge', muster: /(?<![\p{L}\d])(einspruch|widerspruch|klage\w*|rechtsbehelf|bescheid|anhörung|anhoerung|verjähr\w*|verjaehr\w*|ausschlussfrist|fristversäum\w*|kündigungsfrist|kuendigungsfrist|mahnbescheid|vollstreck\w*|pfändung|pfaendung)(?![\p{L}\d])/iu },
  { grund: 'Mahn-/Sperrfolge', muster: /(?<![\p{L}\d])(mahnung|mahngebühr\w*|mahngebuehr\w*|letzte zahlungsaufforderung|säumnis\w*|saeumnis\w*|sperr\w*|abschaltung|inkasso|zwangsgeld|verspätungszuschlag|verspaetungszuschlag)(?![\p{L}\d])/iu },
  { grund: 'Sicherheitsvorfall', muster: /(?<![\p{L}\d])(sicherheitsvorfall|unbefugt\w*|gehackt|kompromittiert|datenleck|kontoübernahme|kontouebernahme|betrugsverdacht)(?![\p{L}\d])/iu },
  { grund: 'Termin Bank/Behörde', muster: /(?<![\p{L}\d])(termin|vorsprache|vorladung|verhandlung)(?![\p{L}\d]).*(?<![\p{L}\d])(bank|finanzamt|amt|behörde|behoerde|gericht|notar|polizei)(?![\p{L}\d])|(?<![\p{L}\d])(bank|finanzamt|amt|behörde|behoerde|gericht|notar|polizei)(?![\p{L}\d]).*(?<![\p{L}\d])(termin|vorsprache|vorladung|verhandlung)(?![\p{L}\d])/iu },
];

/** Merker: Kennung → Zeit der Meldung. */
export type DringendHeuteMerker = Record<string, string>;

export interface DringendPruefung { kennung: string; kurz: string; dringend: boolean; grund: string }

export function berlinTag(d: Date): string {
  return d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
}

/**
 * @param fristTexte  je Kennung die Texte aller Fristen/Daten am Fristtag (fristen[].was und fakten.fristen[].was)
 * @param briefingZeit Zustellzeit des letzten Briefings (ISO) oder null
 */
export function dringendHeute(p: {
  zeilen: ListenZeile[]; fristTexte: Map<string, string[]>; jetzt: Date; briefingZeit: string | null; merker: DringendHeuteMerker;
}): { zeilen: string[]; merker: DringendHeuteMerker; gemeldet: string[]; pruefung: DringendPruefung[] } {
  const heute = berlinTag(p.jetzt);
  const merker = { ...p.merker };
  const zeilen: string[] = [];
  const gemeldet: string[] = [];
  const pruefung: DringendPruefung[] = [];
  for (const z of p.zeilen) {
    const kurz = z.kurz || z.kennung;
    const nein = (grund: string) => { pruefung.push({ kennung: z.kennung, kurz, dringend: false, grund }); };
    const termin = z.frist ?? z.fristAbgelaufen;
    if (!termin) continue;                                   // ohne Frist nie — gar nicht erst aufführen
    if (z.ansicht !== 'fuer-sie') { nein(`Ansicht „${z.ansicht}“, nicht „Für Sie“`); continue; }
    if (termin !== heute) { nein(termin < heute ? `Frist ${termin} vorbei (Briefing)` : `Frist ${termin}, nicht heute (Briefing)`); continue; }
    const texte = p.fristTexte.get(z.kennung) ?? [];
    const arten = texte.map(fristArt);
    if (texte.length && !arten.includes('owner')) { nein(`Frist ist kein Owner-Handlungstermin (${arten.join(', ')})`); continue; }
    const text = [...texte, z.titel, z.kurzfassung ?? '', z.naechsterSchritt].join(' ');
    const folge = DRINGEND_FOLGE.find((f) => f.muster.test(text));
    if (!folge) { nein('keine Rechts-, Mahn-/Sperr- oder Sicherheitsfolge erkennbar (Briefing)'); continue; }
    if (p.briefingZeit && z.erstellt < p.briefingZeit) { nein('stand schon im Briefing'); continue; }
    if (merker[z.kennung]) { nein('schon gemeldet'); continue; }
    zeilen.push(`⚠️ Dringend heute: ${kurz} – ${folge.grund}, Frist heute – ${z.naechsterSchritt.slice(0, 90)}`);
    merker[z.kennung] = p.jetzt.toISOString();
    gemeldet.push(z.kennung);
    pruefung.push({ kennung: z.kennung, kurz, dringend: true, grund: folge.grund });
  }
  return { zeilen, merker, gemeldet, pruefung };
}

/** Abruf für den Stundenlauf: Dashboard-Liste, Fristtexte am Fristtag, letztes zugestelltes Briefing. */
export async function dringendHeuteStand(q: (sql: string, p?: unknown[]) => Promise<{ rows: any[] }>, jetzt: Date):
  Promise<{ zeilen: ListenZeile[]; fristTexte: Map<string, string[]>; briefingZeit: string | null }> {
  const l = await liste({ ansicht: 'alle' }, jetzt);
  const zeilen = l.vorgaenge as ListenZeile[];
  const heute = berlinTag(jetzt);
  const kandidaten = zeilen.filter((z) => z.ansicht === 'fuer-sie' && (z.frist ?? z.fristAbgelaufen) === heute).map((z) => z.kennung);
  const fristTexte = new Map<string, string[]>();
  if (kandidaten.length) {
    const { rows } = await q(
      `SELECT v.id AS kennung, f->>'was' AS was FROM sek_vorgaenge v, jsonb_array_elements(coalesce(v.daten->'fristen','[]'::jsonb)) f
        WHERE v.id = ANY($1) AND f->>'termin' = $2 AND f->>'erledigt' IS NULL
       UNION ALL
       SELECT e.daten->>'vorgang', f->>'was' FROM sek_elemente e, jsonb_array_elements(coalesce(e.daten->'bewertung'->'fakten'->'fristen','[]'::jsonb)) f
        WHERE e.daten->>'vorgang' = ANY($1) AND f->>'datum' = $2`, [kandidaten, heute]);
    for (const r of rows) (fristTexte.get(r.kennung) ?? fristTexte.set(r.kennung, []).get(r.kennung)!).push(String(r.was ?? ''));
  }
  const { rows: b } = await q(`SELECT max(gesendet_at) AS zeit FROM briefings WHERE telegram_ok AND gesendet_at > now() - interval '24 hours'`);
  const zeit = b[0]?.zeit ? new Date(b[0].zeit).toISOString() : null;
  return { zeilen, fristTexte, briefingZeit: zeit };
}
