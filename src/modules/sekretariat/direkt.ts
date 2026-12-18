/**
 * sekretariat/direkt — einfache Freigaben direkt ausführen, cc nur für echte Arbeitsschritte.
 *
 * Owner-Freigabe 17.12.2026 19:32: „Freigegeben, bauen – Einfache Freigaben direkt ausführen, cc nur für echte
 * Arbeitsschritte (gleiche Prüfungen, gleicher Schreibweg, gleiche Spuren, Index sofort, Probelauf 50 Fälle)“.
 * Anlass (19:28): „es macht den Eindruck, dass sogar das einfache schließen eines Vorgangs doch ein kleiner Prozess ist.“
 *
 * WAS „EINFACH“ HEISST: Der freigegebene Schritt verlangt keine Arbeit mehr, nur den Abschluss. Das sind genau zwei
 * Formen, die das System bzw. cc selbst in den nächsten Schritt schreibt:
 *   - „Abschluss vorgeschlagen … – bitte „Erledigt“ bestätigen“ (Schlussregel/Zahlungsabgleich: Zahlung und Buchung
 *     stehen, nur ein Vorbehalt wie Betrag ab 10.000 € oder KI-Kostenart verlangt die Owner-Bestätigung);
 *   - ein Ergebnissatz ohne offenen Punkt: „Erledigt: …“, „Nichts mehr zu tun …“, „Zur Kenntnis …“, „Abgelegt und
 *     gebucht …“ (cc hat die Arbeit schon getan; bisher bekam cc einen zweiten Auftrag, nur um zu bestätigen).
 * Alles andere — Beleg ablegen und buchen, Fakten einarbeiten, Frist anlegen, Entwurf, Reklamation — bleibt Arbeit
 * für cc. Die Statusknöpfe „Erledigt“, „Ruhen lassen“, „Wartet…“, „Wieder öffnen“ waren schon direkt (akte.ereignis).
 *
 * GLEICHE PRÜFUNGEN: Was cc bei einer solchen Freigabe prüfte (Auftragstext auftrag.ts und Reports Dezember 2026),
 * steht hier fest und ohne KI. Fehlt etwas, wird NICHT geschlossen: Die Freigabe geht wie bisher an cc, und der Grund
 * steht als „Es fehlt: …“ in Vorschau und Verlauf. Die Übergangstabelle prüft der Schreibweg selbst (akte.freigeben).
 *
 * Rein, ohne Datenbank (getestet in __tests__/direkt.test.ts); Daten liefert akte.ts.
 */
import { verlangtNochEtwas } from './schlussregel.js';
import { pruefePflichtdaten, PFLICHT_KURZ, type PflichtElement, type PflichtVorgang } from './pflichtdaten.js';

export type DirektRegel = 'abschluss-vorschlag' | 'ergebnis-ohne-rest';

export const REGEL_TEXT: Record<DirektRegel, string> = {
  'abschluss-vorschlag': 'Abschluss war vorgeschlagen (Zahlung und Buchung stehen)',
  'ergebnis-ohne-rest': 'Schritt ist schon erledigt, kein offener Punkt',
};

/** Der Vorbehalt eines Abschlussvorschlags: „Abschluss vorgeschlagen (Betrag ab 10.000 €) – bitte „Erledigt“ bestätigen.“ */
const VORSCHLAG = /^\s*Abschluss vorgeschlagen(?:\s*\([^)]*\))?\s*[–-]\s*bitte\s*[„"]?Erledigt[“"]?\s*bestätigen\.?\s*/i;
/** Ergebnissätze, mit denen ein schon erledigter Schritt beginnt (cc- und Regeltexte, Bestand Dezember 2026). */
const ERGEBNIS = /^\s*(Nichts (mehr |weiter )?zu tun|Kein weiterer Schritt|Zur Kenntnis( genommen)?|Erledigt|Abgelegt|Gebucht|Verbucht)\b/i;
/**
 * Offener Punkt im Rest des Textes — zusätzlich zu `verlangtNochEtwas` (Schlussregel: Owner, bestätigen, senden,
 * Antwort, Termin, fehlt, prüfen/klären …). Befunde im Bestand: „Offen: …“, „Lastschrift … erwartet“, „noch nicht
 * gebucht“, „holen und ablegen“.
 */
const REST_OFFEN = /\boffen\b|offen:|\bprüfen\b|\bpruefen\b|\bklären\b|\bklaeren\b|noch nicht|nicht gebucht|nicht abgelegt|ausstehend|steht (noch )?aus|erwartet|abwarten|\bwarten\b|\bbuchen\b|\bablegen\b|\banlegen\b|\beintragen\b|einarbeiten|\bholen\b|überweisen|ueberweisen|zahlungslauf|entwurf|\?/i;

export interface Einstufung { regel: DirektRegel; rest: string }

/** Ist der freigegebene Schritt „einfach“ (nur noch Abschluss)? Rein; null = echte Arbeit für cc. */
export function einfacheFreigabe(s: { vorschlag?: string | null; naechsterSchritt?: string | null }): Einstufung | null {
  const text = String(s.naechsterSchritt ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  /* Entwürfe und Reklamationen sind nie „nur abschließen“ — der Owner gibt dort einen Text frei. */
  if (s.vorschlag === 'c' || s.vorschlag === 'e') return null;
  const vs = text.match(VORSCHLAG);
  if (vs) {
    const rest = text.slice(vs[0].length);
    return offenerPunkt(rest) ? null : { regel: 'abschluss-vorschlag', rest };
  }
  if (ERGEBNIS.test(text)) return offenerPunkt(text) ? null : { regel: 'ergebnis-ohne-rest', rest: text };
  return null;
}

/** Ein Satz, der noch etwas verlangt. „Erledigt: …“ selbst zählt nicht (sonst schlüge „bestätigt“ o. ä. an). */
/** Verneinte Handlung zählt nicht: „Keine Antwort nötig“, „kein Kalendereintrag erforderlich“ (Bestand v-507c40f6). */
const VERNEINT = /\bkeine?\s+[^.;]{0,40}?\b(nötig|noetig|erforderlich|notwendig)\b/gi;

export function offenerPunkt(text: string): boolean {
  const t = String(text ?? '').replace(VERNEINT, '');
  return REST_OFFEN.test(t) || verlangtNochEtwas(t);
}

export interface DirektLage extends PflichtVorgang {
  status: string;
  vorschlag?: string;
  fristen?: Array<{ termin?: string; erledigt?: string; was?: string }> | null;
  buchung?: { status?: string } | null;
}

/** Weitere Lage aus der Akte (akte.ts liest sie in derselben Transaktion). */
export interface DirektUmfeld {
  heute: string;
  elemente: PflichtElement[];
  /** andere offene Schritte des Vorgangs (Aufgabe „Entwurf senden“, Rückfrage, laufender Auftrag) */
  andereSchritte: Array<{ art: string; status: string }>;
  /** Owner-Kommentare/-Anweisungen, die nach dem Anlegen des Schritts kamen (könnten Arbeit verlangen) */
  ownerHinweiseDanach: string[];
}

/** Zahlungsarten mit Zahlpflicht (P05 „Zahlpflicht bis belegt“): Geld fließt noch, bis ein Bankumsatz es belegt. */
const ZAHLPFLICHT = new Set(['ueberweisen', 'lastschrift', 'karte', 'erstattung']);

/**
 * Die Prüfungen, die cc vor dem Abschluss machte (Liste im Report report-freigaben-direkt-*.md). Liefert „Es fehlt“-
 * Gründe; leer = direkt schließen. Die Übergangstabelle (offen/wartet → erledigt, Akteur owner) prüft akte.ts beim Schreiben.
 */
export function direktPruefungen(v: DirektLage, u: DirektUmfeld): string[] {
  const fehlt: string[] = [];
  /* 1. Owner-Grundsätze: nur aus offen/wartet (Freigabe gibt es nur dort); ruhend/erledigt/laufender Auftrag nicht. */
  if (!['offen', 'wartet'].includes(v.status)) fehlt.push(`Vorgang ist ${v.status}`);
  /* 2. Pflichtangaben (Betrag, Gegenkonto/Quelle, Beleg) wie bei jeder Geldfreigabe (pflichtdaten.ts). */
  const pflicht = pruefePflichtdaten(v, u.elemente);
  for (const f of pflicht.fehlt) fehlt.push(PFLICHT_KURZ[f]);
  /* 3. P05 Zahlpflicht bis belegt: Ist eine Zahlung vorgesehen, muss sie als Bankumsatz am Vorgang stehen. */
  const plan = v.zahlungsplan;
  if (plan?.art && ZAHLPFLICHT.has(plan.art) && !v.zahlung) {
    fehlt.push(`Zahlung nicht belegt (${plan.art === 'erstattung' ? 'Erstattung' : plan.art === 'ueberweisen' ? 'Überweisung' : plan.art === 'karte' ? 'Kartenzahlung' : 'Lastschrift'}${typeof plan.betrag === 'number' ? ` ${plan.betrag.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €` : ''})`);
  }
  /* 4. Beleg mit Buchung (Art a): cc prüfte „schon gebucht?“. Ohne gebuchte Buchung am Vorgang ist das Arbeit. */
  if (v.vorschlag === 'a' && v.buchung?.status !== 'gebucht') fehlt.push('Buchung nicht am Vorgang');
  /* 5. Offene Fristen: Nach dem Abschluss verschwinden sie aus Briefing und Vorwarnung (fristinfo.ts) — nie still. */
  for (const f of v.fristen ?? []) {
    if (!f || f.erledigt || !/^\d{4}-\d{2}-\d{2}/.test(String(f.termin ?? ''))) continue;
    if (String(f.termin).slice(0, 10) >= u.heute) fehlt.push(`offene Frist ${String(f.termin).slice(0, 10)}${f.was ? ` (${String(f.was).slice(0, 60)})` : ''}`);
  }
  /* 6. Offene Teilaufgaben: Entwurf senden, Rückfrage, laufender Auftrag an cc. */
  for (const s of u.andereSchritte) {
    if (s.status === 'offen' && s.art === 'aufgabe') fehlt.push('offene Aufgabe (Entwurf senden)');
    else if (s.status === 'offen' && s.art === 'rueckfrage') fehlt.push('offene Rückfrage');
    else if (s.status === 'uebergeben') fehlt.push('Auftrag läuft noch bei cc');
  }
  /* 7. Neue Owner-Hinweise nach dem Vorschlag: Sie können Arbeit verlangen — dann liest cc sie. */
  if (u.ownerHinweiseDanach.length) fehlt.push('Ihr Hinweis nach dem Vorschlag (cc liest ihn)');
  return [...new Set(fehlt)];
}

/** Namen der Prüfungen für Verlauf und Audit (was geprüft wurde, auch wenn nichts fehlte). */
export const PRUEFUNGEN = ['Übergangstabelle', 'Owner-Grundsätze (Status)', 'Pflichtangaben', 'P05 Zahlpflicht bis belegt', 'Buchung (Art a)', 'offene Fristen', 'offene Teilaufgaben', 'Owner-Hinweise danach'] as const;

export interface DirektEntscheid { moeglich: boolean; regel: DirektRegel | null; regelText: string | null; fehlt: string[] }

/** Eine Stelle für Vorschau und Freigabe. */
export function direktEntscheid(v: DirektLage & { naechsterSchritt?: string | null }, u: DirektUmfeld): DirektEntscheid {
  const e = einfacheFreigabe(v);
  if (!e) return { moeglich: false, regel: null, regelText: null, fehlt: [] };
  const fehlt = direktPruefungen(v, u);
  return { moeglich: fehlt.length === 0, regel: e.regel, regelText: REGEL_TEXT[e.regel], fehlt };
}
