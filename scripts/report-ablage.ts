/**
 * scripts/report-ablage — Trockenlauf der Report-Ablage (nur Auswahl listen).
 *
 * Der scharfe Lauf laeuft ausschliesslich planmaessig um 03:00 Europe/Berlin
 * im Gateway (index.ts, Modul src/modules/report-ablage). Dieses Skript
 * verschiebt NICHTS — es zeigt, was der naechste Lauf verschieben wuerde.
 *
 * Aufruf:
 *   bun run scripts/report-ablage.ts --trocken [--stichtag JJJJ-MM-TT] [--json <datei>]
 *
 * --stichtag rechnet so, als liefe die Ablage an diesem Tag um 03:00 Berlin —
 * damit laesst sich vorab sehen, was ein spaeterer Lauf verschieben wuerde.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dropboxZugang } from '../src/adapters/dropbox-zugang.js';
import { ablageLauf, ablageProtokoll } from '../src/modules/report-ablage/index.js';

function env(schluessel: string): string | null {
  const inhalt = readFileSync(`${process.env.HOME}/.config/openclaw/env`, 'utf-8');
  const treffer = inhalt.match(new RegExp(`^${schluessel}=(.+)$`, 'm'));
  return treffer ? treffer[1].trim() : null;
}

async function main() {
  const args = process.argv.slice(2);
  if (!args.includes('--trocken')) {
    console.error('Nur Trockenlauf: bun run scripts/report-ablage.ts --trocken [--stichtag JJJJ-MM-TT] [--json <datei>]');
    process.exit(2);
  }
  const zugang = dropboxZugang(env);
  if (!zugang) { console.error('Kein Dropbox-Zugang in ~/.config/openclaw/env'); process.exit(2); }

  const j = args.indexOf('--stichtag');
  const stichtag = j >= 0 ? args[j + 1] : null;
  if (stichtag && !/^\d{4}-\d{2}-\d{2}$/.test(stichtag)) { console.error('--stichtag JJJJ-MM-TT'); process.exit(2); }
  // 03:00 Berlin liegt im Winter bei 02:00 UTC, im Sommer bei 01:00 UTC — fuer den Kalendertag gleich.
  const jetzt = stichtag ? new Date(`${stichtag}T02:00:00Z`) : new Date();
  const erg = await ablageLauf({ adapter: zugang.adapter, trocken: true, jetzt });
  if (stichtag) console.log(`Stichtag ${stichtag}, 03:00 Berlin`);
  console.log(ablageProtokoll(erg));
  for (const k of erg.auswahl.verschieben) console.log(`  → ${k.name}  (${k.tag}, ${k.alterTage} Tage, nach ${k.quelle === 'name' ? 'Name' : 'Änderungsdatum'})`);
  for (const k of erg.auswahl.konflikte) console.log(`  ! Konflikt, bleibt: ${k.name}`);
  const i = args.indexOf('--json');
  if (i >= 0 && args[i + 1]) writeFileSync(args[i + 1], JSON.stringify(erg, null, 1));
}

main().catch((e) => { console.error(e.message); process.exit(1); });
