/**
 * sekretariat/spam — Knopf „Spam“ an der Liste „Nicht zugeordnet“ (Owner-Auftrag 22.12.2026 16:56 und Ergänzung 16:57).
 *
 * Unterschied zu „Unwichtig“: „Unwichtig“ gilt für den einzelnen Eintrag, „Spam“ für den Absender.
 *
 *   1. Abmeldung versuchen, nur über den Abmelde-Kopf der Mail (List-Unsubscribe), nie über Links im Mailtext:
 *        a) HTTPS mit `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058): ein POST, Erfolg = 2xx
 *        b) nur HTTPS: ein GET; führt er auf ein Formular, gilt die Abmeldung als nicht möglich (nichts ausfüllen)
 *        c) nur mailto: nicht möglich – das System sendet keine Mails (harte Grenze 1); „Abmeldung nur per Mail möglich“
 *        d) kein Abmelde-Kopf: nicht möglich
 *      Nur in den eigenen Postfächern des Owners; Post aus fremden Postfächern (Eltern-GMX) wird nur in bikosoc ausgeblendet.
 *   2. Absender in jedem Fall auf die Spam-Liste (`spam.json` im Sekretariat-Zustand), auch nach erfolgreicher Abmeldung.
 *      Neue Post dieses Absenders legt der Stundenlauf ohne KI und ohne zweites Netz still als Spam ab (lauf.ts).
 *   3. Mail in den Junk-/Spam-Ordner verschieben (original.ts), nie löschen; nur in eigenen Postfächern.
 *   4. Kommt von einem abgemeldeten Absender nach mehr als 14 Tagen weiter Post: „ignoriert Abmeldung“ (keine Meldung).
 *   „Kein Spam“ nimmt den Absender von der Liste und holt seine Post zurück in die normale Bewertung.
 *
 * Sicherheit: Die Abmelde-Adresse stammt aus fremder Post (Grenze 5) — der Auftrag ist allein der Owner-Klick. Darum nur
 * HTTPS, nur öffentliche Adressen (kein Zugriff auf Dienste dieses Servers), höchstens drei Weiterleitungen, kurze Frist.
 */
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';

export type AbmeldeVariante = 'a' | 'b' | 'c' | 'd';
export type AbmeldeErgebnis = 'abgemeldet' | 'mail-gesendet' | 'nur-mail' | 'formular' | 'nicht-moeglich' | 'fehlgeschlagen' | 'fremdes-postfach' | 'offen';

export interface SpamEintrag {
  adresse: string;
  seit: string;
  von: string;
  /** Element, an dem der Owner „Spam“ geklickt hat. */
  element: string;
  quelle: string;
  titel: string;
  eigenesPostfach: boolean;
  abmeldung: { ergebnis: AbmeldeErgebnis; variante: AbmeldeVariante | null; zeit: string; code?: number; hinweis?: string };
  /** Verschieben in den Spam-Ordner: ja | schon im Spam | fremdes Postfach | nicht möglich: <Grund> */
  verschoben: string;
  /** Abmelde-Mail (Owner 22.12.2026 16:59): Zeit, Zieladresse, Absendepostfach. */
  abmeldeMail?: { zeit: string; an: string; postfach: string };
  /**
   * Umfang der Sperre (Owner 22.12.2026 18:00): „werbung“ = nur Mails mit Abmelde-Kopf (Massenversand) dieses Absenders;
   * Bestellbestätigung, Rechnung, Versandmeldung ohne Abmelde-Kopf laufen normal durch KI und Netz. „ganz“ = alle Post
   * des Absenders (Klick auf eine Mail ohne Abmelde-Kopf). Fehlt das Feld (Einträge vor 18:00), gilt `umfangVon`.
   */
  umfang?: SpamUmfang;
  /** Post nach der Abmeldung (für „ignoriert Abmeldung“). */
  spaetePost?: { anzahl: number; letzte: string };
}

export const IGNORIERT_NACH_TAGEN = 14;
/** Fremde Postfächer (Owner-Vorgabe 16:57): Eltern-GMX. Dort nur ausblenden, nie abmelden oder verschieben. */
export const FREMDE_QUELLEN = new Set(['gmx']);
export const istEigenesPostfach = (quelle: string) => !FREMDE_QUELLEN.has(quelle);

const datei = (zustand: string) => path.join(zustand, 'spam.json');

/** Reine Absenderadresse, klein (aus „Name <a@b.de>“ oder „a@b.de“); null ohne gültige Adresse. */
export function absenderAdresse(von: string | null | undefined): string | null {
  const a = String(/<([^>]+)>/.exec(String(von ?? ''))?.[1] ?? von ?? '').trim().toLowerCase();
  return /^[^@\s<>]+@[^@\s<>]+\.[a-z]{2,}$/.test(a) ? a : null;
}

export function ladeSpam(zustand: string): SpamEintrag[] {
  try { const j = JSON.parse(fs.readFileSync(datei(zustand), 'utf-8')); return Array.isArray(j?.eintraege) ? j.eintraege : []; } catch { return []; }
}
export function speichereSpam(zustand: string, eintraege: SpamEintrag[]): void {
  fs.mkdirSync(zustand, { recursive: true });
  const tmp = `${datei(zustand)}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, eintraege }, null, 2));
  fs.renameSync(tmp, datei(zustand));
}

/** Steht der Absender auf der Spam-Liste? (rein) */
export type SpamUmfang = 'werbung' | 'ganz';

/** Umfang eines Eintrags; ältere Einträge: Abmelde-Weg a–c bekannt → nur Werbung, „kein Abmelde-Kopf“ → ganz, sonst nur Werbung. */
export function umfangVon(x: Pick<SpamEintrag, 'umfang' | 'abmeldung'>): SpamUmfang {
  if (x.umfang) return x.umfang;
  return x.abmeldung.variante === 'd' && /kein Abmelde-Kopf/i.test(x.abmeldung.hinweis ?? '') ? 'ganz' : 'werbung';
}

/** Treffer der Sperre für eine eingehende Mail: „ganz“ immer, „werbung“ nur bei Massenversand (Abmelde-Kopf). */
export function spamTreffer(liste: SpamEintrag[], von: string | null | undefined, kopf?: Record<string, string> | null): SpamEintrag | null {
  const a = absenderAdresse(von);
  const x = a ? liste.find((y) => y.adresse === a) ?? null : null;
  if (!x) return null;
  return umfangVon(x) === 'ganz' || istMassenversand(kopf) ? x : null;
}

const abgemeldet = (x: SpamEintrag) => x.abmeldung.ergebnis === 'abgemeldet' || x.abmeldung.ergebnis === 'mail-gesendet';

/** Post eines Absenders nach der Abmeldung vermerken (rein; verändert den Eintrag). */
export function merkeSpaetePost(x: SpamEintrag, datum: string): void {
  if (!abgemeldet(x) || !datum || datum <= x.abmeldung.zeit) return;
  x.spaetePost = { anzahl: (x.spaetePost?.anzahl ?? 0) + 1, letzte: !x.spaetePost || datum > x.spaetePost.letzte ? datum : x.spaetePost.letzte };
}

/** „ignoriert Abmeldung“: abgemeldet und danach Post, die mehr als 14 Tage nach der Abmeldung kam (rein). */
export function ignoriertAbmeldung(x: SpamEintrag): boolean {
  if (!abgemeldet(x) || !x.spaetePost) return false;
  return Date.parse(x.spaetePost.letzte) - Date.parse(x.abmeldung.zeit) > IGNORIERT_NACH_TAGEN * 86_400_000;
}

// ── Abmelde-Kopf ─────────────────────────────────────────────────────────

export interface AbmeldeWeg { variante: AbmeldeVariante; url?: string; mailto?: string }

/** Variante a–d aus List-Unsubscribe / List-Unsubscribe-Post (rein). Nur HTTPS gilt als Web-Abmeldung. */
export function abmeldeWeg(kopf: { listUnsubscribe?: string | null; listUnsubscribePost?: string | null }): AbmeldeWeg {
  const roh = String(kopf.listUnsubscribe ?? '');
  const teile = [...roh.matchAll(/<\s*([^>]+?)\s*>/g)].map((m) => m[1].trim());
  /* Manche Absender lassen die spitzen Klammern weg. */
  if (!teile.length && roh.trim()) teile.push(...roh.split(',').map((s) => s.trim()).filter(Boolean));
  const https = teile.find((t) => /^https:\/\//i.test(t));
  const mailto = teile.find((t) => /^mailto:/i.test(t));
  /* Reihenfolge (Owner 22.12.2026 16:59): Ein-Klick per HTTPS, sonst mailto, sonst HTTPS ohne Ein-Klick. Die übrigen Wege
     stehen mit im Ergebnis — schlägt der erste fehl, versucht spamAusfuehren den nächsten. */
  const neben = { ...(https ? { url: https } : {}), ...(mailto ? { mailto } : {}) };
  if (https && /list-unsubscribe\s*=\s*one-click/i.test(String(kopf.listUnsubscribePost ?? ''))) return { variante: 'a', ...neben };
  if (mailto) return { variante: 'c', ...neben };
  if (https) return { variante: 'b', ...neben };
  return { variante: 'd' };
}

/** Öffentliche IP? Private, Loopback, Link-Local, CGNAT, ULA, Multicast und reservierte Netze sind gesperrt (rein). */
export function oeffentlicheIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 192 && b === 0) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    return true;
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase();
    if (x === '::' || x === '::1') return false;
    if (x.startsWith('::ffff:')) return oeffentlicheIp(x.slice(7));
    if (/^(fc|fd|fe8|fe9|fea|feb|ff)/.test(x)) return false;
    return true;
  }
  return false;
}

export type Nachschlagen = (host: string) => Promise<string[]>;
const dnsNachschlagen: Nachschlagen = async (host) => (await dns.lookup(host, { all: true })).map((r) => r.address);

/** Darf diese Adresse aufgerufen werden? Nur HTTPS, Standardport, Ziel ausschließlich öffentliche Adressen. */
export async function sichereAdresse(url: string, nachschlagen: Nachschlagen = dnsNachschlagen): Promise<string | null> {
  let u: URL;
  try { u = new URL(url); } catch { return 'Adresse ungültig'; }
  if (u.protocol !== 'https:') return 'nur HTTPS erlaubt';
  if (u.port && u.port !== '443') return 'Port nicht erlaubt';
  if (u.username || u.password) return 'Zugangsdaten in der Adresse';
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (/^localhost$|\.local$|\.internal$/i.test(host)) return 'interne Adresse';
  const ips = net.isIP(host) ? [host] : await nachschlagen(host).catch(() => []);
  if (!ips.length) return 'Name nicht auflösbar';
  if (!ips.every(oeffentlicheIp)) return 'Ziel ist keine öffentliche Adresse';
  return null;
}

/** Verlangt die Seite Eingaben? Jedes Formular mit sichtbaren Feldern oder Knopf gilt als „Eingabe nötig“ (rein). */
export function verlangtEingabe(html: string): boolean {
  return /<form\b/i.test(html) || /<input\b(?![^>]*type\s*=\s*["']?hidden)/i.test(html);
}

export interface AbmeldeAntwort { ergebnis: AbmeldeErgebnis; code?: number; hinweis?: string }

/**
 * Abmeldung ausführen (a: POST One-Click, b: ein GET). `abruf` ist im Test ein Doppel — kein echter Aufruf.
 * Weiterleitungen werden selbst verfolgt (höchstens drei), jedes Ziel wird erneut geprüft.
 */
export async function abmelden(weg: AbmeldeWeg, o: { abruf?: typeof fetch; nachschlagen?: Nachschlagen; zeitMs?: number } = {}): Promise<AbmeldeAntwort> {
  if (weg.variante === 'c') return { ergebnis: 'nur-mail', hinweis: 'Abmeldung nur per Mail möglich' };
  if (weg.variante === 'd' || !weg.url) return { ergebnis: 'nicht-moeglich', hinweis: 'kein Abmelde-Kopf' };
  const abruf = o.abruf ?? fetch;
  let url = weg.url;
  const post = weg.variante === 'a';
  for (let sprung = 0; sprung <= 3; sprung++) {
    const sperre = await sichereAdresse(url, o.nachschlagen);
    if (sperre) return { ergebnis: 'nicht-moeglich', hinweis: sperre };
    let r: Response;
    try {
      r = await abruf(url, {
        method: post ? 'POST' : 'GET', redirect: 'manual', signal: AbortSignal.timeout(o.zeitMs ?? 10_000),
        headers: { 'User-Agent': 'Mozilla/5.0 (Abmeldung)', ...(post ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
        ...(post ? { body: 'List-Unsubscribe=One-Click' } : {}),
      });
    } catch (x: any) { return { ergebnis: 'fehlgeschlagen', hinweis: String(x?.name === 'TimeoutError' ? 'Zeitüberschreitung' : x?.message ?? x).slice(0, 80) }; }
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
      url = new URL(r.headers.get('location')!, url).toString();
      continue;
    }
    if (r.status < 200 || r.status >= 300) return { ergebnis: 'fehlgeschlagen', code: r.status, hinweis: `Antwort ${r.status}` };
    if (post) return { ergebnis: 'abgemeldet', code: r.status };
    const typ = r.headers.get('content-type') ?? '';
    const text = /html/i.test(typ) ? (await r.text().catch(() => '')).slice(0, 200_000) : '';
    if (verlangtEingabe(text)) return { ergebnis: 'formular', code: r.status, hinweis: 'Seite verlangt Eingaben – nichts ausgefüllt' };
    return { ergebnis: 'abgemeldet', code: r.status };
  }
  return { ergebnis: 'fehlgeschlagen', hinweis: 'zu viele Weiterleitungen' };
}

/** Rückmeldung am Ort in einem Satz (Owner-Vorgabe 16:57). */
export function spamSatz(x: Pick<SpamEintrag, 'abmeldung' | 'eigenesPostfach' | 'umfang'>): string {
  const umfang = umfangVon(x) === 'ganz'
    ? 'Absender ganz gesperrt – auch Bestätigungen und Rechnungen von dieser Adresse'
    : 'nur Werbung gesperrt – Bestätigungen und Rechnungen dieses Absenders kommen weiter durch';
  if (!x.eigenesPostfach) return `Fremdes Postfach – nur in bikosoc ausgeblendet; ${umfang}`;
  if (x.abmeldung.ergebnis === 'abgemeldet') return `Abgemeldet; ${umfang}`;
  if (x.abmeldung.ergebnis === 'mail-gesendet') return `Abgemeldet (Abmelde-Mail gesendet); ${umfang}`;
  if (x.abmeldung.ergebnis === 'nur-mail') return `Abmeldung nur per Mail möglich; ${umfang}`;
  return `Abmeldung nicht möglich; ${umfang}`;
}

/** Ansicht für den Dashboard-Kasten „Spam“: jüngste Sperre zuerst, mit Kennzeichen „ignoriert Abmeldung“. */
export function spamListeAnsicht(zustand: string) {
  const eintraege = ladeSpam(zustand).sort((a, b) => b.seit.localeCompare(a.seit))
    .map((x) => ({ ...x, umfang: umfangVon(x), ignoriert: ignoriertAbmeldung(x), nurMail: x.abmeldung.ergebnis === 'nur-mail' }));
  return { anzahl: eintraege.length, eintraege };
}

/* ── Netz schweigt bei eindeutiger Werbung (Owner-Entscheidung 22.12.2026 18:00) ─────────────────────────────────────── */

/** Netz-Regeln, die bei Massenversand ohne Handlungsbedarf schweigen; Bank/Versicherung, Behörde, Betrag bleiben. */
export const NETZ_WERBUNG_STUMM = new Set(['Frist/Datum mit Aufforderung', 'Relative Frist', 'Beleg-Merkmal']);

/** Massenversand = Mail trägt einen Abmelde-Kopf (List-Unsubscribe). */
export function istMassenversand(kopf: Record<string, string> | null | undefined): boolean {
  return !!String(kopf?.['list-unsubscribe'] ?? '').trim();
}

/**
 * Still ablegen statt Prüfposition (rein): KI unwichtig, Abmelde-Kopf, vollständig gelesen, und jeder Netz-Treffer
 * gehört zu den drei stummen Regeln.
 */
export function werbungStill(o: { relevant: boolean; kopf?: Record<string, string> | null; unvollstaendig: string | null; netz: Array<{ grund: string }> }): boolean {
  return !o.relevant && !o.unvollstaendig && istMassenversand(o.kopf) && o.netz.length > 0 && o.netz.every((n) => NETZ_WERBUNG_STUMM.has(n.grund));
}
