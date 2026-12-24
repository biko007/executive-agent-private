/**
 * sekretariat/bewegungen — Jede Geldbewegung gehört zu einem Vorgang oder ist ausdrücklich „ohne Vorgang“
 * (Owner-Freigabe 10.12.2026, Punkt 2; Anlass: ESt Q4 52.578 € und it business 1.961,12 € liefen ohne Vorgang durch).
 *
 * Liste: Bewegungen über 100 € der letzten 30 Tage (aktive Konten des Owners, ohne Dubletten), die weder
 *   - einem Vorgang zugeordnet sind (`zahlung.umsatz` am Vorgang),
 *   - gebucht sind (bestätigter Buchungsvorschlag) noch einer Miete zugeordnet (rent_payment_links),
 *   - noch ausdrücklich „ohne Vorgang“ markiert sind (Owner im Dashboard, mit Grund; Datei `ohne-vorgang.json`).
 * Feste Regeln „ohne Vorgang“, sichtbar gezählt statt still weggelassen:
 *   - Kartenausgleich: „2002 LSV-ZAHLUNG“/„2007 UEBERTRAG VON KONTO“ auf dem Kartenkonto (kreditkarte-csv.ts) —
 *     keine Ausgabe, sonst doppelt gezählt (Kartenumsatz + Abbuchung der Abrechnung);
 *   - Umbuchung zwischen eigenen Konten (Gegen-IBAN ist ein Konto in banking_accounts) — aus demselben Grund.
 *
 * Nur lesend gegenüber Bank und Buchhaltung; geschrieben wird nur die Markierungsdatei bzw. `zahlung` am Vorgang.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ladeVertragsObjekte, vertragImText, vorgangZumVertrag, kurzMerkmal, type VertragObjekt } from './vertrag-objekt.js';
import { query } from '../../shared/db/index.js';
import { log as auditLog } from '../../shared/audit/index.js';
import { aendereVorgang, schreibeAbbild } from './speicher.js';
import { anwenden, schrittOhneKi, zahlungText, merkmaleVon, norm, type ElementAuszug, type Zahlung } from './zahlungsabgleich.js';
import { schlussGrund, schlussText } from './schlussregel.js';
import { kontoMandant, mandantPasst, ladeObjektTraeger, ladeGemischteKonten } from './sperren.js';
/** wie zahlungsabgleich.ts: Rechnungsnummern ohne Satzzeichen vergleichen */
const nummerNorm = (t: string) => norm(t).replace(/[^a-z0-9]/g, '');
import type { Vorgang } from './lauf.js';

export const SCHWELLE_EUR = 100;
export const FENSTER_TAGE = 30;
export const KARTENAUSGLEICH = ['KARTENABRECHNUNG', 'UEBERTRAG'];
/**
 * Kartenausgleich der Volksbank-Kreditkarten (Owner 14.12.2026 11:50: „Kartenausgleich kann cc selbst aus den
 * Bankumsätzen sehen … müsste alles nachvollziehbar sein“; Befund report-owner-entscheidungen-umbau-20261214T1105Z).
 * Die FinTS-Zeilen tragen keinen transaction_code, darum zählte der Ausgleich bis hierher als „Geld ohne Akte“
 * (z. B. 5.892,60 € am 01.12.2026 auf …0001 und dieselbe Summe als Gutschrift auf der Karte …6047).
 * Je Karte die Ende-zu-Ende-Referenz der monatlichen Lastschrift, belegt seit 31.10.2024:
 *   Visa …6047 und Mastercard …7303 → eingezogen von Volksbank …0001 (52 Zeilen),
 *   Visa …6411 (Claudia, zahlt Owner) → eingezogen von VR-Giro …0028 (23 Zeilen).
 * Bewusst je Karte und nicht allgemein „KKV/KKM“: Nur Karten, deren Einzelumsätze importiert sind, sind ausgeglichen —
 * die Abrechnung einer nicht importierten Karte ist die einzige Spur ihrer Ausgaben und bleibt offen.
 * Mastercard …3125 ist nicht dabei: Ihre LSV-Lastschrift kommt von keinem importierten Konto; auf dem Kartenkonto
 * ist der Ausgleich schon als KARTENABRECHNUNG/UEBERTRAG markiert.
 */
export const KARTEN_LASTSCHRIFT: { karte: string; konto: string; eref: string }[] = [
  { karte: 'Visa …6047', konto: 'Volksbank …0001', eref: 'KKV64390130003484012500' },
  { karte: 'Mastercard …7303', konto: 'Volksbank …0001', eref: 'KKM64390130003484013300' },
  { karte: 'Visa …6411', konto: 'VR-Giro …0028', eref: 'KKV64390130023866411200' },
];
/** Gegenbuchung auf dem Kartenkonto: „Abrechnung vom 20.11.2026 Visa Hauptkarte“ (nur auf den drei Kartenkonten belegt). */
const KARTENSEITE = /^Abrechnung vom \d{2}\.\d{2}\.\d{4} (Visa|MC) Hauptkarte/i;
export function istKartenausgleich(b: Pick<Bewegung, 'zweck' | 'betrag'>): boolean {
  if (b.betrag < 0 && KARTEN_LASTSCHRIFT.some((k) => b.zweck.includes(`EREF: ${k.eref}`))) return true;
  return b.betrag > 0 && KARTENSEITE.test(b.zweck.trim());
}

export interface Bewegung {
  id: number; datum: string; betrag: number; konto: string; gegenueber: string; zweck: string; ibanGegen: string; code: string;
  /** Stufe 6 (a): Kontoinhaber (banking_accounts.owner_name) für die Mandantensperre der Rückwärtsprüfung. */
  inhaber?: string | null;
  /** banking_accounts.id — für gemischte Konten (Owner 14.12.2026, sperren.ts ladeGemischteKonten). */
  kontoId?: number;
}
export type Einordnung = 'offen' | 'vorgang' | 'gebucht' | 'miete' | 'markiert' | 'kartenausgleich' | 'eigene-konten' | 'wallet-ausgleich';
/** Bankseitige Aufladung eines Wallets mit eigenem Guthaben (Punkt 3): Eigenübertrag, die Ausgabe steht dort mit Händler. */
export const WALLETS: { muster: RegExp; konto: string }[] = [
  { muster: /revolut/i, konto: 'REVOLUT-GIRO-1' },
];
/**
 * Spiegelkonten (Owner-Kernregel 10.12.2026, PayPal-Auftrag): PayPal hat kein Guthaben, jede Zahlung wird sofort per
 * Lastschrift vom Bankkonto eingezogen. Gezählt wird die Bank-/Kartenzeile („PayPal Europe …“), angereichert mit Händler,
 * Rechnungsnummer und PayPal-Code; die PayPal-Zeilen selbst zählen nie als Ausgabe oder Einnahme.
 * (Bis 10.12.2026 22:00 umgekehrt – eigener Fehler aus Punkt 3.)
 */
export const SPIEGEL_KONTEN = ['PAYPAL-1'];
export interface OhneVorgangMarke { grund: string; von: string; zeit: string }

/** Ordnet eine Bewegung ein (rein, getestet). Reihenfolge: Zuordnung vor Regel vor Markierung. */
export function einordnen(b: Bewegung, z: { vorgang: Set<number>; gebucht: Set<number>; miete: Set<number>; markiert: Set<number>; eigeneIbans: Set<string>;
  /** Wallet-Kennung → abgedeckt bis (letztes Buchungsdatum des Imports). */ walletBis?: Map<string, string>; kontoKennung?: string }): Einordnung {
  if (z.vorgang.has(b.id)) return 'vorgang';
  if (z.gebucht.has(b.id)) return 'gebucht';
  if (z.miete.has(b.id)) return 'miete';
  if (z.kontoKennung && SPIEGEL_KONTEN.includes(z.kontoKennung)) return 'wallet-ausgleich';
  if (KARTENAUSGLEICH.includes(b.code)) return 'kartenausgleich';
  if (istKartenausgleich(b)) return 'kartenausgleich';
  if (b.ibanGegen && z.eigeneIbans.has(b.ibanGegen)) return 'eigene-konten';
  /* Nur im abgedeckten Zeitraum: davor fehlt die Wallet-Seite, dann bleibt die Bankzeile die einzige Spur. */
  for (const w of WALLETS) {
    const bis = z.walletBis?.get(w.konto);
    if (bis && z.kontoKennung !== w.konto && w.muster.test(b.gegenueber) && b.datum <= bis) return 'wallet-ausgleich';
  }
  if (z.markiert.has(b.id)) return 'markiert';
  return 'offen';
}

const markenDatei = (zustand: string) => path.join(zustand, 'ohne-vorgang.json');
export function leseMarken(zustand: string): Record<string, OhneVorgangMarke> {
  try { return JSON.parse(fs.readFileSync(markenDatei(zustand), 'utf-8')); } catch { return {}; }
}

/** Vermutung zur Bewegung (Owner 13.12.2026, Baustein 4): Beinahe-Treffer eines Vorgangs oder nur der Name passt. */
export interface Vermutung { vorgang: string; kurz: string | null; merkmale: string[]; art: 'vorschlag' | 'vertrag' | 'name'; objekt?: string }

export interface BewegungsListe {
  stand: string; schwelle: number; tage: number;
  offen: (Bewegung & { tageAlt: number; vermutung?: Vermutung })[];
  zaehler: Record<Einordnung, number>;
  summeOffen: number;
}

export async function bewegungenOhneVorgang(zustand: string, jetzt = new Date()): Promise<BewegungsListe> {
  const { rows } = await query<any>(
    `SELECT t.id, t.booking_date, t.amount, a.display_name AS konto, coalesce(t.counterparty_name, '') AS g, coalesce(t.reference, '') AS z,
            upper(replace(coalesce(t.counterparty_iban, ''), ' ', '')) AS iban, coalesce(t.transaction_code, '') AS code, a.iban AS kennung, a.owner_name AS inhaber, a.id AS konto_id,
            pp.name AS pp_name, pp.zweck AS pp_zweck, pp.code AS pp_code
       FROM banking_transactions t JOIN banking_accounts a ON a.id = t.account_id
       /* PayPal-Anreicherung (Kernregel 10.12.2026): Händler, Rechnung und Code aus der verknüpften PayPal-Zeile (banking/paypal-abgleich.ts). */
       LEFT JOIN LATERAL (
         /* Zahlung zur Gutschrift: direkt über „Zugehöriger Transaktionscode“; bei Fremdwährung zeigen beide auf die (nicht
            importierte) CHF/USD-Zahlung, dann die EUR-Umrechnungszeile mit gleichem Bezug; ohne Bezug die Gutschrift selbst. */
         SELECT coalesce(z.counterparty_name, f.counterparty_name) AS name, coalesce(z.reference, f.reference) AS zweck,
                coalesce(z.raw_payload->>'transaktion', f.raw_payload->>'transaktion') AS code
           FROM banking_transactions f
           LEFT JOIN banking_transactions z ON z.account_id = f.account_id AND z.id <> f.id AND coalesce(z.transaction_code, '') <> 'UEBERTRAG'
                AND (z.raw_payload->>'transaktion' = f.raw_payload->>'bezug' OR z.raw_payload->>'bezug' = f.raw_payload->>'bezug')
          WHERE f.raw_payload->>'bank_umsatz' = t.id::text
          ORDER BY (z.raw_payload->>'transaktion' = f.raw_payload->>'bezug') DESC NULLS LAST LIMIT 1) pp ON true
      WHERE t.duplicate_of IS NULL AND abs(t.amount) > $1 AND a.status = 'active' AND coalesce(a.account_type, '') <> 'familie'
        AND t.booking_date >= ($2::date - $3::int) ORDER BY t.booking_date DESC, t.id DESC`,
    [SCHWELLE_EUR, jetzt.toISOString().slice(0, 10), FENSTER_TAGE]);
  const ids = async (sql: string) => new Set((await query<{ id: string | null }>(sql)).rows.map((r) => Number(r.id)).filter((n) => Number.isFinite(n) && n > 0));
  const z = {
    /* Stufe 6: auch Teilzahlungen und zurückgenommene Zahlungen samt Rücklastschrift gehören zu einem Vorgang. */
    vorgang: await ids(`SELECT daten->'zahlung'->>'umsatz' AS id FROM sek_vorgaenge WHERE daten ? 'zahlung'
      UNION ALL SELECT x->>'umsatz' FROM sek_vorgaenge, jsonb_array_elements(coalesce(daten->'teilzahlungen','[]'::jsonb)) x
      UNION ALL SELECT x->>'umsatz' FROM sek_vorgaenge, jsonb_array_elements(coalesce(daten->'zahlungZurueck','[]'::jsonb)) x
      UNION ALL SELECT x->>'ruecklastschrift' FROM sek_vorgaenge, jsonb_array_elements(coalesce(daten->'zahlungZurueck','[]'::jsonb)) x`),
    gebucht: await ids(`SELECT transaction_id AS id FROM expense_booking_proposals WHERE status = 'bestaetigt' AND transaction_id IS NOT NULL`),
    miete: await ids(`SELECT transaction_id AS id FROM rent_payment_links`),
    markiert: new Set(Object.keys(leseMarken(zustand)).map(Number)),
    eigeneIbans: new Set((await query<{ iban: string }>(`SELECT upper(replace(iban, ' ', '')) AS iban FROM banking_accounts`)).rows.map((r) => r.iban)),
    walletBis: new Map((await query<{ iban: string; bis: Date }>(
      `SELECT a.iban, max(t.booking_date) AS bis FROM banking_accounts a JOIN banking_transactions t ON t.account_id = a.id
        WHERE a.iban = ANY($1) GROUP BY a.iban`, [WALLETS.map((w) => w.konto)])).rows.map((r) => [r.iban, new Date(r.bis).toISOString().slice(0, 10)])),
  };
  const zaehler: Record<Einordnung, number> = { offen: 0, vorgang: 0, gebucht: 0, miete: 0, markiert: 0, kartenausgleich: 0, 'eigene-konten': 0, 'wallet-ausgleich': 0 };
  const offen: BewegungsListe['offen'] = [];
  for (const r of rows) {
    const datum = new Date(r.booking_date).toISOString().slice(0, 10);
    const b: Bewegung = { id: Number(r.id), datum, betrag: Number(r.amount), konto: r.konto ?? '', gegenueber: r.g, zweck: String(r.z).slice(0, 140), ibanGegen: r.iban, code: r.code, inhaber: r.inhaber ?? null, kontoId: Number(r.konto_id) || undefined };
    if (r.pp_name || r.pp_code) {
      b.gegenueber = `PayPal: ${r.pp_name || 'unbekannt'}`;
      b.zweck = `${String(r.pp_zweck ?? '').replace(/ \| Ausgleich – keine Ausgabe$/, '')} | PayPal ${r.pp_code ?? ''}`.slice(0, 140);
    }
    const e = einordnen(b, { ...z, kontoKennung: r.kennung });
    zaehler[e]++;
    if (e === 'offen') offen.push({ ...b, /* volle IBAN seit 24.12.2026 (Owner) */ ibanGegen: b.ibanGegen ?? '', tageAlt: Math.round((jetzt.getTime() - new Date(`${datum}T12:00:00Z`).getTime()) / 86400000) });
  }
  /* Rückwärtsprüfung (Baustein 4): Zu jeder offenen Bewegung der passende Vorgang, falls erkennbar —
     zuerst ein Beinahe-Treffer des Abgleichs (≥ 3 Merkmale), sonst ein eindeutiger Namenstreffer. */
  const vermutungen = await vermutungenZu(offen);
  for (const b of offen) { const x = vermutungen.get(b.id); if (x) b.vermutung = x; }
  return { stand: jetzt.toISOString(), schwelle: SCHWELLE_EUR, tage: FENSTER_TAGE, offen, zaehler,
    summeOffen: Math.round(offen.reduce((a, b) => a + b.betrag, 0) * 100) / 100 };
}

/** Vermutungen für offene Bewegungen: Beinahe-Treffer am Vorgang, sonst genau ein offener Vorgang mit passendem Namen. */
export async function vermutungenZu(offen: Array<{ id: number; betrag: number; gegenueber: string; zweck: string; konto?: string; inhaber?: string | null; kontoId?: number }>): Promise<Map<number, Vermutung>> {
  const aus = new Map<number, Vermutung>();
  if (!offen.length) return aus;
  const { rows } = await query<{ daten: Vorgang }>(`SELECT daten FROM sek_vorgaenge WHERE status IN ('offen','wartet','freigegeben','ruhend') AND NOT (daten ? 'zahlung')`);
  for (const { daten: v } of rows) {
    const zv = v.zahlungVorschlag;
    if (zv) aus.set(zv.umsatz, { vorgang: v.kennung, kurz: v.kurz ?? null, merkmale: zv.merkmale, art: 'vorschlag' });
  }
  const { rows: el } = await query<ElementAuszug>(
    `SELECT daten->>'vorgang' AS vorgang, daten->>'datum' AS datum, daten->>'von' AS von, daten->'bewertung'->'fakten'->'betraege' AS betraege
       FROM sek_elemente WHERE daten->>'vorgang' = ANY($1)`, [rows.map((r) => r.daten.kennung)]);
  const objekte = await ladeObjektTraeger(query as any);
  const gemischt = await ladeGemischteKonten(query as any);
  const worte = rows.map(({ daten: v }) => ({ v, m: merkmaleVon(v, el.filter((e) => e.vorgang === v.kennung), objekte) }));
  /* Vertrag vor Name (Owner 14.12.2026 „a und b“, Punkt a3): Vertrags-/Kundennummer im Verwendungszweck → Vorgang dieses
     Vertrags (offen, gleiches Objekt). „Telekom“ allein passt auf Festnetz und Handy; „Vertragskonto …0708“ nur auf einen. */
  const vertraege = await ladeVertragsObjekte().catch(() => [] as VertragObjekt[]);
  for (const b of offen) {
    if (aus.has(b.id) || !vertraege.length) continue;
    const vt = vertragImText(`${b.gegenueber} ${b.zweck}`, vertraege);
    const kennung = vt ? vorgangZumVertrag(vt.vertrag) : null;
    const v = kennung ? rows.find((r) => r.daten.kennung === kennung)?.daten : null;
    if (vt && v) aus.set(b.id, { vorgang: v.kennung, kurz: v.kurz ?? null, merkmale: [`Vertrag ${kurzMerkmal(vt.merkmal)}`], art: 'vertrag', objekt: vt.vertrag.objekt });
  }
  for (const b of offen) {
    if (aus.has(b.id)) continue;
    const text = norm(`${b.gegenueber} ${b.zweck}`);
    /* Stufe 6 (Fehlerbild 4, Milkau ↔ Zisch-Frisch über „frisch“): (b) Name nie allein — dazu ein belegter Betrag
       (exakt) oder eine Rechnungsnummer im Text; (a) Mandant des Kontos = Mandant des Vorgangs. */
    const km = kontoMandant(b.inhaber, b.kontoId ?? null, b.kontoId != null && gemischt.has(b.kontoId));
    const nr = nummerNorm(`${b.gegenueber} ${b.zweck}`);
    const passend = worte.filter(({ m }) => (m.richtung === 'ein') === (b.betrag > 0) && m.worte.some((w) => w.length >= 5 && text.includes(w))
      && (m.betraege.has(Math.round(Math.abs(b.betrag) * 100)) || !!m.nummern?.some((n) => nr.includes(n)))
      && (!m.mandant || mandantPasst(km, m.mandant)));
    if (passend.length === 1) aus.set(b.id, { vorgang: passend[0].v.kennung, kurz: passend[0].v.kurz ?? null, merkmale: ['Name'], art: 'name' });
  }
  return aus;
}

/**
 * Owner-Entscheidung zu einem Beinahe-Treffer (Baustein 3): ja → zuordnen wie „Bewegung zuordnen“, nein → nie wieder
 * vorschlagen. Kein Vermerk bei „nein“ — der Verlauf soll nicht mit Prüfnotizen volllaufen (Owner 13.12.2026).
 */
export async function vorschlagEntscheiden(zustand: string, vorgang: string, ja: boolean, actor: string, jetzt = new Date()) {
  const { rows } = await query<{ daten: Vorgang }>(`SELECT daten FROM sek_vorgaenge WHERE id = $1 OR kurz = $1 OR daten->'kurzFrueher' ? $1 ORDER BY (id = $1 OR kurz = $1) DESC LIMIT 1`, [vorgang]);
  const v = rows[0]?.daten;
  if (!v) throw new BewegungFehler(404, 'VORGANG_UNBEKANNT', 'Vorgang unbekannt');
  const zv = v.zahlungVorschlag;
  if (!zv) throw new BewegungFehler(409, 'KEIN_VORSCHLAG', 'Zu diesem Vorgang liegt kein Zahlungsvorschlag vor');
  if (ja) return bewegungZuordnen(zustand, zv.umsatz, { vorgang: v.kennung }, actor, jetzt);
  await aendereVorgang(zustand, v.kennung, (x) => {
    x.zahlungAbgelehnt = [...new Set([...(x.zahlungAbgelehnt ?? []), zv.umsatz])].slice(-50);
    delete x.zahlungVorschlag;
  }, { akteur: 'owner', quelle: 'bewegungen.zuordnen' });
  await auditLog({ actor, module: 'sekretariat', action: 'zahlungsvorschlag.abgelehnt', entityType: 'vorgang', entityId: v.kennung, after: { umsatz: zv.umsatz }, source: 'dashboard' });
  return { ok: true, abgelehnt: zv.umsatz };
}

export class BewegungFehler extends Error { constructor(public status: number, public code: string, msg: string) { super(msg); } }

/**
 * Owner-Entscheidung im Dashboard: einem Vorgang zuordnen (setzt `zahlung`, wenn der Vorgang noch keine hat)
 * oder ausdrücklich „ohne Vorgang“ mit Grund. Audit je Entscheidung.
 */
export async function bewegungZuordnen(zustand: string, id: number, eingabe: { vorgang?: string; grund?: string }, actor: string, jetzt = new Date()) {
  const { rows } = await query<any>(
    `SELECT t.id, t.booking_date, t.amount, coalesce(t.counterparty_name, '') AS g, a.display_name AS konto
       FROM banking_transactions t JOIN banking_accounts a ON a.id = t.account_id WHERE t.id = $1`, [id]);
  if (!rows[0]) throw new BewegungFehler(404, 'BEWEGUNG_UNBEKANNT', 'Bewegung unbekannt');
  const zeit = jetzt.toISOString();
  if (eingabe.vorgang) {
    const { rows: v } = await query<{ id: string }>(`SELECT id FROM sek_vorgaenge WHERE id = $1 OR kurz = $1 OR daten->'kurzFrueher' ? $1 ORDER BY (id = $1 OR kurz = $1) DESC LIMIT 1`, [String(eingabe.vorgang).trim()]);
    if (!v[0]) throw new BewegungFehler(404, 'VORGANG_UNBEKANNT', 'Vorgang unbekannt');
    const r = rows[0];
    const zahlung = { umsatz: id, datum: new Date(r.booking_date).toISOString().slice(0, 10), betrag: Number(r.amount), gegenueber: r.g, konto: r.konto ?? 'Konto', gesehen: zeit,
      zuordnung: 'owner' as const };   // Stufe 6 (c): Owner-Zuordnung erlaubt ±2 % in der Schlussregel
    const { rows: vd } = await query<{ daten: Vorgang }>(`SELECT daten FROM sek_vorgaenge WHERE id = $1`, [v[0].id]);
    const vorher = vd[0].daten;
    if (vorher.zahlung) throw new BewegungFehler(409, 'ZAHLUNG_VORHANDEN', 'Der Vorgang hat schon eine Zahlung');
    /* Wie ein Treffer des Abgleichs (Owner 13.12.2026): Schritt ohne Zahlungssätze; stehen Zahlung und Buchung,
       schließt die feste Schlussregel den Vorgang sofort. Ein Vermerk, nicht zwei. */
    const mit = { ...vorher, zahlung } as Vorgang;
    const grund = schlussGrund(mit);
    await anwenden(zustand, vorher, grund ? schlussText(mit) : schrittOhneKi(vorher, zahlung as Zahlung), !!grund,
      `Zahlung zugeordnet (${actor}): ${zahlungText(zahlung as Zahlung)}`, (x) => { x.zahlung = zahlung; delete x.zahlungVorschlag; }, zeit, 'owner');
    await schreibeAbbild(zustand);
    await auditLog({ actor, module: 'sekretariat', action: 'bewegung.vorgang', entityType: 'banking_transaction', entityId: String(id), after: { vorgang: v[0].id }, source: 'dashboard' });
    return { ok: true, vorgang: v[0].id };
  }
  const grund = String(eingabe.grund ?? '').trim();
  if (grund.length < 3) throw new BewegungFehler(400, 'GRUND_FEHLT', '„Ohne Vorgang“ braucht einen kurzen Grund');
  const marken = leseMarken(zustand);
  marken[String(id)] = { grund: grund.slice(0, 200), von: actor, zeit };
  fs.mkdirSync(zustand, { recursive: true });
  fs.writeFileSync(markenDatei(zustand), JSON.stringify(marken, null, 1));
  await auditLog({ actor, module: 'sekretariat', action: 'bewegung.ohne-vorgang', entityType: 'banking_transaction', entityId: String(id), after: { grund }, source: 'dashboard' });
  return { ok: true, ohneVorgang: true };
}
