/**
 * sekretariat/anschaffung — Bestellungen ab 500 € sind eine Owner-Entscheidung, keine „nicht relevante“ Post
 * (Owner 15.12.2026).
 *
 * Befund: Die Bestellbestätigung des Mac mini (Apple, 4.309,00 €, 11.12.2026) wurde aus Yahoo erfasst und richtig
 * gelesen. Nach der Regel „private Käufe: nur die Rechnung ist relevant“ (kontext.ts) legte die KI sie aber ohne
 * Vorgang ab. Owner: „das muss ja auch als Ausgabe registriert sein … stelle sicher, dass diese groben Fehler
 * sich nicht wiederholen.“
 *
 * Regel, deterministisch und ohne KI-Datei (kein Regressionslauf nötig):
 *   1. `anschaffungAusBestellung`: Eine Mail, die die KI als nicht relevant bewertet, wird trotzdem ein Vorgang,
 *      wenn sie eine Bestellung ist (Bestellung/Auftrag/Order im Betreff oder in der Begründung), keine Versand-,
 *      Storno-, Retour- oder Angebotsmail, und einen Betrag von 500 € bis 100.000 € nennt. GMX Eltern nie.
 *   2. Der Vorgang trägt `anschaffung` (Betrag, Händler, Nummer). `anschaffungenWarten` setzt ihn im Stundenlauf
 *      einmal auf „wartet“ (offen → wartet, Akteur stundenlauf, erlaubt laut Übergangstabelle): worauf
 *      „Lieferung und Rechnung <Händler> <Nr> über <Betrag> €“, Termin 21 Tage nach Anlage.
 *      Geweckt wird er wie jedes Warten: durch Post zum Vorgang (Rechnung) oder durch die Abbuchung mit
 *      demselben Betrag (Zahlungsabgleich über `warten.betrag`). Nichts kommt → Termin → offen mit Frist.
 */
import { query } from '../../shared/db/index.js';
import { log as auditLog } from '../../shared/audit/index.js';
import { aendereVorgang, schreibeAbbild } from './speicher.js';
import { setzeWarten, wartenBedingung, type WartenBedingung } from './warten.js';
import type { Bewertung } from './schema.js';
import type { Vorgang } from './lauf.js';

export const ANSCHAFFUNG_SCHWELLE = 500;
const OBERGRENZE = 100_000;
export const ANSCHAFFUNG_WARTEN_TAGE = 21;

const BESTELLUNG = /bestell|auftragsbest|kaufbest|\border\b|purchase|deine bestellung|ihre bestellung/i;
const AUSSCHLUSS = /storn|retour|rücksend|ruecksend|rückgabe|ruecksendung|erstatt|gutschrift|angebot|newsletter|versand|sendung|zustell|lieferstatus|paket|umfrage|bewert|erlebnis|wie war|feedback|zufrieden/i;

export interface Anschaffung { betrag: number; haendler: string; nummer: string | null; element: string; zeit: string; wartenGesetzt?: string }

function haendlerVon(e: { von: string; vonName?: string }): string {
  const name = (e.vonName ?? '').trim();
  if (name && !/^(no-?reply|noreply|info|service|shop)$/i.test(name)) return name.slice(0, 60);
  const domain = (e.von.split('@')[1] ?? e.von).replace(/^(mail|email|orders|shop|shop-de|news)\./i, '');
  return domain.split('.').slice(-2, -1)[0]?.replace(/^./, (c) => c.toUpperCase()) ?? e.von;
}

function nummerAus(b: Bewertung, titel: string): string | null {
  const aus = (b.fakten?.nummern ?? []).map((n) => String(n)).find((n) => /\d{4,}/.test(n));
  if (aus) return aus.replace(/^(bestell(nummer)?|auftrags?(nummer)?|order)\s*(nr\.?)?\s*/i, '').slice(0, 40);
  return titel.match(/\b([A-Z]{0,3}[-_]?\d{6,})\b/)?.[1] ?? null;
}

/** Ist diese als „nicht relevant“ bewertete Mail eine Bestellung ab der Schwelle? */
export function anschaffungAusBestellung(
  e: { kennung: string; typ: string; titel: string; quelle: string; von: string; vonName?: string },
  b: Bewertung, zeit: string,
): Anschaffung | null {
  if (b.relevant || e.typ !== 'mail' || e.quelle === 'gmx') return null;
  const text = `${e.titel} ${b.begruendung ?? ''} ${b.kurzfassung ?? ''}`;
  if (!BESTELLUNG.test(text) || AUSSCHLUSS.test(e.titel)) return null;
  const betraege = (b.fakten?.betraege ?? []).map((x) => Number(x?.betrag)).filter((n) => Number.isFinite(n));
  const betrag = betraege.length ? Math.max(...betraege) : 0;
  if (betrag < ANSCHAFFUNG_SCHWELLE || betrag > OBERGRENZE) return null;
  return { betrag, haendler: haendlerVon(e), nummer: nummerAus(b, e.titel), element: e.kennung, zeit };
}

export function euro(n: number): string {
  return n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Bewertung umstellen: relevant, Kenntnis bis zur Rechnung, mit klarer Kurzfassung. Ändert `b`. */
export function alsAnschaffung(b: Bewertung, a: Anschaffung): void {
  b.relevant = true;
  b.vorschlag = 'f';
  if (!b.objekt) b.objekt = 'privat';
  if (!b.vorgang?.titel) b.vorgang = { ...(b.vorgang ?? { bestehend: null }), titel: `${b.objekt} Bestellung ${a.haendler}${a.nummer ? ` ${a.nummer}` : ''}` };
  b.kurzfassung = `Anschaffung erfasst: ${a.haendler}${a.nummer ? ` ${a.nummer}` : ''}, ${euro(a.betrag)} € – wartet auf Lieferung und Rechnung`;
  b.naechsterSchritt = 'Anschaffung (Bestellung ab 500 €): wartet auf Lieferung und Rechnung. Bei Rechnung Beleg ablegen und buchen; '
    + 'Einmalausgaben über 500 € als Investition, nicht als laufende Privatausgabe.';
  b.begruendung = `Bestellung ab ${ANSCHAFFUNG_SCHWELLE} € ist eine Anschaffung des Owners (Regel 15.12.2026). KI: ${b.begruendung ?? ''}`.slice(0, 600);
}

/** Wartebedingung für einen offenen Anschaffungs-Vorgang, oder null. */
export function anschaffungWarten(v: Pick<Vorgang, 'status' | 'erstellt' | 'warten'> & { anschaffung?: Anschaffung }, zeit: string): WartenBedingung | null {
  const a = v.anschaffung;
  if (!a || a.wartenGesetzt || v.status !== 'offen' || v.warten) return null;
  const basis = Date.parse(v.erstellt ?? a.zeit);
  let termin = new Date((Number.isFinite(basis) ? basis : Date.parse(zeit)) + ANSCHAFFUNG_WARTEN_TAGE * 86_400_000).toISOString().slice(0, 10);
  if (termin <= zeit.slice(0, 10)) termin = new Date(Date.parse(zeit) + 7 * 86_400_000).toISOString().slice(0, 10);
  try {
    return wartenBedingung(`Lieferung und Rechnung ${a.haendler}${a.nummer ? ` ${a.nummer}` : ''} über ${euro(a.betrag)} €`, termin, zeit, 'cc');
  } catch { return null; }
}

/** Stundenlauf: offene Anschaffungs-Vorgänge einmal auf „wartet“ setzen (nach dem Lastschrift-Warten). */
export async function anschaffungenWarten(o: { zustand: string; jetzt?: Date; log?: (s: string) => void; trocken?: boolean }):
  Promise<{ gesetzt: { kennung: string; kurz: string | null; worauf: string; termin: string }[] }> {
  const zeit = (o.jetzt ?? new Date()).toISOString();
  const { rows } = await query<{ daten: Vorgang & { anschaffung?: Anschaffung } }>(
    `SELECT daten FROM sek_vorgaenge WHERE status = 'offen' AND daten ? 'anschaffung' AND NOT (daten->'anschaffung' ? 'wartenGesetzt')`);
  const gesetzt: { kennung: string; kurz: string | null; worauf: string; termin: string }[] = [];
  for (const { daten: v } of rows) {
    const w = anschaffungWarten(v, zeit);
    if (!w) continue;
    gesetzt.push({ kennung: v.kennung, kurz: v.kurz ?? null, worauf: w.worauf, termin: w.termin });
    if (o.trocken) continue;
    let abgewiesen = false;
    const ok = await aendereVorgang(o.zustand, v.kennung, (x) => {
      const neu = anschaffungWarten(x as any, zeit);
      if (!neu) return false;
      setzeWarten(x, neu);
      (x as any).anschaffung = { ...(x as any).anschaffung, wartenGesetzt: zeit };
      x.aktualisiert = zeit;
    }, { abbild: false, akteur: 'stundenlauf', quelle: 'warten.anschaffung', beiAbweisung: () => { abgewiesen = true; } });
    if (!ok || abgewiesen) { gesetzt.pop(); continue; }
    await query(`UPDATE sek_schritte SET status = 'ruht', ruht_von = 'offen', updated_at = now() WHERE vorgang = $1 AND status = 'offen'`, [v.kennung]);
    await query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,'statuswechsel','system','zustandsregel',$2,$3::jsonb,$4)`,
      [v.kennung, `Wartet: ${w.worauf} (Termin ${w.termin.split('-').reverse().join('.')})`, JSON.stringify({ von: 'offen', nach: 'wartet', worauf: w.worauf, termin: w.termin, regel: 'anschaffung' }), zeit]);
    await auditLog({ actor: 'system', module: 'sekretariat', action: 'vorgang.warten-anschaffung', entityType: 'vorgang', entityId: v.kennung,
      before: { status: 'offen' }, after: { status: 'wartet', worauf: w.worauf, termin: w.termin }, source: 'zustandsregel' });
    o.log?.(`[sekretariat] ${v.kurz ?? v.kennung} wartet: ${w.worauf}`);
  }
  if (gesetzt.length && !o.trocken) await schreibeAbbild(o.zustand);
  return { gesetzt };
}
