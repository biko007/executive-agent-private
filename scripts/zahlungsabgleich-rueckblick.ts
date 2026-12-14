#!/usr/bin/env bun
/**
 * Rückblick-Test des Zahlungsabgleichs (Owner 13.12.2026, Baustein 4) — nur lesend, ohne KI.
 * Erledigte Vorgänge der letzten 6 Monate mit Zahlung: findet der heutige Abgleich denselben Umsatz?
 * Ergebnis: Zeile in artifacts/personal/sekretariat/rueckblick/laeufe.jsonl (liest regression-gate.test.ts-Pendant
 * `rueckblick-gate.test.ts`) und Liste der Abweichungen auf stdout (ohne IBANs, C5).
 *   bun run scripts/zahlungsabgleich-rueckblick.ts [--trocken]   (--trocken: nichts anhängen)
 */
import path from 'node:path';
import { query, closePool } from '../src/shared/db/index.js';
import { merkmaleVon, findeZahlung, beinaheTreffer, type ElementAuszug, type Umsatz } from '../src/modules/sekretariat/zahlungsabgleich.js';
import { kontoMandant, ladeObjektTraeger, ladeGemischteKonten } from '../src/modules/sekretariat/sperren.js';
import { abgleichStand, haengeRueckblick, rueckblickGate, ladeRueckblicke } from '../src/modules/sekretariat/rueckblick.js';
import type { Vorgang } from '../src/modules/sekretariat/lauf.js';

const trocken = process.argv.includes('--trocken');
const { rows: vorgaenge } = await query<{ daten: Vorgang }>(
  `SELECT daten FROM sek_vorgaenge WHERE status = 'erledigt' AND daten ? 'zahlung' AND (daten->'zahlung'->>'datum')::date >= now() - interval '6 months'`);
const { rows: elemente } = await query<ElementAuszug>(
  `SELECT daten->>'vorgang' AS vorgang, daten->>'datum' AS datum, daten->>'von' AS von, daten->'bewertung'->'fakten'->'betraege' AS betraege
     FROM sek_elemente WHERE daten->>'vorgang' = ANY($1)`, [vorgaenge.map((r) => r.daten.kennung)]);
const { rows: roh } = await query<any>(
  `SELECT t.id, t.booking_date, t.amount, t.counterparty_name, t.counterparty_iban, t.reference, a.display_name AS konto, a.owner_name AS inhaber, a.id AS konto_id
     FROM banking_transactions t LEFT JOIN banking_accounts a ON a.id = t.account_id
    WHERE t.duplicate_of IS NULL AND t.booking_date >= now() - interval '400 days'`);
const gemischt = await ladeGemischteKonten(query as any);
const umsaetze: Umsatz[] = roh.map((r: any) => ({
  id: Number(r.id), datum: new Date(r.booking_date).toISOString().slice(0, 10), betrag: Number(r.amount),
  gegenueber: r.counterparty_name ?? '', ibanEnde: (r.counterparty_iban ?? '').replace(/\s/g, '').slice(-4), text: r.reference ?? '', konto: r.konto ?? 'Bankkonto',
  kontoId: r.konto_id != null ? Number(r.konto_id) : undefined,
  mandant: kontoMandant(r.inhaber, r.konto_id != null ? Number(r.konto_id) : null, gemischt.has(Number(r.konto_id))),   // Stufe 6 (a): wie im Stundenlauf
}));
const objekte = await ladeObjektTraeger(query as any);
const { rows: alle } = await query<{ u: string }>(`SELECT daten->'zahlung'->>'umsatz' AS u FROM sek_vorgaenge WHERE daten ? 'zahlung'`);
const belegt = new Set(alle.map((r) => Number(r.u)).filter((n) => n > 0));

let richtig = 0, falsch = 0, ohne = 0, beinahe = 0;
const abweichungen: string[] = [];
for (const { daten: v } of vorgaenge) {
  const soll = Number(v.zahlung!.umsatz);
  if (!umsaetze.some((u) => u.id === soll)) continue;            // Umsatz außerhalb des Fensters: nicht messbar
  /* Stand wie damals: der eigene Umsatz ist frei, alle anderen zugeordneten sind vergeben. */
  const vergeben = new Set([...belegt].filter((x) => x !== soll));
  const heute = String(v.zahlung!.gesehen ?? v.zahlung!.datum).slice(0, 10);
  const m = merkmaleVon(v, elemente.filter((e) => e.vorgang === v.kennung), objekte);
  const u = findeZahlung(m, umsaetze, vergeben, heute < v.zahlung!.datum ? v.zahlung!.datum : heute);
  const name = `${v.kurz ?? v.kennung}: soll ${v.zahlung!.datum} ${v.zahlung!.betrag} € ${String(v.zahlung!.gegenueber).slice(0, 40)}`;
  if (u?.id === soll) { richtig++; continue; }
  if (u) { falsch++; abweichungen.push(`FALSCH  ${name} → ist ${u.datum} ${u.betrag} € ${u.gegenueber.slice(0, 40)}`); continue; }
  ohne++;
  const b = beinaheTreffer(m, umsaetze, vergeben, heute < v.zahlung!.datum ? v.zahlung!.datum : heute);
  if (b?.u.id === soll) beinahe++;
  abweichungen.push(`${b?.u.id === soll ? 'BEINAHE' : 'OHNE   '} ${name}`);
}
const faelle = richtig + falsch + ohne;
const lauf = { zeit: new Date().toISOString(), stand: abgleichStand(path.join(import.meta.dir, '../src/modules/sekretariat')), faelle, richtig, falsch, ohne, beinahe };
console.log(abweichungen.sort().join('\n'));
console.log(`\nRückblick: ${faelle} Fälle · ${richtig} richtig · ${falsch} falsch · ${ohne} ohne Treffer (davon ${beinahe} als Beinahe-Treffer vorgeschlagen)`);
if (!trocken) haengeRueckblick(lauf);
console.log(`Gate: ${rueckblickGate(trocken ? [...ladeRueckblicke(), lauf] : ladeRueckblicke(), lauf.stand).grund}`);
await closePool();
