/**
 * sekretariat/akte — Vorgänge lesen, kommentieren, freigeben (Kern der Dashboard-Schnittstelle).
 *
 * Owner-Entscheidung 03.12.2026 (Zielbild Sekretariat, Pilot Antwortentwürfe):
 *   * Eine Freigabe gilt einmal und nur für den gesehenen Stand. Umgesetzt mit
 *     der vorhandenen Middleware approval.ts: Die Vorschau bindet den Inhalt
 *     (inhalt_hash) und die Stände von Schritt und Vorgang (updated_at); ändert
 *     sich davon etwas, wird die Freigabe abgewiesen (STALE_ENTITY/BODY_CHANGED).
 *     Der Token ist einmalig; zusätzlich ist die Auftragsnummer eindeutig.
 *   * Eine Freigabe erzeugt genau eine Auftragsdatei im Prompt-Eingang (~/inbox).
 *     Inhalt fest (auftrag.ts): Entwurf anlegen, nie senden.
 *   * Jede Handlung steht als Ereignis im Verlauf (sek_ereignisse, nur
 *     anhängbar) und im Audit-Log.
 *   * Keine Geldbewegung (C3): Diese Schnittstelle kennt keinen solchen Schritt.
 *
 * Die gleichen Funktionen soll später das Sprachgespräch nutzen (Kanal
 * „gespraech“); deshalb liegt die Logik hier und nicht in routes.ts.
 */
import { geschaeftsfakten } from './fakten.js';
import { ladeObjektTraeger } from './sperren.js';
import { wartegruende, type Wartegrund } from './wartegrund.js';
import { pruefePflichtdaten, bestaetigungPasst, fehltKurz, type Pflichtfeld, type PflichtElement } from './pflichtdaten.js';
import { ruhenBedingung, RuhenFehler, wiedervorlageRuhen, faktGrund, istBegruendung, BEGRUENDUNG_MIN, type RuhenBedingung } from './ruhen.js';
import { wartenBedingung, WartenFehler, setzeWarten, type WartenBedingung } from './warten.js';
import { pruefeVorSchreiben, erlaubteOwnerAktionen, PROTOKOLL_AKTEUR } from './uebergaenge.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { query, getClient } from '../../shared/db/index.js';
import { log as auditLog } from '../../shared/audit/index.js';
import { getLinksForEntity } from '../../shared/links/index.js';
import { canonicalHash } from '../../util/canonical.js';
import { createApprovalPreview, validateApprovalToken } from '../../middleware/approval.js';
import { VORSCHLAG_TEXT } from './schema.js';
import { aendereVorgang, schreibeAbbild } from './speicher.js';
import { auftragAbsender, auftragDateiname, auftragText, ENTWURF_ARTEN, FREIGABE_ARTEN } from './auftrag.js';
import { bezuegeVon } from './bezug.js';
import { kommentarMerker, anstossen } from './einzelpruefung.js';
import { vorgeschichte } from './chronik.js';
import { bezugsschreiben } from './original.js';
import { DELEGATION_PERSONEN, type Delegation } from './delegation.js';
import { vorgangFristInfo } from './fristinfo.js';
import { graphSekKalender, kalenderEintragen, KalenderFehler, type SekKalenderApi } from './kalender.js';
import { direktEntscheid, PRUEFUNGEN, type DirektEntscheid } from './direkt.js';
import { standardIndex } from './suchindex.js';
import type { ElementStand, Vorgang } from './lauf.js';

export const ENDPOINT_FREIGABE = 'sekretariat.freigabe';
export const ANSICHTEN = ['fuer-sie', 'in-arbeit', 'wartet', 'weitere', 'kenntnis', 'ruhend', 'erledigt', 'alle'] as const;
export type Ansicht = typeof ANSICHTEN[number];
export const KANAELE = ['dashboard', 'telegram', 'gespraech', 'chat', 'agent', 'system'] as const;
export type Kanal = typeof KANAELE[number];
/** Beträge darüber gelten als Fehlextraktion (gleiche Grenze wie bericht.ts BETRAG_UNPLAUSIBEL). */
const BETRAG_GRENZE = 100_000;

export interface Umgebung {
  zustand: string;
  inboxDir: string;
  jetzt?: Date;
  /** Kalender juergen.bickel@ für das Häkchen „auch im M365-Kalender“ (Owner 11.12.2026); Tests geben einen Ersatz. */
  kalender?: SekKalenderApi | null;
  /** Index sofort nachführen (Freigaben direkt, Owner 17.12.2026): Suchvektor des geänderten Vorgangs. Tests lassen ihn weg. */
  index?: ((kennung: string) => Promise<string>) | null;
}

export function standardUmgebung(): Umgebung {
  const home = os.homedir();
  return {
    zustand: path.join(home, '.openclaw', 'workspace', 'artifacts', 'personal', 'sekretariat'),
    inboxDir: process.env.SEKRETARIAT_INBOX || path.join(home, 'inbox'),
    index: standardIndex(path.join(home, '.openclaw', 'workspace', 'artifacts', 'personal', 'sekretariat')),
  };
}

export class AkteFehler extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

/** Was im Pilot freigegeben wird: genau dieser Inhalt wird gehasht, angezeigt und beauftragt. */
export function freigabeInhalt(v: Vorgang) {
  return {
    vorgang: v.kennung,
    kurz: v.kurz ?? null,
    titel: v.titel,
    vorschlag: v.vorschlag,
    naechsterSchritt: v.naechsterSchritt,
    absender: v.absender ?? null,
  };
}

async function findeVorgang(schluessel: string): Promise<{ v: Vorgang; updatedAt: string } | null> {
  const { rows } = await query<{ daten: Vorgang; updated_at: Date }>(
    `SELECT daten, updated_at FROM sek_vorgaenge WHERE id = $1 OR kurz = $1 OR daten->'kurzFrueher' ? $1 ORDER BY (id = $1 OR kurz = $1) DESC LIMIT 1`, [schluessel]);
  return rows[0] ? { v: rows[0].daten, updatedAt: new Date(rows[0].updated_at).toISOString() } : null;
}

// ── Schritte bei Bedarf anlegen ─────────────────────────────────────────

/**
 * Jeder offene oder wartende Vorgang mit Vorschlag a–e (FREIGABE_ARTEN, bis 09.12.2026 nur c) braucht einen Schritt
 * „freigabe“. Die Übernahme hat sie für den Bestand angelegt; neue Vorgänge
 * aus dem Stundenlauf bekommen ihn hier. Nach einer Ablehnung erst wieder,
 * wenn der Vorgang sich danach geändert hat (neue Post) — sonst wäre die
 * Ablehnung sofort wieder aufgehoben.
 */
export async function stelleSchritteSicher(): Promise<number> {
  /* Umbau Stufe 3 (Migration 003): Ruhende Schritte nach dem Wecken. Passt der Schritt noch zum nächsten Schritt
     des Vorgangs, ist er wieder offen (gleiche Freigabe, gleicher Inhalt); sonst erlischt er, und unten entsteht der
     neue. Erledigte/abgelegte Vorgänge: erlischt. Wartet/ruhend: bleibt „ruht“. */
  await query(`UPDATE sek_schritte s SET updated_at = now(), status = CASE
                 WHEN v.status = 'offen' AND s.inhalt->>'naechsterSchritt' IS NOT DISTINCT FROM v.daten->>'naechsterSchritt' THEN coalesce(s.ruht_von, 'offen')
                 ELSE 'erloschen' END
                 FROM sek_vorgaenge v
                WHERE s.vorgang = v.id AND s.status = 'ruht' AND v.status IN ('offen','erledigt','abgelegt')`);
  const { rows } = await query<{ id: string; daten: Vorgang }>(
    `SELECT v.id, v.daten FROM sek_vorgaenge v
      WHERE v.status IN ('offen','wartet') AND v.vorschlag = ANY($1::text[])
        AND (v.status = 'offen' OR v.vorschlag IN ('c','e'))   -- a/b/d: „wartet“ (z. B. auf Lastschrift) ist nichts freizugeben
        AND NOT (v.status = 'wartet' AND v.daten ? 'eigeneAntwort')   -- Owner hat selbst geantwortet (gesendet.ts)
        AND NOT (v.status = 'wartet' AND v.daten ? 'warten')          -- wartet mit Termin (warten.ts): nichts freizugeben
        /* Umbau Stufe 3: Eine offene Owner-Aufgabe („Entwurf senden“) ist der nächste Schritt — keine neue Freigabe,
           sonst gäbe der Owner einen zweiten Entwurf frei. */
        AND NOT EXISTS (SELECT 1 FROM sek_schritte s WHERE s.vorgang = v.id AND s.art = 'aufgabe' AND s.status = 'offen')
        /* Nach Ablehnen: Die Rückfrage „Was stattdessen?“ ist selbst nichts zum Freigeben — erst ein neuer Schritt. */
        AND NOT (coalesce(v.daten->>'naechsterSchritt', '') LIKE 'Vorschlag abgelehnt („%'
                 AND EXISTS (SELECT 1 FROM sek_schritte s WHERE s.vorgang = v.id AND s.art = 'rueckfrage' AND s.status = 'offen'))
        AND NOT EXISTS (SELECT 1 FROM sek_schritte s WHERE s.vorgang = v.id AND s.art = 'freigabe'
                          AND (s.status IN ('offen','uebergeben')
                               OR (s.status = 'abgelehnt' AND s.updated_at >= v.updated_at)))
        /* „Ergebnis prüfen“ sperrt nur denselben Schritt. Hat cc einen Folgeschritt in die Akte geschrieben, wird er
           freigebbar (Owner 09.12.2026: „nur Ruhen lassen und Erledigt — wieder keine Freigabemöglichkeit“). */
        AND NOT EXISTS (SELECT 1 FROM sek_schritte s WHERE s.vorgang = v.id AND s.art = 'freigabe' AND s.status = 'pruefen'
                          AND s.inhalt->>'naechsterSchritt' IS NOT DISTINCT FROM v.daten->>'naechsterSchritt')
        /* Owner 16.12.2026 („doppelt gemoppelt“, v-8e724a8d): Hat nur ein Owner-Kommentar den Schritt umformuliert
           (Einzelprüfung, Merker kommentarSchritt), bleibt die schon freigegebene Entscheidung im „Ergebnis prüfen“ —
           keine zweite Freigabe. Schreibt cc oder neue Post den Schritt neu, gilt der Merker nicht mehr. */
        AND NOT (v.daten ? 'kommentarSchritt' AND v.daten->>'kommentarSchritt' = v.daten->>'naechsterSchritt'
                 AND EXISTS (SELECT 1 FROM sek_schritte s WHERE s.vorgang = v.id AND s.art = 'freigabe' AND s.status = 'pruefen'))`, [[...FREIGABE_ARTEN]]);
  for (const r of rows) {
    const inhalt = freigabeInhalt(r.daten);
    await query(`INSERT INTO sek_schritte (vorgang, art, inhalt, inhalt_hash) VALUES ($1, 'freigabe', $2::jsonb, $3)`,
      [r.id, JSON.stringify(inhalt), canonicalHash(inhalt)]);
    /* Umbau Stufe 3: Ein neuer Vorschlag beantwortet die offene Rückfrage „Was stattdessen?“ (nach Ablehnen). */
    await query(`UPDATE sek_schritte SET status = 'erledigt', updated_at = now() WHERE vorgang = $1 AND art = 'rueckfrage' AND status = 'offen'`, [r.id]);
  }
  return rows.length;
}

// ── Liste ───────────────────────────────────────────────────────────────

export interface ListenFilter {
  ansicht?: Ansicht;
  objekt?: string;
  mandant?: string;
  vorschlag?: string;
  fristBis?: string;
  minWartetage?: number;
  suche?: string;
  /** Delegation (Owner 03.12.2026): Person, „alle“ (irgendwem delegiert) oder „keine“. */
  delegiert?: string;
  /** Zeitliche Sortierung (Owner 09.12.2026: „die ältesten Vorgänge vorne“): nach Anlagedatum; ohne Angabe Dringlichkeit. */
  sortierung?: 'alt' | 'neu';
}

export interface ListenZeile {
  kennung: string; kurz: string | null; titel: string; objekt: string | null; mandant: string | null;
  status: string; vorschlag: string; vorschlagText: string; naechsterSchritt: string; kurzfassung: string | null;
  frist: string | null; fristAbgelaufen: string | null; wartetage: number; betrag: number | null;
  absender: string | null; schritt: { id: number; art: string; status: string } | null; ansicht: Ansicht;
  /** Anlagedatum des Vorgangs (ISO), für die zeitliche Sortierung. */
  erstellt: string;
  delegiert: Pick<Delegation, 'an' | 'name' | 'seit' | 'benachrichtigt'> | null;
  /** Festgelegte Bezüge für die Übersicht (Owner 08.12.2026): Thema, Einheit, Fahrzeug, Vertrag — höchstens 3. */
  bezuege: Array<{ art: string; titel: string }>;
  /** „wartet“ mit Termin: worauf und bis wann (Liste „Wartet“, nach Termin sortiert). */
  warten: { worauf: string; termin: string } | null;
  /** Offener Vorgang, dem nur noch etwas Externes fehlt (Bankumsatz, Lastschrift, Kartenbelastung) — sichtbar schon in
      der Übersicht, mit Vorschlag für „Wartet…“ (wartegrund.ts, Owner-Freigabe 17.12.2026). */
  wartegrund: Wartegrund | null;
  /** Fehlende Pflichtangaben (Betrag, Bankumsatz/Gegenkonto, Beleg) — „Es fehlt: …“ oben auf Karte und Detail (Owner 17.12.2026). */
  fehlt: string[];
  /** ruhend: bis wann und warum (Wiedervorlage oder Bedingung) */
  ruhen: { bis: string; art: 'wiedervorlage' | 'bedingung'; bedingung: string } | null;
  /** Stufe 2: welche Statusknöpfe die Übergangstabelle dem Owner hier erlaubt (Dashboard zeigt nur diese). */
  aktionen: ReturnType<typeof erlaubteOwnerAktionen>;
  /** Stufe 3: Anzeigezustand aus Vorgang und Schritt (anzeigeVon). */
  anzeige: string;
  /** Owner 18.12.2026: Auftrag an cc länger als CC_WARNUNG_MIN ohne Ergebnis. */
  ccWarnung?: { minuten: number; text: string } | null;
}

/**
 * Anzeigeregel (Umbau Stufe 3, Plan 2c): „Wartet auf Ihre Freigabe“, „Ergebnis prüfen“, „Entwurf erstellt“ sind
 * Schrittzustände, keine Vorgangsstatus. Eine feste Regel leitet die Anzeige aus Vorgang und offenem Schritt ab —
 * Liste, Detail und Dashboard zeigen dasselbe.
 */
export function anzeigeVon(status: string, schritt: { art: string; status: string } | null, mitTermin = false): string {
  if (status === 'erledigt') return 'erledigt';
  if (status === 'abgelegt') return 'abgelegt';
  if (status === 'ruhend') return 'ruht';
  if (status === 'wartet' && mitTermin) return 'wartet';
  if (schritt?.status === 'pruefen') return 'Ergebnis prüfen';
  if (status === 'freigegeben' || schritt?.status === 'uebergeben') return 'cc arbeitet';
  if (schritt?.status === 'offen' && schritt.art === 'aufgabe') return 'Entwurf erstellt – bitte senden';
  if (schritt?.status === 'offen' && schritt.art === 'rueckfrage') return 'Was stattdessen?';
  if (schritt?.status === 'offen') return 'Wartet auf Ihre Freigabe';
  if (status === 'wartet') return 'wartet (ohne Termin)';
  return 'offen';
}

/** Ab hier gilt ein Auftrag an cc ohne Ergebnis als hängend (Owner 18.12.2026: „bleibt ein Auftrag > 60 Min ohne Ergebnis, sichtbare Warnung“). */
export const CC_WARNUNG_MIN = 60;

/**
 * Warnung „seit … ohne Ergebnis“ für einen an cc übergebenen Schritt; null, solange er jünger als CC_WARNUNG_MIN ist
 * oder kein übergebener Schritt vorliegt. `seit` ist der Zeitpunkt der Übergabe (updated_at des Schritts).
 */
export function ccWarnungVon(schritt: { status: string; seit?: string | Date | null; updated_at?: string | Date | null } | null, jetzt: Date): { minuten: number; text: string } | null {
  if (!schritt || schritt.status !== 'uebergeben') return null;
  const seit = schritt.seit ?? schritt.updated_at;
  if (!seit) return null;
  const minuten = Math.floor((jetzt.getTime() - new Date(seit).getTime()) / 60_000);
  if (!(minuten > CC_WARNUNG_MIN)) return null;
  const dauer = minuten < 120 ? `${minuten} Min` : minuten < 2880 ? `${Math.floor(minuten / 60)} Std` : `${Math.floor(minuten / 1440)} Tagen`;
  return { minuten, text: `Auftrag an cc seit ${dauer} ohne Ergebnis` };
}

/** In welche Ansicht gehört ein Vorgang? (Eine Zuordnung, damit Zähler und Listen übereinstimmen.) */
export function ansichtVon(status: string, vorschlag: string, schrittStatus: string | null, mitTermin = false): Exclude<Ansicht, 'alle'> {
  if (status === 'erledigt' || status === 'abgelegt') return 'erledigt';
  if (status === 'ruhend') return 'ruhend';
  /* „wartet“ mit Termin (Owner 11.12.2026): eigene Liste, nicht „Für Sie“ — auch ein noch offenes „Ergebnis prüfen“
     zeigt sich erst wieder, wenn das Erwartete eintrifft oder der Termin erreicht ist. Alter Bestand „wartet“ ohne
     Termin (wartet auf Owner) bleibt wie bisher. */
  if (status === 'wartet' && mitTermin) return 'wartet';
  if (schrittStatus === 'pruefen') return 'fuer-sie';               // Ergebnis prüfen ist Owner-Sache
  if (status === 'freigegeben' || schrittStatus === 'uebergeben') return 'in-arbeit';
  if (vorschlag === 'f') return 'kenntnis';
  /* Owner 03.12.2026: „Für Sie“ nur, was jetzt freizugeben ist (seit 09.12.2026 Art a–e, vorher nur Antwortentwürfe);
     alle anderen offenen Vorgänge stehen unter „Weitere offen“. */
  if (schrittStatus === 'offen') return 'fuer-sie';
  return 'weitere';
}

export async function liste(f: ListenFilter = {}, jetzt = new Date()) {
  await stelleSchritteSicher();
  const [{ rows }, { rows: betraege }] = await Promise.all([
    query<{ daten: Vorgang; schritt: any }>(
      `SELECT v.daten,
              (SELECT json_build_object('id', s.id, 'art', s.art, 'status', s.status, 'seit', s.updated_at) FROM sek_schritte s
                WHERE s.vorgang = v.id AND s.status IN ('offen','uebergeben','pruefen')
                ORDER BY s.id DESC LIMIT 1) AS schritt
         FROM sek_vorgaenge v
        -- Grabsteine der Testdaten vom 04.12.2026 (bereinigt 08.12.2026) nie anzeigen.
        WHERE coalesce(v.daten->>'testdaten', '') <> 'true'`),
    query<{ vorgang: string; betrag: string }>(
      `SELECT e.vorgang, max((b->>'betrag')::numeric)::text AS betrag
         FROM sek_elemente e, jsonb_array_elements(coalesce(e.daten->'bewertung'->'fakten'->'betraege', '[]'::jsonb)) b
        WHERE e.vorgang IS NOT NULL AND jsonb_typeof(b->'betrag') = 'number' AND (b->>'betrag')::numeric < $1
        GROUP BY e.vorgang`, [BETRAG_GRENZE]),
  ]);
  const betragVon = new Map(betraege.map((b) => [b.vorgang, Number(b.betrag)]));
  /* Owner 08.12.2026: „zumindest die bereits festgelegten Felder wie Objekt und Thema auf der Übersicht“.
     Objekt und Firma stehen schon anders da (Objektfeld bzw. Titel); hier die inhaltlichen Bezüge. */
  const { rows: bezRows } = await query<{ vorgang: string; art: string; titel: string }>(
    `SELECT vb.vorgang, b.art, b.titel FROM sek_vorgang_bezuege vb JOIN sek_bezuege b ON b.id = vb.bezug
      WHERE vb.entfernt_at IS NULL AND b.art IN ('thema','einheit','fahrzeug','vertrag')
      ORDER BY vb.vorgang, CASE b.art WHEN 'thema' THEN 0 WHEN 'einheit' THEN 1 WHEN 'fahrzeug' THEN 2 ELSE 3 END, b.titel`).catch(() => ({ rows: [] as any[] }));
  const bezuegeVon = new Map<string, Array<{ art: string; titel: string }>>();
  for (const r of bezRows) {
    const l = bezuegeVon.get(r.vorgang) ?? [];
    if (l.length < 3) l.push({ art: r.art, titel: r.titel });
    bezuegeVon.set(r.vorgang, l);
  }
  const heute = jetzt.getTime();
  const grund = await wartegruende(rows.map((r) => r.daten), jetzt.toISOString().slice(0, 10));
  /* Pflichtangaben je offenem Vorgang: eine Abfrage für alle Elemente (nur Typ und gelesene Beträge). */
  const offeneIds = rows.filter((r) => ['offen', 'freigegeben'].includes(r.daten.status)).map((r) => r.daten.kennung);
  const { rows: pfl } = offeneIds.length ? await query<{ vorgang: string; typ: string | null; betraege: any }>(
    `SELECT vorgang, daten->>'typ' AS typ, daten->'bewertung'->'fakten'->'betraege' AS betraege FROM sek_elemente WHERE vorgang = ANY($1::text[])`, [offeneIds])
    .catch(() => ({ rows: [] as any[] })) : { rows: [] as any[] };
  const elementeVon = new Map<string, PflichtElement[]>();
  for (const r of pfl) {
    const l = elementeVon.get(r.vorgang) ?? [];
    l.push({ typ: r.typ ?? undefined, bewertung: { fakten: { betraege: Array.isArray(r.betraege) ? r.betraege : [] } } });
    elementeVon.set(r.vorgang, l);
  }
  const alle: ListenZeile[] = rows.map(({ daten: v, schritt }) => ({
    kennung: v.kennung, kurz: v.kurz ?? null, titel: v.titel, objekt: v.objekt ?? null, mandant: v.mandant ?? null,
    status: v.status, vorschlag: v.vorschlag, vorschlagText: VORSCHLAG_TEXT[v.vorschlag] ?? v.vorschlag,
    naechsterSchritt: v.naechsterSchritt, kurzfassung: v.kurzfassung ?? null, frist: v.frist ?? null, fristAbgelaufen: v.fristAbgelaufen ?? null,
    wartetage: Math.max(0, Math.floor((heute - Date.parse(v.aktualisiert)) / 86_400_000)),
    betrag: betragVon.get(v.kennung) ?? null, absender: v.absender ?? null, schritt: schritt ?? null,
    ansicht: ansichtVon(v.status, v.vorschlag, schritt?.status ?? null, !!v.warten),
    warten: v.status === 'wartet' && v.warten ? { worauf: v.warten.worauf, termin: v.warten.termin } : null,
    wartegrund: grund.get(v.kennung) ?? null,
    fehlt: fehltKurz(v as any, elementeVon.get(v.kennung) ?? []),
    ruhen: v.status === 'ruhend' && v.ruhen ? { bis: v.ruhen.wiedervorlage, art: v.ruhen.art === 'wiedervorlage' ? 'wiedervorlage' : 'bedingung', bedingung: v.ruhen.bedingung } : null,
    aktionen: erlaubteOwnerAktionen(v.status),
    anzeige: anzeigeVon(v.status, schritt ?? null, !!v.warten),
    ccWarnung: ccWarnungVon(schritt ?? null, jetzt),
    erstellt: v.erstellt,
    delegiert: (v as any).delegiert ? (({ an, name, seit, benachrichtigt }: Delegation) => ({ an, name, seit, benachrichtigt }))((v as any).delegiert) : null,
    bezuege: bezuegeVon.get(v.kennung) ?? [],
  }));
  const zaehler: Record<string, number> = { 'fuer-sie': 0, 'in-arbeit': 0, wartet: 0, weitere: 0, kenntnis: 0, ruhend: 0, erledigt: 0, alle: alle.length };
  for (const z of alle) zaehler[z.ansicht]++;

  const ansicht = f.ansicht ?? 'fuer-sie';
  const suche = f.suche?.trim().toLowerCase();
  const gefiltert = alle.filter((z) =>
    (ansicht === 'alle' || z.ansicht === ansicht)
    && (!f.objekt || z.objekt === f.objekt)
    && (!f.mandant || z.mandant === f.mandant)
    && (!f.vorschlag || z.vorschlag === f.vorschlag)
    && (!f.fristBis || (!!(z.frist ?? z.fristAbgelaufen) && (z.frist ?? z.fristAbgelaufen)! <= f.fristBis))
    && (!f.minWartetage || z.wartetage >= f.minWartetage)
    && (!suche || `${z.kurz ?? ''} ${z.titel} ${z.naechsterSchritt}`.toLowerCase().includes(suche))
    && (!f.delegiert || (f.delegiert === 'alle' ? !!z.delegiert : f.delegiert === 'keine' ? !z.delegiert : z.delegiert?.an === f.delegiert)));
  /* Nach Person sortieren, wenn nach Delegation gefiltert wird; innerhalb wie immer nach Dringlichkeit. */
  const zeitlich = (a: ListenZeile, b: ListenZeile) => (f.sortierung === 'neu' ? -1 : 1) * a.erstellt.localeCompare(b.erstellt);
  gefiltert.sort((a, b) => (f.delegiert && f.delegiert !== 'keine' && a.delegiert?.name !== b.delegiert?.name
    ? String(a.delegiert?.name ?? '').localeCompare(String(b.delegiert?.name ?? ''))
    : f.sortierung ? (zeitlich(a, b) || dringlichkeit(a, b))
    /* Liste „Wartet“ nach Termin (Owner 11.12.2026). */
    : ansicht === 'wartet' ? (String(a.warten?.termin ?? '9').localeCompare(String(b.warten?.termin ?? '9')) || dringlichkeit(a, b))
    : dringlichkeit(a, b)));
  return {
    ansicht, zaehler, vorgaenge: gefiltert,
    filterwerte: {
      objekte: [...new Set(alle.map((z) => z.objekt).filter(Boolean))].sort(),
      mandanten: [...new Set(alle.map((z) => z.mandant).filter(Boolean))].sort(),
      vorschlaege: Object.entries(VORSCHLAG_TEXT).map(([k, t]) => ({ wert: k, text: t })),
      personen: Object.entries(DELEGATION_PERSONEN).map(([k, p]) => ({ wert: k, text: p.name, anzahl: alle.filter((z) => z.delegiert?.an === k).length })),
    },
  };
}

/** Dringlichkeit, berechnet statt gepflegt: abgelaufene Frist, nächste Frist, Betrag, Wartezeit. */
export function dringlichkeit(a: ListenZeile, b: ListenZeile): number {
  const rang = (z: ListenZeile) => (z.fristAbgelaufen && !z.frist ? 0 : z.frist ? 1 : 2);
  if (rang(a) !== rang(b)) return rang(a) - rang(b);
  const fa = a.frist ?? a.fristAbgelaufen ?? '';
  const fb = b.frist ?? b.fristAbgelaufen ?? '';
  if (fa !== fb) return fa < fb ? -1 : 1;
  if ((b.betrag ?? 0) !== (a.betrag ?? 0)) return (b.betrag ?? 0) - (a.betrag ?? 0);
  if (b.wartetage !== a.wartetage) return b.wartetage - a.wartetage;
  return (a.kurz ?? a.kennung).localeCompare(b.kurz ?? b.kennung);   // stabile Reihenfolge bei Gleichstand
}

// ── Detail ──────────────────────────────────────────────────────────────

/**
 * Verlauf für die Anzeige (Owner 13.12.2026: „KEIN EINTRAG!“). sek_ereignisse ist nur anhängbar (Trigger) und bleibt
 * vollständig; ausgeblendet werden nur (a) Statuswechsel ohne Änderung (von = nach), (b) Einträge, die ein späterer
 * Vermerk mit `daten.widerruft: [id, …]` zurücknimmt, samt diesem Widerrufsvermerk selbst, und (c) das Prüfprotokoll
 * der Übergangstabelle (Akteur `uebergaenge`, uebergaenge.ts).
 */
export function sichtbareEreignisse<T extends { id: unknown; art: string; daten: any; akteur?: string | null }>(rows: T[]): T[] {
  const widerrufen = new Set<number>();
  for (const r of rows) for (const id of (Array.isArray(r.daten?.widerruft) ? r.daten.widerruft : [])) widerrufen.add(Number(id));
  return rows.filter((r) => {
    /* Übergangsbeobachtung (Umbauplan Stufe 1) ist Prüfprotokoll, kein Verlauf für den Owner. */
    if ((r as any).akteur === PROTOKOLL_AKTEUR) return false;
    if (Array.isArray(r.daten?.widerruft)) return false;
    if (widerrufen.has(Number(r.id))) return false;
    if (r.art === 'statuswechsel' && r.daten?.von && r.daten.von === r.daten.nach) return false;
    return true;
  });
}

export async function detail(schluessel: string) {
  await stelleSchritteSicher();
  const f = await findeVorgang(schluessel);
  if (!f) return null;
  const v = f.v;
  const [el, sch, er] = await Promise.all([
    query<{ daten: ElementStand }>('SELECT daten FROM sek_elemente WHERE id = ANY($1::text[])', [v.elemente]),
    query('SELECT id, art, status, inhalt, inhalt_hash, erstellt_at, updated_at FROM sek_schritte WHERE vorgang = $1 ORDER BY id', [v.kennung]),
    query('SELECT id, schritt, art, kanal, akteur, text, daten, auftrag_nr, zeit FROM sek_ereignisse WHERE vorgang = $1 ORDER BY zeit, id', [v.kennung]),
  ]);
  let dokumente: unknown[] = [];
  try { dokumente = await getLinksForEntity('vorgang', v.kennung); } catch { /* entity_links fehlt (Test) — ohne Dokumente */ }
  let bezuege: unknown[] = [];
  try { bezuege = await bezuegeVon(v.kennung); } catch { /* sek_bezuege fehlt (vor Migration 002) */ }
  const zeitleiste = [
    ...el.rows.map(({ daten: e }) => ({
      zeit: e.datum, typ: 'element' as const, kennung: e.kennung, quelle: e.quelle, titel: e.titel, von: e.von,
      elementTyp: e.typ, richtung: e.richtung ?? null,
      art: e.bewertung?.art ?? null, vorschlag: e.bewertung?.vorschlag ?? null,
      naechsterSchritt: e.bewertung?.naechsterSchritt ?? null, erwartet: e.bewertung?.erwartet ?? null, bis: e.bewertung?.bis ?? null,
    })),
    ...sichtbareEreignisse(er.rows).map((x: any) => ({
      zeit: new Date(x.zeit).toISOString(), typ: 'ereignis' as const, id: Number(x.id), schritt: x.schritt, art: x.art,
      kanal: x.kanal, akteur: x.akteur, text: x.text, auftragNr: x.auftrag_nr,
    })),
  ].sort((a, b) => (a.zeit < b.zeit ? 1 : a.zeit > b.zeit ? -1 : 0));
  /* Das Schreiben, um das es geht (Owner 03.12.2026): jüngstes eingegangenes Element, zum Öffnen verlinkt. */
  const schreiben = bezugsschreiben(el.rows.map((r) => r.daten));
  return {
    vorgang: { ...v, vorschlagText: VORSCHLAG_TEXT[v.vorschlag] ?? v.vorschlag, stand: f.updatedAt },
    /* Stufe 2: Statusknöpfe aus der Übergangstabelle (eine Quelle für Knopf und Prüfung). */
    aktionen: erlaubteOwnerAktionen(v.status),
    /* Stufe 3: Anzeigezustand (jüngster offener/übergebener/zu prüfender Schritt, wie in der Liste). */
    anzeige: anzeigeVon(v.status, [...sch.rows].reverse().find((x: any) => ['offen', 'uebergeben', 'pruefen'].includes(x.status)) ?? null, !!v.warten),
    /* Owner 18.12.2026: Auftrag > 60 Min ohne Ergebnis → sichtbare Warnung (kein stilles Hängen). */
    ccWarnung: ccWarnungVon([...sch.rows].reverse().find((x: any) => x.status === 'uebergeben') ?? null, new Date()),
    /* Owner 17.12.2026: worauf der Vorgang wartet, mit Vorschlag für „Wartet…“ (wartegrund.ts). */
    wartegrund: (await wartegruende([v], new Date().toISOString().slice(0, 10))).get(v.kennung) ?? null,
    fehlt: fehltKurz(v as any, el.rows.map((r: any) => r.daten as PflichtElement)),
    /* Owner 11.12.2026: wo steht die Frist, wann wird erinnert, was passiert danach (fristinfo.ts). */
    fristInfo: vorgangFristInfo(v as any, new Date().toISOString().slice(0, 10)),
    /* Stufe 6 (d): Geschäftsfakten mit Beleg-Quelle je Feld (fakten.ts). */
    fakten: geschaeftsfakten(v, el.rows.map((r) => ({ kennung: r.daten.kennung, von: r.daten.von,
      betraege: r.daten.bewertung?.fakten?.betraege ?? null, faellig: r.daten.bewertung?.bis ?? null })), await ladeObjektTraeger(query as any)),
    schreiben: schreiben ? { kennung: schreiben.kennung, typ: schreiben.typ, quelle: schreiben.quelle, titel: schreiben.titel, von: schreiben.von, datum: schreiben.datum } : null,
    personen: Object.entries(DELEGATION_PERSONEN).map(([k, p]) => ({ wert: k, text: p.name })),
    schritte: sch.rows.map((s: any) => ({ ...s, erstellt_at: new Date(s.erstellt_at).toISOString(), updated_at: new Date(s.updated_at).toISOString() })),
    zeitleiste, dokumente, bezuege,
  };
}

// ── Ereignisse (Kommentar, Anweisung, Wiedervorlage, Statuswechsel) ────

export const EREIGNIS_ARTEN = ['kommentar', 'anweisung', 'wiedervorlage', 'erledigt', 'ruhend', 'wartet', 'aufwecken'] as const;
export type EreignisArt = typeof EREIGNIS_ARTEN[number];

export interface EreignisEingabe {
  art: EreignisArt; text?: string; datum?: string; kanal?: Kanal;
  /** Häkchen „auch im M365-Kalender“ — nur bei Wiedervorlage und Ruhen lassen (Owner 11.12.2026). */
  kalender?: boolean;
}

/** Arten, bei denen das Kalender-Häkchen gilt. Bei Art d (Frist/Termin anlegen) sitzt es im Freigabefenster. */
export const KALENDER_ARTEN: ReadonlySet<string> = new Set(['wiedervorlage', 'ruhend', 'wartet']);

export async function ereignis(schluessel: string, e: EreignisEingabe, akteur: string, u: Umgebung) {
  if (!EREIGNIS_ARTEN.includes(e.art)) throw new AkteFehler(400, 'ART_UNBEKANNT', `Art unbekannt: ${e.art}`);
  const kanal: Kanal = KANAELE.includes(e.kanal as Kanal) ? e.kanal as Kanal : 'dashboard';
  const text = String(e.text ?? '').trim().slice(0, 4000);
  if ((e.art === 'kommentar' || e.art === 'anweisung') && !text) throw new AkteFehler(400, 'TEXT_FEHLT', 'Text fehlt');
  if (e.art === 'wiedervorlage' && !/^\d{4}-\d{2}-\d{2}$/.test(String(e.datum ?? ''))) throw new AkteFehler(400, 'DATUM_FEHLT', 'Datum JJJJ-MM-TT fehlt');
  /* Punkt 1 (Owner 10.12.2026): Ruhen nur mit Bedingung (Text) und Wiedervorlagedatum — sonst kommt der Vorgang nie zurück. */
  let ruhen: RuhenBedingung | null = null;
  if (e.art === 'ruhend') {
    try { ruhen = ruhenBedingung(text, e.datum, (u.jetzt ?? new Date()).toISOString()); }
    catch (err) { if (err instanceof RuhenFehler) throw new AkteFehler(400, err.code, err.message); throw err; }
  }
  /* „wartet“ mit Termin (Owner 11.12.2026): worauf + Termin Pflicht, wie beim Ruhen. */
  let warten: WartenBedingung | null = null;
  if (e.art === 'wartet') {
    try { warten = wartenBedingung(text, e.datum, (u.jetzt ?? new Date()).toISOString(), akteur === 'owner' || kanal === 'dashboard' ? 'owner' : 'cc'); }
    catch (err) { if (err instanceof WartenFehler) throw new AkteFehler(400, err.code, err.message); throw err; }
  }
  const f = await findeVorgang(schluessel);
  if (!f) throw new AkteFehler(404, 'VORGANG_UNBEKANNT', 'Vorgang unbekannt');
  const v0 = f.v;
  const zeit = (u.jetzt ?? new Date()).toISOString();

  const c = await getClient();
  let nachher: Vorgang = v0;
  /* Anweisung → Auftrag an cc (Owner 18.12.2026): Datei und Nummer, damit ein Fehlschlag die Datei wieder entfernt. */
  let auftrag: AnweisungAuftrag | null = null;
  try {
    await c.query('BEGIN');
    const { rows } = await c.query('SELECT daten FROM sek_vorgaenge WHERE id = $1 FOR UPDATE', [v0.kennung]);
    const v: Vorgang = rows[0].daten;
    let dbArt = 'kommentar';
    let neuerStatus: Vorgang['status'] | null = null;
    const ownerKanal = (kanal === 'dashboard' || kanal === 'telegram') && akteur !== 'cc';
    if (e.art === 'anweisung') dbArt = 'anweisung';
    /* Owner 15.12.2026 22:36: „Wiedervorlage bedeutet für mich oft, dass ich den Vorgang aktuell nicht entscheiden möchte
       und ihn erst zum datum wieder sehen möchte“ → der Vorgang ruht bis zum Datum (ruhen.art 'wiedervorlage'); nur ein
       neuer Fakt weckt früher. Gilt für Owner-Kanäle (Dashboard, Telegram) und künftige Daten aus offen/wartet/freigegeben/
       ruhend. Sonst (cc über Kanal agent, Datum heute, erledigt) bleibt es wie bisher eine Frist. */
    const wvRuht = e.art === 'wiedervorlage' && ownerKanal && e.datum! > zeit.slice(0, 10) && ['offen', 'wartet', 'freigegeben', 'ruhend'].includes(v.status);
    if (wvRuht) {
      dbArt = 'wiedervorlage';
      neuerStatus = 'ruhend';
      v.ruhen = wiedervorlageRuhen(text, e.datum!, zeit);
    } else if (e.art === 'wiedervorlage') {
      dbArt = 'wiedervorlage';
      /* Als eigene Frist: So erscheint die Wiedervorlage ohne weiteren Weg im Briefing. */
      v.fristen = [...(v.fristen ?? []), { termin: e.datum!, was: `Wiedervorlage${text ? `: ${text}` : ''}`, angelegt: zeit } as any];
      v.frist = [v.frist, e.datum!].filter((x): x is string => !!x && x >= zeit.slice(0, 10)).sort()[0] ?? v.frist;
    }
    /* Owner 16.12.2026 „Freigegeben, bauen – Ruhen-Kommentar weckt nicht“: Ein Owner-Kommentar zeitnah zum Setzen von
       „Ruhen lassen“/„Wiedervorlage“ (± BEGRUENDUNG_MIN) ist die Begründung — er weckt nicht und stößt keine Einzelprüfung an.
       Befund v-8e724a8d/v-efe74f08: Der Cursor sprang ins Notizfeld, die Begründung wurde als Kommentar gespeichert, die
       Einzelprüfung schrieb den Schritt um, und es entstand eine zweite Freigabe für dieselbe Entscheidung. */
    let begruendung = false;
    if (e.art === 'kommentar' && ownerKanal && v.status === 'ruhend' && v.ruhen && istBegruendung(v.ruhen.seit, zeit)) {
      begruendung = true;
      v.ruhen.begruendung = [...(v.ruhen.begruendung ?? []), text.slice(0, 500)];
    }
    /* Owner 15.12.2026 22:40: „Und natürlich wird die Ruhe auch durch einen neuen Fakt zum Vorgang abgebrochen“ — eine
       spätere Angabe des Owners (Kommentar, Anweisung aus Dashboard oder Telegram) ist ein neuer Fakt; seit 16.12.2026 bei
       Wiedervorlage und „Ruhen lassen“ gleich. */
    if (!neuerStatus && !begruendung && (e.art === 'kommentar' || e.art === 'anweisung') && ownerKanal && v.status === 'ruhend' && v.ruhen?.seit) {   // Altbestand ohne „seit“ unverändert
      neuerStatus = 'offen';
      v.geweckt = { zeit, grund: faktGrund(`${e.art === 'kommentar' ? 'Ihr Kommentar' : 'Ihre Anweisung'} „${text.slice(0, 60)}“`, zeit,
        v.ruhen.art === 'wiedervorlage' ? 'wiedervorlage' : 'ruhen'), bedingung: v.ruhen.bedingung };
    }
    /* Owner 18.12.2026 07:58 „Freigegeben, bauen – Anweisung im Vorgang geht immer sofort als Auftrag an cc, Ergebnis
       kommt zur Freigabe zurück (in jedem Status)“. Befund Maxim (v-e0d30000, „Zur Kenntnis“): Die Anweisung stand nur im
       Verlauf, weil ein Freigabeschritt bisher nur bei offen/wartet und Art a–e entstand und dann noch auf „Freigeben“
       wartete. Jetzt: Die Anweisung des Owners IST die Freigabe für genau diesen Auftrag. Sie weckt den Vorgang (neuer Fakt
       vom Owner) und geht unten in derselben Transaktion als Auftragsdatei an cc. Abgelegt (nie ein Anliegen) bleibt wie
       bisher; cc selbst (Kanal agent) erzeugt so keinen Auftrag an sich. */
    const anweisungAuftrag = e.art === 'anweisung' && ownerKanal && v.status !== 'abgelegt';
    let geweckt: string | null = null;
    if (anweisungAuftrag) {
      if (['ruhend', 'erledigt', 'wartet'].includes(v.status)) {
        geweckt = v.status;
        v.geweckt = { zeit, grund: v.status === 'erledigt'
          ? `Wieder aufgenommen durch Ihre Anweisung „${text.slice(0, 60)}“ (${zeit.slice(8, 10)}.${zeit.slice(5, 7)}.${zeit.slice(0, 4)})`
          : faktGrund(`Ihre Anweisung „${text.slice(0, 60)}“`, zeit, v.ruhen?.art === 'wiedervorlage' ? 'wiedervorlage' : 'ruhen'),
          bedingung: v.ruhen?.bedingung ?? null };
      }
      neuerStatus = v.status === 'freigegeben' ? null : 'freigegeben';
    }
    if (e.art === 'erledigt') { dbArt = 'abschluss'; neuerStatus = 'erledigt'; v.verweis = `Dashboard ${zeit.slice(0, 10)}${text ? `: ${text}` : ''}`; }
    if (e.art === 'ruhend') { dbArt = 'statuswechsel'; neuerStatus = 'ruhend'; v.ruhen = ruhen!; }
    if (e.art === 'aufwecken') { dbArt = 'statuswechsel'; neuerStatus = 'offen'; }
    /* Umgekehrte Reihenfolge: erst die Begründung als Kommentar gespeichert, dann „Ruhen lassen“/„Wiedervorlage“. Der
       Kommentar wird Begründung; eine noch nicht gelaufene Einzelprüfung entfällt. */
    if (ownerKanal && (e.art === 'ruhend' || dbArt === 'wiedervorlage') && v.ruhen && neuerStatus === 'ruhend') {
      const { rows: kurzVorher } = await c.query(
        `SELECT text FROM sek_ereignisse WHERE vorgang = $1 AND art = 'kommentar' AND kanal IN ('dashboard','telegram') AND text IS NOT NULL
            AND zeit >= $2::timestamptz - make_interval(mins => $3) AND zeit <= $2::timestamptz ORDER BY zeit`, [v.kennung, zeit, BEGRUENDUNG_MIN]);
      if (kurzVorher.length) {
        v.ruhen.begruendung = [...(v.ruhen.begruendung ?? []), ...kurzVorher.map((r: any) => String(r.text).slice(0, 500))];
        if (v.einzelpruefung?.anlass === 'kommentar') delete v.einzelpruefung;
      }
    }
    const vorher = v.status;
    /* Wiederholung ohne Änderung schreibt keinen Eintrag (Owner 13.12.2026: dreimal „wartet → wartet“ am 11.12.). */
    if (e.art === 'wartet' && v.status === 'wartet' && v.warten?.worauf === warten!.worauf && v.warten?.termin === warten!.termin) {
      await c.query('ROLLBACK');
      return { ok: true, status: v.status, unveraendert: true };
    }
    if (e.art === 'wartet') { dbArt = 'statuswechsel'; neuerStatus = 'wartet'; setzeWarten(v, warten!); }
    if (neuerStatus && neuerStatus !== 'ruhend') delete v.ruhen;
    if (neuerStatus && neuerStatus !== 'wartet') { delete v.warten; if (vorher === 'wartet') delete v.wartetAuf; }
    if (neuerStatus) v.status = neuerStatus;
    if (e.art !== 'kommentar') v.aktualisiert = zeit;
    /* Owner 14.12.2026 „a und b“ (b3): Ein Owner-Kommentar löst die Einzelprüfung aus — als Kontext, nie als cc-Auftrag. */
    const ownerKommentar = e.art === 'kommentar' && kanal !== 'agent' && akteur !== 'cc' && !begruendung;
    if (ownerKommentar) kommentarMerker(v, text, zeit);
    /* Umbau Stufe 2 (Schreiber 7): vor dem Schreiben gegen die Übergangstabelle prüfen. Kanal „agent“ ist cc, alles
       andere der Owner. Ein unzulässiger Wechsel wird mit 409 abgewiesen; das Protokoll bleibt (nach dem ROLLBACK). */
    const pruefung = await pruefeVorSchreiben(c as any, { kennung: v.kennung, von: vorher, nach: v.status,
      akteur: kanal === 'agent' || akteur === 'cc' ? 'cc' : 'owner', quelle: `akte.ereignis:${e.art}`, v, jetzt: zeit, inTransaktion: true });
    if (pruefung?.abgewiesen) {
      await c.query('ROLLBACK');
      await pruefung.protokolliere({ nachRollback: true });
      throw new AkteFehler(409, 'UEBERGANG_UNZULAESSIG', `${vorher} → ${v.status} ist nicht zulässig: ${pruefung.pruefung.verstoesse.join('; ')}`);
    }
    await c.query(
      `UPDATE sek_vorgaenge SET status = $2, frist = $3, daten = $4::jsonb, updated_at = now() WHERE id = $1`,
      [v.kennung, v.status, v.frist && /^\d{4}-\d{2}-\d{2}/.test(v.frist) ? v.frist.slice(0, 10) : null, JSON.stringify(v)]);
    await pruefung?.protokolliere();
    await c.query(
      `INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)`,
      [v.kennung, dbArt, kanal, akteur, text || null,
        JSON.stringify({ eingabe: e.art, ...(e.datum ? { datum: e.datum } : {}), ...(neuerStatus ? { von: vorher, nach: neuerStatus } : {}), ...(begruendung ? { begruendung: true } : {}) }), zeit]);
    /* Erledigt/ruhend/wartet: offene Freigaben erlöschen — es gibt nichts mehr freizugeben. Ein „Ergebnis prüfen“
       bleibt stehen und zeigt sich wieder, wenn das Warten endet. */
    if (neuerStatus === 'erledigt') {
      await c.query(`UPDATE sek_schritte SET status = 'erloschen', updated_at = now() WHERE vorgang = $1 AND status = 'offen'`, [v.kennung]);
    }
    /* Umbau Stufe 3 (Migration 003): Beim Warten/Ruhen „ruht“ der offene Schritt statt zu erlöschen; nach dem Wecken
       kommt er zurück, wenn er noch zum nächsten Schritt passt (stelleSchritteSicher). */
    if (neuerStatus === 'ruhend' || neuerStatus === 'wartet') {
      await c.query(`UPDATE sek_schritte SET status = 'ruht', ruht_von = 'offen', updated_at = now() WHERE vorgang = $1 AND status = 'offen'`, [v.kennung]);
    }
    /* Anweisung: neuer Freigabeschritt, falls keiner offen oder bei cc ist — die Anweisung geht in den Auftrag.
       „Ergebnis prüfen“ sperrt nicht: Wer nach dem Ergebnis eine Anweisung gibt, will den nächsten Auftrag
       (Owner 09.12.2026: „ja, Lücke beheben“). Dessen Freigabe schließt das Prüfen ab (freigeben). */
    if (anweisungAuftrag) {
      auftrag = await anweisungUebergeben(c, v, text, kanal, akteur, zeit, u, geweckt);
    } else if (e.art === 'anweisung' && (FREIGABE_ARTEN as readonly string[]).includes(v.vorschlag) && ['offen', 'wartet'].includes(v.status)) {
      const { rows: offen } = await c.query(
        `SELECT 1 FROM sek_schritte WHERE vorgang = $1 AND art = 'freigabe' AND status IN ('offen','uebergeben')`, [v.kennung]);
      if (!offen.length) {
        const inhalt = freigabeInhalt(v);
        await c.query(`INSERT INTO sek_schritte (vorgang, art, inhalt, inhalt_hash) VALUES ($1, 'freigabe', $2::jsonb, $3)`,
          [v.kennung, JSON.stringify(inhalt), canonicalHash(inhalt)]);
      }
      /* Umbau Stufe 3: Die Anweisung beantwortet eine offene Rückfrage „Was stattdessen?“. */
      await c.query(`UPDATE sek_schritte SET status = 'erledigt', updated_at = now() WHERE vorgang = $1 AND art = 'rueckfrage' AND status = 'offen'`, [v.kennung]);
    }
    await c.query('COMMIT');
    nachher = v;
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    if (auftrag) { try { fs.unlinkSync(auftrag.pfad); } catch { /* nie geschrieben */ } }
    throw err;
  } finally { c.release(); }

  await auditLog({ actor: akteur, module: 'sekretariat', action: `vorgang.${e.art}`, entityType: 'vorgang', entityId: v0.kennung,
    before: { status: v0.status }, after: { status: nachher.status, kanal, ...(auftrag ? { auftrag: auftrag.nr, datei: auftrag.datei } : {}) }, source: kanal });
  /* Kalender nur mit Häkchen und erst nach dem Festschreiben: Scheitert Graph, bleibt die Wiedervorlage gültig. */
  const kalender = e.kalender === true && KALENDER_ARTEN.has(e.art)
    ? await kalenderNachtragen(nachher, { datum: e.datum!, text: e.art === 'ruhend' ? `ruht – ${text}` : e.art === 'wartet' ? `wartet auf: ${text}` : (text || 'Wiedervorlage'), art: 'Wiedervorlage' }, akteur, u)
    : null;
  if (e.art !== 'kommentar') await schreibeAbbild(u.zustand);
  if (nachher.einzelpruefung?.anlass === 'kommentar' && nachher.einzelpruefung.zeit === zeit) await anstossen(akteur);
  return { ok: true, status: nachher.status, ...(kalender ? { kalender } : {}),
    ...(auftrag ? { auftrag: { nr: auftrag.nr, datei: auftrag.datei, zeit: auftrag.zeit, uhrzeit: auftrag.uhrzeit } } : {}) };
}

export interface AnweisungAuftrag { nr: string; datei: string; pfad: string; zeit: string; uhrzeit: string; schritt: number }

/** Uhrzeit HH:MM in Berlin für „Auftrag an cc übergeben HH:MM“ (der Owner liest Ortszeit, die Akte speichert UTC). */
export function uhrzeitBerlin(zeit: string): string {
  return new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' }).format(new Date(zeit));
}

/**
 * Anweisung des Owners → genau ein Auftrag an cc, in der laufenden Transaktion (Owner 18.12.2026 07:58).
 * Schritt: eine offene Freigabe wird übernommen, sonst entsteht ein neuer Freigabeschritt — beide gleich „uebergeben“,
 * denn die Anweisung ist die Freigabe. Rückfrage „Was stattdessen?“ und ein offenes „Ergebnis prüfen“ sind damit
 * beantwortet. Verlauf: „uebergabe“ mit Auftragsnummer (daran findet rueckmeldung.ts den Report und setzt „Ergebnis
 * prüfen“). Datei zuletzt, atomar (tmp → .txt), Name wie bei der Dashboard-Freigabe — die Prompt-Inbox setzt
 * „QUELLE: Dashboard-Freigabe“ (gilt für genau diesen Vorgang, C9).
 */
async function anweisungUebergeben(
  c: { query: (s: string, p?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> },
  v: Vorgang, text: string, kanal: Kanal, akteur: string, zeit: string, u: Umgebung, geweckt: string | null,
): Promise<AnweisungAuftrag> {
  const kurz = v.kurz || v.kennung;
  const inhalt = { ...freigabeInhalt(v), anweisung: text.slice(0, 2000) };
  const hash = canonicalHash(inhalt);
  const { rows: offen } = await c.query(
    `SELECT id FROM sek_schritte WHERE vorgang = $1 AND art = 'freigabe' AND status = 'offen' ORDER BY id DESC LIMIT 1 FOR UPDATE`, [v.kennung]);
  let schritt: number;
  if (offen.length) {
    schritt = offen[0].id;
    await c.query(`UPDATE sek_schritte SET status = 'uebergeben', inhalt = $2::jsonb, inhalt_hash = $3, updated_at = now() WHERE id = $1`,
      [schritt, JSON.stringify(inhalt), hash]);
  } else {
    const { rows } = await c.query(`INSERT INTO sek_schritte (vorgang, art, inhalt, inhalt_hash, status) VALUES ($1, 'freigabe', $2::jsonb, $3, 'uebergeben') RETURNING id`,
      [v.kennung, JSON.stringify(inhalt), hash]);
    schritt = rows[0].id;
  }
  /* Weitere offene Freigaben desselben Vorgangs wären derselbe Schritt in alter Fassung — sie erlöschen. */
  await c.query(`UPDATE sek_schritte SET status = 'erloschen', updated_at = now() WHERE vorgang = $1 AND art = 'freigabe' AND status = 'offen' AND id <> $2`, [v.kennung, schritt]);
  await c.query(`UPDATE sek_schritte SET status = 'erledigt', updated_at = now() WHERE vorgang = $1 AND art = 'rueckfrage' AND status = 'offen'`, [v.kennung]);
  const alt = await c.query(`UPDATE sek_schritte SET status = 'erledigt', updated_at = now() WHERE vorgang = $1 AND status = 'pruefen' AND id <> $2 RETURNING id`, [v.kennung, schritt]);
  if (alt.rows.length) await c.query(
    `INSERT INTO sek_ereignisse (vorgang, schritt, art, kanal, akteur, text, daten, zeit) VALUES ($1,$2,'vermerk',$3,$4,$5,'{}'::jsonb,$6)`,
    [v.kennung, alt.rows[0].id, kanal, akteur, 'Ergebnis geprüft (mit Ihrer neuen Anweisung)', zeit]);

  const jetzt = new Date(zeit);
  const nr = `${kurz}-s${schritt}-a${crypto.randomBytes(4).toString('hex')}`;
  fs.mkdirSync(u.inboxDir, { recursive: true });
  /* Zwei Anweisungen in derselben Minute: zweiter Name mit Zähler (die Inbox erkennt -sekretariat-<slug>.txt weiter). */
  let name = auftragDateiname(jetzt, kurz);
  for (let i = 2; fs.existsSync(path.join(u.inboxDir, name)) || fs.existsSync(path.join(u.inboxDir, 'done', name)); i++) {
    name = auftragDateiname(jetzt, `${kurz}-${i}`);
  }
  const uhrzeit = uhrzeitBerlin(zeit);
  await c.query(
    `INSERT INTO sek_ereignisse (vorgang, schritt, art, kanal, akteur, text, daten, auftrag_nr, zeit) VALUES ($1,$2,'uebergabe','system','sekretariat',$3,$4::jsonb,$5,$6)`,
    [v.kennung, schritt, `Auftrag an cc übergeben ${uhrzeit} (Ihre Anweisung): ${name}`,
      JSON.stringify({ datei: name, anweisung: true, kanal, ...(geweckt ? { geweckt } : {}) }), nr, zeit]);
  const hinweise = await ownerHinweise(v.kennung, c);
  const pfad = path.join(u.inboxDir, name);
  const tmp = `${pfad}.tmp`;
  fs.writeFileSync(tmp, auftragText({ auftragNr: nr, vorgang: v, freigegebenVon: akteur, zeit, ownerHinweise: hinweise,
    vorgeschichte: await vorgeschichte(v.kennung), anweisung: { text, kanal } }), { flag: 'wx' });
  fs.renameSync(tmp, pfad);
  return { nr, datei: name, pfad, zeit, uhrzeit, schritt };
}

/**
 * Eintrag im M365-Kalender zu einer Wiedervorlage (Häkchen). Vermerk im Verlauf und an der Frist bzw. am Ruhen.
 * Liefert ok/fehler; wirft nicht — der Owner sieht das Ergebnis in der Meldung.
 */
export async function kalenderNachtragen(
  v: Vorgang, k: { datum: string; text: string; art: 'Wiedervorlage' | 'Frist' | 'Termin'; uhrzeit?: string | null }, akteur: string, u: Umgebung,
): Promise<{ ok: boolean; neu?: boolean; fehler?: string }> {
  const { datum, text } = k;
  const api = u.kalender === undefined ? graphSekKalender() : u.kalender;
  const zeit = (u.jetzt ?? new Date()).toISOString();
  let ergebnis: { ok: boolean; neu?: boolean; fehler?: string };
  try {
    if (!api) throw new KalenderFehler('ZUGANG', 'Kalenderzugang (M365) fehlt');
    const r = await kalenderEintragen({ kennung: v.kennung, kurz: v.kurz ?? null, titel: v.titel, text, datum, art: k.art, uhrzeit: k.uhrzeit ?? null }, api);
    await aendereVorgang(u.zustand, v.kennung, (x) => {
      const passt = (y: any) => y.termin === datum && !y.erledigt && (k.art !== 'Wiedervorlage' || /^wiedervorlage/i.test(String(y.was ?? '')));
      const f = [...(x.fristen ?? [])].reverse().find(passt);
      if (f) (f as any).kalender = { id: r.id, angelegt: zeit };
      if ((x as any).ruhen?.wiedervorlage === datum) (x as any).ruhen.kalender = { id: r.id, angelegt: zeit };
      if (x.warten?.termin === datum) x.warten.kalender = { id: r.id, angelegt: zeit };
    }, { abbild: false, akteur: 'owner', quelle: 'akte.kalender' });
    ergebnis = { ok: true, neu: r.neu };
  } catch (err: any) {
    ergebnis = { ok: false, fehler: String(err?.message ?? err).slice(0, 200) };
  }
  await query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,'vermerk','system',$2,$3,$4::jsonb,$5)`,
    [v.kennung, akteur, ergebnis.ok ? `${k.art} ${datum}: Kalendereintrag im M365-Kalender ${ergebnis.neu ? 'angelegt' : 'war schon da'} (Häkchen)` : `Kalendereintrag ${datum} fehlgeschlagen: ${ergebnis.fehler}`,
      JSON.stringify({ kalender: ergebnis, datum }), zeit]);
  await auditLog({ actor: akteur, module: 'sekretariat', action: 'vorgang.kalender', entityType: 'vorgang', entityId: v.kennung,
    after: { datum, ...ergebnis }, source: 'dashboard' });
  return ergebnis;
}

// ── Freigabe: Vorschau → Freigeben, Ablehnen ───────────────────────────

async function ladeSchritt(c: { query: (s: string, p?: unknown[]) => Promise<{ rows: any[] }> }, kennung: string, schrittId: number, sperren: boolean) {
  const { rows } = await c.query(
    `SELECT id, vorgang, art, status, inhalt, inhalt_hash, erstellt_at, updated_at FROM sek_schritte WHERE id = $1 AND vorgang = $2${sperren ? ' FOR UPDATE' : ''}`,
    [schrittId, kennung]);
  return rows[0] ?? null;
}

export interface Sitzung { sessionId: string; actor: string }

/**
 * Vorschau: bringt den Schritt auf den aktuellen Stand des Vorgangs, bindet
 * eine Freigabe-Kennung an Inhalt und Stand und zeigt genau das, was
 * freigegeben wird.
 */
export async function vorschau(schluessel: string, schrittId: number, s: Sitzung, opt: { kalender?: boolean } = {}) {
  const f = await findeVorgang(schluessel);
  if (!f) throw new AkteFehler(404, 'VORGANG_UNBEKANNT', 'Vorgang unbekannt');
  const kennung = f.v.kennung;
  const c = await getClient();
  let schritt: any;
  let vorgangStand: string;
  let v: Vorgang;
  try {
    await c.query('BEGIN');
    schritt = await ladeSchritt(c, kennung, schrittId, true);
    if (!schritt) throw new AkteFehler(404, 'SCHRITT_UNBEKANNT', 'Schritt unbekannt');
    if (schritt.art !== 'freigabe' || schritt.status !== 'offen') throw new AkteFehler(409, 'SCHRITT_NICHT_OFFEN', `Schritt ist ${schritt.status}`);
    const { rows } = await c.query('SELECT daten, updated_at FROM sek_vorgaenge WHERE id = $1 FOR UPDATE', [kennung]);
    v = rows[0].daten;
    vorgangStand = new Date(rows[0].updated_at).toISOString();
    if (!['offen', 'wartet'].includes(v.status)) throw new AkteFehler(409, 'VORGANG_NICHT_OFFEN', `Vorgang ist ${v.status}`);
    const inhalt = freigabeInhalt(v);
    const hash = canonicalHash(inhalt);
    if (hash !== schritt.inhalt_hash) {
      const { rows: neu } = await c.query(
        `UPDATE sek_schritte SET inhalt = $2::jsonb, inhalt_hash = $3, updated_at = now() WHERE id = $1 RETURNING inhalt, inhalt_hash, updated_at`,
        [schrittId, JSON.stringify(inhalt), hash]);
      schritt = { ...schritt, ...neu[0] };
    }
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { c.release(); }

  /* Punkt 4 (Owner 10.12.2026): Pflichtdaten. Fehlen welche, gehören sie in den freigegebenen Inhalt (Token bindet den Body);
     das Dashboard verlangt dafür eine ausdrückliche Bestätigung. */
  const pflicht = pruefePflichtdaten(v, await elementeZumVorgang(kennung));
  const body: { schritt: number; inhalt_hash: string; pflicht_fehlt?: Pflichtfeld[]; kalender?: true } = { schritt: schrittId, inhalt_hash: schritt.inhalt_hash as string };
  if (pflicht.fehlt.length) body.pflicht_fehlt = pflicht.fehlt;
  /* Owner 11.12.2026: Kalender nur per Häkchen, nur bei „Frist/Termin anlegen“ (d). Im Body → an die Freigabe-Kennung gebunden. */
  const kalenderMoeglich = v.vorschlag === 'd';
  if (kalenderMoeglich && opt.kalender === true) body.kalender = true;
  const p = await createApprovalPreview({
    sessionId: s.sessionId, actor: s.actor, method: 'POST', endpointKey: ENDPOINT_FREIGABE, body,
    entityVersions: {
      [`sek_schritte:${schrittId}`]: new Date(schritt.updated_at).toISOString(),
      [`sek_vorgaenge:${kennung}`]: vorgangStand,
    },
    diffSummary: { vorgang: kennung, inhalt: schritt.inhalt },
  });
  const hinweise = await ownerHinweise(kennung);
  /* Freigaben direkt: Die Vorschau sagt vorher, ob das System selbst schließt oder cc den Auftrag bekommt (und warum). */
  const direkt = await direktLage({ query }, v, schritt, new Date().toISOString().slice(0, 10), body.kalender === true);
  const auftragVorschau = auftragText({
    auftragNr: '(wird bei Freigabe vergeben)', vorgang: v, freigegebenVon: s.actor, zeit: '(Zeitpunkt der Freigabe)',
    ownerHinweise: hinweise, vorgeschichte: await vorgeschichte(kennung), kalender: body.kalender === true,
  });
  return { token: p.token, expires_at: p.expires_at, body, inhalt: schritt.inhalt, auftrag: auftragVorschau,
    kurzfassung: v.kurzfassung ?? null, entwurf: /NUR Entwurf/.test(auftragVorschau),
    hinweise, absender: auftragAbsender(v.absender as 'A' | 'B' | undefined, hinweise), pflicht,
    kalenderMoeglich, kalender: body.kalender === true, fristInfo: vorgangFristInfo(v as any, new Date().toISOString().slice(0, 10)), direkt };
}

async function elementeZumVorgang(kennung: string, c: { query: (s: string, p?: unknown[]) => Promise<{ rows: any[] }> } = { query }): Promise<PflichtElement[]> {
  const { rows } = await c.query(`SELECT daten FROM sek_elemente WHERE vorgang = $1`, [kennung]);
  return rows.map((r) => r.daten as PflichtElement);
}

async function ownerHinweise(kennung: string, c: { query: (s: string, p?: unknown[]) => Promise<{ rows: any[] }> } = { query }) {
  const { rows } = await c.query(
    `SELECT text FROM sek_ereignisse WHERE vorgang = $1 AND art IN ('kommentar','anweisung') AND text IS NOT NULL ORDER BY zeit, id`, [kennung]);
  return rows.map((r) => String(r.text));
}

/**
 * Lage für „Freigaben direkt“ (direkt.ts): Elemente, andere offene Schritte, Owner-Hinweise nach dem Anlegen des
 * Schritts. In der Transaktion der Freigabe gelesen, damit Prüfung und Schreiben denselben Stand sehen.
 */
async function direktLage(c: { query: (s: string, p?: unknown[]) => Promise<{ rows: any[] }> }, v: Vorgang, schritt: { id: number; erstellt_at?: Date | string },
  heute: string, kalender: boolean): Promise<DirektEntscheid> {
  const [{ rows: andere }, { rows: danach }] = await Promise.all([
    c.query(`SELECT art, status FROM sek_schritte WHERE vorgang = $1 AND id <> $2 AND status IN ('offen','uebergeben')`, [v.kennung, schritt.id]),
    c.query(`SELECT text FROM sek_ereignisse WHERE vorgang = $1 AND art IN ('kommentar','anweisung') AND kanal IN ('dashboard','telegram')
               AND akteur <> 'cc' AND text IS NOT NULL AND zeit > $2::timestamptz`, [v.kennung, schritt.erstellt_at ?? new Date(0)]),
  ]);
  const e = direktEntscheid(v as any, { heute, elemente: await elementeZumVorgang(v.kennung, c), andereSchritte: andere, ownerHinweiseDanach: danach.map((r) => String(r.text)) });
  /* Das Kalender-Häkchen (Art d) verlangt einen Eintrag im M365-Kalender — das ist Arbeit für cc. */
  if (e.regel && kalender) return { ...e, moeglich: false, fehlt: [...e.fehlt, 'Kalendereintrag gewünscht (Häkchen)'] };
  return e;
}

/** Kanal der Freigabe: Hans Dampf in Telegram setzt die Sitzung „telegram:…“ (hans-dampf/schreiben.ts), sonst Dashboard. */
export const freigabeKanal = (s: Sitzung): 'telegram' | 'dashboard' => (String(s.sessionId).startsWith('telegram:') ? 'telegram' : 'dashboard');

/**
 * Freigeben: prüft die Kennung (einmalig, Inhalt und Stand unverändert),
 * schreibt Freigabe und Übergabe in den Verlauf und legt GENAU EINE
 * Auftragsdatei in den Prompt-Eingang. Alles in einer Transaktion; scheitert
 * das Festschreiben, wird die Datei wieder entfernt.
 */
export async function freigeben(schluessel: string, schrittId: number, token: string, body: unknown, s: Sitzung, u: Umgebung) {
  if (!token) throw new AkteFehler(403, 'APPROVAL_REQUIRED', 'Freigabe-Kennung fehlt — erst Vorschau');
  const b = body as { schritt?: unknown; inhalt_hash?: unknown; pflicht_fehlt?: unknown; kalender?: unknown };
  if (Number(b?.schritt) !== schrittId || typeof b?.inhalt_hash !== 'string') throw new AkteFehler(400, 'BODY_UNGUELTIG', 'schritt/inhalt_hash fehlen');
  const f = await findeVorgang(schluessel);
  if (!f) throw new AkteFehler(404, 'VORGANG_UNBEKANNT', 'Vorgang unbekannt');
  const kennung = f.v.kennung;
  const jetzt = u.jetzt ?? new Date();
  const zeit = jetzt.toISOString();

  const frueher = await vorgeschichte(kennung);
  const c = await getClient();
  let datei: string | null = null;
  let auftragNr = '';
  let v: Vorgang;
  let pflichtFehlt: Pflichtfeld[] = [];
  let kalender = false;
  const kanal = freigabeKanal(s);
  let direkt: DirektEntscheid | null = null;
  try {
    await c.query('BEGIN');
    const pruefung = await validateApprovalToken(token, s.sessionId, s.actor, 'POST', ENDPOINT_FREIGABE, body, c);
    if (!pruefung.valid) throw new AkteFehler(403, pruefung.code ?? 'INVALID_APPROVAL', pruefung.error ?? 'Freigabe ungültig');
    const schritt = await ladeSchritt(c, kennung, schrittId, true);
    if (!schritt || schritt.status !== 'offen') throw new AkteFehler(409, 'SCHRITT_NICHT_OFFEN', `Schritt ist ${schritt?.status ?? 'unbekannt'}`);
    if (schritt.inhalt_hash !== b.inhalt_hash) throw new AkteFehler(409, 'BODY_CHANGED', 'Inhalt hat sich seit der Vorschau geändert');
    const { rows } = await c.query('SELECT daten FROM sek_vorgaenge WHERE id = $1 FOR UPDATE', [kennung]);
    v = rows[0].daten;
    /* Punkt 4: fehlen Pflichtdaten, muss die Freigabe genau diese Lücken bestätigt haben (sonst neue Vorschau). */
    const pflicht = pruefePflichtdaten(v, await elementeZumVorgang(kennung, c));
    if (!bestaetigungPasst(pflicht.fehlt, b.pflicht_fehlt)) {
      throw new AkteFehler(409, 'PFLICHTDATEN_FEHLEN', `Freigabe gesperrt: ${pflicht.gruende.join('; ')}. Bitte Vorschau neu öffnen und ausdrücklich bestätigen.`);
    }
    pflichtFehlt = pflicht.fehlt;
    /* Häkchen gilt nur bei Art d; der Body ist durch die Freigabe-Kennung gebunden (validateApprovalToken). */
    kalender = b.kalender === true && v.vorschlag === 'd';

    /* Freigaben direkt (Owner-Freigabe 17.12.2026 19:32, direkt.ts): Verlangt der Schritt nur noch den Abschluss und
       sind alle Prüfungen erfüllt, schließt das System selbst — gleiche Transaktion, gleiche Übergangstabelle, gleiche
       Spuren (Verlauf, Audit), keine Inbox-Datei, kein cc, kein Report. Sonst bleibt alles wie bisher (Auftrag an cc). */
    direkt = await direktLage(c, v, schritt, zeit.slice(0, 10), kalender);
    if (direkt.moeglich) {
      await c.query(
        `INSERT INTO sek_ereignisse (vorgang, schritt, art, kanal, akteur, text, daten, zeit) VALUES ($1,$2,'freigabe',$3,$4,$5,$6::jsonb,$7)`,
        [kennung, schrittId, kanal, s.actor, `Vorgeschlagenen Schritt freigegeben – direkt erledigt, ohne cc (${direkt.regelText})`,
          JSON.stringify({ inhalt: schritt.inhalt, inhalt_hash: schritt.inhalt_hash, pflichtFehlt, kalender, direkt: { regel: direkt.regel, pruefungen: PRUEFUNGEN } }), zeit]);
      const upd = await c.query(`UPDATE sek_schritte SET status = 'erledigt', updated_at = now() WHERE id = $1 AND status = 'offen'`, [schrittId]);
      if (upd.rowCount !== 1) throw new AkteFehler(409, 'SCHRITT_NICHT_OFFEN', 'Schritt wurde parallel bearbeitet');
      const alt = await c.query(`UPDATE sek_schritte SET status = 'erledigt', updated_at = now() WHERE vorgang = $1 AND status = 'pruefen' AND id < $2 RETURNING id`, [kennung, schrittId]);
      if (alt.rowCount) await c.query(
        `INSERT INTO sek_ereignisse (vorgang, schritt, art, kanal, akteur, text, daten, zeit) VALUES ($1,$2,'vermerk',$3,$4,$5,'{}'::jsonb,$6)`,
        [kennung, alt.rows[0].id, kanal, s.actor, 'Ergebnis geprüft (mit Freigabe des Folgeschritts)', zeit]);
      const vorAbschluss = v.status;
      v.status = 'erledigt';
      v.verweis = `Freigabe ${kanal === 'telegram' ? 'Telegram' : 'Dashboard'} ${zeit.slice(0, 10)} (direkt): ${direkt.regelText}`;
      v.aktualisiert = zeit;
      delete v.ruhen;
      if (vorAbschluss === 'wartet') { delete v.warten; delete v.wartetAuf; }
      const uebergang = await pruefeVorSchreiben(c as any, { kennung, von: vorAbschluss, nach: 'erledigt', akteur: 'owner', quelle: 'akte.freigeben:direkt', v, jetzt: zeit, inTransaktion: true });
      if (uebergang?.abgewiesen) {
        await c.query('ROLLBACK');
        await uebergang.protokolliere({ nachRollback: true });
        throw new AkteFehler(409, 'UEBERGANG_UNZULAESSIG', `Abschluss aus „${vorAbschluss}“ ist nicht zulässig: ${uebergang.pruefung.verstoesse.join('; ')}`);
      }
      await c.query(`UPDATE sek_vorgaenge SET status = 'erledigt', daten = $2::jsonb, updated_at = now() WHERE id = $1`, [kennung, JSON.stringify(v)]);
      await uebergang?.protokolliere();
      /* Wie „Erledigt“ im Dashboard (akte.ereignis): Was sonst noch offen stand, erlischt. */
      await c.query(`UPDATE sek_schritte SET status = 'erloschen', updated_at = now() WHERE vorgang = $1 AND status = 'offen'`, [kennung]);
      await c.query(
        `INSERT INTO sek_ereignisse (vorgang, schritt, art, kanal, akteur, text, daten, zeit) VALUES ($1,$2,'abschluss',$3,$4,$5,$6::jsonb,$7)`,
        [kennung, schrittId, kanal, s.actor, `Erledigt nach Ihrer Freigabe – direkt, ohne cc (${direkt.regelText}). „Wieder öffnen“ holt ihn zurück.`,
          JSON.stringify({ direkt: true, regel: direkt.regel, von: vorAbschluss, nach: 'erledigt', pruefungen: PRUEFUNGEN }), zeit]);
      await c.query('COMMIT');
    } else {
      auftragNr = `${v.kurz || v.kennung}-s${schrittId}-${token.slice(0, 8)}`;
      const hinweise = await ownerHinweise(kennung, c);
      await c.query(
        `INSERT INTO sek_ereignisse (vorgang, schritt, art, kanal, akteur, text, daten, zeit) VALUES ($1,$2,'freigabe',$7,$3,$4,$5::jsonb,$6)`,
        [kennung, schrittId, s.actor, `${ENTWURF_ARTEN.has(v.vorschlag) ? 'Antwortentwurf freigegeben' : 'Vorgeschlagenen Schritt freigegeben'}${kalender ? ' – mit Kalendereintrag (Häkchen)' : ''}${pflichtFehlt.length ? ` – trotz fehlender Pflichtdaten (${pflichtFehlt.join(', ')}), ausdrücklich bestätigt` : ''}${direkt?.regel ? ` – an cc statt direkt, es fehlt: ${direkt.fehlt.join('; ')}` : ''}`,
          JSON.stringify({ inhalt: schritt.inhalt, inhalt_hash: schritt.inhalt_hash, pflichtFehlt, kalender, ...(direkt?.regel ? { direkt: { regel: direkt.regel, fehlt: direkt.fehlt } } : {}) }), zeit, kanal]);
      const name = auftragDateiname(jetzt, v.kurz || v.kennung);
      await c.query(
        `INSERT INTO sek_ereignisse (vorgang, schritt, art, kanal, akteur, text, daten, auftrag_nr, zeit) VALUES ($1,$2,'uebergabe','system','sekretariat',$3,$4::jsonb,$5,$6)`,
        [kennung, schrittId, `Auftrag an cc: ${name}`, JSON.stringify({ datei: name }), auftragNr, zeit]);
      const upd = await c.query(`UPDATE sek_schritte SET status = 'uebergeben', updated_at = now() WHERE id = $1 AND status = 'offen'`, [schrittId]);
      if (upd.rowCount !== 1) throw new AkteFehler(409, 'SCHRITT_NICHT_OFFEN', 'Schritt wurde parallel bearbeitet');
      /* Wer den Folgeschritt freigibt, hat das vorige Ergebnis gesehen: zu prüfende Schritte davor sind damit erledigt. */
      const alt = await c.query(`UPDATE sek_schritte SET status = 'erledigt', updated_at = now() WHERE vorgang = $1 AND status = 'pruefen' AND id < $2 RETURNING id`, [kennung, schrittId]);
      if (alt.rowCount) await c.query(
        `INSERT INTO sek_ereignisse (vorgang, schritt, art, kanal, akteur, text, daten, zeit) VALUES ($1,$2,'vermerk','dashboard',$3,$4,'{}'::jsonb,$5)`,
        [kennung, alt.rows[0].id, s.actor, 'Ergebnis geprüft (mit Freigabe des Folgeschritts)', zeit]);
      const vorFreigabe = v.status;
      v.status = 'freigegeben';
      v.aktualisiert = zeit;
      /* Umbau Stufe 2 (Schreiber 8): Freigabe nur aus offen/wartet (Tabelle); sonst 409, nichts übergeben (ROLLBACK). */
      const uebergang = await pruefeVorSchreiben(c as any, { kennung, von: vorFreigabe, nach: 'freigegeben', akteur: 'owner', quelle: 'akte.freigeben', v, jetzt: zeit, inTransaktion: true });
      if (uebergang?.abgewiesen) {
        await c.query('ROLLBACK');
        await uebergang.protokolliere({ nachRollback: true });
        throw new AkteFehler(409, 'UEBERGANG_UNZULAESSIG', `Freigabe aus „${vorFreigabe}“ ist nicht zulässig: ${uebergang.pruefung.verstoesse.join('; ')}`);
      }
      await c.query(`UPDATE sek_vorgaenge SET status = 'freigegeben', daten = $2::jsonb, updated_at = now() WHERE id = $1`, [kennung, JSON.stringify(v)]);
      await uebergang?.protokolliere();

      /* Datei zuletzt, atomar (tmp → .txt): Der Prompt-Eingang greift nur .txt. */
      fs.mkdirSync(u.inboxDir, { recursive: true });
      datei = path.join(u.inboxDir, name);
      if (fs.existsSync(datei)) throw new AkteFehler(409, 'AUFTRAG_EXISTIERT', 'Auftragsdatei existiert schon');
      const tmp = `${datei}.tmp`;
      fs.writeFileSync(tmp, auftragText({ auftragNr, vorgang: v, freigegebenVon: s.actor, zeit, ownerHinweise: hinweise, vorgeschichte: frueher, kalender }), { flag: 'wx' });
      fs.renameSync(tmp, datei);
      await c.query('COMMIT');
    }
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    if (datei) { try { fs.unlinkSync(datei); } catch { /* nie geschrieben */ } }
    throw err;
  } finally { c.release(); }

  if (direkt?.moeglich) {
    await auditLog({ actor: s.actor, module: 'sekretariat', action: 'vorgang.freigabe', entityType: 'vorgang', entityId: kennung,
      before: { status: f.v.status }, after: { schritt: schrittId, direkt: true, regel: direkt.regel, status: 'erledigt', pflichtFehlt, kalender }, source: kanal });
    await schreibeAbbild(u.zustand);
    /* Index sofort (Bedingung 4): Volltext und Status liest die Kandidatensuche ohnehin live; der Suchvektor wird hier
       gleich nachgeführt statt beim nächsten Stundenlauf. Ein Fehler hier nimmt den Abschluss nicht zurück. */
    const index = u.index ? await u.index(kennung).catch((e: any) => `Index nicht nachgeführt: ${String(e?.message ?? e).slice(0, 80)}`) : null;
    return { ok: true, direkt: true, status: 'erledigt', regel: direkt.regel, text: direkt.regelText, ...(index ? { index } : {}) };
  }
  await auditLog({ actor: s.actor, module: 'sekretariat', action: 'vorgang.freigabe', entityType: 'vorgang', entityId: kennung,
    after: { schritt: schrittId, auftrag: auftragNr, datei: path.basename(datei!), pflichtFehlt, kalender, ...(direkt?.regel ? { direktFehlt: direkt.fehlt } : {}) }, source: kanal });
  await schreibeAbbild(u.zustand);
  return { ok: true, auftrag: auftragNr, datei: path.basename(datei!), ...(direkt?.regel ? { direktFehlt: direkt.fehlt } : {}) };
}

export async function ablehnen(schluessel: string, schrittId: number, grund: string, s: Sitzung, u: Umgebung) {
  const text = String(grund ?? '').trim().slice(0, 2000);
  if (!text) throw new AkteFehler(400, 'GRUND_FEHLT', 'Begründung fehlt');
  const f = await findeVorgang(schluessel);
  if (!f) throw new AkteFehler(404, 'VORGANG_UNBEKANNT', 'Vorgang unbekannt');
  const kennung = f.v.kennung;
  const c = await getClient();
  try {
    await c.query('BEGIN');
    const schritt = await ladeSchritt(c, kennung, schrittId, true);
    if (!schritt || schritt.status !== 'offen') throw new AkteFehler(409, 'SCHRITT_NICHT_OFFEN', `Schritt ist ${schritt?.status ?? 'unbekannt'}`);
    await c.query(`UPDATE sek_schritte SET status = 'abgelehnt', updated_at = now() WHERE id = $1`, [schrittId]);
    const zeit = (u.jetzt ?? new Date()).toISOString();
    await c.query(
      `INSERT INTO sek_ereignisse (vorgang, schritt, art, kanal, akteur, text, zeit) VALUES ($1,$2,'ablehnung','dashboard',$3,$4,$5)`,
      [kennung, schrittId, s.actor, text, zeit]);
    /* Umbau Stufe 3 (Plan 2c): Ablehnen hinterlässt keinen Vorgang ohne nächsten Schritt mehr. Sofort ein Folgeschritt
       „Was stattdessen?“ (Rückfrage an den Owner, bleibt in „Für Sie“), und die Begründung geht wie ein Owner-Kommentar
       in die Einzelprüfung: Deren neuer Vorschlag wird freigebbar und erledigt die Rückfrage (stelleSchritteSicher). */
    const { rows: vr } = await c.query('SELECT daten FROM sek_vorgaenge WHERE id = $1 FOR UPDATE', [kennung]);
    const v: Vorgang = vr[0].daten;
    const frage = { typ: 'stattdessen', abgelehnt: schrittId, grund: text, vorher: v.naechsterSchritt };
    await c.query(`INSERT INTO sek_schritte (vorgang, art, inhalt, inhalt_hash) VALUES ($1, 'rueckfrage', $2::jsonb, $3)`,
      [kennung, JSON.stringify(frage), canonicalHash(frage)]);
    v.naechsterSchritt = `Vorschlag abgelehnt („${text.slice(0, 160)}“). Was stattdessen? – Anweisung geben, neuen Vorschlag abwarten oder „Erledigt“.`;
    kommentarMerker(v, `Owner hat den Vorschlag abgelehnt: ${text}`, zeit);
    v.aktualisiert = zeit;
    await c.query(`UPDATE sek_vorgaenge SET daten = $2::jsonb, updated_at = now() WHERE id = $1`, [kennung, JSON.stringify(v)]);
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { c.release(); }
  await auditLog({ actor: s.actor, module: 'sekretariat', action: 'vorgang.ablehnung', entityType: 'vorgang', entityId: kennung,
    after: { schritt: schrittId, folgeschritt: 'rueckfrage' }, source: 'dashboard' });
  await anstossen(s.actor).catch(() => {});   // neuer Vorschlag aus der Einzelprüfung (wie beim Owner-Kommentar)
  return { ok: true };
}
