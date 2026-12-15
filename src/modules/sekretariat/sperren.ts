/**
 * sekretariat/sperren — harte Sperren des Zahlungsabgleichs (Umbau Vorgangsverwaltung Stufe 6,
 * Owner-Freigabe 14.12.2026 17:40: „1. wird programmiert und wir programmieren bis zum Ziel ohne Unterbrechung!“).
 *
 * ANLASS (Fehlerbild 4, 14.12.2026): Die Aktenprüfung schlug für den privaten Vorgang Zisch-Frisch zwei
 * Milkau-Umsätze (nur „Name“: das Wort „frisch“) und einen Umsatz vom Mietkonto vor.
 *
 *  (a) MANDANT: Kontoinhaber des Umsatzes = Rechtsträger des Vorgangs (aus den Stammdaten: `properties.owner` je
 *      Objekt, `v.mandant`), sonst weder Treffer noch Vorschlag. Dazu: Ein Immobilienkonto (Mietkonto, Stromkonto)
 *      passt nur zu Vorgängen eines Objekts — nie zu „privat“. Unbekannter Rechtsträger → keine Zuordnung (fail-closed).
 *      Ausnahme GEMISCHTES KONTO (Owner 14.12.2026 19:27, wörtlich: „Eine Einschränkung Konto Nr. 21429268 bei der KSK
 *      ist sowohl für Mieteingänge als auch für Privatausgaben da, das ist ein gemischtes Konto.“): Konten in der
 *      Einstellung `banking_gemischte_konten` (system_settings, Liste von { id, ende, grund }) passen zu Objektvorgängen
 *      UND zu „privat“ — aber weiter nur zum Rechtsträger des Kontoinhabers (KSK …9268: Owner persönlich, also nie
 *      La Perla/N24, bikolino oder Familie).
 *  (b) NAME NIE ALLEIN: Ein Namenstreffer braucht zusätzlich einen belegten Betrag oder eine Rechnungsnummer.
 *  (c) EINE TOLERANZREGEL für Abgleich, Beinahe-Treffer, Schlussregel und Wecken: exakter Betrag (auf den Cent);
 *      ±2 % (mindestens 2 Cent) nur zusammen mit einer Rechnungsnummer oder einer Owner-Bestätigung.
 */
import type { Vorgang } from './lauf.js';

export type Traeger = 'personal' | 'la_perla_gmbh' | 'bikolino' | 'saengerheim' | 'familie' | 'unbekannt';
export interface KontoMandant { traeger: Traeger; immobilienKonto: boolean }
export interface VorgangMandant { traeger: Traeger; objektVorgang: boolean }

/** Kontoinhaber → Rechtsträger. Ohne Inhaber (Revolut, PayPal) = Owner persönlich (Arbeitsannahme: beide Konten
 *  laufen auf Herrn Bickel, Stand banking_accounts 14.12.2026). */
/**
 * Immobilienkonten nach banking_accounts.id, nicht nach Bezeichnung (Owner 14.12.2026 19:32: alle Konten werden
 * umbenannt — kein Verhalten darf vom Namen abhängen): KSK …8621 Mieterstrom MG24, KSK …9268 Miete & Privat
 * (zusätzlich gemischt, siehe ladeGemischteKonten), KSK …5844 Mieterstrom N24.
 */
export const IMMOBILIEN_KONTEN: ReadonlySet<number> = new Set([6, 7, 202]);

export function kontoMandant(inhaber: string | null | undefined, kontoId: number | null | undefined, gemischt = false): KontoMandant {
  const i = String(inhaber ?? '').trim();
  const traeger: Traeger = !i ? 'personal'
    : /la\s*perla/i.test(i) ? 'la_perla_gmbh'
    : /bikolino/i.test(i) ? 'bikolino'
    : /s(ä|ae)ngerheim/i.test(i) ? 'saengerheim'
    : /bickel/i.test(i) ? 'personal'
    : 'unbekannt';
  /* Gemischtes Konto (Owner 14.12.2026): kein reines Immobilienkonto. */
  return { traeger, immobilienKonto: !gemischt && kontoId != null && IMMOBILIEN_KONTEN.has(Number(kontoId)) };
}

/** Objektkürzel (klein) → properties.owner ('personal', 'la_perla_gmbh'). */
export type ObjektTraeger = Map<string, string>;

export function vorgangMandant(v: Pick<Vorgang, 'objekt' | 'mandant'>, objekte: ObjektTraeger): VorgangMandant {
  const m = String(v.mandant ?? '').trim().toLowerCase();
  if (m === 'familie') return { traeger: 'familie', objektVorgang: false };
  if (m === 'bikolino') return { traeger: 'bikolino', objektVorgang: false };
  if (/la\s*perla/.test(m)) return { traeger: 'la_perla_gmbh', objektVorgang: false };
  /* „privat“ als Mandant sagt nichts über das Objekt: dann entscheidet das Objektfeld. */
  if (m && m !== 'privat') return { traeger: 'unbekannt', objektVorgang: false };
  const o = String(v.objekt ?? '').trim().toLowerCase();
  if (!o || o === 'privat') return { traeger: 'personal', objektVorgang: false };
  /* „abc-raum“ gehört zum Objekt „abc“: Kürzel vor dem ersten Bindestrich. */
  const owner = objekte.get(o) ?? objekte.get(o.split('-')[0]);
  if (!owner) return { traeger: 'unbekannt', objektVorgang: false };
  /* Seit 14.12.2026 gibt es mit GP9 (Büro Take-off GewerbePark 9, owner 'saengerheim') ein Objekt einer weiteren Gesellschaft. */
  const traeger: Traeger = owner === 'personal' ? 'personal' : owner === 'la_perla_gmbh' ? 'la_perla_gmbh'
    : owner === 'saengerheim' ? 'saengerheim' : owner === 'bikolino' ? 'bikolino' : 'unbekannt';
  return { traeger, objektVorgang: true };
}

export function mandantPasst(k: KontoMandant, v: VorgangMandant): boolean {
  if (k.traeger === 'unbekannt' || v.traeger === 'unbekannt' || k.traeger !== v.traeger) return false;
  if (k.immobilienKonto && !v.objektVorgang) return false;
  return true;
}

/** (c) Die eine Betragsregel. `ist`/`soll` in Euro, Vorzeichen egal. */
export function betragGleich(ist: number, soll: number | null | undefined, o: { nummer?: boolean; owner?: boolean } = {}): boolean {
  if (typeof soll !== 'number' || !(Math.abs(soll) > 0)) return false;
  const a = Math.round(Math.abs(ist) * 100), b = Math.round(Math.abs(soll) * 100);
  if (a === b) return true;
  return !!(o.nummer || o.owner) && Math.abs(a - b) <= Math.max(2, b * 0.02);
}

/** Dieselbe Regel in Cent (für die Betragskarten des Abgleichs). */
export function centGleich(a: number, b: number, o: { nummer?: boolean; owner?: boolean } = {}): boolean {
  return a === b || (!!(o.nummer || o.owner) && Math.abs(a - b) <= Math.max(2, b * 0.02));
}

/** Wörter mit mindestens vier Ziffern (Rechnungs-, Kunden-, Vertragsnummern) im Bedingungstext. */
export function nummernIn(worte: string[]): string[] {
  return worte.filter((w) => (w.match(/[0-9]/g) ?? []).length >= 4);
}

/**
 * Lädt die Objekt-Rechtsträger aus den Stammdaten. Nur wenn die Tabelle `properties` fehlt (Test-Datenbanken des
 * Sekretariats legen sie nicht an), liefert es `undefined` — dann prüft der Abgleich ohne Mandantensperre wie bis
 * 14.12.2026. Jeder andere Fehler bricht ab (fail-closed: lieber kein Abgleich als einer ohne Sperre).
 */
export async function ladeObjektTraeger(q: (sql: string) => Promise<{ rows: Array<{ code: string; owner: string | null }> }>): Promise<ObjektTraeger | undefined> {
  try {
    const { rows } = await q(`SELECT lower(code) AS code, owner FROM properties`);
    return new Map(rows.filter((r) => r.owner).map((r) => [r.code, String(r.owner)]));
  } catch (e: any) {
    if (e?.code === '42P01') return undefined;
    throw e;
  }
}

/** Einstellung mit den gemischten Konten (Owner 14.12.2026 19:27). */
export const GEMISCHTE_KONTEN_SCHLUESSEL = 'banking_gemischte_konten';

/** IDs der gemischten Konten (banking_accounts.id). Fehlt Tabelle oder Eintrag: keine (bisheriges Verhalten). */
export async function ladeGemischteKonten(q: (sql: string, p?: unknown[]) => Promise<{ rows: Array<{ value: unknown }> }>): Promise<Set<number>> {
  try {
    const { rows } = await q(`SELECT value FROM system_settings WHERE key = $1`, [GEMISCHTE_KONTEN_SCHLUESSEL]);
    const v = rows[0]?.value;
    const liste = Array.isArray(v) ? v : typeof v === 'string' ? JSON.parse(v) : [];
    return new Set(liste.map((x: any) => Number(x?.id)).filter((n: number) => Number.isInteger(n) && n > 0));
  } catch (e: any) {
    if (e?.code === '42P01') return new Set();
    throw e;
  }
}

/** Grenze wie die Belegautomatik (AUTO_GRENZE): darüber schließt die Regel nicht selbst. */
export const SCHLUSS_GRENZE = 10_000;

/**
 * Variante A (Umbau Stufe 7, Owner-Entscheidung 14.12.2026): Die Schlussregel schließt selbst nur, wenn der Betrag
 * unter 10.000 € liegt und die Kostenart der Buchung aus einer Regel stammt (oder Sie den Vorschlag bestätigt haben).
 * Die 24-h-Owner-Sperre der Übergangstabelle ist seit 15.12.2026 entfernt (Owner: „24h-Sperre überall entfernen“).
 * Rein: Grund für den Vorbehalt oder null.
 */
export function schlussVorbehalt(v: Pick<Vorgang, 'zahlung' | 'buchung'>): string | null {
  if (v.zahlung && Math.abs(v.zahlung.betrag) >= SCHLUSS_GRENZE) return `Betrag ab ${SCHLUSS_GRENZE.toLocaleString('de-DE')} €`;
  if (v.buchung?.ki && !v.buchung.bestaetigt) return 'Kostenart der Buchung von der KI';
  return null;
}
