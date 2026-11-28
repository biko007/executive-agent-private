/**
 * absender/eingang — Antworten im Hans-Dampf-Postfach fürs Sekretariat lesen.
 *
 * Owner-Nachtrag 28.11.2026, 22:53: hans.dampf@bikolino.com ist das
 * Kategorie-B-Postfach; das Sekretariat liest dort eingehende Antworten.
 * Nur lesend: ein GET auf den Posteingang, kein Verschieben, kein
 * Lesevermerk (Graph setzt `isRead` bei GET nicht).
 */
import { kurzId } from '../mail-register/relevanz.js';
import type { Element } from '../sekretariat/element.js';

export type GraphGet = (url: string) => Promise<any>;

/** Quelle im Sekretariat/Register. */
export const HANS_DAMPF_QUELLE = 'hans-dampf';

/** HTML grob zu Text (für den Bewertungstext, 3.000 Zeichen). */
export function htmlText(html: string): string {
  return String(html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/p>|<\/div>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Posteingang seit `seitIso`, ohne bereits Bekanntes, als Sekretariat-Elemente. */
export async function hansDampfEingang(get: GraphGet, postfach: string, seitIso: string, bekannt: (k: string) => boolean): Promise<Element[]> {
  const raus: Element[] = [];
  let url: string | null = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(postfach)}/mailFolders/inbox/messages`
    + `?$select=internetMessageId,conversationId,subject,from,receivedDateTime,body,hasAttachments&$top=50&$orderby=receivedDateTime desc`
    + `&$filter=${encodeURIComponent(`receivedDateTime ge ${seitIso}`)}`;
  for (let seite = 0; url && seite < 5; seite++) {
    const j: any = await get(url);
    for (const m of j?.value ?? []) {
      const mid = String(m.internetMessageId || '').trim();
      if (!mid) continue;
      const kennung = kurzId(mid);
      if (bekannt(kennung) || raus.some((x) => x.kennung === kennung)) continue;
      raus.push({
        typ: 'mail', kennung, quelle: HANS_DAMPF_QUELLE, datum: String(m.receivedDateTime || ''), titel: String(m.subject || ''),
        von: String(m.from?.emailAddress?.address || '').toLowerCase(), vonName: String(m.from?.emailAddress?.name || ''),
        text: htmlText(m.body?.contentType === 'html' ? m.body?.content : String(m.body?.content || '')).slice(0, 3000),
        messageId: mid, threadIds: m.conversationId ? [String(m.conversationId)] : [], ordner: 'Posteingang hans.dampf@', kopf: {},
      });
    }
    url = j?.['@odata.nextLink'] ?? null;
  }
  return raus;
}
