/**
 * C1 an der Quelle (08.12.2026): Der gemeinsame Pool verweigert unter einem Testlauf jede
 * Datenbank außer openclaw_test_* — auch wenn ein Test direkt mit `bun test` gestartet wird.
 * Anlass: Testvorgänge in der Produktiv-Akte vom 04.12.2026.
 */
import { describe, expect, test, afterEach } from 'bun:test';

const vorher = process.env.POSTGRES_URL;
afterEach(() => { process.env.POSTGRES_URL = vorher; });

async function frischerPool(url: string) {
  process.env.POSTGRES_URL = url;
  // Neues Modul je Fall: der Pool wird beim ersten Zugriff festgehalten.
  const m = await import(`../index.ts?fall=${Math.random()}`);
  return () => m.getPool();
}

describe('Pool-Sperre im Testlauf', () => {
  test('openclaw_core wird verweigert', async () => {
    const hol = await frischerPool('postgres://u:p@127.0.0.1:5432/openclaw_core');
    expect(hol).toThrow(/Testlauf ohne Test-Datenbank verweigert/);
  });
  test('beliebige andere Datenbank wird verweigert', async () => {
    const hol = await frischerPool('postgres://u:p@127.0.0.1:5432/irgendwas');
    expect(hol).toThrow(/openclaw_test_/);
  });
  test('openclaw_test_* ist erlaubt (Verbindung wird erst bei der Abfrage aufgebaut)', async () => {
    const hol = await frischerPool('postgres://u:p@127.0.0.1:5432/openclaw_test_pool_guard');
    const pool = hol();
    expect(pool).toBeTruthy();
    await pool.end();
  });
});
