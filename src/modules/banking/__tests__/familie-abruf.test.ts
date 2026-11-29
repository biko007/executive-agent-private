/**
 * Familienkonten im Abruf nach dem Verbinden (Owner-Auftrag 29.11.2026 18:13).
 * Kernregel: Umsätze der Familie landen NIE in banking_transactions (sonst zählten sie in
 * Mietzuordnung, Buchungsvorschlägen, Burn des Owners), sondern nur in der Familienablage.
 * Test-Datenbank (C1), Sidecar nachgestellt, HOME auf ein Wegwerfverzeichnis.
 */
import { describe, test, expect, beforeAll, afterAll, mock } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setupTestDb } from './test-db-setup.js';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fam-'));
process.env.HOME = home;
process.env.BANKING_ENCRYPTION_KEY = 'a'.repeat(64);

let letzteAnfrage: any = null;
let antwort: any = { konten: [] };
mock.module('../sidecar-client.js', () => {
  class SidecarError extends Error {
    statusCode: number; responseBody: string;
    constructor(m: string, s: number, b: string) { super(m); this.statusCode = s; this.responseBody = b; }
  }
  return {
    SidecarError,
    abrufImDialog: async (p: any) => { letzteAnfrage = p; return antwort; },
    cancelSession: async () => {}, connect: async () => ({}), completeTan: async () => ({}), sync: async () => ({}),
    health: async () => ({ status: 'ok' }), redactClientData: (x: any) => x,
  };
});

let cleanup: () => Promise<void>;
beforeAll(async () => { cleanup = (await setupTestDb()).cleanup; });
afterAll(async () => { if (cleanup) await cleanup(); });

const tx = (key: string, betrag: number, datum: string) => ({
  bank_transaction_id: key, booking_date: datum, value_date: datum, amount: betrag, currency: 'EUR',
  counterparty_name: 'La Perla GmbH', reference: `Miete ${key}`, transaction_code: 'N062',
});

async function aufbau(blz: string) {
  const { upsertInstitution, upsertAccount, createSession, archiveAccount } = await import('../store.js');
  const { query } = await import('../../../shared/db/index.js');
  const inst = await upsertInstitution(blz, `Bank ${blz}`, null, 'https://example.com/fints');
  const eigen = await upsertAccount(inst.id, `DE00${blz}0000000028`, 'Giro', {});
  const familie = await upsertAccount(inst.id, `DE00${blz}0000006009`, 'Familie', {});
  const dritte = await upsertAccount(inst.id, `DE00${blz}0000007777`, 'Dritte', {});
  await archiveAccount(familie.id);
  await archiveAccount(dritte.id);
  await query(`UPDATE banking_accounts SET account_type = 'familie' WHERE id = $1`, [familie.id]);
  const sitzung = await createSession(inst.id, 'U', 'P', 'prod');
  const dir = path.join(home, '.openclaw/workspace/artifacts/personal/familie');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'familie.json'), JSON.stringify({
    schema: 'familie-v1', stand: '2026-11-29', regel: 'getrennt',
    personen: [{ id: 'klaus', name: 'Klaus', rolle: 'Vater', status: 'x' }],
    konten: [{ kennung: 'vb-6009', person: 'klaus', art: 'giro', bezeichnung: 'Giro', endziffern: '6009', quelle: 'fints', bankAccountId: Number(familie.id), saldo: 1, saldoDatum: '2026-11-29' }],
  }));
  return { inst, eigen, familie, dritte, sitzung, dir };
}

describe('Familienkonten im Abruf nach dem Verbinden', () => {
  test('werden mit abgerufen, aber nur in die Familienablage geschrieben — nie in banking_transactions', async () => {
    const { rufeUmsaetzeNachVerbindenAb, abrufMeldung } = await import('../abruf-nach-verbinden.js');
    const { query } = await import('../../../shared/db/index.js');
    const { inst, eigen, familie, dritte, sitzung, dir } = await aufbau('71000001');
    antwort = { konten: [
      { iban: eigen.iban, status: 'ok', balance: null, statement_opening: null, statement_closing: null, transactions: [] },
      { iban: familie.iban, status: 'ok', balance: 4418.07, statement_opening: null, statement_closing: null,
        transactions: [tx('f1', -1360, '2026-11-03'), tx('f2', 727.17, '2026-11-28')] },
    ] };
    const e = await rufeUmsaetzeNachVerbindenAb(sitzung.id, inst.id);
    expect(letzteAnfrage.ausschliessen_ibans).toEqual([dritte.iban]);
    expect(letzteAnfrage.historie_ibans).not.toContain(familie.iban);
    expect(letzteAnfrage.zuletzt_ibans).toEqual([familie.iban]);
    const f = e!.find((x) => x.konto.includes('Familie'))!;
    expect(f).toMatchObject({ konto: '…6009 (Familie)', status: 'familie', umsaetze: 2, neu: 2 });
    const { rows } = await query('SELECT count(*)::int AS n FROM banking_transactions WHERE account_id = $1', [familie.id]);
    expect(rows[0].n).toBe(0);
    const { rows: [k] } = await query('SELECT status, current_balance FROM banking_accounts WHERE id = $1', [familie.id]);
    expect(k.status).toBe('archived');
    expect(k.current_balance).toBeNull();
    const datei = JSON.parse(fs.readFileSync(path.join(dir, 'umsaetze', 'vb-6009.json'), 'utf-8'));
    expect(datei.umsaetze).toHaveLength(2);
    expect(datei.saldo).toBe(4418.07);
    // Telegram-Diät 29.11.2026: Familie als eine Zeile
    expect(abrufMeldung('VB', e)).toContain('Familie: 1 Konto, 2 Umsätze, nur Bereich Familie');
    // zweiter Abruf: nichts doppelt
    const e2 = await rufeUmsaetzeNachVerbindenAb(sitzung.id, inst.id);
    expect(e2!.find((x) => x.konto.includes('Familie'))!.neu).toBe(0);
  });

  test('ein Familienkonto ohne Umsatzabruf lässt den Lauf des Owners nicht scheitern', async () => {
    const { rufeUmsaetzeNachVerbindenAb } = await import('../abruf-nach-verbinden.js');
    const { query } = await import('../../../shared/db/index.js');
    const { inst, eigen, familie, sitzung } = await aufbau('71000002');
    antwort = { konten: [
      { iban: eigen.iban, status: 'ok', balance: null, statement_opening: null, statement_closing: null, transactions: [] },
      { iban: familie.iban, status: 'fehler', balance: null, transactions: [] },
    ] };
    const e = await rufeUmsaetzeNachVerbindenAb(sitzung.id, inst.id);
    expect(e!.find((x) => x.konto.includes('Familie'))!.status).toBe('familie_fehler');
    const { rows: [lauf] } = await query(`SELECT status FROM banking_sync_runs WHERE institution_id = $1 ORDER BY id DESC LIMIT 1`, [inst.id]);
    expect(lauf.status).toBe('SUCCESS_FULL');
  });
});
