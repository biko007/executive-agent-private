/**
 * mein-jahr/quellen — liest alle Quellen für „Mein Jahr“, nur lesend; geschrieben wird allein die Owner-Eingabe
 * (system_settings, Schlüssel „mein_jahr“, mit Audit). Keine neue Tabelle, keine Migration.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { query } from '../../shared/db/index.js';
import { log as auditLog } from '../../shared/audit/index.js';
import { loadOuraTokens } from '../health/index.js';
import type { Korrektur, Ort, Punkt, ReiseEintrag } from './aufenthalt.js';

const PERSONAL = path.join(os.homedir(), '.openclaw', 'workspace', 'artifacts', 'personal');
export const REISE_ORDNER = path.join(PERSONAL, 'travel');
export const SEK_ZUSTAND = path.join(PERSONAL, 'sekretariat');
export const EINSTELLUNG = 'mein_jahr';
export const ORTE: Ort[] = ['zuhause', 'boot', 'reise'];

// ── Standortpunkte ──────────────────────────────────────────────────────────
export async function ladePunkte(jahr: number): Promise<Punkt[]> {
  /* Ein Tag Rand auf beiden Seiten: der Nachtort des 31.12. liegt am 01.01. des Folgejahrs. */
  const { rows } = await query<any>(
    `SELECT to_char(recorded_at AT TIME ZONE 'Europe/Berlin', 'YYYY-MM-DD') AS datum,
            to_char(recorded_at AT TIME ZONE 'Europe/Berlin', 'HH24:MI') AS uhr,
            lat::float AS lat, lon::float AS lon, altitude_m::float AS hoehe, coalesce(label, '') AS label
       FROM location_events
      WHERE recorded_at >= make_timestamptz($1 - 1, 12, 31, 0, 0, 0, 'Europe/Berlin')
        AND recorded_at <  make_timestamptz($1 + 1, 1, 2, 0, 0, 0, 'Europe/Berlin')
      ORDER BY recorded_at`, [jahr]);
  return rows.map((r) => ({ datum: r.datum, uhr: r.uhr, lat: Number(r.lat), lon: Number(r.lon), hoehe: r.hoehe == null ? null : Number(r.hoehe), label: r.label }));
}
export async function standortStand(): Promise<{ erster: string | null; letzter: string | null; anzahl: number }> {
  const { rows } = await query<any>(`SELECT min(recorded_at) AS a, max(recorded_at) AS b, count(*)::int AS n FROM location_events`);
  return { erster: rows[0]?.a ? new Date(rows[0].a).toISOString() : null, letzter: rows[0]?.b ? new Date(rows[0].b).toISOString() : null, anzahl: rows[0]?.n ?? 0 };
}

// ── Reiter Reisen ───────────────────────────────────────────────────────────
export interface ReiseDatei extends ReiseEintrag {
  buchungen: { anbieter: string; art: string; preis: number; waehrung: string }[];
  fluege: { datum: string; titel: string }[];
}
export function ladeReisen(ordner = REISE_ORDNER): ReiseDatei[] {
  let dateien: string[] = [];
  try { dateien = fs.readdirSync(ordner).filter((f) => f.endsWith('.json')); } catch { return []; }
  const aus: ReiseDatei[] = [];
  for (const f of dateien) {
    try {
      const d = JSON.parse(fs.readFileSync(path.join(ordner, f), 'utf-8'));
      if (!/^\d{4}-\d{2}-\d{2}/.test(String(d.start_date || '')) || !/^\d{4}-\d{2}-\d{2}/.test(String(d.end_date || ''))) continue;
      const buchungen = (Array.isArray(d.reise?.buchungen) ? d.reise.buchungen : [])
        .filter((b: any) => typeof b?.preis === 'number' && b.preis > 0 && !/ungültig|storniert|nie abgebucht/i.test(`${b.status ?? ''} ${b.anbieter ?? ''}`))
        .map((b: any) => ({ anbieter: String(b.anbieter ?? ''), art: String(b.art ?? ''), preis: b.preis, waehrung: String(b.waehrung || 'EUR') }));
      const fluege = (Array.isArray(d.segments) ? d.segments : []).filter((s: any) => s?.type === 'flight')
        .map((s: any) => ({ datum: String(s.flug?.datum || String(s.datetime_local || '').slice(0, 10)), titel: String(s.title || '') }))
        .filter((s: any) => /^\d{4}-\d{2}-\d{2}$/.test(s.datum));
      aus.push({ id: String(d.id || f.replace(/\.json$/, '')), name: String(d.name || d.destination || d.id), start: d.start_date.slice(0, 10),
        ende: d.end_date.slice(0, 10), land: d.country_code ? String(d.country_code).toUpperCase() : null, buchungen, fluege });
    } catch { /* unlesbare Datei: Reiter Reisen zeigt sie ebenso wenig */ }
  }
  return aus.sort((a, b) => a.start.localeCompare(b.start));
}

// ── Owner-Eingaben ──────────────────────────────────────────────────────────
export interface Einstellung { tage: Record<string, Korrektur> }
export async function ladeEinstellung(): Promise<Einstellung> {
  const { rows } = await query<any>(`SELECT value FROM system_settings WHERE key = $1`, [EINSTELLUNG]);
  const v = rows[0]?.value ?? {};
  return { tage: v.tage && typeof v.tage === 'object' ? v.tage : {} };
}

/**
 * Setzt oder entfernt (ort = null → zurück zur Ableitung) die Owner-Eingabe für einen Zeitraum. Nur vergangene Tage und heute.
 * Atomar per jsonb-Ausdruck; Audit je Aufruf mit vorher/nachher.
 */
export async function setzeTage(eingabe: { von: string; bis?: string; ort: Ort | null }, akteur: string, heute: string, jetzt = new Date()) {
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  const von = String(eingabe.von || ''); const bis = String(eingabe.bis || eingabe.von || '');
  if (!iso.test(von) || !iso.test(bis) || bis < von) throw new EingabeFehler('Zeitraum ungültig (von/bis als JJJJ-MM-TT).');
  if (bis > heute) throw new EingabeFehler('Nur vergangene Tage und heute lassen sich setzen.');
  if (eingabe.ort !== null && !ORTE.includes(eingabe.ort)) throw new EingabeFehler('Ort muss zuhause, boot oder reise sein.');
  const tage: string[] = [];
  for (let d = von; d <= bis; d = new Date(Date.parse(`${d}T12:00:00Z`) + 86400000).toISOString().slice(0, 10)) tage.push(d);
  if (tage.length > 400) throw new EingabeFehler('Höchstens 400 Tage auf einmal.');
  const vorher = (await ladeEinstellung()).tage;
  const neu = { ...vorher };
  for (const d of tage) {
    if (eingabe.ort === null) delete neu[d];
    else neu[d] = { ort: eingabe.ort, zeit: jetzt.toISOString(), von: akteur };
  }
  await query(
    `INSERT INTO system_settings (key, value, updated_at, created_at) VALUES ($1, $2::jsonb, now(), now())
     ON CONFLICT (key) DO UPDATE SET value = jsonb_set(coalesce(system_settings.value, '{}'::jsonb), '{tage}', $2::jsonb->'tage'), updated_at = now()`,
    [EINSTELLUNG, JSON.stringify({ tage: neu })]);
  await auditLog({
    actor: akteur, module: 'mein-jahr', action: eingabe.ort === null ? 'tag.zuruecksetzen' : 'tag.setzen', entityType: 'mein_jahr_tag',
    entityId: von === bis ? von : `${von}..${bis}`,
    before: Object.fromEntries(tage.map((d) => [d, vorher[d]?.ort ?? null])) as any,
    after: Object.fromEntries(tage.map((d) => [d, eingabe.ort])) as any, source: 'dashboard',
  });
  return { tage: tage.length, ort: eingabe.ort };
}
export class EingabeFehler extends Error {}

// ── Kartenumsätze im Ausland (nur Hinweis auf offenen Tagen) ────────────────
const MUSTER_A = /^(.+?)\s([A-Z]{2,3})\s(.+?)\s([A-Z]{3})\s([\d.,]+)\sKURS:.*?Umsatz vom (\d\d)\.(\d\d)\.(\d{4})/;
const MUSTER_B = /^(.+?)\s\|\s[^|]*\|\s([\d.,]+)\s([A-Z]{3})\sKurs[^|]*\|\s*Einkauf (\d{4}-\d{2}-\d{2})/;
export function kartenHinweis(zweck: string, gegenpartei: string): { datum: string; text: string } | null {
  const a = MUSTER_A.exec(zweck);
  if (a) return { datum: `${a[8]}-${a[7]}-${a[6]}`, text: `Kartenumsatz ${a[1].trim()}, ${a[3].trim()} (${a[2]}), ${a[5]} ${a[4]}` };
  const b = MUSTER_B.exec(zweck);
  if (b && b[3] !== 'EUR') return { datum: b[4], text: `Kartenumsatz ${(gegenpartei || b[1]).trim()}, ${b[2]} ${b[3]}` };
  return null;
}
export async function ladeKartenHinweise(jahr: number): Promise<Record<string, string[]>> {
  const { rows } = await query<any>(
    `SELECT coalesce(reference, '') AS z, coalesce(counterparty_name, '') AS g FROM banking_transactions
      WHERE duplicate_of IS NULL AND amount < 0 AND booking_date >= make_date($1, 1, 1) AND booking_date < make_date($1 + 1, 1, 20)
        AND (reference ~ 'KURS:' OR reference ~ ' Kurs ')`, [jahr]);
  const aus: Record<string, string[]> = {};
  for (const r of rows) {
    const h = kartenHinweis(r.z, r.g);
    if (!h || !h.datum.startsWith(String(jahr))) continue;
    (aus[h.datum] ??= []).push(`${h.text} – Hinweis, kein Beleg (auch online möglich)`);
  }
  for (const k of Object.keys(aus)) aus[k] = [...new Set(aus[k])].slice(0, 4);
  return aus;
}

// ── Fuhrpark ────────────────────────────────────────────────────────────────
export async function ladeFahrzeuge() {
  const { rows: fz } = await query<any>(
    `SELECT id, vehicle_code, display_name, license_plate, current_mileage_km, source_payload->>'km_stand_datum' AS km_datum,
            coalesce(source_payload->>'vehicle_type', source_payload->>'type', '') AS typ
       FROM vehicles WHERE status = 'active' AND archived_at IS NULL ORDER BY id`);
  const { rows: srv } = await query<any>(
    `SELECT vehicle_id, service_date::text AS datum, mileage_km, cost::float AS kosten, coalesce(service_type, '') AS art FROM vehicle_service_records ORDER BY service_date`);
  const { rows: steuer } = await query<any>(`SELECT vehicle_id, tax_year, amount::float AS betrag FROM vehicle_tax_records`);
  const { rows: pol } = await query<any>(
    `SELECT vehicle_id, company, annual_premium::float AS praemie, valid_from::text AS von, valid_to::text AS bis FROM vehicle_insurance_policies WHERE status = 'active'`);
  return { fz, srv, steuer, pol };
}

// ── Zähler ──────────────────────────────────────────────────────────────────
export async function ladeZaehler() {
  const { rows: m } = await query<any>(
    `SELECT m.id, upper(p.code) AS objekt, m.medium, m.meter_number AS nummer, m.is_main_meter AS haupt,
            coalesce(m.submetering_purpose, '') AS zweck, coalesce(m.notes, '') AS notiz
       FROM meters m JOIN properties p ON p.id = m.property_id
      WHERE m.scope_type = 'property' AND m.active ORDER BY p.code, m.medium, m.id`);
  const { rows: r } = await query<any>(
    `SELECT meter_id, to_char(read_at AT TIME ZONE 'Europe/Berlin', 'YYYY-MM-DD') AS datum, value::float AS wert, unit AS einheit,
            coalesce(is_estimated, false) AS geschaetzt
       FROM meter_readings ORDER BY read_at`);
  return { zaehler: m, staende: r };
}

// ── Sekretariat / Hans Dampf ────────────────────────────────────────────────
export async function ladeErledigte(jahr: number): Promise<{ gesamt: number; familie: number }> {
  const { rows } = await query<any>(
    `SELECT count(*)::int AS n, count(*) FILTER (WHERE v.mandant = 'familie' OR v.daten->>'mandant' = 'familie')::int AS f
       FROM sek_vorgaenge v
      WHERE v.status = 'erledigt'
        AND extract(year FROM coalesce(
              (SELECT max(e.zeit) FROM sek_ereignisse e WHERE e.vorgang = v.id AND e.art = 'vermerk'
                  AND e.text ~ '→ erledigt' AND e.text !~ '(abgewiesen|nicht übernommen)'),
              v.updated_at) AT TIME ZONE 'Europe/Berlin') = $1`, [jahr]);
  return { gesamt: rows[0]?.n ?? 0, familie: rows[0]?.f ?? 0 };
}

/** Erfasste KI-Kosten in USD je Quelle (Protokolle der Läufe; die Anthropic-Abrechnung selbst ist nicht angebunden). */
export async function ladeKiKosten(jahr: number, zustand = SEK_ZUSTAND) {
  const jsonl = (datei: string) => {
    try { return fs.readFileSync(datei, 'utf-8').split('\n').filter(Boolean).map((z) => { try { return JSON.parse(z); } catch { return null; } }).filter(Boolean); }
    catch { return []; }
  };
  const summe = (zeilen: any[]) => {
    let usd = 0; let ab: string | null = null;
    for (const z of zeilen) {
      const t = String(z.zeit || '');
      if (!t.startsWith(String(jahr))) continue;
      usd += Number(z.kostenUsd) || 0; if (!ab || t < ab) ab = t;
    }
    return { usd: Math.round(usd * 100) / 100, ab: ab ? ab.slice(0, 10) : null };
  };
  const rueck = fs.existsSync(zustand) ? fs.readdirSync(zustand).filter((d) => /^rueckstand/.test(d)).flatMap((d) => jsonl(path.join(zustand, d, 'kosten.jsonl'))) : [];
  let belegdaten: any[] = [];
  try { belegdaten = fs.readdirSync(path.join(zustand, 'belegdaten')).filter((f) => f.endsWith('.json')).map((f) => { try { return JSON.parse(fs.readFileSync(path.join(zustand, 'belegdaten', f), 'utf-8')); } catch { return null; } }).filter(Boolean); } catch { /* keine Belegdaten */ }
  const { rows } = await query<any>(
    `SELECT coalesce(sum(kosten_usd), 0)::float AS usd, min(zeit) AS ab FROM hd_kosten WHERE extract(year FROM zeit AT TIME ZONE 'Europe/Berlin') = $1`, [jahr]);
  const quellen = [
    { name: 'Stundenlauf Sekretariat (Bewertung neuer Post)', datei: 'sekretariat/kosten.jsonl', ...summe(jsonl(path.join(zustand, 'kosten.jsonl'))) },
    { name: 'Prüfläufe Sekretariat (Regression)', datei: 'sekretariat/regression/laeufe.jsonl', ...summe(jsonl(path.join(zustand, 'regression', 'laeufe.jsonl'))) },
    { name: 'Rückstand-Läufe Sekretariat', datei: 'sekretariat/rueckstand*/kosten.jsonl', ...summe(rueck) },
    { name: 'Belegautomatik (Beleg lesen)', datei: 'sekretariat/belegdaten/*.json', ...summe(belegdaten) },
    { name: 'Hans Dampf (Telegram, Befehle)', datei: 'Tabelle hd_kosten', usd: Math.round(Number(rows[0]?.usd || 0) * 100) / 100, ab: rows[0]?.ab ? new Date(rows[0].ab).toISOString().slice(0, 10) : null },
  ];
  return { quellen, usd: Math.round(quellen.reduce((a, q) => a + q.usd, 0) * 100) / 100 };
}

// ── Snow Monitor ────────────────────────────────────────────────────────────
export async function ladeSkigebiete() {
  const { rows } = await query<any>(
    `SELECT id, name, lat, lon, hoehe_tal, stammdaten->'saison' AS saison FROM snow_gebiete WHERE aktiv`);
  return rows.map((r) => ({ id: r.id, name: r.name, lat: Number(r.lat), lon: Number(r.lon), tal: Number(r.hoehe_tal) || 0,
    saison: Array.isArray(r.saison) && r.saison.length === 2 ? [String(r.saison[0]), String(r.saison[1])] as [string, string] : null }));
}

// ── Oura-Trainings (nur lesend, eine Stunde zwischengespeichert) ───────────
const ouraCache = new Map<number, { zeit: number; daten: { tag: string; art: string; km: number | null }[] | null; fehler: string | null }>();
export async function ladeOuraTrainings(jahr: number): Promise<{ daten: { tag: string; art: string; km: number | null }[] | null; fehler: string | null }> {
  const c = ouraCache.get(jahr);
  if (c && Date.now() - c.zeit < 3600_000) return c;
  let ergebnis: { daten: { tag: string; art: string; km: number | null }[] | null; fehler: string | null };
  try {
    const t = await loadOuraTokens();
    if (!t?.access_token) throw new Error('keine Oura-Anmeldung');
    const daten: { tag: string; art: string; km: number | null }[] = [];
    let naechste: string | null = null;
    do {
      const u = new URL('https://api.ouraring.com/v2/usercollection/workout');
      u.searchParams.set('start_date', `${jahr}-01-01`); u.searchParams.set('end_date', `${jahr}-12-31`);
      if (naechste) u.searchParams.set('next_token', naechste);
      const res = await fetch(u, { headers: { Authorization: `Bearer ${t.access_token}` }, signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`Oura HTTP ${res.status}`);
      const j: any = await res.json();
      for (const w of j.data ?? []) daten.push({ tag: String(w.day), art: String(w.activity), km: typeof w.distance === 'number' ? w.distance / 1000 : null });
      naechste = j.next_token || null;
    } while (naechste);
    ergebnis = { daten, fehler: null };
  } catch (e: any) { ergebnis = { daten: null, fehler: String(e?.message || e) }; }
  ouraCache.set(jahr, { zeit: Date.now(), ...ergebnis });
  return ergebnis;
}
