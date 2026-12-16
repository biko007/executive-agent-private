/**
 * Datenskript 29.11.2026: Frist #36 „Doris: Rückmeldung v5 + Rückstandsfragen“ erledigt.
 * Owner-Freigabe 29.11.2026 12:06 („Freigabe Frist 36 erledigt“). Beleg: Antwort von Doris
 * vom 14.11.2026 mit Anlage Abgleich_Casameta.xlsx (Report report-pilot-buchhaltung-bestand-20261128.md).
 *
 *   bun run scripts/frist36-erledigt-20261129.ts --probe | --ausfuehren | --rueckweg
 *
 * Ausführen: sichert die Zeile vorher nach ~/backups/frist36-20261129/, setzt erledigt_am und
 * hängt einen Vermerk an notes an, Audit „frist.erledigt“. Rückweg: stellt erledigt_am und notes
 * aus der Sicherung wieder her, nur solange die Zeile seither unverändert ist.
 */
import { sicherungFuerSchalter } from '../src/shared/sicherung.js';
sicherungFuerSchalter(); // C2: Schreiben nur mit geprüfter Sicherung (cc-pre-backup.sh), Owner 16.12.2026
import fs from 'node:fs';
import path from 'node:path';
import { closePool, getClient } from '../src/shared/db/index.js';
import * as audit from '../src/shared/audit/index.js';

const ID = 36;
const QUELLE = 'Owner-Freigabe 29.11.2026 12:06 („Freigabe Frist 36 erledigt“)';
const AKTOR = 'cc';
const ERLEDIGT_AM = '2026-11-14';
const VERMERK = '\n\nERLEDIGT 29.11.2026 (Owner-Freigabe 12:06): Antwort von Doris vom 14.11.2026 mit Anlage Abgleich_Casameta.xlsx.';
const ORDNER = path.join(process.env.HOME || '/root', 'backups/frist36-20261129');
const SICHERUNG = path.join(ORDNER, 'objekt_fristen-36-vorher.json');

async function main(): Promise<void> {
  const probe = process.argv.includes('--probe');
  const ausfuehren = process.argv.includes('--ausfuehren');
  const rueckweg = process.argv.includes('--rueckweg');
  if (!probe && !ausfuehren && !rueckweg) throw new Error('--probe | --ausfuehren | --rueckweg');
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const { rows: [vor] } = await client.query(`SELECT * FROM objekt_fristen WHERE id = $1 FOR UPDATE`, [ID]);
    if (!vor) throw new Error(`Frist ${ID} fehlt`);

    if (rueckweg) {
      const alt = JSON.parse(fs.readFileSync(SICHERUNG, 'utf-8'));
      if (String(vor.notes ?? '') !== String(alt.notes ?? '') + VERMERK) throw new Error('Zeile seither verändert — Rückweg abgebrochen');
      await client.query(`UPDATE objekt_fristen SET erledigt_am = $2, notes = $3, updated_at = now() WHERE id = $1`,
        [ID, alt.erledigt_am, alt.notes]);
      await client.query('COMMIT');
      await audit.log({ actor: AKTOR, module: 'fristen', action: 'frist.erledigt.rueckweg', entityType: 'objekt_frist',
        entityId: String(ID), before: vor, after: alt, source: QUELLE });
      console.log('Rückweg: Frist 36 wieder offen');
      return;
    }

    if (vor.erledigt_am) throw new Error(`Frist ${ID} ist schon erledigt (${vor.erledigt_am}) — nichts getan`);
    if (!/Doris: Rückmeldung v5/.test(vor.bezeichnung)) throw new Error(`Frist ${ID} ist eine andere: ${vor.bezeichnung}`);
    if (!probe) {
      fs.mkdirSync(ORDNER, { recursive: true });
      if (!fs.existsSync(SICHERUNG)) fs.writeFileSync(SICHERUNG, JSON.stringify(vor, null, 2));
    }
    const { rows: [nach] } = await client.query(
      `UPDATE objekt_fristen SET erledigt_am = $2::date, notes = coalesce(notes, '') || $3, updated_at = now()
        WHERE id = $1 AND erledigt_am IS NULL RETURNING id, termin, bezeichnung, erledigt_am`, [ID, ERLEDIGT_AM, VERMERK]);
    console.log(probe ? 'PROBE' : 'ERLEDIGT', nach.id, nach.bezeichnung, '→', nach.erledigt_am);
    if (probe) { await client.query('ROLLBACK'); console.log('Probe: zurückgerollt'); return; }
    await client.query('COMMIT');
    await audit.log({ actor: AKTOR, module: 'fristen', action: 'frist.erledigt', entityType: 'objekt_frist',
      entityId: String(ID), before: { erledigt_am: vor.erledigt_am }, after: { erledigt_am: ERLEDIGT_AM, beleg: 'Mail Doris 14.11.2026, Anlage Abgleich_Casameta.xlsx' }, source: QUELLE });
    console.log('Sicherung:', SICHERUNG);
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
    await closePool();
  }
}

main().catch((e) => { console.error(e?.message ?? e); process.exit(1); });
