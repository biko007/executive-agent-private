/**
 * absender/entwurf — einen Mailentwurf mit Absender A/B anlegen (Graph, nur Entwurf).
 *
 * Owner-Freigabe 28.11.2026, 22:45. Probephase: NUR Entwurf, kein Versand.
 * Diese Datei ruft ausschließlich `POST /users/{postfach}/messages` (neuer
 * Entwurf) bzw. `…/messages/{id}/createReply` (Antwortentwurf) auf. Ein
 * `/send` oder `sendMail` kommt hier nicht vor — ein Test prüft das statisch.
 *
 *   A  Entwurf im Owner-Postfach, ohne Signatur B.
 *   B  Entwurf im Postfach von Hans Dampf (HANS_DAMPF_POSTFACH), Signatur B,
 *      Owner in BCC. Fehlt das Postfach: Owner-Postfach, Kennzeichnung
 *      „B (Postfach fehlt)", Signatur B schon dabei, kein BCC an sich selbst.
 *
 * Jeder Entwurf bekommt die Outlook-Kategorie „Absender A|B|B (Postfach fehlt)",
 * damit die Kennzeichnung auch in Outlook sichtbar ist.
 */

import { entwurfZiel, absenderZeile, HANS_DAMPF_ANZEIGE, type Absender, type EntwurfZiel } from './index.js';

export interface EntwurfAuftrag {
  absender: Absender;
  an: string[];
  cc?: string[];
  betreff: string;
  /** Klartext; Absätze durch Leerzeilen. */
  text: string;
  /** Graph-ID einer Mail im Owner-Postfach, auf die geantwortet wird (nur A oder „B (Postfach fehlt)"). */
  antwortAuf?: string;
}

export interface EntwurfErgebnis {
  ziel: EntwurfZiel;
  zeile: string;
  /** Graph-ID des Entwurfs; leer in der Probe. */
  id: string;
  nachricht: Record<string, unknown>;
}

export type GraphPost = (url: string, body: unknown) => Promise<any>;

const GRAPH = 'https://graph.microsoft.com/v1.0';
const ADRESSE = /^[^@\s<>]+@[^@\s<>]+\.[a-z]{2,}$/i;

const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Klartext + Signatur als HTML (Absätze, Zeilenumbrüche). */
export function entwurfHtml(text: string, signatur: readonly string[] | null): string {
  const absaetze = text.trim().split(/\n\s*\n/).map((a) => `<p>${esc(a).replace(/\n/g, '<br>')}</p>`);
  if (signatur?.length) absaetze.push(`<p style="color:#555;font-size:90%">-- <br>${signatur.map(esc).join('<br>')}</p>`);
  return absaetze.join('\n');
}

/** Graph-Nachricht ohne Versand-Felder. */
export function baueNachricht(a: EntwurfAuftrag, ziel: EntwurfZiel): Record<string, unknown> {
  const empf = (l: string[] = []) => l.map((address) => ({ emailAddress: { address } }));
  const n: Record<string, unknown> = {
    subject: a.betreff,
    body: { contentType: 'HTML', content: entwurfHtml(a.text, ziel.signatur) },
    toRecipients: empf(a.an),
    ccRecipients: empf(a.cc),
    bccRecipients: empf(ziel.bcc),
    categories: [`Absender ${ziel.kennzeichnung}`],
  };
  if (ziel.kennzeichnung === 'B') n.from = { emailAddress: { address: ziel.postfach, name: HANS_DAMPF_ANZEIGE } };
  return n;
}

export function pruefeAuftrag(a: EntwurfAuftrag, ziel: EntwurfZiel): string[] {
  const f: string[] = [];
  if (a.absender !== 'A' && a.absender !== 'B') f.push('absender muss A oder B sein');
  if (!a.an.length) f.push('mindestens ein Empfänger (an)');
  for (const x of [...a.an, ...(a.cc ?? [])]) if (!ADRESSE.test(x)) f.push(`keine gültige Adresse: ${x}`);
  if (!a.betreff.trim()) f.push('betreff fehlt');
  if (!a.text.trim()) f.push('text fehlt');
  if (a.antwortAuf && ziel.kennzeichnung === 'B') f.push('Antwort im Strang nur aus dem Owner-Postfach — für B im Hans-Dampf-Postfach einen neuen Entwurf anlegen');
  return f;
}

/** Entwurf anlegen (oder in der Probe nur bauen). Sendet nie. */
export async function legeEntwurfAn(a: EntwurfAuftrag, o: { hansDampf: string | null; post?: GraphPost; probe?: boolean }): Promise<EntwurfErgebnis> {
  const ziel = entwurfZiel(a.absender, o.hansDampf);
  const fehler = pruefeAuftrag(a, ziel);
  if (fehler.length) throw new Error(`Entwurf ungültig: ${fehler.join('; ')}`);
  const nachricht = baueNachricht(a, ziel);
  const zeile = absenderZeile(ziel.kennzeichnung);
  if (o.probe || !o.post) return { ziel, zeile, id: '', nachricht };
  const pf = encodeURIComponent(ziel.postfach);
  const r = a.antwortAuf
    ? await o.post(`${GRAPH}/users/${pf}/messages/${encodeURIComponent(a.antwortAuf)}/createReply`, { message: nachricht })
    : await o.post(`${GRAPH}/users/${pf}/messages`, nachricht);
  const id = String(r?.id ?? '');
  if (!id) throw new Error('Graph lieferte keine Entwurfs-ID');
  if (r?.isDraft === false) throw new Error('Graph meldet keinen Entwurf — bitte prüfen');
  return { ziel, zeile, id, nachricht };
}
