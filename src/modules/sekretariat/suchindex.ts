/**
 * sekretariat/suchindex — Suchindex eines Vorgangs sofort nachführen (Freigaben direkt, Owner-Freigabe 17.12.2026 19:32,
 * Bedingung 4 „Index sofort“).
 *
 * So läuft der Index (Stand 18.12.2026):
 *   - Kandidatensuche (kandidatensuche.ts): Volltext/Trigramme, Nummern, Absender und Status liest sie bei jeder Suche
 *     live aus sek_vorgaenge — eine Statusänderung wirkt also ohne Index sofort. Nur der Bedeutungsvektor (bge-m3) liegt
 *     zwischengespeichert in `kandidaten-vektoren.json` (Schlüssel Kennung + Texthash) und wurde bisher erst bei der
 *     nächsten Suche neu berechnet, wenn sich der Suchtext geändert hatte.
 *   - Hans Dampf liest Vorgänge und Verlauf live (vorgang_suchen/vorgang_lesen über SQL); hd_wissen enthält Reports,
 *     Handbuch, Wiki und Merksätze, keine Vorgänge.
 * Hier: nach einer direkten Freigabe den Vektor des Vorgangs gleich nachführen. Rein lokal (Einbettungsdienst Ollama),
 * kein Text verlässt den Server. Liefert einen Klartext für Rückgabe und Report; wirft nur bei Dienstfehlern.
 */
import { query } from '../../shared/db/index.js';
import { VektorSpeicher, vektorDatei, vorgangsText } from './kandidatensuche.js';
import crypto from 'node:crypto';
import type { ElementStand, Vorgang } from './lauf.js';

/** Gleicher Hash wie kandidatensuche.ts (sha1, 12 Zeichen), sonst würde der Eintrag nie wiedergefunden. */
const hash = (t: string) => crypto.createHash('sha1').update(t).digest('hex').slice(0, 12);

export type Einbetter = (texte: string[]) => Promise<number[][] | null>;

export async function vorgangIndexNachfuehren(zustand: string, kennung: string, einbetten: Einbetter): Promise<string> {
  const { rows } = await query<{ daten: Vorgang }>(`SELECT daten FROM sek_vorgaenge WHERE id = $1`, [kennung]);
  const v = rows[0]?.daten;
  if (!v) return 'Vorgang nicht gefunden';
  const { rows: er } = await query<{ daten: ElementStand }>(`SELECT daten FROM sek_elemente WHERE id = ANY($1::text[])`, [v.elemente ?? []]);
  const el: Record<string, ElementStand> = {};
  for (const r of er) el[r.daten.kennung] = r.daten;
  const text = vorgangsText({ ...v, elemente: v.elemente ?? [] } as any, el as any);
  const speicher = new VektorSpeicher(vektorDatei(zustand));
  if (speicher.hole(kennung, hash(text))) return 'Suchindex aktuell (Text unverändert; Status wirkt live)';
  const r = await einbetten([text]);
  if (!r?.[0]) return 'Suchvektor folgt beim nächsten Lauf (Einbettungsdienst nicht erreichbar)';
  speicher.setze(kennung, hash(text), r[0]);
  speicher.sichern();
  return 'Suchvektor sofort nachgeführt';
}

/** Standard für den Betrieb: lokaler Einbettungsdienst von Hans Dampf, 10 s Zeitlimit. */
export function standardIndex(zustand: string): (kennung: string) => Promise<string> {
  return async (kennung) => {
    const { einbetten } = await import('../hans-dampf/einbettung.js');
    return vorgangIndexNachfuehren(zustand, kennung, async (t) => (await einbetten(t, 10_000).catch(() => null))?.vektoren ?? null);
  };
}
