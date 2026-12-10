#!/usr/bin/env bun
/**
 * kreditkarte-import — Kartenumsätze aus dem CSV-Export des Kartenausstellers nach banking_transactions
 * (Owner-Freigabe 10.12.2026 21:25: „Freigabe Auftrag 1“ — Mastercard …3125, Kartenkonto …1642).
 *
 *   bun run scripts/kreditkarte-import.ts --probe                 # nur zählen, nichts schreiben
 *   bun run scripts/kreditkarte-import.ts [--rueckwirkend]        # schreiben
 *   Optionen: --dropbox <pfad> (Vorgabe /Austausch/privat/Bank/transactions.csv) | --datei <lokal>
 *
 * Duplikatsicher: Schlüssel aus Einkaufsdatum, Text, Betrag, Buchungsdatum und laufender Nummer gleicher
 * Zeilen (`kreditkarte-csv.ts`); ein erneuter Lauf mit überlappendem Export legt nichts doppelt an.
 * Eine vorgemerkte Zeile (ohne Buchungsdatum) wird beim späteren gebuchten Export überschrieben.
 *
 * --rueckwirkend (nur Erstimport): imported_at = Buchungsdatum. WARUM: Der Banking-Wochencheck meldet
 * „große Abflüsse“ nach Importzeitpunkt; ein Rückimport über zwei Jahre würde sonst alle alten
 * Großbeträge als neu melden. Die tatsächliche Importzeit steht in raw_payload.importiert_am.
 *
 * Nichts wird gebucht, gezahlt oder gelöscht. Die Datei in Dropbox wird nur gelesen.
 * Konto: eigenes Institut ohne FinTS (fints_url leer → Wochencheck „nur PDF“, kein Abruf).
 */
import { readFileSync } from 'node:fs';
import { closePool } from '../src/shared/db/index.js';
import { dropboxVollzugang } from '../src/adapters/dropbox-zugang.js';
import { importiereKartenCsv } from '../src/modules/banking/kreditkarte-import.js';

/* Logik seit 10.12.2026 in src/modules/banking/kreditkarte-import.ts (auch vom Bankordner-Lauf genutzt). */
const arg = (n: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const PROBE = process.argv.includes('--probe');
const RUECKWIRKEND = process.argv.includes('--rueckwirkend');
const DROPBOX = arg('--dropbox') ?? '/Austausch/privat/Bank/transactions.csv';

async function main() {
  let roh: Buffer;
  let herkunft: string;
  if (arg('--datei')) { roh = readFileSync(arg('--datei')!); herkunft = `datei:${arg('--datei')}`; }
  else {
    const z = dropboxVollzugang((k) => process.env[k] ?? null);
    if (!z) throw new Error('Kein Dropbox-Zugang (Kontowurzel) in der Umgebung');
    roh = await z.adapter.downloadFile(DROPBOX);
    herkunft = `dropbox:${DROPBOX}`;
  }
  const e = await importiereKartenCsv(roh, herkunft, { probe: PROBE, rueckwirkend: RUECKWIRKEND });
  console.log(JSON.stringify({ probe: PROBE, ...e, datei_sha256: e.datei_sha256.slice(0, 12), ids: e.ids.length ? [e.ids[0], e.ids[e.ids.length - 1]] : [] }));
}

try { await main(); } finally { await closePool(); }
