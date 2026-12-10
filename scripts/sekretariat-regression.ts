#!/usr/bin/env bun
/**
 * sekretariat-regression — Regressionslauf über Owner-Korrekturen (Owner-Freigabe 10.12.2026, Punkt 7).
 *
 *   bun run scripts/sekretariat-regression.ts --nachziehen        # nur Fälle ergänzen (keine KI, keine Kosten)
 *   bun run scripts/sekretariat-regression.ts [--max-usd 6]       # nachziehen + Lauf mit aktuellem Modell und Prompt
 *   Erstbefüllung: --modelltest <ergebnis.json> (61-Mail-Satz vom 09.12.2026)
 *
 * Nur lesend gegenüber Akte, Postfächern und Datenbank. Schreibt Fälle, Laufzeile (laeufe.jsonl) und einen Report.
 * Eingabe je Fall wie im Stundenlauf: Original neu gelesen (Mailtext + PDF-Anhänge), Kontext mit offenen Vorgängen
 * und Owner-Korrekturen, Nummern-Kandidaten. Gesundheitspost wird übersprungen (nie ans Modell).
 * Das Gate (`regression-gate.test.ts`) verlangt einen Lauf je KI-Stand, bevor deploy.sh grün wird.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ladeStand } from '../src/modules/sekretariat/speicher.js';
import { originalAnsicht, pdfAnhaengeText } from '../src/modules/sekretariat/original.js';
import { anthropicClient, bewerteMitKi, ladeKorrekturen, korrekturZeilen, vorgangsListe } from '../src/modules/sekretariat/index.js';
import { SEK_MODELL } from '../src/modules/sekretariat/ki.js';
import { kandidatenNachNummer } from '../src/modules/sekretariat/nummern.js';
import { ladeKontext } from '../src/modules/sekretariat/kontext.js';
import { ladeRegeln } from '../src/modules/mail-register/relevanz.js';
import { regelnMitEigenenAdressen } from '../src/modules/neuheiten/mail-lauf.js';
import { gesundheitImText } from '../src/modules/sekretariat/element.js';
import { query, closePool } from '../src/shared/db/index.js';
import {
  REGRESSION_ABLAGE, ladeFaelle, speichereFaelle, ausModelltest, faelleAusKorrekturen, pruefeAntwort, kiStand, haengeLauf, gate, ladeLaeufe,
  type Fall, type Herkunft,
} from '../src/modules/sekretariat/regression.js';

const arg = (n: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const env = (k: string) => process.env[k] ?? '';
const PERSONAL = path.join(os.homedir(), '.openclaw/workspace/artifacts/personal');
const Z = path.join(PERSONAL, 'sekretariat');
const MAX_USD = Number(arg('--max-usd') ?? 6);
/* Preise Sonnet 5.5 je Mio. Tokens: Eingabe, Cache lesen, Cache schreiben, Ausgabe (wie ki.ts). */
const PREIS = [2, 0.1, 2.5, 10];

async function nachziehen(s: any): Promise<Fall[]> {
  const faelle = ladeFaelle();
  const zeit = new Date().toISOString();
  if (arg('--modelltest')) {
    const neu = ausModelltest(JSON.parse(fs.readFileSync(arg('--modelltest')!, 'utf-8')), s, zeit).filter((f) => !faelle.some((x) => x.kennung === f.kennung));
    faelle.push(...neu);
    console.error(`61-Satz: ${neu.length} Fälle übernommen`);
  }
  /* Dashboard-Korrekturen (Owner) und Chat/cc-Korrekturen seit Beginn des Satzes. */
  const { rows } = await query<{ vorgang: string; zeit: Date; text: string | null }>(
    `SELECT vorgang, max(zeit) AS zeit, max(text) AS text FROM sek_ereignisse
      WHERE akteur LIKE 'dashboard:%' AND art IN ('bezug','korrektur','statuswechsel') AND zeit >= '2026-11-18' GROUP BY vorgang`);
  const korr: { vorgang: string; herkunft: Herkunft; zeit: string; text: string }[] =
    rows.map((r) => ({ vorgang: r.vorgang, herkunft: 'dashboard', zeit: new Date(r.zeit).toISOString(), text: r.text ?? '' }));
  for (const k of ladeKorrekturen(Z) as any[]) {
    const v = k?.aenderung?.vorgang;
    if (v && (k.aenderung.objekt !== undefined || k.aenderung.element || k.aenderung.kurz || k.aenderung.titel || k.art === 'zuordnung')) {
      korr.push({ vorgang: v, herkunft: k.quelle === 'owner' ? 'chat' : 'cc', zeit: k.zeit ?? zeit, text: k.befund ?? '' });
    }
  }
  const neu = faelleAusKorrekturen(korr, s, new Set(faelle.map((f) => f.kennung)));
  faelle.push(...neu);
  speichereFaelle(faelle);
  console.error(`Fälle: ${faelle.length} (neu aus Korrekturen: ${neu.length})`);
  return faelle;
}

async function main() {
  const s = await ladeStand(Z);
  const faelle = await nachziehen(s);
  if (process.argv.includes('--nachziehen')) return;

  const regeln = regelnMitEigenenAdressen(ladeRegeln(path.join(PERSONAL, 'mail-register/relevanz.json')).regeln, env);
  const basis = await ladeKontext((q: string, p: any) => query(q, p as any[]), regeln, []);
  const { vorgaenge: _v, ...ohne } = basis as any;
  ohne.vorgaben = [...ohne.vorgaben, ...korrekturZeilen(ladeKorrekturen(Z))];
  const kontext = { ...ohne, vorgaenge: vorgangsListe(s, new Date()) };
  const ki = anthropicClient(env('ANTHROPIC_API_KEY'), SEK_MODELL, 8000);
  const stand = kiStand(path.join(import.meta.dir, '../src/modules/sekretariat'));

  let kosten = 0, objektOk = 0, vorgangOk = 0, bewertet = 0, fehler = 0;
  const abweichungen: string[] = [];
  let n = 0;
  async function eine(f: Fall) {
    const st = s.elemente[f.kennung];
    if (!st || st.typ !== 'mail') { fehler++; return; }
    let ans;
    try { ans = await originalAnsicht(st as any); } catch { fehler++; return; }
    const pdf = ans.anhaenge.some((a: any) => /\.pdf$/i.test(a.name)) ? await pdfAnhaengeText(st as any).catch(() => '') : '';
    const e: any = { typ: 'mail', kennung: st.kennung, quelle: st.quelle, datum: st.datum, titel: ans.titel ?? st.titel, von: ans.von ?? st.von,
      text: `${String(ans.text ?? '').slice(0, 3000)}${pdf ? `\n\n${pdf}` : ''}`, anhaenge: ans.anhaenge.map((a: any) => a.name), messageId: st.messageId, threadIds: st.threadIds };
    if (gesundheitImText(e)) return;
    try {
      const a: any = await bewerteMitKi(e, kontext as any, ki, kandidatenNachNummer(e, s.vorgaenge as any, s.elemente as any));
      const normal = Math.max(0, a.tokensEin - (a.cacheLesen ?? 0) - (a.cacheSchreiben ?? 0));
      kosten += (normal * PREIS[0] + (a.cacheLesen ?? 0) * PREIS[1] + (a.cacheSchreiben ?? 0) * PREIS[2] + a.tokensAus * PREIS[3]) / 1e6;
      if (!a.bewertung) { fehler++; return; }
      const p = pruefeAntwort(f, { objekt: a.bewertung.objekt ?? null, bestehend: a.bewertung.vorgang?.bestehend ?? null });
      bewertet++;
      if (p.objektOk) objektOk++;
      if (p.vorgangOk) vorgangOk++;
      if (!p.objektOk || !p.vorgangOk) abweichungen.push(`${f.kennung} (${f.herkunft}): ${!p.objektOk ? `Objekt ${a.bewertung.objekt ?? '–'} statt ${f.soll.objekt ?? '–'}` : ''}${!p.objektOk && !p.vorgangOk ? ', ' : ''}${!p.vorgangOk ? `Vorgang ${a.bewertung.vorgang?.bestehend ?? 'neu'} statt ${f.soll.vorgang}` : ''}`);
    } catch { fehler++; }
  }
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (n < faelle.length) {
      if (kosten > MAX_USD) { console.error(`Kostendeckel ${MAX_USD} $ erreicht – Abbruch`); return; }
      await eine(faelle[n++]);
    }
  }));
  const lauf = { zeit: new Date().toISOString(), stand, modell: SEK_MODELL, faelle: faelle.length, bewertet, objektOk, vorgangOk, kostenUsd: Math.round(kosten * 100) / 100, fehler };
  /* Abgebrochener Lauf zählt nicht als Lauf für das Gate. */
  if (n >= faelle.length && kosten <= MAX_USD) haengeLauf(lauf);
  const g = gate(ladeLaeufe(), stand);
  const name = `report-sekretariat-regression-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '').replace(/^(\d{8})(\d{4})$/, '$1-$2')}.md`;
  fs.writeFileSync(path.join(os.homedir(), 'bikosoc-spec', name), [
    '---', `titel: Sekretariat-Regressionslauf ${g.ok ? 'bestanden' : 'NICHT bestanden'}`, `status: ${g.ok ? 'ok' : 'fehler'}`,
    'aufgabe: Regressionslauf über Owner-Korrekturen und 61-Mail-Satz (Punkt 7)',
    `ergebnis: [ "Objekt ${objektOk}/${bewertet}, Vorgang ${vorgangOk}/${bewertet}", "${faelle.length} Fälle, ${fehler} nicht prüfbar, ${lauf.kostenUsd} $", "KI-Stand ${stand}, Modell ${SEK_MODELL}" ]`,
    'aktion: keine', `tests: ${g.ok ? 'ok' : 'fehler'}`, 'rote_zone: nein', 'dauer_min: 6', '---',
    '# Sekretariat-Regressionslauf', '', `AUTO · Datenklassifizierung: intern · Fälle in \`${REGRESSION_ABLAGE}\``, '', `Gate: ${g.grund}`, '',
    '## Abweichungen', '', ...(abweichungen.length ? abweichungen.map((x) => `- ${x}`) : ['- keine']), '',
    'Push: entfällt (kein Code)', 'Rote Zone berührt: nein', 'Rückweg: entfällt (nur lesend; Laufzeile in laeufe.jsonl)', '',
  ].join('\n'));
  console.log(JSON.stringify({ ...lauf, gate: g }));
}

try { await main(); } finally { await closePool(); }
