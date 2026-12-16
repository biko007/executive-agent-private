/**
 * Owner-Entscheidung zum Altbestand anwenden (Umbau Stufe 4).
 *
 *   bun run scripts/altbestand-anwenden.ts <entscheidung.json>            (trocken: prüft nur)
 *   bun run scripts/altbestand-anwenden.ts <entscheidung.json> --anwenden (schreibt; vorher scripts/cc-pre-backup.sh)
 *
 * Datei: Liste von { id, art: wartet|ruhend|erledigt, worauf+termin | bedingung+wiedervorlage | grund }.
 * Nur nach Owner-Entscheidung im Report altbestand-entscheidung. Rückweg: Dump zurückspielen oder Gegenkorrektur.
 */
import { sicherungFuerSchalter } from '../src/shared/sicherung.js';
sicherungFuerSchalter(); // C2: Schreiben nur mit geprüfter Sicherung (cc-pre-backup.sh), Owner 16.12.2026
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { wendeEntscheidungAn, ohneAusgang, AUSGANG_MARKE, type Entscheidung } from '../src/modules/sekretariat/altbestand.js';
import { closePool } from '../src/shared/db/index.js';

const datei = process.argv[2];
if (!datei) { console.error('Aufruf: altbestand-anwenden.ts <entscheidung.json> [--anwenden]'); process.exit(2); }
const liste = JSON.parse(fs.readFileSync(datei, 'utf-8')) as Entscheidung[];
const anwenden = process.argv.includes('--anwenden');
const ZUSTAND = path.join(os.homedir(), '.openclaw', 'workspace', 'artifacts', 'personal', 'sekretariat');
const r = await wendeEntscheidungAn(ZUSTAND, liste, { trocken: !anwenden });
/* Owner-Entscheidung umgesetzt → tägliche Prüfung „ohne Ausgang“ scharf (meldet jeden Rest in der Aktenprüfung). */
if (anwenden) fs.writeFileSync(path.join(ZUSTAND, AUSGANG_MARKE), new Date().toISOString(), 'utf-8');
const rest = await ohneAusgang();
await closePool();
console.log(JSON.stringify({ modus: anwenden ? 'angewendet' : 'trocken', ...r, anzahl: liste.length, ohneAusgang: rest.length }));
