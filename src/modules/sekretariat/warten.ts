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
    if (!schon) v.fristen = [...(v.fristen ?? []), { termin: w.termin, was: `Überfällig: ${w.worauf} ist nicht eingetroffen`, angelegt: zeit } as any];
    if (!v.frist || v.frist > w.termin) v.frist = w.termin;
  }
  delete v.warten;
  delete v.wartetAuf;
  v.kurzfassung = kurzfassungKuerzen(`${ueberfaellig ? 'Überfällig' : 'Eingetroffen'} – ${grund}. ${v.kurzfassung ?? ''}`);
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
    const anlass = anlassSeit(w, { u: umsaetze, e: post });
    let grund: string | null = null;
    let ueberfaellig = false;
    if (anlass) grund = `${anlass} (erwartet: ${w.worauf})`;
    else if (w.termin <= heute) { grund = `Termin ${w.termin} erreicht: ${w.worauf} ist nicht eingetroffen`; ueberfaellig = true; }
    if (!grund) continue;
    await aendereVorgang(o.zustand, v.kennung, (x) => {
      if (x.status !== 'wartet' || !x.warten) return false;
      beendeWarten(x, grund!, zeit, ueberfaellig);
    }, { abbild: false });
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
