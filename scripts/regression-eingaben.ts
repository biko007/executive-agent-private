#!/usr/bin/env bun
/**
 * regression-eingaben — Eingabe (Titel, Absender, Mailtext, Anhangtext) aller Regressionsfälle sichern, solange das Original
 * noch erreichbar ist (Owner 25.12.2026, Auftrag sekretariat-zwillinge-zusammenfuehren-ursache, Teil 3). Liest nur.
 * Ist das Original weg, nimmt es den Text aus der Zwillingssuche (zwillingssuche/texte, gelesen 24.12.2026), falls vorhanden.
 * Nacheinander, nie parallel (Yahoo-IMAP verträgt keinen Parallelzugriff).
 *
 *   bun run scripts/regression-eingaben.ts [--neu]   # --neu: auch schon gesicherte Fälle neu lesen
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ladeStand } from '../src/modules/sekretariat/speicher.js';
import { originalAnsicht, pdfAnhaengeText } from '../src/modules/sekretariat/original.js';
import { KI_TEXT_MAX } from '../src/modules/sekretariat/ki.js';
import { ladeFaelle, ladeEingabe, speichereEingabe, ORIGINAL_WEG } from '../src/modules/sekretariat/regression.js';

const ZUSTAND = path.join(os.homedir(), '.openclaw', 'workspace', 'artifacts', 'personal', 'sekretariat');
const TEXTE = path.join(ZUSTAND, 'zwillingssuche', 'texte');

async function main() {
  const neu = process.argv.includes('--neu');
  const s: any = await ladeStand(ZUSTAND);
  const faelle = ladeFaelle();
  const z = { faelle: faelle.length, vorhanden: 0, original: 0, zwillingssuche: 0, fehlt: [] as string[] };
  for (const f of faelle) {
    if (!neu && ladeEingabe(f.kennung)) { z.vorhanden++; continue; }
    const st = s.elemente[f.kennung];
    if (!st || st.typ !== 'mail') { z.fehlt.push(`${f.kennung}: ${!st ? 'Element fehlt' : 'kein Mail-Fall'}`); continue; }
    try {
      const ans: any = await originalAnsicht(st);
      const pdf = ans.anhaenge.some((a: any) => /\.pdf$/i.test(a.name)) ? await pdfAnhaengeText(st, { maxDateien: 20, seiten: 40 }).catch(() => '') : '';
      speichereEingabe({ kennung: f.kennung, titel: ans.titel ?? st.titel, von: ans.von ?? st.von ?? null, datum: st.datum ?? null,
        text: `${String(ans.text ?? '')}${pdf ? `\n\n${pdf}` : ''}`.slice(0, KI_TEXT_MAX), anhaenge: ans.anhaenge.map((a: any) => a.name), gelesen: new Date().toISOString(), herkunft: 'original' });
      z.original++;
    } catch (x: any) {
      const g = String(x?.message ?? x).slice(0, 100);
      let t: any = null;
      try { t = JSON.parse(fs.readFileSync(path.join(TEXTE, `${f.kennung.replace(/[^a-zA-Z0-9-]/g, '_')}.json`), 'utf-8')); } catch { /* keiner */ }
      if (t?.text) {
        speichereEingabe({ kennung: f.kennung, titel: t.titel ?? st.titel, von: t.von ?? st.von ?? null, datum: st.datum ?? null, text: String(t.text).slice(0, KI_TEXT_MAX),
          anhaenge: [], gelesen: new Date().toISOString(), herkunft: 'zwillingssuche' });
        z.zwillingssuche++;
      } else z.fehlt.push(`${f.kennung}${typeof f.soll.relevant === 'boolean' ? ' (Pflicht)' : ''}: ${ORIGINAL_WEG.test(g) ? 'Original nicht mehr im Postfach' : g}`);
    }
  }
  console.log(JSON.stringify(z, null, 1));
}
if (import.meta.main) main().then(() => process.exit(0), (x) => { console.error(x); process.exit(1); });
