/**
 * sekretariat/delegation — Vorgang an Doris, Matthias oder Thomas delegieren (Owner 03.12.2026).
 *
 * „Für mich wäre noch wichtig eine Funktion zum Delegieren an Doris, Matthias oder Thomas
 * (th.hilliger@gmx.de). Als Button mit und ohne Benachrichtigung an die Person. Manchmal möchte
 * ich das nur für mich bei der Person wissen. Darüber möchte ich später auch sortieren können.“
 *
 *   ohne Benachrichtigung  nur Vermerk am Vorgang (`delegiert`) + Ereignis im Verlauf
 *   mit Benachrichtigung   zusätzlich ein Mailentwurf an die Person, Absender B (Hans Dampf,
 *                          Owner in BCC), mit dem Schreiben, um das es geht, als Anhang bzw.
 *                          als zitiertem Text. NUR Entwurf — es gilt die Regel vom 19.10.2026,
 *                          versendet wird nie; der Owner schickt ihn ab.
 *
 * Die Delegation ändert den Status nicht: Der Vorgang bleibt offen, bis er erledigt ist. Ein
 * Ereignis der Art „entscheidung“ hält sie im Verlauf fest (kein neuer Ereignistyp, keine Migration).
 * Der Entwurf entsteht vor der Speicherung — schlägt er fehl, bleibt der Vorgang unverändert.
 */
import { getClient, query } from '../../shared/db/index.js';
import { log as auditLog } from '../../shared/audit/index.js';
import { graphPost } from '../../shared/m365/index.js';
import { hansDampfPostfach } from '../absender/index.js';
import { legeEntwurfAn, type EntwurfAuftrag } from '../absender/entwurf.js';
import { schreibeAbbild } from './speicher.js';
import { bezugsschreiben, originalAnsicht, originalDatei } from './original.js';
import type { ElementStand, Vorgang } from './lauf.js';

/** Die Personen, an die delegiert werden kann (Owner 03.12.2026). Schlüssel = Filterwert. */
export const DELEGATION_PERSONEN = {
  doris: { name: 'Doris Hilsenbeck', anrede: 'Doris', mail: 'doris.hilsenbeck@bikolino.com' },
  matthias: { name: 'Matthias Bauser', anrede: 'Matthias', mail: 'matthias.bauser@bikolino.com' },
  thomas: { name: 'Thomas Hilliger', anrede: 'Thomas', mail: 'th.hilliger@gmx.de' },
} as const;
export type DelegationPerson = keyof typeof DELEGATION_PERSONEN;
export const DELEGATION_SCHLUESSEL = Object.keys(DELEGATION_PERSONEN) as DelegationPerson[];

export interface Delegation {
  an: DelegationPerson;
  name: string;
  seit: string;
  benachrichtigt: boolean;
  /** Betreff des Entwurfs (nur mit Benachrichtigung) — daran erkennt der Owner ihn im Postfach. */
  entwurf?: string;
  akteur: string;
  /** Umbau Stufe 3 (Plan 2c): Nachfragetermin. An diesem Tag steht „Nachfragen bei …“ als Frist im Briefing. */
  termin?: string;
}

/** Nachfragetermin: gültiges Datum nach heute, sonst 7 Tage. */
export function delegationTermin(eingabe: string | undefined | null, zeit: string): string {
  const heute = zeit.slice(0, 10);
  if (eingabe && /^\d{4}-\d{2}-\d{2}$/.test(eingabe) && eingabe > heute) return eingabe;
  return new Date(Date.parse(heute + 'T12:00:00Z') + 7 * 86400_000).toISOString().slice(0, 10);
}

export class DelegationFehler extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

/** Anhänge über dieser Größe gehen nicht in den Entwurf (Graph: einfacher Upload bis 3 MB). */
const ANHANG_GRENZE = 3 * 1024 * 1024;
const GRAPH = 'https://graph.microsoft.com/v1.0';

function datumDe(iso?: string | null): string {
  if (!iso) return '';
  const [j, m, t] = iso.slice(0, 10).split('-');
  return `${t}.${m}.${j}`;
}

/** Text des Benachrichtigungsentwurfs. Sachlich, ohne „Dein …“ (Owner-Regel 30.10.2026). */
export function benachrichtigungText(p: typeof DELEGATION_PERSONEN[DelegationPerson], v: Vorgang,
  schreiben: { titel: string; von?: string; datum?: string; text?: string; anhaenge: string[] } | null): string {
  const z: string[] = [
    `Hallo ${p.anrede},`,
    '',
    'Jürgen Bickel bittet, diesen Vorgang zu übernehmen:',
    '',
    v.titel,
    '',
    `Nächster Schritt laut Akte: ${v.naechsterSchritt}`,
  ];
  if (v.frist) z.push(`Frist: ${datumDe(v.frist)}`);
  z.push(`Kennung: ${v.kurz ?? v.kennung}`);
  if (schreiben) {
    z.push('', `Es geht um das Schreiben „${schreiben.titel}“${schreiben.von ? ` von ${schreiben.von}` : ''}${schreiben.datum ? ` vom ${datumDe(schreiben.datum)}` : ''}`
      + (schreiben.anhaenge.length ? ` (beigefügt: ${schreiben.anhaenge.join(', ')}).` : '.'));
  }
  z.push('', 'Bitte kurz Bescheid geben, sobald es erledigt ist oder falls etwas fehlt.', '', 'Viele Grüße');
  if (schreiben?.text) z.push('', '— Text des Schreibens —', schreiben.text.slice(0, 8000));
  return z.join('\n');
}

export interface DelegationAbhaengigkeiten {
  /** Entwurf anlegen (Standard: Graph, Absender B). Gibt Postfach und Entwurfs-ID zurück. */
  entwurf?: (a: EntwurfAuftrag) => Promise<{ postfach: string; id: string }>;
  /** Anhang an einen Entwurf hängen (Standard: Graph). */
  anhang?: (postfach: string, entwurfId: string, name: string, typ: string, inhalt: Buffer) => Promise<void>;
  /** Das Schreiben holen (Standard: original.ts). Fehlt es, geht der Entwurf ohne. */
  schreiben?: (elemente: ElementStand[]) => Promise<{ titel: string; von?: string; datum?: string; text?: string;
    dateien: Array<{ name: string; typ: string; inhalt: Buffer }> } | null>;
}

const env = (k: string) => process.env[k] ?? '';
const standardEntwurf = async (a: EntwurfAuftrag) => {
  const r = await legeEntwurfAn(a, { hansDampf: hansDampfPostfach(), post: (url, body) =>
    graphPost(env('M365_TENANT_ID'), env('M365_CLIENT_ID'), env('M365_CLIENT_SECRET'), url, body) });
  return { postfach: r.ziel.postfach, id: r.id };
};
/* Nur `POST …/messages/{id}/attachments` an einen Entwurf — kein Versand. */
const standardAnhang = async (postfach: string, id: string, name: string, typ: string, inhalt: Buffer) => {
  await graphPost(env('M365_TENANT_ID'), env('M365_CLIENT_ID'), env('M365_CLIENT_SECRET'),
    `${GRAPH}/users/${encodeURIComponent(postfach)}/messages/${encodeURIComponent(id)}/attachments`,
    { '@odata.type': '#microsoft.graph.fileAttachment', name, contentType: typ, contentBytes: inhalt.toString('base64') });
};
const standardSchreiben = async (elemente: ElementStand[]) => {
  const e = bezugsschreiben(elemente);
  if (!e) return null;
  const a = await originalAnsicht(e.kennung);
  const dateien: Array<{ name: string; typ: string; inhalt: Buffer }> = [];
  if (a.art === 'datei') dateien.push(await originalDatei(e.kennung));
  else for (const x of a.anhaenge.slice(0, 5)) if (x.groesse <= ANHANG_GRENZE * 1.4) dateien.push(await originalDatei(e.kennung, x.nr));
  return { titel: a.titel, von: a.von, datum: a.datum, text: a.art === 'mail' ? a.text : undefined, dateien };
};

/**
 * Delegieren (an = Person) oder Delegation aufheben (an = null).
 * Gibt die neue Delegation zurück; mit Benachrichtigung auch den Betreff des Entwurfs.
 */
export async function delegieren(schluessel: string, eingabe: { an: string | null; benachrichtigen?: boolean; termin?: string | null },
  akteur: string, zustand: string, d: DelegationAbhaengigkeiten = {}): Promise<{ ok: true; delegiert: Delegation | null; hinweis?: string }> {
  const an = eingabe.an ? String(eingabe.an).toLowerCase() : null;
  if (an && !DELEGATION_SCHLUESSEL.includes(an as DelegationPerson)) throw new DelegationFehler(400, 'PERSON_UNBEKANNT', `Unbekannt: ${an}`);
  const { rows } = await query<{ daten: Vorgang }>(`SELECT daten FROM sek_vorgaenge WHERE id = $1 OR kurz = $1 OR daten->'kurzFrueher' ? $1 ORDER BY (id = $1 OR kurz = $1) DESC LIMIT 1`, [schluessel]);
  if (!rows[0]) throw new DelegationFehler(404, 'VORGANG_UNBEKANNT', 'Vorgang unbekannt');
  const v0 = rows[0].daten;
  const zeit = new Date().toISOString();

  let neu: Delegation | null = null;
  let hinweis: string | undefined;
  if (an) {
    const p = DELEGATION_PERSONEN[an as DelegationPerson];
    neu = { an: an as DelegationPerson, name: p.name, seit: zeit, benachrichtigt: !!eingabe.benachrichtigen, akteur, termin: delegationTermin(eingabe.termin, zeit) };
    if (eingabe.benachrichtigen) {
      const { rows: el } = await query<{ daten: ElementStand }>('SELECT daten FROM sek_elemente WHERE id = ANY($1::text[])', [v0.elemente ?? []]);
      let schreiben: Awaited<ReturnType<NonNullable<DelegationAbhaengigkeiten['schreiben']>>> = null;
      try { schreiben = await (d.schreiben ?? standardSchreiben)(el.map((r) => r.daten)); }
      catch (e: any) { hinweis = `Schreiben nicht abrufbar (${String(e?.message ?? e).slice(0, 80)}) — Entwurf ohne Anhang`; }
      const dateien = (schreiben?.dateien ?? []).filter((x) => x.inhalt.length <= ANHANG_GRENZE);
      if (schreiben && dateien.length < schreiben.dateien.length) hinweis = 'Ein Anhang ist größer als 3 MB und fehlt im Entwurf';
      const betreff = `Bitte übernehmen: ${v0.titel}`.slice(0, 200);
      const text = benachrichtigungText(p, v0, schreiben ? { ...schreiben, anhaenge: dateien.map((x) => x.name) } : null);
      const ergebnis = await (d.entwurf ?? standardEntwurf)({ absender: 'B', an: [p.mail], betreff, text });
      for (const x of dateien) await (d.anhang ?? standardAnhang)(ergebnis.postfach, ergebnis.id, x.name, x.typ, x.inhalt);
      neu.entwurf = betreff;
    }
  }

  const c = await getClient();
  try {
    await c.query('BEGIN');
    const { rows: r } = await c.query('SELECT daten FROM sek_vorgaenge WHERE id = $1 FOR UPDATE', [v0.kennung]);
    const v: Vorgang & { delegiert?: Delegation } = r[0].daten;
    const vorher = v.delegiert ?? null;
    if (neu) v.delegiert = neu; else delete v.delegiert;
    /* Umbau Stufe 3: Delegieren mit Folgeschritt. Der Nachfragetermin wird eine eigene Frist (Briefing „Jetzt handeln“,
       Terminüberwachung); eine frühere Nachfrage-Frist dieses Vorgangs ist damit erledigt — auch beim Aufheben. */
    const fristen = (Array.isArray(v.fristen) ? v.fristen : []) as any[];
    for (const f of fristen) if (f && f.quelle === 'delegation' && !f.erledigt) f.erledigt = zeit;
    if (neu?.termin) fristen.push({ termin: neu.termin, was: `Nachfragen bei ${neu.name}: erledigt?`, angelegt: zeit, quelle: 'delegation' });
    v.fristen = fristen as any;
    const kuenftig = fristen.filter((f) => f && !f.erledigt && f.termin >= zeit.slice(0, 10)).map((f) => String(f.termin).slice(0, 10));
    if (neu?.termin && (!v.frist || v.frist < zeit.slice(0, 10) || neu.termin < v.frist)) v.frist = [...kuenftig].sort()[0] ?? v.frist;
    await c.query('UPDATE sek_vorgaenge SET daten = $2::jsonb, updated_at = now() WHERE id = $1', [v.kennung, JSON.stringify(v)]);
    const text = neu
      ? `Delegiert an ${neu.name}, Nachfrage ${neu.termin} — ${neu.benachrichtigt ? `mit Benachrichtigung (Entwurf „${neu.entwurf}“ bei Hans Dampf, noch nicht gesendet)` : 'ohne Benachrichtigung'}`
      : `Delegation${vorher ? ` an ${vorher.name}` : ''} aufgehoben`;
    await c.query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,'entscheidung','dashboard',$2,$3,$4::jsonb,$5)`,
      [v.kennung, akteur, text, JSON.stringify({ delegation: neu, vorher }), zeit]);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { c.release(); }

  await auditLog({ actor: akteur, module: 'sekretariat', action: neu ? 'vorgang.delegieren' : 'vorgang.delegation-aufheben', entityType: 'vorgang',
    entityId: v0.kennung, after: neu ? { an: neu.an, benachrichtigt: neu.benachrichtigt } : { an: null }, source: 'dashboard' });
  await schreibeAbbild(zustand);
  return { ok: true, delegiert: neu, ...(hinweis ? { hinweis } : {}) };
}
