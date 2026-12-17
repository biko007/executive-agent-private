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
import { query } from '../../shared/db/index.js';
import { ladeOffeneEigene } from './gesendet.js';

export interface NichtZugeordnet {
  art: 'gesendet' | 'dokument' | 'mail';
  element: string;
  zeit: string;
  titel: string;
  /** Postfach bzw. Ablageort bzw. Absender */
  wo: string;
  /** warum es keinen Vorgang hat (Begründung der Bewertung, Vorfilter) */
  grund: string;
}

/** Rechnungs-/Vertragsmerkmale im Titel einer Mail oder eines Dokuments. */
export const MERKMAL = /\b(rechnung\w*|invoice|beleg\w*|quittung|gutschrift|vertrag\w*|kündigung\w*|kuendigung\w*|bescheid\w*|mahnung\w*|zahlungserinnerung|abrechnung\w*|widerruf\w*|auftragsbest\w*)\b/i;
/** Erst nach dieser Zeit gilt ein Element als „liegt ohne Vorgang“ (der Stundenlauf braucht einen Durchgang). */
const KARENZ_MS = 2 * 3_600_000;

type Zeile = { id: string; typ: string | null; quelle: string | null; datum: string | null; titel: string | null; von: string | null; status: string | null; begruendung: string | null };

/** Reine Auswahl (testbar): Elemente ohne Vorgang, die nach den Regeln oben in die Liste gehören. */
export function auswahl(zeilen: Zeile[], jetzt: Date): NichtZugeordnet[] {
  const raus: NichtZugeordnet[] = [];
  for (const z of zeilen) {
    const zeit = String(z.datum ?? '');
    if (!zeit || jetzt.getTime() - Date.parse(zeit) < KARENZ_MS) continue;
    const grund = String(z.begruendung ?? '');
    if (/^Eigene Ablage|^Eigenes Artefakt|Kopie/i.test(grund)) continue;
    /* Bewusst aussortiert, kein Durchrutschen: Fotos/Bildschirmfotos und Datentypen ohne Dokument (CSV, HTML) aus dem
       Vorfilter sowie alles, was der Owner selbst in einen „_Aussortiert“-Ordner gelegt hat. */
    if (/^Vorfilter: (Foto|Dateityp)/i.test(grund) || /\/_aussortiert/i.test(String(z.von ?? ''))) continue;
    if (z.typ === 'dokument') {
      raus.push({ art: 'dokument', element: z.id, zeit, titel: String(z.titel ?? ''), wo: `${z.quelle ?? ''}${z.von ? ` ${z.von}` : ''}`.trim(), grund: grund || 'ohne Bewertung' });
    } else if (z.typ === 'mail' && MERKMAL.test(String(z.titel ?? ''))) {
      raus.push({ art: 'mail', element: z.id, zeit, titel: String(z.titel ?? ''), wo: String(z.von ?? z.quelle ?? ''), grund: grund || 'ohne Bewertung' });
    }
  }
  return raus;
}

/** Liste der letzten `tage` Tage, jüngste zuerst. */
export async function nichtZugeordnet(zustand: string, o: { jetzt?: Date; tage?: number } = {}): Promise<NichtZugeordnet[]> {
  const jetzt = o.jetzt ?? new Date();
  const seit = new Date(jetzt.getTime() - (o.tage ?? 7) * 86_400_000).toISOString();
  const { rows } = await query<Zeile>(
    `SELECT id, daten->>'typ' AS typ, daten->>'quelle' AS quelle, daten->>'datum' AS datum, daten->>'titel' AS titel,
            daten->>'von' AS von, daten->>'status' AS status, daten->>'begruendung' AS begruendung
       FROM sek_elemente
      WHERE coalesce(vorgang, '') = '' AND coalesce(daten->>'vorgang', '') = ''
        AND coalesce(daten->>'richtung', '') <> 'gesendet' AND daten->>'datum' >= $1`, [seit]);
  const liste = auswahl(rows, jetzt);
  /* Gesendete Owner-Mails ohne Vorgang (gesendet.ts führt die Liste; inzwischen zugeordnete fallen heraus). */
  const eigene = ladeOffeneEigene(zustand).filter((m) => m.zeit >= seit && jetzt.getTime() - Date.parse(m.zeit) >= 3_600_000);
  if (eigene.length) {
    const { rows: zu } = await query<{ id: string }>(`SELECT id FROM sek_elemente WHERE id = ANY($1::text[]) AND coalesce(vorgang, daten->>'vorgang', '') <> ''`, [eigene.map((m) => m.element)]);
    const hat = new Set(zu.map((r) => r.id));
    for (const m of eigene) if (!hat.has(m.element)) liste.push({ art: 'gesendet', element: m.element, zeit: m.zeit, titel: m.betreff, wo: `${m.postfach} an ${m.an.join(', ')}`, grund: 'gesendete Mail ohne erkennbaren Vorgang (kein Verlauf, kein Entwurf, keine Nummer)' });
  }
  return liste.sort((a, b) => b.zeit.localeCompare(a.zeit));
}

/** Eine Zeile für Briefing und Stundenlauf: „n nicht zugeordnet (x gesendet, y Dateien, z Mails)“ oder leer. */
export function nichtZugeordnetZeile(l: NichtZugeordnet[]): string {
  if (!l.length) return '';
  const n = (a: NichtZugeordnet['art']) => l.filter((x) => x.art === a).length;
  const teile = [n('gesendet') && `${n('gesendet')} gesendete Mail${n('gesendet') === 1 ? '' : 's'}`, n('dokument') && `${n('dokument')} Datei${n('dokument') === 1 ? '' : 'en'}`, n('mail') && `${n('mail')} Mail${n('mail') === 1 ? '' : 's'} mit Rechnung/Vertrag`].filter(Boolean);
  return `${l.length} nicht zugeordnet (${teile.join(', ')})`;
}
