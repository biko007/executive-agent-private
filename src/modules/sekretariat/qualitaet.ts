/**
 * sekretariat/qualitaet — Wochenkennzahlen im Montagsbriefing (Owner-Freigabe 10.12.2026, Punkt 8).
 *
 * Fünf Kennzahlen, je Montag eine Zeile:
 *   1. Ruhende ohne Bedingung (Punkt 1) und offene ohne nächsten Schritt — Bestand
 *   2. Geldbewegungen ohne Vorgang (Punkt 2, > 100 €, 30 Tage) — Bestand
 *   3. überfällige Zahlungsquellen (Punkt 3: Status fällig/Lücke/veraltet/Format offen) — Bestand
 *   4. Owner-Korrekturen der letzten 7 Tage: Dashboard-Ereignisse `dashboard:*` der Art bezug/korrektur/anweisung
 *      plus Owner-Einträge in `korrekturen.jsonl` (Chat/Telegram laufen über cc)
 *   5. Fehlklassifikationen der Woche: davon Zuordnungs-/Objektkorrekturen (bezug, korrektur, Korrektur mit Objekt/Element),
 *      dazu der letzte Regressionslauf (Punkt 7) als Quote
 * Rein lesend. Fehler einer Quelle → „?“ statt der Zahl, die Zeile bleibt.
 */
import { query } from '../../shared/db/index.js';
import { ladeKorrekturen } from './korrektur.js';
import { ladeLaeufe } from './regression.js';

export interface Qualitaet {
  ruhendOhneBedingung: number | null;
  offenOhneSchritt: number | null;
  bewegungenOhneVorgang: number | null;
  quellenUeberfaellig: number | null;
  korrekturen: number | null;
  fehlklassifikationen: number | null;
  regression: { objekt: string; vorgang: string; zeit: string } | null;
}

const zahl = (n: number | null) => (n == null ? '?' : String(n));

/** Montagszeile (rein). Andere Tage: keine Zeile. */
export function qualitaetZeile(q: Qualitaet, wochentag: number, link: string): string | null {
  if (wochentag !== 1) return null;
  const teile = [
    `ruhend ohne Bedingung ${zahl(q.ruhendOhneBedingung)}`,
    `offen ohne Schritt ${zahl(q.offenOhneSchritt)}`,
    `Bewegungen ohne Vorgang ${zahl(q.bewegungenOhneVorgang)}`,
    `Quellen überfällig ${zahl(q.quellenUeberfaellig)}`,
    `Owner-Korrekturen ${zahl(q.korrekturen)}`,
    `Fehlklassifikationen ${zahl(q.fehlklassifikationen)}${q.regression ? ` (Regression Vorgang ${q.regression.vorgang}, Objekt ${q.regression.objekt})` : ''}`,
  ];
  return `📏 Qualität (Woche): ${teile.join(' · ')} → ${link}`;
}

/** Zählt Owner-Korrekturen und Fehlklassifikationen aus Korrekturdatei-Einträgen (rein). */
export function zaehleKorrekturdatei(k: { quelle?: string; art?: string; zeit?: string; aenderung?: Record<string, unknown> }[], ab: string):
  { korrekturen: number; fehl: number } {
  const owner = k.filter((x) => x.quelle === 'owner' && (x.zeit ?? '') >= ab);
  const fehl = owner.filter((x) => x.art === 'zuordnung' || (x.aenderung && ('objekt' in x.aenderung || 'element' in x.aenderung)));
  return { korrekturen: owner.length, fehl: fehl.length };
}

async function sicher<T>(f: () => Promise<T>): Promise<T | null> {
  try { return await f(); } catch { return null; }
}

export async function qualitaetsKennzahlen(o: {
  zustand: string; jetzt?: Date;
  bewegungen: () => Promise<number>; quellen: () => Promise<number>;
}): Promise<Qualitaet> {
  const jetzt = o.jetzt ?? new Date();
  const ab = new Date(jetzt.getTime() - 7 * 864e5).toISOString();
  const bestand = await sicher(async () => (await query<{ r: string; o: string }>(
    `SELECT count(*) FILTER (WHERE status = 'ruhend' AND coalesce(daten->'ruhen'->>'bedingung', '') = '') AS r,
            count(*) FILTER (WHERE status = 'offen' AND coalesce(daten->>'naechsterSchritt', '') = '') AS o
       FROM sek_vorgaenge`)).rows[0]);
  const dash = await sicher(async () => (await query<{ k: string; f: string }>(
    `SELECT count(*) AS k, count(*) FILTER (WHERE art IN ('bezug', 'korrektur')) AS f
       FROM sek_ereignisse WHERE akteur LIKE 'dashboard:%' AND art IN ('bezug', 'korrektur', 'anweisung') AND zeit >= $1`, [ab])).rows[0]);
  const datei = (() => { try { return zaehleKorrekturdatei(ladeKorrekturen(o.zustand) as any, ab); } catch { return null; } })();
  const lauf = (() => { try { return ladeLaeufe().slice(-1)[0] ?? null; } catch { return null; } })();
  return {
    ruhendOhneBedingung: bestand ? Number(bestand.r) : null,
    offenOhneSchritt: bestand ? Number(bestand.o) : null,
    bewegungenOhneVorgang: await sicher(o.bewegungen),
    quellenUeberfaellig: await sicher(o.quellen),
    korrekturen: dash && datei ? Number(dash.k) + datei.korrekturen : null,
    fehlklassifikationen: dash && datei ? Number(dash.f) + datei.fehl : null,
    regression: lauf && lauf.bewertet ? { objekt: `${lauf.objektOk}/${lauf.bewertet}`, vorgang: `${lauf.vorgangOk}/${lauf.bewertet}`, zeit: lauf.zeit } : null,
  };
}
