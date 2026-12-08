/**
 * gmx-test — Verbindungstest GMX Eltern (Owner-Auftrag 08.12.2026), nur lesend.
 * Gibt NUR aus: Login ok, Anzahl Ordner, Anzahl Mails — keine Betreffs, Absender oder Inhalte,
 * nie Zugangsdaten. Exit 1 bei Fehler.
 */
import { ImapFlow } from 'imapflow';

const env = (k: string) => (process.env[k] ?? '').trim();
if (!env('GMX_USER') || !env('GMX_PASSWORD')) { console.error('GMX_USER/GMX_PASSWORD fehlen.'); process.exit(1); }
const c = new ImapFlow({
  host: env('GMX_IMAP_HOST') || 'imap.gmx.net', port: Number(env('GMX_IMAP_PORT') || 993), secure: true,
  auth: { user: env('GMX_USER'), pass: env('GMX_PASSWORD') }, logger: false, socketTimeout: 60_000,
});
c.on('error', () => { /* der laufende Befehl wirft selbst */ });
try {
  await c.connect();
  const ordner = (await c.list()).filter((o) => !o.flags?.has('\\Noselect'));
  let mails = 0;
  for (const o of ordner) {
    /* STATUS liest nur Zähler, öffnet den Ordner nicht. */
    try { mails += (await c.status(o.path, { messages: true })).messages ?? 0; } catch { /* Ordner ohne STATUS */ }
  }
  console.log(`✅ Login ok — ${ordner.length} Ordner, ${mails} Mails`);
  await c.logout();
} catch (e: any) {
  /* Nur die Art des Fehlers, nie Zugangsdaten (ImapFlow nennt sie nicht in der Meldung). */
  const art = e?.authenticationFailed ? 'Login abgelehnt' : (e?.code === 'ENOTFOUND' || e?.code === 'ECONNREFUSED' || e?.code === 'ETIMEDOUT') ? 'Server nicht erreichbar' : 'Fehler';
  const code = e?.serverResponseCode ? ` [${e.serverResponseCode}]` : '';
  console.error(`❌ ${art}${code}: ${String(e?.responseText ?? e?.message ?? e).slice(0, 160)}`);
  process.exit(1);
}
