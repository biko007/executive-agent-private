/**
 * sekretariat/original — das Schreiben hinter einem Element öffnen (Owner 03.12.2026).
 *
 * „Wenn der Vorgang eine Antwort auf Schreiben xy ist, dann sollte ich das Schreiben um
 * das es geht auch öffnen können.“ Die Akte speichert von jeder Mail nur Kopf und
 * Bewertung, von jedem Dokument den Pfad. Diese Datei holt das Original bei Bedarf
 * aus seiner Quelle — nur lesend, nichts wird verschoben, markiert oder kopiert:
 *
 *   Mail   m365 / data / rechnung / hans-dampf  Graph, Suche über die Message-ID
 *          yahoo / gmail / gmx                   IMAP readOnly (EXAMINE), Suche über die Message-ID
 *   Datei  dropbox                               Vollzugang (Kontowurzel)
 *          sharepoint / onedrive                 Graph, Item-ID aus dem Dokumentenregister
 *          icloud                                lokaler Spiegel ~/icloud-spiegel
 *
 * Ergebnis: `originalAnsicht` (Mailtext + Liste der Anhänge bzw. Dateiangabe) und
 * `originalDatei` (Bytes einer Datei oder eines Anhangs zum Öffnen im Browser).
 * Der Text ist Fremdtext; das Dashboard setzt ihn nur als Text ein.
 */
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { ImapFlow } from 'imapflow';
import { query } from '../../shared/db/index.js';
import { graphToken } from '../../shared/m365/index.js';
import { textAusKoerper } from '../mail-eingang/index.js';
import { textTeil, imapOrdnerUebergehen, kopfAusRoh } from '../mail-register/lesend.js';
import { dropboxVollzugang } from '../../adapters/dropbox-zugang.js';
import type { ElementStand } from './lauf.js';
import { istSmime, entpackeSmime, type Entpackt } from './smime.js';

const GRAPH = 'https://graph.microsoft.com/v1.0';
/** Größte Datei, die durchgereicht wird (Dashboard-Proxy, Telefon). */
export const DATEI_GRENZE = 25 * 1024 * 1024;

export class OriginalFehler extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export interface Anhang { nr: number; name: string; typ: string; groesse: number }
export interface OriginalAnsicht {
  element: string;
  art: 'mail' | 'datei';
  quelle: string;
  titel: string;
  von?: string;
  an?: string;
  datum?: string;
  /** Mailtext (Klartext); bei Dateien leer. */
  text?: string;
  anhaenge: Anhang[];
  /** Datei selbst öffnen (Dokumente) — dann ist `anhaenge` leer. */
  datei?: { name: string; typ: string };
}
export interface OriginalDatei { name: string; typ: string; inhalt: Buffer }

export const MAIL_GRAPH: Record<string, () => string> = {
  m365: () => 'juergen.bickel@bikolino.com',
  data: () => 'data@bikolino.com',
  rechnung: () => 'rechnung@bikolino.com',
  'hans-dampf': () => process.env.HANS_DAMPF_POSTFACH || 'hans.dampf@bikolino.com',
};
const env = (k: string) => process.env[k] ?? '';

/** Quelle (m365, data, rechnung, hans-dampf, yahoo, gmail, gmx) zu einer Postfachadresse, sonst null. Für gesendete Mails
    ohne Element (gesendet-offen.json), die „Nicht zugeordnet“ zeigt (Owner 25.12.2026, Mail-Vorschau). */
export function quelleVonPostfach(adresse: string): string | null {
  const a = String(adresse ?? '').trim().toLowerCase();
  if (!a) return null;
  for (const [q, f] of Object.entries(MAIL_GRAPH)) if (f().toLowerCase() === a) return q;
  for (const [q, k] of [['yahoo', 'YAHOO_USER'], ['gmail', 'GMAIL_USER'], ['gmx', 'GMX_USER']] as const) if (env(k).toLowerCase() === a) return q;
  if (/@yahoo\./.test(a)) return 'yahoo';
  if (/@(gmail|googlemail)\./.test(a)) return 'gmail';
  if (/@gmx\./.test(a)) return 'gmx';
  return null;
}

const TYPEN: Record<string, string> = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', heic: 'image/heic',
  txt: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8', md: 'text/plain; charset=utf-8', eml: 'message/rfc822',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};
export function typVon(name: string, vorgabe = 'application/octet-stream'): string {
  return TYPEN[(name.split('.').pop() ?? '').toLowerCase()] ?? vorgabe;
}

/** Gibt es das Element in sek_elemente? (Gesendete Mails aus gesendet-offen.json haben keins.) */
export async function elementBekannt(id: string): Promise<boolean> {
  const { rows } = await query('SELECT 1 FROM sek_elemente WHERE id = $1', [id]);
  return rows.length > 0;
}
async function element(id: string): Promise<ElementStand> {
  if (!/^[md]-[0-9a-f]{6,16}$/.test(id)) throw new OriginalFehler(400, 'ELEMENT_UNGUELTIG', 'Element-Kennung ungültig');
  const { rows } = await query<{ daten: ElementStand }>('SELECT daten FROM sek_elemente WHERE id = $1', [id]);
  if (!rows[0]) throw new OriginalFehler(404, 'ELEMENT_UNBEKANNT', 'Element unbekannt');
  return rows[0].daten;
}

// ── Graph ───────────────────────────────────────────────────────────────

async function graph(url: string, prefer?: string): Promise<Response> {
  const token = await graphToken(env('M365_TENANT_ID'), env('M365_CLIENT_ID'), env('M365_CLIENT_SECRET'));
  return fetch(url, { headers: { Authorization: `Bearer ${token}`, ...(prefer ? { Prefer: prefer } : {}) }, signal: AbortSignal.timeout(60_000) });
}
async function graphJson(url: string, prefer?: string): Promise<any> {
  const r = await graph(url, prefer);
  if (!r.ok) throw new OriginalFehler(r.status === 404 ? 404 : 502, 'QUELLE', `Graph ${r.status}`);
  return r.json();
}
async function graphBytes(url: string): Promise<Buffer> {
  const r = await graph(url);
  if (!r.ok) throw new OriginalFehler(r.status === 404 ? 404 : 502, 'QUELLE', `Graph ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

export async function graphMailId(postfach: string, messageId: string): Promise<string> {
  const wert = messageId.trim().replace(/'/g, "''");
  const j = await graphJson(`${GRAPH}/users/${encodeURIComponent(postfach)}/messages?$select=id&$top=1`
    + `&$filter=${encodeURIComponent(`internetMessageId eq '${wert}'`)}`);
  const id = j?.value?.[0]?.id;
  if (!id) throw new OriginalFehler(404, 'NICHT_GEFUNDEN', 'Mail im Postfach nicht (mehr) gefunden');
  return String(id);
}

const adressen = (l: any[] = []) => l.map((x) => x?.emailAddress?.address).filter(Boolean).join(', ');

// ── IMAP (nur lesend) ───────────────────────────────────────────────────

interface ImapOrt { pfad: string; uid: string }
/** Fundort je Element — die Suche über alle Ordner dauert, das Ergebnis ändert sich selten. */
const imapOrte = new Map<string, ImapOrt>();
/** Ordner, die für eine Mail schon ohne Treffer durchsucht sind — gilt nur bis zum Ende einer Suche (Neuverbindung, s. mitImap). */
const imapOhneTreffer = new Map<string, Set<string>>();
/** Ort einer Mail vormerken (Massenlesen, KI-first-Probe 17.12.2026): `imapFinde` prüft dann zuerst nur diesen Ordner,
    statt bis zu 38 Ordner zu durchsuchen. Ein falscher Eintrag schadet nicht — dann wird wie bisher gesucht. */
export function merkeImapOrt(kennung: string, pfad: string, uid: string): void { imapOrte.set(kennung, { pfad, uid }); }

function imapZugang(quelle: string) {
  if (quelle === 'yahoo') return { host: env('YAHOO_IMAP_HOST') || 'imap.mail.yahoo.com', port: Number(env('YAHOO_IMAP_PORT') || 993), user: env('YAHOO_USER'), pass: env('YAHOO_APP_PASSWORD') };
  /* GMX Eltern (Owner 08.12.2026) — ebenfalls nur EXAMINE. */
  if (quelle === 'gmx') return { host: env('GMX_IMAP_HOST') || 'imap.gmx.net', port: Number(env('GMX_IMAP_PORT') || 993), user: env('GMX_USER'), pass: env('GMX_PASSWORD') };
  return { host: 'imap.gmail.com', port: 993, user: env('GMAIL_USER'), pass: env('GMAIL_APP_PASSWORD') };
}

export async function mitImap<T>(quelle: string, f: (c: ImapFlow) => Promise<T>): Promise<T> {
  const z = imapZugang(quelle);
  if (!z.user || !z.pass) throw new OriginalFehler(503, 'NICHT_KONFIGURIERT', `${quelle} nicht konfiguriert`);
  /* GMX trennt die Verbindung nach rund zehn Ordnersuchen (Befund 24.12.2026, Pflichtfall m-364ca73c: jede weitere
     Ordnersuche scheiterte, die Mail galt als „vorübergehend nicht erreichbar“ statt „nicht gefunden“). Bricht die
     Verbindung mitten in der Suche weg, beginnt f mit neuer Verbindung erneut; schon ohne Treffer durchsuchte Ordner
     überspringt imapFinde dann (höchstens zwei neue Verbindungen). */
  for (let versuch = 0; ; versuch++) {
    const c = new ImapFlow({ host: z.host, port: z.port, secure: true, auth: { user: z.user, pass: z.pass }, logger: false, socketTimeout: 60_000 });
    c.on('error', () => { /* der laufende Befehl wirft selbst */ });
    await c.connect();
    try { return await f(c); } catch (x: any) {
      if (x?.code !== 'VERBINDUNG_WEG' || versuch >= 2) throw x;
    } finally { await c.logout().catch(() => {}); }
  }
}

/** Ordner, in denen gesucht wird — Posteingang und Ablagen zuerst, Gmail nur „Alle Nachrichten“. */
async function suchOrdner(c: ImapFlow, quelle: string): Promise<string[]> {
  const liste = (await c.list()).filter((o) => !o.flags?.has('\\Noselect') && !imapOrdnerUebergehen(o));
  if (quelle === 'gmail') {
    const alle = liste.find((o) => o.specialUse === '\\All');
    return alle ? [alle.path] : ['INBOX'];
  }
  const rang = (p: string) => (/^inbox$/i.test(p) ? 0 : /ablage/i.test(p) ? 1 : 2);
  return liste.map((o) => o.path).sort((a, b) => rang(a) - rang(b) || b.localeCompare(a));
}

/** In genau einem Ordner nach der Mail suchen (Tag ±1, Absender, dann Message-ID im Umschlag); UID oder null. */
export async function imapSucheIn(c: ImapFlow, pfad: string, e: ElementStand): Promise<string | null> {
  const mid = String(e.messageId ?? '').trim();
  /* Yahoo beantwortet SEARCH HEADER Message-ID nicht verlässlich (Befund 03.12.2026). Darum:
     Kandidaten über Tag (±1) und Absender, dann die Message-ID im Umschlag vergleichen. */
  const tag = new Date(e.datum);
  const seit = new Date(tag.getTime() - 86_400_000);
  const bis = new Date(tag.getTime() + 2 * 86_400_000);
  const ohneKlammer = (s: string) => s.trim().replace(/^<|>$/g, '').toLowerCase();
  const sperre = await c.getMailboxLock(pfad, { readOnly: true });
  try {
    const kriterien: any = { since: seit, before: bis };
    if (/@/.test(e.von)) kriterien.from = e.von;
    const uids = await c.search(kriterien, { uid: true });
    if (!uids || !uids.length) return null;
    /* Erst alle Umschläge lesen, dann vergleichen: ein vorzeitiges Verlassen der
       fetch-Schleife bricht in imapflow die Verbindung ab (Befund 03.12.2026). */
    const umschlaege = await c.fetchAll(uids.slice(-200), { uid: true, envelope: true }, { uid: true });
    const m = umschlaege.find((x) => ohneKlammer(String(x.envelope?.messageId ?? '')) === ohneKlammer(mid));
    return m ? String(m.uid) : null;
  } finally { sperre.release(); }
}

async function imapFinde(c: ImapFlow, e: ElementStand): Promise<ImapOrt> {
  const bekannt = imapOrte.get(e.kennung);
  const mid = String(e.messageId ?? '').trim();
  if (!mid) throw new OriginalFehler(404, 'NICHT_GEFUNDEN', 'Mail ohne Message-ID');
  const pruefe = (pfad: string) => imapSucheIn(c, pfad, e);
  /* Yahoo antwortet unter Last mit „NO [SERVERBUG] … try again later“ (Befund 17.12.2026, KI-first-Messung: 7 von 48
     Pflichtmails galten als „nicht gefunden“, lagen aber in INBOX bzw. Ablage/2026). Ein solcher Ordnerfehler wird
     zweimal wiederholt; bleibt er, heißt das Ergebnis „vorübergehend nicht erreichbar“ (503), nie „nicht gefunden“. */
  let ordnerFehler = 0;
  const geprueft = imapOhneTreffer.get(e.kennung) ?? new Set<string>();
  imapOhneTreffer.set(e.kennung, geprueft);
  const versuche = async (pfad: string): Promise<string | null> => {
    for (let i = 0; i < 3; i++) {
      try { const uid = await pruefe(pfad); if (!uid) geprueft.add(pfad); return uid; } catch {
        if (!c.usable) throw new OriginalFehler(503, 'VERBINDUNG_WEG', 'Postfach vorübergehend nicht erreichbar (Verbindung unterbrochen)');
        if (i < 2) await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
      }
    }
    ordnerFehler++;
    return null;
  };
  const fertig = <T>(x: T): T => { imapOhneTreffer.delete(e.kennung); return x; };
  if (bekannt && !geprueft.has(bekannt.pfad) && await versuche(bekannt.pfad)) return fertig(bekannt);
  for (const pfad of await suchOrdner(c, e.quelle)) {
    if (geprueft.has(pfad)) continue;
    const uid = await versuche(pfad);
    if (uid) { const ort = { pfad, uid }; imapOrte.set(e.kennung, ort); return fertig(ort); }
  }
  imapOhneTreffer.delete(e.kennung);
  if (ordnerFehler) throw new OriginalFehler(503, 'POSTFACH_FEHLER', `Postfach vorübergehend nicht erreichbar (${ordnerFehler} Ordner mit Serverfehler)`);
  throw new OriginalFehler(404, 'NICHT_GEFUNDEN', 'Mail im Postfach nicht (mehr) gefunden');
}

/** Blätter einer Bodystructure, die Anhänge sind (mit Dateiname oder disposition=attachment). */
export function imapAnhaenge(knoten: any): Array<Anhang & { part: string }> {
  const raus: Array<Anhang & { part: string }> = [];
  const geh = (n: any) => {
    if (!n) return;
    if (Array.isArray(n.childNodes) && n.childNodes.length) { for (const k of n.childNodes) geh(k); return; }
    const name = n.dispositionParameters?.filename ?? n.parameters?.name;
    const disp = String(n.disposition ?? '').toLowerCase();
    if (!name && disp !== 'attachment') return;
    if (disp === 'inline' && /^image\//i.test(String(n.type ?? ''))) return;   // Logos in der Signatur
    raus.push({ nr: raus.length + 1, part: String(n.part ?? '1'), name: String(name ?? `anhang-${raus.length + 1}`),
      typ: String(n.type ?? 'application/octet-stream'), groesse: Number(n.size ?? 0) });
  };
  geh(knoten);
  return raus;
}

/* Ohne maxBytes: Yahoo liefert bei einer Teilanforderung (BODY.PEEK[n]<0.max>) gekürzte
   Anhänge (Befund 03.12.2026: 48 KB statt 418 KB). Die Größe wird vorher an der
   Bodystructure geprüft; hier nur noch nachträglich begrenzt. */
async function imapTeil(c: ImapFlow, uid: string, part: string, max: number): Promise<Buffer> {
  /* Yahoo liefert unter Last gelegentlich keinen Inhalt (Befund 17.12.2026: „undefined is not an object (evaluating
     'content')“, 21 Fälle der 90-Tage-Probe, beim zweiten Abruf lesbar): einmal wiederholen, dann klar melden. */
  let r: any = await c.download(uid, part, { uid: true });
  if (!r?.content) { await new Promise((w) => setTimeout(w, 1500)); r = await c.download(uid, part, { uid: true }); }
  if (!r?.content) throw new OriginalFehler(503, 'POSTFACH_FEHLER', 'Postfach lieferte keinen Inhalt (vorübergehend)');
  const content = r.content;
  const stuecke: Buffer[] = [];
  let laenge = 0;
  for await (const s of content) {
    const b = Buffer.isBuffer(s) ? s : Buffer.from(s);
    laenge += b.length;
    if (laenge > max) throw new OriginalFehler(413, 'ZU_GROSS', 'Teil größer als erlaubt');
    stuecke.push(b);
  }
  return Buffer.concat(stuecke);
}

// ── Dokumente ───────────────────────────────────────────────────────────

function belegPfad(e: ElementStand): string {
  const i = e.beleg.indexOf(':');
  return i > 0 ? e.beleg.slice(i + 1) : e.beleg;
}

async function registerEintrag(quelle: string, kennung: string): Promise<{ id: string; pfad: string } | null> {
  const datei = path.join(os.homedir(), '.openclaw', 'workspace', 'artifacts', 'personal', 'doc-register', `${quelle}.jsonl`);
  if (!fs.existsSync(datei)) return null;
  let treffer: { id: string; pfad: string } | null = null;
  for (const zeile of fs.readFileSync(datei, 'utf-8').split('\n')) {
    if (!zeile.includes(kennung)) continue;
    try { const j = JSON.parse(zeile); if (j.kennung === kennung) treffer = { id: String(j.id), pfad: String(j.pfad) }; } catch { /* Zeile kaputt */ }
  }
  return treffer;
}

async function sharepointLaufwerk(): Promise<string> {
  const { rows } = await query<{ drive_id: string }>(`SELECT drive_id, count(*) n FROM sharepoint_files
    WHERE missing_since IS NULL AND site_name <> 'OneDrive' AND drive_name = 'Dokumente' GROUP BY 1 ORDER BY 2 DESC LIMIT 1`);
  if (!rows[0]) throw new OriginalFehler(503, 'QUELLE', 'SharePoint-Laufwerk unbekannt');
  return rows[0].drive_id;
}

async function dateiHolen(e: ElementStand): Promise<OriginalDatei> {
  const pfad = belegPfad(e);
  const name = path.basename(pfad) || e.titel;
  let inhalt: Buffer;
  if (e.quelle === 'dropbox') {
    const v = dropboxVollzugang((k) => process.env[k]);
    if (!v) throw new OriginalFehler(503, 'NICHT_KONFIGURIERT', 'Dropbox nicht konfiguriert');
    try { inhalt = await v.adapter.downloadFile(pfad); }
    catch { throw new OriginalFehler(404, 'NICHT_GEFUNDEN', 'Datei in Dropbox nicht (mehr) unter diesem Pfad'); }
  } else if (e.quelle === 'sharepoint' || e.quelle === 'onedrive') {
    const basis = e.quelle === 'sharepoint' ? `${GRAPH}/drives/${await sharepointLaufwerk()}` : `${GRAPH}/users/${encodeURIComponent('juergen.bickel@bikolino.com')}/drive`;
    const reg = await registerEintrag(e.quelle, e.kennung);
    try {
      if (!reg) throw new Error('kein Registereintrag');
      inhalt = await graphBytes(`${basis}/items/${encodeURIComponent(reg.id)}/content`);
    } catch {
      /* Datei verschoben oder umbenannt? Dann noch einmal über den Pfad. */
      inhalt = await graphBytes(`${basis}/root:${pfad.split('/').map(encodeURIComponent).join('/')}:/content`);
    }
  } else if (e.quelle === 'icloud') {
    const wurzel = path.join(os.homedir(), 'icloud-spiegel');
    const ziel = path.resolve(wurzel, '.' + (pfad.startsWith('/') ? pfad : `/${pfad}`));
    if (!ziel.startsWith(wurzel + path.sep)) throw new OriginalFehler(400, 'PFAD_UNGUELTIG', 'Pfad außerhalb des Spiegels');
    if (!fs.existsSync(ziel)) throw new OriginalFehler(404, 'NICHT_GEFUNDEN', 'Datei nicht im iCloud-Spiegel');
    inhalt = fs.readFileSync(ziel);
  } else throw new OriginalFehler(400, 'QUELLE_UNBEKANNT', `Quelle ${e.quelle} ohne Dateizugriff`);
  if (inhalt.length > DATEI_GRENZE) throw new OriginalFehler(413, 'ZU_GROSS', 'Datei größer als 25 MB');
  return { name, typ: typVon(name), inhalt };
}

// ── Öffentlich ──────────────────────────────────────────────────────────

/** `elementId` oder das Element selbst (im Lauf ist es noch nicht gespeichert). */
export async function originalAnsicht(elementId: string | ElementStand): Promise<OriginalAnsicht> {
  const e = typeof elementId === 'string' ? await element(elementId) : elementId;
  const basis = { element: e.kennung, quelle: e.quelle, titel: e.titel };
  if (e.typ !== 'mail') {
    const name = path.basename(belegPfad(e)) || e.titel;
    return { ...basis, art: 'datei', von: e.von, datum: e.datum, anhaenge: [], datei: { name, typ: typVon(name) } };
  }
  if (MAIL_GRAPH[e.quelle]) {
    const postfach = MAIL_GRAPH[e.quelle]();
    const id = await graphMailId(postfach, String(e.messageId ?? ''));
    const u = `${GRAPH}/users/${encodeURIComponent(postfach)}/messages/${encodeURIComponent(id)}`;
    const m = await graphJson(`${u}?$select=subject,from,toRecipients,ccRecipients,receivedDateTime,body`, 'outlook.body-content-type="text"');
    const a = await graphJson(`${u}/attachments?$select=id,name,contentType,size,isInline`);
    const liste = (a?.value ?? []).filter((x: any) => !x.isInline && x['@odata.type'] === '#microsoft.graph.fileAttachment');
    const anhaenge: Anhang[] = liste
      .map((x: any, i: number) => ({ nr: i + 1, name: String(x.name ?? `anhang-${i + 1}`), typ: String(x.contentType ?? typVon(String(x.name ?? ''))), groesse: Number(x.size ?? 0) }));
    /* S/MIME (Owner 17.12.2026, SWT 0001-ARV-2026-21568): Die Teile im Container erscheinen als weitere Anhänge
       (Nummern hinter den echten), der Text im Container ersetzt einen leeren Mailtext. */
    let text = String(m?.body?.content ?? '').trim();
    const innen = await smimeInhalt(u, liste);
    if (innen) {
      innenAnhaenge(innen).forEach((t, i) => anhaenge.push({ nr: liste.length + i + 1, name: t.name, typ: t.typ, groesse: t.inhalt.length }));
      if (text.replace(/\s+/g, ' ').length < 40 || /smime|signiert|signed/i.test(text)) text = `${text}\n${innen.text}`.trim();
    }
    return { ...basis, art: 'mail', von: m?.from?.emailAddress?.address ?? e.von, an: [adressen(m?.toRecipients), adressen(m?.ccRecipients)].filter(Boolean).join(' · cc ')
      , datum: m?.receivedDateTime ?? e.datum, titel: m?.subject ?? e.titel, text: text.slice(0, 60_000), anhaenge };
  }
  if (e.quelle === 'yahoo' || e.quelle === 'gmail' || e.quelle === 'gmx') {
    return mitImap(e.quelle, async (c) => {
      const ort = await imapFinde(c, e);
      const sperre = await c.getMailboxLock(ort.pfad, { readOnly: true });
      try {
        const m = await c.fetchOne(ort.uid, { uid: true, envelope: true, bodyStructure: true }, { uid: true });
        if (!m) throw new OriginalFehler(404, 'NICHT_GEFUNDEN', 'Mail nicht gefunden');
        const teil = textTeil(m.bodyStructure);
        const roh = teil ? (await imapTeil(c, ort.uid, teil.part, 5_000_000)).toString('utf-8') : '';
        const an = (m.envelope?.to ?? []).map((x: any) => x.address).filter(Boolean).join(', ');
        return { ...basis, art: 'mail' as const, von: String(m.envelope?.from?.[0]?.address ?? e.von), an,
          datum: m.envelope?.date ? new Date(m.envelope.date).toISOString() : e.datum, titel: String(m.envelope?.subject ?? e.titel),
          text: (teil?.html ? textAusKoerper(roh, 'html') : roh).trim().slice(0, 60_000),
          anhaenge: imapAnhaenge(m.bodyStructure).map(({ part: _p, ...rest }) => rest) };
      } finally { sperre.release(); }
    });
  }
  throw new OriginalFehler(400, 'QUELLE_UNBEKANNT', `Quelle ${e.quelle} ohne Mailzugriff`);
}

/** Inhalt eines S/MIME-Containers der Mail (Graph-URL der Nachricht) oder null, wenn keiner da ist / er sich nicht öffnen lässt. */
async function smimeInhalt(nachrichtUrl: string, liste: any[]): Promise<Entpackt | null> {
  const c = liste.find((x: any) => istSmime(String(x.name ?? ''), String(x.contentType ?? '')));
  if (!c || Number(c.size ?? 0) > DATEI_GRENZE) return null;
  try {
    const roh = await graphBytes(`${nachrichtUrl}/attachments/${encodeURIComponent(c.id)}/$value`);
    const r = entpackeSmime(roh);
    return r.teile.length || r.text ? r : null;
  } catch { return null; }
}
/** Echte Anhänge im Container (ohne eingebettete Bilder des Mailtexts). */
const innenAnhaenge = (r: Entpackt) => r.teile.filter((t) => !t.eingebettet);

/** Datei (Dokument) oder Anhang Nr. `anhang` (ab 1) einer Mail. */
export async function originalDatei(elementId: string | ElementStand, anhang?: number): Promise<OriginalDatei> {
  const e = typeof elementId === 'string' ? await element(elementId) : elementId;
  if (e.typ !== 'mail') return dateiHolen(e);
  if (!anhang || anhang < 1) throw new OriginalFehler(400, 'ANHANG_FEHLT', 'Anhang-Nummer fehlt');
  if (MAIL_GRAPH[e.quelle]) {
    const postfach = MAIL_GRAPH[e.quelle]();
    const id = await graphMailId(postfach, String(e.messageId ?? ''));
    const u = `${GRAPH}/users/${encodeURIComponent(postfach)}/messages/${encodeURIComponent(id)}/attachments`;
    const a = await graphJson(`${u}?$select=id,name,contentType,size,isInline`);
    const liste = (a?.value ?? []).filter((x: any) => !x.isInline && x['@odata.type'] === '#microsoft.graph.fileAttachment');
    const x = liste[anhang - 1];
    if (!x && anhang > liste.length) {
      const innen = await smimeInhalt(u.replace(/\/attachments$/, ''), liste);
      const t = innen ? innenAnhaenge(innen)[anhang - liste.length - 1] : undefined;
      if (t) return { name: t.name, typ: t.typ, inhalt: t.inhalt };
    }
    if (!x) throw new OriginalFehler(404, 'ANHANG_UNBEKANNT', 'Anhang nicht gefunden');
    if (Number(x.size ?? 0) > DATEI_GRENZE) throw new OriginalFehler(413, 'ZU_GROSS', 'Anhang größer als 25 MB');
    const inhalt = await graphBytes(`${u}/${encodeURIComponent(x.id)}/$value`);
    return { name: String(x.name), typ: String(x.contentType || typVon(String(x.name))), inhalt };
  }
  if (e.quelle === 'yahoo' || e.quelle === 'gmail' || e.quelle === 'gmx') {
    return mitImap(e.quelle, async (c) => {
      const ort = await imapFinde(c, e);
      const sperre = await c.getMailboxLock(ort.pfad, { readOnly: true });
      try {
        const m = await c.fetchOne(ort.uid, { uid: true, bodyStructure: true }, { uid: true });
        const x = m ? imapAnhaenge(m.bodyStructure)[anhang - 1] : undefined;
        if (!x) throw new OriginalFehler(404, 'ANHANG_UNBEKANNT', 'Anhang nicht gefunden');
        if (x.groesse * 0.75 > DATEI_GRENZE) throw new OriginalFehler(413, 'ZU_GROSS', 'Anhang größer als 25 MB');   // Base64-Größe
        const inhalt = await imapTeil(c, ort.uid, x.part, DATEI_GRENZE);
        return { name: x.name, typ: x.typ.includes('/') ? x.typ : typVon(x.name), inhalt };
      } finally { sperre.release(); }
    });
  }
  throw new OriginalFehler(400, 'QUELLE_UNBEKANNT', `Quelle ${e.quelle} ohne Mailzugriff`);
}

/**
 * Das Schreiben, auf das der Vorgang antwortet: das jüngste eingegangene Element
 * (nicht vom Owner gesendet). Bei einem Vorgang aus einem Dokument ist es das Dokument.
 */
/* Eigene Absender: was von hier aus geschrieben wurde, ist nie „das Schreiben, um das es geht“
   (Befund 03.12.2026: die gesendete Antwort von Hans Dampf stand statt der Hotelmail oben). */
const EIGENE_ABSENDER = /^(juergen\.bickel|data|rechnung|hans\.dampf)@bikolino\.com$|^jbickel2@(yahoo\.de|protonmail\.com)$|^biko1001@gmail\.com$|^(klaus|waltraud)\.bickel@gmx\.de$/i;
export function istEigenerAbsender(von?: string | null): boolean {
  const adresse = String(von ?? '').match(/[^\s<>"]+@[^\s<>"]+/)?.[0] ?? '';
  return EIGENE_ABSENDER.test(adresse) || (!!process.env.HANS_DAMPF_POSTFACH && adresse.toLowerCase() === process.env.HANS_DAMPF_POSTFACH.toLowerCase());
}
export function bezugsschreiben<T extends { datum: string; richtung?: string; von?: string }>(elemente: T[]): T | null {
  const ein = elemente.filter((e) => e.richtung !== 'gesendet' && !istEigenerAbsender(e.von)).sort((a, b) => (a.datum < b.datum ? 1 : -1));
  return ein[0] ?? null;
}

// ── PDF-Anhänge lesen (Owner 07.12.2026: „wir müssen immer die PDF-Anhänge lesen“) ──

/** Text eines PDFs über pdftotext (erste `seiten` Seiten, Layout erhalten); leer ohne Textebene. */
export function pdfText(pdf: Buffer | Uint8Array, seiten = 6): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anhang-'));
  try {
    fs.writeFileSync(path.join(dir, 'a.pdf'), pdf);
    const r = spawnSync('pdftotext', ['-f', '1', '-l', String(seiten), '-layout', '-q', path.join(dir, 'a.pdf'), '-'], { timeout: 20_000, encoding: 'utf-8' });
    return r.error ? '' : String(r.stdout ?? '');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** Bildanhänge, die gelesen werden (Muster wie lauf.ts BILD_ANHANG / DEKOR_BILD). */
export const BILD_ANHANG_NAME = /\.(jpe?g|png|gif|webp)$/i;
export const DEKOR_BILD_NAME = /^(image|logo|icon|banner|bild|img_?\d|outlook|signature|signatur|footer|header|spacer)/i;

/**
 * Inhalt aller PDF-Anhänge einer Mail (höchstens `maxDateien`), je mit Kopfzeile „--- Anhang <Name> ---“.
 * Befund 07.12.2026 (Hilliger-Heizöl): Die Bewertung sah nur „hier ist die Rechnung“, Lieferort, Betrag
 * und Lieferant standen nur im PDF. Nur lesend aus der Quelle; ein nicht lesbarer Anhang wird benannt,
 * damit die Bewertung weiß, dass etwas fehlt.
 */
export async function pdfAnhaengeText(e: ElementStand, o: { maxDateien?: number; seiten?: number;
  /** Abschrift für PDFs ohne Textebene (Owner 17.12.2026), z. B. belegdaten.ts `bildAbschrift`. */
  bildText?: (pdf: Buffer) => Promise<string>;
  /** Inhalt von Bildanhängen (Fotos, Bildschirmfotos; KI-first 17.12.2026), z. B. belegdaten.ts `bildDateiText`. */
  bildDatei?: (bild: Buffer) => Promise<string> } = {}): Promise<string> {
  if (e.typ !== 'mail') return '';
  const a = await originalAnsicht(e);
  const alle = a.anhaenge.filter((x) => /\.pdf$/i.test(x.name) || /pdf/i.test(x.typ));
  const pdfs = alle.slice(0, o.maxDateien ?? 5);
  const teile: string[] = [];
  /* Bildanhänge ohne Dekor (Logos, Signaturbilder) — dieselbe Abgrenzung wie lauf.ts inhaltUnvollstaendig. */
  const bilder = o.bildDatei ? a.anhaenge.filter((x) => BILD_ANHANG_NAME.test(x.name) && !DEKOR_BILD_NAME.test(x.name)).slice(0, 5) : [];
  for (const x of bilder) {
    try {
      const d = await originalDatei(e, x.nr);
      const t = (await o.bildDatei!(Buffer.from(d.inhalt))).trim();
      teile.push(`--- Anhang ${x.name} ---\n${t ? `(Bildinhalt)\n${t}` : '(nicht lesbar: Bild nicht gelesen)'}`);
    } catch (err: any) {
      teile.push(`--- Anhang ${x.name} ---\n(nicht lesbar: ${String(err?.message ?? err).slice(0, 80)})`);
    }
  }
  /* KI-first (17.12.2026): Was über die Grenze hinaus nicht gelesen wird, steht im Text — dann gilt die Mail als
     „nicht vollständig gelesen“ und wird nie still abgelegt (lauf.ts inhaltUnvollstaendig). */
  if (alle.length > pdfs.length) teile.push(`(weitere ${alle.length - pdfs.length} PDF-Anhänge nicht gelesen)`);
  for (const x of pdfs) {
    try {
      const d = await originalDatei(e, x.nr);
      let t = pdfText(d.inhalt, o.seiten ?? 6).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
      if (t.length < 40 && o.bildText) {
        const b = (await o.bildText(Buffer.from(d.inhalt)).catch(() => '')).trim();
        if (b) t = `(Bildabschrift, PDF ohne Textebene)\n${b}`;
      }
      teile.push(`--- Anhang ${x.name} ---\n${t || '(PDF ohne Textebene — Scan, nicht lesbar)'}`);
    } catch (err: any) {
      teile.push(`--- Anhang ${x.name} ---\n(nicht lesbar: ${String(err?.message ?? err).slice(0, 80)})`);
    }
  }
  return teile.join('\n\n');
}

// ── Spam (Owner 22.12.2026 16:56/16:57): Abmelde-Kopf lesen und Mail suchen, nur lesend ──────────────────────────────
/* Das Verschieben in den Spam-Ordner liegt in spam-postfach.ts — diese Datei bleibt nur lesend (statischer Test). */

export interface AbmeldeKopf { listUnsubscribe: string | null; listUnsubscribePost: string | null;
  /** Adressen, an die die Mail ging (To, Cc, Delivered-To, X-Original-To) — für die Abmelde-Mail „von der Adresse, an die der Newsletter ging“. */
  an?: string[] }

const adressenAus = (...werte: Array<string | null | undefined>): string[] =>
  [...new Set(werte.flatMap((w) => String(w ?? '').match(/[^\s<>",;:]+@[^\s<>",;]+\.[a-z]{2,}/gi) ?? []).map((a) => a.toLowerCase()))];

/** List-Unsubscribe-Kopfzeilen einer Mail (Graph bzw. IMAP, nur lesend). */
export async function abmeldeKopf(e: ElementStand): Promise<AbmeldeKopf> {
  const postfach = MAIL_GRAPH[e.quelle]?.();
  if (postfach) {
    const id = await graphMailId(postfach, String(e.messageId ?? ''));
    const j = await graphJson(`${GRAPH}/users/${encodeURIComponent(postfach)}/messages/${encodeURIComponent(id)}?$select=internetMessageHeaders`);
    const h = (n: string) => (j?.internetMessageHeaders ?? []).find((x: any) => String(x?.name).toLowerCase() === n)?.value ?? null;
    return { listUnsubscribe: h('list-unsubscribe'), listUnsubscribePost: h('list-unsubscribe-post'),
      an: adressenAus(h('to'), h('cc'), h('delivered-to'), h('x-original-to')) };
  }
  if (!['yahoo', 'gmail', 'gmx'].includes(e.quelle)) throw new OriginalFehler(400, 'KEINE_MAIL', 'Keine Mailquelle');
  return mitImap(e.quelle, async (c) => {
    const ort = await imapFindeAuchSpam(c, e);
    const sperre = await c.getMailboxLock(ort.pfad, { readOnly: true });
    try {
      /* Ganzer Kopf: Yahoo liefert bei HEADER.FIELDS nur eine Leerzeile (Probe 22.12.2026). */
      const m = await c.fetchOne(ort.uid, { headers: true }, { uid: true });
      const roh = Buffer.isBuffer((m as any)?.headers) ? (m as any).headers.toString('utf-8') : String((m as any)?.headers ?? '');
      const k = kopfAusRoh(roh);
      return { listUnsubscribe: k['list-unsubscribe'] ?? null, listUnsubscribePost: k['list-unsubscribe-post'] ?? null,
        an: adressenAus(k['to'], k['cc'], k['delivered-to'], k['x-original-to']) };
    } finally { sperre.release(); }
  });
}

/** Wie imapFinde, dazu der Spam-Ordner (dorthin sortiert der Anbieter Werbung oft selbst; Probe 22.12.2026: 8 von 25). */
export async function imapFindeAuchSpam(c: ImapFlow, e: ElementStand, junk?: string | null): Promise<ImapOrt> {
  try { return await imapFinde(c, e); } catch (x: any) {
    if (x?.code !== 'NICHT_GEFUNDEN') throw x;
    const j = junk === undefined ? await imapJunkOrdner(c) : junk;
    const uid = j ? await imapSucheIn(c, j, e) : null;
    if (!uid) throw x;
    return { pfad: j!, uid };
  }
}

export async function imapJunkOrdner(c: ImapFlow): Promise<string | null> {
  const liste = await c.list();
  return liste.find((o) => o.specialUse === '\\Junk')?.path
    ?? liste.find((o) => /^(bulk|bulk mail|spam|junk|\[gmail\]\/spam)$/i.test(o.path.split('/').pop() ?? o.path))?.path ?? null;
}
