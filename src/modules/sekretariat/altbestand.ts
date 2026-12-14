/**
 * Altbestand ohne Ausgang (Umbau Stufe 4, Owner-Freigabe 14.12.2026 17:40): „ruhend“ ohne Bedingung und „wartet“
 * ohne Termin stammen aus der Übernahme vom Oktober (migrate-sekretariat-json.ts) bzw. von Korrekturen vor Stufe 2.
 *
 * - `ohneAusgang()` zählt sie (Abnahmekriterium 3: Zielwert 0, tägliche Prüfung in der Aktenprüfung).
 * - `wendeEntscheidungAn()` setzt die Owner-Entscheidung je Vorgang um: wartet mit Termin, ruhend mit Bedingung und
 *   Wiedervorlage, wieder offen (Frist nah) oder erledigt. Nur nach Owner-Entscheidung (Report altbestand-entscheidung) und frischem Dump.
 */
import { query } from '../../shared/db/index.js';
import { aendereVorgang, schreibeAbbild } from './speicher.js';
import { ruhenBedingung } from './ruhen.js';
import { wartenBedingung, setzeWarten } from './warten.js';

export interface OhneAusgang { id: string; kurz: string | null; status: 'ruhend' | 'wartet' }

export async function ohneAusgang(): Promise<OhneAusgang[]> {
  const { rows } = await query<OhneAusgang>(
    `SELECT id, kurz, status FROM sek_vorgaenge
      WHERE (status = 'ruhend' AND NOT (daten ? 'ruhen')) OR (status = 'wartet' AND NOT coalesce(daten->'warten' ? 'termin', false))
      ORDER BY status, id`);
  return rows;
}

export type Entscheidung =
  | { id: string; art: 'wartet'; worauf: string; termin: string }
  | { id: string; art: 'ruhend'; bedingung: string; wiedervorlage: string }
  | { id: string; art: 'erledigt'; grund?: string }
  /** Frist erreicht oder nah: zurück nach „Für Sie“. */
  | { id: string; art: 'offen'; grund?: string };

/** Entscheidung anwenden; `trocken`: nur prüfen (Bedingungen gültig, Vorgang noch ohne Ausgang). */
export async function wendeEntscheidungAn(zustand: string, liste: Entscheidung[], o: { trocken: boolean; zeit?: string }):
  Promise<{ angewendet: string[]; uebersprungen: Array<{ id: string; grund: string }> }> {
  const zeit = o.zeit ?? new Date().toISOString();
  const offen = new Set((await ohneAusgang()).map((x) => x.id));
  const angewendet: string[] = []; const uebersprungen: Array<{ id: string; grund: string }> = [];
  for (const e of liste) {
    if (!offen.has(e.id)) { uebersprungen.push({ id: e.id, grund: 'hat schon einen Ausgang oder anderen Status' }); continue; }
    let aenderung: (v: any) => void;
    try {
      if (e.art === 'wartet') {
        const w = wartenBedingung(e.worauf, e.termin, zeit, 'owner');
        aenderung = (v) => { setzeWarten(v, w); };
      } else if (e.art === 'ruhend') {
        const r = ruhenBedingung(e.bedingung, e.wiedervorlage, zeit);
        aenderung = (v) => { v.status = 'ruhend'; v.ruhen = r; delete v.warten; delete v.wartetAuf; };
      } else if (e.art === 'offen') {
        aenderung = (v) => { v.status = 'offen'; delete v.ruhen; delete v.warten; delete v.wartetAuf;
          v.geweckt = { zeit, grund: `Altbestand: ${e.grund ?? 'wieder offen'}`, bedingung: null }; };
      } else {
        aenderung = (v) => { v.status = 'erledigt'; v.verweis = `Altbestand bereinigt ${zeit.slice(0, 10)}${e.grund ? `: ${e.grund}` : ''}`; delete v.ruhen; delete v.warten; };
      }
    } catch (err: any) { uebersprungen.push({ id: e.id, grund: String(err?.message ?? err) }); continue; }
    if (o.trocken) { angewendet.push(e.id); continue; }
    let abgewiesen: string[] | null = null;
    await aendereVorgang(zustand, e.id, (v) => { aenderung(v); v.aktualisiert = zeit; },
      { abbild: false, akteur: 'korrektur', quelle: 'altbestand', beiAbweisung: (x) => { abgewiesen = x; } });
    if (abgewiesen) { uebersprungen.push({ id: e.id, grund: `Tabelle: ${(abgewiesen as string[]).join('; ')}` }); continue; }
    await query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,'statuswechsel','system','sekretariat',$2,$3::jsonb,$4)`,
      [e.id, `Altbestand bereinigt (Owner-Entscheidung): ${e.art}`, JSON.stringify(e), zeit]);
    angewendet.push(e.id);
  }
  if (!o.trocken && angewendet.length) await schreibeAbbild(zustand);
  return { angewendet, uebersprungen };
}

/**
 * Abnahmekriterium 3 (Zielwert 0): tägliche Prüfung in der Aktenprüfung. Scharf erst nach der Owner-Entscheidung zum
 * Altbestand (Owner 14.12.2026: „Sperre erst aktivieren, wenn der Owner entschieden hat“) — Marke `ausgang-scharf`
 * im Sekretariat-Zustand, gesetzt von altbestand-anwenden.ts --anwenden. Vorher nur eine Zeile im Log.
 */
export const AUSGANG_MARKE = 'ausgang-scharf';
export function ausgangAbschnitt(liste: OhneAusgang[], scharf: boolean, kopfFuer?: string): string | null {
  if (!scharf || !liste.length) return null;
  /* Ohne Aktenprüfungs-Befunde gibt es keinen Report — dann einen eigenen mit Kopfblock (Telegram liest nur ihn). */
  const kopf = kopfFuer ? ['---', `titel: Aktenprüfung ${kopfFuer.split('-').reverse().join('.')} – ${liste.length} ohne Ausgang`, 'status: hinweis',
    'aufgabe: Tägliche Prüfung – kein Vorgang ohne Ausgang (Abnahmekriterium 3)',
    `ergebnis: ${JSON.stringify([`${liste.length} Vorgang/Vorgänge ohne Termin bzw. Bedingung`])}`,
    'aktion: "Je Vorgang Termin oder Bedingung setzen oder erledigen"', 'tests: n/a', 'rote_zone: nein', 'dauer_min: 1', '---',
    `# Aktenprüfung ${kopfFuer}`, ''] : [];
  return [...kopf, '## Vorgänge ohne Ausgang (Zielwert 0)', '',
    `${liste.length} Vorgang/Vorgänge ohne Termin bzw. Bedingung — bitte Termin oder Bedingung setzen oder erledigen:`, '',
    ...liste.map((x) => `- ${x.kurz ?? x.id} (${x.status})`), ''].join('\n');
}
