/**
 * sekretariat/spam-postfach — Mail in den Spam-Ordner verschieben und zurück (Owner-Auftrag 22.12.2026 16:56, Punkt 4).
 *
 * Einzige schreibende Postfach-Stelle des Sekretariats, nur auf Owner-Klick „Spam“ bzw. „Kein Spam“: verschieben, nie löschen,
 * nie markieren, nie senden (statischer Test `spam.test.ts`). Suchen und Lesen kommen aus original.ts (nur lesend).
 */
import { graphToken } from '../../shared/m365/index.js';
import type { ElementStand } from './lauf.js';
import { MAIL_GRAPH, graphMailId, mitImap, imapFindeAuchSpam, imapJunkOrdner, imapSucheIn, OriginalFehler } from './original.js';

const GRAPH = 'https://graph.microsoft.com/v1.0';
const env = (k: string) => process.env[k] ?? '';

async function graphVerschieben(postfach: string, id: string, ziel: string): Promise<void> {
  const token = await graphToken(env('M365_TENANT_ID'), env('M365_CLIENT_ID'), env('M365_CLIENT_SECRET'));
  const r = await fetch(`${GRAPH}/users/${encodeURIComponent(postfach)}/messages/${encodeURIComponent(id)}/move`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ destinationId: ziel }), signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new OriginalFehler(502, 'QUELLE', `Graph ${r.status}`);
}

/**
 * Mail in den Spam-Ordner verschieben (`hin`) bzw. zurück in den Posteingang (`zurueck`). Ergebnis in Klartext für die
 * Spam-Liste: „ja“, „schon im Spam“ oder „nicht möglich: …“. Wirft nicht.
 */
export async function spamOrdner(e: ElementStand, richtung: 'hin' | 'zurueck'): Promise<string> {
  try {
    if (richtung === 'hin' && /\[Spam\/Papierkorb\]/.test(String((e as any).ordner ?? ''))) return 'schon im Spam';
    const postfach = MAIL_GRAPH[e.quelle]?.();
    if (postfach) {
      if (richtung === 'hin') { await graphVerschieben(postfach, await graphMailId(postfach, String(e.messageId ?? '')), 'junkemail'); return 'ja'; }
      /* Zurück: die Mail liegt im Junk-Ordner; die Suche über alle Nachrichten des Postfachs findet sie dort. */
      await graphVerschieben(postfach, await graphMailId(postfach, String(e.messageId ?? '')), 'inbox');
      return 'ja';
    }
    if (!['yahoo', 'gmail', 'gmx'].includes(e.quelle)) return 'nicht möglich: keine Mail';
    return await mitImap(e.quelle, async (c) => {
      const junk = await imapJunkOrdner(c);
      if (!junk) return 'nicht möglich: kein Spam-Ordner im Postfach';
      let pfad: string; let uid: string | null;
      if (richtung === 'hin') { const ort = await imapFindeAuchSpam(c, e, junk); pfad = ort.pfad; uid = ort.uid; }
      else { pfad = junk; uid = await imapSucheIn(c, junk, e); if (!uid) return 'nicht möglich: Mail nicht im Spam-Ordner'; }
      if (richtung === 'hin' && pfad === junk) return 'schon im Spam';
      const sperre = await c.getMailboxLock(pfad);
      try {
        const ok = await c.messageMove(uid!, richtung === 'hin' ? junk : 'INBOX', { uid: true });
        return ok ? 'ja' : 'nicht möglich: Server lehnte ab';
      } finally { sperre.release(); }
    });
  } catch (x: any) {
    return `nicht möglich: ${String(x?.message ?? x).slice(0, 80)}`;
  }
}
