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
