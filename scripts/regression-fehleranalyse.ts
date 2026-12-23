#!/usr/bin/env bun
/**
 * regression-fehleranalyse — Fehlerursachen und Doppelprüfung aus vorhandenen Regressionsergebnissen
 * (Auftrag ki-mac-fehleranalyse-hebel, 23.12.2026). Nur lesend, kein Modellaufruf.
 *
 *   bun run scripts/sekretariat-regression.ts --modell lokal:frei --nur-messen --alle-neu --prompt-ablage <dir>   # Prompts erzeugen
 *   bun run scripts/regression-fehleranalyse.ts --prompts <dir> [--modelle claude-opus-5-5,lokal:frei] [--paare a×b,a×c]
 *
 * Ausgabe (JSON auf stdout):
 * - je verfehltem Vorgangs- und Objektfall und Modell: Soll, Ist, ob der Soll-Vorgang im Prompt stand (Liste offener
 *   Vorgänge, Nummernabgleich, Kandidatensuche) und die automatisch bestimmte Ursache K/M/T. Die Ursache S (Soll
 *   strittig) bestimmt kein Programm; sie wird im Report von Hand vergeben;
 * - Fallbestand nach Herkunft;
 * - Doppelprüfung je Modellpaar für Relevanz, Objekt, Vorgang.
 * Der Prompt ist der heute neu erzeugte (Akte von heute); die Läufe lagen Stunden bis Tage davor.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ladeStand } from '../src/modules/sekretariat/speicher.js';
import { ladeFaelle, ladeErgebnisse, gespeichert, pruefeAntwort, kiStand, type Fall, type FallErgebnis } from '../src/modules/sekretariat/regression.js';

const arg = (n: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const Z = path.join(os.homedir(), '.openclaw/workspace/artifacts/personal/sekretariat');
const PROMPTS = arg('--prompts');
const MODELLE = (arg('--modelle') ?? 'claude-opus-5-5,lokal:frei').split(',');
const PAARE = (arg('--paare') ?? 'claude-opus-5-5×lokal:frei,claude-opus-5-5×lokal:gruendlich').split(',').map((p) => p.split('×'));

/** Wo der Soll-Vorgang im Prompt steht. */
export function fundstelle(prompt: string, kennung: string): 'liste' | 'nummer' | 'kandidat' | 'nurHinweis' | 'fehlt' {
  if (!kennung) return 'fehlt';
  const [system, nutzer = ''] = prompt.split('=====NUTZER=====');
  const nummer = nutzer.split('## Erledigte oder ruhende Vorgänge mit gleicher Nummer')[1]?.split('\n## ')[0] ?? '';
  const kandidaten = nutzer.split('## Vorgänge, die zu dieser Post passen könnten')[1]?.split('\n## ')[0] ?? '';
  const liste = system.split('## Offene Vorgänge')[1]?.split('\n## ')[0] ?? '';
  if (nummer.includes(kennung)) return 'nummer';
  if (kandidaten.includes(kennung)) return 'kandidat';
  if (liste.includes(kennung)) return 'liste';
  /* Nur in Owner-Vorgaben oder früheren Entscheidungen genannt: kein Kandidat, aber ein Hinweis im Prompt. */
  return nutzer.includes(kennung) || system.includes(kennung) ? 'nurHinweis' : 'fehlt';
}

async function main() {
  const s: any = await ladeStand(Z);
  const stand = kiStand(path.join(import.meta.dir, '../src/modules/sekretariat'));
  const faelle = ladeFaelle();
  const v = (k: string | null) => (k ? s.vorgaenge.find((x: any) => x.kennung === k) : null);
  const vtxt = (k: string | null) => { const x = v(k); return k ? `${k} ${x ? `„${x.kurz ?? ''}“ ${String(x.titel ?? '').slice(0, 70)} [${x.status}${x.objekt ? `, ${x.objekt}` : ''}]` : '(nicht in der Akte)'}` : 'neu'; };
  const norm = (o: string | null) => (!o || /^privat$/i.test(o) ? null : o.toUpperCase());
  const speicher = Object.fromEntries([...new Set([...MODELLE, ...PAARE.flat()])].map((m) => [m, ladeErgebnisse(stand, m)]));

  const herkunft: Record<string, number> = {};
  for (const f of faelle) herkunft[f.herkunft] = (herkunft[f.herkunft] ?? 0) + 1;
  const bestand = { faelle: faelle.length, herkunft, pflicht: faelle.filter((f) => typeof f.soll.relevant === 'boolean').length,
    pflichtIrrelevant: faelle.filter((f) => f.soll.relevant === false).length, ersteMail: faelle.filter((f) => f.soll.ersteMail).length,
    mitKorrektur: faelle.filter((f) => f.korrektur).length };

  const verfehlt: any[] = [];
  for (const m of MODELLE) {
    for (const f of faelle as Fall[]) {
      if (f.soll.relevant === false) continue;
      const e = gespeichert(speicher[m], f) as FallErgebnis | undefined;
      if (!e) continue;
      const p = pruefeAntwort(f, e);
      if (p.vorgangOk && p.objektOk) continue;
      const prompt = PROMPTS && fs.existsSync(path.join(PROMPTS, `${f.kennung}.txt`)) ? fs.readFileSync(path.join(PROMPTS, `${f.kennung}.txt`), 'utf-8') : null;
      const sollV = f.soll.vorgang || null;
      const ort = prompt && sollV ? fundstelle(prompt, sollV) : null;
      const istOrt = prompt && e.bestehend ? fundstelle(prompt, e.bestehend) : null;
      /* Ursache automatisch: K = Soll-Vorgang nicht im Prompt; M = lag vor, anders gewählt. */
      let ursache = '', unterart = '';
      if (!p.vorgangOk) {
        if (!prompt) ursache = 'T';
        else if (sollV && !f.soll.ersteMail && ort === 'fehlt') ursache = 'K';
        else {
          ursache = 'M';
          unterart = f.soll.ersteMail && e.bestehend ? 'bestehend statt neu' : !e.bestehend ? 'neu statt bestehend' : 'falscher bestehender';
        }
      }
      verfehlt.push({ modell: m, kennung: f.kennung, titel: f.titel.slice(0, 80), herkunft: f.herkunft, pflicht: typeof f.soll.relevant === 'boolean',
        korrektur: f.korrektur?.slice(0, 220) ?? null, vorgangOk: p.vorgangOk, objektOk: p.objektOk,
        sollVorgang: vtxt(sollV), ersteMail: f.soll.ersteMail, istVorgang: vtxt(e.bestehend), sollImPrompt: ort, istImPrompt: istOrt,
        sollObjekt: norm(f.soll.objekt), istObjekt: norm(e.objekt), ursache, unterart });
    }
  }

  /* Doppelprüfung: je Paar und Merkmal Übereinstimmung, Treffer bei Übereinstimmung, Rückfragen, Opus-Fehler darin. */
  const doppel: any = {};
  for (const [a, b] of PAARE) {
    const r: any = {};
    for (const merkmal of ['relevanz', 'objekt', 'vorgang'] as const) {
      let n = 0, einig = 0, einigRichtig = 0, einigFalsch = 0, abweichend = 0, aFehler = 0, aFehlerInAbw = 0, bFehler = 0;
      for (const f of faelle as Fall[]) {
        if (merkmal === 'relevanz' ? typeof f.soll.relevant !== 'boolean' : f.soll.relevant === false) continue;
        const ea = gespeichert(speicher[a], f), eb = gespeichert(speicher[b], f);
        if (!ea || !eb) continue;
        n++;
        const pa = pruefeAntwort(f, ea), pb = pruefeAntwort(f, eb);
        const okA = merkmal === 'relevanz' ? pa.relevanzOk : merkmal === 'objekt' ? pa.objektOk : pa.vorgangOk;
        const okB = merkmal === 'relevanz' ? pb.relevanzOk : merkmal === 'objekt' ? pb.objektOk : pb.vorgangOk;
        const gleich = merkmal === 'relevanz' ? ea.relevant === eb.relevant : merkmal === 'objekt' ? norm(ea.objekt) === norm(eb.objekt) : (ea.bestehend ?? null) === (eb.bestehend ?? null);
        if (!okA) aFehler++;
        if (!okB) bFehler++;
        if (gleich) { einig++; if (okA) einigRichtig++; else einigFalsch++; } else { abweichend++; if (!okA) aFehlerInAbw++; }
      }
      const pz = (x: number) => (n ? Math.round(1000 * x / n) / 10 : 0);
      r[merkmal] = { faelle: n, einig, einigProzent: pz(einig), trefferBeiEinigkeit: einig ? Math.round(1000 * einigRichtig / einig) / 10 : 0,
        abweichend, rueckfrageProzent: pz(abweichend), stillFalsch: einigFalsch, stillFalschProzent: pz(einigFalsch),
        [`fehler_${a}`]: aFehler, [`fehler_${a}_inAbweichung`]: aFehlerInAbw, [`fehler_${b}`]: bFehler };
    }
    doppel[`${a}×${b}`] = r;
  }
  console.log(JSON.stringify({ stand, bestand, verfehlt, doppel }, null, 1));
}

if (import.meta.main) { await main(); process.exit(0); }
