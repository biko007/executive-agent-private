/**
 * sekretariat/rueckblick — Rückblick-Test des Zahlungsabgleichs (Owner 13.12.2026, Baustein 4).
 *
 * Spielt die erledigten Vorgänge der letzten sechs Monate, die eine Zahlung tragen, gegen die Bankumsätze nach:
 * Findet `findeZahlung` heute denselben Umsatz (richtig), einen anderen (falsch) oder keinen? Gemessen wird so,
 * ob eine Änderung am Abgleich echte Fälle verliert oder — schlimmer — falsch zuordnet.
 *
 * Gate wie beim Regressionslauf des Sekretariats (`regression.ts`): rot, wenn zahlungsabgleich.ts geändert wurde
 * und für diesen Stand noch kein Rückblick vorliegt, oder wenn die Quote unter der Schwelle liegt. Das Gate liest
 * nur die Laufdatei, keine Datenbank. Lauf: `bun run scripts/zahlungsabgleich-rueckblick.ts` (ohne KI, kostenlos).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const RUECKBLICK_ABLAGE = path.join(os.homedir(), '.openclaw/workspace/artifacts/personal/sekretariat/rueckblick');
/** Dateien, deren Inhalt das Abgleichsergebnis bestimmt. */
/* Stufe 6: Die Sperren gehören zum Abgleich — ändern sie sich, braucht es einen neuen Rückblick. */
export const ABGLEICH_DATEIEN = ['zahlungsabgleich.ts', 'sperren.ts'];
/**
 * Schwellen: höchstens 2 % Fehlzuordnungen (eine falsche Zahlung schließt einen Vorgang zu Unrecht) und
 * mindestens die beim ersten Lauf am 13.12.2026 gemessene Trefferquote (15/25 = 60 %; die übrigen 10 sind von Hand
 * zugeordnete PayPal-Spiegelzahlungen und Abos) mit Spielraum für einen Fall. Nie senken, um grün zu werden (C8).
 */
export const SCHWELLE = { falschHoechstens: 0.02, trefferMindestens: 0.55 };

export interface RueckblickLauf { zeit: string; stand: string; faelle: number; richtig: number; falsch: number; ohne: number; beinahe: number }

export function abgleichStand(modulDir: string): string {
  const h = crypto.createHash('sha256');
  for (const f of ABGLEICH_DATEIEN) {
    const p = path.join(modulDir, f);
    h.update(`${f}\n`);
    if (fs.existsSync(p)) h.update(fs.readFileSync(p));
  }
  return h.digest('hex').slice(0, 16);
}

export function ladeRueckblicke(ablage = RUECKBLICK_ABLAGE): RueckblickLauf[] {
  try { return fs.readFileSync(path.join(ablage, 'laeufe.jsonl'), 'utf-8').split('\n').filter(Boolean).map((z) => JSON.parse(z)); } catch { return []; }
}
export function haengeRueckblick(l: RueckblickLauf, ablage = RUECKBLICK_ABLAGE): void {
  fs.mkdirSync(ablage, { recursive: true });
  fs.appendFileSync(path.join(ablage, 'laeufe.jsonl'), `${JSON.stringify(l)}\n`);
}

export function rueckblickGate(laeufe: RueckblickLauf[], stand: string): { ok: boolean; grund: string } {
  const l = [...laeufe].reverse().find((x) => x.stand === stand);
  if (!l) return { ok: false, grund: `Kein Rückblick für Abgleich-Stand ${stand} – bitte \`bun run scripts/zahlungsabgleich-rueckblick.ts\` (ohne KI)` };
  if (!l.faelle) return { ok: false, grund: 'Rückblick ohne Fälle' };
  const falsch = l.falsch / l.faelle, treffer = l.richtig / l.faelle;
  if (falsch > SCHWELLE.falschHoechstens) return { ok: false, grund: `Rückblick: ${l.falsch}/${l.faelle} falsch zugeordnet (Grenze ${SCHWELLE.falschHoechstens * 100} %)` };
  if (treffer < SCHWELLE.trefferMindestens) return { ok: false, grund: `Rückblick: nur ${l.richtig}/${l.faelle} wiedergefunden (Schwelle ${SCHWELLE.trefferMindestens * 100} %)` };
  return { ok: true, grund: `${l.richtig}/${l.faelle} richtig, ${l.falsch} falsch (${l.zeit.slice(0, 16)})` };
}
