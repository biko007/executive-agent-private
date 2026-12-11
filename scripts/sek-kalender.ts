/**
 * sek-kalender — Frist/Termin eines Vorgangs zusätzlich im M365-Kalender juergen.bickel@ (Owner 11.12.2026 10:42).
 *
 * Nur für Aufträge, deren Freigabe das Häkchen „auch im M365-Kalender“ trägt (auftrag.ts kalenderZeilen).
 * Sicherung: Das Datum muss eine offene, angelegte Frist des Vorgangs sein — keine freien Einträge.
 * Genau ein Eintrag je Vorgang und Datum (Marker bikosoc:sek:<vorgang>:<datum>).
 *
 *   bun run scripts/sek-kalender.ts --vorgang v-… --datum JJJJ-MM-TT [--uhrzeit HH:MM] [--termin] [--probe]
 */
import { query } from '../src/shared/db/index.js';
import { kalenderNachtragen, standardUmgebung } from '../src/modules/sekretariat/akte.js';
import { kalenderNutzlast } from '../src/modules/sekretariat/kalender.js';

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
const kennung = String(arg('vorgang') ?? '');
const datum = String(arg('datum') ?? '');
const uhrzeit = arg('uhrzeit') ?? null;
const probe = process.argv.includes('--probe');
const art = process.argv.includes('--termin') ? 'Termin' as const : 'Frist' as const;

if (!/^v-[0-9a-f]{6,}$/.test(kennung) || !/^\d{4}-\d{2}-\d{2}$/.test(datum)) {
  console.error('Aufruf: --vorgang v-… --datum JJJJ-MM-TT [--uhrzeit HH:MM] [--termin] [--probe]');
  process.exit(2);
}
const { rows } = await query<{ daten: any }>('SELECT daten FROM sek_vorgaenge WHERE id = $1', [kennung]);
const v = rows[0]?.daten;
if (!v) { console.error(`Vorgang ${kennung} unbekannt`); process.exit(2); }
const frist = [...(v.fristen ?? [])].reverse().find((f: any) => f?.termin === datum && !f.erledigt);
if (!frist) { console.error(`Keine offene Frist am ${datum} im Vorgang — erst die Frist anlegen (sekretariat-korrektur.ts)`); process.exit(3); }
const text = `${frist.was || v.naechsterSchritt}`;
if (probe) {
  console.log(JSON.stringify(kalenderNutzlast({ kennung, kurz: v.kurz ?? null, titel: v.titel, text, datum, uhrzeit, art }), null, 1));
  process.exit(0);
}
const r = await kalenderNachtragen(v, { datum, text, art, uhrzeit }, 'cc', standardUmgebung());
console.log(JSON.stringify(r));
process.exit(r.ok ? 0 : 1);
