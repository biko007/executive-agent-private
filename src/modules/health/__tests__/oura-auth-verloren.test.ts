/**
 * Oura: abgelaufene Anmeldung wird vermerkt und einmal gemeldet (29.12.2026).
 *
 * Befund: Ab 25.12.2026 scheiterte die Erneuerung des abgelaufenen Tokens mit 400, bevor der Abruf
 * begann. Der Fehler wurde nirgends vermerkt; das Lebenszeichen sah keinen Zugangsfehler und das
 * Briefing zeigte keine Owner-Aktion. Echte Test-DB, nur der Oura-Token-Endpunkt ist simuliert.
 */
import { describe, test, expect, beforeAll, afterAll, mock } from 'bun:test';
import { setupTestDb } from './test-db-setup.js';

let cleanup: () => Promise<void>;
let executeOuraSync: typeof import('../oura.js')['executeOuraSync'];
let query: typeof import('../../../shared/db/index.js')['query'];
const echtesFetch = globalThis.fetch;

beforeAll(async () => {
  const ctx = await setupTestDb();
  cleanup = ctx.cleanup;
  ({ executeOuraSync } = await import('../oura.js'));
  ({ query } = await import('../../../shared/db/index.js'));
  await query(`INSERT INTO health_oura_tokens (access_token, refresh_token, expires_at, active, last_sync)
               VALUES ('a', 'r', now() - interval '1 day', true, now() - interval '4 days')`);
  globalThis.fetch = (async () => new Response(
    JSON.stringify({ status: 400, error: 'invalid_request', error_description: 'Invalid request' }),
    { status: 400 })) as any;
});

afterAll(async () => {
  globalThis.fetch = echtesFetch;
  await cleanup();
});

describe('Oura-Anmeldung abgelaufen', () => {
  test('Erneuerung scheitert vor dem Abruf: Fehler vermerkt, Owner einmal gemeldet', async () => {
    const send = mock(async () => ({}));
    const abruf = mock(async () => ({ total: 0, newCount: 0 }));
    await expect(executeOuraSync('id', 'secret', Date.now(), abruf, send, 'chat')).rejects.toThrow(/refresh failed/);
    expect(abruf).not.toHaveBeenCalled();
    const { rows } = await query(`SELECT last_sync_error FROM health_oura_tokens WHERE active = true`);
    expect(String(rows[0].last_sync_error)).toMatch(/^Anmeldung abgelaufen/);
    // Das Lebenszeichen erkennt daran einen Zugangsfehler (→ Owner-Aktion im Briefing).
    expect(/401|403|invalid_grant|invalid.token|expired|abgelaufen|unauthori[sz]ed|OAuthException|token/i.test(rows[0].last_sync_error)).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);

    // Nächster Lauf: wieder vermerkt, aber keine zweite Telegram-Meldung.
    await expect(executeOuraSync('id', 'secret', Date.now(), abruf, send, 'chat')).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
