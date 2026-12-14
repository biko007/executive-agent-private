/**
 * sekretariat/rueckmeldung — vom cc-Report zurück in den Vorgang, bis zum Abschluss mit Nachweis.
 *
 * Owner-Entscheidung 03.12.2026 (Pilot Antwortentwürfe). Eine Dashboard-
 * Freigabe legt einen Auftrag mit Nummer an (akte.ts, Ereignis „uebergabe“).
 * cc schreibt seinen Report mit `vorgang:` und `auftrag:` im Kopfblock. Hier:
 *   1. Report mit passender Auftragsnummer gefunden → Ereignis „ergebnis“,
 *      Schritt „pruefen“.
 *   2. Liegt ein Entwurf mit dem `betreff:` des Reports im Entwurfsordner des
 *      Absenderpostfachs (Graph, nur lesend) → Ereignis „abschluss“ mit
 *      Nachweis (Mail-Kennung), Schritt „erledigt“, Vorgang „erledigt“.
 *      Kein Treffer: Der Vorgang bleibt in „Für Sie“ zum Prüfen.
 *
 * Der Report-Watcher wird NICHT angefasst (Kontrollfläche, C7): Diese Datei
 * liest die Reports selbst und nur die zwei eigenen Kopfzeilen.
 */
import fs from 'node:fs';
import path from 'node:path';
import { query, getClient } from '../../shared/db/index.js';
import { log as auditLog } from '../../shared/audit/index.js';
import { entwurfZiel, hansDampfPostfach } from '../absender/index.js';
import { schreibeAbbild } from './speicher.js';
import { ENTWURF_ARTEN } from './auftrag.js';
import type { Vorgang } from './lauf.js';
import { pruefeVorSchreiben } from './uebergaenge.js';
import { canonicalHash } from '../../util/canonical.js';
import { setzeWarten, wartenBedingung, wartenTermin, type WartenBedingung } from './warten.js';

/** `owner_aufgabe: nein` + `wartet_auf:` → Text, sonst null. Fehlt `owner_aufgabe`, gilt „ja“ (bisheriges Verhalten). */

/**
 * Statuswechsel durch einen cc-Report (Schreiber 9, Umbau Stufe 2): erst gegen die Übergangstabelle prüfen,
 * dann schreiben, dann protokollieren. Weist die Tabelle ab, bleibt der Status; der Grund steht als Vermerk am
 * Vorgang. Liefert true, wenn geschrieben wurde.
 */
export async function statusDurchReport(c: { query: (s: string, p?: unknown[]) => Promise<any> }, kennung: string, v: Vorgang,
  von: Vorgang['status'], quelle: string, zeit: string, schritt: number | null): Promise<boolean> {
  const r = await pruefeVorSchreiben(c, { kennung, von, nach: v.status, akteur: 'cc', quelle, v, jetzt: zeit, inTransaktion: true });
  if (r?.abgewiesen) {
    await r.protokolliere();
    await c.query(
      `INSERT INTO sek_ereignisse (vorgang, schritt, art, kanal, akteur, text, daten, zeit) VALUES ($1,$2,'vermerk','system','sekretariat',$3,'{}'::jsonb,$4)`,
      [kennung, schritt, `cc-Report wollte ${von} → ${v.status}; nicht übernommen: ${r.pruefung.verstoesse.join('; ')}`, zeit]);
    return false;
  }
  await c.query(`UPDATE sek_vorgaenge SET status = $2, daten = $3::jsonb, updated_at = now() WHERE id = $1`, [kennung, v.status, JSON.stringify(v)]);
  await r?.protokolliere();
  return true;
}

export function wartenAusKopf(k: Pick<ReportKopf, 'owner_aufgabe' | 'wartet_auf'>): string | null {
  if (String(k.owner_aufgabe ?? '').trim().toLowerCase() !== 'nein') return null;
  const w = String(k.wartet_auf ?? '').trim();
  return w.length >= 5 ? w : null;
}

export interface ReportKopf {
  datei: string;
  vorgang?: string;
  auftrag?: string;
  betreff?: string;
  absender?: string;
  /** Postfach, in dem der Entwurf liegt, wenn es nicht das des Absenders A/B ist (z. B. data@ für die
   *  Hausverwaltung N24/MG24, Owner 08.12.2026). Nur eigene bikolino.com-Postfächer werden beachtet. */
  postfach?: string;
  status?: string;
  titel?: string;
  /** „wartet“ mit Termin (Owner 11.12.2026): `nein` + `wartet_auf` → Vorgang „wartet“ statt „Ergebnis prüfen“. */
  owner_aufgabe?: string;
  wartet_auf?: string;
  termin?: string;
}

/** Nur die Zeilen, die das Sekretariat braucht — aus dem Kopfblock zwischen den ersten beiden `---`. */
export function leseReportKopf(datei: string, text: string): ReportKopf | null {
  const zeilen = text.replace(/^﻿/, '').split('\n');
  if (zeilen[0]?.trim() !== '---') return null;
  const ende = zeilen.findIndex((z, i) => i > 0 && z.trim() === '---');
  if (ende < 1) return null;
  const k: ReportKopf = { datei };
  for (const z of zeilen.slice(1, ende)) {
    const m = z.match(/^\s*(vorgang|auftrag|betreff|absender|postfach|status|titel|owner_aufgabe|wartet_auf|termin)\s*:\s*(.*)$/);
    if (!m) continue;
    let w = m[2].trim();
    if ((w.startsWith('"') && w.endsWith('"')) || (w.startsWith("'") && w.endsWith("'"))) w = w.slice(1, -1);
    (k as any)[m[1]] = w;
  }
  return k;
}

/**
 * In welchem Postfach der Entwurf zu suchen ist: `postfach:` aus dem Report, wenn es ein eigenes
 * bikolino.com-Postfach ist (z. B. data@ für die Hausverwaltung N24/MG24, Owner 08.12.2026);
 * sonst das Postfach des Absenders A/B wie bisher.
 */
export function entwurfPostfach(k: ReportKopf, hansDampf: string | null = hansDampfPostfach()): string {
  const eigenes = (k.postfach ?? '').trim();
  if (/^[^@\s]+@bikolino\.com$/i.test(eigenes)) return eigenes.toLowerCase();
  if (/Postfach fehlt/.test(k.absender ?? '')) return entwurfZiel('A', null).postfach;
  return entwurfZiel(/^A\b/.test(k.absender ?? '') ? 'A' : 'B', hansDampf).postfach;
}

export type EntwurfSuche = (postfach: string, betreff: string) => Promise<{ id: string; erstellt?: string } | null>;

/** Graph: Entwurf mit genau diesem Betreff im Entwurfsordner (nur lesend). */
export function graphEntwurfSuche(get: (url: string) => Promise<any>): EntwurfSuche {
  return async (postfach, betreff) => {
    const filter = encodeURIComponent(`subject eq '${betreff.replace(/'/g, "''")}'`);
    const r = await get(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(postfach)}/mailFolders/drafts/messages?$filter=${filter}&$select=id,subject,createdDateTime&$top=5`);
    const m = (r?.value ?? [])[0];
    return m ? { id: String(m.id), erstellt: m.createdDateTime } : null;
  };
}

export interface RueckmeldungOptionen {
  specDir: string;
  zustand: string;
  entwurfSuche: EntwurfSuche | null;
  jetzt?: Date;
  log?: (m: string) => void;
}

export async function rueckmeldungen(o: RueckmeldungOptionen): Promise<{ ergebnisse: number; abgeschlossen: number }> {
  const log = o.log ?? (() => {});
  const { rows: offen } = await query<{ schritt: number; vorgang: string; auftrag_nr: string; status: string; zeit: Date }>(
    `SELECT e.schritt, e.vorgang, e.auftrag_nr, s.status, e.zeit
       FROM sek_ereignisse e JOIN sek_schritte s ON s.id = e.schritt
      WHERE e.art = 'uebergabe' AND e.auftrag_nr IS NOT NULL AND s.status IN ('uebergeben','pruefen','fehlgeschlagen')`);
  if (!offen.length) return { ergebnisse: 0, abgeschlossen: 0 };
  const zeit = (o.jetzt ?? new Date()).toISOString();
  let ergebnisse = 0;
  let abgeschlossen = 0;

  // 1. Reports zu übergebenen Aufträgen suchen (nur Dateien seit der ältesten Übergabe)
  /* Stufe 4: Ein abgelaufener Auftrag (fehlgeschlagen) nimmt einen verspäteten Report noch an. */
  const wartend = new Map(offen.filter((x) => x.status === 'uebergeben' || x.status === 'fehlgeschlagen').map((x) => [x.auftrag_nr, x]));
  if (wartend.size && fs.existsSync(o.specDir)) {
    const seit = Math.min(...[...wartend.values()].map((x) => new Date(x.zeit).getTime())) - 60_000;
    for (const name of fs.readdirSync(o.specDir).filter((n) => /^report-.*\.md$/.test(n))) {
      const p = path.join(o.specDir, name);
      let stat: fs.Stats;
      try { stat = fs.statSync(p); } catch { continue; }
      if (stat.mtimeMs < seit) continue;
      const kopf = leseReportKopf(name, fs.readFileSync(p, 'utf-8').slice(0, 8000));
      const a = kopf?.auftrag ? wartend.get(kopf.auftrag) : undefined;
      if (!a || !kopf) continue;
      if (kopf.vorgang && kopf.vorgang !== a.vorgang) { log(`[sekretariat] ${name}: vorgang ${kopf.vorgang} passt nicht zu Auftrag ${a.auftrag_nr}`); continue; }
      const c = await getClient();
      try {
        await c.query('BEGIN');
        const upd = await c.query(`UPDATE sek_schritte SET status = 'pruefen', updated_at = now() WHERE id = $1 AND status IN ('uebergeben','fehlgeschlagen')`, [a.schritt]);
        if (upd.rowCount === 1) {
          await c.query(
            `INSERT INTO sek_ereignisse (vorgang, schritt, art, kanal, akteur, text, daten, zeit) VALUES ($1,$2,'ergebnis','agent','cc',$3,$4::jsonb,$5)`,
            [a.vorgang, a.schritt, kopf.titel || `Report ${name}`, JSON.stringify(kopf), zeit]);
          /* cc ist fertig: „freigegeben“ endet, der Vorgang ist wieder offen. Sonst bekam ein Folgeschritt nie eine
             Freigabe (stelleSchritteSicher nimmt nur offene) — Owner 09.12.2026: „nur Ruhen lassen und Erledigt“. */
          const { rows: lauf } = await c.query('SELECT daten FROM sek_vorgaenge WHERE id = $1 FOR UPDATE', [a.vorgang]);
          const vl = lauf[0]?.daten as Vorgang | undefined;
          if (vl && vl.status === 'freigegeben') {
            vl.status = 'offen';
            await statusDurchReport(c as any, a.vorgang, vl, 'freigegeben', 'rueckmeldung.report', zeit, a.schritt);
          }
          /* „wartet“ mit Termin (Owner 11.12.2026): keine Owner-Aufgabe, nur Warten auf Dritte → „wartet“ statt „Ergebnis prüfen“.
             Der Schritt bleibt „pruefen“ und zeigt sich wieder, wenn das Warten endet (warten.ts). */
          const w = wartenAusKopf(kopf);
          if (w) {
            const { rows } = await c.query('SELECT daten FROM sek_vorgaenge WHERE id = $1 FOR UPDATE', [a.vorgang]);
            const v: Vorgang = rows[0].daten;
            const termin = wartenTermin(kopf.termin, v.frist, zeit.slice(0, 10));
            let bedingung: WartenBedingung | null = null;
            try { bedingung = termin ? wartenBedingung(w, termin, zeit, 'cc') : null; } catch { bedingung = null; }
            if (bedingung && ['offen', 'wartet'].includes(v.status)) {
              const vorWarten = v.status;
              setzeWarten(v, bedingung);
              v.aktualisiert = zeit;
              if (vorWarten === 'wartet') {
                await c.query(`UPDATE sek_vorgaenge SET daten = $2::jsonb, updated_at = now() WHERE id = $1`, [a.vorgang, JSON.stringify(v)]);
              } else if (!(await statusDurchReport(c as any, a.vorgang, v, vorWarten, 'rueckmeldung.wartet', zeit, a.schritt))) {
                ergebnisse++;
                await c.query('COMMIT');
                continue;
              }
              await c.query(`UPDATE sek_schritte SET status = 'ruht', ruht_von = 'offen', updated_at = now() WHERE vorgang = $1 AND status = 'offen'`, [a.vorgang]);
              await c.query(
                `INSERT INTO sek_ereignisse (vorgang, schritt, art, kanal, akteur, text, daten, zeit) VALUES ($1,$2,'statuswechsel','agent','cc',$3,$4::jsonb,$5)`,
                [a.vorgang, a.schritt, `Wartet auf ${bedingung.worauf} – Termin ${bedingung.termin} (cc-Rückmeldung ohne Owner-Aufgabe)`,
                  JSON.stringify({ nach: 'wartet', worauf: bedingung.worauf, termin: bedingung.termin, report: name }), zeit]);
            } else {
              await c.query(
                `INSERT INTO sek_ereignisse (vorgang, schritt, art, kanal, akteur, text, daten, zeit) VALUES ($1,$2,'vermerk','system','sekretariat',$3,'{}'::jsonb,$4)`,
                [a.vorgang, a.schritt, `Report meldet „wartet auf ${w.slice(0, 120)}“, aber ohne gültigen Termin nach heute – bleibt „Ergebnis prüfen“`, zeit]);
            }
          }
          ergebnisse++;
        }
        await c.query('COMMIT');
      } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
      wartend.delete(kopf.auftrag!);
      log(`[sekretariat] Ergebnis zu ${a.auftrag_nr}: ${name}`);
    }
  }

  // 2. Zu prüfende Schritte: Entwurf im Postfach? Dann mit Nachweis abschließen.
  if (o.entwurfSuche) {
    const { rows: pruefen } = await query<{ schritt: number; vorgang: string; daten: ReportKopf }>(
      `SELECT DISTINCT ON (e.schritt) e.schritt, e.vorgang, e.daten FROM sek_ereignisse e JOIN sek_schritte s ON s.id = e.schritt
        WHERE e.art = 'ergebnis' AND s.status = 'pruefen' ORDER BY e.schritt, e.zeit DESC`);
    for (const p of pruefen) {
      const k = p.daten ?? {} as ReportKopf;
      if (!k.betreff || k.status === 'fehler') continue;
      const postfach = entwurfPostfach(k);
      let treffer: Awaited<ReturnType<EntwurfSuche>> = null;
      try { treffer = await o.entwurfSuche(postfach, k.betreff); } catch (e: any) { log(`[sekretariat] Entwurfsprüfung ${postfach}: ${String(e?.message ?? e).slice(0, 160)}`); continue; }
      if (!treffer) continue;
      const verweis = `Entwurf „${k.betreff}“ in ${postfach} (${k.datei})`;
      const c = await getClient();
      try {
        await c.query('BEGIN');
        const upd = await c.query(`UPDATE sek_schritte SET status = 'erledigt', updated_at = now() WHERE id = $1 AND status = 'pruefen'`, [p.schritt]);
        if (upd.rowCount === 1) {
          /* Umbau Stufe 3 (Plan 2c): Ein Entwurf schließt nur den Schritt „Entwurf erstellen“, nicht den Vorgang.
             Der Vorgang bleibt offen mit der Owner-Aufgabe „Entwurf senden“ (Schritt art 'aufgabe', typ 'senden');
             der Versand selbst (gesendet.ts) erledigt sie und setzt „wartet auf Antwort“ mit Termin. Bis 14.12.2026
             schloss der gefundene Entwurf den Vorgang — die gesendete Antwort aber setzte „wartet“: angeglichen. */
          const { rows } = await c.query('SELECT daten FROM sek_vorgaenge WHERE id = $1 FOR UPDATE', [p.vorgang]);
          const v: Vorgang = rows[0].daten;
          v.naechsterSchritt = `Entwurf „${k.betreff}“ liegt in ${postfach} – bitte prüfen und senden.`;
          v.aktualisiert = zeit;
          await c.query(`UPDATE sek_vorgaenge SET daten = $2::jsonb, updated_at = now() WHERE id = $1`, [p.vorgang, JSON.stringify(v)]);
          const aufgabe = { typ: 'senden', betreff: k.betreff, postfach, mailId: treffer.id, report: k.datei ?? null, naechsterSchritt: v.naechsterSchritt };
          await c.query(`INSERT INTO sek_schritte (vorgang, art, inhalt, inhalt_hash) VALUES ($1, 'aufgabe', $2::jsonb, $3)`,
            [p.vorgang, JSON.stringify(aufgabe), canonicalHash(aufgabe)]);
          await c.query(
            `INSERT INTO sek_ereignisse (vorgang, schritt, art, kanal, akteur, text, daten, zeit) VALUES ($1,$2,'vermerk','system','sekretariat',$3,$4::jsonb,$5)`,
            [p.vorgang, p.schritt, `Entwurf erstellt: ${verweis} – wartet auf Ihren Versand`, JSON.stringify({ postfach, betreff: k.betreff, mailId: treffer.id, erstellt: treffer.erstellt ?? null, report: k.datei }), zeit]);
          abgeschlossen++;
        }
        await c.query('COMMIT');
      } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
      await auditLog({ actor: 'system', module: 'sekretariat', action: 'vorgang.entwurf-erstellt', entityType: 'vorgang', entityId: p.vorgang,
        after: { schritt: p.schritt, postfach, report: k.datei }, source: 'rueckmeldung' });
      log(`[sekretariat] ${p.vorgang} Entwurf erstellt, wartet auf Versand: ${verweis}`);
    }
  }
  // 3. Ausführungsschritte (Art a/b/d, Owner 09.12.2026): kein Entwurf zu suchen — Report mit status ok schließt ab.
  {
    const { rows: fertig } = await query<{ schritt: number; vorgang: string; daten: ReportKopf; art: string }>(
      `SELECT DISTINCT ON (e.schritt) e.schritt, e.vorgang, e.daten, v.vorschlag AS art
         FROM sek_ereignisse e JOIN sek_schritte s ON s.id = e.schritt JOIN sek_vorgaenge v ON v.id = e.vorgang
        WHERE e.art = 'ergebnis' AND s.status = 'pruefen' ORDER BY e.schritt, e.zeit DESC`);
    for (const p of fertig) {
      const k = p.daten ?? {} as ReportKopf;
      if (ENTWURF_ARTEN.has(p.art) || k.betreff || k.status !== 'ok') continue;
      /* Gemeldetes Warten schließt nicht ab — auch nicht, nachdem es geendet hat (dann ist zu prüfen, was eingetroffen ist). */
      if (wartenAusKopf(k)) continue;
      const verweis = `cc-Report ${k.datei ?? ''}`.trim();
      const c = await getClient();
      try {
        await c.query('BEGIN');
        const upd = await c.query(`UPDATE sek_schritte SET status = 'erledigt', updated_at = now() WHERE id = $1 AND status = 'pruefen'`, [p.schritt]);
        if (upd.rowCount === 1) {
          const { rows } = await c.query('SELECT daten FROM sek_vorgaenge WHERE id = $1 FOR UPDATE', [p.vorgang]);
          const v: Vorgang = rows[0].daten;
          const vorAbschluss = v.status;
          v.status = 'erledigt';
          v.verweis = verweis;
          v.aktualisiert = zeit;
          if (vorAbschluss !== 'erledigt' && !(await statusDurchReport(c as any, p.vorgang, v, vorAbschluss, 'rueckmeldung.report-ok', zeit, p.schritt))) {
            await c.query('COMMIT');
            continue;
          }
          await c.query(
            `INSERT INTO sek_ereignisse (vorgang, schritt, art, kanal, akteur, text, daten, zeit) VALUES ($1,$2,'abschluss','system','sekretariat',$3,$4::jsonb,$5)`,
            [p.vorgang, p.schritt, verweis, JSON.stringify({ report: k.datei ?? null, status: k.status }), zeit]);
          abgeschlossen++;
        }
        await c.query('COMMIT');
      } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
      await auditLog({ actor: 'system', module: 'sekretariat', action: 'vorgang.abschluss', entityType: 'vorgang', entityId: p.vorgang,
        after: { schritt: p.schritt, report: k.datei }, source: 'rueckmeldung' });
      log(`[sekretariat] ${p.vorgang} abgeschlossen: ${verweis}`);
    }
  }
  if (ergebnisse || abgeschlossen) await schreibeAbbild(o.zustand);
  return { ergebnisse, abgeschlossen };
}

/**
 * Ablauf eines cc-Auftrags (Umbau Stufe 4, Migration 003): Kommt binnen `stunden` (Standard 24, Einstellung
 * SEK_AUFTRAG_ABLAUF_STUNDEN) kein Report, ist der Schritt „fehlgeschlagen“ und der Vorgang wieder offen — sonst
 * stünde er ohne Ausgang auf „freigegeben“ (Absturz, abgebrochene Sitzung). Ein verspäteter Report wird noch
 * zugeordnet (rueckmeldungen). Der Vorgang bekommt den Hinweis im nächsten Schritt; die Freigabe entsteht neu.
 */
export async function auftraegeAblaufen(o: { zustand: string; jetzt?: Date; stunden?: number; log?: (m: string) => void }):
  Promise<{ abgelaufen: string[] }> {
  const stunden = o.stunden ?? (Number(process.env.SEK_AUFTRAG_ABLAUF_STUNDEN) || 24);
  const zeit = (o.jetzt ?? new Date()).toISOString();
  const { rows } = await query<{ schritt: number; vorgang: string; auftrag_nr: string | null }>(
    `SELECT s.id AS schritt, s.vorgang, (SELECT e.auftrag_nr FROM sek_ereignisse e WHERE e.schritt = s.id AND e.art = 'uebergabe' ORDER BY e.id DESC LIMIT 1) AS auftrag_nr
       FROM sek_schritte s
      WHERE s.status = 'uebergeben' AND s.updated_at < $1::timestamptz - make_interval(hours => $2)`, [zeit, stunden]);
  const abgelaufen: string[] = [];
  for (const r of rows) {
    const c = await getClient();
    try {
      await c.query('BEGIN');
      const upd = await c.query(`UPDATE sek_schritte SET status = 'fehlgeschlagen', updated_at = now() WHERE id = $1 AND status = 'uebergeben'`, [r.schritt]);
      if (upd.rowCount !== 1) { await c.query('ROLLBACK'); continue; }
      const { rows: vr } = await c.query('SELECT daten FROM sek_vorgaenge WHERE id = $1 FOR UPDATE', [r.vorgang]);
      const v: Vorgang = vr[0].daten;
      const hinweis = `cc-Auftrag ${r.auftrag_nr ?? ''} ohne Report nach ${stunden} h abgelaufen – erneut freigeben oder anders lösen.`.replace(/\s+/g, ' ');
      if (!String(v.naechsterSchritt ?? '').startsWith('cc-Auftrag ')) v.naechsterSchritt = `${hinweis} ${v.naechsterSchritt ?? ''}`.trim();
      v.aktualisiert = zeit;
      if (v.status === 'freigegeben') {
        v.status = 'offen';
        const ok = await pruefeVorSchreiben(c as any, { kennung: r.vorgang, von: 'freigegeben', nach: 'offen', akteur: 'terminueberwachung', quelle: 'rueckmeldung.ablauf', v, jetzt: zeit, inTransaktion: true });
        if (ok?.abgewiesen) v.status = 'freigegeben';
        await c.query(`UPDATE sek_vorgaenge SET status = $2, daten = $3::jsonb, updated_at = now() WHERE id = $1`, [r.vorgang, v.status, JSON.stringify(v)]);
        await ok?.protokolliere();
      } else {
        await c.query(`UPDATE sek_vorgaenge SET daten = $2::jsonb, updated_at = now() WHERE id = $1`, [r.vorgang, JSON.stringify(v)]);
      }
      await c.query(
        `INSERT INTO sek_ereignisse (vorgang, schritt, art, kanal, akteur, text, daten, zeit) VALUES ($1,$2,'vermerk','system','sekretariat',$3,$4::jsonb,$5)`,
        [r.vorgang, r.schritt, hinweis, JSON.stringify({ ablauf: true, stunden, auftrag: r.auftrag_nr }), zeit]);
      await c.query('COMMIT');
      abgelaufen.push(r.vorgang);
      o.log?.(`[sekretariat] ${r.vorgang}: ${hinweis}`);
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  }
  if (abgelaufen.length) await schreibeAbbild(o.zustand);
  return { abgelaufen };
}
