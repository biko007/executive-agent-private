/**
 * sekretariat/nicht-zugeordnet — nichts rutscht still durch (Owner 17.12.2026: „wir müssen bei der Erkennungsquote bei
 * 99,999 % liegen“; Krusche-Widerruf, SWT-Scan und SWT-S/MIME-Rechnung blieben unbemerkt).
 *
 * Jede neue Datei aus Scans/Ablagen, jede neue Mail mit Rechnungs-/Vertragsmerkmalen und jede gesendete Owner-Mail endet
 * entweder in einem Vorgang oder steht hier sichtbar als „nicht zugeordnet“ — im Dashboard (Sekretariat) und im
 * Morgenbriefing. Der Stundenlauf zählt die Liste mit; neue Einträge sind die Meldung.
 *
 * Was NICHT hineingehört (bewusst aussortiert, kein Durchrutschen): eigene Ablagen von cc/Hans Dampf, Kopien
 * (dieselbe Datei liegt schon in SharePoint), Post ohne Rechnungs-/Vertragsmerkmal, Spam/Newsletter ohne Merkmal.
 * Gesundheitspost wird nie bewertet, aber als Eintrag gezeigt (Datei ist da, Owner entscheidet).
 */
import path from 'node:path';
import { query } from '../../shared/db/index.js';
import { ladeRegeln } from '../mail-register/relevanz.js';
import { ladeOffeneEigene } from './gesendet.js';
import { entscheidungAktiv, type OwnerEntscheidung } from './zuordnen.js';

export interface NichtZugeordnet {
  /** `pruefung`: KI unwichtig, aber Netz-Treffer, unvollständig gelesen oder relevant aus Spam (KI-first 17.12.2026);
      `gesundheit`: lokal behaltene Gesundheitspost („Privat/Gesundheit (ungeprüft)“, nur Metadaten). */
  art: 'gesendet' | 'dokument' | 'mail' | 'pruefung' | 'gesundheit';
  /** mail | dokument — zum Öffnen des Originals. */
  typ?: 'mail' | 'dokument';
  element: string;
  zeit: string;
  titel: string;
  /** Postfach bzw. Ablageort bzw. Absender */
  wo: string;
  /** warum es keinen Vorgang hat (Begründung der Bewertung, Vorfilter) */
  grund: string;
  /** Rückstand-KI (19.12.2026): echt offen — 1 heute, 2 diese Woche, 3 später; sortiert nach vorn. */
  dringlichkeit?: 1 | 2 | 3;
}

/** Rechnungs-/Vertragsmerkmale im Titel einer Mail oder eines Dokuments. */
export const MERKMAL = /\b(rechnung\w*|invoice|beleg\w*|quittung|gutschrift|vertrag\w*|kündigung\w*|kuendigung\w*|bescheid\w*|mahnung\w*|zahlungserinnerung|abrechnung\w*|widerruf\w*|auftragsbest\w*)\b/i;
/** Erst nach dieser Zeit gilt ein Element als „liegt ohne Vorgang“ (der Stundenlauf braucht einen Durchgang). */
const KARENZ_MS = 2 * 3_600_000;

type Zeile = { id: string; typ: string | null; quelle: string | null; datum: string | null; titel: string | null; von: string | null; status: string | null; begruendung: string | null; vorfilter?: string | null;
  /** Owner-Knöpfe (17.12.2026): „unwichtig“ blendet aus, „später“ bis zum Datum. */
  oe?: OwnerEntscheidung | null;
  /** Rückstand-KI (19.12.2026): Kategorie und Dringlichkeit der Einordnung. */
  rk?: string | null; rd?: string | null };

/** Prüfpositionen und Gesundheitspost bleiben länger sichtbar als die übrige Liste (Tage). */
export const PRUEF_TAGE = 30;

/** Reine Auswahl (testbar): Elemente ohne Vorgang, die nach den Regeln oben in die Liste gehören. */
export function auswahl(zeilen: Zeile[], jetzt: Date): NichtZugeordnet[] {
  const raus: NichtZugeordnet[] = [];
  for (const z of zeilen) {
    const zeit = String(z.datum ?? '');
    if (!zeit || jetzt.getTime() - Date.parse(zeit) < KARENZ_MS) continue;
    if (entscheidungAktiv(z.oe, jetzt.toISOString().slice(0, 10))) continue;
    const grund = String(z.begruendung ?? '');
    const typ = z.typ === 'dokument' ? 'dokument' as const : 'mail' as const;
    /* KI-first (Owner-Freigabe 17.12.2026 15:43, Punkt 0/2): Netz-Treffer ohne Vorgang und ohne Betreff-Merkmal sind
       sichtbar (bis dahin nur Dropbox-Stundenbericht, Q03/Q06/N07); ebenso unvollständig Gelesenes und Spam-Post,
       die die KI für relevant hält. */
    if (z.status === 'netz') {
      const d = z.rk === 'offen' ? Number(z.rd) : NaN;
      raus.push({ art: 'pruefung', typ, element: z.id, zeit, titel: String(z.titel ?? ''), wo: String(z.von ?? z.quelle ?? ''), grund: grund || 'Netz-Treffer',
        ...(d === 1 || d === 2 || d === 3 ? { dringlichkeit: d as 1 | 2 | 3 } : {}) });
      continue;
    }
    /* Gesundheit (Punkt 3): lokal, nie an die KI — aber sichtbar, nur mit Metadaten. */
    if (z.vorfilter === 'Gesundheit') {
      raus.push({ art: 'gesundheit', typ, element: z.id, zeit, titel: String(z.titel ?? ''), wo: String(z.von ?? z.quelle ?? ''), grund: grund.replace(/^Vorfilter: /, '') || 'Gesundheit' });
      continue;
    }
    /* „Später“ abgelaufen: wieder in der Liste, auch wenn die Post älter ist als die übliche Anzeigedauer. */
    const wieder = z.oe?.art === 'spaeter';
    if (!wieder && jetzt.getTime() - Date.parse(zeit) > 7 * 86_400_000) continue;
    if (/^Eigene Ablage|^Eigenes Artefakt|Kopie/i.test(grund)) continue;
    /* Bewusst aussortiert, kein Durchrutschen: Fotos/Bildschirmfotos und Datentypen ohne Dokument (CSV, HTML) aus dem
       Vorfilter sowie alles, was der Owner selbst in einen „_Aussortiert“-Ordner gelegt hat. */
    if (/^Vorfilter: (Foto|Dateityp)/i.test(grund) || /\/_aussortiert/i.test(String(z.von ?? ''))) continue;
    if (z.typ === 'dokument') {
      raus.push({ art: 'dokument', typ: 'dokument', element: z.id, zeit, titel: String(z.titel ?? ''), wo: `${z.quelle ?? ''}${z.von ? ` ${z.von}` : ''}`.trim(), grund: grund || 'ohne Bewertung' });
    } else if (z.typ === 'mail' && MERKMAL.test(String(z.titel ?? ''))) {
      raus.push({ art: 'mail', typ: 'mail', element: z.id, zeit, titel: String(z.titel ?? ''), wo: String(z.von ?? z.quelle ?? ''), grund: grund || 'ohne Bewertung' });
    }
  }
  return raus;
}

/** Liste der letzten `tage` Tage, jüngste zuerst. */
export async function nichtZugeordnet(zustand: string, o: { jetzt?: Date; tage?: number } = {}): Promise<NichtZugeordnet[]> {
  const jetzt = o.jetzt ?? new Date();
  const seit = new Date(jetzt.getTime() - (o.tage ?? 7) * 86_400_000).toISOString();
  const seitPruef = new Date(jetzt.getTime() - Math.max(o.tage ?? 7, PRUEF_TAGE) * 86_400_000).toISOString();
  const { rows } = await query<Zeile>(
    `SELECT id, daten->>'typ' AS typ, daten->>'quelle' AS quelle, daten->>'datum' AS datum, daten->>'titel' AS titel,
            daten->>'von' AS von, daten->>'status' AS status, daten->>'begruendung' AS begruendung, daten->>'vorfilter' AS vorfilter,
            daten->'ownerEntscheidung' AS oe, daten->'rueckstand'->>'kategorie' AS rk, daten->'rueckstand'->>'dringlichkeit' AS rd
       FROM sek_elemente
      WHERE coalesce(vorgang, '') = '' AND coalesce(daten->>'vorgang', '') = ''
        AND coalesce(daten->>'richtung', '') <> 'gesendet'
        AND (daten->>'datum' >= $1
             /* Nachprüfung bei der KI-first-Umschaltung (17.12.2026): bis zu 90 Tage alte Eingänge bleiben sichtbar, bis erledigt. */
             OR (daten ? 'kiFirstNachpruefung' AND daten->>'status' = 'netz')
             /* Rückstand-KI (19.12.2026): echt offen/unklar Eingeordnetes bleibt sichtbar, bis erledigt. */
             OR (daten ? 'rueckstand' AND daten->>'status' = 'netz')
             /* Stichprobe (21.12.2026): vom Owner „Doch wichtig“ zurückgeholt — sichtbar, bis entschieden. */
             OR (daten ? 'stichprobeOwner' AND daten->>'status' = 'netz')
             /* Owner-Knopf „Später“: nach dem Datum wieder sichtbar, gleich wie alt (aktive filtert auswahl). */
             OR daten->'ownerEntscheidung'->>'art' = 'spaeter')`, [seitPruef]);
  const liste = auswahl(rows, jetzt);
  /* Gesendete Owner-Mails ohne Vorgang (gesendet.ts führt die Liste; inzwischen zugeordnete fallen heraus). */
  const eigene = ladeOffeneEigene(zustand).filter((m) => m.zeit >= seit && jetzt.getTime() - Date.parse(m.zeit) >= 3_600_000);
  if (eigene.length) {
    /* Zugeordnet oder vom Owner entschieden (unwichtig, persönlich, später bis Datum; Knöpfe seit 19.12.2026) → nicht mehr in der Liste. */
    const { rows: zu } = await query<{ id: string; zugeordnet: boolean; oe: OwnerEntscheidung | null }>(
      `SELECT id, coalesce(vorgang, daten->>'vorgang', '') <> '' AS zugeordnet, daten->'ownerEntscheidung' AS oe FROM sek_elemente WHERE id = ANY($1::text[])`,
      [eigene.map((m) => m.element)]);
    const heute = jetzt.toISOString().slice(0, 10);
    const hat = new Set(zu.filter((r) => r.zugeordnet || entscheidungAktiv(r.oe, heute)).map((r) => r.id));
    /* Persönliche Korrespondenz (Owner 19.12.2026, „Greetings“ an Elvis): Antworten nur an Freunde/Familie sind kein Vorgang. */
    const persoenlich = persoenlicheMuster(zustand);
    for (const m of eigene) if (!hat.has(m.element) && !nurPersoenlich(m.an, persoenlich)) liste.push({ art: 'gesendet', element: m.element, zeit: m.zeit, titel: m.betreff, wo: `${m.postfach} an ${m.an.join(', ')}`, grund: 'gesendete Mail ohne erkennbaren Vorgang (kein Verlauf, kein Entwurf, keine Nummer)' });
  }
  /* Echt offene Fälle (Rückstand-KI) nach Dringlichkeit vorn, danach wie bisher jüngste zuerst. */
  return liste.sort((a, b) => (a.dringlichkeit ?? 9) - (b.dringlichkeit ?? 9) || b.zeit.localeCompare(a.zeit));
}

/** Absendermuster der persönlichen Kontakte (relevanz.json neben dem Sekretariat-Zustand, `persoenlich: true`). */
export function persoenlicheMuster(zustand: string): RegExp[] {
  const { regeln } = ladeRegeln(path.join(zustand, '..', 'mail-register', 'relevanz.json'));
  return regeln.kontakte.filter((k) => k.persoenlich === true).map((k) => new RegExp(k.absender, 'i'));
}

/** Gehen alle Empfänger an persönliche Kontakte? (leer = nein: dann bleibt die Mail sichtbar) */
export function nurPersoenlich(an: string[], muster: RegExp[]): boolean {
  const adressen = an.map((a) => String(/<([^>]+)>/.exec(a)?.[1] ?? a).trim().toLowerCase()).filter(Boolean);
  return muster.length > 0 && adressen.length > 0 && adressen.every((a) => muster.some((m) => m.test(a)));
}

/** Eine Zeile für Briefing und Stundenlauf: „n nicht zugeordnet (x gesendet, y Dateien, z Mails)“ oder leer. */
export function nichtZugeordnetZeile(l: NichtZugeordnet[]): string {
  if (!l.length) return '';
  const n = (a: NichtZugeordnet['art']) => l.filter((x) => x.art === a).length;
  const teile = [n('pruefung') && `${n('pruefung')} zu prüfen`, n('gesundheit') && `${n('gesundheit')} Privat/Gesundheit`, n('gesendet') && `${n('gesendet')} gesendete Mail${n('gesendet') === 1 ? '' : 's'}`, n('dokument') && `${n('dokument')} Datei${n('dokument') === 1 ? '' : 'en'}`, n('mail') && `${n('mail')} Mail${n('mail') === 1 ? '' : 's'} mit Rechnung/Vertrag`].filter(Boolean);
  return `${l.length} nicht zugeordnet (${teile.join(', ')})`;
}
