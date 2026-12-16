#!/usr/bin/env bun
/**
 * Bekannte Versorgerverträge mit Objekt anlegen (Owner 14.12.2026 14:38, „a und b“, Punkt a2). Einmalig, idempotent.
 *
 *   bun run scripts/vertraege-objekt-anlegen.ts --probe   zeigen, nichts schreiben
 *   bun run scripts/vertraege-objekt-anlegen.ts           anlegen bzw. ergänzen
 *
 * Schreibt nur sek_bezuege (art = 'vertrag'): ungekürzte Merkmale ergänzen, Objekt als Oberbezug. Nie löschen.
 * Vorher Dump (scripts/cc-pre-backup.sh). Rückweg: siehe Report report-umsetzung-objekt-leistungsort-*.
 * Ausgabe kürzt die Nummern (C5-Stil).
 */
import { sicherungFuerSchalter } from '../src/shared/sicherung.js';
sicherungFuerSchalter({ ausserMit: ['--probe'] }); // C2: Schreiben nur mit geprüfter Sicherung (cc-pre-backup.sh), Owner 16.12.2026
import fs from 'node:fs';

function ladeEnv(): void {
  try {
    for (const zeile of fs.readFileSync(`${process.env.HOME}/.config/openclaw/env`, 'utf-8').split('\n')) {
      const m = zeile.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim();
    }
  } catch { /* Dienste setzen die Umgebung selbst */ }
}

async function main(): Promise<number> {
  ladeEnv();
  const probe = process.argv.includes('--probe');
  const { query, closePool } = await import('../src/shared/db/index.js');
  const { vertraegeAnlegen } = await import('../src/modules/sekretariat/vertrag-objekt.js');
  try {
    for (const z of await vertraegeAnlegen(query as any, probe)) console.log(z);
  } finally { await closePool(); }
  return 0;
}

main().then((c) => process.exit(c), (e) => { console.error(String(e?.message ?? e)); process.exit(1); });
