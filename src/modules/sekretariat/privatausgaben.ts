/**
 * sekretariat/privatausgaben — Privatausgaben je Kategorie und Monat, Burn Rate (Owner-Freigabe 10.12.2026 23:20,
 * Entscheidung 11.12.2026: „Runde-3-Kategorien behalten“).
 *
 * Grundlage ist das Regelwerk Runde 3 vom 20.10.2026 (transfer/privatausgaben/regelwerk-privatausgaben-runde3-20261020.py),
 * übernommen nach artifacts/personal/privatausgaben/regelwerk.json. Einordnung fest nach Händler (Regeltabelle, erste
 * passende Regel gewinnt), keine KI je Buchung. Owner-Korrekturen im Dashboard landen in korrekturen.json und gehen
 * jeder Regel vor — so ändert eine Korrektur die Regel für diesen Händler, nicht nur die eine Buchung.
 *
 * Basis: Konten aus regelwerk.json `konten` (Runde-3-Konten + Mastercard …3125 + Revolut).
 * Zählregeln (unverändert):
 *   - Kartenausgleich/Übertrag (transaction_code KARTENABRECHNUNG, UEBERTRAG) und Gegen-IBAN eines eigenen Kontos: keine Ausgabe.
 *   - PayPal zählt auf der Bankseite; die verknüpfte PayPal-Zeile liefert nur den Händlernamen (Anreicherung).
 *   - Erstattungen (Gutschrift mit Händlerregel) mindern die Kategorie des Ursprungs.
 *   - Gutschrift ohne Händlerregel ist ein Zufluss (z. B. Kartenabrechnung auf dem Kartenkonto, Einzahlung) — keine Ausgabe.
 *   - Burn Rate = Art „privat“. „investition“ (Runde 3: privat, aber Einmalausgabe) steht getrennt daneben.
 */
import fs from 'node:fs';
import path from 'node:path';
import { query } from '../../shared/db/index.js';
import { log as auditLog } from '../../shared/audit/index.js';

export type Art = 'privat' | 'nicht_privat' | 'investition' | 'einnahme';
export interface Regel { kategorie: string; art: Art; muster: string }
export interface Korrektur { haendler: string; kategorie: string; von: string; zeit: string }
export interface Regelwerk { konten: number[]; regeln: Regel[]; korrekturen: Korrektur[] }

export const SONSTIGES = 'Sonstiges/Unklar';
export const GESUNDHEIT = 'Gesundheit/Vorsorge';
export const UEBERTRAG = 'Übertrag eigenes Konto';
const KARTENAUSGLEICH_CODES = ['KARTENABRECHNUNG', 'UEBERTRAG'];
/** Sammelüberweisung ohne Einzelzweck (Runde 3, `SAMMEL`). */
const SAMMEL = /^\s*(anzahl\s*0*\d+)?\s*$/i;

export function ordner(zustand: string): string { return path.join(path.dirname(zustand), 'privatausgaben'); }

/** Händlerschlüssel für Korrekturen: klein, Leerraum zusammengefasst. */
export function haendlerSchluessel(name: string): string { return name.toLowerCase().replace(/\s+/g, ' ').trim(); }

export function ladeRegelwerk(dir: string): Regelwerk {
  const basis = JSON.parse(fs.readFileSync(path.join(dir, 'regelwerk.json'), 'utf8'));
  const kp = path.join(dir, 'korrekturen.json');
  const korrekturen: Korrektur[] = fs.existsSync(kp) ? JSON.parse(fs.readFileSync(kp, 'utf8')) : [];
  return { konten: basis.konten, regeln: basis.regeln, korrekturen };
}

/** Alle Kategorien des Regelwerks mit ihrer Art (erste Regel bestimmt die Art). Neue Kategorien gibt es nur hier. */
export function kategorien(rw: Pick<Regelwerk, 'regeln'>): Map<string, Art> {
  const m = new Map<string, Art>();
  for (const r of rw.regeln) if (!m.has(r.kategorie)) m.set(r.kategorie, r.art);
  if (!m.has(SONSTIGES)) m.set(SONSTIGES, 'privat');
  return m;
}

export interface Umsatz { betrag: number; gegenpartei: string; zweck: string; code: string; eigenesKonto: boolean; paypalHaendler?: string }
export interface Einordnung { kategorie: string; art: Art; haendler: string; quelle: 'korrektur' | 'regel' | 'zaehlregel' | 'unbekannt' }

/** Ordnet einen Umsatz ein (rein, getestet). */
export function einordnen(u: Umsatz, rw: Pick<Regelwerk, 'regeln' | 'korrekturen'>, arten = kategorien(rw)): Einordnung {
  const haendler = (u.paypalHaendler || u.gegenpartei || u.zweck.slice(0, 40)).trim();
  if (KARTENAUSGLEICH_CODES.includes(u.code) || u.eigenesKonto) return { kategorie: UEBERTRAG, art: 'nicht_privat', haendler, quelle: 'zaehlregel' };
  const schluessel = haendlerSchluessel(haendler);
  /* Owner-Korrektur geht vor; die jüngste gilt. */
  const k = [...rw.korrekturen].reverse().find((x) => x.haendler === schluessel);
  if (k) return { kategorie: k.kategorie, art: arten.get(k.kategorie) ?? 'privat', haendler, quelle: 'korrektur' };
  if (!u.gegenpartei.trim() && SAMMEL.test(u.zweck)) return { kategorie: 'Sammelüberweisung ohne Einzelzweck', art: 'nicht_privat', haendler, quelle: 'regel' };
  /* Wie Runde 3: „Gegenpartei | Zweck“; der PayPal-Händler hängt am Zweck, damit Regeln auf den Banktext unverändert greifen. */
  const feld = `${u.gegenpartei} | ${u.zweck}${u.paypalHaendler ? ` | ${u.paypalHaendler}` : ''}`;
  for (const r of rw.regeln) {
    if (new RegExp(r.muster, 'i').test(feld)) return { kategorie: r.kategorie, art: r.art, haendler, quelle: 'regel' };
  }
  if (u.betrag > 0) return { kategorie: 'Zufluss ohne Regel', art: 'einnahme', haendler, quelle: 'unbekannt' };
  return { kategorie: SONSTIGES, art: 'privat', haendler, quelle: 'unbekannt' };
}

export interface Uebersicht {
  jahr: number; stand: string;
  konten: { id: number; name: string; privat: number }[];
  monate: string[];
  /** Nur Art privat, je Kategorie Monatssummen (Ausgaben negativ). */
  kategorien: { kategorie: string; summe: number; anzahl: number; monate: Record<string, number> }[];
  burn: { summe: number; monate: Record<string, number> };
  investition: number;
  sonstigesAnteil: number;
  unbekannt: { haendler: string; anzahl: number; summe: number }[];
  auswahl: string[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export interface Zeile extends Umsatz { konto: number; datum: string }

/** Rechnet die Übersicht aus Zeilen (rein, getestet). */
export function rechne(zeilen: Zeile[], rw: Regelwerk, jahr: number, kontoNamen: Map<number, string>, jetzt = new Date()): Uebersicht {
  const arten = kategorien(rw);
  const kat = new Map<string, { summe: number; anzahl: number; monate: Record<string, number> }>();
  const burn = { summe: 0, monate: {} as Record<string, number> };
  const konto = new Map<number, number>();
  const unbekannt = new Map<string, { haendler: string; anzahl: number; summe: number }>();
  let investition = 0;
  for (const z of zeilen) {
    const e = einordnen(z, rw, arten);
    if (e.art === 'investition') investition += z.betrag;
    if (e.art !== 'privat') continue;
    const m = z.datum.slice(0, 7);
    const k = kat.get(e.kategorie) ?? { summe: 0, anzahl: 0, monate: {} };
    k.summe += z.betrag; k.anzahl++; k.monate[m] = (k.monate[m] ?? 0) + z.betrag;
    kat.set(e.kategorie, k);
    burn.summe += z.betrag; burn.monate[m] = (burn.monate[m] ?? 0) + z.betrag;
    konto.set(z.konto, (konto.get(z.konto) ?? 0) + z.betrag);
    if (e.kategorie === SONSTIGES) {
      const s = haendlerSchluessel(e.haendler);
      const u = unbekannt.get(s) ?? { haendler: e.haendler, anzahl: 0, summe: 0 };
      u.anzahl++; u.summe += z.betrag; unbekannt.set(s, u);
    }
  }
  const runden = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([a, b]) => [a, r2(b)]));
  const monate = [...new Set(zeilen.map((z) => z.datum.slice(0, 7)))].filter((m) => m.startsWith(String(jahr))).sort();
  return {
    jahr, stand: jetzt.toISOString(), monate,
    konten: [...rw.konten].map((id) => ({ id, name: kontoNamen.get(id) ?? `Konto ${id}`, privat: r2(konto.get(id) ?? 0) })),
    kategorien: [...kat.entries()].map(([kategorie, v]) => ({ kategorie, summe: r2(v.summe), anzahl: v.anzahl, monate: runden(v.monate) }))
      .sort((a, b) => a.summe - b.summe),
    burn: { summe: r2(burn.summe), monate: runden(burn.monate) },
    investition: r2(investition),
    sonstigesAnteil: burn.summe ? Math.round(((kat.get(SONSTIGES)?.summe ?? 0) / burn.summe) * 1000) / 10 : 0,
    unbekannt: [...unbekannt.values()].map((u) => ({ ...u, summe: r2(u.summe) })).sort((a, b) => a.summe - b.summe).slice(0, 20),
    auswahl: [...arten.entries()].filter(([, a]) => a === 'privat' || a === 'investition').map(([k]) => k).sort(),
  };
}

/** Liest die Umsätze eines Jahres aus der Datenbank, mit PayPal-Anreicherung wie in bewegungen.ts. */
export async function privatausgaben(zustand: string, jahr: number, jetzt = new Date()): Promise<Uebersicht> {
  const { zeilen, rw, namen } = await ladeZeilen(zustand, jahr);
  return rechne(zeilen, rw, jahr, namen, jetzt);
}

/** Umsatzzeilen eines Jahres samt Regelwerk — dieselbe Abfrage für die Übersicht und „Mein Jahr“ (Abos je Händler, 30.12.2026). */
export async function ladeZeilen(zustand: string, jahr: number): Promise<{ zeilen: Zeile[]; rw: Regelwerk; namen: Map<number, string> }> {
  const rw = ladeRegelwerk(ordner(zustand));
  const { rows } = await query<any>(
    `SELECT t.account_id, t.booking_date, t.amount, coalesce(t.counterparty_name, '') AS g, coalesce(t.reference, '') AS z,
            coalesce(t.transaction_code, '') AS code, upper(replace(coalesce(t.counterparty_iban, ''), ' ', '')) AS iban, pp.name AS pp_name
       FROM banking_transactions t
       LEFT JOIN LATERAL (
         SELECT coalesce(z.counterparty_name, f.counterparty_name) AS name
           FROM banking_transactions f
           LEFT JOIN banking_transactions z ON z.account_id = f.account_id AND z.id <> f.id AND coalesce(z.transaction_code, '') <> 'UEBERTRAG'
                AND (z.raw_payload->>'transaktion' = f.raw_payload->>'bezug' OR z.raw_payload->>'bezug' = f.raw_payload->>'bezug')
          WHERE f.raw_payload->>'bank_umsatz' = t.id::text
          ORDER BY (z.raw_payload->>'transaktion' = f.raw_payload->>'bezug') DESC NULLS LAST LIMIT 1) pp ON true
      WHERE t.account_id = ANY($1) AND t.duplicate_of IS NULL
        AND t.booking_date >= make_date($2, 1, 1) AND t.booking_date < make_date($2 + 1, 1, 1)`,
    [rw.konten, jahr]);
  const eigene = new Set((await query<{ iban: string }>(`SELECT upper(replace(iban, ' ', '')) AS iban FROM banking_accounts WHERE iban <> ''`)).rows.map((r) => r.iban));
  const namen = new Map((await query<{ id: number; display_name: string }>(`SELECT id, display_name FROM banking_accounts WHERE id = ANY($1)`, [rw.konten]))
    .rows.map((r) => [Number(r.id), r.display_name]));
  const zeilen: Zeile[] = rows.map((r) => ({
    konto: Number(r.account_id), datum: new Date(r.booking_date).toISOString().slice(0, 10), betrag: Number(r.amount),
    gegenpartei: r.g, zweck: r.z, code: r.code, eigenesKonto: !!r.iban && eigene.has(r.iban), paypalHaendler: r.pp_name || undefined,
  }));
  return { zeilen, rw, namen };
}

export class PrivatFehler extends Error { constructor(public status: number, public code: string, msg: string) { super(msg); } }

/** Owner-Korrektur: Händler → bestehende Kategorie. Neue Kategorien nicht zulässig. Mit Audit. */
export async function regelSetzen(zustand: string, eingabe: { haendler?: string; kategorie?: string }, actor: string, jetzt = new Date()) {
  const dir = ordner(zustand);
  const rw = ladeRegelwerk(dir);
  const haendler = haendlerSchluessel(String(eingabe.haendler ?? ''));
  const kategorie = String(eingabe.kategorie ?? '').trim();
  if (!haendler || haendler.length > 120) throw new PrivatFehler(400, 'HAENDLER', 'Händler fehlt');
  if (!kategorien(rw).has(kategorie)) throw new PrivatFehler(400, 'KATEGORIE', 'Kategorie unbekannt – neue Kategorien nur nach Rückfrage');
  const vorher = [...rw.korrekturen].reverse().find((k) => k.haendler === haendler)?.kategorie ?? null;
  const neu: Korrektur = { haendler, kategorie, von: actor, zeit: jetzt.toISOString() };
  const kp = path.join(dir, 'korrekturen.json');
  fs.writeFileSync(`${kp}.tmp`, JSON.stringify([...rw.korrekturen, neu], null, 1));
  fs.renameSync(`${kp}.tmp`, kp);
  await auditLog({ actor, module: 'sekretariat', action: 'privatausgaben.regel', entityType: 'haendler', entityId: haendler.slice(0, 60),
    before: vorher ? { kategorie: vorher } : undefined, after: { kategorie }, source: 'dashboard' });
  return { ok: true, haendler, kategorie };
}

const euro0 = (n: number) => Math.round(Math.abs(n)).toLocaleString('de-DE') + ' €';

/** Montagszeile fürs Morgenbriefing (rein). Andere Tage: keine Zeile. */
export function privatZeile(u: Uebersicht, wochentag: number, heute: string, link: string): string | null {
  if (wochentag !== 1) return null;
  const monat = heute.slice(0, 7);
  const d = new Date(`${monat}-01T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 1);
  const vormonat = d.toISOString().slice(0, 7);
  const teile = [];
  if (u.burn.monate[vormonat] != null) teile.push(`${vormonat.slice(5)}/${vormonat.slice(2, 4)} ${euro0(u.burn.monate[vormonat])}`);
  teile.push(`${monat.slice(5)}/${monat.slice(2, 4)} bisher ${euro0(u.burn.monate[monat] ?? 0)}`);
  teile.push(`${u.jahr} ${euro0(u.burn.summe)} (unklar ${u.sonstigesAnteil.toLocaleString('de-DE')} %)`);
  return `💶 Privat: ${teile.join(' · ')} → ${link}`;
}
