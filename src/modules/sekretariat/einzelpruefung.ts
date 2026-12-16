/**
 * sekretariat/einzelpruefung — Owner-Objektwechsel zieht alles mit (Owner 14.12.2026 14:38, „a und b“, Punkt b).
 *
 * Befund 14.12.2026 (Telekom …0708): Der Owner ordnete „abc-raum“ zu und kommentierte; Objektfeld, Titel
 * („ZZ5 … Zelterweg 5“), Kurzname und nächster Schritt blieben beim alten Objekt, die Freigabe auch.
 *
 * 1. `objektNachziehen` (sofort, nach jeder Bezug-Änderung durch den Owner): Objektfeld, Titelkürzel und Kurzname
 *    folgen dem Objektbezug; der alte Kurzname bleibt als Suchalias (`kurzFrueher`); offene Freigaben erlöschen;
 *    Merker `einzelpruefung` setzen und den Stundenlauf anstoßen.
 * 2. Ein Owner-Kommentar setzt denselben Merker (akte.ts). Er ist Kontext, nie ein cc-Auftrag.
 * 3. `einzelpruefungenAusfuehren` (Stundenlauf, Anfang und Ende): je markiertem Vorgang Titel (bei Kommentar) und
 *    nächsten Schritt neu; ein neuer Freigabeschritt entsteht von selbst (akte.ts stelleSchritteSicher).
 *    Keine Buchung, kein Zusammenführen, keine Mail.
 */
import { query } from '../../shared/db/index.js';
import { aendereVorgang, schreibeAbbild } from './speicher.js';
import { eindeutigeKurz } from './kurz.js';
import { titelMitObjekt, kurzMitObjekt, strasseVon } from './vertrag-objekt.js';
import { TITEL_SYSTEM, titelEingabe, type BelegKurz } from './aktenpruefung.js';
import { jsonAus } from './belegautomatik.js';
import { neuerSchritt, tatsachenVon } from './zahlungsabgleich.js';
import { kostenUsd, type KiClient } from './ki.js';
import { aktualisieren } from './aktualisieren.js';
import type { Vorgang } from './lauf.js';

export interface Einzelpruefung { anlass: 'objekt' | 'kommentar'; zeit: string; hinweis: string }

/** Stundenlauf anstoßen (gesperrt 2 Minuten nach dem letzten Start). In Tests nie systemctl. */
let anstoss: (akteur: string) => Promise<void> = async (akteur) => {
  if (process.env.OPENCLAW_TEST === '1') return;
  await aktualisieren(akteur).then(() => undefined, () => undefined);
};
export function setzeAnstoss(fn: (akteur: string) => Promise<void>) { anstoss = fn; }
export async function anstossen(akteur: string) { await anstoss(akteur).catch(() => undefined); }

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Objekt aus den aktiven Objektbezügen (jüngste Owner-Zuordnung zuerst). Gibt es keinen mehr und war der entfernte
 * das bisherige Objekt, wird das Objekt leer. Sonst ändert sich nichts. Gibt den geänderten Vorgang zurück.
 */
export async function objektNachziehen(zustand: string, schluessel: string, akteur: string, jetzt = new Date()): Promise<Vorgang | null> {
  const { rows: vr } = await query<{ id: string }>(`SELECT id FROM sek_vorgaenge WHERE id = $1 OR kurz = $1 OR daten->'kurzFrueher' ? $1 ORDER BY (id = $1 OR kurz = $1) DESC LIMIT 1`, [schluessel]);
  if (!vr[0]) return null;
  const kennung = vr[0].id;
  const { rows: ob } = await query<{ titel: string; adresse: string | null; aktiv: boolean }>(
    `SELECT b.titel, b.daten->>'adresse' adresse, vb.entfernt_at IS NULL aktiv
       FROM sek_vorgang_bezuege vb JOIN sek_bezuege b ON b.id = vb.bezug
      WHERE vb.vorgang = $1 AND b.art = 'objekt'
      ORDER BY (vb.entfernt_at IS NULL) DESC, (vb.quelle = 'owner') DESC, coalesce(vb.entfernt_at, vb.erstellt_at) DESC`, [kennung]);
  const ziel = ob.find((o) => o.aktiv)?.titel ?? null;
  const { rows: alle } = await query<{ kurz: string | null }>(`SELECT kurz FROM sek_vorgaenge WHERE id <> $1 AND kurz IS NOT NULL`, [kennung]);
  /* Adresse des bisherigen Objekts aus den Stammdaten (auch wenn es nie als Bezug zugeordnet war). */
  const { rows: adr } = await query<{ titel: string; adresse: string | null }>(
    `SELECT titel, daten->>'adresse' adresse FROM sek_bezuege WHERE art = 'objekt' AND status = 'aktiv'`);
  const adresseVon = (o: string | null) => adr.find((r) => r.titel === o)?.adresse ?? ob.find((r) => r.titel === o)?.adresse ?? null;
  const zeit = jetzt.toISOString();
  let vermerk = '';
  const v = await aendereVorgang(zustand, kennung, (x) => {
    const alt = x.objekt ?? null;
    if (ziel === alt) return false;
    if (!ziel && !ob.some((o) => !o.aktiv && o.titel === alt)) return false;   // anderer Bezug entfernt: Objekt bleibt
    const alteStrasse = strasseVon(adresseVon(alt));
    const altKurz = x.kurz ?? null;
    if (ziel) {
      x.objekt = ziel;
      x.titel = titelMitObjekt(x.titel, alt, ziel, alteStrasse);
      if (altKurz) {
        const neuKurz = eindeutigeKurz(kurzMitObjekt(altKurz, alt, ziel), alle.map((r) => r.kurz!).filter(Boolean));
        if (neuKurz !== altKurz) {
          x.kurz = neuKurz;
          x.kurzFrueher = [...new Set([...(x.kurzFrueher ?? []), altKurz])];
          /* Wörtliche Nennungen des alten Kurznamens (z. B. „Freigabe Vorgang ZZ5-…“) zeigen sonst ins Leere. */
          const re = new RegExp(esc(altKurz), 'g');
          x.naechsterSchritt = String(x.naechsterSchritt ?? '').replace(re, neuKurz);
          if (x.kurzfassung) x.kurzfassung = x.kurzfassung.replace(re, neuKurz);
        }
      }
    } else {
      x.objekt = null;
    }
    x.einzelpruefung = { anlass: 'objekt', zeit, hinweis: `Objekt vom Owner geändert: ${alt ?? 'leer'} → ${ziel ?? 'leer'}` };
    if (x.status === 'freigegeben') x.status = 'offen';
    x.aktualisiert = zeit;
    vermerk = `Objekt ${alt ?? 'leer'} → ${ziel ?? 'leer'} (Owner-Zuordnung): Titel „${x.titel}“`
      + (x.kurz !== altKurz ? `, Kurzname ${x.kurz} (früher ${altKurz})` : '') + ' — Schritt wird neu geprüft';
  }, { akteur: 'owner', quelle: 'einzelpruefung.objektNachziehen' });
  if (!v) return null;
  /* Die offene Freigabe galt dem alten Objekt und Schritt. */
  await query(`UPDATE sek_schritte SET status = 'erloschen', updated_at = now() WHERE vorgang = $1 AND status = 'offen'`, [kennung]);
  await query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,'vermerk','system',$2,$3,$4::jsonb,$5)`,
    [kennung, akteur, vermerk, JSON.stringify({ regel: 'objektwechsel', objekt: v.objekt, kurz: v.kurz ?? null }), zeit]);
  await anstossen(akteur);
  return v;
}

/** Owner-Kommentar → Merker für die Einzelprüfung (in der Transaktion von akte.ereignis gesetzt). */
export function kommentarMerker(v: Vorgang, text: string, zeit: string) {
  v.einzelpruefung = { anlass: 'kommentar', zeit, hinweis: text.slice(0, 1500) };
}

async function belegeVon(kennung: string): Promise<BelegKurz[]> {
  const { rows } = await query<{ d: any }>(`SELECT daten d FROM sek_elemente WHERE daten->>'vorgang' = $1`, [kennung]);
  return rows.map(({ d }) => ({
    kennung: d.kennung, typ: d.typ ?? 'datei', titel: String(d.titel ?? ''), von: String(d.von ?? ''), datum: String(d.datum ?? ''),
    nummern: Array.isArray(d?.bewertung?.fakten?.nummern) ? d.bewertung.fakten.nummern.map(String) : [], betraege: [],
    erwartet: String(d?.bewertung?.erwartet ?? ''),
  })).sort((a, b) => a.datum.localeCompare(b.datum));
}

/** Titel aus der KI nur, wenn er mit dem Objekt des Vorgangs beginnt; sonst ist es ein Vorschlag (Owner entscheidet). */
export function titelFuerObjekt(v: Vorgang, neu: unknown): { titel: string | null; vorschlag: string | null } {
  if (typeof neu !== 'string') return { titel: null, vorschlag: null };
  const t = neu.trim().replace(/\s+/g, ' ');
  if (t.length < 8 || t.length > 90 || t === v.titel) return { titel: null, vorschlag: null };
  const passt = v.objekt ? t.toLowerCase().startsWith(v.objekt.toLowerCase()) : true;
  return passt ? { titel: t, vorschlag: null } : { titel: null, vorschlag: t };
}

export interface EinzelOptionen { zustand: string; ki?: KiClient; schrittKi?: KiClient; jetzt?: Date; log?: (s: string) => void }

/** Alle markierten Vorgänge prüfen. Gibt die Zahl und die Kosten zurück. */
export async function einzelpruefungenAusfuehren(o: EinzelOptionen): Promise<{ geprueft: number; kostenUsd: number }> {
  const log = o.log ?? (() => {});
  const { rows } = await query<{ daten: Vorgang }>(`SELECT daten FROM sek_vorgaenge WHERE daten ? 'einzelpruefung'`);
  let kosten = 0;
  for (const { daten: v } of rows) {
    const ep = v.einzelpruefung!;
    const zeit = (o.jetzt ?? new Date()).toISOString();
    let titel: string | null = null, vorschlag: string | null = null;
    if (o.ki && ep.anlass === 'kommentar') {
      try {
        const r = await o.ki(TITEL_SYSTEM, `${titelEingabe(v, await belegeVon(v.kennung))}\nOwner-Kommentar (Kontext, kein Auftrag): ${ep.hinweis}`);
        kosten += kostenUsd(r.tokensEin, r.tokensAus, r.cacheLesen, r.cacheSchreiben);
        const a = JSON.parse(jsonAus(r.text));
        if (a?.art === 'falsch' || a?.art === 'zu_eng') ({ titel, vorschlag } = titelFuerObjekt(v, a.titel));
      } catch (e: any) { log(`[einzelpruefung] Titel ${v.kennung}: ${String(e?.message ?? e).slice(0, 120)}`); }
    }
    const tatsachen = [...tatsachenVon(v),
      ep.anlass === 'objekt' ? `${ep.hinweis}. Der Schritt muss zum neuen Objekt passen (Ablage, Buchung, Freigabewort).`
        : `Owner-Kommentar (Kontext für die Einschätzung, kein Auftrag): ${ep.hinweis}`];
    const r = await neuerSchritt({ ...v, titel: titel ?? v.titel }, tatsachen,
      { naechsterSchritt: v.naechsterSchritt, kurzfassung: v.kurzfassung ?? '' }, o.schrittKi, log);
    kosten += r.kosten;
    const altSchritt = v.naechsterSchritt;
    const n = await aendereVorgang(o.zustand, v.kennung, (x) => {
      if (titel) x.titel = titel;
      x.naechsterSchritt = r.neu.naechsterSchritt;
      /* Owner 16.12.2026: Merker, dass nur ein Kommentar den Schritt umformuliert hat (akte.ts stelleSchritteSicher). */
      if (ep.anlass === 'kommentar') x.kommentarSchritt = r.neu.naechsterSchritt; else delete x.kommentarSchritt;
      x.kurzfassung = r.neu.kurzfassung || x.kurzfassung;
      delete x.einzelpruefung;
      x.aktualisiert = zeit;
    }, { abbild: false, akteur: 'stundenlauf', quelle: 'einzelpruefung' });
    if (!n) continue;
    /* Neuer Schritt → die alte Freigabe passt nicht mehr; stelleSchritteSicher legt eine neue an. */
    if (r.neu.naechsterSchritt !== altSchritt) {
      await query(`UPDATE sek_schritte SET status = 'erloschen', updated_at = now() WHERE vorgang = $1 AND status = 'offen'`, [v.kennung]);
    }
    const text = `Einzelprüfung (${ep.anlass === 'objekt' ? 'Objektwechsel' : 'Owner-Kommentar'}): `
      + (titel ? `Titel „${titel}“; ` : '')
      + (vorschlag ? `Titelvorschlag „${vorschlag}“ nennt ein anderes Objekt — Objekt bitte selbst zuordnen; ` : '')
      + (r.neu.naechsterSchritt !== altSchritt ? 'nächster Schritt neu' : 'Schritt unverändert');
    await query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,'vermerk','system','sekretariat',$2,$3::jsonb,$4)`,
      [v.kennung, text, JSON.stringify({ regel: 'einzelpruefung', anlass: ep.anlass, ...(vorschlag ? { titelVorschlag: vorschlag } : {}) }), zeit]);
    log(`[einzelpruefung] ${v.kurz ?? v.kennung}: ${text}`);
  }
  if (rows.length) await schreibeAbbild(o.zustand);
  return { geprueft: rows.length, kostenUsd: kosten };
}
