/**
 * scripts/uebergaenge-bericht — Auswertung der Übergangsbeobachtung (Umbauplan Stufe 1). NUR LESEN.
 *
 * Owner-Freigabe 14.12.2026 „go Umbauplan Stufe 0–2“. Nach der Beobachtungswoche entscheidet dieser Bericht,
 * welche Schreiber in Stufe 2 verbindlich auf die Tabelle umgestellt werden können (null Verstöße) und wo
 * Code oder Tabelle noch nicht stimmen.
 *
 *   bun run scripts/uebergaenge-bericht.ts [--tage 7]     Zusammenfassung je Übergang, Verstöße mit Beispielen
 *   bun run scripts/uebergaenge-bericht.ts --schaubild    Mermaid-Schaubild aus der Tabelle (für das Systemhandbuch)
 */
import { query, closePool } from '../src/shared/db/index.js';
import { PROTOKOLL_AKTEUR, uebergaengeMermaid } from '../src/modules/sekretariat/uebergaenge.js';

const argv = process.argv.slice(2);
if (argv.includes('--schaubild')) {
  console.log(uebergaengeMermaid());
  process.exit(0);
}
const i = argv.indexOf('--tage');
const tage = i >= 0 ? Math.max(1, Number(argv[i + 1]) || 7) : 7;

const { rows } = await query<{ vorgang: string; daten: any; zeit: Date }>(
  `SELECT vorgang, daten, zeit FROM sek_ereignisse WHERE akteur = $1 AND zeit > now() - ($2 || ' days')::interval ORDER BY zeit`,
  [PROTOKOLL_AKTEUR, String(tage)]);

const je = new Map<string, { n: number; verstoesse: number; beispiele: string[]; quellen: Set<string> }>();
for (const r of rows) {
  const d = r.daten ?? {};
  const k = `${d.von} → ${d.nach} (${d.akteur})`;
  const e = je.get(k) ?? { n: 0, verstoesse: 0, beispiele: [], quellen: new Set<string>() };
  e.n++;
  e.quellen.add(d.quelle);
  if (!d.erlaubt) {
    e.verstoesse++;
    if (e.beispiele.length < 3) e.beispiele.push(`${r.vorgang}: ${(d.verstoesse ?? []).join('; ')}`);
  }
  je.set(k, e);
}
const verstoesse = rows.filter((r) => !r.daten?.erlaubt).length;
console.log(`Übergangsbeobachtung, letzte ${tage} Tage: ${rows.length} Wechsel, ${verstoesse} Regelverstöße`);
for (const [k, e] of [...je.entries()].sort((a, b) => b[1].verstoesse - a[1].verstoesse || b[1].n - a[1].n)) {
  console.log(`${e.verstoesse ? '✗' : '✓'} ${k}: ${e.n}×${e.verstoesse ? `, davon ${e.verstoesse} Verstoß` : ''} — ${[...e.quellen].join(', ')}`);
  for (const b of e.beispiele) console.log(`    ${b}`);
}
await closePool();
