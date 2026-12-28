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
 *          … --schreiben --stapel 5,6,8                                 (nur diese KI-Stapel wiederholen)
 *          … --schreiben --einzeln --nur-ohne                           (je Vorgang ein Aufruf, nur Vorgänge ohne Bezug)
 * Rückweg: DELETE FROM sek_vorgang_bezuege; DELETE FROM sek_bezuege;
 *          UPDATE sek_vorgaenge SET daten = daten - 'abschluss' WHERE daten->'abschluss'->>'quelle' = 'ki';
 *          (Ereignisse „vermerk“ bleiben im nur anhängbaren Verlauf stehen.)
 */
import os from 'node:os';
import path from 'node:path';
import { query, closePool } from '../src/shared/db/index.js';
import { anthropicClient, kostenUsd } from '../src/modules/sekretariat/ki.js';
import { stammAbgleich, bezuegeAbgleichen, ladeBezuege, ladeMieter, ladeVertragsKontext, vorschlaegeEintragen, vorgangText, type BezugVorschlag } from '../src/modules/sekretariat/bezug.js';
import { erzeugeAbschluesse, offeneAbschluesse } from '../src/modules/sekretariat/abschluss.js';
import { pruefeBewertung } from '../src/modules/sekretariat/schema.js';
import type { ElementStand, Vorgang } from '../src/modules/sekretariat/lauf.js';

const schreiben = process.argv.includes('--schreiben');
const ohneKi = process.argv.includes('--ohne-ki');
const ZUSTAND = path.join(os.homedir(), '.openclaw', 'workspace', 'artifacts', 'personal', 'sekretariat');
/* --einzeln: ein Vorgang je Aufruf. In Stapeln zu zehn verwechselte die KI Einträge der Bezugsliste
   (Befund 03.12.2026); einzeln kostet es etwas mehr, ordnet aber treffsicherer zu.
   --nur-ohne: nur Vorgänge ohne Bezug außer Objekt/Firma (Owner 03.12.2026: „relativ wenig Bezüge“). */
const JE_AUFRUF = process.argv.includes('--einzeln') ? 1 : 10;
const nurOhne = process.argv.includes('--nur-ohne');
/* Nur bestimmte Stapel wiederholen (1-basiert), z. B. nach Lesefehlern: --stapel 5,6,8 */
const nurStapel = (() => { const i = process.argv.indexOf('--stapel'); return i > 0 ? new Set(process.argv[i + 1].split(',').map(Number)) : null; })();

/**
 * Antwort der KI lesen: Manchmal kommt sie in Markdown-Codeblöcken, auch in mehreren —
 * dann jeden Block einzeln lesen und zusammenführen.
 */
export function leseAntwort(text: string): Record<string, unknown> {
  const bloecke = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]);
  const kandidaten = bloecke.length ? bloecke : [text];
  const raus: Record<string, unknown> = {};
  for (const k of kandidaten) {
    const roh = k.slice(k.indexOf('{'), k.lastIndexOf('}') + 1);
    if (roh) Object.assign(raus, JSON.parse(roh));
  }
  return raus;
}

const SYSTEM = [
  'Du ordnest Vorgänge aus der Akte von Jürgen Bickel (Owner) ihren Bezügen zu: alles, woran ein Vorgang hängt,',
  'außer dem Objekt und der Absenderfirma (die sind schon zugeordnet). Arten: einheit (Wohnung/Gewerbe eines Objekts, z. B. „MG24 W1“),',
  'fahrzeug, vertrag (Anbieter + Gegenstand, merkmal = Vertrags-/Kunden-/Policennummer), person (keine Mieter — dann einheit),',
  'thema (wiederkehrender Zusammenhang, z. B. „Steuererklärung 2025“, „Heizungstausch S28“, „DFB-Pokalfinale 2027“).',
  'Verträge immer nennen, wenn Anbieter und Gegenstand erkennbar sind (Telekom/Kabel, Strom/Gas/Wasser, Versicherung, Abo, Wartung,',
  'Miete/Pacht, Darlehen, Leasing) — mit Kunden-/Vertragsnummer als merkmal, wenn sie in Titel oder Nummern steht.',
  'Themen nennen, wenn ein Zusammenhang über mehrere Vorgänge trägt (gleiches Projekt, gleiche Abrechnungsperiode, gleiche Anschaffung).',
  'Bekannte Bezüge mit genau ihrem Titel aus der Liste. Nichts erfinden, was nicht in Titeln/Nummern steht. Höchstens 5 je Vorgang.',
  'Antworte NUR mit JSON: {"v-xxxxxxxx": [{"art": "…", "titel": "…", "merkmal": "… | null"}], …}',
].join('\n');

async function main() {
  const { rows: vs } = await query<{ daten: Vorgang }>(nurOhne
    ? `SELECT v.daten FROM sek_vorgaenge v WHERE NOT EXISTS (SELECT 1 FROM sek_vorgang_bezuege vb JOIN sek_bezuege b ON b.id = vb.bezug
         WHERE vb.vorgang = v.id AND vb.entfernt_at IS NULL AND b.art NOT IN ('objekt','firma')) ORDER BY v.erstellt_at`
    : 'SELECT daten FROM sek_vorgaenge ORDER BY erstellt_at');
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
  const vk = await ladeVertragsKontext(bekannt);
  const mieter = await ladeMieter();
  const ids = [...new Set(vs.flatMap((r) => r.daten.elemente ?? []))];
  const { rows: el } = await query<{ daten: ElementStand }>('SELECT daten FROM sek_elemente WHERE id = ANY($1::text[])', [ids]);
  const elemente = new Map(el.map((r) => [r.daten.kennung, r.daten]));
  let zuordnungen = 0, neu = 0, kosten = 0, fehler = 0;
  for (let i = 0; i < vs.length; i += JE_AUFRUF) {
    if (nurStapel && !nurStapel.has(i / JE_AUFRUF + 1)) continue;
    const stapel = vs.slice(i, i + JE_AUFRUF).map((r) => r.daten);
    const liste = bekannt.filter((b) => b.art !== 'objekt' && b.art !== 'firma').map((b) => `- ${b.art}: ${b.titel}${b.merkmale.length ? ` [${b.merkmale.join(', ')}]` : ''}`);
    const nutzer = [
      '## Bekannte Bezüge', ...(liste.length ? liste : ['- noch keine']), '', '## Vorgänge',
      ...stapel.map((v) => {
        const els = (v.elemente ?? []).map((k) => elemente.get(k)).filter((e): e is ElementStand => !!e).slice(-8);
        const nummern = [...new Set(els.flatMap((e) => e.bewertung?.fakten?.nummern ?? []))].slice(0, 8);
        return [`### ${v.kennung} · ${v.kurz ?? ''} · ${v.titel} · Objekt ${v.objekt ?? '–'}`,
          ...els.map((e) => `- ${e.datum.slice(0, 10)} ${e.titel}${JE_AUFRUF === 1 && e.bewertung?.naechsterSchritt
            ? ` — ${String(e.bewertung.naechsterSchritt).replace(/\s+/g, ' ').slice(0, 240)}` : ''}`), nummern.length ? `- Nummern: ${nummern.join(', ')}` : ''].filter(Boolean).join('\n');
      }),
    ].join('\n');
    try {
      const a = await ki(SYSTEM, nutzer);
      kosten += kostenUsd(a.tokensEin, a.tokensAus, a.cacheLesen, a.cacheSchreiben);
      const roh = leseAntwort(a.text) as Record<string, any>;
      for (const v of stapel) {
        /* Gleiche Prüfung wie im Stundenlauf (schema.ts), über eine Hülle. */
        const p = pruefeBewertung({ relevant: false, begruendung: 'x', art: 'sonstiges', vorschlag: 'f', bezuege: roh[v.kennung] ?? [] });
        const vorschlaege = (p.ok ? p.wert.bezuege ?? [] : []) as BezugVorschlag[];
        const r = await vorschlaegeEintragen(v.kennung, vorschlaege, 'nachzug', bekannt, mieter,
          vorgangText(v, (v.elemente ?? []).map((k) => elemente.get(k)).filter((e): e is ElementStand => !!e)), vk);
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
