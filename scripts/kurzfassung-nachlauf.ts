/**
 * Kurzfassung für bestehende Vorgänge nachtragen (Owner 09.12.2026, Starlink abc-raum:
 * „so kompakt wie möglich … Details ja, aber die richtigen“).
 *
 * Neue Vorgänge bekommen die Kurzfassung aus der Bewertung (schema.ts). Dieses Skript trägt sie
 * einmal für offene, wartende, freigegebene und ruhende Vorgänge ohne Kurzfassung nach: aus Titel,
 * Art und „Nächstem Schritt“, 20 Vorgänge je KI-Aufruf. Es ändert nur das Feld `kurzfassung`.
 *
 *   bun scripts/kurzfassung-nachlauf.ts                                   Trockenlauf, zeigt die Texte
 *   bun scripts/kurzfassung-nachlauf.ts --ausfuehren --freigabe-liegt-vor schreibt (C2: Dump vorher)
 *
 * Rückweg: `UPDATE sek_vorgaenge SET daten = daten - 'kurzfassung'` — das Dashboard zeigt dann
 * wieder den nächsten Schritt.
 */
import { sicherungFuerSchalter } from '../src/shared/sicherung.js';
sicherungFuerSchalter(); // C2: Schreiben nur mit geprüfter Sicherung (cc-pre-backup.sh), Owner 16.12.2026
import path from 'node:path';
import os from 'node:os';
import { anthropicClient } from '../src/modules/sekretariat/ki.js';
import { jsonAus } from '../src/modules/sekretariat/belegautomatik.js';
import { KURZFASSUNG_REGEL, kurzfassungKuerzen } from '../src/modules/sekretariat/schema.js';
import { aendereVorgang, schreibeAbbild } from '../src/modules/sekretariat/speicher.js';
import { query, closePool } from '../src/shared/db/index.js';

const trocken = !process.argv.includes('--ausfuehren');
if (!trocken && !process.argv.includes('--freigabe-liegt-vor')) {
  console.error('--ausfuehren nur mit --freigabe-liegt-vor (Owner-Auftrag und frischer Dump, C2).');
  process.exit(2);
}
const zustand = path.join(os.homedir(), '.openclaw', 'workspace', 'artifacts', 'personal', 'sekretariat');
const ART: Record<string, string> = { a: 'Beleg ablegen/buchen', b: 'Fakten eintragen', c: 'Antwortentwurf', d: 'Frist/Termin anlegen', e: 'Reklamation/Widerspruch', f: 'zur Kenntnis' };

export const SYSTEM = `Du schreibst für einen vielbeschäftigten Unternehmer je Vorgang eine Kurzfassung.
Regel: ${KURZFASSUNG_REGEL}
Beginne mit der Handlung passend zur Art (z. B. „Beleg buchen:“, „Frist 26.12.:“, „Antwort entwerfen:“, „Zur Kenntnis:“).
Beträge deutsch (50,00 €), Daten als TT.MM. bzw. TT.MM.JJJJ. Nichts erfinden, was nicht im Text steht.
Antworte nur mit JSON: {"<kennung>": "<kurzfassung>", …}`;

const ki = process.env.ANTHROPIC_API_KEY ? anthropicClient(process.env.ANTHROPIC_API_KEY) : null;
if (!ki) { console.error('ANTHROPIC_API_KEY fehlt'); process.exit(2); }

try {
  const { rows } = await query<{ id: string; daten: any }>(
    `SELECT id, daten FROM sek_vorgaenge WHERE status IN ('offen','wartet','freigegeben','ruhend')
       AND coalesce(daten->>'kurzfassung','') = '' ORDER BY id`);
  console.error(`${rows.length} Vorgänge ohne Kurzfassung${trocken ? ' (Trockenlauf)' : ''}`);
  let ein = 0, aus = 0, geschrieben = 0;
  for (let i = 0; i < rows.length; i += 20) {
    const teil = rows.slice(i, i + 20);
    const nutzer = JSON.stringify(teil.map(({ daten: v }) => ({
      kennung: v.kennung, art: ART[v.vorschlag] ?? v.vorschlag, objekt: v.objekt ?? v.mandant ?? null,
      titel: v.titel, naechsterSchritt: String(v.naechsterSchritt ?? '').slice(0, 1500),
    })), null, 1);
    const r = await ki(SYSTEM, nutzer);
    ein += r.tokensEin; aus += r.tokensAus;
    let karte: Record<string, unknown> = {};
    try { karte = JSON.parse(jsonAus(r.text)); } catch { console.error(`Block ${i / 20 + 1}: Antwort kein JSON, übersprungen`); continue; }
    for (const { id, daten: v } of teil) {
      const k = kurzfassungKuerzen(String(karte[id] ?? ''));
      if (!k) { console.error(`${id}: keine Kurzfassung`); continue; }
      console.log(`${v.kurz ?? id}\t${k}`);
      if (trocken) continue;
      /* Nur das Feld; `aktualisiert` bleibt, sonst zählte die Wartezeit neu. */
      await aendereVorgang(zustand, id, (x) => { x.kurzfassung = k; }, { abbild: false, akteur: 'skript', quelle: 'kurzfassung-nachlauf' });
      geschrieben++;
    }
  }
  if (!trocken && geschrieben) await schreibeAbbild(zustand);
  const usd = (ein * 3 + aus * 15) / 1e6;
  console.error(`${trocken ? 'Trockenlauf' : `${geschrieben} geschrieben`} · KI ${ein} ein / ${aus} aus ≈ ${usd.toFixed(2)} $`);
} finally {
  await closePool();
}
