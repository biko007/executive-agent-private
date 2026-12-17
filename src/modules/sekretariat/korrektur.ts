/**
 * sekretariat/korrektur — Korrekturen des Owners (Lernschleife, Stufe 1).
 *
 * Jede Korrektur aus dem Chat-Review wird in `korrekturen.jsonl` festgehalten:
 * Bezug (Vorgang/Element), Befund, und — wenn daraus eine allgemeine Regel
 * folgt — diese Regel in einem Satz. Die Regeln gehen bei jeder Bewertung als
 * Owner-Vorgaben mit ans Modell; bestätigte Beispiele ebenso, damit gute
 * Bündelungen wiederholt werden. Änderungen am Vorgang (Status, Vorschlag,
 * nächster Schritt, Verweis) werden direkt im Speicher angewendet.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { Vorschlag } from './schema.js';
import { eindeutigeKurz, kurzGeglaettet, vergleichsSchluessel } from './kurz.js';

export interface Korrektur {
  zeit: string;
  /** z. B. „Chat-Review Nachlauf 27.10.2026" */
  quelle: string;
  art: 'fehler' | 'bestaetigt';
  bezug: string[];
  befund: string;
  /** Allgemeine Regel für die KI (ein Satz) — nur, wenn es über den Einzelfall hinausgeht. */
  regel?: string;
  /** Owner-Knöpfe „Nicht zugeordnet“ (17.12.2026): Element und Entscheidung; Soll für den Prüffall im Regressionsgate. */
  element?: string;
  entscheidung?: 'vorgang' | 'neu' | 'unwichtig';
  sollVorgang?: string;
  sollObjekt?: string | null;
  aenderung?: {
    vorgang: string;
    status?: 'offen' | 'wartet' | 'erledigt';
    /** `null` leert das Objekt; zusammen mit `mandant` bleibt es leer (Owner 01.12.2026). */
    objekt?: string | null;
    mandant?: string;
    frist?: string | null;
    fristAbgelaufen?: string | null;
    /** Kurzbezeichnung umbenennen (Owner-Wunsch); Eindeutigkeit prüft das Korrekturskript. */
    kurz?: string;
    wartetAuf?: string;
    verweis?: string;
    vorschlag?: Vorschlag;
    naechsterSchritt?: string;
    begruendung?: string;
    /** Absender umstufen (Owner 28.11.2026): A Jürgen Bickel, B Hans Dampf — gilt dauerhaft für den Vorgang. */
    absender?: 'A' | 'B';
    /** Fristen ohne Objekt (z. B. Steuer, ELSTER), die das Abendbriefing ab ihrem Vorlauf zeigt. */
    /** `angelegt` (ISO) setzt wendeAn, falls es fehlt — der Fristen-Abgleich prüft nur ab dort. */
    fristen?: Array<{ termin: string; was: string; vorlaufTage?: number; an?: string[]; angelegt?: string }>;
  };
}

const datei = (zustand: string) => path.join(zustand, 'korrekturen.jsonl');

export function ladeKorrekturen(zustand: string): Korrektur[] {
  try {
    return fs.readFileSync(datei(zustand), 'utf-8').split('\n').filter(Boolean)
      .map((z) => { try { return JSON.parse(z) as Korrektur; } catch { return null; } })
      .filter((k): k is Korrektur => !!k);
  } catch { return []; }
}

export function speichereKorrektur(zustand: string, k: Korrektur): void {
  fs.mkdirSync(zustand, { recursive: true });
  fs.appendFileSync(datei(zustand), JSON.stringify(k) + '\n');
}

/**
 * Zeilen für die Owner-Vorgaben im System-Prompt — seit KI-first (Owner-Freigabe 17.12.2026 15:43, Punkt 8) nur noch die
 * ALLGEMEINEN Regeln (dauerhafte Arbeitsweise). Fallbezogene Regeln (mit Kunden-, Vertrags- oder Rechnungsnummer) und
 * bestätigte Beispiele stehen nicht mehr global im Prompt; `passendeKorrekturen` holt je Post die 3–5 passenden.
 * Bis 17.12.2026: bis zu 40 Regeln und 40 Beispiele für jede Post (K11).
 */
export function korrekturZeilen(alle: Korrektur[]): string[] {
  const regeln = [...new Set(alle.filter((k) => k.regel && !fallbezogen(k.regel)).map((k) => k.regel!))].slice(-40);
  return regeln.map((r) => `Korrektur des Owners: ${r}`);
}

/** Regel mit einer Nummer (≥ 5 Ziffern: Kunden-, Vertrags-, Zähler-, Rechnungsnummer) gilt für einen konkreten Fall. */
export function fallbezogen(regel: string): boolean {
  return (regel.match(/\d[\d\s./-]{3,}\d/g) ?? []).some((n) => (n.match(/\d/g) ?? []).length >= 5);
}

const tri = (t: string) => {
  const r = new Set<string>();
  for (const w of t.toLowerCase().replace(/[^a-z0-9äöüß ]+/g, ' ').split(/\s+/).filter((x) => x.length >= 3)) {
    const p = `  ${w} `;
    for (let i = 0; i + 3 <= p.length; i++) r.add(p.slice(i, i + 3));
  }
  return r;
};
const nummernIn = (t: string) => new Set((t.match(/\d[\d./-]{3,}\d/g) ?? []).map((n) => n.replace(/\D/g, '')).filter((n) => n.length >= 5));

/**
 * Lernschleife (Punkt 8): je Post die 3–5 passenden früheren Korrekturen und Bestätigungen. Zuerst exakte Schlüssel
 * (eine Nummer aus der Regel/dem Befund steht in der Post — „Stammdaten“ wie Kundennummer → Anschluss), dann
 * Ähnlichkeit von Befund/Regel zu Betreff und Textanfang. Gehen in die Nutzernachricht, nicht in den Systemteil.
 */
export function passendeKorrekturen(alle: Korrektur[], post: { titel: string; text?: string; von?: string }, max = 5): string[] {
  const ziel = `${post.titel} ${post.von ?? ''} ${String(post.text ?? '').slice(0, 2000)}`;
  const zielNr = nummernIn(ziel);
  const zt = tri(`${post.titel} ${post.von ?? ''} ${String(post.text ?? '').slice(0, 400)}`);
  const bewertet = alle.map((k) => {
    const t = `${k.regel ?? ''} ${k.befund}`;
    const exakt = [...nummernIn(t)].some((n) => zielNr.has(n));
    const kt = tri(t);
    let gemein = 0;
    for (const x of zt) if (kt.has(x)) gemein++;
    const aehnl = zt.size && kt.size ? gemein / (zt.size + kt.size - gemein) : 0;
    return { k, wert: (exakt ? 1 : 0) + aehnl, exakt };
  }).filter((x) => x.exakt || x.wert >= 0.08).sort((a, b) => b.wert - a.wert);
  /* Allgemeine Regeln stehen schon im Systemteil — hier nur Fallbezogenes und Beispiele. */
  return bewertet.filter((x) => !(x.k.regel && !fallbezogen(x.k.regel) && x.k.art === 'fehler' && !x.exakt)).slice(0, max).map(({ k }) =>
    k.art === 'bestaetigt' ? `Früher richtig bewertet (ähnlicher Fall): ${k.befund.slice(0, 300)}`
      : `Frühere Korrektur des Owners (ähnlicher Fall): ${k.befund.slice(0, 240)}${k.regel ? ` — Regel: ${k.regel.slice(0, 200)}` : ''}`);
}

/** Änderung am Vorgang anwenden; liefert false, wenn der Vorgang fehlt. */
export function wendeAn(vorgaenge: Array<Record<string, any>>, k: Korrektur, zeit: string): boolean {
  if (!k.aenderung) return true;
  /* Vorgang per Kennung oder Kurzbezeichnung (tolerant wie die Freigabe). */
  const ziel = k.aenderung.vorgang;
  const v = vorgaenge.find((x) => x.kennung === ziel)
    ?? vorgaenge.find((x) => x.kurz && vergleichsSchluessel(x.kurz) === vergleichsSchluessel(ziel))
    /* Früherer Kurzname nach Objektwechsel (einzelpruefung.ts) bleibt Suchalias. */
    ?? vorgaenge.find((x) => (x.kurzFrueher ?? []).some((k: string) => vergleichsSchluessel(k) === vergleichsSchluessel(ziel)));
  if (!v) return false;
  const { vorgang: _v, ...felder } = k.aenderung;
  if (felder.kurz !== undefined) {
    const g = kurzGeglaettet(felder.kurz);
    if (g) felder.kurz = eindeutigeKurz(g, vorgaenge.filter((x) => x !== v).map((x) => x.kurz).filter(Boolean));
    else delete felder.kurz;
  }
  if (felder.absender !== undefined) {
    if (felder.absender === 'A' || felder.absender === 'B') {
      v.absenderOwner = felder.absender; v.absenderGrund = 'Owner-Umstufung';
    } else delete felder.absender;
  }
  for (const [feld, wert] of Object.entries(felder)) if (wert !== undefined) v[feld] = wert;
  if (Array.isArray(v.fristen)) for (const f of v.fristen) if (f && !f.angelegt) f.angelegt = zeit;
  if (k.aenderung.status && k.aenderung.status !== 'wartet') delete v.wartetAuf;
  v.aktualisiert = zeit;
  return true;
}
