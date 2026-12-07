/**
 * sekretariat/chronik — die Geschichte je Bezug (Gedächtnis c, Owner 03.12.2026).
 *
 * „Akte MG24“, „Akte Tesla Model 3“: alle Vorgänge des Bezugs und seiner Unterbezüge
 * (Objekt → Einheiten; Fahrzeug → Versicherung) in zeitlicher Folge, je mit Abschlussvermerk
 * oder letztem Stand, dazu die Fachdaten aus bikosoc (Fuhrpark: HU und Service; Objekt:
 * Kosten je Jahr und offene Fristen). Nur lesend, aus der Datenbank berechnet — es gibt
 * keine zweite, gepflegte Fassung.
 *
 * Dieselbe Chronik bekommt cc als „Vorgeschichte“ in jeden Sekretariat-Auftrag (auftrag.ts),
 * und sie lässt sich als Textmappe herunterladen (Markdown) — für Verkauf, Anwalt, Handwerker.
 */
import { query } from '../../shared/db/index.js';
import { BEZUG_ART_TEXT, type BezugArt } from './bezug.js';
import type { Vorgang } from './lauf.js';

/** Gleiche Plausibilitätsgrenze wie Liste und Bericht. */
const BETRAG_GRENZE = 100_000;

export interface ChronikEintrag {
  kennung: string; kurz: string | null; titel: string; status: string; von: string; bis: string;
  text: string; textArt: 'abschluss' | 'stand'; betrag: number | null; ueber: string[];
  /** Belege des Vorgangs (Mails, Dateien), neueste zuerst — in der Akte direkt zu öffnen (Owner 07.12.2026). */
  belege: ChronikBeleg[];
}

export interface ChronikBeleg { kennung: string; typ: string; titel: string; datum: string | null; von: string | null }

export async function chronik(id: string) {
  const { rows: br } = await query(`SELECT id, art, titel, quelle, oberbezug, merkmale, daten, status, ziel FROM sek_bezuege WHERE id = $1`, [id]);
  if (!br[0]) return null;
  const b = br[0].status === 'zusammengefuehrt' && br[0].ziel ? (await query(`SELECT * FROM sek_bezuege WHERE id = $1`, [br[0].ziel])).rows[0] : br[0];
  const { rows: kinder } = await query(`SELECT id, art, titel FROM sek_bezuege WHERE oberbezug = $1 AND status = 'aktiv' ORDER BY titel`, [b.id]);
  const { rows: ober } = b.oberbezug ? await query(`SELECT id, art, titel FROM sek_bezuege WHERE id = $1`, [b.oberbezug]) : { rows: [] as any[] };
  const ids = [b.id, ...kinder.map((k: any) => k.id)];
  const titelVon = new Map<string, string>([[b.id, b.titel], ...kinder.map((k: any) => [k.id, k.titel] as [string, string])]);

  const { rows } = await query<{ daten: Vorgang; ueber: string[]; erste: string | null; betrag: string | null }>(
    `SELECT v.daten, array_agg(DISTINCT vb.bezug) ueber,
            (SELECT min(e.datum) FROM sek_elemente e WHERE e.vorgang = v.id) erste,
            (SELECT max((x->>'betrag')::numeric)::text FROM sek_elemente e,
                    jsonb_array_elements(coalesce(e.daten->'bewertung'->'fakten'->'betraege','[]'::jsonb)) x
              WHERE e.vorgang = v.id AND jsonb_typeof(x->'betrag') = 'number' AND (x->>'betrag')::numeric < $2) betrag
       FROM sek_vorgang_bezuege vb JOIN sek_vorgaenge v ON v.id = vb.vorgang
      WHERE vb.bezug = ANY($1::text[]) AND vb.entfernt_at IS NULL
      GROUP BY v.id, v.daten`, [ids, BETRAG_GRENZE]);
  /* Belege in einem Zug für alle Vorgänge der Akte; Ordnung neueste zuerst wie die Vorgänge. */
  const { rows: el } = await query<{ vorgang: string; kennung: string; typ: string | null; titel: string | null; datum: string | null; von: string | null }>(
    `SELECT e.vorgang, e.id kennung, e.daten->>'typ' typ, e.daten->>'titel' titel, e.datum::text datum, e.daten->>'von' von
       FROM sek_elemente e WHERE e.vorgang = ANY($1::text[]) ORDER BY e.datum DESC NULLS LAST, e.id`,
    [rows.map((r) => r.daten.kennung)]);
  const belegeVon = new Map<string, ChronikBeleg[]>();
  for (const x of el) {
    (belegeVon.get(x.vorgang) ?? belegeVon.set(x.vorgang, []).get(x.vorgang)!)
      .push({ kennung: x.kennung, typ: x.typ ?? 'datei', titel: x.titel ?? '(ohne Titel)', datum: x.datum ? x.datum.slice(0, 10) : null, von: x.von });
  }
  const eintraege: ChronikEintrag[] = rows.map(({ daten: v, ueber, erste, betrag }) => ({
    kennung: v.kennung, kurz: v.kurz ?? null, titel: v.titel, status: v.status,
    von: (erste ?? v.erstellt).slice(0, 10), bis: v.aktualisiert.slice(0, 10),
    text: v.abschluss?.text ?? (v.wartetAuf ? `Wartet: ${v.wartetAuf}` : v.naechsterSchritt),
    textArt: (v.abschluss ? 'abschluss' : 'stand') as ChronikEintrag['textArt'],
    betrag: betrag ? Number(betrag) : null,
    ueber: ueber.filter((u) => u !== b.id).map((u) => titelVon.get(u) ?? u),
    belege: belegeVon.get(v.kennung) ?? [],
  })).sort((x, y) => (x.von < y.von ? 1 : x.von > y.von ? -1 : 0));

  return {
    bezug: { id: b.id, art: b.art as BezugArt, artText: BEZUG_ART_TEXT[b.art as BezugArt], titel: b.titel, quelle: b.quelle,
      merkmale: b.merkmale ?? [], daten: b.daten ?? {} },
    ober: ober[0] ?? null,
    unterbezuege: kinder,
    vorgaenge: eintraege,
    offen: eintraege.filter((e) => !['erledigt', 'abgelegt'].includes(e.status)).length,
    fachdaten: await fachdaten(b),
  };
}

/** Fachdaten aus bikosoc, je nach Art. Fehlt eine Tabelle, bleibt der Teil leer. */
async function fachdaten(b: any): Promise<Array<{ titel: string; zeilen: string[] }>> {
  const raus: Array<{ titel: string; zeilen: string[] }> = [];
  const sicher = async (titel: string, sql: string, p: unknown[], zeile: (r: any) => string) => {
    try {
      const { rows } = await query(sql, p as any[]);
      if (rows.length) raus.push({ titel, zeilen: rows.map(zeile) });
    } catch { /* Tabelle fehlt (Test) */ }
  };
  const tid = Number(b.daten?.id);
  if (b.art === 'fahrzeug' && Number.isFinite(tid)) {
    await sicher('Hauptuntersuchung', `SELECT inspection_date::text d, result, next_due_date::text n, mileage_km km FROM vehicle_tuev_records
      WHERE vehicle_id = $1 ORDER BY inspection_date DESC NULLS LAST LIMIT 10`, [tid],
    (r) => `${r.d ?? '–'}: ${r.result ?? '–'}${r.km ? `, ${r.km} km` : ''}${r.n ? ` · nächste ${r.n}` : ''}`);
    await sicher('Service und Kosten', `SELECT service_date::text d, service_type, workshop, cost::float c, mileage_km km FROM vehicle_service_records
      WHERE vehicle_id = $1 ORDER BY service_date DESC NULLS LAST LIMIT 20`, [tid],
    (r) => `${r.d ?? '–'}: ${r.service_type ?? 'Service'}${r.workshop ? ` (${r.workshop})` : ''}${r.c ? ` · ${r.c.toFixed(2)} €` : ''}${r.km ? ` · ${r.km} km` : ''}`);
  }
  if (b.art === 'objekt' && Number.isFinite(tid)) {
    await sicher('Kosten je Jahr (Buchhaltung)', `SELECT extract(year FROM coalesce(service_period_end, invoice_date))::int j, round(sum(amount_gross)::numeric, 2)::float s, count(*)::int n
      FROM expense_bookings WHERE property_id = $1 AND archived_at IS NULL GROUP BY 1 ORDER BY 1 DESC LIMIT 6`, [tid],
    (r) => `${r.j}: ${r.s.toLocaleString('de-DE', { minimumFractionDigits: 2 })} € (${r.n} Buchungen)`);
    await sicher('Offene Fristen', `SELECT termin::text t, bezeichnung FROM objekt_fristen WHERE property_id = $1 AND erledigt_am IS NULL ORDER BY termin LIMIT 15`, [tid],
      (r) => `${r.t}: ${r.bezeichnung}`);
  }
  return raus;
}

/** Textmappe (Markdown) — keine Mieternamen: die Akte führt sie nicht in Titeln/Vermerken. */
export function chronikMarkdown(c: NonNullable<Awaited<ReturnType<typeof chronik>>>, stand = new Date()): string {
  const z: string[] = [
    `# Akte ${c.bezug.titel}`,
    '',
    `${c.bezug.artText}${c.ober ? ` · gehört zu ${c.ober.titel}` : ''} · Stand ${stand.toISOString().slice(0, 10)} · ${c.vorgaenge.length} Vorgänge, davon ${c.offen} offen`,
  ];
  if (c.unterbezuege.length) z.push('', `Umfasst: ${c.unterbezuege.map((u: any) => u.titel).join(', ')}`);
  for (const f of c.fachdaten) z.push('', `## ${f.titel}`, '', ...f.zeilen.map((x) => `- ${x}`));
  z.push('', '## Vorgänge (neueste zuerst)', '');
  for (const e of c.vorgaenge) {
    z.push(`### ${e.von}${e.bis !== e.von ? ` – ${e.bis}` : ''} · ${e.kurz ?? e.kennung} (${e.status})`, '',
      `${e.titel}${e.betrag ? ` · ${e.betrag.toLocaleString('de-DE', { minimumFractionDigits: 2 })} €` : ''}${e.ueber.length ? ` · ${e.ueber.join(', ')}` : ''}`,
      '', `${e.textArt === 'abschluss' ? 'Ergebnis' : 'Stand'}: ${e.text}`, '');
    if (e.belege.length) z.push('Belege:', ...e.belege.map((x) => `- ${x.datum ?? '–'} ${x.titel}`), '');
  }
  return z.join('\n') + '\n';
}

/**
 * Vorgeschichte für einen Auftrag: die jüngsten anderen Vorgänge der Bezüge dieses Vorgangs
 * (Firmen ausgenommen, wenn es spezifischere Bezüge gibt), eine Zeile je Vorgang.
 */
export async function vorgeschichte(kennung: string, max = 8): Promise<string[]> {
  try {
    const { rows } = await query<{ daten: Vorgang; bezug: string }>(
      `SELECT DISTINCT ON (v.id) v.daten, b.titel bezug
         FROM sek_vorgang_bezuege eigen
         JOIN sek_bezuege b ON b.id = eigen.bezug
         JOIN sek_vorgang_bezuege andere ON andere.bezug = eigen.bezug AND andere.vorgang <> eigen.vorgang AND andere.entfernt_at IS NULL
         JOIN sek_vorgaenge v ON v.id = andere.vorgang
        WHERE eigen.vorgang = $1 AND eigen.entfernt_at IS NULL AND b.art <> 'objekt'
        ORDER BY v.id`, [kennung]);
    return rows
      .sort((a, b) => (a.daten.aktualisiert < b.daten.aktualisiert ? 1 : -1))
      .slice(0, max)
      .map(({ daten: v, bezug }) => `${v.aktualisiert.slice(0, 10)} ${v.kurz ?? v.kennung} (${v.status}, über ${bezug}): `
        + (v.abschluss?.text ?? v.naechsterSchritt).replace(/\s+/g, ' ').slice(0, 300));
  } catch { return []; }
}
