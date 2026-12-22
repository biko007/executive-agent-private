/**
 * sekretariat/aktualisieren — Knopf „Aktualisieren“ im Reiter Sekretariat (Owner 03.12.2026):
 * startet den Stundenlauf (neuheiten-stunde.service) sofort, statt bis zum Stundenlauf um :01 zu warten.
 *
 * Derselbe Lauf wie stündlich — alle Postfächer (juergen.bickel@, data@, hans.dampf@,
 * rechnung@, Yahoo, Gmail) und Ablagen (SharePoint, OneDrive, Dropbox), nur lesend.
 * Kein zweiter Weg, keine eigene Logik: nur `systemctl --user start --no-block`.
 * Banken bewusst nicht (pushTAN je Bank) — dafür führt der Reiter auf „Abgleich jetzt…“ im Banking.
 */
import { execFile } from 'node:child_process';
import { log as auditLog } from '../../shared/audit/index.js';

export const DIENST = 'neuheiten-stunde.service';
/** Kein Neustart, wenn der letzte Lauf jünger ist (Doppelklick, zweiter Tab). */
export const SPERRE_MS = 2 * 60_000;

export type Ausfuehren = (args: string[]) => Promise<string>;
const systemctl: Ausfuehren = (args) => new Promise((ok, fehler) => {
  execFile('systemctl', ['--user', ...args], { timeout: 10_000 }, (e, stdout) => (e ? fehler(e) : ok(String(stdout))));
});

export interface LaufStatus { laeuft: boolean; letzterStart: string | null; letztesEnde: string | null; ergebnis: string | null }

const zeit = (w?: string) => { const t = w && w !== 'n/a' ? Date.parse(w) : NaN; return Number.isFinite(t) ? new Date(t).toISOString() : null; };

export async function laufStatus(x: Ausfuehren = systemctl): Promise<LaufStatus> {
  const roh = await x(['show', DIENST, '-p', 'ActiveState', '-p', 'ExecMainStartTimestamp', '-p', 'ExecMainExitTimestamp', '-p', 'Result']);
  const w = Object.fromEntries(roh.split('\n').filter(Boolean).map((z) => [z.slice(0, z.indexOf('=')), z.slice(z.indexOf('=') + 1)]));
  return {
    laeuft: w.ActiveState === 'activating' || w.ActiveState === 'active',
    letzterStart: zeit(w.ExecMainStartTimestamp), letztesEnde: zeit(w.ExecMainExitTimestamp), ergebnis: w.Result || null,
  };
}

export async function aktualisieren(akteur: string, x: Ausfuehren = systemctl, jetzt = new Date()):
  Promise<LaufStatus & { gestartet: boolean; grund?: string }> {
  const s = await laufStatus(x);
  if (s.laeuft) return { ...s, gestartet: false, grund: 'läuft bereits' };
  if (s.letzterStart && jetzt.getTime() - Date.parse(s.letzterStart) < SPERRE_MS) return { ...s, gestartet: false, grund: 'gerade gelaufen' };
  await x(['start', '--no-block', DIENST]);
  await auditLog({ actor: akteur, module: 'sekretariat', action: 'neuheiten.aktualisieren', entityType: 'dienst', entityId: DIENST,
    after: { anlass: 'Knopf Aktualisieren (Dashboard)' } }).catch(() => { /* Audit darf den Start nicht verhindern */ });
  return { ...(await laufStatus(x)), gestartet: true };
}
