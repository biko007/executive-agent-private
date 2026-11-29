/**
 * banking/kontoinhaber-20261129.test.ts — Owner-Auftrag 29.11.2026 19:36
 * („Konten nach Kontoinhaber trennen"). Der Sidecar liefert seit dem 29.11. den
 * Inhaber laut Bank. Er fuellt nur ein LEERES Feld; ein gesetzter Inhaber bleibt.
 * Test-Datenbank (C1), kein Bankkontakt.
 */
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { setupTestDb } from './test-db-setup.js';

process.env.BANKING_ENCRYPTION_KEY = 'a'.repeat(64);

let cleanup: () => Promise<void>;
beforeAll(async () => { cleanup = (await setupTestDb()).cleanup; });
afterAll(async () => { if (cleanup) await cleanup(); });

describe('Kontoinhaber aus FinTS', () => {
  test('leerer Inhaber wird aus der Bank gefuellt, mit Audit', async () => {
    const { upsertInstitution, upsertAccount } = await import('../store.js');
    const { query } = await import('../../../shared/db/index.js');
    const inst = await upsertInstitution('64390130', 'Testbank', null, 'https://example.com/fints');
    const iban = 'DE00643901300000000001';
    await upsertAccount(inst.id, iban, 'Testkonto', {});
    const a = await upsertAccount(inst.id, iban, 'Testkonto', { ownerName: 'Jürgen Bickel' });
    expect(a.ownerName).toBe('Jürgen Bickel');
    const { rows } = await query(`SELECT count(*)::int n FROM audit_log WHERE action = 'account.owner_from_fints' AND entity_id = $1`, [String(a.id)]);
    expect(rows[0].n).toBe(1);
  });

  test('gesetzter Inhaber bleibt, auch wenn die Bank etwas anderes meldet', async () => {
    const { upsertInstitution, upsertAccount } = await import('../store.js');
    const inst = await upsertInstitution('64390130', 'Testbank', null, 'https://example.com/fints');
    const iban = 'DE00643901300000000002';
    await upsertAccount(inst.id, iban, 'Karte', { ownerName: 'Jürgen Bickel (zahlt)' });
    const a = await upsertAccount(inst.id, iban, 'Karte', { ownerName: 'Claudia Link' });
    expect(a.ownerName).toBe('Jürgen Bickel (zahlt)');
  });

  test('ohne Inhaber von der Bank bleibt das Feld leer (nie geraten)', async () => {
    const { upsertInstitution, upsertAccount } = await import('../store.js');
    const inst = await upsertInstitution('64350070', 'Testbank', null, 'https://example.com/fints');
    const a = await upsertAccount(inst.id, 'DE00643500700000000003', 'Stromkonto MG24 (…0003)', {});
    expect(a.ownerName).toBeNull();
  });
});
