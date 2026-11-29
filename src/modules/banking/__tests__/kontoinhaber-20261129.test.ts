/**
 * banking/kontoinhaber-20261129.test.ts — Owner-Auftrag 29.11.2026 19:36
 * („Konten nach Kontoinhaber trennen"). Der Sidecar liefert seit dem 29.11. den
 * Inhaber laut Bank. Er fuellt nur ein LEERES Feld; ein gesetzter Inhaber bleibt.
 * Test-Datenbank (C1), kein Bankkontakt.
 */
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { setupTestDb } from './test-db-setup.js';

process.env.BANKING_ENCRYPTION_KEY = 'a'.repeat(64);
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'inhaber-'));
process.env.BANKING_INHABER_DATEI = path.join(TMP, 'abweichungen.json');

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

describe('Inhaberabweichung melden (Owner 29.11.2026 20:09)', () => {
  const lies = () => JSON.parse(fs.readFileSync(process.env.BANKING_INHABER_DATEI!, 'utf8'));
  test('Normalisierung: KSK „Bickel / Jürgen“ = „Jürgen Bickel“; Anrede und Großschrift egal', async () => {
    const { gleicherInhaber } = await import('../inhaber.js');
    expect(gleicherInhaber('Bickel / Jürgen', 'Jürgen Bickel')).toBe(true);
    expect(gleicherInhaber('LA PERLA GMBH', 'La Perla GmbH')).toBe(true);
    expect(gleicherInhaber('Herrn Juergen Bickel', 'Jürgen Bickel')).toBe(true);
    expect(gleicherInhaber('Claudia Link', 'Jürgen Bickel (zahlt)')).toBe(false);
    expect(gleicherInhaber('Jürgen Bickel', 'Jürgen Bickel (zahlt)')).toBe(true);
  });

  test('abweichender Bankwert: nicht überschrieben, einmal gemeldet, Audit; gleiche Abweichung nicht erneut', async () => {
    const { upsertInstitution, upsertAccount } = await import('../store.js');
    const { offeneAbweichungen, markiereGemeldet } = await import('../inhaber.js');
    const { query } = await import('../../../shared/db/index.js');
    const inst = await upsertInstitution('64350070', 'Testbank', null, 'https://example.com/fints');
    const iban = 'DE00643500700000004413';
    const a0 = await upsertAccount(inst.id, iban, 'Darlehen', { ownerName: 'La Perla GmbH' });
    const a = await upsertAccount(inst.id, iban, 'Darlehen', { ownerName: 'Bickel / Jürgen' });
    expect(a.ownerName).toBe('La Perla GmbH');
    expect(offeneAbweichungen().filter((x) => x.kontoId === a0.id).map((x) => x.endziffern)).toEqual(['4413']);
    const { rows } = await query(`SELECT count(*)::int n FROM audit_log WHERE action = 'account.owner_mismatch' AND entity_id = $1`, [String(a0.id)]);
    expect(rows[0].n).toBe(1);
    markiereGemeldet(offeneAbweichungen());
    await upsertAccount(inst.id, iban, 'Darlehen', { ownerName: 'BICKEL / JÜRGEN' });
    expect(offeneAbweichungen().filter((x) => x.kontoId === a0.id)).toEqual([]);
    const r2 = await query(`SELECT count(*)::int n FROM audit_log WHERE action = 'account.owner_mismatch' AND entity_id = $1`, [String(a0.id)]);
    expect(r2.rows[0].n).toBe(1);
  });

  test('Owner bestätigt eigenen Inhaber: nicht erneut gemeldet; Bankwert übernommen: behoben', async () => {
    const { upsertInstitution, upsertAccount, renameAccount } = await import('../store.js');
    const { offeneAbweichungen } = await import('../inhaber.js');
    const inst = await upsertInstitution('64390130', 'Testbank', null, 'https://example.com/fints');
    const iban = 'DE00643901300000004112';
    const k = await upsertAccount(inst.id, iban, 'Karte', { ownerName: 'Jürgen Bickel (zahlt)' });
    await upsertAccount(inst.id, iban, 'Karte', { ownerName: 'Claudia Link' });
    expect(offeneAbweichungen().some((x) => x.kontoId === k.id)).toBe(true);
    await renameAccount(k.id, { ownerName: 'Jürgen Bickel (zahlt)' }, 'test');
    expect(offeneAbweichungen().some((x) => x.kontoId === k.id)).toBe(false);
    await upsertAccount(inst.id, iban, 'Karte', { ownerName: 'Claudia Link' });
    expect(offeneAbweichungen().some((x) => x.kontoId === k.id)).toBe(false);
    expect(lies().find((x: any) => x.kontoId === k.id).bestaetigt).toBe(true);
    await renameAccount(k.id, { ownerName: 'Claudia Link' }, 'test');
    expect(lies().some((x: any) => x.kontoId === k.id)).toBe(false);
  });

  test('Anzeige: Firmen und Owner im Klartext, andere Privatpersonen nur Initialen', async () => {
    const { inhaberAnzeige } = await import('../inhaber.js');
    expect(inhaberAnzeige('La Perla GmbH')).toBe('La Perla GmbH');
    expect(inhaberAnzeige('Bickel / Jürgen')).toBe('Bickel / Jürgen');
    expect(inhaberAnzeige('Claudia Link')).toBe('Privatperson (C. L.)');
    expect(inhaberAnzeige('Jürgen Bickel / Claudia Link')).toBe('Privatperson (J. B. C. L.)');
  });
});
