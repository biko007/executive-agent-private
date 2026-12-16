/**
 * Belegautomatik — einmaliger Nachlauf über den Bestand (Owner-Plan 07.12.2026, Abschnitt „Bestand“).
 *
 *   bun run scripts/belegautomatik-nachlauf.ts --trocken      Liste „würde buchen / bleibt offen, warum“, bucht nichts
 *   bun run scripts/belegautomatik-nachlauf.ts --ausfuehren --freigabe-liegt-vor [--ausser 15,16]
 *                                         bucht die eindeutigen (nur nach Owner-Freigabe „Nachlauf ok“);
 *                                         --ausser: Bankvorschläge, die der Owner ausgenommen hat
 *   --ki                                  Kostenart von der KI (Owner 07.12.2026)
 *   --nur d-…,m-…                         nur diese Belege (freigegebene Liste aus dem Trockenlauf)
 *   --ohne-bank                           Bankvorschläge nicht anfassen
 *
 * --ausfuehren ist eine Produktiv-Mutation (C2): vorher frischer Dump, Rücknahme über
 * POST /api/sekretariat/buchungen/<id>/rueckgaengig je Buchung (archiviert, löscht nicht).
 * Erfasst werden Objektrechnungen offener, wartender und ruhender Vorgänge sowie alle offenen Bankvorschläge.
 */
import { sicherungFuerSchalter } from '../src/shared/sicherung.js';
sicherungFuerSchalter(); // C2: Schreiben nur mit geprüfter Sicherung (cc-pre-backup.sh), Owner 16.12.2026
import { belegautomatik, bankvorschlaegeAutomatik } from '../src/modules/sekretariat/belegautomatik.js';
import { schreibeAbbild } from '../src/modules/sekretariat/speicher.js';
import { anthropicClient } from '../src/modules/sekretariat/ki.js';
import { anthropicBildLeser } from '../src/modules/sekretariat/belegdaten.js';
import { closePool } from '../src/shared/db/index.js';
import path from 'node:path';
import os from 'node:os';

const trocken = !process.argv.includes('--ausfuehren');
if (!trocken && !process.argv.includes('--freigabe-liegt-vor')) {
  console.error('--ausfuehren nur mit --freigabe-liegt-vor (Owner „Nachlauf ok“ und frischer Dump, C2).');
  process.exit(2);
}
// Wie neuheiten-stunde.ts (SEK_ZUSTAND): dort liegt das Lese-Abbild der Akte.
const zustand = path.join(os.homedir(), '.openclaw', 'workspace', 'artifacts', 'personal', 'sekretariat');
const ausserArg = process.argv[process.argv.indexOf('--ausser') + 1];
const ausser = process.argv.includes('--ausser') ? ausserArg.split(',').map(Number).filter(Number.isInteger) : [];
const nurArg = process.argv.includes('--nur') ? process.argv[process.argv.indexOf('--nur') + 1] : null;
const nurElemente = nurArg ? nurArg.split(',').map((x) => x.trim()).filter(Boolean) : undefined;
const ohneBank = process.argv.includes('--ohne-bank');
const euro = (n: number) => n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';

try {
  // --ki: Kostenart von der KI (Owner „KI-Kostenart ok“ 07.12.2026); ohne Deckel, Kosten stehen am Ende.
  const ki = process.argv.includes('--ki') && process.env.ANTHROPIC_API_KEY ? { ki: anthropicClient(process.env.ANTHROPIC_API_KEY), bildLeser: anthropicBildLeser(process.env.ANTHROPIC_API_KEY) } : undefined;
  const r = await belegautomatik({ zustand, nurOffeneVorgaenge: true, trocken, ki, kiGrenze: 500, nurElemente, log: console.error });
  const b = ohneBank ? { zeilen: [], gebucht: 0, fehler: 0 } : await bankvorschlaegeAutomatik({ trocken, ausser, log: console.error });
  if (!trocken) await schreibeAbbild(zustand);

  const zeilen: string[] = [];
  zeilen.push(`## Rechnungen in offenen Vorgängen (${r.geprueft} geprüft)`, '');
  zeilen.push(`${trocken ? 'würde buchen' : 'gebucht'}: ${r.gebucht} · bereits gebucht: ${r.bereits} · bleibt offen: ${r.offen} · Fehler: ${r.fehler}`, '');
  const buchen = r.zeilen.filter((z) => z.ergebnis === 'buchen');
  if (buchen.length) {
    zeilen.push('| Beleg | Objekt | Lieferant | Rechnung | Datum | Betrag | Kostenart (Zeitraum) | Grundlage |', '|---|---|---|---|---|---|---|---|');
    for (const z of buchen) {
      const x = z.buchung!;
      const arten = x.positionen.map((q) => `${q.kostenart}${q.umlagefaehig ? '' : ' (n. uml.)'} ${euro(q.betrag)}${q.von !== q.bis ? ` ${q.von}–${q.bis}` : ''}`).join('<br>');
      zeilen.push(`| ${z.element} | ${z.objekt!.toUpperCase()} | ${x.lieferant} | ${x.nr} | ${x.datum} | ${euro(x.betrag)} | ${arten} | ${x.pruefen ? '⚠️ ' : ''}${x.grundlage.replace(/\|/g, '/')} |`);
    }
    zeilen.push('');
  }
  const gruende = new Map<string, number>();
  for (const z of r.zeilen.filter((x) => x.ergebnis === 'offen')) {
    const g = z.grund.replace(/\d[\d.,]*/g, 'n').replace(/\(#n\)/, '');
    gruende.set(g, (gruende.get(g) ?? 0) + 1);
  }
  zeilen.push('Bleibt offen, Gründe:', '');
  for (const [g, n] of [...gruende].sort((a, c) => c[1] - a[1])) zeilen.push(`- ${n} × ${g}`);
  if (r.kiAufrufe) zeilen.push('', `KI: ${r.kiAufrufe} Aufrufe ≈ ${r.kostenUsd} $`);
  zeilen.push('', `## Bankvorschläge (${b.zeilen.length} offen geprüft)`, '');
  for (const z of b.zeilen.filter((x) => x.ergebnis === 'buchen')) zeilen.push(`- ${trocken ? 'würde bestätigen' : 'bestätigt'}: #${z.id} ${z.regel} ${z.datum} ${euro(z.betrag)}`);
  const bg = new Map<string, number>();
  for (const z of b.zeilen.filter((x) => x.ergebnis === 'offen')) { const g = z.grund.replace(/#\d+/, '#'); bg.set(g, (bg.get(g) ?? 0) + 1); }
  for (const [g, n] of [...bg].sort((a, c) => c[1] - a[1])) zeilen.push(`- bleibt offen: ${n} × ${g}`);
  console.log(zeilen.join('\n'));
} finally {
  await closePool();
}
