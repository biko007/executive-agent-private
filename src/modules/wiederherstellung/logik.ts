/**
 * Monatlicher Wiederherstellungstest der Borg-Sicherung: reine Bewertungslogik
 * (Owner 16.12.2026: „Wiederherstellungstest monatlich automatisch einrichten“).
 *
 * Das Skript scripts/wiederherstellung-probe.ts holt das jüngste Tagesarchiv, spielt
 * Datenbank und n8n in Probe-Datenbanken ein und vergleicht mit dem Betrieb. Hier
 * steht nur, was daraus als ok / hinweis / fehler gilt, damit es ohne Storage Box
 * und ohne Datenbank testbar ist.
 *
 * Grundsatz: „fehler“ nur, wenn die Sicherung selbst nicht taugt (Prüfung rot,
 * Archiv zu alt, Einspielen gescheitert, Dateien fehlen oder weichen ab).
 * Was sich durch den Betrieb seit der Sicherung erklärt, ist „ok“; was sich
 * nicht erklären lässt, aber die Sicherung nicht entwertet, ist „hinweis“.
 */

export type Status = 'ok' | 'hinweis' | 'fehler';

/** Höchstalter des jüngsten Tagesarchivs. Der Tageslauf ist 03:00 UTC; 36 h fangen einen ausgefallenen Lauf ab. */
export const MAX_ARCHIV_ALTER_STUNDEN = 36;

/** Die Tagessicherung lässt Medienordner aus (Ausschlüsse in ~/.scripts/openclaw-backup). */
const MEDIEN = /(^|\/)(images|media|raw-media)\//;
export function istMedienpfad(relPfad: string): boolean {
  return MEDIEN.test(relPfad);
}

/** Nur Probe-Datenbanken dieses Tests dürfen angelegt und entfernt werden. */
export function istProbeDatenbank(name: string): boolean {
  return /^[a-z0-9_]+_wiederherstellung_probe$/.test(name);
}

export interface Befund { status: Status; text: string }

export function archivAlter(archivZeit: Date, jetzt: Date): Befund {
  const stunden = (jetzt.getTime() - archivZeit.getTime()) / 3_600_000;
  if (!Number.isFinite(stunden)) return { status: 'fehler', text: 'Archivzeit unlesbar' };
  if (stunden > MAX_ARCHIV_ALTER_STUNDEN) {
    return { status: 'fehler', text: `jüngstes Tagesarchiv ist ${Math.round(stunden)} h alt (Tageslauf ausgefallen?)` };
  }
  return { status: 'ok', text: `jüngstes Tagesarchiv ${Math.round(stunden)} h alt` };
}

/** Eingespielt muss jede Tabelle sein, deren Inhalt im Dump steht. */
export function tabellenEingespielt(imDump: number, eingespielt: number): Befund {
  if (imDump < 10) return { status: 'fehler', text: `Dump enthält nur ${imDump} Tabelleninhalte` };
  if (eingespielt !== imDump) return { status: 'fehler', text: `${eingespielt} von ${imDump} Tabellen eingespielt` };
  return { status: 'ok', text: `${eingespielt} Tabellen eingespielt` };
}

export type Objektzahlen = Record<string, number>;

/** Abweichung zum Betrieb ist kein Fehler der Sicherung (Migration seit 03:00 möglich), aber zu melden. */
export function objekteVergleichen(betrieb: Objektzahlen, sicherung: Objektzahlen): Befund {
  const abw = Object.keys({ ...betrieb, ...sicherung })
    .filter((k) => (betrieb[k] ?? 0) !== (sicherung[k] ?? 0))
    .map((k) => `${k} ${betrieb[k] ?? 0}/${sicherung[k] ?? 0}`);
  if (abw.length) return { status: 'hinweis', text: `Objekte weichen vom Betrieb ab (Betrieb/Sicherung): ${abw.join(', ')}` };
  return { status: 'ok', text: 'Aufbau wie im Betrieb' };
}

export interface Tabellenzeilen {
  tabelle: string;
  betrieb: number;
  sicherung: number;
  /** Zeilen im Betrieb mit einem Zeitstempel nach der Sicherung; null = Tabelle ohne Zeitstempel oder nicht im Betrieb. */
  neuerAlsSicherung: number | null;
}

export interface Zeilenbewertung {
  status: Status;
  betrieb: number;
  sicherung: number;
  erklaert: string[];
  unerklaert: string[];
  weniger: string[];
}

/**
 * Mehr Zeilen im Betrieb sind erklärt, wenn mindestens so viele Zeilen einen
 * Zeitstempel nach der Sicherung tragen. Weniger Zeilen im Betrieb (gelöscht oder
 * zusammengefasst seit der Sicherung) und Unerklärtes sind Hinweise.
 */
export function zeilenBewerten(zeilen: Tabellenzeilen[]): Zeilenbewertung {
  const erklaert: string[] = [];
  const unerklaert: string[] = [];
  const weniger: string[] = [];
  let betrieb = 0;
  let sicherung = 0;
  for (const z of zeilen) {
    betrieb += z.betrieb;
    sicherung += z.sicherung;
    const diff = z.betrieb - z.sicherung;
    if (diff === 0) continue;
    if (diff < 0) weniger.push(`${z.tabelle} ${-diff}`);
    else if (z.neuerAlsSicherung !== null && z.neuerAlsSicherung >= diff) erklaert.push(`${z.tabelle} +${diff}`);
    else unerklaert.push(`${z.tabelle} +${diff} (neuer: ${z.neuerAlsSicherung ?? 'kein Zeitstempel'})`);
  }
  const status: Status = unerklaert.length || weniger.length ? 'hinweis' : 'ok';
  return { status, betrieb, sicherung, erklaert, unerklaert, weniger };
}

export interface Dateivergleich {
  imArchiv: number;
  gleich: number;
  spaeterGeaendert: number;
  /** im Archiv, im Betrieb nicht mehr vorhanden (seither gelöscht oder verschoben) */
  seitherWeg: number;
  /** im Archiv und im Betrieb unverändert (Änderungszeit vor der Sicherung), aber Inhalt verschieden */
  abweichend: string[];
  /** im Betrieb vor der Sicherung vorhanden, im Archiv nicht (ohne Medienordner) */
  fehlen: string[];
  neuNachSicherung: number;
}

export function dateienBewerten(v: Dateivergleich): Befund {
  if (v.imArchiv === 0) return { status: 'fehler', text: 'Archiv enthält keine Dateien der Ablage' };
  if (v.abweichend.length || v.fehlen.length) {
    const teile = [];
    if (v.abweichend.length) teile.push(`${v.abweichend.length} abweichend (z. B. ${v.abweichend.slice(0, 3).join(', ')})`);
    if (v.fehlen.length) teile.push(`${v.fehlen.length} nicht gesichert (z. B. ${v.fehlen.slice(0, 3).join(', ')})`);
    return { status: 'fehler', text: `Ablage: ${teile.join('; ')}` };
  }
  const zusatz = v.seitherWeg ? `, ${v.seitherWeg} seither entfernt` : '';
  return {
    status: v.seitherWeg ? 'hinweis' : 'ok',
    text: `${zahl(v.imArchiv)} Dateien, ${zahl(v.gleich)} byteweise gleich, ${zahl(v.spaeterGeaendert)} später geändert, ${zahl(v.neuNachSicherung)} neu${zusatz}`,
  };
}

export function gesamt(stati: Status[]): Status {
  if (stati.includes('fehler')) return 'fehler';
  if (stati.includes('hinweis')) return 'hinweis';
  return 'ok';
}

export function zahl(n: number): string {
  return n.toLocaleString('de-DE');
}
