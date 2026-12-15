#!/usr/bin/env bun
/**
 * hd-wissen-einlesen.ts — Wissensspeicher hd_wissen füllen (Paket 2, Owner 15.12.2026 16:54).
 *
 *   bun run scripts/hd-wissen-einlesen.ts            Quellen abgleichen + alle fehlenden Embeddings (Erstlauf ~2 Std.)
 *   bun run scripts/hd-wissen-einlesen.ts --max 300  wie der stündliche Taktgeber
 *   bun run scripts/hd-wissen-einlesen.ts --stand    nur zählen
 * Wiederaufnehmbar: unveränderte Dokumente und eingebettete Abschnitte werden übersprungen.
 * Läuft nie doppelt (Advisory-Lock 50, auch gegen den Taktgeber im Gateway).
 */
import { mitSperre, abgleichen, einbettenNachholen } from '../src/modules/hans-dampf/wissen.js';
import { embedDienst } from '../src/modules/hans-dampf/einbettung.js';
import { query, closePool } from '../src/shared/db/index.js';

const arg = (n: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const stand = async () => (await query(`SELECT quelle, count(*)::int abschnitte, count(*) FILTER (WHERE modell IS NOT NULL)::int eingebettet,
  count(DISTINCT schluessel)::int dokumente FROM hd_wissen GROUP BY quelle ORDER BY quelle`)).rows;

const d = await embedDienst();
console.log(`Embedding-Dienst: ${d ? `${d.url} (${d.modell})` : 'nicht erreichbar — nur Text'}`);
if (process.argv.includes('--stand')) { console.table(await stand()); await closePool(); process.exit(0); }
const max = Number(arg('--max') ?? 1_000_000);
const start = Date.now();
/* Der ganze Lauf unter Lock 50, damit der stündliche Taktgeber im Gateway nicht parallel einbettet. */
const r: any = await mitSperre(async () => {
  const a = await abgleichen(0);
  console.log(`Abgleich: ${a.dokumente} Dokumente, ${a.geaendert} neu/geändert, ${a.entfernt} entfernt`);
  let n = 0;
  while (n < max) {
    const k = await einbettenNachholen(Math.min(200, max - n));
    if (!k) break;
    n += k;
    console.log(`  eingebettet: ${n} (${Math.round((Date.now() - start) / 1000)} s)`);
  }
  return a;
});
if (r.gesperrt) console.log('Läuft schon (Lock 50) — Ende.');
console.table(await stand());
await closePool();
