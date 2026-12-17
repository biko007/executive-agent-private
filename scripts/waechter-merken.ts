#!/usr/bin/env bun
/**
 * scripts/waechter-merken — Hintergrundarbeit für den Leerlauf-Wächter eintragen.
 *
 * Wartet cc auf einen eigenen langen Lauf (Probe, Nachlauf, Import), sieht das
 * Pane untätig aus. Der Wächter würde dann nach zehn Minuten „weiter mit …“
 * eintippen. Mit diesem Eintrag ruht er bis zur genannten Zeit — danach gilt der
 * Eintrag nicht mehr, und ein echter Stillstand wird wieder erkannt
 * (Freigabe Wächter-Korrektur, 17.12.2026).
 *
 * Aufruf:
 *   bun run scripts/waechter-merken.ts --auftrag ki-first --bis 2h [--was "90-Tage-Probe"]
 *   bun run scripts/waechter-merken.ts --auftrag ki-first --bis 2026-12-17T22:00:00Z
 *   bun run scripts/waechter-merken.ts --auftrag ki-first --fertig
 *   bun run scripts/waechter-merken.ts --zeigen
 *
 * `--bis` als Dauer (30m, 2h) oder ISO-Zeit, höchstens 12 Stunden im Voraus.
 * Das gibt nichts frei: Der Eintrag hält nur den Stups zurück.
 */
import { homedir } from 'node:os';
import { hintergrundPfad, ladeHintergrund, merkeHintergrund, laufendeHintergrundarbeit } from '../src/modules/prompt-inbox/index.js';

const args = process.argv.slice(2);
const wert = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const pfad = hintergrundPfad(homedir());
const now = new Date();

if (args.includes('--zeigen') || args.length === 0) {
  const alle = ladeHintergrund(pfad);
  const gilt = laufendeHintergrundarbeit(alle, now);
  console.log(JSON.stringify({ gueltig: gilt, eintraege: alle }, null, 2));
  process.exit(0);
}

const auftrag = wert('--auftrag');
if (!auftrag) { console.error('--auftrag fehlt'); process.exit(2); }

if (args.includes('--fertig')) {
  merkeHintergrund(pfad, auftrag, null, now);
  console.log(`Hintergrundarbeit „${auftrag}“ beendet.`);
  process.exit(0);
}

const bisRoh = wert('--bis');
if (!bisRoh) { console.error('--bis fehlt (z. B. 2h, 45m oder ISO-Zeit)'); process.exit(2); }
const dauer = bisRoh.match(/^(\d+)\s*(m|min|h)$/i);
const bis = dauer
  ? new Date(now.getTime() + Number(dauer[1]) * (dauer[2].toLowerCase() === 'h' ? 3600000 : 60000))
  : new Date(bisRoh);
if (!Number.isFinite(bis.getTime()) || bis.getTime() <= now.getTime()) {
  console.error(`--bis ungültig oder vergangen: ${bisRoh}`); process.exit(2);
}
try {
  merkeHintergrund(pfad, auftrag, bis, now, wert('--was'));
} catch (e: any) { console.error(e.message); process.exit(2); }
console.log(`Wächter ruht bis ${bis.toISOString()} (Auftrag ${auftrag}).`);
