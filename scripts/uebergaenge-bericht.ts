/**
 * scripts/uebergaenge-bericht — Auswertung der Übergangsbeobachtung (Umbauplan Stufe 1). NUR LESEN.
 *
 * Owner-Freigabe 14.12.2026 „go Umbauplan Stufe 0–2“. Nach der Beobachtungswoche entscheidet dieser Bericht,
 * welche Schreiber in Stufe 2 verbindlich auf die Tabelle umgestellt werden können (null Verstöße) und wo
 * Code oder Tabelle noch nicht stimmen.
 *
 *   bun run scripts/uebergaenge-bericht.ts [--tage 7]     Zusammenfassung je Übergang, Verstöße mit Beispielen
 *   bun run scripts/uebergaenge-bericht.ts --schaubild    Mermaid-Schaubild aus der Tabelle (für das Systemhandbuch)
 *   Dazu: Test Variante A (Owner 14.12.2026 12:11) — automatische Buchungen der Belegautomatik und Abschlüsse der
 *   Schlussregel seit Teststart, mit Fehlgriffen (`--seit JJJJ-MM-TT`, Standard 2026-12-14).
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
/* Owner 14.12.2026 12:11: „Cc darf über agent selbst status setzen“ — bestätigt, steht nicht mehr als offen im Bericht.
   Test Variante A (vorläufig) für Belegautomatik und Schlussregel: je eine Zeile mit den automatischen Buchungen bzw.
   Abschlüssen seit Teststart (Standard 14.12.2026, `--seit JJJJ-MM-TT`), Beispielen und Fehlgriffen. */
const js = argv.indexOf('--seit');
const seit = js >= 0 && /^\d{4}-\d{2}-\d{2}$/.test(argv[js + 1] ?? '') ? argv[js + 1] : '2026-12-14';
const bel = (await query<{ id: number; vendor_name: string | null; amount_gross: string; source_key: string; archived_at: Date | null; created_at: Date }>(
  `SELECT id, vendor_name, amount_gross, source_key, archived_at, created_at FROM expense_bookings
    WHERE source_key LIKE 'auto-sek:%' AND created_at >= $1::date ORDER BY created_at`, [seit])).rows;
/* Fehlgriff = zurückgenommen (Schlüssel mit „:zurueck-“) oder archiviert. */
const belFehl = bel.filter((b) => b.source_key.includes(':zurueck-') || b.archived_at);
console.log(`\nTest Variante A seit ${seit}:`);
console.log(`Belegautomatik: ${bel.length} automatische Buchungen, ${belFehl.length} Fehlgriffe (zurückgenommen/archiviert)` +
  (bel.length ? ` — z. B. ${bel.slice(0, 3).map((b) => `#${b.id} ${b.vendor_name ?? '?'} ${Number(b.amount_gross).toFixed(2)} €`).join('; ')}` : ''));
for (const b of belFehl.slice(0, 5)) console.log(`    Fehlgriff #${b.id} ${b.vendor_name ?? '?'} ${Number(b.amount_gross).toFixed(2)} €`);
const schluss = (await query<{ vorgang: string; zeit: Date; text: string; status: string }>(
  `SELECT e.vorgang, e.zeit, e.text, v.status FROM sek_ereignisse e JOIN sek_vorgaenge v ON v.id = e.vorgang
    WHERE e.text LIKE 'Abschluss nach fester Regel%' AND e.zeit >= $1::date ORDER BY e.zeit`, [seit])).rows;
/* Fehlgriff = danach vom Owner wieder geöffnet (Protokoll erledigt → offen, Akteur owner) oder heute nicht mehr erledigt. */
const wieder = new Set((await query<{ vorgang: string }>(
  `SELECT DISTINCT vorgang FROM sek_ereignisse WHERE akteur = $1 AND daten->>'von' = 'erledigt' AND daten->>'nach' = 'offen'
     AND daten->>'akteur' = 'owner' AND zeit >= $2::date`, [PROTOKOLL_AKTEUR, seit])).rows.map((r) => r.vorgang));
const schlussFehl = schluss.filter((r) => wieder.has(r.vorgang) || r.status !== 'erledigt');
console.log(`Schlussregel: ${schluss.length} automatische Abschlüsse, ${schlussFehl.length} Fehlgriffe (vom Owner wieder geöffnet/nicht mehr erledigt)` +
  (schluss.length ? ` — z. B. ${schluss.slice(0, 3).map((r) => `${r.vorgang} (${r.text.replace('Abschluss nach fester Regel: ', '').slice(0, 50)})`).join('; ')}` : ''));
for (const r of schlussFehl.slice(0, 5)) console.log(`    Fehlgriff ${r.vorgang}: heute ${r.status}`);
await closePool();
