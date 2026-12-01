/**
 * snow/briefing — Snow Briefing (Owner-Auftrag Abschnitt 8).
 *
 * Inhalt entsteht deterministisch aus den jüngsten Bewertungen (Abschnitte
 * A–G). Optional ergänzt eine KI-Einordnung (Anthropic, wie Sekretariat) den
 * Text; fällt sie aus, ist der Bericht trotzdem vollständig.
 *
 * Zustellung nach Einstellung:
 *   briefing  → Einschub im nächsten Morgenbriefing von Hans Dampf (2–3 Zeilen + Link)
 *   telegram  → eigene Telegram-Nachricht
 *   beide     → beides
 * Der vollständige Bericht liegt immer in snow_briefings und im Dashboard.
 *
 * Grundsatz: Keine Reiseempfehlung, nur weil ein Bericht fällig ist. Ohne
 * Gelegenheit über der Schwelle steht ausdrücklich „keine besonders
 * attraktive Gelegenheit".
 */
import { ANTHROPIC_MODEL, fetchWithTimeout, readAnthropicKey } from '../../shared/utils/index.js';
import { istFernreise, saisonVon, type Gebiet } from './stammdaten.js';
import type { SnowEinstellungen } from './einstellungen.js';
import { ENSO_TENDENZEN, phase } from './quellen/enso.js';
import { DASHBOARD_SNOW_URL, berlinDatum, sendeTelegram } from './lauf.js';
import * as store from './store.js';

export interface Zeile {
  id: string; name: string; land: string; region: string; kategorie: string;
  n24: number | null; n72: number | null; n7: number | null; f72: number | null; f7: number | null; f8bis14: number | null;
  schneehoehe: number | null; schneehoeheArt: 'gemessen' | 'modelliert' | null;
  ski: number; piste: number; tiefschnee: number; travel: number; anomalie: number | null;
  datenqualitaet: number; sicherheit: number | null; lawine: number | null;
  besterTag: string | null; anreiseTag: string | null; guteTage: number; powderTage: number; aufenthalt: number;
  fern: boolean; alterStunden: number; hinweise: string[]; deckel: string[];
}

export interface Reiseoption {
  id: string; name: string; land: string; grund: string; anreiseTag: string | null; besterTag: string | null;
  fenster: string; aufenthalt: string; anreise: string; eignung: string; risiken: string[]; dringlichkeit: 'hoch' | 'mittel' | 'niedrig';
  travel: number;
}

export interface BriefingInhalt {
  titel: string;
  erstellt: string;
  datenstand: { bewertetUm: string | null; gebiete: number; veraltet: string[]; quellenAusfall: string[] };
  enso: { status: string | null; oni: string | null; synopsis: string | null; tendenzen: Array<{ region: string; tendenz: string; staerke: string }> } | null;
  a: { schneefall: Zeile[]; attraktiv: Zeile[]; bevorstehend: Zeile[]; empfehlung: string; handlungsbedarf: string };
  c: Zeile[];
  d: Record<string, Zeile[]>;
  e: { zeilen: Zeile[]; hinweis: string };
  f: Reiseoption[];
  g: { besser: string[]; schlechter: string[]; prognosen: string[]; neu: string[]; seit: string | null };
  ki: string | null;
}

const REGION_NAME: Record<string, string> = { europa: 'Europa', nordamerika: 'Nordamerika', japan: 'Japan', international: 'Weitere Regionen' };
const tm = (iso: string | null) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.` : '–');
const cm = (x: number | null) => (x === null ? '–' : `${Math.round(x)}`);
const WOCHENTAG = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

export function zeileAus(x: store.AktuelleBewertung, jetzt: Date): Zeile {
  const k = x.kennzahlen; const g: Gebiet = x.stammdaten; const f = x.begruendung?.fenster ?? {};
  const hsMess = k?.messung?.schneehoehe ?? null;
  return {
    id: x.gebiet, name: g.name, land: g.land, region: g.region, kategorie: g.kategorie,
    n24: k?.modell?.n24 ?? null, n72: k?.modell?.n72 ?? null, n7: k?.modell?.n7 ?? null,
    f72: k?.modell?.f72 ?? null, f7: k?.modell?.f7 ?? null, f8bis14: k?.modell?.f8bis14 ?? null,
    schneehoehe: hsMess ?? k?.modell?.schneehoehe ?? null, schneehoeheArt: hsMess !== null ? 'gemessen' : k?.modell?.schneehoehe != null ? 'modelliert' : null,
    ski: x.ski_score, piste: x.piste_score, tiefschnee: x.tiefschnee_score, travel: x.travel_score, anomalie: x.anomalie_score,
    datenqualitaet: x.datenqualitaet, sicherheit: x.prognosesicherheit, lawine: k?.lawine?.stufe ?? null,
    besterTag: f.besterTag ?? null, anreiseTag: f.anreiseTag ?? null, guteTage: f.guteTage ?? 0, powderTage: f.powderTage ?? 0, aufenthalt: f.aufenthaltTage ?? 0,
    fern: istFernreise(g), alterStunden: Math.round((jetzt.getTime() - Date.parse(x.berechnet_at)) / 3_600_000),
    hinweise: x.begruendung?.hinweise ?? [], deckel: x.begruendung?.deckel ?? [],
  };
}

const nach = <T>(xs: T[], f: (x: T) => number | null) => [...xs].sort((a, b) => (f(b) ?? -1) - (f(a) ?? -1));

function dringlichkeit(z: Zeile, heute: string): Reiseoption['dringlichkeit'] {
  if (!z.besterTag) return 'niedrig';
  const tage = (Date.parse(`${z.besterTag}T00:00:00Z`) - Date.parse(`${heute}T00:00:00Z`)) / 86_400_000;
  // Fernreise braucht mehr Vorlauf: gleiche Tagezahl ist dringender
  return tage <= (z.fern ? 5 : 2) ? 'hoch' : tage <= 7 ? 'mittel' : 'niedrig';
}

export function reiseoptionen(zeilen: Zeile[], e: SnowEinstellungen, gebiete: Map<string, Gebiet>, heute: string): Reiseoption[] {
  const geeignet = zeilen.filter((z) => z.alterStunden <= 18 && z.travel >= (z.fern ? e.alarm.travelMinFern : e.alarm.travelMin) - 5);
  return nach(geeignet, (z) => z.travel).slice(0, 3).map((z) => {
    const g = gebiete.get(z.id)!;
    const risiken = [...z.deckel, ...z.hinweise];
    if ((z.sicherheit ?? 0) < 60) risiken.push(`Prognosesicherheit nur ${z.sicherheit ?? '–'}/100`);
    if (z.schneehoeheArt !== 'gemessen') risiken.push('Schneehöhe nur modelliert (keine Messstation)');
    return {
      id: z.id, name: z.name, land: z.land, travel: z.travel,
      grund: `Travel ${z.travel}, Ski ${z.ski} (Piste ${z.piste}, Tiefschnee ${z.tiefschnee}); 72 h ${cm(z.n72)} cm gefallen, 7 T ${cm(z.f7)} cm erwartet${z.anomalie !== null ? `; Anomalie ${z.anomalie}` : ''}`,
      anreiseTag: z.anreiseTag, besterTag: z.besterTag,
      fenster: `${z.guteTage} gute Skitage, davon ${z.powderTage} Powdertage in den nächsten 7 Tagen`,
      aufenthalt: z.fern ? `mind. ${Math.max(7, z.aufenthalt)} Tage` : `${z.aufenthalt} Tage`,
      anreise: g.anreise,
      eignung: `Piste ${z.piste}/100 (Gelände ${g.piste}/5), Tiefschnee ${z.tiefschnee}/100 (Gelände ${g.freeride}/5)`,
      risiken: [...new Set(risiken)],
      dringlichkeit: dringlichkeit(z, heute),
    };
  });
}

export async function baueInhalt(e: SnowEinstellungen, jetzt: Date): Promise<BriefingInhalt> {
  const akt = await store.aktuelleBewertungen();
  const zeilen = akt.map((x) => zeileAus(x, jetzt)).filter((z) => !e.ausgeschlossen.includes(z.id));
  const gebiete = new Map(akt.map((x) => [x.gebiet, x.stammdaten as Gebiet]));
  const frisch = zeilen.filter((z) => z.alterStunden <= 18);
  const veraltet = zeilen.filter((z) => z.alterStunden > 18).map((z) => `${z.name} (${z.alterStunden} h)`);
  const heute = berlinDatum(jetzt);
  const lauf = await store.letzterLauf();
  const quellenAusfall = lauf ? Object.entries<any>(lauf.quellen ?? {}).filter(([, v]) => v.fehler > 0 && v.ok === 0).map(([k]) => k) : [];

  const top = nach(frisch, (z) => z.travel);
  const f = reiseoptionen(frisch, e, gebiete, heute);
  const ensoRoh = await store.letzteEnso();
  const ph = ensoRoh ? phase(ensoRoh) : 'unbekannt';

  // G: Veränderungen seit dem letzten regulären Bericht
  const g: BriefingInhalt['g'] = { besser: [], schlechter: [], prognosen: [], neu: [], seit: null };
  const letztes = await store.letztesRegulaeresBriefing();
  if (letztes?.lauf_id) {
    g.seit = new Date(letztes.erstellt_at).toISOString();
    const alt = await store.bewertungenVonLauf(letztes.lauf_id);
    const altInhalt = (await store.holeBriefing(letztes.id))?.inhalt as BriefingInhalt | undefined;
    for (const z of frisch) {
      const a = alt.get(z.id);
      if (!a) continue;
      if (z.travel - a.travel >= 10) g.besser.push(`${z.name}: Travel ${a.travel} → ${z.travel}`);
      if (a.travel - z.travel >= 10) g.schlechter.push(`${z.name}: Travel ${a.travel} → ${z.travel}`);
      const min = z.fern ? e.alarm.travelMinFern : e.alarm.travelMin;
      if (z.travel >= min && a.travel < min) g.neu.push(`${z.name} (Travel ${z.travel})`);
    }
    /* Prognose damals gegen Eingetretenes – nur über DASSELBE Zeitfenster: erst wenn
       es abgelaufen ist (≥ 7 Tage: 7-Tage-Prognose gegen gefallene 7 Tage; ≥ 3 Tage:
       72-h-Prognose gegen gefallene 72 h). Vorher wäre es ein Vergleich verschiedener
       Zeiträume (Befund 01.12.2026). Näherung: Fenster beginnt beim Bericht. */
    const tage = (jetzt.getTime() - Date.parse(letztes.erstellt_at)) / 86_400_000;
    const paar = tage >= 7 ? { f: 'f7' as const, n: 'n7' as const, text: '7 Tage' } : tage >= 3 ? { f: 'f72' as const, n: 'n72' as const, text: '72 h' } : null;
    if (!paar) g.prognosen.push(`Prognosefenster noch nicht abgelaufen (letzter Bericht vor ${Math.round(tage * 24)} h) – Vergleich ab 3 Tagen`);
    else for (const z0 of [...(altInhalt?.a?.bevorstehend ?? []), ...(altInhalt?.c ?? [])].slice(0, 8)) {
      const jetztZ = frisch.find((z) => z.id === z0.id);
      if (jetztZ && z0[paar.f] !== null && !g.prognosen.some((x) => x.startsWith(z0.name))) {
        g.prognosen.push(`${z0.name}: erwartet ${cm(z0[paar.f])} cm in ${paar.text}, gefallen ${cm(jetztZ[paar.n])} cm (Modellanalyse)`);
      }
    }
  }

  const regional: Record<string, Zeile[]> = {};
  for (const r of ['europa', 'nordamerika', 'japan', 'international']) regional[r] = nach(frisch.filter((z) => z.region === r), (z) => z.travel).slice(0, 5);
  const gems = nach(frisch.filter((z) => z.kategorie !== 'kern' && ((z.anomalie ?? 0) >= 70 || z.travel >= 55)), (z) => (z.anomalie ?? 0) + z.travel).slice(0, 5);

  const empfehlung = f.length
    ? f.map((o) => `${o.name} – Anreise ${tm(o.anreiseTag)}, bester Tag ${tm(o.besterTag)} (Travel ${o.travel})`).join('; ')
    : 'Derzeit keine besonders attraktive Reisegelegenheit über der Schwelle.';
  const hoch = f.filter((o) => o.dringlichkeit === 'hoch');
  const datum = new Date(`${heute}T12:00:00Z`);
  return {
    titel: `Snow Briefing ${WOCHENTAG[datum.getUTCDay()]} ${tm(heute)}${heute.slice(0, 4)}`,
    erstellt: jetzt.toISOString(),
    datenstand: { bewertetUm: lauf?.beendet_at ? new Date(lauf.beendet_at).toISOString() : null, gebiete: frisch.length, veraltet, quellenAusfall },
    enso: ensoRoh ? {
      status: ensoRoh.status, oni: ensoRoh.oniWert !== null ? `${ensoRoh.oniSaison}: ${ensoRoh.oniWert > 0 ? '+' : ''}${ensoRoh.oniWert} °C` : null,
      synopsis: ensoRoh.synopsis, tendenzen: ph === 'unbekannt' ? [] : ENSO_TENDENZEN[ph],
    } : null,
    a: {
      schneefall: nach(frisch, (z) => z.n72).filter((z) => (z.n72 ?? 0) >= 10).slice(0, 5),
      attraktiv: top.slice(0, 3),
      bevorstehend: nach(frisch, (z) => z.f7).filter((z) => (z.f7 ?? 0) >= 20).slice(0, 5),
      empfehlung,
      handlungsbedarf: hoch.length ? `Ja – Entscheidung bis ${hoch.map((o) => `${tm(o.anreiseTag)} (${o.name})`).join(', ')}` : 'Nein',
    },
    c: top.slice(0, 10),
    d: regional,
    e: { zeilen: gems, hinweis: gems.length ? 'Außergewöhnliche oder bemerkenswerte Bedingungen abseits der Kernregionen.' : 'Derzeit keine außergewöhnlichen Bedingungen in den beobachteten weniger bekannten Regionen.' },
    f, g, ki: null,
  };
}

/**
 * Optionale KI-Einordnung: nur aus den übergebenen Zahlen, keine neuen Fakten.
 * Feldnamen sind ausgeschrieben, damit das Modell z. B. die Prognosesicherheit
 * nicht als Lawinen- oder Geländesicherheit liest (Befund 01.12.2026).
 */
export async function kiEinordnung(i: BriefingInhalt): Promise<string | null> {
  const key = readAnthropicKey();
  if (!key) return null;
  const z = (x: Zeile) => ({
    gebiet: snowName(x.name), region: REGION_NAME[x.region] ?? x.region,
    neuschnee_72h_cm_modelliert: x.n72, neuschnee_7tage_cm_modelliert: x.n7, prognose_7tage_cm: x.f7, trend_tage8bis14_cm: x.f8bis14,
    schneehoehe_cm: x.schneehoehe, schneehoehe_art: x.schneehoeheArt,
    ski_score: x.ski, travel_score: x.travel, anomalie_score_vs_mittel_der_region: x.anomalie,
    lawinenwarnstufe_1bis5: x.lawine, uebereinstimmung_der_wettermodelle_0bis100: x.sicherheit,
  });
  const daten = {
    enso: i.enso?.status ?? null,
    top: i.c.slice(0, 6).map(z),
    groesste_erwartete_schneefaelle: i.a.bevorstehend.map(z),
    reiseoptionen: i.f.map((o) => ({ gebiet: o.name, anreise: o.anreiseTag, bester_tag: o.besterTag, dringlichkeit: o.dringlichkeit })),
  };
  const res = await fetchWithTimeout('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: ANTHROPIC_MODEL, max_tokens: 400,
      system: [
        'Du ordnest für einen erfahrenen Skifahrer (Piste und Tiefschnee, Abflug Zürich) die weltweite Schneelage ein.',
        'Schreibe genau 3 bis 4 kurze Sätze Fließtext auf Deutsch, höchstens 550 Zeichen. Keine Überschrift, keine Aufzählung, kein Markdown, keine Anglizismen.',
        'Verwende ausschließlich die Zahlen aus den Daten; erfinde keine Orte, Mengen, Ursachen oder Ereignisse. Runde auf ganze Zentimeter.',
        '„uebereinstimmung_der_wettermodelle" beschreibt nur, wie einig sich die Prognosemodelle sind – nichts über Lawinen oder Gelände. Lawinen nur über „lawinenwarnstufe_1bis5".',
        'Wenn keine Reiseoption vorliegt, sage klar, dass sich eine Reise derzeit nicht aufdrängt, und nenne höchstens, wo sich etwas entwickeln könnte. ENSO nur als Hintergrund in einem Halbsatz.',
      ].join(' '),
      messages: [{ role: 'user', content: JSON.stringify(daten) }],
    }),
  }, 60_000);
  if (!res.ok) throw new Error(`Anthropic ${res.status}`);
  const d: any = await res.json();
  return kiText(String(d?.content?.[0]?.text ?? ''));
}

const snowName = (n: string) => n.split(' (')[0];

/** Markdown entfernen und auf ganze Sätze ≤ 600 Zeichen kürzen. */
export function kiText(roh: string): string | null {
  const t = roh.replace(/^#+\s.*$/gm, '').replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  if (t.length <= 600) return t;
  const schnitt = t.slice(0, 600);
  const ende = Math.max(schnitt.lastIndexOf('. '), schnitt.lastIndexOf('.'));
  return ende > 100 ? schnitt.slice(0, ende + 1) : `${schnitt.trimEnd()} …`;
}

/** Kompakte Telegram-Fassung (≤ 3.800 Zeichen). */
export function telegramZeilen(i: BriefingInhalt): string[] {
  const z: string[] = [];
  z.push(`A · ${i.a.empfehlung}`, `Handlungsbedarf: ${i.a.handlungsbedarf}`);
  if (i.a.schneefall.length) z.push(`Neuschnee 72 h: ${i.a.schneefall.slice(0, 4).map((x) => `${x.name.split(' (')[0]} ${cm(x.n72)}`).join(' · ')} cm`);
  if (i.a.bevorstehend.length) z.push(`Erwartet 7 T: ${i.a.bevorstehend.slice(0, 4).map((x) => `${x.name.split(' (')[0]} ${cm(x.f7)}`).join(' · ')} cm`);
  z.push('', 'Top 5 (Travel / Ski):');
  i.c.slice(0, 5).forEach((x, n) => z.push(`${n + 1}. ${x.name.split(' (')[0]} ${x.land} – ${x.travel}/${x.ski} · 72 h ${cm(x.n72)} · 7 T+ ${cm(x.f7)} cm`));
  if (i.f.length) {
    z.push('', 'Reiseoptionen:');
    for (const o of i.f) z.push(`• ${o.name}: Anreise ${tm(o.anreiseTag)}, ${o.aufenthalt}, Dringlichkeit ${o.dringlichkeit}`);
  }
  if (i.e.zeilen.length) z.push('', `Hidden Gems: ${i.e.zeilen.slice(0, 3).map((x) => `${x.name.split(' (')[0]} (Anomalie ${x.anomalie ?? '–'})`).join(', ')}`);
  if (i.enso?.status) z.push('', `ENSO: ${i.enso.status}${i.enso.oni ? ` (ONI ${i.enso.oni})` : ''}`);
  if (i.ki) z.push('', i.ki);
  if (i.datenstand.quellenAusfall.length) z.push('', `⚠️ Quellen ausgefallen: ${i.datenstand.quellenAusfall.join(', ')}`);
  let gesamt = 0;
  return z.filter((x) => (gesamt += x.length + 1) <= 3600);
}

/** Einschub für das Morgenbriefing von Hans Dampf (höchstens zwei Zeilen). */
export function briefingZeile(i: BriefingInhalt): string {
  const top = i.c[0];
  const kopf = top ? `❄️ Snow: Top ${top.name.split(' (')[0]} (Travel ${top.travel})` : '❄️ Snow: keine aktuellen Bewertungen';
  const opt = i.f.length ? `${i.f.length} Reiseoption${i.f.length > 1 ? 'en' : ''}${i.f.some((o) => o.dringlichkeit === 'hoch') ? ', dringend' : ''}` : 'keine besondere Reisegelegenheit';
  return `${kopf} · ${opt} → ${DASHBOARD_SNOW_URL}`;
}

export async function erstelleUndZustellen(p: {
  laufId: number | null; art: 'regulaer' | 'test'; e: SnowEinstellungen; jetzt: Date; log?: (z: string) => void; ohneVersand?: boolean;
}): Promise<number> {
  const inhalt = await baueInhalt(p.e, p.jetzt);
  if (p.e.ki) {
    try { inhalt.ki = await kiEinordnung(inhalt); } catch (err: any) { p.log?.(`KI-Einordnung entfällt: ${err?.message ?? err}`); }
  }
  const zeilen = telegramZeilen(inhalt);
  const zeile = briefingZeile(inhalt);
  const willTelegram = p.e.zustellung === 'telegram' || p.e.zustellung === 'beide' || p.art === 'test';
  const imMorgen = p.art === 'regulaer' && (p.e.zustellung === 'briefing' || p.e.zustellung === 'beide');
  const zustellung: Record<string, unknown> = { modus: p.e.zustellung, imMorgenbriefing: imMorgen, telegram: null as null | string };
  /* Ohne Lauf (Handaufruf --briefing) gilt der jüngste Lauf als Datenstand — sonst
     fehlt dem nächsten Bericht die Bezugsbasis für „Veränderungen seit dem letzten Bericht". */
  const laufId = p.laufId ?? (await store.letzterLauf())?.id ?? null;
  const id = await store.speichereBriefing({ laufId, art: p.art, inhalt, telegramText: zeilen.join('\n'), briefingZeile: zeile, zustellung });
  if (willTelegram && !p.ohneVersand) {
    try {
      await sendeTelegram(`${p.art === 'test' ? 'TEST – ' : ''}${inhalt.titel}`, inhalt.f.some((o) => o.dringlichkeit === 'hoch') ? 'aktion' : 'hinweis',
        zeilen, [`Vollständig: ${DASHBOARD_SNOW_URL}&briefing=${id}`]);
      zustellung.telegram = new Date().toISOString();
    } catch (err: any) {
      zustellung.telegram = `fehler: ${err?.message ?? err}`;
    }
    await store.setzeZustellung(id, zustellung);
  }
  p.log?.(`Snow Briefing #${id} (${p.art}) erstellt; Telegram: ${zustellung.telegram ?? 'nein'}; Morgenbriefing: ${imMorgen ? 'ja' : 'nein'}`);
  return id;
}

export { saisonVon };
