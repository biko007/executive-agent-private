/**
 * hans-dampf/lesen — Lesewerkzeuge des Gesprächsagenten, alle LIVE (Bauauftrag 15.12.2026).
 *
 * Owner 15.12.2026 16:47: „Wir wollen doch hier einen gescheiten Bot aufbauen und nicht alles hier
 * einschränken.“ Darum liest Hans Dampf alles selbst nach. Grenzen, die bleiben:
 *   - Datenbank nur über einen eigenen Pool: Rolle `hd_lesen` (HD_POSTGRES_URL), bis dahin die
 *     Hauptrolle mit `default_transaction_read_only=on` — jede Schreibanweisung bricht ab.
 *   - Graph nur GET, IMAP nur EXAMINE (readOnly), Dropbox nur search/download.
 *   - Feste Abfragen, keine freie SQL, keine Shell.
 *   - Familienkonten nie (account_type 'familie', Owner 29.11.2026), keine vollen IBANs (C5).
 *   - Wiki-Seiten mit Sperrvermerk (`sensitive`) nie.
 * Dateien zum Senden landen 24 Std. in artifacts/personal/hans-dampf/dateien (Telegram-Versand im Werkzeug).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import pg from 'pg';
import { ImapFlow } from 'imapflow';
import { query as hauptQuery } from '../../shared/db/index.js';
import { graphToken } from '../../shared/m365/index.js';
import { wartegruende } from '../sekretariat/index.js';

const env = (k: string) => (process.env[k] ?? '').trim();
const HOME = os.homedir();
const EA = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..');

export const HD_ZUSTAND = path.join(HOME, '.openclaw', 'workspace', 'artifacts', 'personal', 'hans-dampf');
export const HD_DATEIEN = path.join(HD_ZUSTAND, 'dateien');

// ── Datenbank (nur lesend) ──────────────────────────────────────────────

let lesePool: pg.Pool | null = null;
/** Lesende Abfrage. In Tests über den bewachten Hauptpool (C1), sonst eigener Pool „nur lesen“. */
export async function q<T = any>(sql: string, a: unknown[] = []): Promise<T[]> {
  if (process.env.OPENCLAW_TEST === '1' || process.env.NODE_ENV === 'test') return (await hauptQuery(sql, a)).rows as T[];
  if (!lesePool) {
    lesePool = new pg.Pool({
      connectionString: env('HD_POSTGRES_URL') || env('POSTGRES_URL'), max: 3,
      options: '-c default_transaction_read_only=on -c statement_timeout=20000',
    });
  }
  return (await lesePool.query(sql, a)).rows as T[];
}
/** Welche Rolle liest gerade (für Report und Grundinformation). */
export const leseRolle = () => (env('HD_POSTGRES_URL') ? 'hd_lesen' : 'openclaw (nur lesen)');

export function woerter(s: unknown): string[] {
  return String(s ?? '').split(/[\s,;]+/).map((w) => w.trim()).filter((w) => w.length > 1).slice(0, 6);
}
/** ILIKE je Wort über einen Ausdruck; alle Wörter müssen vorkommen. */
export function alleWoerter(ausdruck: string, such: unknown, start: number): { sql: string; args: string[] } {
  const w = woerter(such);
  if (!w.length) return { sql: 'true', args: [] };
  return { sql: w.map((_, i) => `${ausdruck} ILIKE $${start + i}`).join(' AND '), args: w.map((x) => `%${x}%`) };
}
const tag = (d: any) => (d ? new Date(d).toISOString().slice(0, 10) : null);

/** C5: volle IBANs nie an das Modell — nur Land und letzte 4. Gilt für jede Werkzeugantwort. */
const IBAN = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,3})?\b/g;
export function ibanKuerzen(text: string): string {
  return text.replace(IBAN, (m) => `${m.slice(0, 2)}…${m.replace(/\s/g, '').slice(-4)}`);
}

// ── Graph ───────────────────────────────────────────────────────────────

const GRAPH = 'https://graph.microsoft.com/v1.0';
/** Die M365-Postfächer, die bikosoc kennt (SYSTEMHANDBUCH 4.2). */
export const M365_POSTFAECHER = ['juergen.bickel@bikolino.com', 'data@bikolino.com', 'hans.dampf@bikolino.com', 'rechnung@bikolino.com'];
export const IMAP_POSTFAECHER = ['yahoo', 'gmail', 'gmx'];

async function gget(url: string, extra: Record<string, string> = {}): Promise<Response> {
  const tok = await graphToken(env('M365_TENANT_ID'), env('M365_CLIENT_ID'), env('M365_CLIENT_SECRET'));
  return fetch(url.startsWith('http') ? url : GRAPH + url, { headers: { Authorization: `Bearer ${tok}`, ...extra }, signal: AbortSignal.timeout(45_000) });
}
async function gjson(url: string, extra: Record<string, string> = {}): Promise<any> {
  const r = await gget(url, extra);
  if (!r.ok) throw new Error(`Graph ${r.status}`);
  return r.json();
}
const ordnerNamen = new Map<string, string>();
async function ordner(postfach: string, id: string): Promise<string> {
  const k = postfach + id;
  if (!ordnerNamen.has(k)) ordnerNamen.set(k, await gjson(`/users/${postfach}/mailFolders/${id}?$select=displayName`).then((j) => j.displayName).catch(() => '?'));
  return ordnerNamen.get(k)!;
}
const adr = (l: any[] = []) => l.map((x) => x?.emailAddress?.address).filter(Boolean);

async function m365Suche(postfach: string, such: string) {
  const s = such.replace(/"/g, '');
  const j = await gjson(`/users/${postfach}/messages?$search=${encodeURIComponent(`"${s}"`)}&$top=15`
    + '&$select=id,subject,from,toRecipients,sentDateTime,receivedDateTime,isDraft,hasAttachments,parentFolderId');
  const out: any[] = [];
  for (const m of j.value ?? []) {
    out.push({ postfach, id: m.id, ordner: await ordner(postfach, m.parentFolderId), entwurf: m.isDraft, datum: m.sentDateTime ?? m.receivedDateTime,
      von: m.from?.emailAddress?.address, an: adr(m.toRecipients), betreff: m.subject, anhang: m.hasAttachments });
  }
  return out;
}

// ── IMAP (nur EXAMINE) ──────────────────────────────────────────────────

function imapZugang(quelle: string) {
  if (quelle === 'yahoo') return { host: env('YAHOO_IMAP_HOST') || 'imap.mail.yahoo.com', port: Number(env('YAHOO_IMAP_PORT') || 993), user: env('YAHOO_USER'), pass: env('YAHOO_APP_PASSWORD') };
  if (quelle === 'gmx') return { host: env('GMX_IMAP_HOST') || 'imap.gmx.net', port: Number(env('GMX_IMAP_PORT') || 993), user: env('GMX_USER'), pass: env('GMX_PASSWORD') };
  return { host: 'imap.gmail.com', port: 993, user: env('GMAIL_USER'), pass: env('GMAIL_APP_PASSWORD') };
}
async function mitImap<X>(quelle: string, f: (c: ImapFlow) => Promise<X>): Promise<X> {
  const z = imapZugang(quelle);
  if (!z.user || !z.pass) throw new Error(`${quelle} nicht eingerichtet`);
  const c = new ImapFlow({ host: z.host, port: z.port, secure: true, auth: { user: z.user, pass: z.pass }, logger: false, socketTimeout: 40_000 });
  c.on('error', () => { /* der laufende Befehl wirft selbst */ });
  await c.connect();
  try { return await f(c); } finally { await c.logout().catch(() => {}); }
}
async function imapOrdner(c: ImapFlow, quelle: string): Promise<string[]> {
  const l = (await c.list()).filter((o: any) => !o.flags?.has('\\Noselect'));
  if (quelle === 'gmail') { const a = l.find((o: any) => o.specialUse === '\\All'); return a ? [a.path] : ['INBOX']; }
  return l.map((o: any) => o.path);
}
async function imapSuche(quelle: string, such: string) {
  return mitImap(quelle, async (c) => {
    const out: any[] = [];
    const w = woerter(such);
    for (const p of await imapOrdner(c, quelle)) {
      const lock = await c.getMailboxLock(p, { readOnly: true });
      try {
        /* Yahoo/GMX: Suche nur nach dem ersten Wort serverseitig, die übrigen prüft der Umschlag. */
        const uids = ((await c.search({ or: [{ subject: w[0] ?? such }, { from: w[0] ?? such }, { to: w[0] ?? such }] } as any, { uid: true })) || []) as number[];
        if (!uids.length) continue;
        /* Erst alle Umschläge holen, dann filtern: vorzeitiges Verlassen bricht imapflow ab (Befund 03.12.2026). */
        for (const m of await c.fetchAll(uids.slice(-10), { uid: true, envelope: true }, { uid: true })) {
          const e: any = m.envelope ?? {};
          const t = `${e.subject ?? ''} ${(e.from ?? []).map((x: any) => x.address).join(' ')} ${(e.to ?? []).map((x: any) => x.address).join(' ')}`.toLowerCase();
          if (!w.every((x) => t.includes(x.toLowerCase()))) continue;
          out.push({ postfach: quelle, id: `${p}|${m.uid}`, ordner: p, datum: e.date ? new Date(e.date).toISOString() : null,
            von: e.from?.[0]?.address, an: (e.to ?? []).map((x: any) => x.address), betreff: e.subject });
        }
      } catch { /* Ordner ohne Suche: übergehen */ } finally { lock.release(); }
    }
    return out;
  });
}
function imapTeile(k: any, out: any[] = []): any[] {
  if (!k) return out;
  if (k.childNodes) for (const x of k.childNodes) imapTeile(x, out);
  else if (k.disposition === 'attachment' || k.dispositionParameters?.filename || k.parameters?.name) {
    out.push({ part: k.part, name: k.dispositionParameters?.filename || k.parameters?.name, groesse: k.size });
  }
  return out;
}

// ── Dropbox (nur search/download) ───────────────────────────────────────

let dbxTok: { t: string; bis: number } | null = null;
async function dbxToken(): Promise<string> {
  if (dbxTok && dbxTok.bis > Date.now()) return dbxTok.t;
  const r = await fetch('https://api.dropboxapi.com/oauth2/token', { method: 'POST',
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: env('DROPBOX_REFRESH_TOKEN'), client_id: env('DROPBOX_APP_KEY') }) });
  const j: any = await r.json();
  if (!j.access_token) throw new Error('Dropbox-Anmeldung fehlgeschlagen');
  dbxTok = { t: j.access_token, bis: Date.now() + (Number(j.expires_in) - 120) * 1000 };
  return dbxTok.t;
}
/** Dropbox-API-Arg muss ASCII sein (Umlaute als \\uXXXX). */
const apiArg = (o: unknown) => JSON.stringify(o).replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

// ── iCloud-Spiegel (Dateinamen, stündlich neu) ──────────────────────────

const ICLOUD = path.join(HOME, 'icloud-spiegel');
let icloud: { pfad: string; geaendert: string }[] = [];
let icloudStand = 0;
function icloudListe() {
  if (Date.now() - icloudStand < 3_600_000 && icloud.length) return icloud;
  const raus: typeof icloud = [];
  const geh = (d: string) => {
    let l: fs.Dirent[] = [];
    try { l = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of l) {
      if (e.name.startsWith('.')) continue;
      const p = `${d}/${e.name}`;
      if (e.isDirectory()) geh(p);
      else if (e.isFile()) { let m = ''; try { m = tag(fs.statSync(p).mtime) ?? ''; } catch { /* weg */ } raus.push({ pfad: p.slice(ICLOUD.length), geaendert: m }); }
    }
  };
  geh(ICLOUD);
  icloud = raus; icloudStand = Date.now();
  return icloud;
}

// ── Datei zum Senden ablegen (mit Text) ─────────────────────────────────

export interface AbgelegteDatei { pfad: string; name: string; groesse: number; text: string }
export function ablegen(name: string, inhalt: Buffer, dir = HD_DATEIEN): AbgelegteDatei {
  if (inhalt.length > 45 * 1024 * 1024) throw new Error('Datei größer als 45 MB, Telegram nimmt sie nicht');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  /* Kopien von Originalen nur für den Versand: höchstens 24 Std. aufbewahren. */
  for (const f of fs.readdirSync(dir)) {
    try { if (Date.now() - fs.statSync(path.join(dir, f)).mtimeMs > 86_400_000) fs.unlinkSync(path.join(dir, f)); } catch { /* egal */ }
  }
  const sauber = name.replace(/[/\\\0]/g, '_').slice(0, 150) || 'datei';
  const p = path.join(dir, `${Date.now()}-${sauber}`);
  fs.writeFileSync(p, inhalt, { mode: 0o600 });
  let text = '';
  if (/\.pdf$/i.test(sauber)) {
    /* Feste Befehlszeile, erste 6 Seiten (wie sekretariat/original.ts pdfText). */
    const r = spawnSync('pdftotext', ['-f', '1', '-l', '6', '-layout', '-q', p, '-'], { timeout: 20_000, encoding: 'utf-8' });
    text = r.error ? '' : String(r.stdout ?? '');
  } else if (/\.(md|txt|csv|json|eml)$/i.test(sauber)) text = inhalt.toString('utf8');
  return { pfad: p, name: sauber, groesse: inhalt.length, text: text.trim() ? text.slice(0, 9000) : '(kein lesbarer Text, z. B. Scan ohne Textebene)' };
}

// ── Wissen ──────────────────────────────────────────────────────────────

const HANDBUCH = path.join(EA, 'docs', 'SYSTEMHANDBUCH.md');
const REPORTS = path.join(HOME, 'bikosoc-spec');
const abschnitte = (t: string) => t.split(/\n(?=#{1,4} )/);

// ── Die Lesefunktionen ──────────────────────────────────────────────────

type P = Record<string, any>;
const NICHT_AKTIV = `('erledigt','abgelegt')`;
const KEINE_TESTDATEN = `daten->'testdaten' IS NULL AND daten->'zusammengefuehrtIn' IS NULL`;

export const LESEN: Record<string, (p: P) => Promise<any>> = {
  async vorgang_suchen(p) {
    /* Owner 15.12.2026: ruhende Vorgänge nur auf Nachfrage — dann mit Datum. */
    if (p.ruhende) {
      const w = alleWoerter(`concat_ws(' ', kurz, objekt, daten->>'titel', daten->>'kurzfassung')`, p.suchtext, 1);
      const r = await q(`SELECT kurz, daten->>'titel' titel, daten->'ruhen'->>'wiedervorlage' ruht_bis, daten->'ruhen'->>'bedingung' bedingung,
          coalesce(daten->'ruhen'->>'art', 'bedingung') art FROM sek_vorgaenge
        WHERE status = 'ruhend' AND ${w.sql} AND ${KEINE_TESTDATEN} ORDER BY daten->'ruhen'->>'wiedervorlage' NULLS LAST LIMIT 40`, w.args);
      return { datenstand: 'live', ruhende: r.length, treffer: r };
    }
    if (!String(p.suchtext ?? '').trim()) return { fehler: 'suchtext fehlt (oder ruhende=true)' };
    const w = alleWoerter(`concat_ws(' ', kurz, objekt, daten->>'titel', daten->>'kurzfassung', daten->>'begruendung')`, p.suchtext, 1);
    const sql = (alle: boolean) => `SELECT kurz, status, frist, daten->>'titel' titel, daten->'ruhen'->>'wiedervorlage' ruht_bis, updated_at FROM sek_vorgaenge
      WHERE ${w.sql} AND ${KEINE_TESTDATEN}${alle ? '' : ` AND status NOT IN ${NICHT_AKTIV}`} ORDER BY updated_at DESC LIMIT 12`;
    let r = await q(sql(!!p.auch_erledigte), w.args);
    let hinweis: string | null = null;
    if (!r.length && !p.auch_erledigte) { r = await q(sql(true), w.args); if (r.length) hinweis = 'Kein offener Vorgang; das sind erledigte oder abgelegte.'; }
    return { datenstand: 'live', hinweis, treffer: r.map((v) => ({ ...v, frist: tag(v.frist), updated_at: tag(v.updated_at) })) };
  },
  async vorgang_stand(p) {
    const [v] = await q(`SELECT id, kurz, status, objekt, mandant, frist, daten, updated_at FROM sek_vorgaenge WHERE lower(kurz) = lower($1) OR id = $1`, [p.kurz]);
    if (!v) return { fehler: `Kein Vorgang "${p.kurz}". Erst vorgang_suchen.` };
    const d = v.daten ?? {};
    const el = await q(`SELECT id, datum, daten->>'quelle' quelle, daten->>'richtung' richtung, daten->>'von' von, daten->>'titel' titel, daten->>'typ' typ
      FROM sek_elemente WHERE vorgang = $1 ORDER BY datum DESC LIMIT 15`, [v.id]);
    const er = await q(`SELECT zeit, art, akteur, left(text, 300) text FROM sek_ereignisse WHERE vorgang = $1 ORDER BY zeit DESC LIMIT 10`, [v.id]);
    const sch = await q(`SELECT art, status, left(inhalt::text, 400) inhalt FROM sek_schritte WHERE vorgang = $1 AND status NOT IN ('erledigt','verworfen') ORDER BY id DESC LIMIT 5`, [v.id]);
    return { datenstand: 'live', kurz: v.kurz, kennung: v.id, status: v.status, objekt: v.objekt, mandant: v.mandant, frist: tag(v.frist), stand: tag(v.updated_at),
      titel: d.titel, kurzfassung: d.kurzfassung, naechster_schritt: d.naechsterSchritt, wartet_auf: d.wartetAuf,
      /* Owner 17.12.2026: offen, aber es fehlt nur Externes (Bankumsatz, Lastschrift, Kartenbelastung) — mit Datumsvorschlag für „Wartet…“. */
      wartegrund: (await wartegruende([{ ...d, kennung: v.id, status: v.status }], new Date().toISOString().slice(0, 10)).catch(() => new Map())).get(v.id) ?? null,
      ruht: v.status === 'ruhend' && d.ruhen ? { bis: d.ruhen.wiedervorlage, art: d.ruhen.art ?? 'bedingung', bedingung: d.ruhen.bedingung } : null, geweckt: d.geweckt ?? null, begruendung: d.begruendung,
      abschluss: d.abschluss, zahlung: d.zahlung, buchung: d.buchung, offene_schritte: sch, elemente: el, verlauf: er };
  },
  async mail_suchen(p) {
    const such = String(p.suchtext ?? '').trim();
    if (!such) return { fehler: 'suchtext fehlt' };
    const ziele = p.postfach ? [String(p.postfach)] : [...M365_POSTFAECHER, ...IMAP_POSTFAECHER];
    const erg: any[] = []; const fehler: string[] = [];
    await Promise.all(ziele.map(async (z) => {
      try { erg.push(...(M365_POSTFAECHER.includes(z) ? await m365Suche(z, such) : IMAP_POSTFAECHER.includes(z) ? await imapSuche(z, such) : [])); }
      catch (e: any) { fehler.push(`${z}: ${String(e?.message ?? e).slice(0, 80)}`); }
    }));
    erg.sort((a, b) => String(b.datum).localeCompare(String(a.datum)));
    return { durchsucht: ziele, nicht_erreichbar: fehler, treffer: erg.length, liste: erg.slice(0, 25) };
  },
  async mail_lesen(p) {
    if (M365_POSTFAECHER.includes(p.postfach)) {
      const b = `/users/${p.postfach}/messages/${encodeURIComponent(p.id)}`;
      const m = await gjson(`${b}?$select=subject,from,toRecipients,ccRecipients,sentDateTime,receivedDateTime,isDraft,body,parentFolderId`, { Prefer: 'outlook.body-content-type="text"' });
      const a = await gjson(`${b}/attachments?$select=id,name,size,contentType`).catch(() => ({ value: [] }));
      return { postfach: p.postfach, ordner: await ordner(p.postfach, m.parentFolderId), entwurf: m.isDraft, gesendet: m.sentDateTime, empfangen: m.receivedDateTime,
        von: m.from?.emailAddress?.address, an: adr(m.toRecipients), cc: adr(m.ccRecipients), betreff: m.subject,
        text: String(m.body?.content ?? '').slice(0, 8000), anhaenge: (a.value ?? []).map((x: any, i: number) => ({ nr: i + 1, name: x.name, groesse: x.size })) };
    }
    if (!IMAP_POSTFAECHER.includes(p.postfach)) return { fehler: 'postfach unbekannt' };
    const [pfad, uid] = String(p.id).split('|');
    return mitImap(p.postfach, async (c) => {
      const lock = await c.getMailboxLock(pfad, { readOnly: true });
      try {
        const m: any = await c.fetchOne(uid, { envelope: true, bodyStructure: true, source: { maxLength: 400_000 } } as any, { uid: true });
        const roh = String(m?.source ?? '');
        const koerper = roh.split(/\r?\n\r?\n/).slice(1).join('\n\n').replace(/<[^>]+>/g, ' ');
        return { postfach: p.postfach, ordner: pfad, datum: m?.envelope?.date, von: m?.envelope?.from?.[0]?.address, an: (m?.envelope?.to ?? []).map((x: any) => x.address),
          betreff: m?.envelope?.subject, text: koerper.slice(0, 8000), anhaenge: imapTeile(m?.bodyStructure).map((x, i) => ({ nr: i + 1, name: x.name, groesse: x.groesse })) };
      } finally { lock.release(); }
    });
  },
  async mail_anhang_holen(p) {
    const nr = Number(p.nr ?? 1);
    if (M365_POSTFAECHER.includes(p.postfach)) {
      const b = `/users/${p.postfach}/messages/${encodeURIComponent(p.id)}/attachments`;
      const a = await gjson(`${b}?$select=id,name,size`);
      const x = a.value?.[nr - 1];
      if (!x) return { fehler: `Anhang ${nr} gibt es nicht` };
      const r = await gget(`${b}/${x.id}/$value`);
      if (!r.ok) throw new Error(`Graph ${r.status}`);
      return ablegen(x.name, Buffer.from(await r.arrayBuffer()));
    }
    if (!IMAP_POSTFAECHER.includes(p.postfach)) return { fehler: 'postfach unbekannt' };
    const [pfad, uid] = String(p.id).split('|');
    return mitImap(p.postfach, async (c) => {
      const lock = await c.getMailboxLock(pfad, { readOnly: true });
      try {
        const m: any = await c.fetchOne(uid, { bodyStructure: true }, { uid: true });
        const t = imapTeile(m?.bodyStructure)[nr - 1];
        if (!t) return { fehler: `Anhang ${nr} gibt es nicht` };
        const { content } = await c.download(uid, t.part, { uid: true });
        const teile: Buffer[] = [];
        for await (const s of content) teile.push(s as Buffer);
        return ablegen(t.name, Buffer.concat(teile));
      } finally { lock.release(); }
    });
  },
  async datei_suchen(p) {
    const such = String(p.suchtext ?? '');
    const quellen = p.quelle ? [String(p.quelle)] : ['sharepoint', 'dropbox', 'icloud'];
    const out: any = { durchsucht: quellen, nicht_erreichbar: [] as string[] };
    if (quellen.includes('sharepoint')) {
      const w = alleWoerter('path', such, 1);
      out.sharepoint = (await q(`SELECT id, name, path, site_name, web_url, last_modified_at FROM sharepoint_files
          WHERE missing_since IS NULL AND ${w.sql} ORDER BY last_modified_at DESC NULLS LAST LIMIT 15`, w.args))
        .map((d) => ({ quelle: 'sharepoint', id: String(d.id), name: d.name, ordner: d.path, ablage: d.site_name, geaendert: tag(d.last_modified_at), link: d.web_url }));
    }
    if (quellen.includes('dropbox')) {
      try {
        const r = await fetch('https://api.dropboxapi.com/2/files/search_v2', { method: 'POST',
          headers: { Authorization: `Bearer ${await dbxToken()}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: such, options: { max_results: 15, file_status: 'active' } }) });
        const j: any = await r.json();
        out.dropbox = (j.matches ?? []).map((m: any) => m.metadata?.metadata).filter((m: any) => m?.['.tag'] === 'file')
          .map((m: any) => ({ quelle: 'dropbox', id: m.id, name: m.name, ordner: m.path_display, geaendert: tag(m.server_modified) }));
      } catch (e: any) { out.nicht_erreichbar.push(`dropbox: ${String(e?.message ?? e).slice(0, 80)}`); }
    }
    if (quellen.includes('icloud')) {
      const w = woerter(such).map((x) => x.toLowerCase());
      out.icloud = icloudListe().filter((d) => w.every((x) => d.pfad.toLowerCase().includes(x))).sort((a, b) => b.geaendert.localeCompare(a.geaendert))
        .slice(0, 15).map((d) => ({ quelle: 'icloud', id: d.pfad, name: path.basename(d.pfad), ordner: d.pfad, geaendert: d.geaendert }));
    }
    return out;
  },
  async datei_holen(p) {
    if (p.quelle === 'sharepoint') {
      const [d] = await q(`SELECT name, path, drive_id, graph_item_id, web_url FROM sharepoint_files WHERE id = $1`, [Number(p.id)]);
      if (!d) return { fehler: 'Datei unbekannt' };
      const r = await gget(d.graph_item_id ? `/drives/${d.drive_id}/items/${d.graph_item_id}/content`
        : `/drives/${d.drive_id}/root:/${String(d.path).split('/').map(encodeURIComponent).join('/')}:/content`);
      /* Rückfall: der Link zum Öffnen, wenn Graph nicht liefert. */
      if (!r.ok) return { fehler: `Abruf fehlgeschlagen (Graph ${r.status})`, link: d.web_url };
      return ablegen(d.name, Buffer.from(await r.arrayBuffer()));
    }
    if (p.quelle === 'dropbox') {
      const r = await fetch('https://content.dropboxapi.com/2/files/download', { method: 'POST',
        headers: { Authorization: `Bearer ${await dbxToken()}`, 'Dropbox-API-Arg': apiArg({ path: p.id }) } });
      if (!r.ok) return { fehler: `Dropbox ${r.status}` };
      const meta = JSON.parse(r.headers.get('dropbox-api-result') ?? '{}');
      return ablegen(meta.name ?? 'datei', Buffer.from(await r.arrayBuffer()));
    }
    if (p.quelle === 'icloud') {
      const voll = path.resolve(ICLOUD + '/' + String(p.id));
      if (!voll.startsWith(ICLOUD + '/')) return { fehler: 'Pfad ungültig' };
      return ablegen(path.basename(voll), fs.readFileSync(voll));
    }
    return { fehler: 'quelle: sharepoint | dropbox | icloud' };
  },
  async bank_konten() {
    const k = await q(`SELECT a.display_name konto, a.current_balance saldo, a.currency, a.last_sync_at FROM banking_accounts a
      WHERE a.status = 'active' AND coalesce(a.account_type,'') <> 'familie' ORDER BY a.id`);
    /* Summen rechnet die Datenbank, nie das Modell (Befund Trockenlauf 15.12.2026). */
    const summen = await q(`SELECT a.currency waehrung, sum(a.current_balance) FILTER (WHERE a.current_balance > 0) guthaben,
        sum(a.current_balance) FILTER (WHERE a.current_balance < 0) schulden, sum(a.current_balance) saldo, count(a.current_balance)::int konten
      FROM banking_accounts a WHERE a.status = 'active' AND coalesce(a.account_type,'') <> 'familie' GROUP BY a.currency`);
    return { datenstand: 'live', hinweis: 'ohne Familienkonten; Summen gerechnet von der Datenbank, nicht selbst nachrechnen', konten: k, summen };
  },
  async bank_umsaetze(p) {
    const a: unknown[] = [];
    const bed = ['t.duplicate_of IS NULL', `coalesce(a.account_type,'') <> 'familie'`];
    if (p.suchtext) { const w = alleWoerter(`concat_ws(' ', t.counterparty_name, t.reference)`, p.suchtext, a.length + 1); bed.push(w.sql); a.push(...w.args); }
    if (p.von) { a.push(p.von); bed.push(`t.booking_date >= $${a.length}`); }
    if (p.bis) { a.push(p.bis); bed.push(`t.booking_date <= $${a.length}`); }
    if (p.betrag != null && p.betrag !== '') { a.push(Math.abs(Number(p.betrag))); bed.push(`abs(t.amount) BETWEEN $${a.length}::numeric - 0.01 AND $${a.length}::numeric + 0.01`); }
    if (p.konto) { a.push(`%${p.konto}%`); bed.push(`a.display_name ILIKE $${a.length}`); }
    /* Sortierung im Werkzeug, damit „größte Abbuchungen“ über ALLE Treffer gilt, nicht nur über die 30 neuesten. */
    const ORDNUNG: Record<string, string> = {
      neueste: 't.booking_date DESC, t.id DESC', groesste_abbuchung: 't.amount ASC, t.booking_date DESC', groesster_eingang: 't.amount DESC, t.booking_date DESC',
    };
    const ordnung = ORDNUNG[String(p.sortierung ?? 'neueste')] ?? ORDNUNG.neueste;
    if (p.sortierung === 'groesste_abbuchung') bed.push('t.amount < 0');
    if (p.sortierung === 'groesster_eingang') bed.push('t.amount > 0');
    const r = await q(`SELECT t.booking_date datum, t.amount betrag, t.currency, t.counterparty_name gegenseite, left(t.reference, 160) zweck, a.display_name konto
      FROM banking_transactions t JOIN banking_accounts a ON a.id = t.account_id WHERE ${bed.join(' AND ')} ORDER BY ${ordnung} LIMIT 30`, a);
    const [z] = await q(`SELECT count(*)::int anzahl, sum(t.amount) FILTER (WHERE t.amount > 0) eingang, sum(t.amount) FILTER (WHERE t.amount < 0) ausgang
      FROM banking_transactions t JOIN banking_accounts a ON a.id = t.account_id WHERE ${bed.join(' AND ')}`, a);
    return { datenstand: 'live', hinweis: `ohne Familienkonten; höchstens 30 (${String(p.sortierung ?? 'neueste')}); Summen über ALLE Treffer von der Datenbank`,
      treffer_gesamt: z.anzahl, summe_eingang: z.eingang, summe_ausgang: z.ausgang, liste: r.map((x) => ({ ...x, datum: tag(x.datum) })) };
  },
  async kalender(p) {
    const von = p.von ? new Date(p.von) : new Date();
    const bis = p.bis ? new Date(p.bis) : new Date(von.getTime() + 14 * 86_400_000);
    const j = await gjson(`/users/${env('M365_USER') || M365_POSTFAECHER[0]}/calendarView?startDateTime=${von.toISOString()}&endDateTime=${bis.toISOString()}`
      + '&$top=60&$orderby=start/dateTime&$select=subject,start,end,location,isAllDay', { Prefer: 'outlook.timezone="Europe/Berlin"' });
    let l = (j.value ?? []).map((e: any) => ({ titel: e.subject, beginn: e.start?.dateTime?.slice(0, 16), ende: e.end?.dateTime?.slice(0, 16), ganztag: e.isAllDay, ort: e.location?.displayName || undefined }));
    if (p.suchtext) { const w = woerter(p.suchtext).map((x) => x.toLowerCase()); l = l.filter((e: any) => w.every((x) => `${e.titel} ${e.ort ?? ''}`.toLowerCase().includes(x))); }
    return { zeitzone: 'Europe/Berlin', von: tag(von), bis: tag(bis), termine: l };
  },
  async wissen_suchen(p) {
    /* Paket 2: Hybridsuche über hd_wissen (Volltext + pg_trgm + Vektor). Leerer Speicher → bisherige Suche. */
    const { hybridSuche } = await import('./wissen.js');
    const quellen = p.quelle ? [String(p.quelle)] : ['report', 'handbuch', 'wiki'];
    const h = await hybridSuche(String(p.suchtext ?? ''), { quellen, von: p.von, bis: p.bis, anzahl: 12 }).catch(() => null);
    if (h?.treffer.length) {
      return { treffer: h.treffer.map((t) => ({ art: t.quelle, id: t.id, titel: t.titel, datum: t.datum, auszug: t.auszug, gefunden_ueber: t.wege.join(', ') })),
        suche: h.vektor ? 'Volltext + Schreibweise + Bedeutung' : 'Volltext + Schreibweise (Bedeutungssuche kommt mit pgvector)',
        hinweis: 'Mit wissen_lesen (art, id) den ganzen Text lesen.' };
    }
    const w = woerter(p.suchtext).map((x) => x.toLowerCase());
    const ws = alleWoerter(`concat_ws(' ', title, body_md)`, p.suchtext, 1);
    const wiki = await q(`SELECT slug id, title titel, category, left(regexp_replace(body_md, '\\s+', ' ', 'g'), 200) auszug FROM wiki_pages
      WHERE NOT coalesce(sensitive, false) AND ${ws.sql} ORDER BY updated_at DESC LIMIT 8`, ws.args);
    const handbuch = abschnitte(fs.readFileSync(HANDBUCH, 'utf8')).map((a, i) => ({ id: String(i), titel: a.split('\n')[0].replace(/^#+\s*/, ''), a }))
      .filter((x) => w.every((y) => x.a.toLowerCase().includes(y))).slice(0, 6).map(({ id, titel }) => ({ id, titel }));
    const reports: any[] = [];
    for (const f of fs.readdirSync(REPORTS).filter((x) => x.endsWith('.md')).sort().reverse()) {
      if (reports.length >= 8) break;
      const t = fs.readFileSync(path.join(REPORTS, f), 'utf8');
      const l = t.toLowerCase();
      if (w.every((y) => l.includes(y) || f.toLowerCase().includes(y))) reports.push({ id: f, titel: (t.match(/^titel:\s*(.+)$/m)?.[1] ?? f).slice(0, 90) });
    }
    return { wiki, handbuch, reports };
  },
  async wissen_lesen(p) {
    if (p.art === 'wiki') {
      const [x] = await q(`SELECT title, body_md, updated_at FROM wiki_pages WHERE slug = $1 AND NOT coalesce(sensitive,false)`, [p.id]);
      return x ? { titel: x.title, stand: tag(x.updated_at), text: String(x.body_md).slice(0, 12000) } : { fehler: 'Seite unbekannt oder gesperrt' };
    }
    if (p.art === 'handbuch') { const a = abschnitte(fs.readFileSync(HANDBUCH, 'utf8'))[Number(p.id)]; return a ? { text: a.slice(0, 12000) } : { fehler: 'Abschnitt unbekannt' }; }
    if (p.art === 'report') {
      const v = path.join(REPORTS, path.basename(String(p.id)));
      return fs.existsSync(v) ? { text: fs.readFileSync(v, 'utf8').slice(0, 12000) } : { fehler: 'Report unbekannt' };
    }
    return { fehler: 'art: wiki | handbuch | report' };
  },
  async erinnern(p) {
    /* Gedächtnis: Entscheidungen/Merksätze (append-only, ersetzte ausgeblendet) und frühere Gespräche, Volltext/pg_trgm. */
    const w = alleWoerter(`coalesce(thema,'') || ' ' || wortlaut`, p.suchtext, 1);
    const ent = await q(`SELECT id, zeit, art, thema, wortlaut, quelle, datum FROM hd_entscheidungen e
      WHERE ${w.sql} AND NOT EXISTS (SELECT 1 FROM hd_entscheidungen n WHERE n.ersetzt = e.id) ORDER BY zeit DESC LIMIT 15`, w.args);
    const g = alleWoerter('text', p.suchtext, 1);
    const ges = await q(`SELECT zeit, kanal, rolle, left(text, 400) text FROM hd_gespraech WHERE ${g.sql} ORDER BY zeit DESC LIMIT 12`, g.args);
    /* Paket 2: dazu Entscheidungen, die der Bedeutung nach passen (auch mit anderen Wörtern). */
    const { hybridSuche } = await import('./wissen.js');
    const h = await hybridSuche(String(p.suchtext ?? ''), { quellen: ['entscheidung'], anzahl: 8 }).catch(() => null);
    const ids = new Set(ent.map((e) => String(e.id)));
    const aehnlich = (h?.treffer ?? []).filter((t) => !ids.has(t.id)).map((t) => ({ id: Number(t.id), titel: t.titel, datum: t.datum, auszug: t.auszug }));
    return { entscheidungen: ent.map((e) => ({ ...e, datum: tag(e.datum) })), aehnliche_entscheidungen: aehnlich, gespraeche: ges };
  },
};

/** Ein Lesewerkzeug ausführen; jede Antwort ohne volle IBAN. */
export async function lies(name: string, p: P): Promise<any> {
  const f = LESEN[name];
  if (!f) return { fehler: `unbekannt: ${name}` };
  return JSON.parse(ibanKuerzen(JSON.stringify(await f(p ?? {}))));
}
