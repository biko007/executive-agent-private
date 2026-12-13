/**
 * sekretariat/eigene-artefakte — selbst erzeugte Artefakte werden keine neuen Vorgänge
 * (Owner-Freigabe 10.12.2026, Punkt 5).
 *
 * ANLASS: Die NK-Versanddateien, die cc am 29./30.11.2026 nach `/Austausch/nk2025-versand/` schrieb
 * (Report report-nk-anschreiben-versand-20261129-1935), las der Stundenlauf als neue Post — 13 Vorgänge
 * wurden davon ausgelöst. Der Vermerk über `doc-register/eigene-ablage.ts` (seit 10.12.) greift nur, wenn
 * der Schreiber ihn setzt; Schreibwege an ihm vorbei (Dropbox-Werkzeug im Chat, frühere Aufträge) bleiben unerkannt.
 *
 * Zusätzlich zum Vermerk drei feste Erkennungen am Eingang (keine KI):
 *   1. Dokument in Dropbox `/Austausch/`, dessen Dateiname wörtlich in einem cc-Report der letzten 14 Tage steht —
 *      cc nennt jede Datei, die es schreibt (Report-Pflicht). Nur Namen mit Endung, mind. 12 Zeichen und Ziffer
 *      (oder ab 20 Zeichen), damit „Anschreiben.docx“ o. Ä. nicht zufällig trifft.
 *   2. Auftrag mit Herkunftskopf: erste Textzeile `QUELLE: …` (C9) — das ist ein Job, keine Post.
 *   3. Mail an den eigenen Auftragskanal (Betreff „Auftrag: …“) — bereits Vorfilter „Systemmeldung“/„eigene Mail“,
 *      hier nur der QUELLE-Kopf ergänzt.
 * Ergebnis ist sichtbar: Element „abgelegt“, Grund „eigenes Artefakt (…)“ in nicht-relevant.jsonl.
 */
import fs from 'node:fs';
import path from 'node:path';

export const REPORT_TAGE = 14;
/* Owner-Befund 13.12.2026 (Stundenlauf 8 min): Das frühere Muster `[…]{8,}\.(pdf|…)` sprang bei langen Zeilen
   quadratisch zurück — 379 von 469 s Rechenzeit je Lauf. Jetzt linear: erst die Endung suchen, dann rückwärts die
   erlaubten Zeichen einsammeln (höchstens NAME_MAX). Gleiche Treffer wie zuvor für jeden Namen vor einer Endung. */
const ENDUNG = /\.(pdf|docx?|xlsx?|odt|ods|png|jpe?g|heic|tiff?)/giu;
const NAMENSZEICHEN = /[\p{L}\p{N}_()&+.,' -]/u;
const NAME_MAX = 300;

/** Dateinamen mit Endung in einem Textstück: je Endung der längste Lauf erlaubter Zeichen davor (mind. 8). */
function namenMitEndung(teil: string): string[] {
  const aus: string[] = [];
  for (const m of teil.matchAll(ENDUNG)) {
    const ende = m.index!;
    let start = ende;
    while (start > 0 && ende - start < NAME_MAX && NAMENSZEICHEN.test(teil[start - 1])) start--;
    if (ende - start >= 8) aus.push(teil.slice(start, ende + m[0].length));
  }
  return aus;
}

/** Dateinamen, die cc in Reports der letzten 14 Tage nennt → Name (klein) → Report. */
export function berichtsDateien(specDir: string, jetzt = new Date()): Map<string, string> {
  const aus = new Map<string, string>();
  const grenze = jetzt.getTime() - REPORT_TAGE * 86_400_000;
  let namen: string[] = [];
  try { namen = fs.readdirSync(specDir).filter((n) => /^report-.*\.md$/.test(n)); } catch { return aus; }
  for (const n of namen) {
    const p = path.join(specDir, n);
    try {
      if (fs.statSync(p).mtimeMs < grenze) continue;
      for (const roh of dateinamenIn(fs.readFileSync(p, 'utf-8'))) if (!aus.has(roh)) aus.set(roh, n);
    } catch { /* unlesbar: überspringen */ }
  }
  return aus;
}

/** Allgemeine Namen („Anschreiben.docx“) treffen fremde Post: nur mit Ziffer oder ab 20 Zeichen. */
const eindeutig = (n: string) => n.length >= 12 && (/\d/.test(n.replace(/\.[a-z]+$/, '')) || n.length >= 20);

/** Dateinamen aus einem Text (rein, getestet): nach Pfadtrenner/Backtick abgeschnitten, klein, mind. 12 Zeichen. */
export function dateinamenIn(text: string): string[] {
  const aus = new Set<string>();
  for (const zeile of text.split('\n')) {
    for (const teil of zeile.split(/[`|/\\"*„“»«\[\]]/)) {
      for (const treffer of namenMitEndung(teil)) {
        const name = treffer.trim().replace(/^[-–:.,\s]+/, '').toLowerCase();
        if (eindeutig(name)) aus.add(name);
        /* Fließtext vor dem Namen („… nach N24 NK 2025 W1 Versand.pdf“): auch die Endstücke ab jedem Leerzeichen. */
        for (let i = name.indexOf(' '); i >= 0; i = name.indexOf(' ', i + 1)) {
          const rest = name.slice(i + 1);
          if (eindeutig(rest)) aus.add(rest);
        }
      }
    }
  }
  return [...aus];
}

/** Grund, warum ein Element ein eigenes Artefakt ist, sonst null (rein, getestet). */
export function eigenesArtefakt(e: { typ: string; titel: string; text?: string; quelle?: string; pfad?: string }, berichte: Map<string, string>): string | null {
  const ersteZeile = (e.text ?? '').split('\n').map((z) => z.trim()).find(Boolean) ?? '';
  if (/^QUELLE:\s*\S/.test(ersteZeile)) return `Auftrag (${ersteZeile.slice(0, 60)})`;
  /* Nur im Austauschordner, wo cc und der Chat ablegen — Owner-Post an anderer Stelle bleibt unberührt. */
  if (e.typ === 'dokument' && e.quelle === 'dropbox' && /^\/austausch\//i.test(e.pfad ?? '')) {
    const r = berichte.get(e.titel.trim().toLowerCase());
    if (r) return `in cc-Report genannt: ${r}`;
  }
  return null;
}
