/**
 * Rückweg zur Migration sekretariat/001 (Owner-Entscheidung 03.12.2026).
 *
 *   bun run scripts/rollback-sekretariat-001.ts            Probelauf: zeigt, was entfernt würde
 *   bun run scripts/rollback-sekretariat-001.ts --apply    entfernt (rote Zone, nur nach /arm)
 *
 * Schreibt zuerst das JSON-Abbild aus der Datenbank (damit nichts verloren
 * geht, was seit der Übernahme dazukam), entfernt dann die vier Tabellen und
 * den Eintrag in schema_version. Danach arbeiten Stundenlauf, Briefing und
 * Skripte wieder auf vorgaenge.json/elemente.json (speicher.ts schaltet
 * automatisch um, sobald sek_vorgaenge fehlt).
 *
 * NICHT zurückgedreht: Verlauf (sek_ereignisse) und Freigabeschritte gehen
 * verloren — vorher sichern: der Dump aus cc-pre-backup.sh enthält sie.
 * Dashboard und Kern-Routen zeigen danach „Akte nicht verfügbar“.
 */
import { sicherungFuerSchalter } from '../src/shared/sicherung.js';
sicherungFuerSchalter(); // C2: Schreiben nur mit geprüfter Sicherung (cc-pre-backup.sh), Owner 16.12.2026
import os from 'node:os';
import path from 'node:path';
import { getClient, closePool, query } from '../src/shared/db/index.js';
import { schreibeAbbild } from '../src/modules/sekretariat/speicher.js';

const ZUSTAND = path.join(os.homedir(), '.openclaw', 'workspace', 'artifacts', 'personal', 'sekretariat');
const anwenden = process.argv.includes('--apply');

async function main(): Promise<number> {
  const zaehle = async (t: string) => {
    try { return Number((await query<{ n: string }>(`SELECT count(*)::text AS n FROM ${t}`)).rows[0].n); } catch { return null; }
  };
  const stand = {
    sek_vorgaenge: await zaehle('sek_vorgaenge'), sek_elemente: await zaehle('sek_elemente'),
    sek_schritte: await zaehle('sek_schritte'), sek_ereignisse: await zaehle('sek_ereignisse'),
  };
  if (!anwenden) { console.log(JSON.stringify({ modus: 'probe', stand }, null, 1)); await closePool(); return 0; }

  await schreibeAbbild(ZUSTAND);
  const c = await getClient();
  try {
    await c.query('BEGIN');
    // Reihenfolge wegen Fremdschlüsseln: Ereignisse → Schritte → Vorgänge
    await c.query('DROP TABLE IF EXISTS sek_ereignisse');
    await c.query('DROP TABLE IF EXISTS sek_schritte');
    await c.query('DROP TABLE IF EXISTS sek_elemente');
    await c.query('DROP TABLE IF EXISTS sek_vorgaenge');
    await c.query('DROP FUNCTION IF EXISTS sek_ereignisse_unveraenderlich()');
    await c.query("DELETE FROM schema_version WHERE module = 'sekretariat'");
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { c.release(); }
  console.log(JSON.stringify({ modus: 'apply', entfernt: stand }, null, 1));
  await closePool();
  return 0;
}

process.exit(await main());
