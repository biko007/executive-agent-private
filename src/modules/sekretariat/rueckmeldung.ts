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
}

/** Nur die Zeilen, die das Sekretariat braucht — aus dem Kopfblock zwischen den ersten beiden `---`. */
export function leseReportKopf(datei: string, text: string): ReportKopf | null {
  const zeilen = text.replace(/^﻿/, '').split('\n');
  if (zeilen[0]?.trim() !== '---') return null;
  const ende = zeilen.findIndex((z, i) => i > 0 && z.trim() === '---');
  if (ende < 1) return null;
  const k: ReportKopf = { datei };
  for (const z of zeilen.slice(1, ende)) {
    const m = z.match(/^\s*(vorgang|auftrag|betreff|absender|postfach|status|titel)\s*:\s*(.*)$/);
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
      WHERE e.art = 'uebergabe' AND e.auftrag_nr IS NOT NULL AND s.status IN ('uebergeben','pruefen')`);
  if (!offen.length) return { ergebnisse: 0, abgeschlossen: 0 };
  const zeit = (o.jetzt ?? new Date()).toISOString();
  let ergebnisse = 0;
  let abgeschlossen = 0;

  // 1. Reports zu übergebenen Aufträgen suchen (nur Dateien seit der ältesten Übergabe)
  const wartend = new Map(offen.filter((x) => x.status === 'uebergeben').map((x) => [x.auftrag_nr, x]));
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
        const upd = await c.query(`UPDATE sek_schritte SET status = 'pruefen', updated_at = now() WHERE id = $1 AND status = 'uebergeben'`, [a.schritt]);
        if (upd.rowCount === 1) {
          await c.query(
            `INSERT INTO sek_ereignisse (vorgang, schritt, art, kanal, akteur, text, daten, zeit) VALUES ($1,$2,'ergebnis','agent','cc',$3,$4::jsonb,$5)`,
            [a.vorgang, a.schritt, kopf.titel || `Report ${name}`, JSON.stringify(kopf), zeit]);
          /* cc ist fertig: „freigegeben“ endet, der Vorgang ist wieder offen. Sonst bekam ein Folgeschritt nie eine
             Freigabe (stelleSchritteSicher nimmt nur offene) — Owner 09.12.2026: „nur Ruhen lassen und Erledigt“. */
          await c.query(`UPDATE sek_vorgaenge SET status = 'offen', daten = jsonb_set(daten, '{status}', '"offen"'), updated_at = now()
                          WHERE id = $1 AND status = 'freigegeben'`, [a.vorgang]);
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
          const { rows } = await c.query('SELECT daten FROM sek_vorgaenge WHERE id = $1 FOR UPDATE', [p.vorgang]);
          const v: Vorgang = rows[0].daten;
          v.status = 'erledigt';
          v.verweis = verweis;
          v.aktualisiert = zeit;
          await c.query(`UPDATE sek_vorgaenge SET status = 'erledigt', daten = $2::jsonb, updated_at = now() WHERE id = $1`, [p.vorgang, JSON.stringify(v)]);
          await c.query(
            `INSERT INTO sek_ereignisse (vorgang, schritt, art, kanal, akteur, text, daten, zeit) VALUES ($1,$2,'abschluss','system','sekretariat',$3,$4::jsonb,$5)`,
            [p.vorgang, p.schritt, verweis, JSON.stringify({ postfach, betreff: k.betreff, mailId: treffer.id, erstellt: treffer.erstellt ?? null, report: k.datei }), zeit]);
          abgeschlossen++;
        }
        await c.query('COMMIT');
      } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
      await auditLog({ actor: 'system', module: 'sekretariat', action: 'vorgang.abschluss', entityType: 'vorgang', entityId: p.vorgang,
        after: { schritt: p.schritt, postfach, report: k.datei }, source: 'rueckmeldung' });
      log(`[sekretariat] ${p.vorgang} abgeschlossen: ${verweis}`);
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
      const verweis = `cc-Report ${k.datei ?? ''}`.trim();
      const c = await getClient();
      try {
        await c.query('BEGIN');
        const upd = await c.query(`UPDATE sek_schritte SET status = 'erledigt', updated_at = now() WHERE id = $1 AND status = 'pruefen'`, [p.schritt]);
        if (upd.rowCount === 1) {
          const { rows } = await c.query('SELECT daten FROM sek_vorgaenge WHERE id = $1 FOR UPDATE', [p.vorgang]);
          const v: Vorgang = rows[0].daten;
          v.status = 'erledigt';
          v.verweis = verweis;
          v.aktualisiert = zeit;
          await c.query(`UPDATE sek_vorgaenge SET status = 'erledigt', daten = $2::jsonb, updated_at = now() WHERE id = $1`, [p.vorgang, JSON.stringify(v)]);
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
