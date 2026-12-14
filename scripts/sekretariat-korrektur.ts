/**
 * Korrekturen des Owners ins Sekretariat übernehmen (Lernschleife, Stufe 1).
 *
 *   bun run scripts/sekretariat-korrektur.ts <korrekturen.json>
 *
 * Die Datei enthält eine Liste von Korrekturen (Format `sekretariat/korrektur.ts`).
 * Jede wird an `artifacts/personal/sekretariat/korrekturen.jsonl` angehängt;
 * Änderungen am Vorgang (Status, Vorschlag, Schritt, Verweis) werden in der
 * Akte angewendet (seit 03.12.2026 Datenbank über `sekretariat/speicher.ts`,
 * die JSON-Dateien sind nur noch Abbild). Vorher wird das Abbild gesichert
 * (`vorgaenge.json.vor-korrektur-<zeit>`) — Rückweg: eine Gegenkorrektur mit
 * den alten Werten aus dieser Sicherung.
 * Element-Kennungen in `nachbewerten` werden auf „erfasst" zurückgesetzt und
 * im nächsten Nachlauf neu bewertet.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { speichereKorrektur, wendeAn, type Korrektur } from '../src/modules/sekretariat/index.js';
import { ladeStand, sichereStand } from '../src/modules/sekretariat/speicher.js';
import { closePool } from '../src/shared/db/index.js';

const ZUSTAND = path.join(os.homedir(), '.openclaw', 'workspace', 'artifacts', 'personal', 'sekretariat');
const eingabe = process.argv[2];
if (!eingabe) { console.error('Aufruf: sekretariat-korrektur.ts <korrekturen.json>'); process.exit(2); }
const roh = JSON.parse(fs.readFileSync(eingabe, 'utf-8')) as { korrekturen: Korrektur[]; nachbewerten?: string[] };
const zeit = new Date().toISOString();

const pv = path.join(ZUSTAND, 'vorgaenge.json');
const pe = path.join(ZUSTAND, 'elemente.json');
const stempel = zeit.replace(/[-:]/g, '').slice(0, 13);
fs.copyFileSync(pv, `${pv}.vor-korrektur-${stempel}`);
fs.copyFileSync(pe, `${pe}.vor-korrektur-${stempel}`);
const stand = await ladeStand(ZUSTAND);
const fehlend: string[] = [];
for (const k of roh.korrekturen) {
  const mitZeit = { ...k, zeit };
  if (!wendeAn(stand.vorgaenge, mitZeit, zeit)) fehlend.push(k.aenderung!.vorgang);
  speichereKorrektur(ZUSTAND, mitZeit);
}

/* Nachbewerten: Element herausnehmen; der nächste Lauf erfasst und bewertet es neu. */
const zurueck: string[] = [];
for (const kennung of roh.nachbewerten ?? []) {
  if (!stand.elemente[kennung]) continue;
  delete stand.elemente[kennung];
  zurueck.push(kennung);
}
await sichereStand(ZUSTAND, stand, { akteur: 'korrektur', quelle: 'sekretariat-korrektur' });
await closePool();
console.log(JSON.stringify({ korrekturen: roh.korrekturen.length, fehlend, nachbewerten: zurueck, sicherung: stempel }));
