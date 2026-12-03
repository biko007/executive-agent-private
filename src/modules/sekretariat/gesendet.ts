/**
 * sekretariat/gesendet — eigene Antworten aus „Gesendete Elemente“ den Vorgängen zuordnen.
 *
 * ANLASS (Owner 03.12.2026, Vorgang Privat-VIP-DFB-Pokalfinale2027-Berlin): Der Owner
 * hatte die Rechnungsadresse direkt aus dem Postfach gemailt; der Vorgang stand trotzdem
 * weiter mit „Antwort freigeben“ in „Für Sie“. Gesendete Mails dienten bis dahin nur der
 * Antworterkennung, nie dem Vorgang.
 *
 * REGELN (Owner-Freigabe 03.12.2026):
 *   - Gelesen werden die Gesendeten Elemente von juergen.bickel@ und hans.dampf@ (nur lesend).
 *   - Zuordnung NUR über den Mailverlauf, nie über Betreff oder KI: Die gesendete Mail
 *     steht in den Thread-Kopfzeilen einer Mail des Vorgangs, oder eine Mail desselben
 *     Gesprächs (Graph conversationId) ist Element eines Vorgangs. Kein Treffer → nichts.
 *   - Die Mail wird Element des Vorgangs (`richtung: 'gesendet'`, keine KI-Bewertung).
 *   - Ist sie jünger als die letzte eingegangene Post des Vorgangs und steht er auf
 *     offen/wartet, wartet er danach auf die Gegenseite: Status `wartet`, `eigeneAntwort`
 *     gesetzt, offene Freigabe erlischt (Ereignis im Verlauf). Neue relevante Post der
 *     Gegenseite öffnet ihn wieder (lauf.ts).
 *   - Erledigte, ruhende oder freigegebene Vorgänge ändern ihren Status nicht.
 */
import fs from 'node:fs';
import path from 'node:path';
import { kurzId } from '../mail-register/relevanz.js';
import { ladeStand, sichereStand, aktiverSpeicher, type Stand } from './speicher.js';
import type { ElementStand, Vorgang } from './lauf.js';

export interface EigeneMail {
  postfach: string;
  /** Graph-ID */
  id: string;
  /** Internet-Message-ID */
  mailId: string;
  betreff: string;
  an: string[];
  /** ISO, Versandzeit */
  zeit: string;
  /** Internet-Message-IDs der übrigen Mails desselben Gesprächs */
  gespraech: string[];
}

export interface Zuordnung { vorgang: string; element: string; wartet: boolean; zeit: string; an: string[]; postfach: string }

const norm = (id: string) => String(id || '').trim().toLowerCase();

/** Reine Zuordnung im Speicherstand; ändert `s` und liefert, was geschah. */
export function ordneEigeneZu(s: Stand, mails: EigeneMail[], zeit: string): Zuordnung[] {
  const vorgangPerId = new Map<string, string>();
  for (const e of Object.values(s.elemente) as ElementStand[]) {
    if (!e?.vorgang) continue;
    if (e.messageId) vorgangPerId.set(norm(e.messageId), e.vorgang);
    for (const t of e.threadIds ?? []) if (!vorgangPerId.has(norm(t))) vorgangPerId.set(norm(t), e.vorgang);
  }
  const raus: Zuordnung[] = [];
  for (const m of [...mails].sort((a, b) => a.zeit.localeCompare(b.zeit))) {
    const kennung = kurzId(m.mailId);
    if (s.elemente[kennung]) continue;
    const treffer = [m.mailId, ...m.gespraech].map(norm).map((id) => vorgangPerId.get(id)).find(Boolean);
    const v = treffer ? s.vorgaenge.find((x) => x.kennung === treffer) : undefined;
    if (!v) continue;
    const el: ElementStand = {
      kennung, typ: 'mail', quelle: 'm365', datum: m.zeit, titel: m.betreff, von: m.postfach,
      messageId: m.mailId, threadIds: m.gespraech, status: 'abgelegt', kette: { abgelegt: zeit }, netz: [],
      vorgang: v.kennung, richtung: 'gesendet',
      begruendung: `Eigene Mail aus ${m.postfach} an ${m.an.join(', ') || '—'} — über den Mailverlauf zugeordnet`,
      beleg: m.mailId,
    };
    s.elemente[kennung] = el;
    if (!v.elemente.includes(kennung)) v.elemente.push(kennung);
    vorgangPerId.set(norm(m.mailId), v.kennung);
    const letzteEingang = v.elemente.map((k) => s.elemente[k] as ElementStand | undefined)
      .filter((e) => e && e.richtung !== 'gesendet').map((e) => e!.datum).sort().slice(-1)[0] ?? '';
    const wartet = (v.status === 'offen' || v.status === 'wartet') && m.zeit >= letzteEingang;
    if (wartet) {
      const tag = new Date(m.zeit).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' });
      v.eigeneAntwort = { zeit: m.zeit, element: kennung, postfach: m.postfach, vorherSchritt: v.eigeneAntwort?.vorherSchritt ?? v.naechsterSchritt };
      v.status = 'wartet';
      v.wartetAuf = `Antwort auf Ihre Mail vom ${tag} an ${m.an.join(', ') || 'die Gegenseite'}`;
      v.naechsterSchritt = `Sie haben am ${tag} selbst geantwortet (${m.postfach}: „${m.betreff}“). Warten auf Antwort.`;
    }
    v.aktualisiert = zeit;
    raus.push({ vorgang: v.kennung, element: kennung, wartet, zeit: m.zeit, an: m.an, postfach: m.postfach });
  }
  return raus;
}

/* ── Ablauf mit eingereichten Zugriffen (testbar ohne Netz) ──────────────── */

export interface EigeneAntwortenDeps {
  zustand: string;
  postfaecher: string[];
  /** Gesendete Mails eines Postfachs seit `seitIso` (ohne `gespraech`), mit Gesprächskennung. */
  holeGesendet: (postfach: string, seitIso: string) => Promise<Array<Omit<EigeneMail, 'gespraech'> & { konversation: string | null }>>;
  /** Internet-Message-IDs aller Mails eines Gesprächs im Postfach. */
  holeGespraech: (postfach: string, konversation: string) => Promise<string[]>;
  /** Nur bei Datenbank-Speicher: Freigaben erlöschen lassen, Verlauf schreiben. */
  query?: (sql: string, p?: unknown[]) => Promise<{ rows: any[] }>;
  jetzt?: Date;
  tage?: number;
  log?: (m: string) => void;
}

const GEPRUEFT_MAX = 5000;

export async function eigeneAntworten(d: EigeneAntwortenDeps): Promise<{ geprueft: number; zugeordnet: Zuordnung[] }> {
  const jetzt = d.jetzt ?? new Date();
  const zeit = jetzt.toISOString();
  const seit = new Date(jetzt.getTime() - (d.tage ?? 30) * 86_400_000).toISOString();
  const merkerDatei = path.join(d.zustand, 'gesendet-geprueft.json');
  let geprueft: string[] = [];
  try { geprueft = JSON.parse(fs.readFileSync(merkerDatei, 'utf-8')); } catch { /* erster Lauf */ }
  const schon = new Set(geprueft);
  const s = await ladeStand(d.zustand);
  const neu: EigeneMail[] = [];
  for (const p of d.postfaecher) {
    for (const m of await d.holeGesendet(p, seit)) {
      const k = kurzId(m.mailId);
      if (schon.has(k) || s.elemente[k]) continue;
      const gespraech = m.konversation ? (await d.holeGespraech(p, m.konversation)).filter((id) => norm(id) !== norm(m.mailId)) : [];
      neu.push({ postfach: m.postfach, id: m.id, mailId: m.mailId, betreff: m.betreff, an: m.an, zeit: m.zeit, gespraech });
      geprueft.push(k);
      schon.add(k);
    }
  }
  const zugeordnet = ordneEigeneZu(s, neu, zeit);
  if (zugeordnet.length) {
    await sichereStand(d.zustand, s);
    if (d.query && (await aktiverSpeicher()) === 'db') {
      for (const z of zugeordnet.filter((x) => x.wartet)) {
        const v = s.vorgaenge.find((x) => x.kennung === z.vorgang) as Vorgang;
        const erl = await d.query(`UPDATE sek_schritte SET status = 'erloschen', updated_at = now()
                                     WHERE vorgang = $1 AND art = 'freigabe' AND status = 'offen' RETURNING id`, [z.vorgang]);
        await d.query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,'statuswechsel','system','stundenlauf',$2,$3::jsonb,$4)`,
          [z.vorgang, `Eigene Mail erkannt (${z.postfach}, ${z.zeit.slice(0, 16).replace('T', ' ')} UTC) — ${v.wartetAuf}`
            + (erl.rows.length ? '; offene Freigabe erloschen' : ''), JSON.stringify({ element: z.element, erloschen: erl.rows.map((r) => r.id) }), zeit]);
      }
    }
  }
  fs.writeFileSync(merkerDatei, JSON.stringify(geprueft.slice(-GEPRUEFT_MAX)));
  for (const z of zugeordnet) d.log?.(`[sekretariat] eigene Mail ${z.element} → ${z.vorgang}${z.wartet ? ' (wartet auf Gegenseite)' : ''}`);
  return { geprueft: neu.length, zugeordnet };
}
