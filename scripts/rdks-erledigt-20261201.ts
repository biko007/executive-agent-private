import { sicherungFuerSchalter } from '../src/shared/sicherung.js';
sicherungFuerSchalter(); // C2: Schreiben nur mit geprüfter Sicherung (cc-pre-backup.sh), Owner 16.12.2026
// NUR JSON-ZEIT — NICHT MEHR AUSFÜHREN (03.12.2026): Die Sekretariat-Akte liegt seit der Migration
// sekretariat/001 in Postgres; vorgaenge.json ist nur noch Abbild. Direktes Schreiben dorthin geht
// beim nächsten Lauf verloren. Änderungen über src/modules/sekretariat/speicher.ts (aendereVorgang).
/**
 * Einmalige Korrektur (Owner 01.12.2026 08:09): „Keine Wiedervorlage RDKS-Warnung. Ist bereits erledigt."
 *
 *   - Sekretariat: Vorgang Tesla-ZZ59E-RDKS-Fehler (v-8b924721) → erledigt,
 *     Wiedervorlage 15.01.2027 entfernt (frist null, fristen leer).
 *   - Fuhrpark FZG-TESLA-M3: Notiz „RDKS-Fehlfunktion offen" → „behoben (Owner 01.12.2026)".
 *   - HU-Datensatz bleibt unverändert (geringer Mangel steht so im Bericht).
 *
 * Aufruf: bun run scripts/rdks-erledigt-20261201.ts --probe | --ausfuehren | --rueckweg
 * Vorher-Stand: ~/backups/fuhrpark-hu-tesla-20261201/rdks-vorher.json
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { closePool, query } from '../src/shared/db/index.js';
import * as audit from '../src/shared/audit/index.js';
import { sperre } from '../src/modules/neuheiten/bericht.js';
import { updateVehicle } from '../src/modules/fleet/index.js';

const AKTOR = 'cc';
const QUELLE = 'Owner 01.12.2026 08:09: RDKS-Mangel bereits behoben';
const CODE = 'FZG-TESLA-M3';
const VORGANG = 'v-8b924721';
const SEK = path.join(os.homedir(), '.openclaw/workspace/artifacts/personal/sekretariat/vorgaenge.json');
const SPERRE = path.join(os.homedir(), '.openclaw/workspace/artifacts/personal/neuheiten/stunde.lock');
const SICHERUNG = path.join(os.homedir(), 'backups/fuhrpark-hu-tesla-20261201/rdks-vorher.json');
const NOTIZ = 'RDKS-Fehlfunktion behoben (Owner 01.12.2026). Geringer Mangel 5.2.3h aus HU 24.11.2026; Vorgang Tesla-ZZ59E-RDKS-Fehler erledigt.';
const zeit = new Date().toISOString();

function schreibeAtomar(inhalt: unknown): void {
  const tmp = `${SEK}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(inhalt, null, 2));
  fs.renameSync(tmp, SEK);
}

async function main(): Promise<void> {
  const modus = process.argv[2];
  if (!['--probe', '--ausfuehren', '--rueckweg'].includes(modus)) throw new Error('Modus fehlt');
  const sek = JSON.parse(fs.readFileSync(SEK, 'utf-8')) as { vorgaenge: any[] };
  const notizVorher = (await query(`SELECT notes FROM vehicles WHERE vehicle_code=$1`, [CODE])).rows[0]?.notes ?? null;

  if (modus === '--rueckweg') {
    const s = JSON.parse(fs.readFileSync(SICHERUNG, 'utf-8'));
    await updateVehicle(CODE, { notes: s.notiz }, AKTOR);
    sek.vorgaenge = sek.vorgaenge.map((v) => (v.kennung === VORGANG ? s.vorgang : v));
    schreibeAtomar(sek);
    await audit.log({ actor: AKTOR, module: 'sekretariat', action: 'vorgang.rueckweg', entityType: 'sekretariat_vorgang', entityId: VORGANG, before: null, after: s.vorgang, source: QUELLE });
    console.log('Rückweg ausgeführt');
    return;
  }

  const v = sek.vorgaenge.find((x) => x.kennung === VORGANG);
  if (!v) throw new Error(`${VORGANG} fehlt`);
  console.log(JSON.stringify({ vorgang: { kurz: v.kurz, status: v.status, frist: v.frist, fristen: v.fristen?.length }, notizVorher }, null, 1));
  if (v.status === 'erledigt') throw new Error('bereits erledigt — abgebrochen');
  if (modus === '--probe') return;

  fs.writeFileSync(SICHERUNG, JSON.stringify({ vorgang: v, notiz: notizVorher }, null, 2));
  await updateVehicle(CODE, { notes: NOTIZ }, AKTOR);
  const erledigt = {
    ...v, status: 'erledigt', aktualisiert: zeit, frist: null, fristen: [], wartetAuf: null,
    naechsterSchritt: 'Erledigt 01.12.2026: RDKS-Mangel laut Owner bereits behoben; Wiedervorlage 15.01.2027 entfernt.',
  };
  sek.vorgaenge = sek.vorgaenge.map((x) => (x.kennung === VORGANG ? erledigt : x));
  schreibeAtomar(sek);
  await audit.log({ actor: AKTOR, module: 'sekretariat', action: 'vorgang.erledigt', entityType: 'sekretariat_vorgang', entityId: VORGANG, before: v, after: erledigt, source: QUELLE });

  const nach = JSON.parse(fs.readFileSync(SEK, 'utf-8')).vorgaenge.find((x: any) => x.kennung === VORGANG);
  const notizNach = (await query(`SELECT notes FROM vehicles WHERE vehicle_code=$1`, [CODE])).rows[0]?.notes;
  console.log(JSON.stringify({ nach: { status: nach.status, frist: nach.frist, fristen: nach.fristen.length }, notizNach }, null, 1));
}

const freigeben = sperre(SPERRE);
if (!freigeben) { console.error('Stundenlauf hält die Sperre — später erneut'); process.exit(1); }
main().catch((e) => { console.error(e?.message ?? e); process.exitCode = 1; }).finally(async () => { freigeben(); await closePool(); });
