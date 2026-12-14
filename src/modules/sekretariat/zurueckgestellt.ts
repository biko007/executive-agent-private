/**
 * Zurückgestellte Weckungen nachholen (Umbau Stufe 2, Owner-Freigabe 14.12.2026 17:40).
 *
 * Warum: Die Übergangstabelle sperrt automatische Rückwechsel für 24 Stunden nach einer Owner-Entscheidung
 * (Vorrang). Kommt in dieser Zeit neue Post, ein Wiedervorlagetermin oder ein Wartetermin, bleibt der Status, und
 * `speicher.ts` merkt sich das Wecken als `zurueckgestellt`. Ohne Nachholen läge die Post still in einem
 * erledigten oder ruhenden Vorgang — genau der Fehler, den die Wiedereröffnung verhindern soll.
 *
 * Regel: Hat der Owner seit dem Zurückstellen selbst am Vorgang gehandelt, gilt seine Entscheidung: Merker weg,
 * Vermerk. Sonst wird der Wechsel nach Ablauf der Sperre nachgeholt (Akteur stundenlauf, Quelle lauf.nachholen);
 * ist die Sperre noch aktiv, bleibt der Merker für den nächsten Lauf.
 */
import { query } from '../../shared/db/index.js';
import { aendereVorgang, schreibeAbbild } from './speicher.js';
import type { Vorgang } from './lauf.js';

export async function zurueckgestellteNachholen(o: { zustand: string; jetzt?: Date; log?: (s: string) => void }):
  Promise<{ nachgeholt: string[]; verworfen: string[]; offen: number }> {
  const log = o.log ?? (() => {});
  const zeit = (o.jetzt ?? new Date()).toISOString();
  const { rows } = await query<{ id: string; daten: Vorgang; owner: string | null }>(
    `SELECT v.id, v.daten,
            (SELECT max(e.zeit) FROM sek_ereignisse e WHERE e.vorgang = v.id AND e.kanal IN ('dashboard','telegram')
              AND e.zeit > (v.daten->'zurueckgestellt'->>'zeit')::timestamptz) AS owner
       FROM sek_vorgaenge v WHERE v.daten ? 'zurueckgestellt'`);
  const nachgeholt: string[] = []; const verworfen: string[] = []; let offen = 0;
  for (const r of rows) {
    const z = r.daten.zurueckgestellt!;
    const grund = z.grund.replace(/ \(nachgeholt nach Owner-Sperre\)$/, '');
    if (r.owner) {
      await aendereVorgang(o.zustand, r.id, (v) => { delete v.zurueckgestellt; }, { abbild: false, akteur: 'stundenlauf', quelle: 'lauf.nachholen' });
      await query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,'vermerk','system','sekretariat',$2,'{}'::jsonb,$3)`,
        [r.id, `Zurückgestelltes Wecken (${grund}) entfällt: Owner hat danach selbst entschieden`, zeit]);
      verworfen.push(r.id);
      continue;
    }
    await aendereVorgang(o.zustand, r.id, (v) => {
      const bedingung = v.ruhen?.bedingung ?? v.warten?.worauf ?? null;
      v.status = 'offen';
      v.geweckt = { zeit, grund: `${grund} (nachgeholt nach Owner-Sperre)`, bedingung };
      delete v.ruhen; delete v.warten; delete v.wartetAuf; delete v.eigeneAntwort;
      delete v.zurueckgestellt;
      v.aktualisiert = zeit;
    }, { abbild: false, akteur: 'stundenlauf', quelle: 'lauf.nachholen' });
    // Bei Abweisung hat speicher.ts den Status zurückgesetzt und den Merker neu gesetzt (Sperre noch aktiv).
    const { rows: n } = await query<{ status: string }>(`SELECT status FROM sek_vorgaenge WHERE id = $1`, [r.id]);
    if (n[0]?.status === 'offen') { nachgeholt.push(r.id); log(`[sekretariat] ${r.daten.kurz ?? r.id}: zurückgestelltes Wecken nachgeholt (${grund})`); }
    else offen++;
  }
  if (nachgeholt.length || verworfen.length) await schreibeAbbild(o.zustand);
  return { nachgeholt, verworfen, offen };
}
