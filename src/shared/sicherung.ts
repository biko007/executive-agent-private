/**
 * Sicherungs-Sperre für Änderungsskripte an der Produktiv-DB (C2, Owner 16.12.2026).
 * Ein Skript ruft vor dem ersten Schreiben `verlangeSicherung()` auf. Fehlt eine geprüfte,
 * frische Sicherung aus scripts/cc-pre-backup.sh, wirft die Funktion — das Skript bricht ab,
 * bevor es etwas ändert. So kann ein fehlgeschlagener Dump nicht mehr übersehen werden.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MERKER = path.join(os.homedir(), 'backups', '.letzte-sicherung');

export function verlangeSicherung(opt: { maxMinuten?: number; merker?: string; jetzt?: number } = {}): string {
  const maxMinuten = opt.maxMinuten ?? 60;
  const merker = opt.merker ?? MERKER;
  const jetzt = opt.jetzt ?? Date.now();
  const hinweis = 'vorher `bash scripts/cc-pre-backup.sh` ausführen';
  if (!fs.existsSync(merker)) throw new Error(`Keine geprüfte Sicherung – ${hinweis}`);
  const [datei, zeit] = fs.readFileSync(merker, 'utf8').trim().split('\t');
  const alterMin = (jetzt - Number(zeit) * 1000) / 60000;
  if (!Number.isFinite(alterMin) || alterMin < 0) throw new Error(`Sicherungsmerker unlesbar – ${hinweis}`);
  if (alterMin > maxMinuten) throw new Error(`Letzte Sicherung ist ${Math.round(alterMin)} min alt (> ${maxMinuten}) – ${hinweis}`);
  if (!datei || !fs.existsSync(datei) || fs.statSync(datei).size < 1_000_000)
    throw new Error(`Sicherungsdatei fehlt oder ist zu klein: ${datei} – ${hinweis}`);
  return datei;
}

/** Schalter, mit denen die Änderungsskripte in scripts/ schreiben (Stand 16.12.2026). `--probe` rollt zurück. */
export const SCHREIBSCHALTER = ['--ausfuehren', '--apply', '--anwenden', '--rueckweg', '--zusammenfuehren'];

/**
 * Für den Kopf jedes Änderungsskripts: Steht ein Schreibschalter in argv, muss eine geprüfte
 * Sicherung vorliegen, sonst Abbruch vor dem ersten Schreiben. Ohne Schalter (Probe, Anzeige) nichts.
 * `schalter`: zusätzliche Schreibschalter des Skripts. `ausserMit`: Skript schreibt ohne Schalter
 * und nur dieser Schalter schaltet das Schreiben ab (z. B. ['--probe']; [] = schreibt immer, z. B. alte Rückwege ohne Probelauf).
 * Unter OPENCLAW_TEST=1 (Test-DB, C1) entfällt die Prüfung.
 */
export function sicherungFuerSchalter(
  opt: { argv?: string[]; schalter?: string[]; ausserMit?: string[]; merker?: string; jetzt?: number } = {},
): string | null {
  const argv = opt.argv ?? process.argv;
  if (process.env.OPENCLAW_TEST === '1' && !opt.argv) return null;
  const schreibt = opt.ausserMit
    ? !opt.ausserMit.some((s) => argv.includes(s))
    : [...SCHREIBSCHALTER, ...(opt.schalter ?? [])].some((s) => argv.includes(s));
  if (!schreibt) return null;
  try {
    return verlangeSicherung({ merker: opt.merker, jetzt: opt.jetzt });
  } catch (e) {
    console.error(`ABBRUCH vor dem Schreiben: ${(e as Error).message}`);
    throw e;
  }
}
