/**
 * mail-register/lesend — Register fuer juergen.bickel@ und Yahoo, nur lesend.
 *
 * Auftrag 27.10.2026 (Owner 10:26): beide Postfaecher stuendlich pruefen.
 * Anders als die Sammelstelle data@ darf hier nichts im Postfach geschehen:
 * kein Verschieben, kein Lesevermerk, keine Ablage. Darum gibt es eine eigene,
 * schmale Schnittstelle `LeseQuelle` — sie kennt nur Lesebefehle. Was nicht
 * darin steht, kann der Lauf nicht aufrufen.
 *
 *   Graph  `nurLesendGraph()` reicht aus dem vorhandenen Zugang nur die
 *          lesenden Methoden durch; `verschiebe`, `mime`, `anhaenge` bleiben
 *          draussen.
 *   IMAP   `erstelleImapQuelle()` oeffnet jeden Ordner mit `readOnly: true`
 *          (EXAMINE). Der Server setzt dann keinen Lesevermerk, auch nicht
 *          beim Abruf des Textes. Ein statischer Test haelt verändernde
 *          IMAP-Befehle aus dieser Datei heraus.
 */

import { ImapFlow } from 'imapflow';
import { eintragAus, ladeRegister, haengeAnRegister, ordnerUebergehen } from './index.js';
import { textAusKoerper } from '../mail-eingang/index.js';
import { graphGet } from '../../shared/m365/index.js';
import type { MailboxZugang, RohMail, RegisterEintrag } from './types.js';
import { kopfVerzeichnis, type MailboxZugangsdaten } from './graph.js';

/** Was der stuendliche Lauf von einem Postfach braucht — nur Lesen. */
export interface LeseQuelle {
  ordner(): Promise<Array<{ id: string; name: string; anzahl: number }>>;
  mails(ordnerId: string, seitIso?: string): Promise<RohMail[]>;
  anhangsnamen(id: string): Promise<string[]>;
  text(id: string): Promise<string>;
  /** Message-IDs gesendeter Mails — um Antworten darauf zu erkennen. */
  gesendeteIds(seitIso: string): Promise<string[]>;
  /**
   * Aktuelle ID einer Mail ueber ihre Message-ID (nur Graph). Graph vergibt beim
   * Verschieben eine neue ID; gespeicherte IDs laufen dann ins 404.
   */
  idPerMessageId?(messageId: string): Promise<string | null>;
  /**
   * Kopfzeilen einer Mail (nur Graph; KI-first 17.12.2026): data@ lieferte bisher keine Kopfzeilen und keine
   * Verlaufskennungen — Thread-Regel und Kopfprüfung liefen dort ins Leere (Vorlage E06).
   */
  kopf?(id: string): Promise<Record<string, string>>;
  /** Verbindung schliessen (IMAP); bei Graph ohne Wirkung. */
  schliessen(): Promise<void>;
}

/** Spam und Papierkorb in M365 (englisch/deutsch). */
const GRAPH_SPAM_PAPIERKORB = /^(junk email|junk-e-mail|deleted items|gel(ö|oe)schte elemente)$/i;

/** Gesendete Ordner: gelesen nur fuer die Antworterkennung, nicht registriert. */
const GESENDET = /^(sent items|gesendete elemente|gesendet|sent)$/i;

/** Ordner, die das Register der beiden Postfaecher uebergeht. */
export function ordnerAusgeschlossen(name: string): boolean {
  const blatt = name.split('/').pop() ?? name;
  return ordnerUebergehen(blatt) || GESENDET.test(blatt.trim());
}

/**
 * Text einer data@-Mail. Das Register speichert die Graph-ID beim Eingang; die
 * Proton-Weiterleitungen wandern danach in den Ordner „Proton", und Graph vergibt
 * dabei eine neue ID (alte ID → 404). Dann einmal über die Message-ID nachschlagen.
 */
export async function dataText(q: Pick<LeseQuelle, 'text' | 'idPerMessageId'>, e: { graphId: string; messageId: string }): Promise<string> {
  try {
    return await q.text(e.graphId);
  } catch (erst) {
    const neueId = q.idPerMessageId ? await q.idPerMessageId(String(e.messageId)) : null;
    if (!neueId || neueId === e.graphId) throw erst;
    return q.text(neueId);
  }
}

// ── Graph ──────────────────────────────────────────────────────────────────

/**
 * Nur die lesenden Methoden eines Graph-Zugangs. Das Objekt hat keine
 * Methode, mit der sich etwas im Postfach aendern liesse.
 */
export function nurLesendGraph(
  zugang: MailboxZugang, z: MailboxZugangsdaten,
  hole: (url: string) => Promise<any> = (url) => graphGet(z.tenantId, z.clientId, z.clientSecret, url),
): LeseQuelle {
  const basis = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(z.postfach)}`;
  return {
    /* Owner 08.12.2026: „alle Postfächer vollumfänglich inkl. Spam“. Junk-E-Mail und Gelöschte
       Elemente werden mitgelesen, aber unter festem Namen markiert — das Sekretariat prüft sie nur
       mit dem zweiten Netz, ohne KI (wie GMX). Entwürfe, Postausgang usw. bleiben draußen. */
    ordner: async () => (await zugang.ordner()).map((o) => (GRAPH_SPAM_PAPIERKORB.test((o.name.split('/').pop() ?? o.name).trim())
      ? { ...o, name: `${o.name} [Spam/Papierkorb]` } : o)),
    mails: (id, seit) => zugang.mails(id, seit),
    anhangsnamen: (id) => zugang.anhangsnamen(id),
    text: (id) => zugang.text(id),
    async gesendeteIds(seitIso) {
      const raus: string[] = [];
      let url: string | null = `${basis}/mailFolders/sentitems/messages?$top=100`
        + `&$select=internetMessageId&$filter=sentDateTime ge ${seitIso}`;
      while (url) {
        const seite: any = await hole(url);
        for (const m of seite?.value ?? []) if (m?.internetMessageId) raus.push(String(m.internetMessageId));
        url = typeof seite?.['@odata.nextLink'] === 'string' ? seite['@odata.nextLink'] : null;
      }
      return raus;
    },
    async kopf(id) {
      const d: any = await hole(`${basis}/messages/${encodeURIComponent(id)}?$select=internetMessageHeaders`);
      return kopfVerzeichnis(d?.internetMessageHeaders);
    },
    async idPerMessageId(messageId) {
      /* OData-Literal: einfache Anfuehrungszeichen werden verdoppelt. */
      const wert = messageId.trim().replace(/'/g, "''");
      const seite: any = await hole(`${basis}/messages?$select=id&$top=1`
        + `&$filter=${encodeURIComponent(`internetMessageId eq '${wert}'`)}`);
      const id = seite?.value?.[0]?.id;
      return typeof id === 'string' && id ? id : null;
    },
    async schliessen() { /* zustandslos */ },
  };
}

// ── IMAP (Yahoo) ───────────────────────────────────────────────────────────

/** Die Yahoo-Ordner aus dem Auftrag. „Bulk" (Spam) bleibt draussen. */
export const YAHOO_ORDNER = ['INBOX', 'Technik-Backups', 'Lesestoff', 'Angebote', 'Soziale Updates'];

export interface ImapZugangsdaten {
  host: string;
  port: number;
  user: string;
  pass: string;
  ordner?: string[];
  /**
   * Vorlauf-Suche vor dem Briefing (Vorschlag 4a, Owner-Freigabe 07.11.2026):
   * alle Ordner ausser Spam, Papierkorb und Entwürfen statt der festen Liste.
   * Gesendet bleibt wie immer draussen (`ordnerAusgeschlossen`).
   */
  alleOrdner?: boolean;
  /**
   * GMX Eltern (Owner 08.12.2026): mit `alleOrdner` zusätzlich Spam und Papierkorb lesen
   * (Entwürfe nie). Das Sekretariat prüft Mails aus diesen Ordnern nur mit dem zweiten Netz
   * (`istSpamOderPapierkorb`), ohne KI.
   */
  auchSpamPapierkorb?: boolean;
  /**
   * Gmail (Owner-Auftrag 29.11.2026): Gmail führt Labels als Ordner; dieselbe Mail liegt
   * in INBOX, unter jedem Label und in „[Gmail]/Alle Nachrichten“. Gelesen wird deshalb
   * NUR der Ordner mit diesem Special-Use (`\All`), der jede Mail genau einmal enthält
   * (ohne Spam und Papierkorb) — das vermeidet Doppel, unabhängig von der Sprache des
   * Ordnernamens. Fehlt er, fällt die Quelle auf INBOX zurück.
   */
  nurSpezialOrdner?: string;
  /** Hinweise (z. B. Rückfall auf INBOX) an den Lauf melden. */
  warn?: (m: string) => void;
}

/** Spam, Papierkorb, Entwürfe — nie gelesen, auch nicht mit `alleOrdner`. */
/** Ordnername eines Spam- oder Papierkorb-Ordners (Yahoo, GMX „Spamverdacht“/„Gelöscht“, englisch). */
export const SPAM_PAPIERKORB = /^(bulk|bulk mail|spam|spamverdacht|junk|trash|papierkorb|gelöscht|geloescht|deleted|deleted items)$/i;
export function istSpamOderPapierkorb(o: { path: string; specialUse?: string }): boolean {
  if (o.specialUse && ['\\Junk', '\\Trash'].includes(o.specialUse)) return true;
  return SPAM_PAPIERKORB.test(o.path.split('/').pop() ?? o.path);
}

export function imapOrdnerUebergehen(o: { path: string; specialUse?: string }): boolean {
  if (o.specialUse && ['\\Junk', '\\Trash', '\\Drafts'].includes(o.specialUse)) return true;
  return /^(bulk|bulk mail|spam|trash|papierkorb|draft|drafts|entwürfe)$/i.test(o.path.split('/').pop() ?? o.path);
}

/** Kopfzeilen aus dem Rohtext, Schluessel klein; Folgezeilen werden angehaengt. */
export function kopfAusRoh(roh: string): Record<string, string> {
  const raus: Record<string, string> = {};
  let letzter = '';
  for (const zeile of String(roh ?? '').split(/\r?\n/)) {
    if (/^\s/.test(zeile) && letzter) { raus[letzter] += ' ' + zeile.trim(); continue; }
    const t = zeile.match(/^([!-9;-~]+):\s*(.*)$/);
    if (!t) continue;
    letzter = t[1].toLowerCase();
    raus[letzter] = raus[letzter] ? `${raus[letzter]}\n${t[2]}` : t[2];
  }
  return raus;
}

/** Erster Textteil (plain vor html) aus einer IMAP-Bodystructure. */
/** Klartextteile unter dieser Größe (Bytes) sind Platzhalter, wenn HTML daneben steht. */
export const TEXT_PLATZHALTER = 200;

export function textTeil(knoten: any): { part: string; html: boolean } | null {
  const suche = (n: any, typ: string): { part: string; groesse: number } | null => {
    if (!n) return null;
    if (Array.isArray(n.childNodes) && n.childNodes.length) {
      for (const k of n.childNodes) { const t = suche(k, typ); if (t) return t; }
      return null;
    }
    if (String(n.type ?? '').toLowerCase() === typ
      && String(n.disposition ?? '').toLowerCase() !== 'attachment') return { part: n.part ?? '1', groesse: Number(n.size ?? 0) };
    return null;
  };
  const plain = suche(knoten, 'text/plain');
  const html = suche(knoten, 'text/html');
  /* Platzhalter-Klartext (KI-first 17.12.2026: Yahoo-Newsletter mit 5 Byte text/plain und 29 KB HTML — die Bewertung sah
     nichts): Ist der Klartext kürzer als TEXT_PLATZHALTER und gibt es HTML, gilt das HTML. */
  if (plain && !(html && plain.groesse > 0 && plain.groesse < TEXT_PLATZHALTER && html.groesse > plain.groesse)) return { part: plain.part, html: false };
  return html ? { part: html.part, html: true } : plain ? { part: plain.part, html: false } : null;
}

function anhangsnamenAus(knoten: any): string[] {
  const raus: string[] = [];
  const geh = (n: any) => {
    if (!n) return;
    for (const k of n.childNodes ?? []) geh(k);
    const name = n.dispositionParameters?.filename ?? n.parameters?.name;
    if (name && String(n.disposition ?? '').toLowerCase() !== 'inline') raus.push(String(name));
  };
  geh(knoten);
  return raus;
}

const KOPF_FELDER = ['date', 'list-unsubscribe', 'precedence', 'in-reply-to', 'references',
  'return-path', 'x-pm-forwarded-from', 'auto-submitted'];

/**
 * Yahoo ueber IMAP, nur lesend. `id` einer Nachricht ist `<ordner>\u0000<uid>`.
 * Der Client wird bei Bedarf verbunden und mit `schliessen()` beendet.
 */
export function erstelleImapQuelle(z: ImapZugangsdaten): LeseQuelle {
  let client: ImapFlow | null = null;
  const verbinde = async (): Promise<ImapFlow> => {
    if (client) return client;
    const c = new ImapFlow({
      host: z.host, port: z.port, secure: true, auth: { user: z.user, pass: z.pass },
      logger: false, socketTimeout: 120000,
    });
    c.on('error', () => { /* der laufende Befehl wirft selbst */ });
    await c.connect();
    client = c;
    return c;
  };
  const zerlege = (id: string) => {
    const i = id.lastIndexOf('\u0000');
    return { pfad: id.slice(0, i), uid: id.slice(i + 1) };
  };
  /** Ordner immer nur lesend oeffnen (EXAMINE). */
  const imOrdner = async <T>(pfad: string, f: (c: ImapFlow) => Promise<T>): Promise<T> => {
    const c = await verbinde();
    const sperre = await c.getMailboxLock(pfad, { readOnly: true });
    try { return await f(c); } finally { sperre.release(); }
  };
  const erlaubt = new Set((z.ordner ?? YAHOO_ORDNER).map((o) => o.toLowerCase()));

  return {
    async ordner() {
      const c = await verbinde();
      const raus: Array<{ id: string; name: string; anzahl: number }> = [];
      if (z.nurSpezialOrdner) {
        const liste = await c.list();
        const spezial = liste.find((o) => o.specialUse === z.nurSpezialOrdner && !o.flags?.has('\\Noselect'));
        if (spezial) {
          /* „Alle Nachrichten“ enthält Spam und Papierkorb nicht — mit `auchSpamPapierkorb` dazu (Owner 08.12.2026). */
          const extra = z.auchSpamPapierkorb
            ? liste.filter((o) => !o.flags?.has('\\Noselect') && (o.specialUse === '\\Junk' || o.specialUse === '\\Trash'))
              .map((o) => ({ id: o.path, name: `${o.path} [Spam/Papierkorb]`, anzahl: 0 }))
            : [];
          return [{ id: spezial.path, name: spezial.path, anzahl: 0 }, ...extra];
        }
        /* Rückfall nicht still (Review 29.11.2026): In Gmail ist „Alle Nachrichten“ für IMAP
           abschaltbar — dann fehlen archivierte und nur gelabelte Mails. */
        z.warn?.(`IMAP ${z.user}: Ordner ${z.nurSpezialOrdner} nicht gefunden (in Gmail „Alle Nachrichten“ für IMAP freigeben) — lese nur INBOX`);
        const inbox = liste.find((o) => o.path.toUpperCase() === 'INBOX');
        return inbox ? [{ id: inbox.path, name: inbox.path, anzahl: 0 }] : [];
      }
      for (const o of await c.list()) {
        if (o.flags?.has('\\Noselect')) continue;
        const spezialAuch = z.auchSpamPapierkorb && istSpamOderPapierkorb(o) && o.specialUse !== '\\Drafts';
        if (z.alleOrdner ? (imapOrdnerUebergehen(o) && !spezialAuch) : !erlaubt.has(o.path.toLowerCase())) continue;
        /* Spam/Papierkorb unter einem festen Namen, damit das Sekretariat sie erkennt (GMX nutzt Special-Use). */
        raus.push({ id: o.path, name: spezialAuch ? `${o.path} [Spam/Papierkorb]` : o.path, anzahl: 0 });
      }
      return raus;
    },

    async mails(pfad, seitIso) {
      return imOrdner(pfad, async (c) => {
        const seit = seitIso ? new Date(seitIso) : new Date('1990-01-01');
        const uids = await c.search({ since: seit }, { uid: true });
        const raus: RohMail[] = [];
        if (!uids || !uids.length) return raus;
        for await (const m of c.fetch(uids, {
          uid: true, envelope: true, internalDate: true, bodyStructure: true,
          /* Ganzer Kopf statt HEADER.FIELDS: Yahoo liefert bei Feldauswahl kein List-Unsubscribe (Probe 22.12.2026:
             0 statt 15 von 20 Mails). Behalten werden nur die KOPF_FELDER. */
          headers: true,
        }, { uid: true })) {
          const voll = kopfAusRoh(m.headers?.toString('utf-8') ?? '');
          const kopf = Object.fromEntries(KOPF_FELDER.filter((f) => voll[f] != null).map((f) => [f, voll[f]]));
          const datum = m.internalDate ?? m.envelope?.date;
          const iso = datum ? new Date(datum).toISOString() : new Date().toISOString();
          /* IMAP-SINCE rechnet in ganzen Tagen; genauer schneidet hier. */
          if (seitIso && iso < seitIso) continue;
          const anh = anhangsnamenAus(m.bodyStructure);
          raus.push({
            id: `${pfad}\u0000${m.uid}`,
            messageId: String(m.envelope?.messageId ?? `${pfad}#${m.uid}`),
            empfangenIso: iso,
            absender: String(m.envelope?.from?.[0]?.address ?? ''),
            absenderName: String(m.envelope?.from?.[0]?.name ?? ''),
            betreff: String(m.envelope?.subject ?? ''),
            hatAnhaenge: anh.length > 0,
            kopf,
          });
        }
        return raus.sort((a, b) => b.empfangenIso.localeCompare(a.empfangenIso));
      });
    },

    async anhangsnamen(id) {
      const { pfad, uid } = zerlege(id);
      return imOrdner(pfad, async (c) => {
        const m = await c.fetchOne(uid, { uid: true, bodyStructure: true }, { uid: true });
        return m ? anhangsnamenAus(m.bodyStructure) : [];
      });
    },

    async text(id) {
      const { pfad, uid } = zerlege(id);
      return imOrdner(pfad, async (c) => {
        const m = await c.fetchOne(uid, { uid: true, bodyStructure: true }, { uid: true });
        const teil = m ? textTeil(m.bodyStructure) : null;
        if (!teil) return '';
        /* download() holt mit BODY.PEEK und decodiert Transfer-Kodierung
           und Zeichensatz. Begrenzt, weil nur Stichworte gesucht werden. */
        const { content } = await c.download(uid, teil.part, { uid: true, maxBytes: 100_000 });
        const stuecke: Buffer[] = [];
        for await (const s of content) stuecke.push(Buffer.isBuffer(s) ? s : Buffer.from(s));
        const roh = Buffer.concat(stuecke).toString('utf-8');
        return teil.html ? textAusKoerper(roh, 'html') : roh.trim();
      });
    },

    async gesendeteIds(seitIso) {
      const c = await verbinde();
      const ordner = (await c.list()).find((o) => o.specialUse === '\\Sent' || /^sent$/i.test(o.path));
      if (!ordner) return [];
      return imOrdner(ordner.path, async (cc) => {
        const uids = await cc.search({ since: new Date(seitIso) }, { uid: true });
        const raus: string[] = [];
        if (!uids || !uids.length) return raus;
        for await (const m of cc.fetch(uids, { uid: true, envelope: true }, { uid: true })) {
          if (m.envelope?.messageId) raus.push(String(m.envelope.messageId));
        }
        return raus;
      });
    },

    async schliessen() {
      if (client) { await client.logout().catch(() => { /* egal */ }); client = null; }
    },
  };
}

// ── Ein lesender Durchlauf ─────────────────────────────────────────────────

export interface GeseheneMail {
  quelle: string;
  ordner: string;
  mail: RohMail;
}

export interface LeseLauf {
  quelle: string;
  ordnerGesehen: number;
  mailsGesehen: number;
  /** Neu ins Register dieser Quelle geschrieben. */
  neu: RegisterEintrag[];
  /** Schon in irgendeinem Register (data@, m365, yahoo) — nicht doppelt. */
  doppelt: number;
  /** Alle gesehenen Mails, fuer die Relevanzpruefung. */
  gesehen: GeseheneMail[];
}

export interface LeseDeps {
  quelle: string;
  postfach: LeseQuelle;
  registerPfad: string;
  /** Message-IDs aus allen Registern — Doppel werden nicht geschrieben. */
  bekannteIds: Set<string>;
  seitIso: string;
  now?: Date;
  logger?: { info: (m: string) => void; warn: (m: string) => void };
}

/**
 * Ordner durchlaufen, neue Nachrichten registrieren. Ruft am Postfach nur
 * `ordner`, `mails` und `anhangsnamen` auf. `bekannteIds` wird ergaenzt, damit
 * die naechste Quelle desselben Laufs dieselbe Mail nicht noch einmal nimmt.
 */
export async function registriereLesend(deps: LeseDeps): Promise<LeseLauf> {
  const jetzt = (deps.now ?? new Date()).toISOString();
  const lauf: LeseLauf = {
    quelle: deps.quelle, ordnerGesehen: 0, mailsGesehen: 0, neu: [], doppelt: 0, gesehen: [],
  };
  for (const o of await deps.postfach.ordner()) {
    if (ordnerAusgeschlossen(o.name)) continue;
    lauf.ordnerGesehen++;
    const mails = await deps.postfach.mails(o.id, deps.seitIso);
    lauf.mailsGesehen += mails.length;
    for (const mail of mails) {
      lauf.gesehen.push({ quelle: deps.quelle, ordner: o.name, mail });
      const mid = mail.messageId.trim();
      if (deps.bekannteIds.has(mid)) { lauf.doppelt++; continue; }
      const anhaenge = mail.hatAnhaenge
        ? await deps.postfach.anhangsnamen(mail.id).catch(() => [])
        : [];
      lauf.neu.push(eintragAus(mail, o.name, anhaenge, jetzt, deps.quelle));
      deps.bekannteIds.add(mid);
    }
  }
  haengeAnRegister(deps.registerPfad, lauf.neu);
  deps.logger?.info(`[mail-register:${deps.quelle}] ${lauf.mailsGesehen} gesehen, `
    + `${lauf.neu.length} neu, ${lauf.doppelt} schon registriert`);
  return lauf;
}

/** Message-IDs aus mehreren Registerdateien. */
export function bekannteIdsAus(pfade: string[]): Set<string> {
  const ids = new Set<string>();
  for (const p of pfade) for (const e of ladeRegister(p).eintraege) ids.add(e.messageId.trim());
  return ids;
}
