/**
 * sekretariat/bezug — Bezüge: woran ein Vorgang hängt (Objekt, Einheit, Fahrzeug, Vertrag, Firma, Person, Thema).
 *
 * Owner-Auftrag 03.12.2026 („Gedächtnis a–c bauen“): Aus den Vorgängen soll über Jahre eine
 * Geschichte je Fahrzeug, je Objekt usw. entstehen. Ein Vorgang hat beliebig viele Bezüge.
 *
 * WIE NEUE BEZÜGE ENTSTEHEN (automatisch, Owner: „am besten auch automatisch“):
 *   1. Stammdaten (`stammAbgleich`): jedes Objekt, jede Einheit, jedes Fahrzeug und jede
 *      Kfz-Versicherung in bikosoc ist ein Bezug. Kommt ein Fahrzeug dazu, gibt es den Bezug
 *      beim nächsten Stundenlauf.
 *   2. Gegenseite: Die Mail-Domain eingegangener Post (ohne eigene und Allerwelts-Domains)
 *      wird ein Bezug „Firma“ — beim ersten Vorkommen angelegt.
 *   3. KI im Stundenlauf: Sie nennt je Neuheit die Bezüge über das Objekt hinaus (Vertrag mit
 *      Nummer, Thema, Person, Fahrzeug). Bekannte werden über Titel oder Merkmal wiedererkannt,
 *      unbekannte sofort angelegt (Quelle „auto“).
 *   4. Merkmale: Kennzeichen, Vertrags-/Kundennummern, Domains eines Bezugs werden in Titel und
 *      Fakten aller Vorgänge gesucht — ein Treffer ordnet zu, auch rückwirkend.
 * Der Owner kann im Dashboard zuordnen, entfernen, umbenennen und zusammenführen. Eine vom Owner
 * entfernte Zuordnung bleibt als Zeile stehen (entfernt_at), damit die Automatik sie nicht wieder anlegt.
 *
 * Mieternamen werden nie Titel eines Bezugs (Owner-Regel): Personen, die als Mieter bekannt sind,
 * werden auf die Einheit abgebildet.
 */
import { query, getClient } from '../../shared/db/index.js';
import type { ElementStand, Vorgang } from './lauf.js';

export const BEZUG_ARTEN = ['objekt', 'einheit', 'fahrzeug', 'vertrag', 'firma', 'person', 'thema'] as const;
export type BezugArt = typeof BEZUG_ARTEN[number];
export const BEZUG_ART_TEXT: Record<BezugArt, string> = {
  objekt: 'Objekt', einheit: 'Einheit', fahrzeug: 'Fahrzeug', vertrag: 'Vertrag', firma: 'Firma', person: 'Person', thema: 'Thema',
};

export interface Bezug {
  id: string; art: BezugArt; titel: string; merkmale: string[]; quelle: 'stamm' | 'auto' | 'owner';
  oberbezug: string | null; daten?: Record<string, unknown>;
}
/** Was die KI (oder der Owner) als Bezug nennt. */
export interface BezugVorschlag { art: BezugArt; titel: string; merkmal?: string | null }

type Abfrage = (sql: string, p?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }>;
const q0: Abfrage = (s, p) => query(s, p as any[]);

/** Eigene Domain und Allerwelts-Domains: Absender dort sind keine „Firma“. */
export const OHNE_FIRMA = /^(bikolino\.com|bikobickel\.de|gmail\.com|googlemail\.com|yahoo\.[a-z.]+|gmx\.[a-z.]+|web\.de|t-online\.de|outlook\.[a-z.]+|hotmail\.[a-z.]+|live\.[a-z.]+|icloud\.com|me\.com|mac\.com|aol\.com|proton(mail)?\.[a-z]+|pm\.me|mail\.de|freenet\.de|arcor\.de)$/i;

/** Kennung eines Bezugs: art:schluessel, nur a-z 0-9 und Bindestrich. */
export function bezugId(art: BezugArt, schluessel: string): string {
  const s = schluessel.toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  return `${art}:${s || 'unbenannt'}`;
}

/** Nur Buchstaben und Ziffern, klein — zum Vergleich von Merkmalen („TUT-ZZ 59E“ = „tutzz59e“). */
/**
 * Nebenkosten (Owner 09.12.2026: „NK Abrechnung S28 2025 bitte zusammenführen als Nebenkosten S28 und das gleiche für alle
 * anderen Objekte“): Je Objekt ein Thema „Nebenkosten <Objekt>“ über alle Jahre — keine Themen je Abrechnungsjahr.
 * Ein Vorgang mit Objekt und NK im Titel oder in der Kurzbezeichnung gehört dazu; NK-Themenvorschläge der KI entfallen.
 */
export const NK_MUSTER = /(?<![a-z])(nk|nebenkosten|betriebskosten|heizkosten)(?![a-z])|nk20\d\d|nk-abrechnung|nebenkostenabrechnung|betriebskostenabrechnung|heizkostenabrechnung/i;
export function nebenkostenThema(objekt: string): { id: string; titel: string } {
  const titel = `Nebenkosten ${objekt}`;
  return { id: bezugId('thema', titel), titel };
}

export const kern = (s: string) => String(s ?? '').toLowerCase().replace(/[^a-z0-9äöüß]/g, '');

/**
 * Suchmuster für ein Merkmal im Fließtext: Teile mit beliebigen Trennern dazwischen, an den
 * Rändern keine weiteren Buchstaben/Ziffern („TUT-ZZ 3“ trifft nicht „TUT-ZZ 38“).
 * Merkmale unter 5 Zeichen Kern werden nicht gesucht — zu viele Zufallstreffer.
 */
export function merkmalMuster(merkmal: string): RegExp | null {
  if (merkmal.startsWith('@')) {          // Domain: nur an Mailadressen
    const d = merkmal.slice(1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`@([a-z0-9-]+\\.)*${d}(?![a-z0-9.-])`, 'i');
  }
  if (kern(merkmal).length < 5) return null;
  /* Reine Nummern werden oft gegliedert geschrieben („402 897 201“, „36.703.718613“): Trenner zwischen allen Ziffern zulassen. */
  if (/^\d{6,}$/.test(kern(merkmal))) {
    return new RegExp(`(?<![A-Za-z0-9])${kern(merkmal).split('').join('[\\s.\\-/]?')}(?![A-Za-z0-9])`);
  }
  const teile = merkmal.split(/[^A-Za-z0-9ÄÖÜäöüß]+/).filter(Boolean).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`(?<![A-Za-z0-9])${teile.join('[\\s.\\-/]*')}(?![A-Za-z0-9])`, 'i');
}

// ── 1. Stammdaten ───────────────────────────────────────────────────────

async function lege(q: Abfrage, b: Bezug): Promise<void> {
  /* Stammdaten führen: Titel und Merkmale folgen bikosoc. Owner-Umbenennungen (quelle owner) bleiben. */
  await q(`INSERT INTO sek_bezuege (id, art, titel, merkmale, quelle, oberbezug, daten) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)
           ON CONFLICT (id) DO UPDATE SET
             titel = CASE WHEN sek_bezuege.quelle = 'owner' THEN sek_bezuege.titel ELSE EXCLUDED.titel END,
             merkmale = coalesce((SELECT array_agg(DISTINCT m) FROM unnest(sek_bezuege.merkmale || EXCLUDED.merkmale) m), '{}'),
             oberbezug = coalesce(EXCLUDED.oberbezug, sek_bezuege.oberbezug),
             daten = sek_bezuege.daten || EXCLUDED.daten, updated_at = now()
           WHERE sek_bezuege.titel IS DISTINCT FROM EXCLUDED.titel OR NOT (sek_bezuege.merkmale @> EXCLUDED.merkmale)
              OR sek_bezuege.oberbezug IS DISTINCT FROM coalesce(EXCLUDED.oberbezug, sek_bezuege.oberbezug)`,
  [b.id, b.art, b.titel, b.merkmale, b.quelle, b.oberbezug, JSON.stringify(b.daten ?? {})]);
}

/** Objekte, Einheiten, Fahrzeuge, Kfz-Versicherungen aus bikosoc als Bezüge. Idempotent. */
export async function stammAbgleich(q: Abfrage = q0): Promise<number> {
  const liste: Bezug[] = [];
  const obj = (await q(`SELECT id, name, street, postal_code, city FROM properties WHERE active`)).rows;
  for (const o of obj) {
    liste.push({ id: bezugId('objekt', o.name), art: 'objekt', titel: o.name, merkmale: [], quelle: 'stamm', oberbezug: null,
      daten: { tabelle: 'properties', id: o.id, adresse: `${o.street}, ${o.postal_code} ${o.city}` } });
  }
  const einh = (await q(`SELECT u.id, u.code, p.name obj FROM units u JOIN properties p ON p.id = u.property_id WHERE p.active`)).rows;
  for (const u of einh) {
    liste.push({ id: bezugId('einheit', `${u.obj}-${u.code}`), art: 'einheit', titel: `${u.obj} ${u.code}`, merkmale: [], quelle: 'stamm',
      oberbezug: bezugId('objekt', u.obj), daten: { tabelle: 'units', id: u.id, code: u.code } });
  }
  const fz = (await q(`SELECT id, make, model, license_plate, vin FROM vehicles`)).rows;
  for (const f of fz) {
    liste.push({ id: bezugId('fahrzeug', String(f.id)), art: 'fahrzeug', titel: `${f.make} ${f.model}${f.license_plate ? ` (${f.license_plate})` : ''}`,
      merkmale: [f.license_plate, f.vin].filter((m: string | null) => m && kern(m).length >= 5), quelle: 'stamm', oberbezug: null,
      daten: { tabelle: 'vehicles', id: Number(f.id) } });
  }
  const vers = (await q(`SELECT p.id, p.company, p.policy_number, p.coverage_type, v.id vid, v.license_plate
                           FROM vehicle_insurance_policies p JOIN vehicles v ON v.id = p.vehicle_id`)).rows;
  for (const p of vers) {
    liste.push({ id: bezugId('vertrag', `kfz-${p.company}-${p.policy_number || p.license_plate || p.vid}`), art: 'vertrag',
      titel: `Kfz-Versicherung ${p.company}${p.license_plate ? ` ${p.license_plate}` : ''}`,
      merkmale: p.policy_number && kern(p.policy_number).length >= 5 ? [p.policy_number] : [], quelle: 'stamm',
      oberbezug: bezugId('fahrzeug', String(p.vid)), daten: { tabelle: 'vehicle_insurance_policies', id: p.id } });
  }
  /* Oberbezüge zuerst (Fremdschlüssel). */
  for (const b of liste.filter((x) => !x.oberbezug)) await lege(q, b);
  for (const b of liste.filter((x) => x.oberbezug)) await lege(q, b);
  return liste.length;
}

// ── 2.–4. Erkennung ─────────────────────────────────────────────────────

/** Text des Vorgangs: Titel, Kurzbezeichnung, Elementtitel, Nummern aus den Fakten, Absender. */
export function vorgangText(v: Pick<Vorgang, 'titel' | 'kurz'>, elemente: ElementStand[]): string {
  return [v.titel, v.kurz ?? '', ...elemente.flatMap((e) => [e.titel, e.von ?? '', ...(e.bewertung?.fakten?.nummern ?? [])])].join('\n');
}

export interface Erkannt { bezug: string; quelle: 'regel' | 'ki'; grund: string; neu?: Bezug }

/**
 * Hauptdomain der Absenderadresse: „kundenservice.vodafone.com“ → „vodafone.com“,
 * „mail.firma.co.uk“ → „firma.co.uk“ — eine Firma, nicht je Abteilung ein Bezug.
 */
export function basisDomain(adresse: string): string {
  const i = adresse.lastIndexOf('@');
  const d = (i < 0 ? adresse : adresse.slice(i + 1)).toLowerCase().trim().replace(/[>\s]+$/, '');
  const teile = d.split('.').filter(Boolean);
  if (teile.length <= 2) return teile.join('.');
  const zweistufig = /^(co|com|org|net|gov|ac|or|ne)$/.test(teile[teile.length - 2]) && teile[teile.length - 1].length === 2;
  return teile.slice(zweistufig ? -3 : -2).join('.');
}

/**
 * Bezüge eines Vorgangs ermitteln — rein, ohne Datenbank: aus Objektfeld, Absender-Domains,
 * Merkmalen bekannter Bezüge und den KI-Vorschlägen der Elemente. Unbekannte Bezüge kommen
 * mit `neu` zurück und werden beim Schreiben angelegt.
 */
export function erkenne(v: Vorgang, elemente: ElementStand[], bekannt: Bezug[], mieter: Map<string, string> = new Map(), vk?: VertragsKontext): Erkannt[] {
  const raus = new Map<string, Erkannt>();
  const nimm = (e: Erkannt) => { if (!raus.has(e.bezug)) raus.set(e.bezug, e); };
  const perId = new Map(bekannt.map((b) => [b.id, b]));
  const perKern = new Map<string, string>();
  for (const b of bekannt) {
    perKern.set(`${b.art}|${kern(b.titel)}`, b.id);
    for (const m of b.merkmale) perKern.set(`*|${kern(m)}`, b.id);
  }

  /* Objekt (vom Stundenlauf/Owner gesetzt). „privat“ ist kein Objekt. */
  if (v.objekt && v.objekt.toLowerCase() !== 'privat') {
    const id = bezugId('objekt', v.objekt);
    if (perId.has(id)) nimm({ bezug: id, quelle: 'regel', grund: `Objekt ${v.objekt}` });
  }

  const text = vorgangText(v, elemente);

  /* Nebenkosten des Objekts (ein Thema je Objekt, alle Jahre). */
  const nk = !!v.objekt && v.objekt.toLowerCase() !== 'privat' && NK_MUSTER.test(`${v.titel} ${v.kurz ?? ''}`);
  if (nk) {
    const t = nebenkostenThema(v.objekt!);
    nimm({ bezug: t.id, quelle: 'regel', grund: `Nebenkosten ${v.objekt}`,
      ...(perId.has(t.id) ? {} : { neu: { id: t.id, art: 'thema', titel: t.titel, merkmale: [], quelle: 'auto', oberbezug: null } }) });
  }

  /* Einheit: Code (W1, G2 …) als eigenes Wort, nur innerhalb des eigenen Objekts. */
  if (v.objekt) {
    for (const b of bekannt) {
      if (b.art !== 'einheit' || b.oberbezug !== bezugId('objekt', v.objekt)) continue;
      if (einheitImText(b, text)) nimm({ bezug: b.id, quelle: 'regel', grund: `Einheit ${b.titel} im Text` });
    }
  }

  /* Merkmale bekannter Bezüge (Kennzeichen, Vertragsnummern, Domains). */
  for (const b of bekannt) {
    if (vk?.untauglich.has(b.id)) continue;
    for (const m of b.merkmale) {
      const re = merkmalMuster(m);
      if (re && re.test(text)) { nimm({ bezug: b.id, quelle: 'regel', grund: `Merkmal ${m}` }); break; }
    }
  }

  /* Gegenseite: Domain eingegangener Mails → Firma. */
  for (const e of elemente) {
    if (e.typ !== 'mail' || e.richtung === 'gesendet') continue;
    const d = basisDomain(e.von ?? '');
    if (!d || !d.includes('.') || OHNE_FIRMA.test(d)) continue;
    const id = bezugId('firma', d);
    nimm({ bezug: id, quelle: 'regel', grund: `Absender @${d}`,
      ...(perId.has(id) ? {} : { neu: { id, art: 'firma', titel: d, merkmale: [`@${d}`], quelle: 'auto', oberbezug: null } }) });
  }

  /* KI-Vorschläge aus den Bewertungen der Elemente. */
  for (const e of elemente) {
    for (const p of (e.bewertung as any)?.bezuege ?? []) {
      /* NK-Themen je Jahr („NK-Abrechnung S28 2025“) nicht mehr anlegen — dafür gibt es „Nebenkosten <Objekt>“. */
      if (nk && (p as BezugVorschlag)?.art === 'thema' && NK_MUSTER.test(String((p as BezugVorschlag).titel ?? ''))) continue;
      const r = vorschlagAufloesen(p as BezugVorschlag, perId, perKern, mieter, text, vk);
      if (r) nimm({ ...r, quelle: 'ki', grund: `KI: ${p.titel}` });
    }
  }
  return [...raus.values()];
}

/** Steht der Code der Einheit (W1, G2, W4+ …) als eigenes Wort im Text? */
export function einheitImText(b: Pick<Bezug, 'titel' | 'daten'>, text: string): boolean {
  const code = String(b.daten?.code ?? b.titel.split(' ').slice(-1)[0]).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![A-Za-z0-9])${code}(?![A-Za-z0-9])`).test(text);
}

/** Wörter, die in fast jedem Vorgang stehen und deshalb nichts belegen. */
const ALLERWELT = new Set(['bestellung', 'vertrag', 'vertraege', 'rechnung', 'rechnungen', 'privat', 'abonnement', 'zahlung', 'konto',
  'kunde', 'kundennummer', 'mitgliedschaft', 'beitrag', 'beitragsbescheinigung', 'abrechnung', 'jahresabrechnung', 'monatsabrechnung',
  'service', 'angebot', 'auftrag', 'termin', 'gmbh', 'thema', 'projekt', 'verlaengerung', 'kuendigung', 'mahnung', 'tuttlingen']);

/**
 * Belegt der Vorgang den genannten Bezug? (Befund Nachzug 03.12.2026: Bei mehreren Vorgängen in
 * einem Aufruf verwechselt die KI gelegentlich Einträge der Bezugsliste — „L19 Strom“ an einer
 * Kfz-Versicherung.) Ein KI-Bezug zählt nur, wenn sein Merkmal oder mindestens ein kennzeichnendes
 * Wort seines Titels (≥ 4 Zeichen, kein Allerweltswort) im Text des Vorgangs vorkommt.
 */
export function belegt(titel: string, merkmale: string[], text: string, nurWoerter?: string[]): boolean {
  if (!text) return true;   // ohne Text (Owner-Eingabe) keine Prüfung
  for (const m of merkmale) { const re = merkmalMuster(m); if (re && re.test(text)) return true; }
  const t = umlaute(text);
  const woerter = nurWoerter ?? titelWoerter(titel);
  return woerter.some((w) => t.includes(w));
}

const umlaute = (s: string) => s.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
/** Wörter eines Titels, die etwas belegen können (≥ 4 Zeichen, kein Allerweltswort, keine reine Zahl). */
function titelWoerter(titel: string): string[] {
  return umlaute(titel).split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !ALLERWELT.has(w) && !/^\d+$/.test(w));
}

/**
 * Kennzeichnende Wörter eines bekannten Bezugs: nur die, die kein anderer aktiver Bezug derselben
 * Art im Titel trägt. Owner-Befund 03.12.2026: „Eine Diskussion über eine Rechnung zwei Fahrzeugen
 * zuzuordnen ist nicht richtig.“ Ursache: „Tesla“, „Model“, „Porsche“, „Mercedes“, „Helvetia“ stehen
 * in mehreren Titeln und belegten damit jedes Fahrzeug bzw. jede Versicherung der Marke. Fahrzeuge
 * und Kfz-Verträge brauchen darum Kennzeichen, Fahrgestell-/Policennummer oder ein Wort, das nur
 * sie tragen (etwa „Cranchi“, „Panamera“).
 */
const woerterCache = new WeakMap<Map<string, Bezug>, Map<string, number>>();
export function kennzeichnendeWoerter(b: Pick<Bezug, 'id' | 'art' | 'titel'>, perId: Map<string, Bezug>): string[] {
  let zaehler = woerterCache.get(perId);
  if (!zaehler) {
    zaehler = new Map();
    for (const x of perId.values()) for (const w of new Set(titelWoerter(x.titel))) zaehler.set(`${x.art}|${w}`, (zaehler.get(`${x.art}|${w}`) ?? 0) + 1);
    woerterCache.set(perId, zaehler);
  }
  const eigen = perId.has(b.id) ? 1 : 0;   // der Bezug selbst zählt einmal mit
  return [...new Set(titelWoerter(b.titel))].filter((w) => (zaehler!.get(`${b.art}|${w}`) ?? 0) <= eigen);
}

/** Fahrzeug oder Vertrag eines Fahrzeugs (Kfz-/Bootsversicherung)? */
export function istFahrzeugNah(b: Bezug, perId: Map<string, Bezug>): boolean {
  return b.art === 'fahrzeug' || (b.art === 'vertrag' && !!b.oberbezug && perId.get(b.oberbezug)?.art === 'fahrzeug');
}

/** Merkmale, die einen bekannten Bezug belegen — bei Kfz-Verträgen auch die des Fahrzeugs (Kennzeichen, FIN). */
export function belegMerkmale(b: Bezug, perId: Map<string, Bezug>): string[] {
  const ober = b.oberbezug ? perId.get(b.oberbezug) : undefined;
  return [...(b.merkmale ?? []), ...(ober?.art === 'fahrzeug' ? ober.merkmale ?? [] : [])];
}

/**
 * Die KI übernimmt manchmal die Kurzbezeichnung des Vorgangs als Titel („Privat-Abo-ChatGPT“).
 * Daraus wird ein lesbarer Titel („Abo ChatGPT“): ohne Leerzeichen, mindestens zwei Bindestriche,
 * führendes „Privat“ bzw. Objektkürzel entfällt.
 */
export function titelGlaetten(titel: string): string {
  if (/[\s.@]/.test(titel) || (titel.match(/-/g) ?? []).length < 2) return titel;   // Domains bleiben, wie sie sind
  const teile = titel.split('-').filter(Boolean);
  if (/^(privat|alle|[A-Z]{1,3}\d{1,3})$/i.test(teile[0])) teile.shift();
  return teile.join(' ');
}

/**
 * Große Themen statt kleinteiliger (Owner 09.12.2026: „Jedes Objekt hat einmal das Thema Heizung … Soleleitung/
 * Erdwärmesonde ZZ5 … das nennt sich Heizung ZZ5. Immer die großen Themen suchen“). Ein Thema, das ein Bauteil,
 * einen Brennstoff oder eine Maßnahme der Heizung nennt, wird „Heizung <Objekt>“. Objekt aus dem Titel, sonst aus
 * dem Vorgangstext; ohne erkennbares Objekt bleibt es beim Titel.
 */
export const HEIZUNG_WORT = /heiz(ung|öl|oel|kessel|kreis|stab|anlage|raum|tausch)|pellet|wärmepumpe|waermepumpe|sole(leitung)?|erdwärme|erdwaerme|brenner(?!\s*(pass|maut))|kessel|zündpatrone|zuendpatrone|zündelement|zuendelement|klappenmotor|wärmetauscher|waermetauscher|ochsner|tankanzeige|füllstand|fuellstand/i;
export const OBJEKT_CODE = /\b(MG22|MG24|N24|L19|S28|I83|D4|ZZ5)\b/i;
/** Feste große Themen (Owner 09.12.2026: „Tobagrown gibt es als ein Thema … alle Themen nach dieser Logik“). */
const GROSSE_THEMEN: Array<[RegExp, string]> = [
  [/toba\s*grown|stony\s*mountain|great\s*gardener/i, 'TobaGrown'],
  [/rotary/i, 'Rotary'],
  [/microsoft|\bm365\b|office\s*365|dataverse/i, 'Microsoft 365'],
  [/^(bestellung|retoure|rücksendung|ruecksendung|rückerstattung|rueckerstattung)\b|\bbestellung\s+[a-z0-9-]*\d/i, 'Einkäufe & Bestellungen'],
];
/** Je Objekt: Heizung und Strom/PV. */
const STROM_WORT = /\b(pv|photovoltaik|stromzähler|stromzaehler|strompreis|einspeis|wechselrichter)/i;
export function grossesThema(titel: string, text = ''): string {
  for (const [muster, gross] of GROSSE_THEMEN) if (muster.test(titel)) return gross;
  const code = (titel.match(OBJEKT_CODE) ?? text.match(OBJEKT_CODE))?.[1]?.toUpperCase();
  if (HEIZUNG_WORT.test(titel)) return code ? `Heizung ${code}` : titel;
  if (STROM_WORT.test(titel)) return code ? `Strom ${code}` : titel;
  return titel;
}

/**
 * Vertragsnummern (Owner-Auftrag 27.12.2026, sekretariat-nachtpruefung-aktenpruefung): Ein Vertragsschlüssel bezeichnet
 * einen Vertrag — belegt wird er durch seine Nummer, nicht durch den Titel. Befund: Die KI legte am 03.12.2026 aus einer
 * Zählerstandsmeldung „vertrag: SWT Strom/Gas/Wasser [10707956]“ an (10707956 = Zählernummer); danach hängte der Titel
 * allein 30 weitere SWT-Vorgänge aus sieben Objekten daran, weil „Strom“ im Text stand. 143 falsche Doppel-Hinweise.
 * Taugliche Nummern: ungekürzt, keine Domain, mindestens 5 Zeichen Kern.
 */
export function vertragsNummern(merkmale: string[] | null | undefined): string[] {
  return (merkmale ?? []).filter((m) => !m.includes('…') && !m.startsWith('@') && kern(m).length >= 5);
}

/** Steht eine der Nummern im Text? Auch nur der Ziffernteil („Kunden-Nr. 1048138“ ~ „Kundennummer 1048138“). */
export function nummerImText(nummern: string[], text: string): boolean {
  for (const m of nummern) {
    for (const t of [m, ...(m.match(/\d[\d\s.\-/]{4,}\d/g) ?? [])]) {
      const re = merkmalMuster(t);
      if (re && re.test(text)) return true;
    }
  }
  return false;
}

/**
 * Nummern, die nur ein Zähler sind, und Nummern, die einem hinterlegten Vertrag gehören (Owner-Auftrag 28.12.2026,
 * sekretariat-owner-antworten-gesamtlauf, Teil 3b). Befund nach dem 27.12.: Die KI nennt weiter Sammeltitel wie
 * „SWT Strom/Gas/Wasser“; die Nummer aus dem Vorgang wurde dann ein eigener Vertragsschlüssel — 339065 ist aber die
 * Rechnungseinheit des hinterlegten Vertrags „SWT Strom S28“ (133224-339065), 53427431 die Zählernummer der
 * PV-Einspeisung abc-raum, 10707956 eine Zählernummer. Solche Schlüssel verbanden Vorgänge über Objektgrenzen
 * („derselbe Vertrag“). Regel: Eine Zählernummer bezeichnet keinen Vertrag; eine Nummer, die genau einem hinterlegten
 * Vertrag (Stammdaten oder Owner) gehört, bezeichnet diesen; eine Nummer, die mehrere hinterlegte Verträge tragen
 * (Kundennummer 133224 für alle SWT-Verträge), bezeichnet keinen.
 */
const ZAEHLER_WORT = /z(ä|ae)hl(er|punkt)|messstelle|messlokation/i;
const VERTRAG_WORT = /vertrag|rechnungseinheit|kunde|kd\b|kd\.|konto|police|versicherungsschein|mandat/i;
/** Kennzeichnende Teile einer Nummer: Ziffern/Buchstaben-Blöcke ab 5 Zeichen mit mindestens einer Ziffer, klein. */
export const nummernTeile = (s: string): string[] => String(s ?? '').split(/[^A-Za-z0-9]+/).filter((t) => t.length >= 5 && /\d/.test(t)).map((t) => t.toLowerCase());

/** Aus den Nummernzeilen der Belege: Nummern, die nur als Zähler/Zählpunkt bezeichnet werden (nie als Vertrag, Kunde …). */
export function zaehlerNummern(zeilen: string[]): Set<string> {
  const zaehler = new Set<string>();
  const anders = new Set<string>();
  for (const z of zeilen) {
    const t = nummernTeile(z);
    if (VERTRAG_WORT.test(z)) t.forEach((x) => anders.add(x));
    else if (ZAEHLER_WORT.test(z)) t.forEach((x) => zaehler.add(x));
  }
  for (const x of anders) zaehler.delete(x);
  return zaehler;
}

export interface VertragsKontext { vertraege: Bezug[]; zaehler: Set<string>; untauglich: Set<string> }

/** Ist die Nummer (Merkmal) nur ein Zähler? Bezeichnung im Merkmal selbst oder im Bestand. */
export function istZaehler(merkmal: string, zaehler: Set<string>): boolean {
  if (ZAEHLER_WORT.test(merkmal) && !VERTRAG_WORT.test(merkmal)) return true;
  const t = nummernTeile(merkmal);
  return t.length > 0 && t.every((x) => zaehler.has(x));
}

/** Welchem hinterlegten Vertrag (Stammdaten/Owner) gehört die Nummer? eindeutig → id; nur geteilte Teile → 'geteilt'; sonst null. */
export function vertragZuNummer(merkmal: string, vertraege: Bezug[]): { id: string } | 'geteilt' | null {
  const teile = nummernTeile(merkmal);
  if (!teile.length) return null;
  const traeger = new Map<string, Set<string>>();
  for (const b of vertraege) {
    if (b.art !== 'vertrag' || (b.quelle !== 'stamm' && b.quelle !== 'owner')) continue;
    for (const m of b.merkmale) for (const x of nummernTeile(m)) (traeger.get(x) ?? traeger.set(x, new Set()).get(x)!).add(b.id);
  }
  const ids = new Set<string>();
  let unbekannt = false;
  for (const x of teile) {
    const s = traeger.get(x);
    if (!s) unbekannt = true;
    else if (s.size === 1) ids.add([...s][0]);
  }
  if (ids.size === 1) return { id: [...ids][0] };
  if (ids.size > 1) return 'geteilt';
  return unbekannt ? null : 'geteilt';
}

/** Automatisch angelegter Vertrag, dessen Nummern alle Zähler sind oder hinterlegten Verträgen gehören: kein eigener Vertrag. */
export function vertragUntauglich(b: Bezug, vertraege: Bezug[], zaehler: Set<string>): boolean {
  if (b.art !== 'vertrag' || b.quelle !== 'auto') return false;
  const n = vertragsNummern(b.merkmale);
  return n.length > 0 && n.every((m) => istZaehler(m, zaehler) || vertragZuNummer(m, vertraege) !== null);
}

/** Kontext für erkenne/vorschlagAufloesen/Aktenprüfung aus den aktiven Bezügen und den Nummernzeilen der Belege. */
export function vertragsKontext(bekannt: Bezug[], nummernZeilen: string[]): VertragsKontext {
  const zaehler = zaehlerNummern(nummernZeilen);
  const vertraege = bekannt.filter((b) => b.art === 'vertrag');
  return { vertraege, zaehler, untauglich: new Set(vertraege.filter((b) => vertragUntauglich(b, vertraege, zaehler)).map((b) => b.id)) };
}

/** Nummernzeilen aller Belege (für die Zählernummern). */
export async function ladeVertragsKontext(bekannt: Bezug[], q: Abfrage = q0): Promise<VertragsKontext> {
  const { rows } = await q(`SELECT n FROM sek_elemente e, jsonb_array_elements_text(
      CASE WHEN jsonb_typeof(e.daten->'bewertung'->'fakten'->'nummern') = 'array' THEN e.daten->'bewertung'->'fakten'->'nummern' ELSE '[]'::jsonb END) n`);
  return vertragsKontext(bekannt, rows.map((r: any) => String(r.n)));
}

/** Einen genannten Bezug auf einen bekannten abbilden oder als neuen anlegen. `text` = Text des Vorgangs (Beleg-Prüfung). */
export function vorschlagAufloesen(p: BezugVorschlag, perId: Map<string, Bezug>, perKern: Map<string, string>,
  mieter: Map<string, string> = new Map(), text = '', vk?: VertragsKontext): { bezug: string; neu?: Bezug } | null {
  if (!p || !BEZUG_ARTEN.includes(p.art) || !String(p.titel ?? '').trim()) return null;
  /* Die KI übernimmt manchmal das Listenformat „Titel [Merkmal]“ — die Klammer gehört nicht zum Titel. */
  const roh = titelGlaetten(String(p.titel).replace(/\s*\[[^\]]*\]\s*$/, '').trim()).slice(0, 80);
  const titel = p.art === 'thema' ? grossesThema(roh, text) : roh;
  /* Mieter → Einheit (keine Mieternamen als Bezug) — nur, wenn der Name im Vorgang steht. */
  if (p.art === 'person') {
    const einheit = mieter.get(kern(titel));
    if (einheit) return perId.has(einheit) && belegt(titel, [], text) ? { bezug: einheit } : null;
  }
  if (p.art === 'objekt' || p.art === 'einheit') {
    const id = bezugId(p.art, p.art === 'einheit' ? titel.replace(/\s+/g, '-') : titel);
    const b = perId.get(id);                                // Objekte/Einheiten nur aus den Stammdaten
    if (!b) return null;
    /* Einheit nur, wenn ihr Code (W1, G2 …) im Vorgang steht — sonst rät die KI (Befund Nachzug 03.12.2026). */
    return p.art === 'objekt' || !text || einheitImText(b, text) ? { bezug: id } : null;
  }
  const merkmal = p.merkmal ? String(p.merkmal).trim().slice(0, 60) : '';
  /* Teil 3b (28.12.2026): Zählernummer → kein Vertrag; Nummer eines hinterlegten Vertrags → dieser; geteilte Nummer → keiner. */
  if (vk && p.art === 'vertrag' && merkmal && kern(merkmal).length >= 5) {
    if (istZaehler(merkmal, vk.zaehler)) return null;
    const z = vertragZuNummer(merkmal, vk.vertraege);
    if (z === 'geteilt') return null;
    if (z) return text && !nummerImText([merkmal], text) ? null : perId.has(z.id) ? { bezug: z.id } : null;
  }
  const ueberMerkmal = merkmal && kern(merkmal).length >= 5 ? perKern.get(`*|${kern(merkmal)}`) : undefined;
  const ueberTitel = perKern.get(`${p.art}|${kern(titel)}`);
  const bekannt = perId.get(ueberMerkmal ?? ueberTitel ?? '');
  /* Ein untauglicher automatischer Vertrag (nur Zähler- oder fremde Vertragsnummern) nimmt keine Vorgänge mehr an. */
  if (bekannt && vk?.untauglich.has(bekannt.id)) return null;
  /* Vertrag mit Nummer: nur, wenn eine seiner Nummern im Vorgang steht (Titel und Wörter belegen keinen Vertrag).
     Nennt die KI über denselben Titel eine andere Nummer, die im Vorgang steht, ist das ein eigener Vertrag (unten). */
  /* Kfz-Vertrag: auch Kennzeichen und FIN des Fahrzeugs belegen ihn (wie bisher). */
  const nummernBekannt = bekannt?.art === 'vertrag' ? vertragsNummern(istFahrzeugNah(bekannt, perId) ? belegMerkmale(bekannt, perId) : bekannt.merkmale) : [];
  if (bekannt && nummernBekannt.length && text) {
    if (nummerImText(nummernBekannt, text)) return { bezug: bekannt.id };
    if (!(merkmal && !ueberMerkmal && nummerImText([merkmal], text))) return null;
  } else if (bekannt) {
    /* Fahrzeuge und Kfz-Verträge streng (nur Kennzeichen/FIN/Police oder ein Wort, das nur sie tragen);
       Themen und übrige Verträge wie bisher — dort belegt „Heizung“ das Thema „Heizung/Pellets MG24“ zu Recht. */
    const streng = istFahrzeugNah(bekannt, perId);
    /* Großes Thema aus einem Unterbegriff („Soleleitungen ZZ5“ → „Heizung ZZ5“): belegt ist es über den Unterbegriff. */
    if (!streng && titel !== roh && belegt(roh, [], text)) return { bezug: bekannt.id };
    return belegt(bekannt.titel, streng ? belegMerkmale(bekannt, perId) : bekannt.merkmale, text,
      /* Kfz-Vertrag: nur Police, Kennzeichen, FIN — der Versicherer versichert oft auch Gebäude (Befund N24/Helvetia). */
      streng ? (bekannt.art === 'vertrag' ? [] : kennzeichnendeWoerter(bekannt, perId)) : undefined) ? { bezug: bekannt.id } : null;
  }
  if (!belegt(titel, merkmal ? [merkmal] : [], text) && !(titel !== roh && belegt(roh, merkmal ? [merkmal] : [], text))) return null;
  /* Neuer Vertrag mit Nummer: die Nummer muss im Vorgang stehen, sonst bezeichnet der Schlüssel keinen belegten Vertrag. */
  if (p.art === 'vertrag' && text && vertragsNummern(merkmal ? [merkmal] : []).length && !nummerImText([merkmal], text)) return null;
  if (p.art === 'fahrzeug') return null;                   // Fahrzeuge nur aus dem Fuhrpark
  const id = bezugId(p.art, merkmal && p.art === 'vertrag' ? `${titel}-${merkmal}` : titel);
  if (perId.has(id)) return { bezug: id };
  return { bezug: id, neu: { id, art: p.art, titel, merkmale: merkmal && kern(merkmal).length >= 5 ? [merkmal] : [], quelle: 'auto', oberbezug: null } };
}

// ── Schreiben ───────────────────────────────────────────────────────────

export async function ladeBezuege(q: Abfrage = q0): Promise<Bezug[]> {
  const { rows } = await q(`SELECT id, art, titel, merkmale, quelle, oberbezug, daten FROM sek_bezuege WHERE status = 'aktiv'`);
  return rows as Bezug[];
}

/** Mieter (Vor- und Nachname, Firma) → Einheit, nur zum Abbilden; nie ausgegeben. */
export async function ladeMieter(q: Abfrage = q0): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  try {
    const { rows } = await q(`SELECT p.name obj, u.code, t.first_name, t.last_name, t.company_name
      FROM leases l JOIN units u ON u.id = l.unit_id JOIN properties p ON p.id = u.property_id
      JOIN lease_tenants lt ON lt.lease_id = l.id JOIN tenants t ON t.id = lt.tenant_id`);
    for (const r of rows) {
      const ziel = bezugId('einheit', `${r.obj}-${r.code}`);
      for (const n of [r.company_name, `${r.first_name ?? ''} ${r.last_name ?? ''}`.trim(), r.last_name]) {
        if (n && kern(n).length >= 4 && !/bickel/i.test(n)) m.set(kern(n), ziel);
      }
    }
  } catch { /* ohne Mietertabellen (Test) */ }
  return m;
}

/** Neue Themen der Automatik erst ab so vielen Vorgängen (Owner 07.12.2026). */
export const MIN_VORGAENGE_NEUES_THEMA = 2;

/**
 * Bezüge für Vorgänge erkennen und eintragen (nur hinzufügen, nie entfernen). Läuft im
 * Stundenlauf über alle Vorgänge — billig (keine KI), idempotent; vom Owner Entferntes bleibt weg.
 */
export async function bezuegeAbgleichen(opt: { quelle?: 'regel' | 'nachzug'; nur?: string[]; log?: (s: string) => void } = {}):
  Promise<{ vorgaenge: number; zuordnungen: number; neueBezuege: number }> {
  const bekannt = await ladeBezuege();
  const mieter = await ladeMieter();
  const vk = await ladeVertragsKontext(bekannt);
  const { rows: vs } = await query<{ daten: Vorgang }>(
    `SELECT daten FROM sek_vorgaenge${opt.nur ? ' WHERE id = ANY($1::text[])' : ''}`, opt.nur ? [opt.nur] : []);
  const ids = [...new Set(vs.flatMap((r) => r.daten.elemente ?? []))];
  const { rows: el } = await query<{ daten: ElementStand }>('SELECT daten FROM sek_elemente WHERE id = ANY($1::text[])', [ids]);
  const elemente = new Map(el.map((r) => [r.daten.kennung, r.daten]));
  let zuordnungen = 0;
  let neueBezuege = 0;
  const alleTreffer = vs.map(({ daten: v }) => ({ v, treffer: erkenne(v, (v.elemente ?? []).map((k) => elemente.get(k)).filter((e): e is ElementStand => !!e), bekannt, mieter, vk) }));
  /* Owner 07.12.2026: Ein neues Thema legt die Automatik erst an, wenn es mindestens zwei Vorgänge
     nennen — Einzelthemen wie „Bestellung … 6007412724“ sind Belegnummern, keine Themen. Der Abgleich
     läuft stündlich über alle Vorgänge, deshalb entsteht das Thema von selbst, sobald der zweite kommt.
     Bestehende Themen und alles, was der Owner zuordnet, sind davon nicht berührt. */
  const themaNennungen = new Map<string, Set<string>>();
  for (const { v, treffer } of alleTreffer) {
    for (const t of treffer) if (t.neu?.art === 'thema') (themaNennungen.get(t.neu.id) ?? themaNennungen.set(t.neu.id, new Set()).get(t.neu.id)!).add(v.kennung);
  }
  const themaReif = (id: string) => (themaNennungen.get(id)?.size ?? 0) >= MIN_VORGAENGE_NEUES_THEMA;
  for (const { v, treffer } of alleTreffer) {
    for (const t of treffer) {
      if (t.neu?.art === 'thema' && !bekannt.some((b) => b.id === t.neu!.id) && !themaReif(t.neu.id)) continue;
      if (t.neu) {
        const r = await query(`INSERT INTO sek_bezuege (id, art, titel, merkmale, quelle) VALUES ($1,$2,$3,$4,'auto') ON CONFLICT (id) DO NOTHING`,
          [t.neu.id, t.neu.art, t.neu.titel, t.neu.merkmale]);
        if (r.rowCount) { neueBezuege++; bekannt.push(t.neu); opt.log?.(`[sekretariat] neuer Bezug ${t.neu.id} (${t.grund})`); }
      }
      const z = await query(
        `INSERT INTO sek_vorgang_bezuege (vorgang, bezug, quelle, grund)
         SELECT $1, coalesce(b.ziel, b.id), $3, $4 FROM sek_bezuege b WHERE b.id = $2
         ON CONFLICT (vorgang, bezug) DO NOTHING`,
        [v.kennung, t.bezug, opt.quelle === 'nachzug' ? 'nachzug' : t.quelle, t.grund.slice(0, 200)]);
      zuordnungen += z.rowCount ?? 0;
    }
  }
  return { vorgaenge: vs.length, zuordnungen, neueBezuege };
}

// ── Owner-Handlungen ────────────────────────────────────────────────────

export class BezugFehler extends Error { constructor(public status: number, public code: string, m: string) { super(m); } }

async function ereignisBezug(c: { query: Abfrage }, vorgang: string, akteur: string, text: string, daten: unknown) {
  await c.query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten) VALUES ($1,'bezug','dashboard',$2,$3,$4::jsonb)`,
    [vorgang, akteur, text, JSON.stringify(daten)]);
}

/** Owner ordnet zu: vorhandenen Bezug (id) oder neuen (art + titel). */
export async function bezugZuordnen(vorgang: string, e: { bezug?: string; art?: string; titel?: string }, akteur: string) {
  let id = String(e.bezug ?? '').trim();
  const c = await getClient();
  try {
    await c.query('BEGIN');
    if (!id) {
      const art = e.art as BezugArt;
      const titel = String(e.titel ?? '').trim().slice(0, 80);
      if (!BEZUG_ARTEN.includes(art) || !titel) throw new BezugFehler(400, 'BEZUG_UNGUELTIG', 'Art und Titel nötig');
      if (art === 'objekt' || art === 'einheit' || art === 'fahrzeug') throw new BezugFehler(400, 'NUR_STAMMDATEN', `${BEZUG_ART_TEXT[art]} nur aus den Stammdaten wählen`);
      id = bezugId(art, titel);
      await c.query(`INSERT INTO sek_bezuege (id, art, titel, quelle) VALUES ($1,$2,$3,'owner') ON CONFLICT (id) DO NOTHING`, [id, art, titel]);
    }
    const { rows } = await c.query(`SELECT coalesce(ziel, id) id, titel FROM sek_bezuege WHERE id = $1`, [id]);
    if (!rows[0]) throw new BezugFehler(404, 'BEZUG_UNBEKANNT', 'Bezug unbekannt');
    const { rows: vr } = await c.query(`SELECT id FROM sek_vorgaenge WHERE id = $1 OR kurz = $1 OR daten->'kurzFrueher' ? $1 ORDER BY (id = $1 OR kurz = $1) DESC LIMIT 1`, [vorgang]);
    if (!vr[0]) throw new BezugFehler(404, 'VORGANG_UNBEKANNT', 'Vorgang unbekannt');
    await c.query(`INSERT INTO sek_vorgang_bezuege (vorgang, bezug, quelle, grund) VALUES ($1,$2,'owner','Owner')
                   ON CONFLICT (vorgang, bezug) DO UPDATE SET entfernt_at = NULL, quelle = 'owner', grund = 'Owner'`, [vr[0].id, rows[0].id]);
    await ereignisBezug(c as any, vr[0].id, akteur, `Bezug zugeordnet: ${rows[0].titel}`, { bezug: rows[0].id, aktion: 'zuordnen' });
    await c.query('COMMIT');
    return { ok: true, bezug: rows[0].id };
  } catch (err) { await c.query('ROLLBACK').catch(() => {}); throw err; } finally { c.release(); }
}

/** Owner entfernt eine Zuordnung — bleibt als Zeile, damit die Automatik sie nicht wieder setzt. */
export async function bezugEntfernen(vorgang: string, bezug: string, akteur: string) {
  const c = await getClient();
  try {
    await c.query('BEGIN');
    const { rows: vr } = await c.query(`SELECT id FROM sek_vorgaenge WHERE id = $1 OR kurz = $1 OR daten->'kurzFrueher' ? $1 ORDER BY (id = $1 OR kurz = $1) DESC LIMIT 1`, [vorgang]);
    if (!vr[0]) throw new BezugFehler(404, 'VORGANG_UNBEKANNT', 'Vorgang unbekannt');
    const r = await c.query(`UPDATE sek_vorgang_bezuege SET entfernt_at = now() WHERE vorgang = $1 AND bezug = $2 AND entfernt_at IS NULL`, [vr[0].id, bezug]);
    if (!r.rowCount) throw new BezugFehler(404, 'ZUORDNUNG_UNBEKANNT', 'Zuordnung besteht nicht');
    await ereignisBezug(c as any, vr[0].id, akteur, `Bezug entfernt: ${bezug}`, { bezug, aktion: 'entfernen' });
    await c.query('COMMIT');
    return { ok: true };
  } catch (err) { await c.query('ROLLBACK').catch(() => {}); throw err; } finally { c.release(); }
}

export async function bezugUmbenennen(id: string, titel: string) {
  const t = String(titel ?? '').trim().slice(0, 80);
  if (!t) throw new BezugFehler(400, 'TITEL_FEHLT', 'Titel fehlt');
  const r = await query(`UPDATE sek_bezuege SET titel = $2, quelle = CASE WHEN quelle = 'stamm' THEN 'stamm' ELSE 'owner' END, updated_at = now()
                          WHERE id = $1 AND status = 'aktiv'`, [id, t]);
  if (!r.rowCount) throw new BezugFehler(404, 'BEZUG_UNBEKANNT', 'Bezug unbekannt');
  return { ok: true };
}

/** Zusammenführen: alle Zuordnungen und Merkmale gehen auf das Ziel; der alte Bezug verweist darauf. */
export async function bezugZusammenfuehren(id: string, ziel: string) {
  if (id === ziel) throw new BezugFehler(400, 'GLEICH', 'Bezug und Ziel sind gleich');
  const c = await getClient();
  try {
    await c.query('BEGIN');
    const { rows } = await c.query(`SELECT id, art, quelle, merkmale FROM sek_bezuege WHERE id = ANY($1::text[]) AND status = 'aktiv' FOR UPDATE`, [[id, ziel]]);
    const alt = rows.find((r: any) => r.id === id);
    if (!alt || !rows.find((r: any) => r.id === ziel)) throw new BezugFehler(404, 'BEZUG_UNBEKANNT', 'Bezug oder Ziel unbekannt');
    if (alt.quelle === 'stamm') throw new BezugFehler(409, 'STAMMDATEN', 'Bezüge aus den Stammdaten werden dort gepflegt');
    await c.query(`INSERT INTO sek_vorgang_bezuege (vorgang, bezug, quelle, grund, erstellt_at, entfernt_at)
                   SELECT vorgang, $2, quelle, grund, erstellt_at, entfernt_at FROM sek_vorgang_bezuege WHERE bezug = $1
                   ON CONFLICT (vorgang, bezug) DO NOTHING`, [id, ziel]);
    await c.query(`UPDATE sek_vorgang_bezuege SET entfernt_at = coalesce(entfernt_at, now()), grund = 'zusammengeführt → ' || $2 WHERE bezug = $1`, [id, ziel]);
    await c.query(`UPDATE sek_bezuege SET merkmale = coalesce((SELECT array_agg(DISTINCT m) FROM unnest(merkmale || $2::text[]) m), '{}'), updated_at = now() WHERE id = $1`, [ziel, alt.merkmale]);
    await c.query(`UPDATE sek_bezuege SET status = 'zusammengefuehrt', ziel = $2, updated_at = now() WHERE id = $1`, [id, ziel]);
    await c.query(`UPDATE sek_bezuege SET ziel = $2 WHERE ziel = $1`, [id, ziel]);
    await c.query('COMMIT');
    return { ok: true };
  } catch (err) { await c.query('ROLLBACK').catch(() => {}); throw err; } finally { c.release(); }
}

// ── Lesen ───────────────────────────────────────────────────────────────

/** Bezüge eines Vorgangs (für die Detailansicht und den Auftrag). */
export async function bezuegeVon(vorgang: string): Promise<Array<{ id: string; art: BezugArt; titel: string; quelle: string; grund: string | null }>> {
  const { rows } = await query(
    `SELECT b.id, b.art, b.titel, vb.quelle, vb.grund FROM sek_vorgang_bezuege vb JOIN sek_bezuege b ON b.id = vb.bezug
      WHERE vb.vorgang = $1 AND vb.entfernt_at IS NULL ORDER BY array_position(ARRAY['objekt','einheit','fahrzeug','vertrag','firma','person','thema'], b.art), b.titel`,
    [vorgang]);
  return rows as any;
}

/** Alle Bezüge mit Anzahl Vorgänge und letzter Bewegung (Übersicht „Akten“). */
export async function bezugListe(suche?: string) {
  const s = suche?.trim() ? `%${suche.trim().toLowerCase()}%` : null;
  const { rows } = await query(
    `SELECT b.id, b.art, b.titel, b.quelle, b.oberbezug, count(vb.vorgang)::int AS anzahl,
            max((v.daten->>'aktualisiert'))::text AS letzte
       FROM sek_bezuege b
       LEFT JOIN sek_vorgang_bezuege vb ON vb.bezug = b.id AND vb.entfernt_at IS NULL
       LEFT JOIN sek_vorgaenge v ON v.id = vb.vorgang
      WHERE b.status = 'aktiv' AND ($1::text IS NULL OR lower(b.titel) LIKE $1 OR b.id LIKE $1)
      GROUP BY b.id
      HAVING b.quelle <> 'auto' OR count(vb.vorgang) > 0          -- automatisch angelegt, aber nicht (mehr) belegt: ausblenden
      ORDER BY array_position(ARRAY['objekt','einheit','fahrzeug','vertrag','firma','person','thema'], b.art), b.titel`,
    [s]);
  return rows;
}

/**
 * Genannte Bezüge (KI-Nachzug für den Bestand) einem Vorgang zuordnen; unbekannte anlegen.
 * Wie `bezuegeAbgleichen`: nur hinzufügen, vom Owner Entferntes bleibt weg.
 */
export async function vorschlaegeEintragen(kennung: string, vorschlaege: BezugVorschlag[], quelle: 'ki' | 'nachzug',
  bekannt: Bezug[], mieter: Map<string, string>, text = '', vk?: VertragsKontext): Promise<{ zuordnungen: number; neu: string[] }> {
  const perId = new Map(bekannt.map((b) => [b.id, b]));
  const perKern = new Map<string, string>();
  for (const b of bekannt) {
    perKern.set(`${b.art}|${kern(b.titel)}`, b.id);
    for (const m of b.merkmale) perKern.set(`*|${kern(m)}`, b.id);
  }
  let zuordnungen = 0;
  const neu: string[] = [];
  for (const p of vorschlaege) {
    const r = vorschlagAufloesen(p, perId, perKern, mieter, text, vk);
    if (!r) continue;
    /* Einzelvorgang: hier entsteht kein neues Thema (Regel „ab zwei Vorgängen“ prüft der Stundenabgleich). */
    if (r.neu?.art === 'thema') continue;
    if (r.neu) {
      const ins = await query(`INSERT INTO sek_bezuege (id, art, titel, merkmale, quelle) VALUES ($1,$2,$3,$4,'auto') ON CONFLICT (id) DO NOTHING`,
        [r.neu.id, r.neu.art, r.neu.titel, r.neu.merkmale]);
      if (ins.rowCount) { neu.push(r.neu.id); bekannt.push(r.neu); perId.set(r.neu.id, r.neu); perKern.set(`${r.neu.art}|${kern(r.neu.titel)}`, r.neu.id); }
    }
    const z = await query(
      `INSERT INTO sek_vorgang_bezuege (vorgang, bezug, quelle, grund)
       SELECT $1, coalesce(b.ziel, b.id), $3, $4 FROM sek_bezuege b WHERE b.id = $2 ON CONFLICT (vorgang, bezug) DO NOTHING`,
      [kennung, r.bezug, quelle, `KI: ${String(p.titel).slice(0, 120)}`]);
    zuordnungen += z.rowCount ?? 0;
  }
  return { zuordnungen, neu };
}
