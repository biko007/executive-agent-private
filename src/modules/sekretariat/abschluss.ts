/**
 * sekretariat/abschluss — Abschlussvermerk je erledigtem Vorgang (Gedächtnis b, Owner 03.12.2026).
 *
 * Beim Erledigen bleiben Mails und Verlauf vollständig in der Akte. Damit in zwei, drei Jahren
 * niemand jeden Vorgang neu lesen muss, entsteht ein Vermerk in zwei bis drei Sätzen: was war,
 * Ergebnis, Kosten, Folgetermin. Er wird im Stundenlauf für erledigte Vorgänge ohne (aktuellen)
 * Vermerk erzeugt — gleich, ob im Dashboard, per Rückmeldung oder per Korrektur erledigt.
 *
 * Der Vermerk ist eine Zusammenfassung fremder Post durch die KI: Er steht als solcher im Verlauf
 * (Ereignis „vermerk“, Quelle KI) und ist vom Owner im Dashboard änderbar. Ein Owner-Text wird nie
 * von der KI überschrieben. Erfundenes wird durch die Vorgabe „nur, was in den Unterlagen steht“
 * und die Angabe der Grundlage (Anzahl Elemente/Ereignisse) begrenzt.
 */
import { query, getClient } from '../../shared/db/index.js';
import { aendereVorgang, schreibeAbbild } from './speicher.js';
import { kostenUsd, type KiClient } from './ki.js';
import { maskiere } from '../mail-register/relevanz.js';
import type { ElementStand, Vorgang } from './lauf.js';

/** Höchstens so viele Vermerke je Stundenlauf (Kosten; der Rest folgt im nächsten Lauf). */
export const ABSCHLUSS_JE_LAUF = 15;

export const ABSCHLUSS_SYSTEM = [
  'Du schreibst den Abschlussvermerk zu einem erledigten Vorgang aus der Akte von Jürgen Bickel (Owner).',
  'Zwei bis drei Sätze, Deutsch, sachlich: worum ging es, was ist das Ergebnis, Beträge mit Euro, Folgetermin oder offene Restpunkte.',
  'Nur was in den Unterlagen steht — nichts ergänzen, nichts vermuten. Fehlt das Ergebnis, schreibe „Ergebnis nicht dokumentiert“.',
  'Keine Mieternamen (stattdessen Objekt und Einheit), keine Kontonummern, keine Zugangsdaten.',
  'Antworte nur mit dem Vermerk, ohne Überschrift.',
].join('\n');

/** Was die KI über den Vorgang zu sehen bekommt — kurz, ohne Mailtexte (die liegen nicht in der Akte). */
export function abschlussNutzer(v: Vorgang, elemente: ElementStand[], ereignisse: Array<{ zeit: string; art: string; text: string | null }>): string {
  const z = (s: unknown, n = 300) => maskiere(String(s ?? '')).replace(/\s+/g, ' ').slice(0, n);
  return [
    `Vorgang: ${v.kurz ?? v.kennung} — ${z(v.titel, 160)}${v.objekt ? ` · Objekt ${v.objekt}` : ''}`,
    `Angelegt ${v.erstellt.slice(0, 10)}, erledigt/zuletzt ${v.aktualisiert.slice(0, 10)}${v.verweis ? ` · Verweis: ${z(v.verweis, 200)}` : ''}`,
    `Letzter Stand laut Akte: ${z(v.naechsterSchritt, 500)}`,
    '',
    'Elemente (Datum · Richtung · Absender · Betreff · Bewertung · Beträge · Fristen):',
    ...elemente.sort((a, b) => a.datum.localeCompare(b.datum)).slice(-25).map((e) => {
      const b = e.bewertung;
      const betraege = (b?.fakten?.betraege ?? []).filter((x) => x.betrag < 100_000).map((x) => `${x.betrag} € ${z(x.bezeichnung, 40)}`).join('; ');
      const fristen = (b?.fakten?.fristen ?? []).map((f) => `${f.datum} ${z(f.was, 40)}`).join('; ');
      return `- ${e.datum.slice(0, 10)} · ${e.richtung === 'gesendet' ? 'gesendet vom Owner' : 'eingegangen'} · ${z(e.von, 60)} · ${z(e.titel, 140)}`
        + (b ? ` · ${z(b.naechsterSchritt, 200)}` : '') + (betraege ? ` · Beträge: ${betraege}` : '') + (fristen ? ` · Fristen: ${fristen}` : '');
    }),
    '',
    'Verlauf (Owner-Hinweise, Freigaben, Statuswechsel):',
    ...(ereignisse.length ? ereignisse.slice(-20).map((x) => `- ${x.zeit.slice(0, 10)} ${x.art}: ${z(x.text, 200)}`) : ['- keiner']),
  ].join('\n');
}

/** Erledigte Vorgänge, deren Vermerk fehlt oder veraltet ist (nie Owner-Texte). */
export async function offeneAbschluesse(grenze = ABSCHLUSS_JE_LAUF, nur?: string[]): Promise<Vorgang[]> {
  const { rows } = await query<{ daten: Vorgang }>(
    `SELECT daten FROM sek_vorgaenge
      WHERE status = 'erledigt'
        AND (daten->'abschluss' IS NULL
             OR (daten->'abschluss'->>'quelle' = 'ki' AND daten->'abschluss'->>'stand' < daten->>'aktualisiert'))
        ${nur ? 'AND id = ANY($2::text[])' : ''}
      ORDER BY daten->>'aktualisiert' DESC LIMIT $1`, nur ? [grenze, nur] : [grenze]);
  return rows.map((r) => r.daten);
}

export async function erzeugeAbschluesse(o: { ki: KiClient; zustand: string; grenze?: number; nur?: string[]; jetzt?: Date; log?: (s: string) => void }):
  Promise<{ erzeugt: number; fehler: number; kostenUsd: number }> {
  const offen = await offeneAbschluesse(o.grenze ?? ABSCHLUSS_JE_LAUF, o.nur);
  let erzeugt = 0, fehler = 0, kosten = 0;
  for (const v of offen) {
    try {
      const [el, er] = await Promise.all([
        query<{ daten: ElementStand }>('SELECT daten FROM sek_elemente WHERE id = ANY($1::text[])', [v.elemente ?? []]),
        query<{ zeit: Date; art: string; text: string | null }>(
          `SELECT zeit, art, text FROM sek_ereignisse WHERE vorgang = $1 AND art <> 'vermerk' ORDER BY zeit, id`, [v.kennung]),
      ]);
      const antwort = await o.ki(ABSCHLUSS_SYSTEM, abschlussNutzer(v, el.rows.map((r) => r.daten),
        er.rows.map((x) => ({ zeit: new Date(x.zeit).toISOString(), art: x.art, text: x.text }))));
      kosten += kostenUsd(antwort.tokensEin, antwort.tokensAus, antwort.cacheLesen, antwort.cacheSchreiben);
      const text = antwort.text.trim().replace(/^#+\s.*\n/, '').slice(0, 1200);
      if (text.length < 20) throw new Error('Vermerk leer');
      const zeit = (o.jetzt ?? new Date()).toISOString();
      const neu = await aendereVorgang(o.zustand, v.kennung, (x) => {
        if (x.abschluss?.quelle === 'owner' || x.status !== 'erledigt') return false;   // inzwischen Owner-Text oder wieder offen
        x.abschluss = { text, zeit, quelle: 'ki', stand: x.aktualisiert };
      }, { abbild: false, akteur: 'stundenlauf', quelle: 'abschluss.vermerk' });
      if (neu) {
        await query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten) VALUES ($1,'vermerk','system','sekretariat',$2,$3::jsonb)`,
          [v.kennung, text, JSON.stringify({ quelle: 'ki', grundlage: { elemente: el.rows.length, ereignisse: er.rows.length } })]);
        erzeugt++;
      }
    } catch (e: any) {
      fehler++;
      o.log?.(`[sekretariat] Abschlussvermerk ${v.kennung} nicht erzeugt: ${String(e?.message ?? e).slice(0, 160)}`);
    }
  }
  if (erzeugt) await schreibeAbbild(o.zustand);
  return { erzeugt, fehler, kostenUsd: Math.round(kosten * 10000) / 10000 };
}

/** Owner schreibt oder korrigiert den Vermerk. Er bleibt dann, bis der Owner ihn wieder ändert. */
export async function abschlussSetzen(schluessel: string, text: string, akteur: string, zustand: string) {
  const t = String(text ?? '').trim().slice(0, 2000);
  if (!t) throw Object.assign(new Error('Text fehlt'), { status: 400, code: 'TEXT_FEHLT' });
  const { rows } = await query<{ id: string }>(`SELECT id FROM sek_vorgaenge WHERE id = $1 OR kurz = $1 OR daten->'kurzFrueher' ? $1 ORDER BY (id = $1 OR kurz = $1) DESC LIMIT 1`, [schluessel]);
  if (!rows[0]) throw Object.assign(new Error('Vorgang unbekannt'), { status: 404, code: 'VORGANG_UNBEKANNT' });
  const zeit = new Date().toISOString();
  await aendereVorgang(zustand, rows[0].id, (v) => { v.abschluss = { text: t, zeit, quelle: 'owner', stand: v.aktualisiert }; }, { akteur: 'owner', quelle: 'abschluss.owner' });
  const c = await getClient();
  try {
    await c.query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten) VALUES ($1,'vermerk','dashboard',$2,$3,'{"quelle":"owner"}'::jsonb)`,
      [rows[0].id, akteur, t]);
  } finally { c.release(); }
  return { ok: true };
}
