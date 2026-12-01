#!/usr/bin/env bun
/**
 * Global Snow Monitor — Ausführung (Timer snow-lauf.timer, 05:15 und 17:15 Berlin).
 *
 *   bun scripts/snow-lauf.ts                       planmäßiger Lauf (Erfassung, Bewertung,
 *                                                  Alarme; Mo/Do morgens Snow Briefing)
 *   bun scripts/snow-lauf.ts --klima [--max 25] [--neu]   ERA5-Klimatologie nachrechnen
 *   bun scripts/snow-lauf.ts --briefing [--test] [--ohne-versand]
 *                                                  Snow Briefing aus dem jüngsten Stand
 *   bun scripts/snow-lauf.ts --test-alarm [<gebiet>]
 *                                                  simulierter Powder Alert, als TEST markiert
 *   bun scripts/snow-lauf.ts --probe [--nur a,b] [--ausfall slf,eaws] [--ohne-versand] [--zuordnung-neu]
 *                                                  Lauf ohne Briefing; Ausfall simulieren
 *
 * Sperre: Advisory Lock 49 — zwei Läufe gleichzeitig sind ausgeschlossen.
 * Ausgabe nur kurze Statuszeilen (Journal), keine Daten Dritter.
 */
import { getClient, closePool, runMigrations } from '../src/shared/db/index.js';
import {
  SNOW_MIGRATIONEN, planlauf, klimaLauf, erstelleUndZustellen, ladeEinstellungen, versendeAlarme,
} from '../src/modules/snow/index.js';

const SPERRE = 49;
const args = process.argv.slice(2);
const hat = (f: string) => args.includes(f);
const wert = (f: string) => { const i = args.indexOf(f); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : null; };
const log = (z: string) => process.stdout.write(`[snow] ${z}\n`);

async function main(): Promise<number> {
  const applied = await runMigrations(SNOW_MIGRATIONEN, 'snow');
  if (applied) log(`Migration angewendet: ${applied}`);

  const sperre = await getClient();
  try {
    const { rows } = await sperre.query('SELECT pg_try_advisory_lock($1) AS ok', [SPERRE]);
    if (!rows[0]?.ok) { log('Ein anderer Snow-Lauf läuft — Abbruch ohne Änderung.'); return 0; }

    if (hat('--klima')) {
      const r = await klimaLauf({ max: Number(wert('--max') ?? 25), neu: hat('--neu'), nur: wert('--nur')?.split(','), log });
      log(`Klimatologie: ${r.berechnet} berechnet, ${r.fehler} Fehler, ${r.offen} offen`);
      return r.fehler && !r.berechnet ? 1 : 0;
    }
    if (hat('--briefing')) {
      const id = await erstelleUndZustellen({ laufId: null, art: hat('--test') ? 'test' : 'regulaer', e: ladeEinstellungen(), jetzt: new Date(), log, ohneVersand: hat('--ohne-versand') });
      log(`Briefing #${id}`);
      return 0;
    }
    if (hat('--test-alarm')) return await testAlarm(wert('--test-alarm'));

    const probe = hat('--probe');
    const r = await planlauf({
      log,
      nur: wert('--nur')?.split(','),
      ausfall: wert('--ausfall')?.split(','),
      ohneVersand: hat('--ohne-versand'),
      zuordnungNeu: hat('--zuordnung-neu'),
      briefing: probe ? 'nie' : hat('--briefing-erzwingen') ? 'erzwingen' : 'auto',
    });
    log(`Lauf #${r.laufId}: ${r.status} — ${r.zusammenfassung}`);
    for (const [q, s] of Object.entries(r.quellen)) log(`  ${q}: ok ${s.ok}, Fehler ${s.fehler}${s.ausgelassen ? ' (simuliert ausgefallen)' : ''}${s.letzteMeldung ? ` — ${s.letzteMeldung}` : ''}`);
    return r.status === 'fehler' ? 1 : 0;
  } finally {
    await sperre.query('SELECT pg_advisory_unlock($1)', [SPERRE]).catch(() => {});
    sperre.release();
  }
}

/** Simulierter Powder Alert mit echten Kennzahlen eines Gebiets, deutlich als TEST markiert. */
async function testAlarm(gebietId: string | null): Promise<number> {
  const { query } = await import('../src/shared/db/index.js');
  const r = await query(
    `SELECT DISTINCT ON (b.gebiet) b.gebiet, g.stammdaten, b.kennzahlen, b.begruendung, b.ski_score, b.travel_score, b.anomalie_score, b.datenqualitaet, b.prognosesicherheit
       FROM snow_bewertung b JOIN snow_gebiete g ON g.id=b.gebiet ${gebietId ? 'WHERE b.gebiet=$1' : ''}
      ORDER BY b.gebiet, b.lauf_id DESC`, gebietId ? [gebietId] : []);
  const x = gebietId ? r.rows[0] : r.rows.sort((a: any, b: any) => b.travel_score - a.travel_score)[0];
  if (!x) { log('Keine Bewertung vorhanden — erst einen Lauf ausführen.'); return 1; }
  const b: any = {
    ski: x.ski_score, travel: x.travel_score, anomalie: x.anomalie_score, datenqualitaet: x.datenqualitaet,
    prognosesicherheit: x.prognosesicherheit, fenster: x.begruendung.fenster, begruendung: x.begruendung,
  };
  const kandidat = {
    gebiet: x.stammdaten, typ: 'gelegenheit' as const, lage: `${x.gebiet}:TEST`, menge: x.kennzahlen?.modell?.f7 ?? null,
    grund: 'SIMULATION – Funktionsprüfung des Powder-Alert-Wegs, keine echte Gelegenheit', unterdrueckt: null,
    bewertung: b, kennzahlen: x.kennzahlen,
  };
  const { gesendet } = await versendeAlarme(null, [kandidat], ladeEinstellungen(), { ohneVersand: hat('--ohne-versand'), test: true, log });
  log(`Test-Alarm ${x.gebiet}: ${gesendet ? 'gesendet' : 'nicht gesendet'}`);
  return gesendet || hat('--ohne-versand') ? 0 : 1;
}

main()
  .then(async (code) => { await closePool(); process.exit(code); })
  .catch(async (err) => { process.stderr.write(`[snow] Abbruch: ${err?.message ?? err}\n`); await closePool().catch(() => {}); process.exit(1); });
