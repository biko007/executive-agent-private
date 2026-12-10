#!/usr/bin/env bun
/**
 * kreditkarte-import — Kartenumsätze aus dem CSV-Export des Kartenausstellers nach banking_transactions
 * (Owner-Freigabe 10.12.2026 21:25: „Freigabe Auftrag 1“ — Mastercard …3125, Kartenkonto …1642).
 *
 *   bun run scripts/kreditkarte-import.ts --probe                 # nur zählen, nichts schreiben
 *   bun run scripts/kreditkarte-import.ts [--rueckwirkend]        # schreiben
 *   Optionen: --dropbox <pfad> (Vorgabe /Austausch/privat/Bank/transactions.csv) | --datei <lokal>
 *
 * Duplikatsicher: Schlüssel aus Einkaufsdatum, Text, Betrag, Buchungsdatum und laufender Nummer gleicher
 * Zeilen (`kreditkarte-csv.ts`); ein erneuter Lauf mit überlappendem Export legt nichts doppelt an.
 * Eine vorgemerkte Zeile (ohne Buchungsdatum) wird beim späteren gebuchten Export überschrieben.
 *
 * --rueckwirkend (nur Erstimport): imported_at = Buchungsdatum. WARUM: Der Banking-Wochencheck meldet
 * „große Abflüsse“ nach Importzeitpunkt; ein Rückimport über zwei Jahre würde sonst alle alten
 * Großbeträge als neu melden. Die tatsächliche Importzeit steht in raw_payload.importiert_am.
 *
 * Nichts wird gebucht, gezahlt oder gelöscht. Die Datei in Dropbox wird nur gelesen.
 * Konto: eigenes Institut ohne FinTS (fints_url leer → Wochencheck „nur PDF“, kein Abruf).
 */
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { getClient, closePool } from '../src/shared/db/index.js';
import * as audit from '../src/shared/audit/index.js';
import { dropboxVollzugang } from '../src/adapters/dropbox-zugang.js';
import { leseKartenCsv, kartenSchluessel, vormerkSchluessel, type KartenZeile } from '../src/modules/banking/kreditkarte-csv.js';

const arg = (n: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const PROBE = process.argv.includes('--probe');
const RUECKWIRKEND = process.argv.includes('--rueckwirkend');
const DROPBOX = arg('--dropbox') ?? '/Austausch/privat/Bank/transactions.csv';
const QUELLE = 'kk_csv_import';

/* Stammdaten nur mit Endziffern (C5). Das Institut ist ein Platzhalter für den unbekannten Aussteller. */
const INSTITUT = { blz: 'KK3125', name: 'Kartenaussteller Mastercard …3125 (CSV-Export)' };
const KONTO = { iban: 'KARTE-MC-3125', nummer: '1642', anzeige: 'Mastercard …3125 (Kartenkonto …1642)', inhaber: 'Jürgen Bickel', typ: 'credit_card' };

function code(z: KartenZeile): string {
  if (z.art === 'ausgleich') return /LSV/i.test(z.text) ? 'KARTENABRECHNUNG' : 'UEBERTRAG';
  return z.art.toUpperCase();
}
function verwendungszweck(z: KartenZeile): string {
  const orig = z.waehrungOriginal !== 'EUR' ? ` | ${z.betragOriginal.toFixed(2)} ${z.waehrungOriginal} Kurs ${z.kurs ?? '?'}` : '';
  const art = z.art === 'ausgleich' ? ' | Kartenausgleich – keine Ausgabe' : '';
  return `${z.text}${z.branche ? ` | ${z.branche}` : ''}${orig} | Einkauf ${z.einkauf}${z.buchung ? '' : ' | vorgemerkt'}${art}`;
}

async function main() {
  let roh: Buffer;
  let herkunft: string;
  if (arg('--datei')) { roh = readFileSync(arg('--datei')!); herkunft = `datei:${arg('--datei')}`; }
  else {
    const z = dropboxVollzugang((k) => process.env[k] ?? null);
    if (!z) throw new Error('Kein Dropbox-Zugang (Kontowurzel) in der Umgebung');
    roh = await z.adapter.downloadFile(DROPBOX);
    herkunft = `dropbox:${DROPBOX}`;
  }
  const sha = crypto.createHash('sha256').update(roh).digest('hex');
  const zeilen = leseKartenCsv(new TextDecoder('latin1').decode(roh));
  /* Kontobewegungen (LSV, Übertrag, Jahrespreis, Bonus) haben keine Kartennummer — leer ist erlaubt, eine andere Karte nicht. */
  const fremd = zeilen.filter((z) => z.kontoEnde !== '1642' || (z.kartenEnde !== '' && z.kartenEnde !== '3125'));
  if (fremd.length) throw new Error(`${fremd.length} Zeilen gehören zu einem anderen Kartenkonto oder einer anderen Karte – Abbruch`);

  const c = await getClient();
  const erg = { gelesen: zeilen.length, neu: 0, vorhanden: 0, vormerkungGebucht: 0, ohneEurBetrag: 0, kontoAngelegt: false, ids: [] as number[] };
  const jetzt = new Date().toISOString();
  try {
    await c.query('BEGIN');
    let inst = (await c.query(`SELECT id FROM banking_institutions WHERE blz = $1`, [INSTITUT.blz])).rows[0];
    let konto = (await c.query(`SELECT id FROM banking_accounts WHERE iban = $1`, [KONTO.iban])).rows[0];
    if (!konto) {
      erg.kontoAngelegt = true;
      if (!PROBE) {
        if (!inst) inst = (await c.query(`INSERT INTO banking_institutions (blz, name, fints_url) VALUES ($1, $2, '') RETURNING id`, [INSTITUT.blz, INSTITUT.name])).rows[0];
        konto = (await c.query(
          `INSERT INTO banking_accounts (institution_id, iban, account_number, account_type, display_name, owner_name, currency, status)
           VALUES ($1, $2, $3, $4, $5, $6, 'EUR', 'active') RETURNING id`,
          [inst.id, KONTO.iban, KONTO.nummer, KONTO.typ, KONTO.anzeige, KONTO.inhaber])).rows[0];
      }
    }
    for (const z of zeilen) {
      if (z.betragEur == null) { erg.ohneEurBetrag++; continue; }
      const schluessel = kartenSchluessel(z);
      const raw = {
        quelle: QUELLE, herkunft, datei_sha256: sha, importiert_am: jetzt, art: z.art, einkauf: z.einkauf, buchung: z.buchung,
        vorgemerkt: z.buchung == null, nr: z.nr, branche: z.branche, original: { betrag: z.betragOriginal, waehrung: z.waehrungOriginal, kurs: z.kurs },
        karte: '…3125', kartenkonto: '…1642',
      };
      const werte = [z.buchung ?? z.einkauf, z.einkauf, z.betragEur, z.text.slice(0, 200), verwendungszweck(z), code(z), JSON.stringify(raw)];
      if (!konto) { erg.neu++; continue; } // Probe ohne Konto: alles wäre neu
      if ((await c.query(`SELECT 1 FROM banking_transactions WHERE account_id = $1 AND bank_transaction_id = $2`, [konto.id, schluessel])).rows.length) { erg.vorhanden++; continue; }
      if (z.buchung) {
        const vor = (await c.query(`SELECT id FROM banking_transactions WHERE account_id = $1 AND bank_transaction_id = $2`, [konto.id, vormerkSchluessel(z)])).rows[0];
        if (vor) {
          erg.vormerkungGebucht++;
          if (!PROBE) await c.query(
            `UPDATE banking_transactions SET bank_transaction_id = $2, booking_date = $3, value_date = $4, amount = $5, counterparty_name = $6,
                    reference = $7, transaction_code = $8, raw_payload = $9::jsonb WHERE id = $1`, [vor.id, schluessel, ...werte]);
          continue;
        }
      }
      erg.neu++;
      if (PROBE) continue;
      const r = await c.query(
        `INSERT INTO banking_transactions (account_id, bank_transaction_id, booking_date, value_date, amount, currency, counterparty_name,
                                           reference, transaction_code, raw_payload, source, imported_at)
         VALUES ($1, $2, $3, $4, $5, 'EUR', $6, $7, $8, $9::jsonb, $10, $11) ON CONFLICT (account_id, bank_transaction_id) DO NOTHING RETURNING id`,
        [konto.id, schluessel, ...werte, QUELLE, RUECKWIRKEND ? `${z.buchung ?? z.einkauf}T12:00:00Z` : jetzt]);
      if (r.rows[0]) erg.ids.push(Number(r.rows[0].id));
    }
    if (PROBE) await c.query('ROLLBACK');
    else {
      await c.query('COMMIT');
      await audit.log({ actor: 'cc', module: 'banking', action: 'kreditkarte.import', entityType: 'banking_account', entityId: String(konto.id),
        after: { quelle: QUELLE, herkunft, datei_sha256: sha, gelesen: erg.gelesen, neu: erg.neu, vorhanden: erg.vorhanden, vormerkungGebucht: erg.vormerkungGebucht, kontoAngelegt: erg.kontoAngelegt, rueckwirkend: RUECKWIRKEND },
        source: 'kreditkarte-import' });
    }
    console.log(JSON.stringify({ probe: PROBE, konto: konto?.id ?? null, datei_sha256: sha.slice(0, 12), ...erg, ids: erg.ids.length ? [erg.ids[0], erg.ids[erg.ids.length - 1]] : [] }));
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

try { await main(); } finally { await closePool(); }
