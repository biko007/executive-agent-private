/**
 * hans-dampf/wissen — Wissensspeicher hd_wissen: Einlesen und Hybridsuche (Paket 2, Owner 15.12.2026 16:54).
 *
 * Quellen: cc-Reports (~/bikosoc-spec/report-*.md), Systemhandbuch (Abschnitte), Wiki (ohne gesperrte
 * Seiten), Entscheidungen/Merksätze (hd_entscheidungen, ersetzte ausgeblendet).
 * Einlesen: je Dokument ein Hash; unverändert → nichts. Erst Text (Volltext/pg_trgm sofort nutzbar),
 * dann Embeddings in Stapeln (`einbettenNachholen`), wiederaufnehmbar. Sperre: Advisory-Lock 50.
 * Suche: strukturierte Filter (quelle, von/bis) + Volltext (german) + pg_trgm + Vektor (pgvector, sobald
 * die Spalte `embedding` da ist), zusammengeführt per Reciprocal Rank Fusion.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { query, getClient } from '../../shared/db/index.js';
import { q } from './lesen.js';
import { einbetten, embedDienst, abschnitteBilden, rrf, vektorLiteral } from './einbettung.js';

const HOME = os.homedir();
export const WISSEN_LOCK = 50;
const REPORTS = path.join(HOME, 'bikosoc-spec');
const HANDBUCH = path.join(HOME, '.openclaw', 'workspace', '.openclaw', 'extensions', 'executive-agent', 'docs', 'SYSTEMHANDBUCH.md');
/** Wie wissen_lesen: Handbuch-Abschnitte an Überschriften. */
export const handbuchAbschnitte = (t: string) => t.split(/\n(?=#{1,4} )/);

export interface Dokument { quelle: 'report' | 'handbuch' | 'wiki' | 'entscheidung'; schluessel: string; titel: string; datum: string | null; text: string }

const hash = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 32);

let vektorSpalte: { da: boolean; seit: number } | null = null;
export async function hatVektor(): Promise<boolean> {
  if (vektorSpalte && Date.now() - vektorSpalte.seit < 10 * 60_000) return vektorSpalte.da;
  const { rows } = await query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'hd_wissen' AND column_name = 'embedding'`);
  vektorSpalte = { da: rows.length > 0, seit: Date.now() };
  return vektorSpalte.da;
}

// ── Quellen ─────────────────────────────────────────────────────────────

export function reportDokumente(dir = REPORTS): Dokument[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => /^report-.*\.md$/.test(f)).map((f) => {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    const d = f.match(/(\d{4})(\d{2})(\d{2})(?:-\d{4})?\.md$/);
    return { quelle: 'report' as const, schluessel: f, titel: (text.match(/^titel:\s*"?(.+?)"?\s*$/m)?.[1] ?? f).slice(0, 160),
      datum: d ? `${d[1]}-${d[2]}-${d[3]}` : null, text };
  });
}

export function handbuchDokumente(datei = HANDBUCH): Dokument[] {
  if (!fs.existsSync(datei)) return [];
  return handbuchAbschnitte(fs.readFileSync(datei, 'utf8')).map((a, i) => ({
    quelle: 'handbuch' as const, schluessel: String(i), titel: a.split('\n')[0].replace(/^#+\s*/, '').slice(0, 160), datum: null, text: a,
  })).filter((d) => d.text.trim().length > 40);
}

async function wikiDokumente(): Promise<Dokument[]> {
  const { rows } = await query(`SELECT slug, title, body_md, updated_at FROM wiki_pages WHERE NOT coalesce(sensitive, false)`);
  return rows.map((r) => ({ quelle: 'wiki' as const, schluessel: r.slug, titel: r.title, datum: new Date(r.updated_at).toISOString().slice(0, 10), text: `${r.title}\n\n${r.body_md}` }));
}

async function entscheidungDokumente(): Promise<Dokument[]> {
  const { rows } = await query(`SELECT id, art, thema, wortlaut, quelle, datum FROM hd_entscheidungen e
    WHERE NOT EXISTS (SELECT 1 FROM hd_entscheidungen x WHERE x.ersetzt = e.id)`);
  return rows.map((r) => ({ quelle: 'entscheidung' as const, schluessel: String(r.id), titel: `${r.art}${r.thema ? `: ${r.thema}` : ''}`,
    datum: r.datum ? new Date(r.datum).toISOString().slice(0, 10) : null, text: `${r.wortlaut}\n(Quelle: ${r.quelle})` }));
}

// ── Einlesen ────────────────────────────────────────────────────────────

/** Ein Dokument (neu oder geändert) in Abschnitte schreiben; unverändert → false. */
export async function dokumentSchreiben(d: Dokument, c: { query: typeof query } = { query }): Promise<boolean> {
  const h = hash(d.text);
  const { rows } = await c.query(`SELECT hash FROM hd_wissen WHERE quelle = $1 AND schluessel = $2 AND teil = 0`, [d.quelle, d.schluessel]);
  if (rows[0]?.hash === h) return false;
  const teile = abschnitteBilden(d.text);
  await c.query(`DELETE FROM hd_wissen WHERE quelle = $1 AND schluessel = $2 AND teil >= $3`, [d.quelle, d.schluessel, teile.length]);
  for (let i = 0; i < teile.length; i++) {
    await c.query(`INSERT INTO hd_wissen (quelle, schluessel, teil, titel, datum, text, hash) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (quelle, schluessel, teil) DO UPDATE SET titel = excluded.titel, datum = excluded.datum, text = excluded.text,
        hash = excluded.hash, modell = NULL, embedding_roh = NULL, aktualisiert = now()`,
    [d.quelle, d.schluessel, i, d.titel, d.datum, teile[i], h]);
  }
  return true;
}

/** Entfernte Quellen (gelöschte Wiki-Seite, ersetzte Entscheidung) aus dem Index nehmen. Reports werden nie entfernt. */
async function verwaisteEntfernen(quelle: 'wiki' | 'entscheidung' | 'handbuch', schluessel: string[]): Promise<number> {
  const r = await query(`DELETE FROM hd_wissen WHERE quelle = $1 AND NOT (schluessel = ANY($2::text[]))`, [quelle, schluessel]);
  return r.rowCount ?? 0;
}

/** Embeddings für Abschnitte ohne (oder mit fremdem) Modell nachholen, höchstens `max`. */
export async function einbettenNachholen(max = 300, stapel = 8): Promise<number> {
  const d = await embedDienst();
  if (!d) return 0;
  const vektor = await hatVektor();
  let n = 0;
  while (n < max) {
    const { rows } = await query(`SELECT id, coalesce(titel, '') || E'\n' || text AS t FROM hd_wissen
      WHERE modell IS DISTINCT FROM $1 ORDER BY (modell IS NULL) DESC, id LIMIT $2`, [d.modell, Math.min(stapel, max - n)]);
    if (!rows.length) break;
    const e = await einbetten(rows.map((r) => r.t));
    if (!e) break;
    for (let i = 0; i < rows.length; i++) {
      await query(vektor
        ? `UPDATE hd_wissen SET modell = $2, embedding_roh = $3::real[], embedding = $3::real[]::vector WHERE id = $1`
        : `UPDATE hd_wissen SET modell = $2, embedding_roh = $3::real[] WHERE id = $1`, [rows[i].id, e.modell, e.vektoren[i]]);
    }
    n += rows.length;
  }
  return n;
}

export interface EinleseErgebnis { gesperrt?: boolean; geaendert: number; dokumente: number; entfernt: number; eingebettet: number }

/** Alle Quellen abgleichen, danach bis zu `maxEmbed` Abschnitte einbetten. Läuft nie doppelt (Lock 50). */
export async function wissenEinlesen(o: { maxEmbed?: number } = {}): Promise<EinleseErgebnis> {
  return mitSperre(async () => abgleichen(o.maxEmbed ?? 300));
}

/** Arbeit unter Advisory-Lock 50; ist er belegt, null (Taktgeber und Skript laufen nie doppelt). */
export async function mitSperre<T>(f: () => Promise<T>): Promise<T | { gesperrt: true; geaendert: 0; dokumente: 0; entfernt: 0; eingebettet: 0 }> {
  const c = await getClient();
  try {
    const [{ ok }] = (await c.query(`SELECT pg_try_advisory_lock($1) ok`, [WISSEN_LOCK])).rows;
    if (!ok) return { gesperrt: true, geaendert: 0, dokumente: 0, entfernt: 0, eingebettet: 0 };
    try {
      return await f();
    } finally {
      await c.query(`SELECT pg_advisory_unlock($1)`, [WISSEN_LOCK]);
    }
  } finally {
    c.release();
  }
}

/** Alle Quellen abgleichen (ohne Sperre — nur über wissenEinlesen oder mitSperre aufrufen). */
export async function abgleichen(maxEmbed: number): Promise<EinleseErgebnis> {
  {
    {
      const hb = handbuchDokumente();
      const wiki = await wikiDokumente();
      const ent = await entscheidungDokumente();
      const alle = [...reportDokumente(), ...hb, ...wiki, ...ent];
      let geaendert = 0;
      for (const d of alle) if (await dokumentSchreiben(d)) geaendert++;
      const entfernt = await verwaisteEntfernen('wiki', wiki.map((d) => d.schluessel))
        + await verwaisteEntfernen('entscheidung', ent.map((d) => d.schluessel))
        + await verwaisteEntfernen('handbuch', hb.map((d) => d.schluessel));
      const eingebettet = await einbettenNachholen(maxEmbed);
      return { geaendert, dokumente: alle.length, entfernt, eingebettet };
    }
  }
}

// ── Hybridsuche ─────────────────────────────────────────────────────────

export interface WissenTreffer { quelle: string; id: string; titel: string | null; datum: string | null; auszug: string; wege: string[] }

/** Strukturiert (quelle, von/bis) + Volltext + pg_trgm + Vektor, per RRF zusammengeführt; je Dokument der beste Abschnitt. */
export async function hybridSuche(suchtext: string, o: { quellen?: string[]; von?: string; bis?: string; anzahl?: number } = {}): Promise<{ treffer: WissenTreffer[]; vektor: boolean; modell: string | null; vektor_fehler?: string }> {
  const filter: string[] = [];
  const args: unknown[] = [suchtext];
  if (o.quellen?.length) { args.push(o.quellen); filter.push(`quelle = ANY($${args.length}::text[])`); }
  if (o.von) { args.push(o.von); filter.push(`datum >= $${args.length}::date`); }
  if (o.bis) { args.push(o.bis); filter.push(`datum <= $${args.length}::date`); }
  const wo = filter.length ? `AND ${filter.join(' AND ')}` : '';
  const volltext = q(`SELECT id FROM hd_wissen WHERE tsv @@ websearch_to_tsquery('german', $1) ${wo}
    ORDER BY ts_rank_cd(tsv, websearch_to_tsquery('german', $1)) DESC LIMIT 40`, args);
  const trigramm = q(`SELECT id FROM hd_wissen WHERE $1 <% text ${wo} ORDER BY word_similarity($1, text) DESC LIMIT 40`, args);
  let vektorWeg: Promise<any[]> = Promise.resolve([]);
  let vektorFehler: string | null = null;
  let modell: string | null = null;
  const vektor = await hatVektor().catch(() => false);
  if (vektor) {
    /* 45 s: läuft gerade das Einlesen, wartet die Anfrage beim Embedding-Dienst hinter einem Stapel
       (Befund 15.12.2026: bei 20 s fiel der Vektorteil still aus). Fehler werden gemeldet, nicht verschluckt. */
    const e = await einbetten([suchtext], 45_000).catch((x: any) => { vektorFehler = `Embedding: ${x?.message ?? x}`; return null; });
    if (e) {
      modell = e.modell;
      const va = [...args, vektorLiteral(e.vektoren[0]), e.modell];
      /* $1 (Suchtext) steht in args für die Filter-Nummerierung; Postgres verlangt, dass jeder Parameter
         einen Typ hat — daher die ausdrückliche Nennung (Befund 15.12.2026: „could not determine data type of parameter $1“). */
      vektorWeg = q(`SELECT id FROM hd_wissen WHERE $1::text IS NOT NULL AND modell = $${va.length} ${wo}
        ORDER BY embedding <=> $${va.length - 1}::vector LIMIT 40`, va);
    }
  }
  const [a, b, c] = await Promise.all([volltext, trigramm.catch(() => []), vektorWeg.catch((x: any) => { vektorFehler = `Vektorabfrage: ${x?.message ?? x}`; return []; })]);
  const wege = new Map<string, string[]>();
  for (const [name, l] of [['volltext', a], ['ähnlich geschrieben', b], ['Bedeutung', c]] as const) for (const r of l) wege.set(String(r.id), [...(wege.get(String(r.id)) ?? []), name]);
  const rang = rrf([a.map((r) => r.id), b.map((r) => r.id), c.map((r) => r.id)]);
  /* vektor = der Vektorteil hat wirklich mitgesucht, nicht nur „ist eingeschaltet“. */
  const vektorAktiv = vektor && !!modell && !vektorFehler;
  if (!rang.length) return { treffer: [], vektor: vektorAktiv, modell, ...(vektorFehler ? { vektor_fehler: vektorFehler } : {}) };
  const zeilen = await q(`SELECT id, quelle, schluessel, titel, datum, left(regexp_replace(text, '\\s+', ' ', 'g'), 320) auszug FROM hd_wissen WHERE id = ANY($1::bigint[])`,
    [rang.slice(0, 80).map((r) => r.id)]);
  const nachId = new Map(zeilen.map((z) => [String(z.id), z]));
  const gesehen = new Set<string>();
  const treffer: WissenTreffer[] = [];
  for (const r of rang) {
    const z = nachId.get(r.id);
    if (!z || gesehen.has(`${z.quelle}:${z.schluessel}`)) continue;
    gesehen.add(`${z.quelle}:${z.schluessel}`);
    treffer.push({ quelle: z.quelle, id: z.schluessel, titel: z.titel, datum: z.datum ? new Date(z.datum).toISOString().slice(0, 10) : null, auszug: z.auszug, wege: wege.get(r.id) ?? [] });
    if (treffer.length >= (o.anzahl ?? 10)) break;
  }
  return { treffer, vektor: vektorAktiv, modell, ...(vektorFehler ? { vektor_fehler: vektorFehler } : {}) };
}
