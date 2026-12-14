/**
 * sekretariat/schlussregel — feste Abschlussregel für Rechnungsvorgänge (Owner 13.12.2026, Baustein 1).
 *
 * WARUM: Nach Zahlung und Buchung ließ die KI-Neubewertung Vorgänge offen, weil „Kostenart prüfen (KI unsicher)“
 * oder eine Cent-Abweichung im Text stand (Befund Holzmanufaktur R26.0234, vier SWT-Rechnungen). Der Owner
 * musste sie von Hand schließen. Stehen Zahlung und Buchung fest und passen die Beträge, ist der Vorgang erledigt —
 * ohne KI-Ermessen. Eine unsichere Kostenart kommt auf die Prüfliste der NK-Vorprüfung (`KOSTENART_KI_UNSICHER`),
 * nicht in den Vorgang.
 *
 * Nicht geschlossen wird, wenn am Vorgang mehr hängt als die Rechnung: Einspruch, Reklamation, Kündigung,
 * Rückforderung, Mahnung, Raten- oder Teilzahlung (Liste `MEHR_ALS_RECHNUNG`). Dort entscheidet weiter die KI
 * bzw. der Owner.
 */
import { betragGleich } from './sperren.js';
import { query } from '../../shared/db/index.js';
import { log as auditLog } from '../../shared/audit/index.js';
import { schreibeAbbild } from './speicher.js';
import { anwenden, zahlungText, type AbgleichOptionen } from './zahlungsabgleich.js';
import type { Vorgang } from './lauf.js';

/** Hinweise, dass der Vorgang mehr ist als „Rechnung bezahlen und buchen“. */
const MEHR_ALS_RECHNUNG = /einspruch|widerspruch|reklamation|beanstand|m[äa]ngel|kündig|kuendig|rückforder|rueckforder|mahnung|teilzahlung|ratenzahlung|\brate\b|anzahlung|abschlagsrechnung|gutschrift erwartet|rechtsanwalt|anwalt/i;

/**
 * Verlangt der nächste Schritt noch etwas vom Owner oder von Dritten? Sätze über Kostenart, Umlage oder eine
 * Cent-Abweichung zählen nicht — das ist genau das KI-Rauschen, das die Regel übergeht (Befund Holzmanufaktur).
 * „Bestätigen“, „entscheiden“, „Owner:“, Rückgabe, Erstattung usw. halten den Vorgang offen (Befund Telekom ZZ5:
 * Objekt noch vom Owner zu bestätigen).
 */
const STARK = /\bowner\b|bestätig|bestaetig|entscheid|senden|antwort|anforder|nachforder|zurückgeb|zurueckgeb|rückgabe|rueckgabe|erstattung|unterschreib|einreich|kündig|kuendig|einspruch|widerspruch|reklam|termin|nachreichen|fehlt/i;
const SCHWACH = /prüf|pruef|klär|klaer|kontroll|abgleich/i;
const RAUSCHEN = /kostenart|umlagef|nk-abrechnung|nebenkostenabrechnung|vorprüfung|abweich|differenz|cent\b/i;
export function verlangtNochEtwas(schritt: string): boolean {
  return String(schritt ?? '').split(/(?<=[.;!?])\s+/).some((satz) => STARK.test(satz) || (SCHWACH.test(satz) && !RAUSCHEN.test(satz)));
}

/**
 * Betrag der Zahlung passt zur Buchung oder zum geprüften Zahlungsplan — die EINE Regel (Stufe 6, sperren.ts): exakt;
 * ±2 % (mindestens 2 Cent) nur, wenn die Zahlung über eine Rechnungsnummer oder vom Owner zugeordnet wurde.
 * Zahlungen ohne `zuordnung` stammen von vor dem 14.12.2026 (alter Weg, eine Woche parallel laut Plan): ±2 % wie bisher.
 */
export function betragPasst(gezahlt: number, soll: number | null | undefined, zuordnung?: 'betrag' | 'nummer' | 'owner'): boolean {
  if (typeof soll !== 'number' || !(soll > 0)) return false;
  return betragGleich(gezahlt, soll, { nummer: zuordnung === 'nummer', owner: zuordnung === 'owner' || zuordnung === undefined });
}

/** Grund für den Abschluss, oder null. Rein, ohne Datenbank (getestet). */
export function schlussGrund(v: Pick<Vorgang, 'status' | 'titel' | 'kurz' | 'naechsterSchritt' | 'kurzfassung' | 'zahlung' | 'buchung' | 'zahlungsplan' | 'wartetAuf' | 'warten'>): string | null {
  if (!v.zahlung || v.buchung?.status !== 'gebucht') return null;
  /* „wartet“ nur, wenn auf die Zahlung gewartet wurde — sonst wartet der Vorgang auf etwas anderes. */
  if (v.status === 'wartet' ? !/zahl|überweis|ueberweis|lastschrift|abbuch|eingang/i.test(String(v.wartetAuf ?? v.warten?.worauf ?? '')) : !['offen', 'freigegeben'].includes(v.status)) return null;
  if (MEHR_ALS_RECHNUNG.test(`${v.titel} ${v.kurz ?? ''}`)) return null;
  if (verlangtNochEtwas(v.naechsterSchritt)) return null;
  const plan = v.zahlungsplan?.sicher ? v.zahlungsplan.betrag : null;
  const weg = v.zahlung.zuordnung;
  if (!betragPasst(v.zahlung.betrag, v.buchung.betrag, weg) && !betragPasst(v.zahlung.betrag, plan, weg)) return null;
  return 'Zahlung und Buchung stehen, Beträge passen';
}

/* Variante A (Stufe 7): SCHLUSS_GRENZE und schlussVorbehalt stehen in sperren.ts (auch anwenden() nutzt sie). */
export { SCHLUSS_GRENZE, schlussVorbehalt } from './sperren.js';
import { schlussVorbehalt } from './sperren.js';

const euro = (b: number) => `${b.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

/** Schlusstext: was gebucht, was bezahlt, wo abgelegt — und wohin eine offene Kostenart-Frage gewandert ist. */
export function schlussText(v: Pick<Vorgang, 'zahlung' | 'buchung'>): { naechsterSchritt: string; kurzfassung: string } {
  const b = v.buchung!;
  const z = v.zahlung!;
  const teile = [
    `Erledigt: gebucht${b.betrag ? ` ${euro(b.betrag)}` : ''}${b.buchungId ? ` (#${b.buchungId}${b.kostenart ? `, ${b.kostenart}` : ''})` : ''}`,
    `bezahlt: ${zahlungText(z)}`,
  ];
  if (b.ablage) teile.push(`Beleg unter ${b.ablage}`);
  const pruefen = b.pruefen ? ' Die Kostenart steht als Hinweis in der Vorprüfung der Nebenkostenabrechnung.' : '';
  const tag = new Date(`${z.datum}T12:00:00Z`).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit' });
  return { naechsterSchritt: `${teile.join('; ')}.${pruefen}`, kurzfassung: `Verbucht und bezahlt ${tag.replace(/\.?$/, '.')}` };
}

/** Alle offenen Rechnungsvorgänge mit Zahlung und Buchung schließen (stündlich nach Zahlungs- und Buchungsabgleich). */
export async function schlussAbgleich(o: AbgleichOptionen): Promise<{ geprueft: number; erledigt: string[] }> {
  const log = o.log ?? (() => {});
  const zeit = (o.jetzt ?? new Date()).toISOString();
  const { rows } = await query<{ daten: Vorgang }>(
    `SELECT daten FROM sek_vorgaenge WHERE status IN ('offen','wartet','freigegeben')
        AND daten ? 'zahlung' AND daten->'buchung'->>'status' = 'gebucht'`);
  const erledigt: string[] = [];
  for (const { daten: v } of rows) {
    const grund = schlussGrund(v);
    if (!grund) continue;
    /* Variante A (Stufe 7): verfehlt der Vorgang eine Bedingung, wird der Abschluss ein Vorschlag — einmal. */
    const vorbehalt = schlussVorbehalt(v);
    if (vorbehalt) {
      if (String(v.naechsterSchritt ?? '').startsWith('Abschluss vorgeschlagen')) continue;
      if (o.trocken) { log(`[trocken] Schluss-Vorschlag ${v.kurz ?? v.kennung}: ${vorbehalt}`); continue; }
      const t = schlussText(v);
      await anwenden(o.zustand, v, { naechsterSchritt: `Abschluss vorgeschlagen (${vorbehalt}) – bitte „Erledigt“ bestätigen. ${t.naechsterSchritt}`.slice(0, 1500), kurzfassung: t.kurzfassung },
        false, `Abschluss vorgeschlagen: ${grund}; ${vorbehalt}`, () => {}, zeit, 'schlussregel');
      log(`[sekretariat] Schluss-Vorschlag ${v.kurz ?? v.kennung}: ${vorbehalt}`);
      continue;
    }
    if (o.trocken) { log(`[trocken] Schluss ${v.kurz ?? v.kennung}: ${grund}`); erledigt.push(v.kennung); continue; }
    await anwenden(o.zustand, v, schlussText(v), true, `Abschluss nach fester Regel: ${grund}`, () => {}, zeit, 'schlussregel');
    await auditLog({ actor: 'system', module: 'sekretariat', action: 'vorgang.schlussregel', entityType: 'vorgang', entityId: v.kennung,
      after: { zahlung: v.zahlung?.umsatz, buchung: v.buchung?.buchungId, grund }, source: 'schlussregel' });
    erledigt.push(v.kennung);
    log(`[sekretariat] Schluss ${v.kurz ?? v.kennung}: ${grund}`);
  }
  if (erledigt.length && !o.trocken) await schreibeAbbild(o.zustand);
  return { geprueft: rows.length, erledigt };
}
