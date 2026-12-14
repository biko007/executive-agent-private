/**
 * sekretariat/warten — Status „wartet“ mit Termin (Owner 11.12.2026 10:49: „Genau, wir brauchen eine Kategorie wartet mit Termin“).
 *
 * Anlass: Privat-Storno-TeslaCybertruck stand auf „Ergebnis prüfen“, obwohl cc nur meldete „Frist 22.12. steht schon“ —
 * der Owner hatte nichts zu prüfen, es wird auf die Tesla-Rückerstattung gewartet.
 *
 * Abgrenzung:
 *   - „wartet“  = Es kommt etwas von außen (Zahlung, Antwort der Gegenseite, Lieferung, Frist). Nichts für den Owner,
 *                 bis es eintrifft oder der Termin erreicht ist. Pflicht: worauf + Termin.
 *   - „ruhend“  = vom Owner bewusst zurückgestellt (ruhen.ts), Bedingung + Wiedervorlage.
 *
 * Wecken (Stundenlauf, gleiche feste Regel wie beim Ruhen, keine KI): passender Umsatz (Betrag ±2 % und Stichwort)
 * oder neue Post mit Stichwort → wieder offen, „Ergebnis prüfen“ mit Hinweis, was eingetroffen ist. Neue Post, die dem
 * Vorgang zugeordnet wird, weckt ihn sofort (lauf.ts). Spätestens am Termin wieder offen: „Überfällig: … ist nicht
 * eingetroffen“, dazu eine Frist am selben Tag → „⚡ Jetzt handeln“ im Briefing.
 *
 * Alter Bestand „wartet“ ohne `warten` (wartet auf Owner bzw. eigene Antwort, gesendet.ts) bleibt unverändert.
 */
import { query } from '../../shared/db/index.js';
import { log as auditLog } from '../../shared/audit/index.js';
import { aendereVorgang, schreibeAbbild } from './speicher.js';
import { kurzfassungKuerzen } from './schema.js';
import { betragAus, worteAus, ladeNeueDaten, anlassSeit } from './ruhen.js';
import type { Vorgang } from './lauf.js';

export interface WartenBedingung {
  /** worauf gewartet wird (Owner- oder cc-Text) */
  worauf: string;
  /** JJJJ-MM-TT: spätestens dann wird nachgesehen */
  termin: string;
  /** Beginn des Wartens (ISO); nur Daten danach zählen */
  seit: string;
  /** fest aus dem Text gelesen */
  betrag: number | null;
  worte: string[];
  /** wer das Warten gesetzt hat */
  quelle: 'owner' | 'cc' | 'bestand';
  /** Kalendereintrag (Häkchen), falls angelegt */
  kalender?: { id: string; angelegt: string };
  /** Angekündigte Zahlung (Owner-Freigabe 14.12.2026 „go Lastschrift-Wartelogik“): geweckt wird nur durch den
      Zahlungsabgleich (Umsatz am Vorgang); überfällig erst `nachfristTage` nach dem Termin. */
  art?: 'lastschrift' | 'zahlung';
  nachfristTage?: number;
}

export class WartenFehler extends Error {
  constructor(public code: 'WORAUF_FEHLT' | 'TERMIN_FEHLT' | 'TERMIN_VERGANGEN' | 'EIGENE_ZAHLUNG', msg: string) { super(msg); }
}

/**
 * Wörter, die beim Warten in vielen fremden Umsätzen und Betreffzeilen stehen und darum nichts unterscheiden
 * (Probe am Bestand 11.12.2026: „GmbH“ + Betrag ±2 % traf die Stadtwerke statt Maurer, „Rückerstattung“ einen fremden
 * Revolut-Umsatz, der Absender „tobagrown“ jede TobaGrown-Mail). Ergänzt die Füllwörter aus ruhen.ts.
 */
const WARTEN_FUELL = new Set(['gmbh', 'mbh', 'gbr', 'ohg', 'zahlungseingang', 'erstattung', 'rückerstattung', 'rueckerstattung',
  'gutschrift', 'rückzahlung', 'rueckzahlung', 'rückgabe', 'lastschrift', 'abbuchung', 'überweisung', 'anzahlung', 'zahlungslauf',
  'bestätigung', 'bestaetigung', 'lieferung', 'versand', 'termin', 'frist', 'kunde', 'kundennummer']);

export function wartenBedingung(text: string | undefined, termin: string | undefined, zeit: string, quelle: WartenBedingung['quelle']): WartenBedingung {
  const worauf = String(text ?? '').trim();
  if (worauf.length < 5) throw new WartenFehler('WORAUF_FEHLT', 'Wartet braucht einen Text: worauf wird gewartet?');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(termin ?? ''))) throw new WartenFehler('TERMIN_FEHLT', 'Wartet braucht einen Termin (JJJJ-MM-TT)');
  if (termin! <= zeit.slice(0, 10)) throw new WartenFehler('TERMIN_VERGANGEN', 'Der Termin muss nach heute liegen');
  /* Owner 13.12.2026: Eine Zahlung, die der Owner selbst leisten muss, ist seine Aufgabe, kein Warten auf Dritte
     (Befund: Maurer 531,63 € stand „wartet auf Zahlung … (Zahlungslauf)“, obwohl nichts überwiesen war). */
  if (eigeneZahlung(worauf)) throw new WartenFehler('EIGENE_ZAHLUNG', 'Eine eigene Zahlung ist eine Aufgabe für Sie, kein Warten – sie steht unter „Zahlungen“');
  return { worauf: worauf.slice(0, 500), termin: termin!, seit: zeit, betrag: betragAus(worauf), worte: worteAus(worauf).filter((w) => !WARTEN_FUELL.has(w)), quelle };
}

/** Status setzen (im Vorgangsobjekt, ohne Speichern): gemeinsam für Dashboard, Rückmeldung und Bestand. */
export function setzeWarten(v: Vorgang, w: WartenBedingung): void {
  v.status = 'wartet';
  v.warten = w;
  v.wartetAuf = w.worauf;
  delete v.ruhen;
  delete v.eigeneAntwort;
}

/** Warten beenden (im Vorgangsobjekt): wieder offen mit Hinweis. `ueberfaellig`: Termin erreicht, nichts eingetroffen. */
export function beendeWarten(v: Vorgang, grund: string, zeit: string, ueberfaellig: boolean): void {
  const w = v.warten;
  v.status = 'offen';
  v.geweckt = { zeit, grund, bedingung: w?.worauf ?? null };
  if (ueberfaellig && w) {
    /* Eine Frist am Termintag bringt den Vorgang in „⚡ Jetzt handeln“ (Briefing liest fristen[]). */
    const schon = (v.fristen ?? []).some((f: any) => f.termin === w.termin && !f.erledigt);
    const was = w.art ? `${NICHT_EINGEGANGEN[w.art]}: ${w.worauf}` : `Überfällig: ${w.worauf} ist nicht eingetroffen`;
    if (!schon) v.fristen = [...(v.fristen ?? []), { termin: w.termin, was, angelegt: zeit } as any];
    if (!v.frist || v.frist > w.termin) v.frist = w.termin;
  }
  delete v.warten;
  delete v.wartetAuf;
  const kopf = ueberfaellig ? (w?.art ? NICHT_EINGEGANGEN[w.art] : 'Überfällig') : 'Eingetroffen';
  v.kurzfassung = kurzfassungKuerzen(`${kopf} – ${grund}. ${v.kurzfassung ?? ''}`);
  v.aktualisiert = zeit;
}

/**
 * Richtung aus dem Text: Wer auf eine Erstattung/einen Eingang wartet, dem hilft eine Abbuchung desselben Gegenübers
 * nicht (Befund Bestand 11.12.2026: Tesla-Rückerstattung ohne bekannten Betrag — jede Supercharger-Abbuchung hätte
 * geweckt). Nur eindeutige Wörter; sonst zählen beide Richtungen wie beim Ruhen.
 */
/** Eigene, noch zu leistende Zahlung (Überweisung an …): nie „wartet“. Lastschrift/Abbuchung durch Dritte bleibt erlaubt. */
export function eigeneZahlung(text: string): boolean {
  const t = text.toLowerCase();
  if (/(lastschrift|abbuchung|eingang|erstattung|gutschrift|rückzahlung|rueckzahlung)/.test(t)) return false;
  return /(überweisung an|ueberweisung an|zahlung an |zahlung von [\d.,]+ ?(€|eur) an |[\d.,]+ ?(€|eur) an |zahlungslauf)/.test(t);
}

export function richtungAus(text: string): 'ein' | 'aus' | null {
  const t = text.toLowerCase();
  const ein = /(eingang|erstattung|gutschrift|rückzahlung|rueckzahlung)/.test(t);
  const aus = /(lastschrift|abbuchung|überweisung an|ueberweisung an|zahlung an |€ an |eur an )/.test(t);
  return ein === aus ? null : ein ? 'ein' : 'aus';
}

/** Stundenlauf: wartende Vorgänge mit Termin prüfen (nach Belegautomatik und Zahlungsabgleich). */
export async function wartendePruefen(o: { zustand: string; jetzt?: Date; log?: (s: string) => void }):
  Promise<{ geprueft: number; geweckt: { kennung: string; kurz: string | null; grund: string; ueberfaellig: boolean }[] }> {
  const log = o.log ?? (() => {});
  const zeit = (o.jetzt ?? new Date()).toISOString();
  const heute = zeit.slice(0, 10);
  const { rows } = await query<{ daten: Vorgang }>(`SELECT daten FROM sek_vorgaenge WHERE status = 'wartet' AND daten ? 'warten'`);
  const liste = rows.map((r) => r.daten).filter((v) => v.warten?.seit);
  const geweckt: { kennung: string; kurz: string | null; grund: string; ueberfaellig: boolean }[] = [];
  if (!liste.length) return { geprueft: 0, geweckt };
  const daten = await ladeNeueDaten(liste.map((v) => v.warten!.seit).sort()[0]);
  for (const v of liste) {
    const w = v.warten!;
    const richtung = richtungAus(w.worauf);
    /* Post: nur der Betreff zählt, nicht der Absender — sonst weckt jede Tesla-Mail die Cybertruck-Erstattung
       (Probe 11.12.2026). Post, die dem Vorgang zugeordnet wird, weckt ohnehin (lauf.ts). */
    const post = daten.e.map((x) => ({ ...x, von: '' }));
    const umsaetze = richtung ? daten.u.filter((x) => (Number(x.amount) > 0) === (richtung === 'ein')) : daten.u;
    /* Angekündigte Zahlung: Wecken nur über den Zahlungsabgleich (der setzt Umsatz und Gegenkonto und beendet das
       Warten, zahlungsabgleich.ts anwenden) — ein bloßer Betragstreffer hier brächte den Vorgang ohne Gegenkonto vor. */
    const anlass = w.art ? null : anlassSeit(w, { u: umsaetze, e: post });
    let grund: string | null = null;
    let ueberfaellig = false;
    if (anlass) grund = `${anlass} (erwartet: ${w.worauf})`;
    else if (w.art && plusTage(w.termin, w.nachfristTage ?? 0) <= heute) { grund = `${NICHT_EINGEGANGEN[w.art]} (${w.worauf}, Nachfrist ${w.nachfristTage ?? 0} Tage)`; ueberfaellig = true; }
    else if (!w.art && w.termin <= heute) { grund = `Termin ${w.termin} erreicht: ${w.worauf} ist nicht eingetroffen`; ueberfaellig = true; }
    if (!grund) continue;
    let abgewiesen = false;
    await aendereVorgang(o.zustand, v.kennung, (x) => {
      if (x.status !== 'wartet' || !x.warten) return false;
      beendeWarten(x, grund!, zeit, ueberfaellig);
    }, { abbild: false, akteur: ueberfaellig ? 'terminueberwachung' : 'stundenlauf', quelle: 'warten.wecken', beiAbweisung: () => { abgewiesen = true; } });
    /* Stufe 2: Vorrang (Owner < 24 h) — bleibt „wartet“, speicher.ts stellt das Wecken zurück (zurueckgestellt.ts). */
    if (abgewiesen) { log(`[sekretariat] ${v.kurz ?? v.kennung}: Wecken zurückgestellt (Owner-Vorrang)`); continue; }
    await query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,'statuswechsel','system','zustandsregel',$2,$3::jsonb,$4)`,
      [v.kennung, `Warten beendet: ${grund}`, JSON.stringify({ von: 'wartet', nach: 'offen', worauf: w.worauf, termin: w.termin, ueberfaellig }), zeit]);
    await auditLog({ actor: 'system', module: 'sekretariat', action: 'vorgang.warten-beendet', entityType: 'vorgang', entityId: v.kennung,
      before: { status: 'wartet', termin: w.termin }, after: { status: 'offen', grund }, source: 'zustandsregel' });
    geweckt.push({ kennung: v.kennung, kurz: v.kurz ?? null, grund, ueberfaellig });
    log(`[sekretariat] ${v.kurz ?? v.kennung} wieder offen: ${grund}`);
  }
  if (geweckt.length) await schreibeAbbild(o.zustand);
  return { geprueft: liste.length, geweckt };
}

/** Termin aus dem Report-Kopf bzw. der Frist: nur ein Datum nach heute zählt. */
export function wartenTermin(kopfTermin: string | undefined, frist: string | null | undefined, heute: string): string | null {
  for (const t of [kopfTermin, frist]) {
    const d = String(t ?? '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d > heute) return d;
  }
  return null;
}

/** Montagszeile im Morgenbriefing: „⏳ wartet: n (davon m Termin diese Woche)“; null bei 0. */
export function wartetZeile(vorgaenge: Array<Pick<Vorgang, 'status' | 'warten'>>, heute: string): string | null {
  const w = vorgaenge.filter((v) => v.status === 'wartet' && v.warten?.termin);
  if (!w.length) return null;
  const ende = new Date(Date.parse(`${heute}T12:00:00Z`) + 6 * 86_400_000).toISOString().slice(0, 10);
  const woche = w.filter((v) => v.warten!.termin <= ende).length;
  return `⏳ wartet: ${w.length}${woche ? ` (davon ${woche} Termin diese Woche)` : ''} → https://app.bikobickel.de/dashboard/?tab=sekretariat&ansicht=wartet`;
}

/* ── Angekündigte Lastschrift/Zahlung (Owner-Freigabe 14.12.2026 „go Lastschrift-Wartelogik“) ─────────────────────
   Anlass: Getränkerechnung Zisch-Frisch (Lastschrift 17.12.) lag als „Wartet auf Ihre Freigabe“ mit der Warnung
   „Gegenkonto/Quelle fehlt“ vor — der Bankumsatz kann vor dem Lastschrifttermin nicht existieren.
   Regel: Zahlungsplan Lastschrift (Gläubiger zieht ein) oder Erstattung (Eingang) mit Datum nach heute, kein Umsatz
   am Vorgang → „wartet“, Termin = Fälligkeit. Der Zahlungsabgleich weckt mit Umsatz und Gegenkonto; ohne Umsatz
   3 Tage nach dem Termin → offen mit „Lastschrift nicht eingegangen“ / „Zahlung nicht erfolgt“, erst dann gilt die
   Pflichtdaten-Warnung. Eine eigene Überweisung bleibt Owner-Aufgabe und wartet nie (Owner 13.12.2026). Je
   Zahlungsplan genau einmal (`lastschriftWarten.hash`): Holt der Owner den Vorgang zurück, bleibt er offen. */
export const NACHFRIST_TAGE = 3;
const NICHT_EINGEGANGEN = { lastschrift: 'Lastschrift nicht eingegangen', zahlung: 'Zahlung nicht erfolgt' } as const;

export function plusTage(tag: string, n: number): string {
  return new Date(Date.parse(`${tag}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}
const tagDe = (t: string) => `${t.slice(8, 10)}.${t.slice(5, 7)}.${t.slice(0, 4)}`;

/** Erwartete Zahlung (Erstattung) nur mit nahem Termin: ein Datum Jahre voraus ist eine Antragsfrist, keine Ankündigung
    (Probe Bestand 14.12.2026: CH-Quellensteuer „fällig 31.12.2029“ = Rückforderungsfrist, der Owner muss entscheiden). */
export const ERSTATTUNG_HOECHSTENS_TAGE = 45;
/** Verlangt der Schritt eine Handlung des Owners, wird nicht gewartet. */
const OWNER_HANDLUNG = /(entscheid|einreich|beantrag|antrag stellen|zurückforder|zurueckforder|widerspruch|einspruch|kündig|kuendig)/i;
type LastschriftVorgang = Pick<Vorgang, 'status' | 'zahlungsplan' | 'zahlung'> & { naechsterSchritt?: string; lastschriftWarten?: { hash: string; zeit: string } };
/** Rein: Bedingung für das Warten auf eine angekündigte Zahlung, oder null. */
export function lastschriftWarten(v: LastschriftVorgang, zeit: string): WartenBedingung | null {
  const p = v.zahlungsplan;
  if (v.status !== 'offen' || !p || v.zahlung) return null;
  if (p.art !== 'lastschrift' && p.art !== 'erstattung') return null;
  const termin = String(p.faellig ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(termin) || termin <= zeit.slice(0, 10)) return null;
  if (v.lastschriftWarten?.hash === p.hash) return null;
  if (p.art === 'erstattung' && termin > plusTage(zeit.slice(0, 10), ERSTATTUNG_HOECHSTENS_TAGE)) return null;
  if (OWNER_HANDLUNG.test(String(v.naechsterSchritt ?? ''))) return null;
  const wer = String(p.empfaenger ?? '').trim();
  const worauf = p.art === 'lastschrift' ? `Lastschrift ${wer || 'Gläubiger'} ${tagDe(termin)}` : `Zahlung fällig ${tagDe(termin)}${wer ? ` (${wer})` : ''}`;
  return { worauf, termin, seit: zeit, betrag: p.betrag ?? null, worte: worteAus(wer).filter((w) => !WARTEN_FUELL.has(w)), quelle: 'cc',
    art: p.art === 'lastschrift' ? 'lastschrift' : 'zahlung', nachfristTage: NACHFRIST_TAGE };
}

/** Stundenlauf (nach dem Zahlungslauf): offene Vorgänge mit angekündigter Zahlung auf „wartet“. `trocken`: nur melden. */
export async function lastschriftenWarten(o: { zustand: string; jetzt?: Date; log?: (s: string) => void; trocken?: boolean }):
  Promise<{ gesetzt: { kennung: string; kurz: string | null; worauf: string; termin: string }[] }> {
  const zeit = (o.jetzt ?? new Date()).toISOString();
  const { rows } = await query<{ daten: Vorgang & LastschriftVorgang }>(
    `SELECT daten FROM sek_vorgaenge WHERE status = 'offen' AND daten->'zahlungsplan'->>'art' IN ('lastschrift','erstattung')`);
  const gesetzt: { kennung: string; kurz: string | null; worauf: string; termin: string }[] = [];
  for (const { daten: v } of rows) {
    const w = lastschriftWarten(v, zeit);
    if (!w) continue;
    gesetzt.push({ kennung: v.kennung, kurz: v.kurz ?? null, worauf: w.worauf, termin: w.termin });
    if (o.trocken) continue;
    const hash = v.zahlungsplan!.hash;
    let abgewiesen = false;
    const ok = await aendereVorgang(o.zustand, v.kennung, (x) => {
      const neu = lastschriftWarten(x as any, zeit);
      if (!neu) return false;
      setzeWarten(x, neu);
      (x as any).lastschriftWarten = { hash, zeit };
      x.aktualisiert = zeit;
    }, { abbild: false, akteur: 'stundenlauf', quelle: 'warten.lastschrift', beiAbweisung: () => { abgewiesen = true; } });
    /* Stufe 2: Vorrang (Owner < 24 h) — bleibt offen; der nächste Stundenlauf versucht es nach Ablauf der Sperre erneut. */
    if (!ok || abgewiesen) { gesetzt.pop(); continue; }
    /* Nichts freizugeben, solange gewartet wird (wie „wartet“ im Dashboard, akte.ts). */
    await query(`UPDATE sek_schritte SET status = 'ruht', ruht_von = 'offen', updated_at = now() WHERE vorgang = $1 AND status = 'offen'`, [v.kennung]);
    await query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,'statuswechsel','system','zustandsregel',$2,$3::jsonb,$4)`,
      [v.kennung, `Wartet: ${w.worauf} (Termin ${tagDe(w.termin)}, danach ${NACHFRIST_TAGE} Tage Nachfrist)`, JSON.stringify({ von: 'offen', nach: 'wartet', worauf: w.worauf, termin: w.termin, regel: 'lastschrift' }), zeit]);
    await auditLog({ actor: 'system', module: 'sekretariat', action: 'vorgang.warten-lastschrift', entityType: 'vorgang', entityId: v.kennung,
      before: { status: 'offen' }, after: { status: 'wartet', worauf: w.worauf, termin: w.termin }, source: 'zustandsregel' });
    o.log?.(`[sekretariat] ${v.kurz ?? v.kennung} wartet: ${w.worauf}`);
  }
  if (gesetzt.length && !o.trocken) await schreibeAbbild(o.zustand);
  return { gesetzt };
}
