/**
 * Zurückgestellte Weckungen nachholen — nur noch Altbestand.
 *
 * Bis 15.12.2026 sperrte die Übergangstabelle automatische Rückwechsel 24 Stunden nach einer Owner-Entscheidung,
 * und `speicher.ts` merkte sich das Wecken als `zurueckgestellt`. Die Sperre ist entfernt (Owner-Freigabe
 * 15.12.2026 23:01 „Freigegeben, bauen – 24h-Sperre überall entfernen“; 22:54 „Ein neuer Fakt ist ein neuer Fakt und
 * weckt immer.“). Neue Merker entstehen nicht mehr; vorhandene holt der nächste Lauf sofort nach — auch wenn der
 * Owner seitdem gehandelt hat (bis 15.12. verwarf das den Merker).
 */
import { query } from '../../shared/db/index.js';
import { aendereVorgang, schreibeAbbild } from './speicher.js';
import type { Vorgang } from './lauf.js';

export async function zurueckgestellteNachholen(o: { zustand: string; jetzt?: Date; log?: (s: string) => void }):
  Promise<{ nachgeholt: string[]; verworfen: string[]; offen: number }> {
  const log = o.log ?? (() => {});
  const zeit = (o.jetzt ?? new Date()).toISOString();
  const { rows } = await query<{ id: string; daten: Vorgang; owner: string | null }>(
    `SELECT v.id, v.daten, NULL AS owner FROM sek_vorgaenge v WHERE v.daten ? 'zurueckgestellt'`);
  const nachgeholt: string[] = []; const verworfen: string[] = []; let offen = 0;
  for (const r of rows) {
    const z = r.daten.zurueckgestellt!;
    const grund = z.grund.replace(/ \(nachgeholt nach Owner-Sperre\)$/, '');
    await aendereVorgang(o.zustand, r.id, (v) => {
      const bedingung = v.ruhen?.bedingung ?? v.warten?.worauf ?? null;
      v.status = 'offen';
      v.geweckt = { zeit, grund: `${grund} (nachgeholt nach Owner-Sperre)`, bedingung };
      delete v.ruhen; delete v.warten; delete v.wartetAuf; delete v.eigeneAntwort;
      delete v.zurueckgestellt;
      v.aktualisiert = zeit;
    }, { abbild: false, akteur: 'stundenlauf', quelle: 'lauf.nachholen' });
    // Weist die Tabelle ab (z. B. Pflichtangabe fehlt), bleibt der Status; der Merker ist trotzdem weg (zählt als offen).
    const { rows: n } = await query<{ status: string }>(`SELECT status FROM sek_vorgaenge WHERE id = $1`, [r.id]);
    if (n[0]?.status === 'offen') { nachgeholt.push(r.id); log(`[sekretariat] ${r.daten.kurz ?? r.id}: zurückgestelltes Wecken nachgeholt (${grund})`); }
    else offen++;
  }
  if (nachgeholt.length || verworfen.length) await schreibeAbbild(o.zustand);
  return { nachgeholt, verworfen, offen };
}
