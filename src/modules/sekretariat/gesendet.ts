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
 *   - Zuordnung zuerst über den Mailverlauf, nie über KI: Die gesendete Mail
 *     steht in den Thread-Kopfzeilen einer Mail des Vorgangs, oder eine Mail desselben
 *     Gesprächs (Graph conversationId) ist Element eines Vorgangs.
 *     Gelockert am 14.12.2026 (Owner): Trifft der Verlauf nichts, zählt der Betreff ohne
 *     Re/AW-Präfixe einer eingegangenen Mail, wenn deren Absender Empfänger ist und genau
 *     ein offener Vorgang passt (vorher nur für Yahoo ohne Verlauf). Sonst → nichts.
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
import { ladeStand, sichereStand, aktiverSpeicher, aendereVorgang, type Stand } from './speicher.js';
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
  /** Dateinamen der Anhänge ohne eingebettete Bilder (Owner 14.12.2026); fehlt, wenn die Quelle sie nicht liefert. */
  anhaenge?: string[];
  /** Textvorschau (Graph bodyPreview) — nur für die Erkennung „unterschriebener Vertrag anbei“. */
  text?: string;
}

/** Ein Dokument, das über den Anhang dieser Mail in deren Vorgang geholt wurde; `leer` = Quelle hat nichts mehr. */
export interface Nachzug { element: string; von: string; leer: boolean }
export interface Zuordnung { vorgang: string; element: string; wartet: boolean; zeit: string; an: string[]; postfach: string; nachgezogen?: Nachzug[] }

const norm = (id: string) => String(id || '').trim().toLowerCase();
/** Terminantworten aus dem Kalender: keine Mail im Sinne des Vorgangs — nicht übernehmen. */
const TERMINANTWORT = /^\s*(angenommen|abgelehnt|mit vorbehalt|vorläufig|accepted|declined|tentative)\s*:/i;
/** Weiterleitungen: in die Akte, aber keine Antwort an die Gegenseite. */
const WEITERLEITUNG = /^\s*(wg|fw|fwd)\s*:/i;
/** Eigene und Allerwelts-Domains zählen nicht als „Firma der Gegenseite“. */
const OHNE_DOMAIN = /^(bikolino\.com|gmail\.com|googlemail\.com|yahoo\.[a-z.]+|gmx\.[a-z.]+|web\.de|t-online\.de|outlook\.[a-z.]+|hotmail\.[a-z.]+|icloud\.com|me\.com|proton(mail)?\.[a-z]+|pm\.me)$/i;
const domain = (a: string) => a.slice(a.lastIndexOf('@') + 1).toLowerCase();
/** Fenster, in dem ein abgelegtes Dokument und ein Mailanhang als dieselbe Datei gelten. */
const ANHANG_FENSTER_MS = 48 * 3_600_000;
const dateiname = (n: string) => String(n || '').trim().toLowerCase();
/** „anbei der unterschriebene Vertrag“, „unterzeichnet zurück“, „signed contract“ … */
const UNTERSCHRIEBEN = /\b(unterschrieben\w*|unterzeichnet\w*|signiert\w*|gegengezeichnet\w*|signed)\b/i;

/**
 * Anhang-Regel (Owner 14.12.2026, N24-Stromliefervertrag): Der Owner scannt einen unterschriebenen Vertrag
 * nach /Scans und schickt dieselbe Datei als Anhang. Ein Dokument, dessen Dateiname genau einem Anhang einer
 * eigenen gesendeten Mail eines Vorgangs entspricht (±48 h), gehört zu diesem Vorgang. Mehrere Vorgänge → keiner.
 */
export function vorgangPerAnhang(
  e: { typ: string; titel: string; datum: string },
  elemente: Record<string, Pick<ElementStand, 'richtung' | 'anhaenge' | 'vorgang' | 'datum'> | undefined>,
): string | null {
  if (e.typ !== 'dokument') return null;
  const name = dateiname(e.titel);
  const t = Date.parse(e.datum);
  if (!name || !Number.isFinite(t)) return null;
  const treffer = new Set<string>();
  for (const x of Object.values(elemente)) {
    if (!x?.vorgang || x.richtung !== 'gesendet' || !x.anhaenge?.length) continue;
    if (Math.abs(Date.parse(x.datum) - t) > ANHANG_FENSTER_MS) continue;
    if (x.anhaenge.some((a) => dateiname(a) === name)) treffer.add(x.vorgang);
  }
  return treffer.size === 1 ? [...treffer][0] : null;
}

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
 * Kennungen aus einem Betreff (Owner 17.12.2026, Krusche: Widerruf „Widerruf Bestellung #122677524“ als neue Mail
 * ohne Verlauf, Betreff anders als jede eingegangene Mail). Bestell-, Rechnungs-, Kunden- und Vorgangsnummern:
 * mindestens 6 Zeichen mit mindestens 5 Ziffern, ohne reine Datumsangaben. Normalform wie nummern.ts.
 */
export function kennungenAus(text: string): string[] {
  const raus = new Set<string>();
  for (const m of String(text ?? '').matchAll(/[A-Za-z0-9][A-Za-z0-9\-/.]{4,}[A-Za-z0-9]/g)) {
    const n = m[0].toUpperCase().replace(/[^A-Z0-9]/g, '');
    const ziffern = (n.match(/\d/g) ?? []).length;
    if (n.length < 6 || ziffern < 5) continue;
    if (/^\d{8}$/.test(n) && /^(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/.test(n)) continue;   // 20261217
    if (/^\d{1,2}\d{1,2}(19|20)\d{2}$/.test(n) && n.length <= 8) continue;                               // 17122026
    raus.add(n);
  }
  return [...raus];
}
const normKennung = (t: string) => String(t ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Ein von Hans Dampf oder cc angelegter Entwurf (Register `sekretariat/entwuerfe-register.jsonl`, seit 17.12.2026). */
export interface RegistrierterEntwurf { zeit: string; postfach: string; betreff: string; an: string[]; mailId?: string | null; vorgang?: string | null }

/** Widerruf/Rücksendung (Owner 17.12.2026): Nach dem Versand wartet der Vorgang auf die Erstattung, nicht auf „eine Antwort“. */
export const WIDERRUF = /\b(widerruf\w*|widerrufe\w*|rücktritt|ruecktritt|retoure\w*|rücksendung\w*|ruecksendung\w*)\b/i;
/** Erstattung nach Widerruf: 14 Tage gesetzliche Frist (§ 357 BGB) plus Rücksendeweg und Buchungstage. */
export const WIDERRUF_TAGE = 21;

/**
 * Reine Zuordnung im Speicherstand; ändert `s` und liefert, was geschah.
 * Zweiter Weg (Owner 08.12.2026, Ontrack): Yahoo entfernt beim Senden eines Entwurfs In-Reply-To —
 * dann zählt der EXAKTE Betreff eines offenen cc-Entwurfs desselben Vorgangs (kein Ähnlichkeitsraten),
 * und die Mail muss an die Gegenseite gehen.
 */
export function ordneEigeneZu(s: Stand, mails: EigeneMail[], zeit: string, entwuerfe: OffenerEntwurf[] = [], register: RegistrierterEntwurf[] = []): Zuordnung[] {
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
    /* Entwurfsregister (Owner 17.12.2026): Ein von Hans Dampf/cc angelegter Entwurf mit Vorgang wird beim Versand über
       Message-ID oder exakten Betreff + gemeinsamen Empfänger sicher zugeordnet — ohne KI, ohne Ähnlichkeit. */
    if (!treffer) {
      const an = new Set(m.an.map((a) => a.toLowerCase()));
      const r = register.filter((x) => x.vorgang && ((x.mailId && norm(x.mailId) === norm(m.mailId))
        || (betreffNorm(x.betreff) === betreffNorm(m.betreff) && x.an.some((a) => an.has(a.toLowerCase())))));
      const vs = [...new Set(r.map((x) => x.vorgang as string))];
      if (vs.length === 1 && s.vorgaenge.some((x) => x.kennung === vs[0])) treffer = vs[0];
    }
    if (!treffer) {
      const kandidaten = [...new Set(entwuerfe.filter((e) => betreffNorm(e.betreff) === betreffNorm(m.betreff)).map((e) => e.vorgang))];
      const kv = kandidaten.length === 1 ? s.vorgaenge.find((x) => x.kennung === kandidaten[0]) : undefined;
      const von = kv ? kv.elemente.map((k) => s.elemente[k] as ElementStand | undefined).filter((e): e is ElementStand => !!e && e.typ === 'mail' && e.richtung !== 'gesendet').map((e) => e.von) : [];
      if (kv && antwortetGegenseite(m, von)) treffer = kv.kennung;
    }
    /* Dritter Weg (Owner 14.12.2026, ads-tec case 2985): eigene Yahoo-Antwort ohne Verlauf und ohne cc-Entwurf.
       Zugeordnet wird nur, wenn der Betreff ohne Re/AW-Präfixe gleich dem einer eingegangenen Mail ist UND ein
       Empfänger genau deren Absender ist UND das genau einen offenen Vorgang trifft.
       Gelockert (Owner 14.12.2026: „Freigabe Betreff-Weg M365 … kann aufgeweicht werden“): auch Mails MIT Verlauf
       (M365, IMAP mit In-Reply-To), wenn ihr Verlauf keinen Vorgang trifft — z. B. eine Antwort auf eine Mail, die
       nur in einem anderen Postfach lag. Die drei Bedingungen bleiben; ohne eindeutigen Treffer geschieht nichts. */
    if (!treffer && !WEITERLEITUNG.test(m.betreff)) {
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
    /* Vierter Weg (Owner 17.12.2026, Krusche): Eine Kennung aus dem Betreff (Bestell-/Rechnungs-/Kundennummer) steht in
       genau einem offenen Vorgang (Kurzbezeichnung oder Titel eines Elements) UND ein Empfänger gehört zur Firmen-Domain
       eines Absenders eingegangener Post dieses Vorgangs. Beide Bedingungen, genau ein Vorgang — sonst nichts. */
    if (!treffer && !WEITERLEITUNG.test(m.betreff)) {
      const nummern = kennungenAus(m.betreff);
      const domains = new Set(m.an.map(domain).filter((d) => d && !OHNE_DOMAIN.test(d)));
      const kandidaten = new Set<string>();
      if (nummern.length && domains.size) {
        for (const kv of s.vorgaenge) {
          if (!OFFENE_STATUS.has(kv.status)) continue;
          const els = kv.elemente.map((k) => s.elemente[k] as ElementStand | undefined).filter((e): e is ElementStand => !!e);
          const text = normKennung([kv.kurz ?? '', ...els.map((e) => e.titel ?? '')].join(' '));
          if (!nummern.some((n) => text.includes(n))) continue;
          if (els.some((e) => e.typ === 'mail' && e.richtung !== 'gesendet' && domains.has(domain(String(e.von ?? ''))))) kandidaten.add(kv.kennung);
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
      ...(m.anhaenge?.length ? { anhaenge: m.anhaenge } : {}),
    };
    s.elemente[kennung] = el;
    if (!v.elemente.includes(kennung)) v.elemente.push(kennung);
    vorgangPerId.set(norm(m.mailId), v.kennung);
    const nachgezogen = holeAnhangDokumente(s, v, m);
    /* Nachgezogene Dokumente sind die eigene Datei, keine Post der Gegenseite — sie zählen nicht als „letzter Eingang“. */
    const geholt = new Set(nachgezogen.map((n) => n.element));
    const eingang = v.elemente.map((k) => s.elemente[k] as ElementStand | undefined).filter((e): e is ElementStand => !!e && e.richtung !== 'gesendet' && !geholt.has(e.kennung));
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
      /* Unterschriebenes Dokument anbei (Owner 14.12.2026, N24-Stromliefervertrag): Gewartet wird nicht auf
         „eine Antwort“, sondern auf die Bestätigung bzw. Gegenzeichnung — das steht dann auch so im Vorgang. */
      const pdf = (m.anhaenge ?? []).find((a) => /\.pdf$/i.test(a));
      const widerruf = WIDERRUF.test(m.betreff);
      if (widerruf) {
        /* Gegenüber als Suchwort für den Zahlungsabgleich: Firmenteil der Empfänger-Domain („krusche-outdoor.de“ → „krusche“). */
        const firma = m.an.map(domain).filter((d) => d && !OHNE_DOMAIN.test(d)).map((d) => d.split('.')[0].split('-')[0]).find((w) => w.length >= 4);
        const betrag = Math.abs(Number((v as any).zahlung?.betrag ?? NaN));
        const hoehe = Number.isFinite(betrag) && betrag > 0 ? `bis ${betrag.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} € ` : '';
        v.wartetAuf = `Erstattung ${hoehe}nach Ihrem Widerruf vom ${tag} (${m.an.join(', ') || 'Gegenseite'})`;
        v.naechsterSchritt = `Sie haben am ${tag} widerrufen (${m.postfach}: „${m.betreff}“). Ware zurücksenden, falls noch nicht geschehen; Erstattung abwarten und danach gegenbuchen.`;
        const termin = antwortTermin(m.zeit, null, zeit) > tagPlus(m.zeit, WIDERRUF_TAGE) ? antwortTermin(m.zeit, null, zeit) : tagPlus(m.zeit, WIDERRUF_TAGE);
        v.warten = { worauf: v.wartetAuf, termin, seit: m.zeit, betrag: null, worte: firma ? [firma] : [], quelle: 'owner' };
      }
      const pdf2 = widerruf ? undefined : pdf;
      if (widerruf) { /* oben gesetzt */ } else if (pdf2 && UNTERSCHRIEBEN.test(`${m.betreff}\n${m.text ?? ''}`)) {
        const was = /vertrag|vereinbarung|auftrag/i.test(`${m.betreff} ${m.text ?? ''} ${pdf2}`) ? 'Vertrags' : 'Dokuments';
        v.wartetAuf = `Bestätigung des unterschriebenen ${was} durch ${m.an.join(', ') || 'die Gegenseite'}`;
        v.naechsterSchritt = `Sie haben am ${tag} den unterschriebenen ${was === 'Vertrags' ? 'Vertrag' : 'Dokument'} gesendet (${m.postfach}: „${m.betreff}“, Anhang „${pdf2}“). Bestätigung bzw. Gegenzeichnung abwarten, danach ablegen und die Daten übernehmen.`;
      } else {
        v.naechsterSchritt = `Sie haben am ${tag} selbst geantwortet (${m.postfach}: „${m.betreff}“). Warten auf Antwort.`;
      }
      if (!widerruf) v.warten = { worauf: v.wartetAuf, termin: antwortTermin(m.zeit, v.frist, zeit), seit: m.zeit, betrag: null, worte: [], quelle: 'owner' };
    }
    v.aktualisiert = zeit;
    raus.push({ vorgang: v.kennung, element: kennung, wartet, zeit: m.zeit, an: m.an, postfach: m.postfach, ...(nachgezogen.length ? { nachgezogen } : {}) });
  }
  return raus;
}

/**
 * Anhang-Nachzug (Owner 14.12.2026): Lag die Datei schon VOR der Mail als Dokument in einem eigenen, frisch
 * angelegten Vorgang (Scan um 20:17, Mail um 20:22, beide im selben Stundenlauf), wird das Dokument in den
 * Vorgang der Mail geholt. Nur wenn der Quellvorgang offen ist, höchstens 48 h vor der Mail angelegt wurde und
 * aus nichts anderem besteht als solchen Dokumenten — einen gewachsenen Vorgang zerlegt die Regel nie.
 * Den Status der leeren Quelle setzt eigeneAntworten (Akteur schlussregel), nicht diese reine Funktion.
 */
function holeAnhangDokumente(s: Stand, v: Vorgang, m: EigeneMail): Nachzug[] {
  const namen = new Set((m.anhaenge ?? []).map(dateiname).filter(Boolean));
  if (!namen.size) return [];
  const t = Date.parse(m.zeit);
  const passt = (e: ElementStand | undefined): e is ElementStand => !!e && e.typ === 'dokument'
    && namen.has(dateiname(e.titel)) && Math.abs(Date.parse(e.datum) - t) <= ANHANG_FENSTER_MS;
  const raus: Nachzug[] = [];
  for (const q of s.vorgaenge as Vorgang[]) {
    if (q.kennung === v.kennung || q.status !== 'offen' || !q.elemente.length) continue;
    if (!(Date.parse(q.erstellt) >= t - ANHANG_FENSTER_MS)) continue;
    const els = q.elemente.map((k) => s.elemente[k] as ElementStand | undefined);
    if (!els.every(passt)) continue;
    for (const e of els as ElementStand[]) {
      e.vorgang = v.kennung;
      if (!v.elemente.includes(e.kennung)) v.elemente.push(e.kennung);
      raus.push({ element: e.kennung, von: q.kennung, leer: true });
    }
    q.elemente = [];
  }
  return raus;
}

const tagPlus = (iso: string, n: number) => new Date(Date.parse(iso.slice(0, 10) + 'T12:00:00Z') + n * 86400_000).toISOString().slice(0, 10);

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
  /** Register der von Hans Dampf/cc angelegten Entwürfe (Vorgabe: `entwuerfe-register.jsonl` im Zustand). */
  entwurfRegister?: () => RegistrierterEntwurf[];
  /** Nur bei Datenbank-Speicher: Freigaben erlöschen lassen, Verlauf schreiben. */
  query?: (sql: string, p?: unknown[]) => Promise<{ rows: any[] }>;
  jetzt?: Date;
  tage?: number;
  log?: (m: string) => void;
}

const GEPRUEFT_MAX = 5000;
/** Nicht zugeordnete gesendete Mails werden so lange jede Stunde erneut versucht. */
const RETRY_MS = 72 * 3_600_000;
const OFFEN_TAGE = 30;

export interface OffeneEigeneMail { element: string; postfach: string; betreff: string; an: string[]; zeit: string; mailId: string }

/** Liste der gesendeten Owner-Mails ohne Vorgang (sichtbar als „nicht zugeordnet“). */
export function ladeOffeneEigene(zustand: string): OffeneEigeneMail[] {
  try { return JSON.parse(fs.readFileSync(path.join(zustand, 'gesendet-offen.json'), 'utf-8')); } catch { return []; }
}
function schreibeOffen(zustand: string, offen: EigeneMail[], zugeordnet: Set<string>, jetzt: Date): void {
  const grenze = new Date(jetzt.getTime() - OFFEN_TAGE * 86_400_000).toISOString();
  const alt = ladeOffeneEigene(zustand).filter((x) => !zugeordnet.has(x.element) && x.zeit >= grenze);
  const map = new Map(alt.map((x) => [x.element, x]));
  for (const m of offen) map.set(kurzId(m.mailId), { element: kurzId(m.mailId), postfach: m.postfach, betreff: m.betreff, an: m.an, zeit: m.zeit, mailId: m.mailId });
  fs.writeFileSync(path.join(zustand, 'gesendet-offen.json'), JSON.stringify([...map.values()].sort((a, b) => b.zeit.localeCompare(a.zeit))));
}
/** Eintrag aus der Liste nehmen, wenn die Mail inzwischen anders zugeordnet wurde (Element hat einen Vorgang). */
export function bereinigeOffeneEigene(zustand: string, hatVorgang: (element: string) => boolean): number {
  const alt = ladeOffeneEigene(zustand);
  const neu = alt.filter((x) => !hatVorgang(x.element));
  if (neu.length !== alt.length) fs.writeFileSync(path.join(zustand, 'gesendet-offen.json'), JSON.stringify(neu));
  return alt.length - neu.length;
}

/** Entwurfsregister lesen (eine JSON-Zeile je Entwurf). */
export function ladeEntwurfRegister(zustand: string): RegistrierterEntwurf[] {
  try {
    return fs.readFileSync(path.join(zustand, 'entwuerfe-register.jsonl'), 'utf-8').split('\n').filter(Boolean)
      .map((z) => { try { return JSON.parse(z); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}
/** Entwurf vermerken (Hans Dampf `mail_entwurf`, scripts/mail-entwurf.ts). */
export function vermerkeEntwurf(zustand: string, e: RegistrierterEntwurf): void {
  fs.mkdirSync(zustand, { recursive: true });
  fs.appendFileSync(path.join(zustand, 'entwuerfe-register.jsonl'), JSON.stringify(e) + '\n');
}
const berlin = (iso: string) => new Date(iso).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export async function eigeneAntworten(d: EigeneAntwortenDeps): Promise<{ geprueft: number; zugeordnet: Zuordnung[];
  /** Alle gelesenen gesendeten Mails (auch schon geprüfte) — Lernsignal Kontakte (kontakt-lernen.ts, 19.12.2026). */
  alle: Array<{ postfach: string; mailId: string; betreff: string; an: string[]; zeit: string; text?: string }> }> {
  const jetzt = d.jetzt ?? new Date();
  const zeit = jetzt.toISOString();
  const seit = new Date(jetzt.getTime() - (d.tage ?? 30) * 86_400_000).toISOString();
  const merkerDatei = path.join(d.zustand, 'gesendet-geprueft.json');
  let geprueft: string[] = [];
  try { geprueft = JSON.parse(fs.readFileSync(merkerDatei, 'utf-8')); } catch { /* erster Lauf */ }
  const schon = new Set(geprueft);
  const s = await ladeStand(d.zustand);
  const neu: EigeneMail[] = [];
  const alle: Array<{ postfach: string; mailId: string; betreff: string; an: string[]; zeit: string; text?: string }> = [];
  for (const p of d.postfaecher) {
    for (const m of await d.holeGesendet(p, seit)) {
      alle.push({ postfach: m.postfach, mailId: m.mailId, betreff: m.betreff, an: m.an, zeit: m.zeit, ...(m.text ? { text: m.text } : {}) });
      const k = kurzId(m.mailId);
      const da = s.elemente[k] as ElementStand | undefined;
      if (schon.has(k) || da?.vorgang || da?.richtung) continue;
      /* IMAP liefert das Gespräch selbst (In-Reply-To/References), Graph über die conversationId. */
      const eigen = norm(m.mailId);
      const ohneVerlauf = m.gespraech !== undefined && m.gespraech.every((id) => norm(id).replace('.ref@', '@') === eigen);
      const gespraech = (m.gespraech ?? (m.konversation ? await d.holeGespraech(p, m.konversation) : []))
        .filter((id) => norm(id) !== norm(m.mailId));
      neu.push({ postfach: m.postfach, id: m.id, mailId: m.mailId, betreff: m.betreff, an: m.an, zeit: m.zeit, gespraech, ohneVerlauf,
        ...(m.anhaenge ? { anhaenge: m.anhaenge } : {}), ...(m.text ? { text: m.text } : {}) });
      geprueft.push(k);
      schon.add(k);
    }
  }
  const zugeordnet = ordneEigeneZu(s, neu, zeit, d.offeneEntwuerfe ? await d.offeneEntwuerfe() : [], (d.entwurfRegister ?? (() => ladeEntwurfRegister(d.zustand)))());
  /* Kein stilles Durchrutschen (Owner 17.12.2026): Nur zugeordnete Mails gelten als erledigt geprüft. Nicht zugeordnete
     werden 72 h lang jede Stunde neu versucht (z. B. wenn der Vorgang erst später entsteht) und stehen 30 Tage sichtbar
     in `gesendet-offen.json` — Dashboard und Briefing zeigen sie als „nicht zugeordnet“. */
  const zug = new Set(zugeordnet.map((z) => z.element));
  const nochOffen = neu.filter((m) => !zug.has(kurzId(m.mailId)));
  const retry = new Set(nochOffen.filter((m) => jetzt.getTime() - Date.parse(m.zeit) < RETRY_MS).map((m) => kurzId(m.mailId)));
  geprueft = geprueft.filter((k) => !retry.has(k));
  schreibeOffen(d.zustand, nochOffen, zug, jetzt);
  if (zugeordnet.length) {
    await sichereStand(d.zustand, s, { akteur: 'stundenlauf', quelle: 'gesendet' });
    /* Anhang-Nachzug: die leer gewordene Quelle ist ein Doppel derselben Sache — erledigt mit Verweis.
       Akteur schlussregel (Übergangstabelle: regelbasierter Abschluss), mit Verlauf in beiden Vorgängen. */
    for (const z of zugeordnet) {
      for (const quelle of [...new Set((z.nachgezogen ?? []).filter((n) => n.leer).map((n) => n.von))]) {
        const ziel = s.vorgaenge.find((x) => x.kennung === z.vorgang) as Vorgang;
        const r = await aendereVorgang(d.zustand, quelle, (q) => {
          if (q.status !== 'offen' || q.elemente.length) return false;
          q.status = 'erledigt';
          q.verweis = `Zusammengeführt in ${ziel.kurz ?? ziel.kennung} (gleiche Datei als Anhang Ihrer Mail „${z.element}“)`;
          (q as any).zusammengefuehrtIn = ziel.kennung;
          q.aktualisiert = zeit;
        }, { akteur: 'schlussregel', quelle: 'gesendet.anhang' });
        if (!r) continue;
        d.log?.(`[sekretariat] ${quelle} über den Anhang der eigenen Mail ${z.element} in ${z.vorgang} zusammengeführt`);
        if (d.query && (await aktiverSpeicher()) === 'db') {
          await d.query(`UPDATE sek_schritte SET status = 'erloschen', updated_at = now() WHERE vorgang = $1 AND status IN ('offen','pruefen')`, [quelle]);
          for (const [vg, text, daten] of [
            [quelle, `Zusammengeführt in ${ziel.kurz ?? ziel.kennung}: dieselbe Datei ging als Anhang Ihrer Mail mit`, { ziel: z.vorgang, mail: z.element }],
            [z.vorgang, `Dokument aus ${r.kurz ?? quelle} hierher geholt: dieselbe Datei als Anhang Ihrer Mail`, { quelle, mail: z.element }],
          ] as const) {
            await d.query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,'statuswechsel','system','schlussregel',$2,$3::jsonb,$4)`,
              [vg, text, JSON.stringify(daten), zeit]);
          }
        }
      }
    }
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
  return { geprueft: neu.length, zugeordnet, alle };
}
