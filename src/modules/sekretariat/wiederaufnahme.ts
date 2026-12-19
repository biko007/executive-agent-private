/**
 * sekretariat/wiederaufnahme — Post, die nur an einer KI-Sperre gescheitert ist, wird nachgeholt
 * (Befund 19.12.2026, Owner-Screenshot „Nicht zugeordnet“: 17 Eingänge vom 18.12. mit „KI 3× nicht bewertbar“).
 *
 * Ursache damals: Das Anthropic-Monatslimit („You have reached your specified API usage limits“) lehnte jeden Aufruf
 * zwischen 00:07 und 06:07 UTC ab. Der Guthaben-Alarm (shared/ki-sperre.ts), der eine Sperre nicht als Fehlversuch zählt,
 * ging erst um 07:27 UTC live. Bis dahin galt jede Ablehnung als Fehlversuch; nach drei Läufen stand die Mail auf
 * `netz` („KI 3× nicht bewertbar“) und der Inhalt (`wartend`) war verworfen. Kein Lauf holte sie wieder:
 * die Postfächer werden nur seit dem letzten Lauf gelesen.
 *
 * Seitdem gilt: Ein Element auf `netz`, dessen letzter Fehler eine Abrechnungs-/Kontosperre war und das nie bewertet
 * wurde, holt der Stundenlauf aus dem Original (nur lesend) neu und bewertet es wie neue Post. Ein gewöhnlicher
 * KI-Fehler (Format, Zeitüberschreitung) bleibt wie bisher eine sichtbare Einzelmeldung.
 */
import { abrechnungsSperre, istSperreFehler } from '../../shared/ki-sperre.js';
import type { Element } from './element.js';

interface Stand {
  kennung: string; typ: string; quelle: string; datum: string; titel?: string; von?: string;
  status: string; fehler?: string | null; bewertung?: unknown; messageId?: string; threadIds?: string[];
}
interface Original { titel?: string; von?: string; text?: string; anhaenge: Array<{ name: string }> }

/** Ist das Element nur an einer KI-Sperre gescheitert (nie bewertet, letzter Fehler = Sperre)? */
export function sperrFolge(st: Stand | undefined): boolean {
  if (!st || st.status !== 'netz' || st.bewertung || !st.fehler) return false;
  const f = String(st.fehler);
  if (istSperreFehler(f)) return true;
  /* Alter Fehlertext vor dem Guthaben-Alarm: „Anthropic 400: {…}“ – Status aus dem Text, sonst 400. */
  const status = Number(/Anthropic (\d{3})/.exec(f)?.[1] ?? 400);
  return abrechnungsSperre(status, f) !== null;
}

/**
 * Elemente für die Wiederaufnahme aus dem Original bauen (höchstens `max` je Lauf, älteste zuerst).
 * Nicht abrufbare Originale bleiben stehen und kommen im nächsten Lauf wieder dran.
 * Nur Mails: Dateien bringt der Register-Abgleich (dokNachzuegler) ohnehin erneut.
 */
export async function sperrFolgenHolen(elemente: Record<string, Stand>, holen: (st: Stand) => Promise<Original>,
  o: { max?: number } = {}): Promise<{ elemente: Element[]; fehler: string[]; offen: number }> {
  const ziele = Object.values(elemente).filter((st) => st.typ === 'mail' && sperrFolge(st))
    .sort((a, b) => String(a.datum).localeCompare(String(b.datum)));
  const raus: Element[] = [];
  const fehler: string[] = [];
  for (const st of ziele.slice(0, o.max ?? 40)) {
    try {
      const a = await holen(st);
      raus.push({
        typ: 'mail', kennung: st.kennung, quelle: st.quelle as Element['quelle'], datum: st.datum, titel: a.titel ?? st.titel ?? '',
        von: String(a.von ?? st.von ?? '').toLowerCase(), text: a.text ?? '', anhaenge: a.anhaenge.map((x) => x.name),
        messageId: st.messageId, threadIds: st.threadIds,
      } as Element);
    } catch (x: any) {
      fehler.push(`${st.kennung}: Original nicht abrufbar (${String(x?.message ?? x).slice(0, 80)}) — nächster Lauf`);
    }
  }
  return { elemente: raus, fehler, offen: ziele.length };
}
