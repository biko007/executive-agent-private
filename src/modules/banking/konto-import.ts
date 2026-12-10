/**
 * banking/konto-import — normierte Zeilen (PayPal, Revolut; `fremd-csv.ts`) nach banking_transactions
 * (Owner-Freigabe 10.12.2026, Punkt 3b). Duplikatsicher über (Konto, Schlüssel) mit ON CONFLICT DO NOTHING.
 *
 * Konto: eigenes Institut ohne FinTS (fints_url leer → kein Abruf, Wochencheck „nur Datei“). Inhaber bleibt leer
 * („Zuordnung offen“) — nie aus der Bezeichnung raten (Regel „Banking nach Kontoinhaber“). Kein Kontostand.
 * Erstimport eines neuen Kontos: imported_at = Buchungsdatum für Zeilen älter als 7 Tage. WARUM: Der Wochencheck
 * meldet „große Abflüsse“ nach Importzeit; ein Jahr Rückimport wäre sonst lauter neue Großbeträge. Die echte
 * Importzeit steht in raw_payload.importiert_am. Nichts wird gebucht, gezahlt oder gelöscht.
 */
import { getClient } from '../../shared/db/index.js';
import * as audit from '../../shared/audit/index.js';
import type { LeseErgebnis } from './fremd-csv.js';

export interface KontoDef { quelle: string; blz: string; institut: string; iban: string; anzeige: string; typ: string }

export const PAYPAL_KONTO: KontoDef = { quelle: 'paypal_csv_import', blz: 'PAYPAL', institut: 'PayPal (CSV-Export)', iban: 'PAYPAL-1', anzeige: 'PayPal', typ: 'wallet' };
export const REVOLUT_KONTO: KontoDef = { quelle: 'revolut_csv_import', blz: 'REVOLUT', institut: 'Revolut (CSV-Export)', iban: 'REVOLUT-GIRO-1', anzeige: 'Revolut Giro', typ: 'checking' };

export interface NormImportErgebnis { gelesen: number; neu: number; vorhanden: number; uebersprungen: Record<string, number>; kontoAngelegt: boolean; konto: number | null }

export async function importiereNormiert(k: KontoDef, e: LeseErgebnis, herkunft: string, sha256: string,
  opt: { probe?: boolean; actor?: string; jetzt?: Date } = {}): Promise<NormImportErgebnis> {
  const jetzt = opt.jetzt ?? new Date();
  const c = await getClient();
  const erg: NormImportErgebnis = { gelesen: e.zeilen.length, neu: 0, vorhanden: 0, uebersprungen: e.uebersprungen, kontoAngelegt: false, konto: null };
  try {
    await c.query('BEGIN');
    let konto = (await c.query(`SELECT id FROM banking_accounts WHERE iban = $1`, [k.iban])).rows[0];
    if (!konto) {
      erg.kontoAngelegt = true;
      let inst = (await c.query(`SELECT id FROM banking_institutions WHERE blz = $1`, [k.blz])).rows[0];
      if (!inst) inst = (await c.query(`INSERT INTO banking_institutions (blz, name, fints_url) VALUES ($1, $2, '') RETURNING id`, [k.blz, k.institut])).rows[0];
      konto = (await c.query(
        `INSERT INTO banking_accounts (institution_id, iban, account_type, display_name, currency, status) VALUES ($1, $2, $3, $4, 'EUR', 'active') RETURNING id`,
        [inst.id, k.iban, k.typ, k.anzeige])).rows[0];
    }
    erg.konto = Number(konto.id);
    const grenze = new Date(jetzt.getTime() - 7 * 86400000).toISOString().slice(0, 10);
    for (const z of e.zeilen) {
      const importiert = erg.kontoAngelegt && z.datum < grenze ? `${z.datum}T12:00:00Z` : jetzt.toISOString();
      const raw = { quelle: k.quelle, herkunft, datei_sha256: sha256, importiert_am: jetzt.toISOString(), ...z.roh };
      const r = await c.query(
        `INSERT INTO banking_transactions (account_id, bank_transaction_id, booking_date, value_date, amount, currency, counterparty_name,
                                           reference, transaction_code, raw_payload, source, imported_at)
         VALUES ($1, $2, $3, $3, $4, 'EUR', $5, $6, $7, $8::jsonb, $9, $10) ON CONFLICT (account_id, bank_transaction_id) DO NOTHING RETURNING id`,
        [konto.id, z.schluessel, z.datum, z.betrag, z.gegenueber, z.zweck, z.code, JSON.stringify(raw), k.quelle, importiert]);
      if (r.rows[0]) erg.neu++; else erg.vorhanden++;
    }
    if (opt.probe) { await c.query('ROLLBACK'); return erg; }
    await c.query('COMMIT');
    await audit.log({ actor: opt.actor ?? 'cc', module: 'banking', action: `${k.quelle}.import`, entityType: 'banking_account', entityId: String(konto.id),
      after: { herkunft, datei_sha256: sha256, gelesen: erg.gelesen, neu: erg.neu, vorhanden: erg.vorhanden, uebersprungen: erg.uebersprungen, kontoAngelegt: erg.kontoAngelegt },
      source: opt.actor === 'bankordner' ? 'bankordner-lauf' : 'konto-import' });
    return erg;
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  } finally {
    c.release();
  }
}
