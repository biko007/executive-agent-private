/**
 * familie/routes — GET /api/familie?monat=YYYY-MM für den Dashboard-Reiter „Familie“.
 *
 * Nur lesend. Auth: Bearer CORE_SERVICE_TOKEN wie alle Core-Modulrouten; das Dashboard
 * ruft über proxyToCore hinter seiner Sitzungsprüfung. Antwort enthält nur Endziffern.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { query as dbQuery } from '../../shared/db/index.js';
import {
  ladeFamilie, ladeUmsaetze, monatsuebersicht,
  type FamKonto, type FamUmsatz, type FamilieDaten, type PersonMonat,
} from './kern.js';

function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

/**
 * Umsätze der Konten, die der Owner selbst führt (Claudias Karte, `quelle: 'jb-konto'`),
 * nur LESEN aus banking_transactions. Alle anderen aus der Familienablage.
 */
async function jbKontoUmsaetze(bankAccountId: number): Promise<{ saldo: number | null; saldoDatum: string | null; umsaetze: FamUmsatz[] }> {
  const konto = (await dbQuery<{ current_balance: string | null; last_sync_at: Date | null }>(
    `SELECT current_balance, last_sync_at FROM banking_accounts WHERE id = $1`, [bankAccountId])).rows[0];
  const { rows } = await dbQuery<{ id: string; d: string; amount: string; counterparty_name: string | null; reference: string | null }>(
    `SELECT id::text, coalesce(value_date, booking_date)::date::text AS d, amount, counterparty_name, reference
       FROM banking_transactions WHERE account_id = $1 AND duplicate_of IS NULL
        AND coalesce(value_date, booking_date) >= now() - interval '400 days'`, [bankAccountId]);
  return {
    saldo: konto?.current_balance == null ? null : Number(konto.current_balance),
    saldoDatum: konto?.last_sync_at ? new Date(konto.last_sync_at).toISOString().slice(0, 10) : null,
    umsaetze: rows.map((r) => ({ id: r.id, datum: r.d, betrag: Number(r.amount), gegenpartei: r.counterparty_name ?? '', zweck: (r.reference ?? '').slice(0, 300) })),
  };
}

/** Übersicht eines Monats, mit vorgeladenen Umsätzen (auch fürs Abendbriefing). */
export async function ladeFamilienUebersicht(monat: string, daten: FamilieDaten | null = ladeFamilie()): Promise<PersonMonat[] | null> {
  if (!daten) return null;
  const vorab = new Map<string, { saldo: number | null; saldoDatum: string | null; umsaetze: FamUmsatz[] }>();
  for (const k of daten.konten) {
    if (k.quelle === 'jb-konto' && k.bankAccountId) vorab.set(k.kennung, await jbKontoUmsaetze(k.bankAccountId));
    else if (k.quelle === 'fints') vorab.set(k.kennung, ladeUmsaetze(k.kennung));
  }
  const ue = monatsuebersicht(daten, monat, (k: FamKonto) => vorab.get(k.kennung) ?? { saldo: null, saldoDatum: null, umsaetze: [] });
  /* Volle IBAN zur Anzeige aus banking_accounts (Owner 24.12.2026: Klartext statt Endziffern); ohne Verknüpfung bleibt es bei den Endziffern. */
  const ids = daten.konten.map((k) => k.bankAccountId).filter((x): x is number => typeof x === 'number');
  if (ids.length) {
    const iban = new Map<number, string>();
    try {
      for (const r of (await dbQuery<{ id: number; iban: string | null }>(`SELECT id, iban FROM banking_accounts WHERE id = ANY($1::int[])`, [ids])).rows)
        if (r.iban) iban.set(Number(r.id), String(r.iban).replace(/\s/g, ''));
    } catch { /* ohne Tabelle (Test-DB): Endziffern */ }
    const jeKennung = new Map(daten.konten.map((k) => [k.kennung, k.bankAccountId ? iban.get(k.bankAccountId) : undefined]));
    for (const p of ue) for (const k of p.konten) { const i = jeKennung.get(k.kennung); if (i) k.iban = i; }
  }
  return ue;
}

export function registerFamilieHttpRoutes(api: any) {
  const coreServiceToken = process.env.CORE_SERVICE_TOKEN || '';
  api.registerHttpRoute({
    path: '/api/familie',
    auth: 'plugin',
    match: 'prefix',
    handler: async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
      if (!coreServiceToken || (req.headers?.authorization || '') !== `Bearer ${coreServiceToken}`) {
        json(res, 401, { error: 'Unauthorized' });
        return true;
      }
      const url = new URL(req.url ?? '/', 'http://localhost');
      if ((req.method || 'GET').toUpperCase() !== 'GET' || !/^\/api\/familie\/?$/.test(url.pathname)) {
        json(res, 405, { error: 'Familie: nur lesen' });
        return true;
      }
      try {
        const daten = ladeFamilie();
        if (!daten) { json(res, 200, { zustand: 'nicht_eingerichtet' }); return true; }
        const monatParam = url.searchParams.get('monat') || '';
        const monat = /^\d{4}-\d{2}$/.test(monatParam) ? monatParam : new Date().toISOString().slice(0, 7);
        const uebersicht = await ladeFamilienUebersicht(monat, daten);
        json(res, 200, { zustand: 'daten', stand: daten.stand, regel: daten.regel, monat, uebersicht });
      } catch (e: any) {
        console.warn('[familie] Übersicht fehlgeschlagen:', String(e?.message || e).slice(0, 200));
        json(res, 500, { error: 'Übersicht Familie nicht verfügbar' });
      }
      return true;
    },
  });
}
