/**
 * snow/store — Datenbankzugriff des Snow Monitors (nur Tabellen snow_*).
 *
 * Prognosen: INSERT … ON CONFLICT DO NOTHING — nie überschreiben.
 * Beobachtungen: Upsert je (Gebiet, Tag, Quelle) — eine spätere Korrektur
 * derselben Quelle ersetzt den Tageswert, andere Quellen bleiben unberührt.
 */
import { query } from '../../shared/db/index.js';
import { bezugsHoehe, type Gebiet } from './stammdaten.js';
import type { KlimaDaten } from './quellen/klima.js';
import type { EnsoStand } from './quellen/enso.js';

/** Mehrzeiliges INSERT in Blöcken (Postgres: max. 65 535 Parameter). */
async function mehrfach(sqlKopf: string, spalten: number, zeilen: unknown[][], sqlFuss = ''): Promise<void> {
  const block = Math.max(1, Math.floor(30_000 / spalten));
  for (let i = 0; i < zeilen.length; i += block) {
    const teil = zeilen.slice(i, i + block);
    const werte: unknown[] = [];
    const platz = teil.map((z, j) => `(${z.map((_, k) => `$${j * spalten + k + 1}`).join(',')})`);
    for (const z of teil) werte.push(...z);
    await query(`${sqlKopf} VALUES ${platz.join(',')} ${sqlFuss}`, werte);
  }
}

/* ── Gebiete ──────────────────────────────────────────────────────────── */

export interface GebietZeile { id: string; stammdaten: Gebiet; hoehe_bezug: number; zuordnung: any; zuordnung_at: string | null; aktiv: boolean }

export async function syncGebiete(gebiete: Gebiet[], ausgeschlossen: string[]): Promise<number> {
  const aus = new Set(ausgeschlossen);
  for (const g of gebiete) {
    await query(
      `INSERT INTO snow_gebiete (id, name, land, region, kategorie, lat, lon, hoehe_tal, hoehe_berg, hoehe_bezug, stammdaten, aktiv, aktualisiert_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())
       ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, land=EXCLUDED.land, region=EXCLUDED.region, kategorie=EXCLUDED.kategorie,
         lat=EXCLUDED.lat, lon=EXCLUDED.lon, hoehe_tal=EXCLUDED.hoehe_tal, hoehe_berg=EXCLUDED.hoehe_berg, hoehe_bezug=EXCLUDED.hoehe_bezug,
         stammdaten=EXCLUDED.stammdaten, aktiv=EXCLUDED.aktiv, aktualisiert_at=NOW(),
         -- Koordinaten geändert → Zuordnung neu ermitteln
         zuordnung = CASE WHEN snow_gebiete.lat <> EXCLUDED.lat OR snow_gebiete.lon <> EXCLUDED.lon OR snow_gebiete.hoehe_bezug <> EXCLUDED.hoehe_bezug
                          THEN '{}'::jsonb ELSE snow_gebiete.zuordnung END,
         zuordnung_at = CASE WHEN snow_gebiete.lat <> EXCLUDED.lat OR snow_gebiete.lon <> EXCLUDED.lon OR snow_gebiete.hoehe_bezug <> EXCLUDED.hoehe_bezug
                          THEN NULL ELSE snow_gebiete.zuordnung_at END`,
      [g.id, g.name, g.land, g.region, g.kategorie, g.lat, g.lon, g.tal, g.berg, bezugsHoehe(g), JSON.stringify(g), !aus.has(g.id)],
    );
  }
  // Aus den Stammdaten entfernte Gebiete: deaktivieren, Historie bleibt
  const ids = gebiete.map((g) => g.id);
  await query(`UPDATE snow_gebiete SET aktiv = FALSE, aktualisiert_at = NOW() WHERE NOT (id = ANY($1)) AND aktiv`, [ids]);
  return gebiete.length;
}

export async function ladeGebiete(nurAktiv = true): Promise<GebietZeile[]> {
  const r = await query(`SELECT id, stammdaten, hoehe_bezug, zuordnung, zuordnung_at, aktiv FROM snow_gebiete ${nurAktiv ? 'WHERE aktiv' : ''} ORDER BY id`);
  return r.rows;
}

export async function setzeZuordnung(id: string, zuordnung: unknown): Promise<void> {
  await query(`UPDATE snow_gebiete SET zuordnung = $2, zuordnung_at = NOW() WHERE id = $1`, [id, JSON.stringify(zuordnung)]);
}

/* ── Läufe und Fehler ─────────────────────────────────────────────────── */

export async function starteLauf(art: string): Promise<number> {
  const r = await query(`INSERT INTO snow_laeufe (art) VALUES ($1) RETURNING id`, [art]);
  return r.rows[0].id;
}

export async function beendeLauf(id: number, status: 'ok' | 'teilweise' | 'fehler', quellen: unknown, zusammenfassung: string): Promise<void> {
  await query(`UPDATE snow_laeufe SET beendet_at = NOW(), status = $2, quellen = $3, zusammenfassung = $4 WHERE id = $1`,
    [id, status, JSON.stringify(quellen), zusammenfassung.slice(0, 2000)]);
}

/** Läufe, die seit über einer Stunde „läuft" zeigen, wurden abgebrochen (Timeout, Neustart). */
export async function schliesseVerwaisteLaeufe(): Promise<number> {
  const r = await query(`UPDATE snow_laeufe SET status = 'fehler', beendet_at = NOW(),
       zusammenfassung = COALESCE(zusammenfassung, '') || 'Abgebrochen (Prozess beendet, kein Abschluss)'
     WHERE status = 'laeuft' AND gestartet_at < NOW() - INTERVAL '1 hour'`);
  return r.rowCount ?? 0;
}

export async function protokolliereFehler(laufId: number | null, quelle: string, gebiet: string | null, meldung: string): Promise<void> {
  await query(`INSERT INTO snow_fehler (lauf_id, quelle, gebiet, meldung) VALUES ($1,$2,$3,$4)`, [laufId, quelle, gebiet, meldung.slice(0, 1000)]);
}

/** Letzter erfolgreicher Abruf je Quelle über alle Läufe. */
export async function letzteErfolge(): Promise<Record<string, string>> {
  const r = await query(`
    SELECT q.key AS quelle, MAX(l.beendet_at) AS zeit
      FROM snow_laeufe l, jsonb_each(l.quellen) q
     WHERE l.beendet_at IS NOT NULL AND (q.value->>'ok')::int > 0
     GROUP BY q.key`);
  return Object.fromEntries(r.rows.map((x: any) => [x.quelle, new Date(x.zeit).toISOString()]));
}

/* ── Beobachtungen und Prognosen ──────────────────────────────────────── */

export interface BeobachtungZeile {
  gebiet: string; datum: string; quelle: string; art: 'gemessen' | 'betreiber' | 'modelliert' | 'abgeleitet';
  hoehe_m: number | null; neuschnee_cm: number | null; schneehoehe_cm: number | null; temp_min: number | null; temp_max: number | null;
}

export async function speichereBeobachtungen(z: BeobachtungZeile[]): Promise<void> {
  if (!z.length) return;
  await mehrfach(
    `INSERT INTO snow_beobachtung (gebiet, datum, quelle, art, hoehe_m, neuschnee_cm, schneehoehe_cm, temp_min, temp_max)`, 9,
    z.map((x) => [x.gebiet, x.datum, x.quelle, x.art, x.hoehe_m, x.neuschnee_cm, x.schneehoehe_cm, x.temp_min, x.temp_max]),
    `ON CONFLICT (gebiet, datum, quelle) DO UPDATE SET art=EXCLUDED.art, hoehe_m=EXCLUDED.hoehe_m,
       neuschnee_cm=COALESCE(EXCLUDED.neuschnee_cm, snow_beobachtung.neuschnee_cm),
       schneehoehe_cm=COALESCE(EXCLUDED.schneehoehe_cm, snow_beobachtung.schneehoehe_cm),
       temp_min=COALESCE(EXCLUDED.temp_min, snow_beobachtung.temp_min), temp_max=COALESCE(EXCLUDED.temp_max, snow_beobachtung.temp_max),
       abgerufen_at=NOW()`,
  );
}

export interface PrognoseZeile {
  lauf_id: number; gebiet: string; modell: string; erstellt_at: string; ziel_datum: string; horizont_tage: number;
  neuschnee_cm: number | null; niederschlag_mm: number | null; temp_min: number | null; temp_max: number | null;
  boeen_max_kmh: number | null; nullgrad_m: number | null; bewoelkung_tag: number | null;
}

export async function speicherePrognosen(z: PrognoseZeile[]): Promise<void> {
  if (!z.length) return;
  await mehrfach(
    `INSERT INTO snow_prognose (lauf_id, gebiet, modell, erstellt_at, ziel_datum, horizont_tage, neuschnee_cm, niederschlag_mm, temp_min, temp_max, boeen_max_kmh, nullgrad_m, bewoelkung_tag)`, 13,
    z.map((x) => [x.lauf_id, x.gebiet, x.modell, x.erstellt_at, x.ziel_datum, x.horizont_tage, x.neuschnee_cm, x.niederschlag_mm, x.temp_min, x.temp_max, x.boeen_max_kmh, x.nullgrad_m, x.bewoelkung_tag]),
    `ON CONFLICT DO NOTHING`,
  );
}

/** Gemessene Tageswerte einer Station (Quelle) seit `seit`, aufsteigend. */
export async function messReihe(gebiet: string, quelle: string, seit: string): Promise<Array<{ datum: string; schneehoehe_cm: number | null; neuschnee_cm: number | null }>> {
  const r = await query(
    `SELECT to_char(datum,'YYYY-MM-DD') AS datum, schneehoehe_cm::float AS schneehoehe_cm, neuschnee_cm::float AS neuschnee_cm
       FROM snow_beobachtung WHERE gebiet=$1 AND quelle=$2 AND datum >= $3 ORDER BY datum`, [gebiet, quelle, seit]);
  return r.rows;
}

/* ── Lawine, Klima, Saison, ENSO ──────────────────────────────────────── */

export async function speichereLawine(gebiet: string, datum: string, quelle: string, region: string | null, stufe: number | null): Promise<void> {
  await query(
    `INSERT INTO snow_lawine (gebiet, datum, quelle, region, stufe) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (gebiet, datum, quelle) DO UPDATE SET region=EXCLUDED.region, stufe=EXCLUDED.stufe, abgerufen_at=NOW()`,
    [gebiet, datum, quelle, region, stufe]);
}

export async function speichereKlima(gebiet: string, quelle: string, jahre: string, daten: KlimaDaten): Promise<void> {
  await query(
    `INSERT INTO snow_klima (gebiet, quelle, jahre, daten) VALUES ($1,$2,$3,$4)
     ON CONFLICT (gebiet) DO UPDATE SET quelle=EXCLUDED.quelle, jahre=EXCLUDED.jahre, daten=EXCLUDED.daten, berechnet_at=NOW()`,
    [gebiet, quelle, jahre, JSON.stringify(daten)]);
}

export async function ladeKlima(): Promise<Map<string, KlimaDaten>> {
  const r = await query(`SELECT gebiet, daten FROM snow_klima`);
  return new Map(r.rows.map((x: any) => [x.gebiet, x.daten]));
}

export async function speichereSaison(gebiet: string, saison: string, bis: string, summe: number, mittel: number | null): Promise<void> {
  await query(
    `INSERT INTO snow_saison (gebiet, saison, bis_datum, summe_cm, mittel_cm) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (gebiet, saison, bis_datum) DO UPDATE SET summe_cm=EXCLUDED.summe_cm, mittel_cm=EXCLUDED.mittel_cm, abgerufen_at=NOW()`,
    [gebiet, saison, bis, summe, mittel]);
}

export async function letzteSaison(saison: string): Promise<Map<string, { bis: string; summe: number; mittel: number | null }>> {
  const r = await query(
    `SELECT DISTINCT ON (gebiet) gebiet, to_char(bis_datum,'YYYY-MM-DD') AS bis, summe_cm::float AS summe, mittel_cm::float AS mittel
       FROM snow_saison WHERE saison=$1 ORDER BY gebiet, bis_datum DESC`, [saison]);
  return new Map(r.rows.map((x: any) => [x.gebiet, { bis: x.bis, summe: x.summe, mittel: x.mittel }]));
}

export async function speichereEnso(datum: string, e: EnsoStand): Promise<void> {
  await query(
    `INSERT INTO snow_enso (datum, status, oni_saison, oni_wert, synopsis, quelle) VALUES ($1,$2,$3,$4,$5,'NOAA CPC')
     ON CONFLICT (datum) DO UPDATE SET status=EXCLUDED.status, oni_saison=EXCLUDED.oni_saison, oni_wert=EXCLUDED.oni_wert, synopsis=EXCLUDED.synopsis, abgerufen_at=NOW()`,
    [datum, e.status, e.oniSaison, e.oniWert, e.synopsis]);
}

export async function letzteEnso(): Promise<(EnsoStand & { datum: string; abgerufen_at: string }) | null> {
  const r = await query(`SELECT to_char(datum,'YYYY-MM-DD') AS datum, status, oni_saison AS "oniSaison", oni_wert::float AS "oniWert", synopsis, abgerufen_at FROM snow_enso ORDER BY datum DESC LIMIT 1`);
  return r.rows[0] ?? null;
}

/* ── Bewertungen ──────────────────────────────────────────────────────── */

export async function speichereBewertung(laufId: number, gebiet: string, b: {
  ski: number; piste: number; tiefschnee: number; travel: number; anomalie: number | null; datenqualitaet: number; prognosesicherheit: number | null;
}, kennzahlen: unknown, begruendung: unknown): Promise<void> {
  await query(
    `INSERT INTO snow_bewertung (lauf_id, gebiet, ski_score, piste_score, tiefschnee_score, travel_score, anomalie_score, datenqualitaet, prognosesicherheit, kennzahlen, begruendung)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (lauf_id, gebiet) DO NOTHING`,
    [laufId, gebiet, b.ski, b.piste, b.tiefschnee, b.travel, b.anomalie, b.datenqualitaet, b.prognosesicherheit, JSON.stringify(kennzahlen), JSON.stringify(begruendung)]);
}

/** Travel Score des letzten Laufs VOR `laufId` je Gebiet. */
export async function vorherigeTravel(laufId: number): Promise<Map<string, number>> {
  const r = await query(
    `SELECT DISTINCT ON (gebiet) gebiet, travel_score FROM snow_bewertung WHERE lauf_id < $1 ORDER BY gebiet, lauf_id DESC`, [laufId]);
  return new Map(r.rows.map((x: any) => [x.gebiet, x.travel_score]));
}

export interface AktuelleBewertung {
  gebiet: string; lauf_id: number; berechnet_at: string; stammdaten: Gebiet; zuordnung: any;
  ski_score: number; piste_score: number; tiefschnee_score: number; travel_score: number; anomalie_score: number | null;
  datenqualitaet: number; prognosesicherheit: number | null; kennzahlen: any; begruendung: any;
}

/** Jüngste Bewertung je aktivem Gebiet. */
export async function aktuelleBewertungen(): Promise<AktuelleBewertung[]> {
  const r = await query(`
    SELECT DISTINCT ON (b.gebiet) b.gebiet, b.lauf_id, b.berechnet_at, g.stammdaten, g.zuordnung,
           b.ski_score, b.piste_score, b.tiefschnee_score, b.travel_score, b.anomalie_score, b.datenqualitaet, b.prognosesicherheit,
           b.kennzahlen, b.begruendung
      FROM snow_bewertung b JOIN snow_gebiete g ON g.id = b.gebiet
     WHERE g.aktiv
     ORDER BY b.gebiet, b.lauf_id DESC`);
  return r.rows;
}

/** Bewertungen eines bestimmten Laufs (für „Veränderung seit letztem Bericht"). */
export async function bewertungenVonLauf(laufId: number): Promise<Map<string, { ski: number; travel: number; n7: number | null }>> {
  const r = await query(`SELECT gebiet, ski_score, travel_score, (kennzahlen->'modell'->>'n7')::float AS n7 FROM snow_bewertung WHERE lauf_id=$1`, [laufId]);
  return new Map(r.rows.map((x: any) => [x.gebiet, { ski: x.ski_score, travel: x.travel_score, n7: x.n7 }]));
}

/* ── Alarme ───────────────────────────────────────────────────────────── */

export async function frueheAlarme(tage = 14): Promise<Array<{ gebiet: string; typ: any; erstellt_at: string; gesendet: boolean; menge: number | null; test: boolean }>> {
  const r = await query(
    `SELECT gebiet, typ, erstellt_at, gesendet, test, (kennzahlen->>'menge')::float AS menge
       FROM snow_alarme WHERE erstellt_at > NOW() - ($1 || ' days')::interval ORDER BY erstellt_at DESC`, [String(tage)]);
  return r.rows.map((x: any) => ({ ...x, erstellt_at: new Date(x.erstellt_at).toISOString() }));
}

/** Anzahl gesendeter (Nicht-Test-)Alarmnachrichten seit Mitternacht Berlin. Eine Nachricht = ein Lauf. */
export async function alarmNachrichtenHeute(): Promise<number> {
  const r = await query(
    `SELECT COUNT(DISTINCT lauf_id)::int AS n FROM snow_alarme
      WHERE gesendet AND NOT test AND erstellt_at >= (date_trunc('day', NOW() AT TIME ZONE 'Europe/Berlin') AT TIME ZONE 'Europe/Berlin')`);
  return r.rows[0]?.n ?? 0;
}

export async function speichereAlarm(a: {
  laufId: number | null; gebiet: string; typ: string; test: boolean; lage: string; gesendet: boolean; unterdrueckt: string | null; text: string; kennzahlen: unknown;
}): Promise<number> {
  const r = await query(
    `INSERT INTO snow_alarme (lauf_id, gebiet, typ, test, lage, gesendet, unterdrueckt, text, kennzahlen) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [a.laufId, a.gebiet, a.typ, a.test, a.lage, a.gesendet, a.unterdrueckt, a.text, JSON.stringify(a.kennzahlen)]);
  return r.rows[0].id;
}

export async function listeAlarme(tage = 30): Promise<any[]> {
  const r = await query(
    `SELECT a.id, a.gebiet, g.name, a.typ, a.test, a.lage, a.erstellt_at, a.gesendet, a.unterdrueckt, a.text
       FROM snow_alarme a JOIN snow_gebiete g ON g.id = a.gebiet
      WHERE a.erstellt_at > NOW() - ($1 || ' days')::interval ORDER BY a.erstellt_at DESC LIMIT 100`, [String(tage)]);
  return r.rows;
}

/* ── Briefings ────────────────────────────────────────────────────────── */

export async function speichereBriefing(b: { laufId: number | null; art: 'regulaer' | 'test'; inhalt: unknown; telegramText: string; briefingZeile: string; zustellung: unknown }): Promise<number> {
  const r = await query(
    `INSERT INTO snow_briefings (lauf_id, art, inhalt, telegram_text, briefing_zeile, zustellung) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [b.laufId, b.art, JSON.stringify(b.inhalt), b.telegramText, b.briefingZeile, JSON.stringify(b.zustellung)]);
  return r.rows[0].id;
}

export async function setzeZustellung(id: number, zustellung: unknown): Promise<void> {
  await query(`UPDATE snow_briefings SET zustellung = $2 WHERE id = $1`, [id, JSON.stringify(zustellung)]);
}

export async function listeBriefings(anzahl = 30): Promise<any[]> {
  const r = await query(`SELECT id, art, erstellt_at, briefing_zeile, zustellung, im_morgenbriefing_at, inhalt->>'titel' AS titel FROM snow_briefings ORDER BY erstellt_at DESC LIMIT $1`, [anzahl]);
  return r.rows;
}

export async function holeBriefing(id: number): Promise<any | null> {
  const r = await query(`SELECT * FROM snow_briefings WHERE id = $1`, [id]);
  return r.rows[0] ?? null;
}

/** Letztes reguläres Briefing (für „Veränderung seit dem letzten Bericht"). */
export async function letztesRegulaeresBriefing(): Promise<{ id: number; lauf_id: number | null; erstellt_at: string } | null> {
  const r = await query(`SELECT id, lauf_id, erstellt_at FROM snow_briefings WHERE art='regulaer' ORDER BY erstellt_at DESC LIMIT 1`);
  return r.rows[0] ?? null;
}

/**
 * Für das Morgenbriefing: jüngstes reguläres Snow Briefing der letzten 24 h,
 * das noch in keinem Morgenbriefing stand. `markieren` setzt den Vermerk.
 */
export async function offeneBriefingZeile(): Promise<{ id: number; zeile: string } | null> {
  const r = await query(
    `SELECT id, briefing_zeile FROM snow_briefings
      WHERE art='regulaer' AND im_morgenbriefing_at IS NULL AND erstellt_at > NOW() - INTERVAL '24 hours'
        AND (zustellung->>'imMorgenbriefing')::boolean IS TRUE
      ORDER BY erstellt_at DESC LIMIT 1`);
  return r.rows[0] ? { id: r.rows[0].id, zeile: r.rows[0].briefing_zeile } : null;
}

export async function markiereImMorgenbriefing(id: number): Promise<void> {
  await query(`UPDATE snow_briefings SET im_morgenbriefing_at = NOW() WHERE id = $1 AND im_morgenbriefing_at IS NULL`, [id]);
}

/* ── Dashboard-Lesewege ───────────────────────────────────────────────── */

export async function letzterLauf(): Promise<any | null> {
  const r = await query(`SELECT id, art, gestartet_at, beendet_at, status, quellen, zusammenfassung FROM snow_laeufe WHERE beendet_at IS NOT NULL AND art IN ('planlauf','erfassung') ORDER BY id DESC LIMIT 1`);
  return r.rows[0] ?? null;
}

export async function listeLaeufe(anzahl = 20): Promise<any[]> {
  const r = await query(`SELECT id, art, gestartet_at, beendet_at, status, quellen, zusammenfassung FROM snow_laeufe ORDER BY id DESC LIMIT $1`, [anzahl]);
  return r.rows;
}

export async function letzteFehler(anzahl = 30): Promise<any[]> {
  const r = await query(`SELECT lauf_id, quelle, gebiet, meldung, at FROM snow_fehler ORDER BY at DESC LIMIT $1`, [anzahl]);
  return r.rows;
}

export async function gebietVerlauf(gebiet: string, tage = 120): Promise<{ bewertungen: any[]; beobachtungen: any[]; prognosen: any[]; lawine: any[]; saison: any[]; pruefung: any[] }> {
  const [bew, beo, prog, law, sai, pruef] = await Promise.all([
    query(`SELECT berechnet_at, ski_score, piste_score, tiefschnee_score, travel_score, anomalie_score FROM snow_bewertung WHERE gebiet=$1 AND berechnet_at > NOW() - ($2 || ' days')::interval ORDER BY berechnet_at`, [gebiet, String(tage)]),
    query(`SELECT to_char(datum,'YYYY-MM-DD') AS datum, quelle, art, hoehe_m, neuschnee_cm::float, schneehoehe_cm::float FROM snow_beobachtung WHERE gebiet=$1 AND datum > CURRENT_DATE - $2::int ORDER BY datum, quelle`, [gebiet, tage]),
    query(`SELECT p.modell, to_char(p.ziel_datum,'YYYY-MM-DD') AS datum, p.horizont_tage, p.neuschnee_cm::float, p.niederschlag_mm::float, p.temp_min::float, p.temp_max::float, p.boeen_max_kmh::float, p.nullgrad_m, p.bewoelkung_tag
             FROM snow_prognose p WHERE p.gebiet=$1 AND p.lauf_id = (SELECT MAX(lauf_id) FROM snow_prognose WHERE gebiet=$1) ORDER BY p.ziel_datum, p.modell`, [gebiet]),
    query(`SELECT to_char(datum,'YYYY-MM-DD') AS datum, quelle, region, stufe FROM snow_lawine WHERE gebiet=$1 ORDER BY datum DESC LIMIT 14`, [gebiet]),
    query(`SELECT saison, to_char(bis_datum,'YYYY-MM-DD') AS bis, summe_cm::float, mittel_cm::float FROM snow_saison WHERE gebiet=$1 ORDER BY bis_datum`, [gebiet]),
    // Prognosegüte: 1–3-Tage-Prognose (ECMWF) gegen die spätere Modellanalyse desselben Tages
    query(`SELECT to_char(p.ziel_datum,'YYYY-MM-DD') AS datum, p.horizont_tage, AVG(p.neuschnee_cm)::float AS prognose, MAX(b.neuschnee_cm)::float AS eingetreten
             FROM snow_prognose p JOIN snow_beobachtung b ON b.gebiet=p.gebiet AND b.datum=p.ziel_datum AND b.quelle='om:ecmwf_ifs025'
            WHERE p.gebiet=$1 AND p.modell='ecmwf_ifs025' AND p.horizont_tage IN (1,3) AND p.ziel_datum < CURRENT_DATE
            GROUP BY p.ziel_datum, p.horizont_tage ORDER BY p.ziel_datum`, [gebiet]),
  ]);
  return { bewertungen: bew.rows, beobachtungen: beo.rows, prognosen: prog.rows, lawine: law.rows, saison: sai.rows, pruefung: pruef.rows };
}

/** Saisonvergleich: jüngster Stand je Gebiet (Summe vs. Mittel) für die Saisonübersicht. */
export async function saisonUebersicht(saison: string): Promise<any[]> {
  const r = await query(`
    SELECT DISTINCT ON (s.gebiet) s.gebiet, g.name, g.region, g.land, to_char(s.bis_datum,'YYYY-MM-DD') AS bis, s.summe_cm::float AS summe, s.mittel_cm::float AS mittel
      FROM snow_saison s JOIN snow_gebiete g ON g.id = s.gebiet
     WHERE s.saison=$1 AND g.aktiv ORDER BY s.gebiet, s.bis_datum DESC`, [saison]);
  return r.rows;
}

/** Saisonverlauf je Region: Mittel der Bewertungen je Tag. */
export async function regionsVerlauf(tage = 120): Promise<any[]> {
  const r = await query(`
    SELECT to_char(date_trunc('day', b.berechnet_at),'YYYY-MM-DD') AS tag, g.region,
           ROUND(AVG(b.ski_score))::int AS ski, ROUND(AVG(b.travel_score))::int AS travel,
           ROUND(AVG((b.kennzahlen->'modell'->>'n7')::float))::int AS n7
      FROM snow_bewertung b JOIN snow_gebiete g ON g.id=b.gebiet
     WHERE b.berechnet_at > NOW() - ($1 || ' days')::interval
     GROUP BY 1, 2 ORDER BY 1, 2`, [String(tage)]);
  return r.rows;
}
