/**
 * Owner-Freigaben 29.11.2026 20:04 (report-dashboard-banking-kontoinhaber-20261129.md):
 *   „Freigabe Inhaber Volksbank privat", „Freigabe Inhaber Stromkonten",
 *   „Freigabe Kautionskonto MG24W3 archivieren".
 * Weg: Store-Funktionen renameAccount/archiveAccount (dieselben wie PATCH/POST …/accounts/:id), je mit Audit.
 * Vorprüfung je Konto über Endziffern (IBAN bzw. Kontonummer) — passt etwas nicht, bricht das Skript ab.
 * Sicherung der betroffenen Zeilen nach ~/backups/freigabe-inhaber-20261129/.
 * Rückweg: bun run scripts/freigabe-inhaber-kautionskonto-20261129.ts --rueckweg
 */
import { sicherungFuerSchalter } from '../src/shared/sicherung.js';
sicherungFuerSchalter(); // C2: Schreiben nur mit geprüfter Sicherung (cc-pre-backup.sh), Owner 16.12.2026
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { query as dbQuery, closePool } from '../src/shared/db/index.js';
import * as audit from '../src/shared/audit/index.js';
import { renameAccount, archiveAccount } from '../src/modules/banking/store.js';

const ACTOR = 'cc:freigabe-20261129-2004';
const SICHERUNG = path.join(os.homedir(), 'backups', 'freigabe-inhaber-20261129', 'vorher.json');

// id, erwartete Endziffern (IBAN), neuer Inhaber
const INHABER: Array<[number, string, string]> = [
  [129, '0001', 'Jürgen Bickel'], [130, '0010', 'Jürgen Bickel'], [132, '0036', 'Jürgen Bickel'],
  [134, '0125', 'Jürgen Bickel'], // Kreditkarte Visa …6047
  [135, '0133', 'Jürgen Bickel'], // Kreditkarte Mastercard …7303
  [6, '8621', 'Jürgen Bickel'],   // Stromkonto MG24 -> Gruppe „Jürgen Bickel – Immobilien"
  [202, '5844', 'La Perla GmbH'], // Stromkonto N24
];
const KAUTION = { id: 313, ende: '8918', name: 'Mietkaution MG24 W3 – Treuhand (…8918)', depositId: 2 };

async function zeilen(ids: number[]) {
  const { rows } = await dbQuery<any>('SELECT * FROM banking_accounts WHERE id = ANY($1) ORDER BY id', [ids]);
  return rows;
}

async function rueckweg() {
  const vorher = JSON.parse(fs.readFileSync(SICHERUNG, 'utf8'));
  for (const z of vorher.konten) {
    await dbQuery('UPDATE banking_accounts SET owner_name = $2, display_name = $3, status = $4, updated_at = NOW() WHERE id = $1',
      [z.id, z.owner_name, z.display_name, z.status]);
    await audit.log({ module: 'banking', action: 'account.rueckweg', actor: ACTOR, entityType: 'banking_account', entityId: String(z.id), after: { owner_name: z.owner_name, status: z.status } });
  }
  await dbQuery('UPDATE security_deposits SET notes = $2, updated_at = NOW() WHERE id = $1', [vorher.kaution.id, vorher.kaution.notes]);
  console.log('Rückweg ausgeführt:', vorher.konten.length, 'Konten, Kautionsnotiz zurück');
}

async function main() {
  if (process.argv.includes('--rueckweg')) { await rueckweg(); return; }
  const ids = [...INHABER.map((x) => x[0]), KAUTION.id];
  const vorher = await zeilen(ids);
  if (vorher.length !== ids.length) throw new Error('Konto fehlt');
  for (const [id, ende] of INHABER) {
    const z = vorher.find((r: any) => Number(r.id) === id);
    if (!String(z.iban).endsWith(ende) || z.status !== 'active') throw new Error(`Vorprüfung ${id} passt nicht`);
  }
  const k = vorher.find((r: any) => Number(r.id) === KAUTION.id);
  if (!String(k.iban).endsWith(KAUTION.ende) || k.status !== 'neu') throw new Error('Vorprüfung Kautionskonto passt nicht');
  const { rows: dep } = await dbQuery<any>('SELECT id, deposit_account, notes FROM security_deposits WHERE id = $1', [KAUTION.depositId]);
  if (!dep[0] || !String(dep[0].deposit_account).endsWith(KAUTION.ende)) throw new Error('Kaution Nr. 2 passt nicht zu …8918');

  fs.mkdirSync(path.dirname(SICHERUNG), { recursive: true });
  fs.writeFileSync(SICHERUNG, JSON.stringify({ konten: vorher.map((r: any) => ({ id: r.id, owner_name: r.owner_name, display_name: r.display_name, status: r.status })), kaution: dep[0] }, null, 1), { mode: 0o600 });

  /* Owner 20:04: Liefert die Bank schon einen Inhaber, wird er NICHT überschrieben. Gleicher Name
     (Schreibweise egal) = Freigabe erfüllt; abweichender Name = nur melden. */
  const norm = (x: string) => String(x || '').toLowerCase().replace(/ü/g, 'ue').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').sort().join(' ');
  for (const [id, , inhaber] of INHABER) {
    const z = vorher.find((r: any) => Number(r.id) === id);
    if (!z.owner_name) { await renameAccount(id, { ownerName: inhaber }, ACTOR); console.log(id, 'gesetzt:', inhaber); }
    else if (norm(z.owner_name) === norm(inhaber)) console.log(id, 'schon von der Bank geliefert, gleicher Inhaber:', z.owner_name);
    else console.log(id, 'ABWEICHUNG, nicht überschrieben: Bank', z.owner_name, '/ Freigabe', inhaber);
  }
  await renameAccount(KAUTION.id, { displayName: KAUTION.name }, ACTOR);
  await archiveAccount(KAUTION.id, ACTOR);
  const zusatz = 'Konto bekannt (29.11.2026, Owner-Freigabe 20:04): KSK-Kündigungsgeldkonto …8918, in bikosoc banking_accounts id 313, archiviert und als Treuhand gekennzeichnet — nie in Vermögenssummen. Status bleibt „unknown“, weil das Feld keinen Wert „Konto bekannt“ kennt.';
  await dbQuery('UPDATE security_deposits SET notes = concat_ws(E\'\\n\', notes, $2::text), updated_at = NOW() WHERE id = $1', [KAUTION.depositId, zusatz]);
  await audit.log({ module: 'assets', action: 'security_deposit.note', actor: ACTOR, entityType: 'security_deposit', entityId: String(KAUTION.depositId), after: { notiz: zusatz } });

  const nachher = await zeilen(ids);
  for (const r of nachher) console.log(r.id, '…' + String(r.iban).slice(-4), '|', r.display_name, '|', r.owner_name, '|', r.status);
}
main().then(() => closePool()).catch(async (e) => { console.error('ABBRUCH:', e.message); await closePool(); process.exit(1); });
