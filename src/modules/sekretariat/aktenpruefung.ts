/**
 * sekretariat/aktenpruefung — tägliche Prüfung aller offenen Vorgänge (Owner 09.12.2026).
 *
 * Anlass: Der Owner fand Fehler einzeln (Maurer doppelt, Telekom-Objekt, „MG24 Wartung … WHG W2 Lazic“ —
 * der Titel stammte aus der ersten Mail, die nur den Zutritt zu einer Wohnung regelte, und wurde nie
 * mehr geprüft, obwohl der Vorgang die Wartung aller Fenster MG24 ist). Die Prüfung sucht Fehlerklassen:
 *
 *   doppel   — zwei offene Vorgänge mit derselben Rechnungsnummer, oder gleicher Betrag (≥ 20 €) vom selben
 *              Absender binnen 10 Tagen (Monatsabos liegen weiter auseinander);
 *   objekt   — Objektkürzel im Titel ≠ Objektfeld;
 *   schritt  — nächster Schritt widerspricht einer Tatsache am Vorgang (gebucht, bezahlt, im Kalender);
 *   liegt    — offen, Frist seit über 7 Tagen vorbei und seit 14 Tagen nichts passiert;
 *   titel    — KI (stärkeres Modell) liest alle Belege des Vorgangs: Beschreibt der Titel die Sache des
 *              ganzen Vorgangs (falsch / zu eng)? Nur bei Vorgängen mit neuen Belegen seit der letzten Prüfung.
 *   fremd    — dieselbe KI: Belege, die sachlich nicht in den Vorgang gehören (nur gemeldet, nie verschoben).
 *   frist    — „Frist laut Akte“ ist kein Owner-Handlungstermin (fristart.ts, Owner 22.12.2026 13:13 „Zuviel Alarm“):
 *              Termin eines Dritten (Wartungsbeginn einer Firma, Anreise/Abreise, Zahlungseingang eines Kunden) oder ein
 *              Nachfass-Datum eines abgelaufenen Wartens, das ein neues Warten überholt hat. Selbst korrigiert.
 *
 * Selbst korrigiert werden der Titel (nur bei gleichem Objektkürzel; alter Titel steht im Vermerk) und ein
 * überholter nächster Schritt (über `neuerSchritt`, wie die Rückkanäle). Alles andere ist ein Befund: Vermerk am Vorgang (je Befund einmal) und Liste im Report.
 */
import { query } from '../../shared/db/index.js';
import { aendereVorgang, schreibeAbbild } from './speicher.js';
import { jsonAus, rechnungsnummerAus } from './belegautomatik.js';
import { ohneZugangsdaten, type KiClient } from './ki.js';
import { anwenden, neuerSchritt, schrittNachBuchungOhneKi, tatsachenVon } from './zahlungsabgleich.js';
import type { Vorgang } from './lauf.js';
import { bewegungenOhneVorgang } from './bewegungen.js';
import { ownerDaten, vorgangsFrist, type ElementStand } from './lauf.js';
import { fristArt } from './fristart.js';
import { ladeBezuege, ladeVertragsKontext, nummerImText, vertragsNummern } from './bezug.js';

export type Regel = 'doppel' | 'objekt' | 'schritt' | 'liegt' | 'titel' | 'fremd' | 'zahlung' | 'familie' | 'frist';
export interface Befund { vorgang: string; kurz: string | null; titel: string; regel: Regel; text: string; korrigiert: boolean }

/** Was die Prüfung von einem Beleg braucht. */
export interface BelegKurz { kennung: string; typ: string; titel: string; von: string; datum: string; nummern: string[]; betraege: number[]; erwartet: string }

const TAG = 86_400_000;
const OFFEN = ['offen', 'wartet', 'freigegeben'];
const domain = (von: string) => (von.match(/@([^>\s]+)/)?.[1] ?? von).toLowerCase().split('.').slice(-2).join('.');
const tage = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / TAG;
const KUERZEL = /^([A-Z]{1,4}\d{1,3})\b/;

/** doppel: je Paar ein Befund am jüngeren Vorgang. */
export function doppelte(vorgaenge: Vorgang[], belege: Map<string, BelegKurz[]>): Befund[] {
  const raus: Befund[] = [];
  const offen = vorgaenge.filter((v) => OFFEN.includes(v.status));
  const gesehen = new Set<string>();
  for (let i = 0; i < offen.length; i++) {
    for (let j = i + 1; j < offen.length; j++) {
      const [a, b] = [offen[i], offen[j]].sort((x, y) => x.erstellt.localeCompare(y.erstellt));
      const ba = belege.get(a.kennung) ?? [], bb = belege.get(b.kennung) ?? [];
      let grund = '';
      const nrA = new Set(ba.map((x) => rechnungsnummerAus(x.nummern, x.titel)).filter(Boolean));
      const nr = bb.map((x) => rechnungsnummerAus(x.nummern, x.titel)).find((n) => n && nrA.has(n));
      if (nr) grund = `gleiche Rechnungsnummer ${nr}`;
      if (!grund) {
        /* Dieselbe Datei in zwei Vorgängen (Dokumente tragen statt Absender einen Ordner). */
        const datei = ba.find((x) => x.typ === 'dokument' && bb.some((y) => y.typ === 'dokument' && y.titel === x.titel));
        if (datei) grund = `dieselbe Datei „${datei.titel.slice(0, 80)}“ in beiden Vorgängen`;
      }
      if (!grund) {
        for (const x of ba) for (const y of bb) {
          /* Betrag nur bei Mails vom selben Absender: Sammelordner (NK-Versand) enthalten gleiche Beträge zu Recht. */
          if (grund || !x.von.includes('@') || !y.von.includes('@') || domain(x.von) !== domain(y.von) || tage(x.datum, y.datum) > 10) continue;
          const betrag = x.betraege.find((s) => s >= 20 && y.betraege.some((t) => Math.round(t * 100) === Math.round(s * 100)));
          if (betrag) grund = `gleicher Betrag ${betrag.toFixed(2).replace('.', ',')} € von ${domain(x.von)} (${x.datum.slice(0, 10)} / ${y.datum.slice(0, 10)})`;
        }
      }
      const schluessel = `${a.kennung}|${b.kennung}`;
      if (grund && !gesehen.has(schluessel)) {
        gesehen.add(schluessel);
        raus.push({ vorgang: b.kennung, kurz: b.kurz ?? null, titel: b.titel, regel: 'doppel', korrigiert: false,
          text: `Möglicher Doppelvorgang zu ${a.kurz ?? a.kennung} („${a.titel}“): ${grund}` });
      }
    }
  }
  return raus;
}

/**
 * objekt: Kürzel am Titelanfang widerspricht dem Objektfeld — oder (Owner 14.12.2026 „a und b“, Punkt b4) dem
 * Objektbezug: Hat der Vorgang Objektbezüge und nennen Feld oder Titelanfang ein anderes Objekt, ist eins falsch.
 * `objekte` = alle Objektnamen (für Titel wie „abc-raum …“, die das Kürzelmuster nicht trifft).
 */
export function objektWiderspruch(v: Vorgang, objektBezuege: string[] = [], objekte: string[] = []): Befund | null {
  const befund = (text: string): Befund => ({ vorgang: v.kennung, kurz: v.kurz ?? null, titel: v.titel, regel: 'objekt', korrigiert: false, text });
  const klein = v.titel.toLowerCase();
  const imTitel = v.titel.match(KUERZEL)?.[1]
    ?? objekte.find((o) => klein.startsWith(o.toLowerCase() + ' ') || klein === o.toLowerCase()) ?? null;
  if (objektBezuege.length) {
    if (v.objekt && !objektBezuege.includes(v.objekt)) return befund(`Objektfeld ist ${v.objekt}, Objektbezug ${objektBezuege.join(', ')}`);
    if (imTitel && !objektBezuege.includes(imTitel)) return befund(`Titel nennt ${imTitel}, Objektbezug ${objektBezuege.join(', ')}`);
  }
  if (!imTitel || !v.objekt || imTitel === v.objekt) return null;
  return befund(`Titel nennt ${imTitel}, Objektfeld ist ${v.objekt}`);
}

/**
 * Zählt ein Vertrag für „derselbe Vertrag“? Nur mit Nummer, und nur wenn sie im Vorgang steht (Titel, Kurzbezeichnung,
 * Belegtitel, Absender, Nummern der Belege); Kundennummern und Kennzeichen zählen nicht. Owner-Auftrag 27.12.2026 (sekretariat-nachtpruefung-aktenpruefung): Ein
 * Vertragsschlüssel bezeichnet einen Vertrag; eine Zuordnung über den Titel allein oder eine, die nach dem Umhängen eines
 * Belegs stehen blieb, ist kein Beleg für ein Doppel. Rein, getestet.
 */
export function vertragBelegt(v: Pick<Vorgang, 'titel' | 'kurz'> | undefined, belege: BelegKurz[], merkmale: string[]): boolean {
  /* Eine Kundennummer bezeichnet den Kunden, nicht einen Vertrag: Ein Handwerker führt den Owner unter einer Nummer für
     mehrere Objekte (Befund Maurer „Kunden-Nr. 1048138“ an N24 und MG24). Sie belegt kein Doppel. */
  const nummern = vertragsNummern(merkmale).filter((m) => !/kunde|kd\.?-?\s*nr/i.test(m));
  if (!v || !nummern.length) return false;
  const text = [v.titel, v.kurz ?? '', ...belege.flatMap((b) => [b.titel, b.von, ...b.nummern])].join('\n');
  return nummerImText(nummern, text);
}

/**
 * doppel gegen erledigte (Owner 14.12.2026 „a und b“, Punkt a4): Ein offener Vorgang mit derselben Rechnungsnummer
 * wie ein erledigter, oder mit demselben Vertrag, aber anderem Objekt, ist wahrscheinlich derselbe Vorgang
 * (Befund Telekom: November-Rechnung als Mail in „ZZ5 …“ und als PDF in „abc-raum …“). Nur Befund, nie zusammenführen.
 */
export function doppelteGegenErledigt(offen: Vorgang[], erledigt: Vorgang[], belege: Map<string, BelegKurz[]>,
  vertraegeVon: Map<string, Set<string>> = new Map()): Befund[] {
  const raus: Befund[] = [];
  for (const a of offen) {
    const nrA = new Set((belege.get(a.kennung) ?? []).map((x) => rechnungsnummerAus(x.nummern, x.titel)).filter(Boolean));
    const vtA = vertraegeVon.get(a.kennung) ?? new Set<string>();
    for (const e of erledigt) {
      if (e.kennung === a.kennung) continue;
      let grund = '';
      const nr = (belege.get(e.kennung) ?? []).map((x) => rechnungsnummerAus(x.nummern, x.titel)).find((n) => n && nrA.has(n));
      if (nr) grund = `gleiche Rechnungsnummer ${nr}`;
      if (!grund && (a.objekt ?? null) !== (e.objekt ?? null)) {
        const gemeinsam = [...(vertraegeVon.get(e.kennung) ?? [])].find((b) => vtA.has(b));
        if (gemeinsam) grund = `derselbe Vertrag (${gemeinsam.replace(/^vertrag:/, '')}), aber Objekt ${a.objekt ?? 'leer'} statt ${e.objekt ?? 'leer'}`;
      }
      if (grund) raus.push({ vorgang: a.kennung, kurz: a.kurz ?? null, titel: a.titel, regel: 'doppel', korrigiert: false,
        text: `Zusammenführen prüfen mit erledigtem ${e.kurz ?? e.kennung} („${e.titel}“): ${grund}` });
    }
  }
  return raus;
}

const BUCHEN = /\b(buchen|ablegen|verbuchen)\b/i;
const GEBUCHT = /gebucht|verbucht|abgelegt\b/i;
const ZAHLEN = /überweis|ueberweis|zahlung (an|veranlass|freigeben|anweisen)|zahlung anweisen|begleichen/i;
const BEZAHLT = /bezahlt|gezahlt|zahlung gesehen|abgebucht|überwiesen/i;
const KALENDER = /(im|in den) kalender (eintragen|anlegen)|termin (eintragen|anlegen)/i;

/** schritt: nächster Schritt verlangt, was laut Tatsache schon geschehen ist. */
export function schrittWiderspruch(v: Vorgang): Befund[] {
  const s = `${v.naechsterSchritt ?? ''} ${v.kurzfassung ?? ''}`;
  const b = (text: string): Befund => ({ vorgang: v.kennung, kurz: v.kurz ?? null, titel: v.titel, regel: 'schritt', korrigiert: false, text });
  const raus: Befund[] = [];
  if (v.buchung?.status === 'gebucht' && BUCHEN.test(s) && !GEBUCHT.test(s)) raus.push(b('Nächster Schritt sagt „buchen/ablegen“, der Beleg ist aber gebucht'));
  if (v.zahlung && ZAHLEN.test(s) && !BEZAHLT.test(s))
    raus.push(b(`Nächster Schritt verlangt eine Zahlung, Bankumsatz ${v.zahlung.betrag.toFixed(2).replace('.', ',')} € vom ${v.zahlung.datum} liegt aber vor`));
  if (v.termin && KALENDER.test(s)) raus.push(b(`Nächster Schritt sagt „Termin eintragen“, Termin steht aber im Kalender (${v.termin.anzeige})`));
  return raus;
}

/** liegt: offen, Frist über 7 Tage vorbei, 14 Tage nichts passiert. */
/** Kurzname „Fam-…“, aber Mandant nicht „familie“ (Owner 15.12.2026, Befund Fam-Waltraud-Rundfunkbeitrag): zählt sonst in
    Owner-Summen. Gemeldet, nicht korrigiert — der Mandant wird über sekretariat-korrektur.ts gesetzt. */
export function familieOhneMandant(v: Vorgang): Befund | null {
  if (v.mandant === 'familie' || !/^fam(ilie)?[-_]/i.test(v.kurz ?? '')) return null;
  return { vorgang: v.kennung, kurz: v.kurz ?? null, titel: v.titel, regel: 'familie', korrigiert: false,
    text: `Kurzname „${v.kurz}“, Mandant ${v.mandant ? `„${v.mandant}“` : 'fehlt'}${v.objekt ? `, Objekt ${v.objekt}` : ''}. Bitte Mandant „familie“ setzen (Bereich Familie zählt nie in Owner-Summen).` };
}

export function liegtBrach(v: Vorgang, heute: string): Befund | null {
  if (v.status !== 'offen') return null;
  const frist = v.fristAbgelaufen ?? (v.frist && v.frist < heute ? v.frist : null);
  if (!frist || tage(frist, heute) <= 7 || tage(v.aktualisiert ?? v.erstellt, heute) <= 14) return null;
  return { vorgang: v.kennung, kurz: v.kurz ?? null, titel: v.titel, regel: 'liegt', korrigiert: false,
    text: `Frist ${frist} seit ${Math.round(tage(frist, heute))} Tagen vorbei, seit ${Math.round(tage(v.aktualisiert ?? v.erstellt, heute))} Tagen keine Bewegung` };
}

export const TITEL_SYSTEM = [
  'Du prüfst die Akte eines Vorgangs im Sekretariat eines Immobilien- und Privatbüros. Du bekommst den Titel und alle Belege (Mails, Dokumente) mit Kennung, Datum, Absender, Betreff und was erwartet wird.',
  'Ordne den Vorgang genau einer Art zu:',
  '- "passt": Der Titel beschreibt die Sache des ganzen Vorgangs. Im Zweifel diese Art. Stilfragen und kleine Verbesserungen sind kein Grund.',
  '- "falsch": Der Titel nennt etwas Falsches — eine Wohnung, Einheit oder Person, um die es gar nicht geht (typisch: der Titel stammt aus der ersten Mail, die nur einen Nebenaspekt wie den Zutritt zu einer Wohnung regelte), einen falschen Namen oder eine falsche Sache.',
  '- "zu_eng": Der Titel beschränkt den Vorgang auf einen Teil, z. B. einen Monat oder eine einzelne Rechnungsnummer, obwohl laufend weitere Belege derselben Sache dazukommen.',
  '- "fremd": Einzelne Belege gehören sachlich nicht in diesen Vorgang (anderer Anbieter, andere Sache). Dann den Titel NICHT ändern, sondern die Kennungen der fremden Belege nennen.',
  'Regeln für einen neuen Titel (nur bei falsch und zu_eng): beginnt mit demselben Objektkürzel bzw. Wort wie der alte (z. B. MG24, S28, ZZ5, privat); nennt die Sache und ggf. die Gegenseite; Wohnung/Einheit/Mieter nur, wenn die Sache nur diese betrifft; höchstens 70 Zeichen; kein Monat, kein Datum, kein Betrag. Möglichst nah am alten Titel bleiben — nur das Falsche oder Einengende entfernen bzw. ersetzen.',
  'Antworte nur mit JSON: {"art": "passt"|"falsch"|"zu_eng"|"fremd", "titel": "<neuer Titel oder null>", "fremdeBelege": ["<Kennung>", …], "grund": "<ein Satz>"}',
].join('\n');

/** Text für die KI: Titel, Objekt und alle Belege, ohne IBAN und Zugangsdaten. */
export function titelEingabe(v: Vorgang, belege: BelegKurz[]): string {
  const m = (t: string) => ohneZugangsdaten(t);
  return m([
    `Titel: ${v.titel}`, `Objekt: ${v.objekt ?? '–'}`,
    'Belege:',
    ...belege.map((b) => `- [${b.kennung}] ${b.datum.slice(0, 10)} ${b.typ === 'mail' ? 'Mail' : 'Dok'} von ${b.von || '–'}: „${b.titel.slice(0, 140)}“ — erwartet: ${b.erwartet.slice(0, 240) || '–'}`),
  ].join('\n'));
}

/** Neuer Titel nur, wenn er dasselbe Kürzel trägt (oder beide keines) und vernünftig lang ist. */
export function titelAnnehmbar(alt: string, neu: unknown): string | null {
  if (typeof neu !== 'string') return null;
  const t = neu.trim().replace(/\s+/g, ' ');
  if (t.length < 8 || t.length > 90 || t === alt) return null;
  if ((alt.match(KUERZEL)?.[1] ?? null) !== (t.match(KUERZEL)?.[1] ?? null)) return null;
  /* Keine neuen Nummern: Eine geänderte Rechnungsnummer ist eine Sachfrage, kein Titelfehler → nur melden. */
  const zahlenAlt = new Set(alt.match(/\d[\d./-]*\d|\d/g) ?? []);
  if ((t.match(/\d[\d./-]*\d|\d/g) ?? []).some((z) => !zahlenAlt.has(z))) return null;
  return t;
}

/**
 * frist: Ist die gespeicherte Frist kein Owner-Handlungstermin? Rein. Liefert die Korrektur oder null.
 *  - Nachfass-Fristen („… ist nicht eingetroffen“) vor einem neuen, späteren Wartetermin sind überholt → erledigt.
 *  - Die Frist wird neu aus den Owner-Terminen bestimmt (lauf.ts vorgangsFrist filtert Termine Dritter); die alte
 *    wird nur ersetzt, wenn sie selbst kein Owner-Termin mehr ist. Das Datum bleibt im Beleg und steht im Vermerk.
 */
export function fristOhneHandlung(v: Vorgang, bewertungen: Array<ElementStand | undefined>, zeit: string):
  { frist: string | null; fristAbgelaufen: string | null; ueberholt: number[]; text: string } | null {
  const fristen = (Array.isArray(v.fristen) ? v.fristen : []) as Array<{ termin?: string; was?: string; erledigt?: string }>;
  const wartTermin = v.status === 'wartet' ? (v as any).warten?.termin as string | undefined : undefined;
  const ueberholt = fristen.map((f, i) => (!f.erledigt && wartTermin && fristArt(f.was) === 'nachfassen' && String(f.termin ?? '') < wartTermin ? i : -1)).filter((i) => i >= 0);
  const offen = fristen.filter((f, i) => !f.erledigt && !ueberholt.includes(i)) as Vorgang['fristen'];
  const neu = vorgangsFrist(bewertungen, zeit, offen);
  const ownerTage = new Set<string>([
    ...bewertungen.flatMap((st) => ownerDaten(st)),
    ...(offen ?? []).map((f: any) => String(f.termin ?? '').slice(0, 10)),
  ].filter((x): x is string => !!x));
  const alt = v.frist ?? null;
  /* Nur korrigieren, wenn das alte Datum nachweislich ein Termin eines Dritten oder ein überholtes Nachfass-Datum ist.
     Eine Frist ohne Fundstelle (z. B. vom Owner direkt gesetzt) bleibt unangetastet. */
  const dritte = bewertungen.flatMap((st) => st?.bewertung?.fakten?.fristen ?? []).filter((f) => f.datum === alt && fristArt(f.was) !== 'owner');
  const ueberholtAlt = ueberholt.some((i) => String(fristen[i].termin ?? '') === alt);
  const fristFalsch = !!alt && !ownerTage.has(alt) && (dritte.length > 0 || ueberholtAlt);
  if (!fristFalsch && !ueberholt.length) return null;
  const grund = dritte.length ? `Termin eines Dritten: „${String(dritte[0].was).slice(0, 120)}“` : 'Nachfass-Datum eines abgelaufenen Wartens, überholt durch neues Warten';
  const teile = [
    fristFalsch ? `Frist ${alt} ist kein Owner-Handlungstermin (${grund}); Frist jetzt ${neu.frist ?? (neu.fristAbgelaufen ? `abgelaufen ${neu.fristAbgelaufen}` : 'keine')}.` : '',
    ueberholt.length ? `${ueberholt.length} Nachfass-Frist(en) erledigt: neues Warten bis ${wartTermin}.` : '',
  ].filter(Boolean);
  return { frist: fristFalsch ? neu.frist : alt, fristAbgelaufen: fristFalsch ? neu.fristAbgelaufen : (v.fristAbgelaufen ?? null), ueberholt, text: teile.join(' ') };
}

export interface PruefOptionen {
  zustand: string; jetzt?: Date; log?: (s: string) => void;
  /** KI für die Titelprüfung (stärkeres Modell); ohne KI nur die festen Regeln. */
  ki?: KiClient;
  /** Überholte Schritte neu bewerten (Client wie im Zahlungsabgleich; null = feste Regel ohne KI, fehlt = nur melden). */
  schrittKi?: KiClient | null; preisEin?: number; preisAus?: number;
  /** nur zeigen, nichts schreiben */
  trocken?: boolean;
}

export async function aktenpruefung(o: PruefOptionen): Promise<{ geprueft: number; befunde: Befund[]; korrigiert: number; kostenUsd: number }> {
  const log = o.log ?? (() => {});
  const jetzt = o.jetzt ?? new Date();
  const zeit = jetzt.toISOString();
  const heute = zeit.slice(0, 10);
  const { rows } = await query<{ daten: Vorgang & { pruefung?: { zeit: string; elemente: number } } }>(
    `SELECT daten FROM sek_vorgaenge WHERE status IN ('offen','wartet','freigegeben')`);
  const vorgaenge = rows.map((r) => r.daten);
  const { rows: el } = await query<{ vorgang: string; d: any }>(
    `SELECT daten->>'vorgang' vorgang, daten d FROM sek_elemente WHERE daten->>'vorgang' = ANY($1)`, [vorgaenge.map((v) => v.kennung)]);
  const belege = new Map<string, BelegKurz[]>();
  const bewertungen = new Map<string, ElementStand[]>();
  for (const { vorgang, d } of el) {
    (bewertungen.get(vorgang) ?? bewertungen.set(vorgang, []).get(vorgang)!).push(d as ElementStand);
    const f = d?.bewertung?.fakten ?? {};
    (belege.get(vorgang) ?? belege.set(vorgang, []).get(vorgang)!).push({
      kennung: d.kennung, typ: d.typ ?? 'datei', titel: String(d.titel ?? ''), von: String(d.von ?? ''), datum: String(d.datum ?? ''),
      nummern: Array.isArray(f.nummern) ? f.nummern.map(String) : [],
      betraege: Array.isArray(f.betraege) ? f.betraege.map((b: any) => Number(b?.betrag)).filter((n: number) => Number.isFinite(n)) : [],
      erwartet: String(d?.bewertung?.erwartet ?? ''),
    });
  }
  for (const l of belege.values()) l.sort((a, b) => a.datum.localeCompare(b.datum));

  /* Erledigte der letzten 400 Tage mit ihren Belegen, Objekt- und Vertragsbezüge (Owner 14.12.2026 „a und b“). */
  const { rows: er } = await query<{ daten: Vorgang }>(
    `SELECT daten FROM sek_vorgaenge WHERE status IN ('erledigt','ruhend') AND updated_at > now() - interval '400 days'`);
  const erledigt = er.map((r) => r.daten);
  const { rows: el2 } = await query<{ vorgang: string; d: any }>(
    `SELECT daten->>'vorgang' vorgang, daten d FROM sek_elemente WHERE daten->>'vorgang' = ANY($1)`, [erledigt.map((v) => v.kennung)]);
  for (const { vorgang, d } of el2) {
    const f = d?.bewertung?.fakten ?? {};
    (belege.get(vorgang) ?? belege.set(vorgang, []).get(vorgang)!).push({
      kennung: d.kennung, typ: d.typ ?? 'datei', titel: String(d.titel ?? ''), von: String(d.von ?? ''), datum: String(d.datum ?? ''),
      nummern: Array.isArray(f.nummern) ? f.nummern.map(String) : [], betraege: [], erwartet: '' });
  }
  /* Nur die eigenen Nummern des Vertrags — ein Kennzeichen belegt das Fahrzeug, nicht seine Versicherung. */
  const { rows: bz } = await query<{ vorgang: string; bezug: string; art: string; titel: string; nummern: string[] }>(
    `SELECT vb.vorgang, vb.bezug, b.art, b.titel, coalesce(b.merkmale, '{}') nummern
       FROM sek_vorgang_bezuege vb JOIN sek_bezuege b ON b.id = vb.bezug
      WHERE vb.entfernt_at IS NULL AND b.art IN ('objekt','vertrag') AND vb.vorgang = ANY($1)`, [[...vorgaenge, ...erledigt].map((v) => v.kennung)]);
  const objektBezuege = new Map<string, string[]>();
  const alleVorgaenge = new Map([...vorgaenge, ...erledigt].map((v) => [v.kennung, v]));
  const vertraegeVon = new Map<string, Set<string>>();
  /* Teil 3b (28.12.2026): automatische Vertragsschlüssel aus Zählernummern oder aus Nummern hinterlegter Verträge belegen
     kein Doppel (bezug.ts vertragUntauglich) — sie verbanden S28 mit MG22 (Rechnungseinheit 339065) und die
     Jahresablesung mit der EEG-Abrechnung (Zählernummer 53427431). */
  const { untauglich } = await ladeVertragsKontext(await ladeBezuege());
  for (const r of bz) {
    if (r.art === 'objekt') (objektBezuege.get(r.vorgang) ?? objektBezuege.set(r.vorgang, []).get(r.vorgang)!).push(r.titel);
    else if (untauglich.has(r.bezug)) continue;
    else if (vertragBelegt(alleVorgaenge.get(r.vorgang), belege.get(r.vorgang) ?? [], r.nummern))
      (vertraegeVon.get(r.vorgang) ?? vertraegeVon.set(r.vorgang, new Set()).get(r.vorgang)!).add(r.bezug);
  }
  const { rows: ob } = await query<{ titel: string }>(`SELECT titel FROM sek_bezuege WHERE art = 'objekt' AND status = 'aktiv'`);
  const objekte = ob.map((r) => r.titel);

  let korrigiertFrist = 0;
  const befunde: Befund[] = [...doppelte(vorgaenge, belege), ...doppelteGegenErledigt(vorgaenge, erledigt, belege, vertraegeVon)];
  for (const v of vorgaenge) {
    const ob = objektWiderspruch(v, objektBezuege.get(v.kennung) ?? [], objekte); if (ob) befunde.push(ob);
    befunde.push(...schrittWiderspruch(v));
    const lb = liegtBrach(v, heute); if (lb) befunde.push(lb);
    const fa = familieOhneMandant(v); if (fa) befunde.push(fa);
  }

  /* frist: Fristen ohne Owner-Handlung selbst korrigieren (Owner 22.12.2026 13:13). */
  for (const v of vorgaenge) {
    const k = fristOhneHandlung(v, bewertungen.get(v.kennung) ?? [], zeit);
    if (!k) continue;
    if (!o.trocken) {
      await aendereVorgang(o.zustand, v.kennung, (x: any) => {
        x.frist = k.frist; x.fristAbgelaufen = k.fristAbgelaufen;
        for (const i of k.ueberholt) if (x.fristen?.[i]) x.fristen[i].erledigt = zeit;
        x.aktualisiert = zeit;
      }, { abbild: false, akteur: 'aktenpruefung', quelle: 'aktenpruefung.frist' });
      korrigiertFrist++;
    }
    befunde.push({ vorgang: v.kennung, kurz: v.kurz ?? null, titel: v.titel, regel: 'frist', korrigiert: !o.trocken, text: k.text });
  }

  /* Rückwärtsprüfung (Owner 13.12.2026, Baustein 4): von den Bankumsätzen aus. Eine Bewegung ohne Vorgang, deren
     Gegenüber in genau einem offenen Vorgang steht (oder dort als Beinahe-Treffer wartet), wird dort gemeldet —
     zugeordnet wird nichts, das entscheidet der Owner („Zahlung gefunden? ja/nein“ bzw. Bewegungsliste). */
  try {
    const bew = await bewegungenOhneVorgang(o.zustand, jetzt);
    for (const b of bew.offen) {
      if (!b.vermutung) continue;
      const v = vorgaenge.find((x) => x.kennung === b.vermutung!.vorgang);
      if (!v) continue;
      const betrag = Math.abs(b.betrag).toFixed(2).replace('.', ',');
      befunde.push({ vorgang: v.kennung, kurz: v.kurz ?? null, titel: v.titel, regel: 'zahlung', korrigiert: false,
        text: `Bankumsatz ohne Vorgang passt wohl hierher: ${b.datum.split('-').reverse().join('.')} ${b.betrag < 0 ? '−' : '+'}${betrag} € ${b.gegenueber.slice(0, 60)} (${b.konto}; passt: ${b.vermutung.merkmale.join(', ')}). Bitte im Dashboard bestätigen oder ablehnen.` });
    }
  } catch (e: any) { log(`[aktenpruefung] Rückwärtsprüfung: ${String(e?.message ?? e).slice(0, 160)}`); }

  let korrigiert = korrigiertFrist, kosten = 0;
  if (o.ki) {
    for (const v of vorgaenge) {
      const bl = belege.get(v.kennung) ?? [];
      if (bl.length < 2 || (v as any).pruefung?.elemente === bl.length) continue;
      let antwort: any = null;
      try {
        const r = await o.ki(TITEL_SYSTEM, titelEingabe(v, bl));
        kosten += (r.tokensEin * (o.preisEin ?? 4) + r.tokensAus * (o.preisAus ?? 20)) / 1e6;
        antwort = JSON.parse(jsonAus(r.text));
      } catch (e: any) { log(`[aktenpruefung] KI ${v.kennung}: ${String(e?.message ?? e).slice(0, 120)}`); continue; }
      const art = String(antwort?.art ?? 'passt');
      const neu = art === 'falsch' || art === 'zu_eng' ? titelAnnehmbar(v.titel, antwort.titel) : null;
      const fremde: string[] = art === 'fremd' && Array.isArray(antwort.fremdeBelege)
        ? antwort.fremdeBelege.map(String).filter((k: string) => bl.some((b) => b.kennung === k)) : [];
      if (o.trocken) {
        if (art !== 'passt') log(`[trocken] ${art} ${v.kurz ?? v.kennung}: „${v.titel}“${neu ? ` → „${neu}“` : ''}${fremde.length ? ` fremd: ${fremde.join(', ')}` : ''} (${antwort.grund})`);
        continue;
      }
      await aendereVorgang(o.zustand, v.kennung, (x: any) => {
        if (neu) { x.titel = neu; x.aktualisiert = zeit; }
        x.pruefung = { zeit, elemente: bl.length };
      }, { abbild: false, akteur: 'aktenpruefung', quelle: 'aktenpruefung.pruefung' });
      if (neu) {
        korrigiert++;
        befunde.push({ vorgang: v.kennung, kurz: v.kurz ?? null, titel: neu, regel: 'titel', korrigiert: true,
          text: `Titel korrigiert: „${v.titel}“ → „${neu}“. ${String(antwort.grund ?? '').slice(0, 200)}` });
      } else if ((art === 'falsch' || art === 'zu_eng') && antwort.titel) {
        befunde.push({ vorgang: v.kennung, kurz: v.kurz ?? null, titel: v.titel, regel: 'titel', korrigiert: false,
          text: `Titel prüfen (nicht selbst geändert): ${String(antwort.grund ?? '').slice(0, 200)} Vorschlag: „${String(antwort.titel).slice(0, 90)}“` });
      } else if (fremde.length) {
        const namen = fremde.map((k) => `„${(bl.find((b) => b.kennung === k)?.titel ?? k).slice(0, 60)}“ (${k})`).join(', ');
        befunde.push({ vorgang: v.kennung, kurz: v.kurz ?? null, titel: v.titel, regel: 'fremd', korrigiert: false,
          text: `Beleg(e) gehören wohl nicht in diesen Vorgang: ${namen}. ${String(antwort.grund ?? '').slice(0, 160)}` });
      }
    }
  }

  /* Überholter nächster Schritt (gebucht/bezahlt/im Kalender) — derselbe Weg wie die Rückkanäle: neu bewerten. */
  if (o.schrittKi !== undefined && !o.trocken) {
    for (const b of befunde.filter((x) => x.regel === 'schritt' && !x.korrigiert)) {
      const v = vorgaenge.find((x) => x.kennung === b.vorgang)!;
      if (b.text.includes('gebucht') && !v.buchung) continue;
      const r = await neuerSchritt(v, tatsachenVon(v), v.buchung ? schrittNachBuchungOhneKi(v) : { naechsterSchritt: v.naechsterSchritt, kurzfassung: v.kurzfassung ?? '' }, o.schrittKi ?? undefined, log);
      kosten += r.kosten;
      if (r.neu.naechsterSchritt === v.naechsterSchritt) continue;
      await anwenden(o.zustand, v, r.neu, r.erledigt, `Aktenprüfung: nächster Schritt passte nicht zu den Tatsachen (${b.text})`, () => {}, zeit, 'aktenpruefung');
      b.korrigiert = true; korrigiert++;
      b.text = `${b.text} → Schritt neu: ${r.neu.naechsterSchritt.slice(0, 160)}${r.erledigt ? ' (erledigt)' : ''}`;
    }
  }

  if (!o.trocken) {
    /* Je Befund ein Vermerk am Vorgang, aber nur einmal (gleicher Text schon vermerkt → nichts). */
    for (const b of befunde) {
      const text = `Aktenprüfung: ${b.text}`;
      const { rows: da } = await query(`SELECT 1 FROM sek_ereignisse WHERE vorgang = $1 AND text = $2 LIMIT 1`, [b.vorgang, text]);
      if (da.length) continue;
      await query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,'vermerk','system','aktenpruefung',$2,$3::jsonb,$4)`,
        [b.vorgang, text, JSON.stringify({ regel: b.regel, korrigiert: b.korrigiert }), zeit]);
    }
    if (korrigiert) await schreibeAbbild(o.zustand);
  }
  for (const b of befunde) log(`[aktenpruefung] ${b.regel} ${b.kurz ?? b.vorgang}: ${b.text}`);
  return { geprueft: vorgaenge.length, befunde, korrigiert, kostenUsd: Math.round(kosten * 1000) / 1000 };
}

/** Report-Text (Kopfblock nach PROJECT_OVERLAY) — nur, wenn es Befunde gibt. */
export function pruefReport(r: { geprueft: number; befunde: Befund[]; korrigiert: number; kostenUsd: number }, heute: string): string | null {
  const offen = r.befunde.filter((b) => !b.korrigiert);
  if (!r.befunde.length) return null;
  const NAMEN: Record<Regel, string> = { doppel: 'Mögliche Doppelvorgänge', objekt: 'Objekt im Titel ≠ Objektfeld',
    schritt: 'Nächster Schritt widerspricht Tatsachen', liegt: 'Liegengeblieben', titel: 'Titel', fremd: 'Beleg im falschen Vorgang', zahlung: 'Bankumsatz ohne Vorgang (Rückwärtsprüfung)',
    familie: 'Familien-Vorgang ohne Mandant „familie“', frist: 'Frist ohne Owner-Handlung (korrigiert)' };
  const zeilen: string[] = [];
  for (const regel of Object.keys(NAMEN) as Regel[]) {
    const l = r.befunde.filter((b) => b.regel === regel);
    if (!l.length) continue;
    zeilen.push(`## ${NAMEN[regel]} (${l.length})`, '', ...l.map((b) => `- ${b.korrigiert ? '✓ ' : ''}**${b.kurz ?? b.vorgang}** — ${b.text}`), '');
  }
  return [
    '---',
    `titel: Aktenprüfung ${heute.split('-').reverse().join('.')}`,
    `status: ${offen.length ? 'hinweis' : 'ok'}`,
    `aufgabe: Tägliche Prüfung aller offenen Vorgänge auf Doppel, Widersprüche und falsche Titel`,
    `ergebnis: ${JSON.stringify([`${r.geprueft} Vorgänge geprüft`, `${r.korrigiert} selbst korrigiert (Titel, Schritt, Frist)`, `${offen.length} Befund(e) zur Durchsicht`])}`,
    `aktion: ${offen.length ? '"Befunde in der Liste durchsehen; je Vorgang steht ein Vermerk in der Akte"' : 'keine'}`,
    'tests: n/a', 'rote_zone: nein', 'dauer_min: 1',
    '---',
    `# Aktenprüfung ${heute}`, '',
    `Geprüft: ${r.geprueft} offene Vorgänge. Selbst korrigiert: ${r.korrigiert} Titel. KI-Kosten ≈ ${r.kostenUsd} $.`, '',
    ...zeilen,
  ].join('\n');
}
