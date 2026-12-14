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
 *   - Erledigte oder ruhende Vorgänge ändern ihren Status nicht.
 *
 * ERWEITERT (Owner 08.12.2026, Vorgang Privat-Datenrettung-Ontrack): Der Owner sendete einen
 * cc-Entwurf aus Yahoo; der Vorgang stand weiter rot mit „Ergebnis prüfen“. Ursache: nur die
 * M365-Postfächer wurden gelesen, und freigegebene Vorgänge blieben unverändert. Jetzt:
 *   - Auch die Gesendet-Ordner der IMAP-Postfächer (Yahoo, Gmail, GMX Eltern) — dort ohne
 *     conversationId, das Gespräch kommt aus In-Reply-To/References (`gespraech` direkt).
 *   - Freigegebene Vorgänge (cc-Ergebnis liegt zur Prüfung) gehen bei einer Antwort an die
 *     Gegenseite ebenfalls auf `wartet`; der zu prüfende Schritt wird erledigt (Verlauf).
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
  /** IMAP-Mail ohne Verweis auf eine andere Mail (Yahoo entfernt In-Reply-To, References zeigt nur auf sich selbst). */
  ohneVerlauf?: boolean;
}

export interface Zuordnung { vorgang: string; element: string; wartet: boolean; zeit: string; an: string[]; postfach: string }

const norm = (id: string) => String(id || '').trim().toLowerCase();
/** Terminantworten aus dem Kalender: keine Mail im Sinne des Vorgangs — nicht übernehmen. */
const TERMINANTWORT = /^\s*(angenommen|abgelehnt|mit vorbehalt|vorläufig|accepted|declined|tentative)\s*:/i;
/** Weiterleitungen: in die Akte, aber keine Antwort an die Gegenseite. */
const WEITERLEITUNG = /^\s*(wg|fw|fwd)\s*:/i;
/** Eigene und Allerwelts-Domains zählen nicht als „Firma der Gegenseite“. */
const OHNE_DOMAIN = /^(bikolino\.com|gmail\.com|googlemail\.com|yahoo\.[a-z.]+|gmx\.[a-z.]+|web\.de|t-online\.de|outlook\.[a-z.]+|hotmail\.[a-z.]+|icloud\.com|me\.com|proton(mail)?\.[a-z]+|pm\.me)$/i;
const domain = (a: string) => a.slice(a.lastIndexOf('@') + 1).toLowerCase();

/**
 * Echte Antwort an die Gegenseite (Owner 03.12.2026, nach Probelauf): keine Weiterleitung, und
 * mindestens ein Empfänger ist Absender eingegangener Post des Vorgangs oder gehört zu derselben
 * Firmen-Domain. Interne Mails (Mitarbeiter) und Weiterleitungen an private Adressen zählen nicht.
 */
export function antwortetGegenseite(m: Pick<EigeneMail, 'betreff' | 'an'>, eingangVon: string[]): boolean {
  if (WEITERLEITUNG.test(m.betreff)) return false;
  const adressen = new Set(eingangVon.map((a) => a.toLowerCase()));
  const domains = new Set([...adressen].map(domain).filter((d) => d && !OHNE_DOMAIN.test(d)));
  return m.an.some((a) => adressen.has(a.toLowerCase()) || domains.has(domain(a)));
}

/** Ein cc-Entwurf, dessen Ergebnis noch geprüft wird (Schritt `pruefen`): Betreff aus dem Report-Kopf. */
export interface OffenerEntwurf { vorgang: string; betreff: string }
const betreffNorm = (b: string) => String(b || '').replace(/\s+/g, ' ').trim().toLowerCase();
/** Betreff ohne führende Antwort-/Weiterleitungs-Präfixe: „Re: AW: case 2985: AW: App-Zugang“ → „case 2985: aw: app-zugang“. */
export function betreffKern(b: string): string {
  let t = betreffNorm(b);
  for (let alt = ''; alt !== t;) { alt = t; t = t.replace(/^(re|aw|antw|wg|fw|fwd)\s*:\s*/i, ''); }
  return t;
}
const OFFENE_STATUS = new Set(['offen', 'wartet', 'freigegeben']);

/**
 * Reine Zuordnung im Speicherstand; ändert `s` und liefert, was geschah.
 * Zweiter Weg (Owner 08.12.2026, Ontrack): Yahoo entfernt beim Senden eines Entwurfs In-Reply-To —
 * dann zählt der EXAKTE Betreff eines offenen cc-Entwurfs desselben Vorgangs (kein Ähnlichkeitsraten),
 * und die Mail muss an die Gegenseite gehen.
 */
export function ordneEigeneZu(s: Stand, mails: EigeneMail[], zeit: string, entwuerfe: OffenerEntwurf[] = []): Zuordnung[] {
  const vorgangPerId = new Map<string, string>();
  for (const e of Object.values(s.elemente) as ElementStand[]) {
    if (!e?.vorgang) continue;
    if (e.messageId) vorgangPerId.set(norm(e.messageId), e.vorgang);
    for (const t of e.threadIds ?? []) if (!vorgangPerId.has(norm(t))) vorgangPerId.set(norm(t), e.vorgang);
  }
  const raus: Zuordnung[] = [];
  for (const m of [...mails].sort((a, b) => a.zeit.localeCompare(b.zeit))) {
    const kennung = kurzId(m.mailId);
    /* Dieselbe Mail kann schon als Kopie eingegangen sein (z. B. Bcc an data@) und liegt dann als
       „eigene Mail“ ohne Vorgang abgelegt — die wird übernommen, nicht übersprungen. */
    const vorhanden = s.elemente[kennung] as ElementStand | undefined;
    if (vorhanden && (vorhanden.vorgang || vorhanden.richtung)) continue;
    if (TERMINANTWORT.test(m.betreff)) continue;
    let treffer = [m.mailId, ...m.gespraech].map(norm).map((id) => vorgangPerId.get(id)).find(Boolean);
    if (!treffer) {
      const kandidaten = [...new Set(entwuerfe.filter((e) => betreffNorm(e.betreff) === betreffNorm(m.betreff)).map((e) => e.vorgang))];
      const kv = kandidaten.length === 1 ? s.vorgaenge.find((x) => x.kennung === kandidaten[0]) : undefined;
      const von = kv ? kv.elemente.map((k) => s.elemente[k] as ElementStand | undefined).filter((e): e is ElementStand => !!e && e.typ === 'mail' && e.richtung !== 'gesendet').map((e) => e.von) : [];
      if (kv && antwortetGegenseite(m, von)) treffer = kv.kennung;
    }
    /* Dritter Weg (Owner 14.12.2026, ads-tec case 2985): eigene Yahoo-Antwort ohne Verlauf und ohne cc-Entwurf.
       Zugeordnet wird nur, wenn der Betreff ohne Re/AW-Präfixe gleich dem einer eingegangenen Mail ist UND ein
       Empfänger genau deren Absender ist UND das genau einen offenen Vorgang trifft. Mails mit Verlauf (M365,
       IMAP mit In-Reply-To) gehen diesen Weg nie: Passt ihr Verlauf zu keinem Vorgang, gehören sie woandershin. */
    if (!treffer && m.ohneVerlauf && !WEITERLEITUNG.test(m.betreff)) {
      const kern = betreffKern(m.betreff);
      const an = new Set(m.an.map((a) => a.toLowerCase()));
      const kandidaten = new Set<string>();
      if (kern) {
        for (const e of Object.values(s.elemente) as ElementStand[]) {
          if (!e?.vorgang || e.typ !== 'mail' || e.richtung === 'gesendet') continue;
          if (!an.has(String(e.von ?? '').toLowerCase()) || betreffKern(e.titel) !== kern) continue;
          const kv = s.vorgaenge.find((x) => x.kennung === e.vorgang);
          if (kv && OFFENE_STATUS.has(kv.status)) kandidaten.add(kv.kennung);
        }
      }
      if (kandidaten.size === 1) treffer = [...kandidaten][0];
    }
    const v = treffer ? s.vorgaenge.find((x) => x.kennung === treffer) : undefined;
    if (!v) continue;
    const el: ElementStand = {
      ...(vorhanden ?? {}),
      kennung, typ: 'mail', quelle: vorhanden?.quelle ?? 'm365', datum: m.zeit, titel: m.betreff, von: m.postfach,
      messageId: m.mailId, threadIds: m.gespraech, status: 'abgelegt', kette: { abgelegt: zeit }, netz: [],
      vorgang: v.kennung, richtung: 'gesendet',
      begruendung: `Eigene Mail aus ${m.postfach} an ${m.an.join(', ') || '—'} — über den Mailverlauf zugeordnet`,
      beleg: m.mailId,
    };
    s.elemente[kennung] = el;
    if (!v.elemente.includes(kennung)) v.elemente.push(kennung);
    vorgangPerId.set(norm(m.mailId), v.kennung);
    const eingang = v.elemente.map((k) => s.elemente[k] as ElementStand | undefined).filter((e): e is ElementStand => !!e && e.richtung !== 'gesendet');
    const letzteEingang = eingang.map((e) => e.datum).sort().slice(-1)[0] ?? '';
    const wartet = (v.status === 'offen' || v.status === 'wartet' || v.status === 'freigegeben') && m.zeit >= letzteEingang
      && antwortetGegenseite(m, eingang.filter((e) => e.typ === 'mail').map((e) => e.von));
    if (wartet) {
      const tag = new Date(m.zeit).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' });
      v.eigeneAntwort = { zeit: m.zeit, element: kennung, postfach: m.postfach, vorherSchritt: v.eigeneAntwort?.vorherSchritt ?? v.naechsterSchritt };
      v.status = 'wartet';
      v.wartetAuf = `Antwort auf Ihre Mail vom ${tag} an ${m.an.join(', ') || 'die Gegenseite'}`;
      /* Stufe 2 (Übergangstabelle): „wartet“ braucht einen Termin. Die Frist, wenn sie noch kommt, sonst 14 Tage nach
         der eigenen Mail, frühestens morgen. Geweckt wird durch die Antwort (lauf.ts, eigeneAntwort) oder den Termin. */
      v.warten = { worauf: v.wartetAuf, termin: antwortTermin(m.zeit, v.frist, zeit), seit: m.zeit, betrag: null, worte: [], quelle: 'owner' };
      v.naechsterSchritt = `Sie haben am ${tag} selbst geantwortet (${m.postfach}: „${m.betreff}“). Warten auf Antwort.`;
    }
    v.aktualisiert = zeit;
    raus.push({ vorgang: v.kennung, element: kennung, wartet, zeit: m.zeit, an: m.an, postfach: m.postfach });
  }
  return raus;
}

/** Termin für „wartet auf Antwort“: künftige Frist, sonst eigene Mail + 14 Tage; frühestens morgen. */
export function antwortTermin(mailZeit: string, frist: string | null | undefined, jetzt: string): string {
  const tag = (iso: string, plus: number) => new Date(Date.parse(iso.slice(0, 10) + 'T12:00:00Z') + plus * 86400_000).toISOString().slice(0, 10);
  const morgen = tag(jetzt, 1);
  const kandidat = frist && frist.slice(0, 10) >= morgen ? frist.slice(0, 10) : tag(mailZeit, 14);
  return kandidat < morgen ? morgen : kandidat;
}

/* ── Ablauf mit eingereichten Zugriffen (testbar ohne Netz) ──────────────── */

export interface EigeneAntwortenDeps {
  zustand: string;
  postfaecher: string[];
  /** Gesendete Mails eines Postfachs seit `seitIso` (ohne `gespraech`), mit Gesprächskennung. */
  holeGesendet: (postfach: string, seitIso: string) => Promise<Array<Omit<EigeneMail, 'gespraech'> & { konversation: string | null; gespraech?: string[] }>>;
  /** Internet-Message-IDs aller Mails eines Gesprächs im Postfach. */
  holeGespraech: (postfach: string, konversation: string) => Promise<string[]>;
  /** Offene cc-Entwürfe (Schritt `pruefen`) für die Zuordnung über den exakten Betreff. */
  offeneEntwuerfe?: () => Promise<OffenerEntwurf[]>;
  /** Nur bei Datenbank-Speicher: Freigaben erlöschen lassen, Verlauf schreiben. */
  query?: (sql: string, p?: unknown[]) => Promise<{ rows: any[] }>;
  jetzt?: Date;
  tage?: number;
  log?: (m: string) => void;
}

const GEPRUEFT_MAX = 5000;
const berlin = (iso: string) => new Date(iso).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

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
      const da = s.elemente[k] as ElementStand | undefined;
      if (schon.has(k) || da?.vorgang || da?.richtung) continue;
      /* IMAP liefert das Gespräch selbst (In-Reply-To/References), Graph über die conversationId. */
      const eigen = norm(m.mailId);
      const ohneVerlauf = m.gespraech !== undefined && m.gespraech.every((id) => norm(id).replace('.ref@', '@') === eigen);
      const gespraech = (m.gespraech ?? (m.konversation ? await d.holeGespraech(p, m.konversation) : []))
        .filter((id) => norm(id) !== norm(m.mailId));
      neu.push({ postfach: m.postfach, id: m.id, mailId: m.mailId, betreff: m.betreff, an: m.an, zeit: m.zeit, gespraech, ohneVerlauf });
      geprueft.push(k);
      schon.add(k);
    }
  }
  const zugeordnet = ordneEigeneZu(s, neu, zeit, d.offeneEntwuerfe ? await d.offeneEntwuerfe() : []);
  if (zugeordnet.length) {
    await sichereStand(d.zustand, s, { akteur: 'stundenlauf', quelle: 'gesendet' });
    if (d.query && (await aktiverSpeicher()) === 'db') {
      for (const z of zugeordnet.filter((x) => x.wartet)) {
        const v = s.vorgaenge.find((x) => x.kennung === z.vorgang) as Vorgang;
        const erl = await d.query(`UPDATE sek_schritte SET status = 'erloschen', updated_at = now()
                                     WHERE vorgang = $1 AND art = 'freigabe' AND status = 'offen' RETURNING id`, [z.vorgang]);
        /* Ein cc-Ergebnis „Entwurf prüfen und senden“ ist mit dem Versand erledigt. */
        /* Umbau Stufe 3: auch die Owner-Aufgabe „Entwurf senden“ (rueckmeldung.ts) ist mit dem Versand erledigt. */
        const geprueft = await d.query(`UPDATE sek_schritte SET status = 'erledigt', updated_at = now()
                                     WHERE vorgang = $1 AND (status = 'pruefen' OR (art = 'aufgabe' AND status = 'offen' AND inhalt->>'typ' = 'senden')) RETURNING id`, [z.vorgang]);
        await d.query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,'statuswechsel','system','stundenlauf',$2,$3::jsonb,$4)`,
          [z.vorgang, `Eigene Mail erkannt (${z.postfach}, ${berlin(z.zeit)} Berlin) — ${v.wartetAuf}`
            + (erl.rows.length ? '; offene Freigabe erloschen' : '') + (geprueft.rows.length ? '; Ergebnis mit dem Versand erledigt' : ''),
          JSON.stringify({ element: z.element, erloschen: erl.rows.map((r) => r.id), erledigt: geprueft.rows.map((r) => r.id) }), zeit]);
      }
    }
  }
  fs.writeFileSync(merkerDatei, JSON.stringify(geprueft.slice(-GEPRUEFT_MAX)));
  for (const z of zugeordnet) d.log?.(`[sekretariat] eigene Mail ${z.element} → ${z.vorgang}${z.wartet ? ' (wartet auf Gegenseite)' : ''}`);
  return { geprueft: neu.length, zugeordnet };
}
