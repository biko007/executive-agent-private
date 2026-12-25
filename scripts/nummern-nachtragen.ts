#!/usr/bin/env bun
/**
 * nummern-nachtragen — gekürzt gespeicherte Nummern („IBAN DE97…9268“, „Zählpunkt DE00…S003“, „Konto …705“) aus dem
 * Original vervollständigen (Owner 25.12.2026, Auftrag sekretariat-zwillinge-zusammenfuehren-ursache, Teil 2.3).
 * Die Kürzung stammt aus der früheren Maskierung (aufgehoben 22.12.2026, nur Zugangsdaten bleiben geschützt); gekürzte
 * Nummern verhindern den Nummernabgleich zwischen Vorgängen.
 *
 *   bun run scripts/nummern-nachtragen.ts             # Probe: zeigt Zahl der Treffer, schreibt nichts
 *   bun run scripts/nummern-nachtragen.ts --schreiben # nur nach cc-pre-backup.sh; Rückweg in zwillinge/nummern-rueckweg-<stempel>.json
 *
 * Quelle des Originaltexts: zwillingssuche/texte/<kennung>.json (Mailtext und Anhänge, gelesen 24.12.2026), sonst
 * originalAnsicht + PDF-Text. Ersetzt wird nur, wenn genau EIN Wert im Original zu Anfang und Ende der Kürzung passt.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ZUSTAND = path.join(os.homedir(), '.openclaw', 'workspace', 'artifacts', 'personal', 'sekretariat');
const TEXTE = path.join(ZUSTAND, 'zwillingssuche', 'texte');
export const GEKUERZT = /([A-Z]{0,4}[0-9]{0,4}(?:\s[0-9]{4})*)\s*(?:…|\.\.\.)\s*([A-Z0-9]{2,8}(?:\.[A-Z0-9]{1,3})?)?/i;

/** Vollständigen Wert zu einer Kürzung im Originaltext suchen; null, wenn keiner oder mehrere passen. */
export function vervollstaendige(gekuerzt: string, original: string): { alt: string; neu: string } | null {
  const m = gekuerzt.match(GEKUERZT);
  if (!m) return null;
  const anfang = m[1].replace(/\s/g, '').toUpperCase(), ende = (m[2] ?? '').toUpperCase();
  if (!ende || anfang.length + ende.length < 4) return null; // nur Anfang oder zu wenig Halt: nicht eindeutig
  const flucht = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  /* Werte im Original stehen oft mit Leerzeichen (IBAN in Vierergruppen): Tokenfolgen ohne Leerzeichen vergleichen. */
  const kompakt = original.toUpperCase().replace(/(?<=\d) (?=\d)/g, '').replace(/(?<![A-Z0-9])([A-Z]{2}\d{2}) (?=\d)/g, '$1');
  const re = new RegExp(`(?<![A-Z0-9])${flucht(anfang)}[A-Z0-9]{1,30}?${flucht(ende)}(?![A-Z0-9])`, 'g');
  const kandidaten = new Set([...kompakt.matchAll(re)].map((x) => x[0]));
  if (kandidaten.size !== 1) return null;
  const voll = [...kandidaten][0];
  if (voll.length <= anfang.length + ende.length) return null;
  return { alt: m[0].trim(), neu: voll };
}

async function main() {
  const schreiben = process.argv.includes('--schreiben');
  if (schreiben) { const { verlangeSicherung } = await import('../src/shared/sicherung.js'); verlangeSicherung(); }
  const { ladeStand, sichereStand, schreibeAbbild } = await import('../src/modules/sekretariat/speicher.js');
  const s: any = await ladeStand(ZUSTAND);
  const vorher: Record<string, string[]> = {};
  let gesamt = 0, ersetzt = 0, ohneText = 0;
  const offen: string[] = [];
  for (const [k, e] of Object.entries<any>(s.elemente)) {
    const nr: string[] = e.bewertung?.fakten?.nummern ?? [];
    if (!nr.some((x) => /…|\.\.\./.test(String(x)))) continue;
    let text = '';
    try { text = String(JSON.parse(fs.readFileSync(path.join(TEXTE, `${k.replace(/[^a-zA-Z0-9-]/g, '_')}.json`), 'utf-8')).text ?? ''); } catch { /* unten */ }
    if (!text) { ohneText++; }
    const neu = nr.map((x) => {
      if (!/…|\.\.\./.test(String(x))) return x;
      gesamt++;
      const v = text ? vervollstaendige(String(x), text) : null;
      if (!v) { offen.push(`${k}: ${x}`); return x; }
      ersetzt++;
      return String(x).replace(v.alt, v.neu);
    });
    if (neu.some((x, i) => x !== nr[i])) { vorher[k] = [...nr]; e.bewertung.fakten.nummern = neu; }
  }
  const ergebnis: any = { gekuerzt: gesamt, ersetzt, offen: offen.length, elementeOhneText: ohneText, elementeGeaendert: Object.keys(vorher).length };
  if (schreiben && Object.keys(vorher).length) {
    const datei = path.join(ZUSTAND, 'zwillinge', `nummern-rueckweg-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 13)}.json`);
    fs.mkdirSync(path.dirname(datei), { recursive: true });
    fs.writeFileSync(datei, JSON.stringify(vorher, null, 1));
    const r = await sichereStand(ZUSTAND, s, { akteur: 'cc', quelle: 'vorgaenge-bereinigen' });
    await schreibeAbbild(ZUSTAND);
    ergebnis.rueckweg = datei; ergebnis.abgewiesen = r.abgewiesen ?? [];
  }
  fs.writeFileSync(path.join(ZUSTAND, 'zwillinge', 'nummern-offen.txt'), offen.join('\n'));
  console.log(JSON.stringify(ergebnis));
  const { closePool } = await import('../src/shared/db/index.js');
  await closePool();
}

if (import.meta.main) main().then(() => process.exit(0), (x) => { console.error(x); process.exit(1); });
