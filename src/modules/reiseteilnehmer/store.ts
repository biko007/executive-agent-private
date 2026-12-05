/**
 * reiseteilnehmer/store — Register der Reiseteilnehmer (Owner-Auftrag 05.12.2026).
 *
 * „Eine Datei mit Reiseteilnehmern, je Teilnehmer den genauen Namen,
 * Geburtsdatum, Passnummer und Kopie, Miles-and-More-Nummer, E-Mail, Handy.“
 *
 * Warum eine eigene Ablage und nicht das Reise-Format: Reisedateien gehen über
 * Dropbox (/Austausch/reisen) und den Chat; dort sind Pass- und Kartennummern
 * verboten (reise-import VERBOTEN). Diese Daten liegen deshalb nur auf dem
 * Server unter artifacts/personal/reiseteilnehmer/ (gitignored, Borg-Backup),
 * Dateirechte 600, und werden nur über die Dashboard-Routen gelesen.
 * Kein Modul für Telegram, Briefing, Sekretariat oder KI liest dieses
 * Verzeichnis (Test „nie extern“).
 *
 * Seit 05.12.2026 (Owner „go Pass verschlüsseln“) liegen Register und
 * Passkopien nur verschlüsselt auf der Platte (krypto.ts): teilnehmer.json.enc
 * und pass/<kürzel>-pass.<endung>.enc. Eine alte Klartextdatei wird beim
 * ersten Lesen verschlüsselt und danach entfernt.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verschluessele, entschluessele } from './krypto.js';

export const STANDARD_ORDNER = path.join(os.homedir(), '.openclaw/workspace/artifacts/personal/reiseteilnehmer');

/** Ordner aus der Umgebung (Tests) oder Standard. */
export function ordner(): string {
  return process.env.REISETEILNEHMER_DIR || STANDARD_ORDNER;
}

export const FELDER = [
  'rufname', 'name_im_pass', 'geburtsdatum', 'staatsangehoerigkeit',
  'pass_nummer', 'pass_gueltig_bis', 'ausweis_nummer', 'ausweis_gueltig_bis',
  'miles_and_more', 'status', 'email', 'handy', 'adresse', 'notiz',
] as const;
export type Feld = typeof FELDER[number];

export interface Person {
  id: string;
  aktiv: boolean;
  /** Dateinamen der Kopien im Unterordner pass/ — gesetzt nur von speicherePasskopie. */
  pass_kopie?: string | null;
  ausweis_kopie?: string | null;
  geaendert?: string;
  [feld: string]: unknown;
}

export interface Register {
  personen: Person[];
  /** Reise-ID → Kürzel der Teilnehmer in Reihenfolge. */
  reisen: Record<string, string[]>;
}

export class TeilnehmerFehler extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const ID = /^[a-z][a-z0-9-]{1,30}$/;
const REISE_ID = /^[A-Za-z0-9_-]{1,60}$/;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const DATUMSFELDER: Feld[] = ['geburtsdatum', 'pass_gueltig_bis', 'ausweis_gueltig_bis'];
export const PASS_MAX_BYTES = 8 * 1024 * 1024;

function datei(): string { return path.join(ordner(), 'teilnehmer.json.enc'); }
function klartextDatei(): string { return path.join(ordner(), 'teilnehmer.json'); }

/** Atomar schreiben: erst Nachbardatei, dann rename — nie eine halbe Datei. */
function schreibeAtomar(ziel: string, inhalt: Buffer): void {
  const tmp = `${ziel}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, inhalt, { mode: 0o600 });
  fs.renameSync(tmp, ziel);
  fs.chmodSync(ziel, 0o600);
}
function passOrdner(): string { return path.join(ordner(), 'pass'); }

function sicherstellen(): void {
  fs.mkdirSync(passOrdner(), { recursive: true, mode: 0o700 });
}

export function lade(): Register {
  try {
    if (!fs.existsSync(datei()) && fs.existsSync(klartextDatei())) umstellen();
    const roh = JSON.parse(entschluessele(fs.readFileSync(datei()), 'register').toString('utf-8'));
    return { personen: Array.isArray(roh.personen) ? roh.personen : [], reisen: roh.reisen && typeof roh.reisen === 'object' ? roh.reisen : {} };
  } catch (e: any) {
    if (e?.code === 'ENOENT') return { personen: [], reisen: {} };
    throw e;
  }
}

function speichere(r: Register): void {
  sicherstellen();
  schreibeAtomar(datei(), verschluessele(Buffer.from(JSON.stringify(r, null, 2), 'utf-8'), 'register'));
}

/* Einmalige Umstellung der Klartextablage vom 05.12.2026 (vor der Verschlüsselung):
   Register und vorhandene Passkopien verschlüsseln, Klartext erst danach entfernen. */
function umstellen(): void {
  sicherstellen();
  const r = JSON.parse(fs.readFileSync(klartextDatei(), 'utf-8')) as Register;
  for (const p of r.personen || []) {
    if (!p.pass_kopie || String(p.pass_kopie).endsWith('.enc')) continue;
    const alt = path.join(passOrdner(), path.basename(String(p.pass_kopie)));
    if (!fs.existsSync(alt)) { p.pass_kopie = null; continue; }
    schreibeAtomar(alt + '.enc', verschluessele(fs.readFileSync(alt), 'pass:' + p.id));
    fs.rmSync(alt);
    p.pass_kopie = path.basename(alt) + '.enc';
  }
  speichere({ personen: r.personen || [], reisen: r.reisen || {} });
  fs.rmSync(klartextDatei());
}

export function pruefeId(id: string): string {
  if (!ID.test(id)) throw new TeilnehmerFehler(400, 'Kürzel nur a-z, 0-9, Bindestrich (2–31 Zeichen)');
  return id;
}

/**
 * Person anlegen oder ändern. Nur bekannte Felder; leere Zeichenkette löscht
 * ein Feld. Gibt die Person und die Namen der geänderten Felder zurück —
 * das Audit bekommt nur die Namen, nie die Werte.
 */
export function speicherePerson(id: string, eingabe: Record<string, unknown>, jetzt = new Date()): { person: Person; geaendert: string[] } {
  pruefeId(id);
  const r = lade();
  let p = r.personen.find((x) => x.id === id);
  if (!p) { p = { id, aktiv: true, pass_kopie: null }; r.personen.push(p); }
  const geaendert: string[] = [];
  for (const f of FELDER) {
    if (!(f in eingabe)) continue;
    const roh = eingabe[f];
    const wert = roh === null || roh === undefined ? '' : String(roh).trim();
    if (wert.length > 300) throw new TeilnehmerFehler(400, `${f}: zu lang`);
    if (wert && DATUMSFELDER.includes(f) && !ISO.test(wert)) throw new TeilnehmerFehler(400, `${f}: Datum als JJJJ-MM-TT`);
    const alt = (p[f] as string | undefined) ?? '';
    if (alt === wert) continue;
    if (wert) p[f] = wert; else delete p[f];
    geaendert.push(f);
  }
  if ('aktiv' in eingabe && Boolean(eingabe.aktiv) !== p.aktiv) { p.aktiv = Boolean(eingabe.aktiv); geaendert.push('aktiv'); }
  if (!p.rufname && !p.name_im_pass) throw new TeilnehmerFehler(400, 'Rufname oder Name im Pass ist Pflicht');
  p.geaendert = jetzt.toISOString();
  speichere(r);
  return { person: p, geaendert };
}

/** Teilnehmer einer Reise setzen; unbekannte Kürzel werden abgewiesen. */
export function setzeReise(reiseId: string, ids: unknown): string[] {
  if (!REISE_ID.test(reiseId)) throw new TeilnehmerFehler(400, 'Reise-ID ungültig');
  if (!Array.isArray(ids)) throw new TeilnehmerFehler(400, 'Liste der Teilnehmer erwartet');
  const r = lade();
  const bekannt = new Set(r.personen.map((p) => p.id));
  const liste = [...new Set(ids.map(String))];
  const fremd = liste.filter((x) => !bekannt.has(x));
  if (fremd.length) throw new TeilnehmerFehler(400, `Unbekannt: ${fremd.join(', ')}`);
  if (liste.length) r.reisen[reiseId] = liste; else delete r.reisen[reiseId];
  speichere(r);
  return liste;
}

/** Dateityp an den ersten Bytes erkennen — nicht am Namen oder an der Angabe des Browsers. */
export function erkenneTyp(b: Buffer): { endung: string; typ: string } | null {
  if (b.length >= 5 && b.subarray(0, 5).toString('latin1') === '%PDF-') return { endung: 'pdf', typ: 'application/pdf' };
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { endung: 'jpg', typ: 'image/jpeg' };
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { endung: 'png', typ: 'image/png' };
  return null;
}

/** Reisepass oder Personalausweis (Owner 05.12.2026: Ausweise aus /Austausch (1)/Personalausweise). */
export type KopieArt = 'pass' | 'ausweis';
export const KOPIE_ARTEN: readonly KopieArt[] = ['pass', 'ausweis'];

/** Kopie ablegen; der Dateiname entsteht aus Kürzel und Art, nie aus Eingaben. */
export function speicherePasskopie(id: string, inhalt: Buffer, art: KopieArt = 'pass'): { datei: string; typ: string } {
  if (!KOPIE_ARTEN.includes(art)) throw new TeilnehmerFehler(400, 'Art der Kopie unbekannt');
  const feld = art === 'pass' ? 'pass_kopie' : 'ausweis_kopie';
  pruefeId(id);
  if (!inhalt.length) throw new TeilnehmerFehler(400, 'Datei leer');
  if (inhalt.length > PASS_MAX_BYTES) throw new TeilnehmerFehler(413, 'Datei größer als 8 MB');
  const t = erkenneTyp(inhalt);
  if (!t) throw new TeilnehmerFehler(415, 'Nur PDF, JPG oder PNG');
  const r = lade();
  const p = r.personen.find((x) => x.id === id);
  if (!p) throw new TeilnehmerFehler(404, 'Person unbekannt');
  sicherstellen();
  const name = `${id}-${art}.${t.endung}.enc`;
  schreibeAtomar(path.join(passOrdner(), name), verschluessele(inhalt, `${art}:${id}`));
  // eine ältere Kopie mit anderer Endung bleibt nicht als Waise liegen
  const bisher = p[feld] as string | null | undefined;
  if (bisher && bisher !== name) {
    const alt = path.join(passOrdner(), path.basename(String(bisher)));
    if (alt.startsWith(passOrdner() + path.sep)) fs.rmSync(alt, { force: true });
  }
  p[feld] = name;
  p.geaendert = new Date().toISOString();
  speichere(r);
  return { datei: name, typ: t.typ };
}

export function lesePasskopie(id: string, art: KopieArt = 'pass'): { name: string; typ: string; inhalt: Buffer } {
  pruefeId(id);
  if (!KOPIE_ARTEN.includes(art)) throw new TeilnehmerFehler(400, 'Art der Kopie unbekannt');
  const p = lade().personen.find((x) => x.id === id);
  const datei = p?.[art === 'pass' ? 'pass_kopie' : 'ausweis_kopie'] as string | null | undefined;
  if (!datei) throw new TeilnehmerFehler(404, art === 'pass' ? 'Keine Passkopie' : 'Keine Ausweiskopie');
  const pfad = path.resolve(passOrdner(), path.basename(String(datei)));
  if (!pfad.startsWith(path.resolve(passOrdner()) + path.sep)) throw new TeilnehmerFehler(400, 'Pfad ungültig');
  const inhalt = entschluessele(fs.readFileSync(pfad), `${art}:${id}`);
  return { name: path.basename(pfad).replace(/\.enc$/, ''), typ: erkenneTyp(inhalt)?.typ ?? 'application/octet-stream', inhalt };
}
