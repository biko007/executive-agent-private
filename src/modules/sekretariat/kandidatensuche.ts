/**
 * sekretariat/kandidatensuche — Hybridsuche nach passenden Akten über ALLE zulässigen Vorgänge (KI-first, Owner-Freigabe
 * 17.12.2026 15:43, Punkt 5).
 *
 * Anlass: Die KI sah nur die jüngsten 120 Vorgänge (Z13); ältere, ruhende und erledigte Akten wurden zu Doppeln
 * (Panel-Vorlage: 21 Doppel, 10 Verwechslungen im Prüfsatz; N24-Stromliefervertrag). Jetzt bekommt die KI zusätzlich
 * 8–15 begründete Kandidaten aus allen Vorgängen — offen, wartend, ruhend, erledigt, auch die im selben Lauf neu
 * angelegten — mit dem Grund des Treffers. Die Entscheidung bestehend/neu/unklar trifft die KI.
 *
 * Zwei Wege, kombiniert:
 *   1. Volltext: Trigramm-Ähnlichkeit (wie pg_trgm, hier im Prozess über den Speicherstand) und gemeinsame Nummern,
 *      Absender-Domain, Objekt.
 *   2. Vektor: bge-m3 über den vorhandenen Einbettungsdienst von Hans Dampf (hans-dampf/einbettung.ts). Vorgangs-
 *      Vektoren werden in `kandidaten-vektoren.json` im Zustand zwischengespeichert (Schlüssel: Kennung + Texthash).
 *      Ist der Dienst nicht erreichbar, läuft die Suche ohne Vektor weiter (Log).
 * Exakte Treffer (gleiche Nummer) sind immer dabei. Familienpost (GMX) sucht nur in Familienvorgängen, andere Post nie
 * in Familienvorgängen (Mandantengrenze, Gutachten §11).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export interface SuchVorgang {
  kennung: string; kurz?: string | null; titel: string; objekt?: string | null; mandant?: string; status: string;
  kurzfassung?: string | null; naechsterSchritt?: string; elemente: string[]; aktualisiert?: string;
  warten?: { worauf?: string; termin?: string } | null; ruhen?: { bedingung?: string; wiedervorlage?: string } | null;
  zusammengefuehrtIn?: string | null;
}
export interface SuchElement { vorgang?: string | null; titel?: string | null; von?: string | null; datum?: string | null; bewertung?: { fakten?: { nummern?: string[] } } | null }
export interface SuchPost { typ: string; quelle: string; titel: string; von?: string | null; text?: string | null; nummern?: string[]; familie?: boolean }

export interface Kandidat { kennung: string; wert: number; gruende: string[]; zeile: string }

/** Höchstzahl der Kandidaten für die KI (Owner-Vorgabe: etwa 8–15). */
export const KANDIDATEN_MAX = 15;
/** Ohne einen dieser Mindestwerte ist ein Vorgang kein Kandidat (sonst stünde jede Akte in der Liste). */
const TRIGRAMM_MIN = 0.12;
const VEKTOR_MIN = 0.55;

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9äöüß ]+/g, ' ').replace(/\s+/g, ' ').trim();
/** Trigramme wie pg_trgm: je Wort mit zwei führenden und einem folgenden Leerzeichen. */
export function trigramme(s: string): Set<string> {
  const raus = new Set<string>();
  for (const w of norm(s).split(' ').filter((x) => x.length >= 2)) {
    const p = `  ${w} `;
    for (let i = 0; i + 3 <= p.length; i++) raus.add(p.slice(i, i + 3));
  }
  return raus;
}
/** Ähnlichkeit wie pg_trgm `similarity`: gemeinsame / alle Trigramme. */
export function aehnlichkeit(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let gemein = 0;
  for (const t of a) if (b.has(t)) gemein++;
  return gemein / (a.size + b.size - gemein);
}
/** Wie viel von `anfrage` steckt im Vorgang (pg_trgm `word_similarity`-artig) — lange Akten werden nicht bestraft. */
function abdeckung(anfrage: Set<string>, ziel: Set<string>): number {
  if (!anfrage.size) return 0;
  let gemein = 0;
  for (const t of anfrage) if (ziel.has(t)) gemein++;
  return gemein / anfrage.size;
}

const DATEIENDUNG = /\.(pdf|jpe?g|png|heic|docx?|xlsx?|eml|msg|txt|md|json|zip)\b/gi;
const NUMMER = /\b[A-Z]{0,4}[-_/]?\d[\dA-Z\-_/.]{4,}\b/gi;
/** Nummern ≥ 6 Zeichen mit ≥ 5 Ziffern, kein Datum — wie nummern.ts kandidatenNachNummer. */
export function nummernAus(t: string): string[] {
  /* Dateinamen („2026-11-03_D4_Maurer_26115558.pdf“): zusätzlich an „_“ getrennt, sonst verschmilzt die Nummer mit dem Rest. */
  const roh = [...(t.match(NUMMER) ?? []), ...(t.includes('_') ? t.replace(/_/g, ' ').replace(DATEIENDUNG, ' ').match(NUMMER) ?? [] : [])];
  return [...new Set(roh.map((n) => n.toUpperCase().replace(/[.\-_/]+$/, ''))
    .filter((n) => n.length >= 6 && (n.match(/\d/g) ?? []).length >= 5 && !/^(19|20)\d{2}[-./]?\d{2}[-./]?\d{2}([-_ ]?[A-Z]{1,4})?$/.test(n)))];
}
/** Vergleichsform ohne Bezeichnung und Trennzeichen (25.12.2026: gespeichert „RE 26115558“, in der Post „26115558“). */
export const nummerKern = (n: string) => String(n ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^RE(?=\d)/, '');
/** Eine gespeicherte Nummer mit Bezeichnung („coeo Aktenzeichen 3176029474“) → ihre Nummernteile in Vergleichsform. */
export const nummernNorm = (n: string): string[] => { const teile = nummernAus(String(n ?? '')).map(nummerKern); return teile.length ? teile : [nummerKern(n)].filter((x) => x.length >= 6); };
const ALLERWELT = /@(gmail|googlemail|yahoo|gmx|web|t-online|outlook|hotmail|icloud|me|live|aol|freenet|posteo|mail)\.[a-z.]+$/i;
const domainVon = (von?: string | null) => {
  const a = String(von ?? '').toLowerCase().trim();
  if (!a.includes('@')) return null;
  return ALLERWELT.test(a) ? a : a.split('@')[1].split('.').slice(-2).join('.');
};

/** Suchtext eines Vorgangs: Kurzname, Titel, Objekt, Kurzfassung, Warte-/Ruhebedingung, letzte 8 Elementtitel. */
export function vorgangsText(v: SuchVorgang, el: Record<string, SuchElement | undefined>): string {
  const titel = v.elemente.slice(-8).map((k) => el[k]?.titel ?? '').filter(Boolean).join(' · ');
  return [v.kurz ?? '', v.titel, v.objekt ?? '', v.kurzfassung ?? '', v.warten?.worauf ?? '', v.ruhen?.bedingung ?? '', titel].join(' | ').slice(0, 1500);
}

export function postText(p: SuchPost): string {
  return `${p.titel}\n${String(p.text ?? '').slice(0, 1500)}`;
}

/** Zeile für die KI: Kennung | Kurz | Titel | Objekt | Status (Wartegrund) | Grund. */
function zeile(v: SuchVorgang, gruende: string[]): string {
  const st = v.status === 'wartet' && v.warten?.worauf ? `wartet auf: ${v.warten.worauf.slice(0, 80)}`
    : v.status === 'ruhend' && v.ruhen?.bedingung ? `ruhend bis Bedingung: ${v.ruhen.bedingung.slice(0, 80)}` : v.status;
  return `${v.kennung} | ${v.kurz ?? '–'} | ${v.titel} | ${v.objekt ?? (v.mandant ? `Mandant ${v.mandant}` : '–')} | ${st} | ${gruende.join(', ')}`;
}

/**
 * Was ein Kandidat schon enthält (Restfehler-Klassen 25.12.2026): Anzahl, Zeitraum und die drei Elemente, deren Titel der
 * neuen Post am ähnlichsten sind. Titel und Kurzbezeichnung sagen oft nicht, dass ein Vorgang eine laufende Reihe trägt
 * (Monatsrechnungen, Gutschriften, Reisebelege, Terminserien, Portalmitteilungen); die Elemente zeigen es. Die Post selbst
 * zählt nicht mit (Regression: sie liegt dort schon).
 */
export function vorgangsInhalt(v: { elemente: string[] } | undefined, elemente: Record<string, SuchElement | undefined>, post: { kennung?: string; titel: string }): string {
  if (!v) return '';
  const els = v.elemente.filter((k) => k !== post.kennung).map((k) => elemente[k]).filter((e): e is SuchElement => !!e);
  if (!els.length) return 'enthält sonst nichts';
  const daten = els.map((e) => String(e.datum ?? '').slice(0, 10)).filter(Boolean).sort();
  const pt = trigramme(post.titel);
  const top = els.map((e) => ({ t: String(e.titel ?? '').slice(0, 60), d: String(e.datum ?? '').slice(0, 10), w: aehnlichkeit(pt, trigramme(String(e.titel ?? ''))) }))
    .sort((a, b) => b.w - a.w || b.d.localeCompare(a.d)).slice(0, 3);
  return `enthält ${els.length} ${els.length === 1 ? 'Element' : 'Elemente'}${daten.length ? ` (${daten[0]} bis ${daten[daten.length - 1]})` : ''}, am ähnlichsten: ${top.map((x) => `„${x.t}“ (${x.d})`).join('; ')}`;
}

export type Vektorisierer = (texte: string[]) => Promise<number[][] | null>;

/** Zwischenspeicher der Vorgangsvektoren je Kennung + Texthash (Datei im Zustand). */
export class VektorSpeicher {
  private daten: Record<string, { h: string; v: number[] }> = {};
  private geaendert = false;
  constructor(private datei: string | null) {
    if (datei && fs.existsSync(datei)) { try { this.daten = JSON.parse(fs.readFileSync(datei, 'utf-8')); } catch { this.daten = {}; } }
  }
  hole(k: string, h: string): number[] | null { const x = this.daten[k]; return x && x.h === h ? x.v : null; }
  setze(k: string, h: string, v: number[]) { this.daten[k] = { h, v: v.map((x) => Math.round(x * 1e5) / 1e5) }; this.geaendert = true; }
  sichern() {
    if (!this.datei || !this.geaendert) return;
    fs.mkdirSync(path.dirname(this.datei), { recursive: true });
    fs.writeFileSync(this.datei, JSON.stringify(this.daten));
    this.geaendert = false;
  }
}
export const vektorDatei = (zustand: string) => path.join(zustand, 'kandidaten-vektoren.json');

const cos = (a: number[], b: number[]) => {
  let s = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { s += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? s / Math.sqrt(na * nb) : 0;
};

/**
 * Kandidaten für eine Post. `ausschliessen`: Kennungen, die die KI schon in anderen Blöcken sieht (werden nicht doppelt
 * gelistet, zählen aber als Treffer nicht weg). Liefert höchstens `max` Kandidaten, bestbewertete zuerst.
 */
export async function sucheKandidaten(p: SuchPost, vorgaenge: SuchVorgang[], elemente: Record<string, SuchElement | undefined>,
  o: { vektor?: Vektorisierer | null; speicher?: VektorSpeicher; max?: number; log?: (m: string) => void } = {}): Promise<Kandidat[]> {
  const familie = p.familie ?? p.quelle === 'gmx';
  /* Zusammengeführte Zwillinge sind keine Kandidaten mehr (sonst sieht die KI dieselbe Sache zweimal, Restfehler 25.12.2026). */
  const zulaessig = vorgaenge.filter((v) => v.status !== 'abgelegt' && !v.zusammengefuehrtIn && (familie ? v.mandant === 'familie' : v.mandant !== 'familie'));
  const anfrageT = trigramme(postText(p));
  const titelT = trigramme(p.titel);
  const nummern = new Set([...(p.nummern ?? []).flatMap(nummernNorm), ...nummernAus(`${p.titel}\n${p.text ?? ''}`).map(nummerKern)]);
  const domain = domainVon(p.von);
  const texte = new Map(zulaessig.map((v) => [v.kennung, vorgangsText(v, elemente)] as const));

  /* Vektor: Anfrage und fehlende Vorgangsvektoren in einem Stapel. */
  const vek = new Map<string, number>();
  if (o.vektor) {
    try {
      const fehlend = zulaessig.filter((v) => !o.speicher?.hole(v.kennung, hash(texte.get(v.kennung)!)));
      const stapel = [postText(p), ...fehlend.map((v) => texte.get(v.kennung)!)];
      const r = await o.vektor(stapel);
      if (r) {
        fehlend.forEach((v, i) => o.speicher?.setze(v.kennung, hash(texte.get(v.kennung)!), r[i + 1]));
        o.speicher?.sichern();
        for (const v of zulaessig) {
          const vv = o.speicher?.hole(v.kennung, hash(texte.get(v.kennung)!)) ?? (fehlend.includes(v) ? r[fehlend.indexOf(v) + 1] : null);
          if (vv) vek.set(v.kennung, cos(r[0], vv));
        }
      }
    } catch (x: any) { o.log?.(`[sekretariat] Kandidatensuche ohne Vektor: ${String(x?.message ?? x).slice(0, 100)}`); }
  }

  const raus: Kandidat[] = [];
  for (const v of zulaessig) {
    const gruende: string[] = [];
    let wert = 0;
    const els = v.elemente.map((k) => elemente[k]).filter(Boolean) as SuchElement[];
    const vNummern = new Set(els.flatMap((x) => [...(x.bewertung?.fakten?.nummern ?? []).flatMap(nummernNorm), ...nummernAus(x.titel ?? '').map(nummerKern)]));
    const gleich = [...nummern].filter((n) => vNummern.has(n));
    if (gleich.length) { wert += 2; gruende.push(`gleiche Nummer ${gleich[0]}`); }
    if (domain && els.some((x) => domainVon(x.von) === domain)) { wert += 0.25; gruende.push(`gleicher Absender ${domain}`); }
    const vt = trigramme(texte.get(v.kennung)!);
    const tri = Math.max(aehnlichkeit(titelT, trigramme(`${v.kurz ?? ''} ${v.titel}`)), abdeckung(titelT, vt) * 0.6, aehnlichkeit(anfrageT, vt));
    if (tri >= TRIGRAMM_MIN) { wert += tri; gruende.push(`Text ähnlich ${tri.toFixed(2)}`); }
    const ve = vek.get(v.kennung) ?? 0;
    if (ve >= VEKTOR_MIN) { wert += (ve - VEKTOR_MIN) * 2; gruende.push(`Bedeutung ähnlich ${ve.toFixed(2)}`); }
    if (!gruende.length || (gruende.length === 1 && gruende[0].startsWith('gleicher Absender'))) continue;
    raus.push({ kennung: v.kennung, wert, gruende, zeile: zeile(v, gruende) });
  }
  raus.sort((a, b) => b.wert - a.wert);
  /* Exakte Nummerntreffer immer, auch über die Höchstzahl hinaus. */
  const max = o.max ?? KANDIDATEN_MAX;
  return [...raus.slice(0, max), ...raus.slice(max).filter((k) => k.gruende.some((g) => g.startsWith('gleiche Nummer')))];
}

const hash = (t: string) => crypto.createHash('sha1').update(t).digest('hex').slice(0, 12);
