/**
 * Gedächtnis-Nachzug für den Bestand (Owner-Auftrag 03.12.2026 „Gedächtnis a–c bauen“).
 *
 * Einmalig für die Vorgänge, die vor den Bezügen entstanden sind:
 *   1. Stammbezüge anlegen (Objekte, Einheiten, Fahrzeuge, Kfz-Versicherungen)
 *   2. Regeln: Objektfeld, Absender-Domain, Merkmale (Kennzeichen, Nummern)
 *   3. KI: je 10 Vorgänge ein Aufruf — Verträge, Themen, Personen, Fahrzeuge
 *   4. Abschlussvermerke für alle erledigten Vorgänge ohne Vermerk
 * Nur hinzufügend; nichts wird gelöscht oder überschrieben (Owner-Texte nie).
 *
 * Aufruf:  bun run scripts/sekretariat-gedaechtnis-nachzug.ts              (Probe: zählt nur)
 *          bun run scripts/sekretariat-gedaechtnis-nachzug.ts --schreiben  (schreibt)
 *          … --schreiben --ohne-ki                                         (nur Schritte 1–2)
 * Rückweg: DELETE FROM sek_vorgang_bezuege; DELETE FROM sek_bezuege;
 *          UPDATE sek_vorgaenge SET daten = daten - 'abschluss' WHERE daten->'abschluss'->>'quelle' = 'ki';
 *          (Ereignisse „vermerk“ bleiben im nur anhängbaren Verlauf stehen.)
 */
import os from 'node:os';
import path from 'node:path';
import { query, closePool } from '../src/shared/db/index.js';
import { anthropicClient, kostenUsd } from '../src/modules/sekretariat/ki.js';
import { stammAbgleich, bezuegeAbgleichen, ladeBezuege, ladeMieter, vorschlaegeEintragen, type BezugVorschlag } from '../src/modules/sekretariat/bezug.js';
import { erzeugeAbschluesse, offeneAbschluesse } from '../src/modules/sekretariat/abschluss.js';
import { pruefeBewertung } from '../src/modules/sekretariat/schema.js';
import type { ElementStand, Vorgang } from '../src/modules/sekretariat/lauf.js';

const schreiben = process.argv.includes('--schreiben');
const ohneKi = process.argv.includes('--ohne-ki');
const ZUSTAND = path.join(os.homedir(), '.openclaw', 'workspace', 'artifacts', 'personal', 'sekretariat');
const JE_AUFRUF = 10;

const SYSTEM = [
  'Du ordnest Vorgänge aus der Akte von Jürgen Bickel (Owner) ihren Bezügen zu: alles, woran ein Vorgang hängt,',
  'außer dem Objekt und der Absenderfirma (die sind schon zugeordnet). Arten: einheit (Wohnung/Gewerbe eines Objekts, z. B. „MG24 W1“),',
  'fahrzeug, vertrag (Anbieter + Gegenstand, merkmal = Vertrags-/Kunden-/Policennummer), person (keine Mieter — dann einheit),',
  'thema (wiederkehrender Zusammenhang, z. B. „Steuererklärung 2025“, „Heizungstausch S28“, „DFB-Pokalfinale 2027“).',
  'Bekannte Bezüge mit genau ihrem Titel aus der Liste. Lieber kein Bezug als ein geratener. Höchstens 4 je Vorgang.',
  'Antworte NUR mit JSON: {"v-xxxxxxxx": [{"art": "…", "titel": "…", "merkmal": "… | null"}], …}',
].join('\n');

async function main() {
  const { rows: vs } = await query<{ daten: Vorgang }>('SELECT daten FROM sek_vorgaenge ORDER BY erstellt_at');
  const ohneVermerk = (await offeneAbschluesse(10_000)).length;
  console.log(`Vorgänge: ${vs.length} · erledigt ohne Vermerk: ${ohneVermerk} · KI-Aufrufe Bezüge: ${Math.ceil(vs.length / JE_AUFRUF)}`);
  if (!schreiben) { console.log('Probe — nichts geschrieben. Mit --schreiben ausführen.'); return; }

  const n = await stammAbgleich();
  const regel = await bezuegeAbgleichen({ quelle: 'nachzug', log: console.log });
  console.log(`1–2: ${n} Stammbezüge · Regeln: ${regel.zuordnungen} Zuordnungen, ${regel.neueBezuege} neue Bezüge (Firmen)`);
  if (ohneKi) return;

  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('ANTHROPIC_API_KEY fehlt (env laden)');
  const ki = anthropicClient(key);
  const bekannt = await ladeBezuege();
  const mieter = await ladeMieter();
  const ids = [...new Set(vs.flatMap((r) => r.daten.elemente ?? []))];
  const { rows: el } = await query<{ daten: ElementStand }>('SELECT daten FROM sek_elemente WHERE id = ANY($1::text[])', [ids]);
  const elemente = new Map(el.map((r) => [r.daten.kennung, r.daten]));
  let zuordnungen = 0, neu = 0, kosten = 0, fehler = 0;
  for (let i = 0; i < vs.length; i += JE_AUFRUF) {
    const stapel = vs.slice(i, i + JE_AUFRUF).map((r) => r.daten);
    const liste = bekannt.filter((b) => b.art !== 'objekt' && b.art !== 'firma').map((b) => `- ${b.art}: ${b.titel}${b.merkmale.length ? ` [${b.merkmale.join(', ')}]` : ''}`);
    const nutzer = [
      '## Bekannte Bezüge', ...(liste.length ? liste : ['- noch keine']), '', '## Vorgänge',
      ...stapel.map((v) => {
        const els = (v.elemente ?? []).map((k) => elemente.get(k)).filter((e): e is ElementStand => !!e).slice(-8);
        const nummern = [...new Set(els.flatMap((e) => e.bewertung?.fakten?.nummern ?? []))].slice(0, 8);
        return [`### ${v.kennung} · ${v.kurz ?? ''} · ${v.titel} · Objekt ${v.objekt ?? '–'}`,
          ...els.map((e) => `- ${e.datum.slice(0, 10)} ${e.titel}`), nummern.length ? `- Nummern: ${nummern.join(', ')}` : ''].filter(Boolean).join('\n');
      }),
    ].join('\n');
    try {
      const a = await ki(SYSTEM, nutzer);
      kosten += kostenUsd(a.tokensEin, a.tokensAus, a.cacheLesen, a.cacheSchreiben);
      const roh = JSON.parse(a.text.slice(a.text.indexOf('{'), a.text.lastIndexOf('}') + 1));
      for (const v of stapel) {
        /* Gleiche Prüfung wie im Stundenlauf (schema.ts), über eine Hülle. */
        const p = pruefeBewertung({ relevant: false, begruendung: 'x', art: 'sonstiges', vorschlag: 'f', bezuege: roh[v.kennung] ?? [] });
        const vorschlaege = (p.ok ? p.wert.bezuege ?? [] : []) as BezugVorschlag[];
        const r = await vorschlaegeEintragen(v.kennung, vorschlaege, 'nachzug', bekannt, mieter);
        zuordnungen += r.zuordnungen; neu += r.neu.length;
        for (const id of r.neu) console.log(`  neuer Bezug ${id} (${v.kurz ?? v.kennung})`);
      }
    } catch (e: any) { fehler++; console.log(`  Stapel ${i / JE_AUFRUF + 1}: ${String(e?.message ?? e).slice(0, 160)}`); }
  }
  console.log(`3: KI ${zuordnungen} Zuordnungen, ${neu} neue Bezüge, ${fehler} Fehler, ≈ ${kosten.toFixed(2)} $`);

  const ab = await erzeugeAbschluesse({ ki, zustand: ZUSTAND, grenze: 10_000, log: console.log });
  console.log(`4: ${ab.erzeugt} Abschlussvermerke, ${ab.fehler} Fehler, ≈ ${ab.kostenUsd} $`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => closePool());
