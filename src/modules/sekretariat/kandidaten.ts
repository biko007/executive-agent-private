/**
 * sekretariat/kandidaten — passende offene Vorgänge je Neuheit, unabhängig von der 120er-Liste.
 *
 * ANLASS (Owner 14.12.2026, „Freigabe Fix Vorgangsliste“): Der Scan des unterschriebenen
 * SWT-Stromliefervertrags N24 wurde ein neuer Vorgang, obwohl „N24-Stromangebot2027-SWT“ offen
 * war. Die KI sieht im Systemteil höchstens 120 Vorgänge (ki.ts); bei 353 stand der richtige auf
 * Platz 320. Die Sortierung (lauf.ts `vorgangsListe`) hilft nur, solange es weniger als 120
 * offene gibt. Darum bekommt jede Neuheit zusätzlich, in der Nutzernachricht, die offenen
 * Vorgänge, die zu ihr passen könnten:
 *   - gleicher Gegenüber: eine eingegangene Mail des Vorgangs kommt von derselben Firmen-Domain
 *     (bei Allerwelts-Domains wie gmail.com: dieselbe Adresse), oder
 *   - gleiches Objekt im Betreff/Dateinamen (Kürzel wie „N24“ als eigenes Wort) UND mindestens
 *     ein gemeinsames Wort (die ersten 5 Buchstaben, z. B. „Strom|liefervertrag“ ~ „Strom|angebot“).
 *
 * Es entscheidet weiter die KI; das hier ist nur die Auswahl, die sie sehen muss. Höchstens 8
 * Kandidaten, die besten zuerst — die Nutzernachricht bleibt klein, der Systemteil im Cache.
 */

const OFFEN = new Set(['offen', 'wartet', 'freigegeben', 'ruhend']);
/** Domains, die keine Firma der Gegenseite bezeichnen — dort zählt nur die volle Adresse. */
const ALLERWELT = /^(bikolino\.com|bikobickel\.de|gmail\.com|googlemail\.com|yahoo\.[a-z.]+|gmx\.[a-z.]+|web\.de|t-online\.de|outlook\.[a-z.]+|hotmail\.[a-z.]+|icloud\.com|me\.com|proton(mail)?\.[a-z]+|pm\.me|amazonses\.com|sendgrid\.net)$/i;
/** Wörter ohne Unterscheidungskraft in Betreff und Dateinamen. */
const LEER = new Set(['rechnung', 'rechnungen', 'vertrag', 'vertraege', 'verträge', 'schreiben', 'scan', 'scans', 'dokument',
  'anlage', 'anhang', 'mail', 'gmbh', 'mieter', 'wohnung', 'ihre', 'ihren', 'unser', 'unsere', 'betreff', 'tuttlingen',
  'stadtwerke', 'kunde', 'kunden', 'nummer', 'antwort', 'information', 'informationen', 'mitteilung']);

const MAX = 8;

export interface KandidatVorgang {
  kennung: string; kurz?: string | null; titel: string; objekt?: string | null; status: string;
  aktualisiert?: string; elemente: string[];
}
export interface KandidatElement { typ?: string; von?: string | null; titel?: string | null; richtung?: string }

function adresseSchluessel(a: string | null | undefined): string | null {
  const s = String(a ?? '').trim().toLowerCase();
  const at = s.lastIndexOf('@');
  if (at < 0) return null;
  const dom = s.slice(at + 1);
  return ALLERWELT.test(dom) ? s : dom;
}

/** Wortstämme (5 Buchstaben) eines Betreffs oder Dateinamens; Zahlen und Leerwörter fallen weg. */
export function wortStaemme(text: string, objekte: string[] = []): Set<string> {
  const ob = new Set(objekte.map((o) => o.toLowerCase()));
  const raus = new Set<string>();
  for (const w of String(text).toLowerCase().replace(/\.[a-z0-9]{2,4}$/, '').split(/[^a-zäöüß]+/)) {
    if (w.length < 5 || LEER.has(w) || ob.has(w)) continue;
    raus.add(w.slice(0, 5));
  }
  return raus;
}

/** Objekt-Kürzel, die als eigenes Wort im Text stehen (z. B. „2026-12-08_N24 Stadtwerke …“ → N24). */
export function objekteImText(text: string, objekte: string[]): string[] {
  return objekte.filter((o) => o && new RegExp(`(^|[^A-Za-z0-9])${o.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Za-z0-9]|$)`, 'i').test(text));
}

export function kandidatenNachGegenueber(
  neu: { typ: string; titel: string; von?: string | null },
  vorgaenge: KandidatVorgang[],
  elemente: Record<string, KandidatElement | undefined>,
  objekte: string[],
): string[] {
  const schluessel = neu.typ === 'mail' ? adresseSchluessel(neu.von) : null;
  const inTitel = objekteImText(neu.titel, objekte).map((o) => o.toLowerCase());
  const staemme = wortStaemme(neu.titel, objekte);
  const treffer: Array<{ v: KandidatVorgang; punkte: number; grund: string }> = [];
  for (const v of vorgaenge) {
    if (!OFFEN.has(v.status)) continue;
    let punkte = 0; const gruende: string[] = [];
    if (schluessel) {
      const gleich = v.elemente.some((k) => {
        const e = elemente[k];
        return e && e.typ === 'mail' && e.richtung !== 'gesendet' && adresseSchluessel(e.von) === schluessel;
      });
      if (gleich) { punkte += 2; gruende.push(`gleicher Absender ${schluessel}`); }
    }
    const obV = String(v.objekt ?? '').toLowerCase();
    if (inTitel.length && obV && inTitel.includes(obV)) {
      const vStaemme = wortStaemme(`${v.titel} ${String(v.kurz ?? '').replace(/-/g, ' ')}`, objekte);
      const gemeinsam = [...staemme].filter((s) => vStaemme.has(s));
      if (gemeinsam.length) { punkte += gemeinsam.length; gruende.push(`Objekt ${v.objekt}, gleiche Wörter ${gemeinsam.join('/')}`); }
    }
    if (punkte > 0) treffer.push({ v, punkte, grund: gruende.join('; ') });
  }
  return treffer
    .sort((a, b) => b.punkte - a.punkte || String(b.v.aktualisiert ?? '').localeCompare(String(a.v.aktualisiert ?? '')))
    .slice(0, MAX)
    .map(({ v, grund }) => `${v.kennung} | ${v.kurz ?? '–'} | ${v.titel} | ${v.objekt ?? '–'} | ${v.status} | ${grund}`);
}
