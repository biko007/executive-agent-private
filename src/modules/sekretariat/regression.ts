/**
 * sekretariat/regression — Owner-Korrekturen werden Regressionsfälle (Owner-Freigabe 10.12.2026, Punkt 7).
 *
 * Basis: der 61-Mail-Satz des Modelltests vom 09.12.2026 (report-sekretariat-modelltest-sonnet55-20261209-2000;
 * 30 Mails aus korrigierten Vorgängen, 30 zufällig, Lazic-Mail). Neue Fälle kommen aus jeder Owner-Korrektur:
 *   - Dashboard: Ereignisse `dashboard:*` der Art bezug/korrektur/statuswechsel am Vorgang;
 *   - Chat und Telegram: `korrekturen.jsonl` (Owner-Korrekturen laufen über cc und `sekretariat-korrektur.ts`).
 * Je korrigiertem Vorgang bis zu zwei Mails (erste und letzte bewertete). Soll = heutiger, korrigierter Stand
 * (Vorgang, Objekt). Fälle enthalten Personendaten → nur unter `artifacts/personal/sekretariat/regression/`, nie im Repo.
 *
 * Gate (Testlauf vor jedem Deploy): `regression-gate.test.ts` läuft in `npm test` und damit in deploy.sh. Es verlangt
 * für den aktuellen Stand der KI-Dateien (Prompt, Schema, Kontext) einen Regressionslauf (`scripts/sekretariat-regression.ts`)
 * mit Quoten über der Schwelle. Unveränderte KI-Dateien → kein neuer Lauf nötig (keine Kosten je Deploy).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const REGRESSION_ABLAGE = path.join(os.homedir(), '.openclaw/workspace/artifacts/personal/sekretariat/regression');
/** Dateien, deren Inhalt die KI-Bewertung bestimmt. Ändert sich eine, ist ein neuer Lauf fällig. */
export const KI_DATEIEN = ['ki.ts', 'schema.ts', 'kontext.ts', 'nummern.ts', 'korrektur.ts'];
/** Schwellen aus dem Modelltest 09.12.2026 (Objekt 58/61, Vorgang 47/61), mit kleinem Spielraum. */
export const SCHWELLE = { objekt: 0.9, vorgang: 0.72 };

export type Herkunft = '61-satz' | 'dashboard' | 'chat' | 'cc';
export interface Fall {
  kennung: string; titel: string; herkunft: Herkunft; zeit: string;
  soll: { vorgang: string; objekt: string | null; ersteMail: boolean };
  korrektur?: string;
}
export interface Lauf { zeit: string; stand: string; modell: string; faelle: number; bewertet: number; objektOk: number; vorgangOk: number; kostenUsd: number; fehler: number }

/** Hash der KI-relevanten Quelldateien (Reihenfolge fest). */
export function kiStand(modulDir: string): string {
  const h = crypto.createHash('sha256');
  for (const f of KI_DATEIEN) {
    const p = path.join(modulDir, f);
    h.update(`${f}\n`);
    if (fs.existsSync(p)) h.update(fs.readFileSync(p));
  }
  return h.digest('hex').slice(0, 16);
}

const datei = (ablage: string, n: string) => path.join(ablage, n);
export function ladeFaelle(ablage = REGRESSION_ABLAGE): Fall[] {
  try { return JSON.parse(fs.readFileSync(datei(ablage, 'faelle.json'), 'utf-8')); } catch { return []; }
}
export function speichereFaelle(f: Fall[], ablage = REGRESSION_ABLAGE): void {
  fs.mkdirSync(ablage, { recursive: true });
  fs.writeFileSync(datei(ablage, 'faelle.json'), JSON.stringify(f, null, 1));
}
export function ladeLaeufe(ablage = REGRESSION_ABLAGE): Lauf[] {
  try { return fs.readFileSync(datei(ablage, 'laeufe.jsonl'), 'utf-8').split('\n').filter(Boolean).map((z) => JSON.parse(z)); } catch { return []; }
}
export function haengeLauf(l: Lauf, ablage = REGRESSION_ABLAGE): void {
  fs.mkdirSync(ablage, { recursive: true });
  fs.appendFileSync(datei(ablage, 'laeufe.jsonl'), `${JSON.stringify(l)}\n`);
}

interface StandV { kennung: string; objekt?: string | null; elemente: string[] }
interface StandE { kennung: string; typ: string; titel: string; bewertung?: unknown; datum: string }

/** Fälle aus dem Modelltest vom 09.12. (ergebnis.json: kennung, titel, soll{vorgang, objekt}) — rein. */
export function ausModelltest(roh: { kennung: string; titel: string; soll?: { vorgang: string; objekt: string | null } }[], s: { vorgaenge: StandV[] }, zeit: string): Fall[] {
  return roh.filter((r) => r.soll?.vorgang).map((r) => {
    const v = s.vorgaenge.find((x) => x.kennung === r.soll!.vorgang);
    return { kennung: r.kennung, titel: r.titel, herkunft: '61-satz' as const, zeit,
      soll: { vorgang: r.soll!.vorgang, objekt: v ? v.objekt ?? null : r.soll!.objekt, ersteMail: v?.elemente[0] === r.kennung } };
  });
}

/** Neue Fälle aus korrigierten Vorgängen (rein): erste und letzte bewertete Mail, ohne schon vorhandene. */
export function faelleAusKorrekturen(korr: { vorgang: string; herkunft: Herkunft; zeit: string; text: string }[],
  s: { vorgaenge: StandV[]; elemente: Record<string, StandE> }, vorhanden: Set<string>): Fall[] {
  const aus: Fall[] = [];
  for (const k of korr) {
    const v = s.vorgaenge.find((x) => x.kennung === k.vorgang);
    if (!v) continue;
    const mails = v.elemente.map((id) => s.elemente[id]).filter((e) => e && e.typ === 'mail' && e.bewertung);
    for (const e of [...new Set([mails[0], mails[mails.length - 1]])].filter(Boolean)) {
      if (vorhanden.has(e.kennung)) continue;
      vorhanden.add(e.kennung);
      aus.push({ kennung: e.kennung, titel: e.titel.slice(0, 80), herkunft: k.herkunft, zeit: k.zeit, korrektur: k.text.slice(0, 200),
        soll: { vorgang: v.kennung, objekt: v.objekt ?? null, ersteMail: v.elemente[0] === e.kennung } });
    }
  }
  return aus;
}

/** Antwort des Modells gegen das Soll (rein). „privat“ und kein Objekt gelten als gleich (wie im Modelltest). */
export function pruefeAntwort(f: Fall, a: { objekt: string | null; bestehend: string | null }): { objektOk: boolean; vorgangOk: boolean } {
  const norm = (o: string | null) => (!o || /^privat$/i.test(o) ? null : o.toUpperCase());
  return {
    objektOk: norm(a.objekt) === norm(f.soll.objekt),
    vorgangOk: a.bestehend === f.soll.vorgang || (f.soll.ersteMail && a.bestehend == null),
  };
}

/** Gate-Entscheidung (rein): letzter Lauf zum aktuellen KI-Stand und über der Schwelle. */
export function gate(laeufe: Lauf[], stand: string): { ok: boolean; grund: string } {
  const l = [...laeufe].reverse().find((x) => x.stand === stand);
  if (!l) return { ok: false, grund: `Kein Regressionslauf für KI-Stand ${stand} – bitte \`bun run scripts/sekretariat-regression.ts\` (Kosten ca. 4 $)` };
  if (!l.bewertet) return { ok: false, grund: 'Regressionslauf ohne bewertete Fälle' };
  const o = l.objektOk / l.bewertet, v = l.vorgangOk / l.bewertet;
  if (o < SCHWELLE.objekt || v < SCHWELLE.vorgang) {
    return { ok: false, grund: `Regression: Objekt ${l.objektOk}/${l.bewertet}, Vorgang ${l.vorgangOk}/${l.bewertet} unter Schwelle (${SCHWELLE.objekt}/${SCHWELLE.vorgang})` };
  }
  return { ok: true, grund: `Objekt ${l.objektOk}/${l.bewertet}, Vorgang ${l.vorgangOk}/${l.bewertet} (${l.zeit.slice(0, 16)})` };
}
