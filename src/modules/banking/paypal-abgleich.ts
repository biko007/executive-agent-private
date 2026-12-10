/**
 * banking/paypal-abgleich — PayPal-Zeile ↔ Bank-/Kartenlastschrift (Owner-Kernregel 10.12.2026, PayPal-Auftrag).
 *
 * PayPal (Privatkonto, Guthaben immer 0) zieht jede Zahlung per „Bankgutschrift auf PayPal-Konto“ vom hinterlegten Konto ein
 * und zahlt Rückzahlungen per „Von Nutzer eingeleitete Abbuchung“ zurück (beide Code UEBERTRAG im Import). Die Bank sieht
 * dieselbe Geldbewegung als „PayPal Europe …“ – meist 0 bis 5 Tage später (Wochenende). Diese Bankzeile zählt; die
 * PayPal-Zeile liefert Händler, Rechnungsnummer und PayPal-Code (Anreicherung in `sekretariat/bewegungen.ts`).
 *
 * Zuordnung eindeutig und vorsichtig: gleicher Betrag mit umgekehrtem Vorzeichen, Bankdatum 0–6 Tage nach dem PayPal-Datum,
 * Bankzeile erwähnt PayPal, nächstes Datum zuerst, jede Bankzeile höchstens einmal. Gespeichert wird die Bank-ID im
 * `raw_payload.bank_umsatz` der PayPal-Ausgleichszeile (eigene Importzeile, keine Bankdaten verändert). Läuft stündlich,
 * weil die Lastschrift oft erst nach dem PayPal-Export gebucht wird.
 */
import { query } from '../../shared/db/index.js';
import { log as auditLog } from '../../shared/audit/index.js';

export const PAYPAL_KONTO_KENNUNG = 'PAYPAL-1';
export const MAX_TAGE = 6;

export interface PpZeile { id: number; datum: string; betrag: number }
export interface BankZeile { id: number; datum: string; betrag: number }

const tage = (von: string, bis: string) => Math.round((Date.parse(`${bis}T12:00:00Z`) - Date.parse(`${von}T12:00:00Z`)) / 864e5);

/** Reine Zuordnung PayPal-Ausgleich → Bankzeile. `belegt`: bereits verknüpfte Bank-IDs. */
export function ordneZu(pp: PpZeile[], bank: BankZeile[], belegt = new Set<number>()): Map<number, number> {
  const aus = new Map<number, number>();
  const frei = new Set(bank.map((b) => b.id).filter((id) => !belegt.has(id)));
  for (const p of [...pp].sort((a, b) => a.datum.localeCompare(b.datum) || a.id - b.id)) {
    const kandidaten = bank
      .filter((b) => frei.has(b.id) && Math.abs(b.betrag + p.betrag) < 0.005)
      .map((b) => ({ b, t: tage(p.datum, b.datum) }))
      .filter((x) => x.t >= 0 && x.t <= MAX_TAGE)
      .sort((x, y) => x.t - y.t || x.b.id - y.b.id);
    if (!kandidaten.length) continue;
    aus.set(p.id, kandidaten[0].b.id);
    frei.delete(kandidaten[0].b.id);
  }
  return aus;
}

/** Verknüpft offene PayPal-Ausgleichszeilen mit ihrer Bank-/Kartenlastschrift. Gibt Zähler zurück. */
export async function paypalAbgleich(o: { actor?: string; probe?: boolean } = {}): Promise<{ offen: number; neu: number; ohne: number }> {
  const datum = (d: Date | string) => new Date(d).toISOString().slice(0, 10);
  const { rows: pp } = await query<{ id: string; booking_date: Date; amount: string }>(
    `SELECT t.id, t.booking_date, t.amount FROM banking_transactions t JOIN banking_accounts a ON a.id = t.account_id
      WHERE a.iban = $1 AND t.transaction_code = 'UEBERTRAG' AND NOT (t.raw_payload ? 'bank_umsatz')`, [PAYPAL_KONTO_KENNUNG]);
  if (!pp.length) return { offen: 0, neu: 0, ohne: 0 };
  const { rows: bank } = await query<{ id: string; booking_date: Date; amount: string }>(
    `SELECT t.id, t.booking_date, t.amount FROM banking_transactions t JOIN banking_accounts a ON a.id = t.account_id
      WHERE a.iban <> $1 AND t.duplicate_of IS NULL AND coalesce(a.account_type, '') <> 'familie'
        AND (t.counterparty_name ILIKE '%paypal%' OR t.reference ILIKE '%paypal%')
        AND t.booking_date >= (SELECT min(booking_date) FROM banking_transactions x JOIN banking_accounts y ON y.id = x.account_id WHERE y.iban = $1)`,
    [PAYPAL_KONTO_KENNUNG]);
  const { rows: belegt } = await query<{ id: string }>(
    `SELECT t.raw_payload->>'bank_umsatz' AS id FROM banking_transactions t JOIN banking_accounts a ON a.id = t.account_id
      WHERE a.iban = $1 AND t.raw_payload ? 'bank_umsatz'`, [PAYPAL_KONTO_KENNUNG]);
  const zu = ordneZu(
    pp.map((r) => ({ id: Number(r.id), datum: datum(r.booking_date), betrag: Number(r.amount) })),
    bank.map((r) => ({ id: Number(r.id), datum: datum(r.booking_date), betrag: Number(r.amount) })),
    new Set(belegt.map((r) => Number(r.id))));
  if (!o.probe) {
    for (const [ppId, bankId] of zu) {
      await query(`UPDATE banking_transactions SET raw_payload = raw_payload || jsonb_build_object('bank_umsatz', $2::bigint), updated_at = now() WHERE id = $1`, [ppId, bankId]);
    }
    if (zu.size) {
      await auditLog({ actor: o.actor ?? 'paypal-abgleich', module: 'banking', action: 'paypal.bank-verknuepft', entityType: 'banking_transaction',
        entityId: PAYPAL_KONTO_KENNUNG, after: { paare: zu.size }, source: 'job' });
    }
  }
  return { offen: pp.length, neu: zu.size, ohne: pp.length - zu.size };
}
