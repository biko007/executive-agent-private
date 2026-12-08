/**
 * gmx-erstlauf-liste — nach dem ersten Abruf des GMX-Postfachs der Eltern (Owner-Auftrag 08.12.2026):
 * Liste der erkannten Vorgänge (Betreff-Kurzform, Absender, Datum) als Report nach ~/bikosoc-spec/.
 * Nur lesend; löst keine Freigabe aus. Gesundheitspost erscheint nur als Anzahl (C5), IBAN maskiert.
 *
 *   bun run scripts/gmx-erstlauf-liste.ts
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { query, closePool } from '../src/shared/db/index.js';
import { maskiere } from '../src/modules/mail-register/relevanz.js';
import { ohneZugangsdaten } from '../src/modules/sekretariat/index.js';

const kurzText = (t: string, n: number) => { const s = ohneZugangsdaten(maskiere(String(t ?? ''))).replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const zelle = (t: string) => t.replace(/\|/g, '/');
const tag = (iso: string) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '–');

try {
  const { rows } = await query<{ id: string; vorgang: string | null; status: string; datum: string; titel: string; von: string; vorfilter: string | null; begruendung: string | null; vtitel: string | null; vkurz: string | null; vstatus: string | null }>(
    `SELECT e.id, e.vorgang, e.status, e.datum, e.daten->>'titel' AS titel, e.daten->>'von' AS von, e.daten->>'vorfilter' AS vorfilter,
            e.daten->>'begruendung' AS begruendung, v.daten->>'titel' AS vtitel, v.kurz AS vkurz, v.status AS vstatus
       FROM sek_elemente e LEFT JOIN sek_vorgaenge v ON v.id = e.vorgang
      WHERE e.daten->>'quelle' = 'gmx' ORDER BY e.datum DESC`);
  const zuVorgang = rows.filter((r) => r.vorgang);
  const netz = rows.filter((r) => r.status === 'netz');
  const wartet = rows.filter((r) => ['erfasst', 'wartet'].includes(r.status));
  const abgelegt = rows.filter((r) => r.status === 'abgelegt');
  const gesundheit = abgelegt.filter((r) => r.vorfilter === 'Gesundheit').length;
  const jeGrund = new Map<string, number>();
  for (const r of abgelegt) jeGrund.set(r.vorfilter ?? 'KI: nicht relevant', (jeGrund.get(r.vorfilter ?? 'KI: nicht relevant') ?? 0) + 1);
  const vorgaenge = new Map<string, { titel: string; kurz: string; status: string; mails: typeof rows }>();
  for (const r of zuVorgang) {
    const v = vorgaenge.get(r.vorgang!) ?? { titel: r.vtitel ?? '', kurz: r.vkurz ?? r.vorgang!, status: r.vstatus ?? '', mails: [] };
    v.mails.push(r); vorgaenge.set(r.vorgang!, v);
  }
  const jetzt = new Date();
  const stempel = `${jetzt.toISOString().slice(0, 10).replace(/-/g, '')}-${jetzt.toISOString().slice(11, 16).replace(':', '')}`;
  const zeilen = [
    '---',
    'titel: GMX Eltern – erkannte Vorgänge aus dem Erstlauf',
    `status: ${wartet.length ? 'hinweis' : 'ok'}`,
    'aufgabe: Erstlauf GMX-Postfach der Eltern (90 Tage), Liste der erkannten Vorgänge',
    `ergebnis: [ "${rows.length} Mails gelesen, ${vorgaenge.size} Vorgänge der Familie", "${netz.length} Einzelmeldungen aus dem zweiten Netz", "${wartet.length ? `${wartet.length} Mails warten auf den nächsten Stundenlauf (Deckel)` : 'alle Mails bewertet'}" ]`,
    'aktion: keine', 'tests: n/a', 'rote_zone: nein', 'dauer_min: 1', '---',
    'AUTO · Datenklassifizierung: privat', '',
    `durchsuchte Quellen: GMX-Postfach der Eltern (IMAP nur lesend, alle Ordner, Spam/Papierkorb nur zweites Netz), Stand ${jetzt.toISOString().slice(0, 16).replace('T', ' ')} UTC`, '',
    '# GMX Eltern – erkannte Vorgänge aus dem Erstlauf', '',
    'Keine Freigabe ausgelöst. Die Vorgänge stehen im Reiter Familie und im Sekretariat.', '',
    '## Vorgänge', '',
    ...(vorgaenge.size ? ['| Vorgang | Status | Betreff (Kurzform) | Absender | Datum |', '|---|---|---|---|---|',
      ...[...vorgaenge.values()].flatMap((v) => v.mails.map((m, i) => `| ${i ? '' : zelle(v.kurz)} | ${i ? '' : v.status} | ${zelle(kurzText(m.titel, 60))} | ${zelle(kurzText(m.von, 40))} | ${tag(m.datum)} |`))]
      : ['Noch keine (siehe „wartet“ unten).']),
    '', '## Zweites Netz (ohne Vorgang, immer gemeldet)', '',
    ...(netz.length ? ['| Betreff (Kurzform) | Absender | Datum | Grund |', '|---|---|---|---|',
      ...netz.map((m) => `| ${zelle(kurzText(m.titel, 60))} | ${zelle(kurzText(m.von, 40))} | ${tag(m.datum)} | ${zelle(kurzText(m.begruendung ?? '', 80))} |`)] : ['keine']),
    '', '## Nicht relevant (nur Anzahl)', '',
    ...[...jeGrund.entries()].map(([g, n]) => `- ${g}: ${n}`),
    gesundheit ? '- Gesundheitspost wurde nicht an die KI gegeben und wird hier nicht aufgeführt.' : '',
    wartet.length ? `\n${wartet.length} Mails warten noch (Deckel 60 KI-Aufrufe je Stunde); sie werden in den nächsten Stundenläufen bewertet.` : '',
    '', 'Push: n/a', '', 'Rote Zone berührt: nein', '', 'Rückweg: entfällt (nur Liste).', '', '## Owner-Aktion', '', 'Owner-Aktion: keine.', '',
  ];
  const ziel = path.join(os.homedir(), 'bikosoc-spec', `report-gmx-eltern-erstlauf-${stempel}.md`);
  fs.writeFileSync(ziel, zeilen.filter((z) => z !== null).join('\n'), 'utf-8');
  console.log(`Liste geschrieben: ${ziel}`);
} finally {
  await closePool();
}
