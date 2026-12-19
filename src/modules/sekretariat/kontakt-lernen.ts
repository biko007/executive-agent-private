/**
 * sekretariat/kontakt-lernen — gesendete Owner-Antworten als Lernsignal (Owner-Freigabe 19.12.2026 06:28:
 * „Freigegeben, bauen – Gesendete Antworten als Lernsignal (Kontakt und Art der Korrespondenz)“; Anlass „Re: Greetings“).
 *
 * Wem der Owner schreibt, sagt viel darüber, wie dessen Post einzuordnen ist. Je Empfänger ordnet die KI (nicht eine
 * Wortliste) die Art der Korrespondenz ein — persönlich, Familie, geschäftlich, Behörde, Mieter, Dienstleister, Bank,
 * sonstiges — aus Betreff/Text der gesendeten Mails und den Titeln der von dieser Adresse eingegangenen Post.
 * Das Ergebnis wird
 *   - Kontakt in `mail-register/relevanz.json` (Name mit Art, `art`, `herkunft` „aus gesendeter Antwort vom …“,
 *     `lernsignal: true`, bei persönlich/Familie `persoenlich: true`) — die KI sieht die Kontakte im Kontext;
 *   - Hinweis in der Abruf-Lernschleife (`korrekturen.jsonl`, Art `bestaetigt`, ohne `regel`): `passendeKorrekturen`
 *     zieht ihn zu eingehender Post dieser Adresse heran.
 * Vorrang: Bestehende Kontakte und Owner-Entscheidungen werden nie überschrieben. Ein abweichendes Lernsignal zu einem
 * nicht gelernten Kontakt wird als Widerspruch sichtbar (`kontakt-widersprueche.jsonl`, Report), nichts geändert.
 * Unsichere Einordnungen werden nicht übernommen. Gesundheitssperre: Ein Empfängerblock mit Gesundheitsbezug geht nicht
 * an die KI (`pruefeModellEingabe`), ebenso schützt der Client jeden Aufruf.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pruefeModellEingabe, gesundheitImText } from './element.js';
import { speichereKorrektur, type Korrektur } from './korrektur.js';
import { ladeRegeln } from '../mail-register/relevanz.js';
import type { KiClient } from './ki.js';

export const KONTAKT_ARTEN = ['persoenlich', 'familie', 'geschaeftlich', 'behoerde', 'mieter', 'dienstleister', 'bank', 'sonstiges'] as const;
export type KontaktArt = (typeof KONTAKT_ARTEN)[number];
export const ART_TEXT: Record<KontaktArt, string> = {
  persoenlich: 'persönlich/Freund', familie: 'Familie', geschaeftlich: 'geschäftlich', behoerde: 'Behörde', mieter: 'Mieter',
  dienstleister: 'Dienstleister', bank: 'Bank/Versicherung', sonstiges: 'sonstiges',
};
const PERSOENLICH: KontaktArt[] = ['persoenlich', 'familie'];

export interface GesendeteFuerLernen { postfach: string; mailId: string; betreff: string; an: string[]; zeit: string; text?: string }
export interface Eingang { titel: string; datum: string }
export interface Einordnung { adresse: string; name: string | null; art: KontaktArt; sicher: boolean; begruendung: string }
/** `vermutlich`: unsichere KI-Einordnung — nur Kontext für die KI, ohne persönlich-Kennzeichen und ohne Lernhinweis. */
export interface Kontakt { name: string; absender: string; persoenlich?: boolean; art?: KontaktArt; herkunft?: string; lernsignal?: boolean; vermutlich?: boolean }
export interface Widerspruch { zeit: string; adresse: string; kontakt: string; bisher: string; lernsignal: string; begruendung: string }

const adresseVon = (a: string) => String(/<([^>]+)>/.exec(a)?.[1] ?? a).trim().toLowerCase();
const gueltig = (a: string) => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(a);
/** Technische Adressen (Abmelden, No-Reply, Rückläufer) sind keine Korrespondenzpartner. */
const technisch = (a: string) => /^(unsubscribe|no-?reply|do-?not-?reply|bounces?|mailer-daemon|postmaster)\b|^[^@]*\+[^@]{20,}@|unsubscribe/i.test(a);
const regexText = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tag = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : d.toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric' }); };

/** Kontakt, dessen Muster die Adresse trifft (erste Zeile zählt, wie im Regelwerk). */
export function kontaktFuer(adresse: string, kontakte: Kontakt[]): Kontakt | null {
  for (const k of kontakte) { try { if (new RegExp(k.absender, 'i').test(adresse)) return k; } catch { /* kaputtes Muster: übergehen */ } }
  return null;
}

/**
 * Empfänger der gesendeten Mails sammeln (rein): je Adresse die Mails, jüngste zuerst. Eigene Adressen und eigene Domains
 * (Owner, Hans Dampf, data@) zählen nicht.
 */
export function empfaengerSammeln(mails: GesendeteFuerLernen[], eigen: (adresse: string) => boolean): Map<string, GesendeteFuerLernen[]> {
  const m = new Map<string, GesendeteFuerLernen[]>();
  for (const x of mails) {
    for (const a of new Set(x.an.map(adresseVon))) {
      if (!gueltig(a) || eigen(a) || technisch(a)) continue;
      const l = m.get(a) ?? [];
      l.push(x);
      m.set(a, l);
    }
  }
  for (const l of m.values()) l.sort((a, b) => b.zeit.localeCompare(a.zeit));
  return m;
}

const SYSTEM = `Du ordnest Korrespondenzpartner von Jürgen Bickel (Unternehmer, Vermieter in Tuttlingen) ein.
Je Empfängeradresse siehst du Betreff und Textanfang der Mails, die er an sie geschickt hat, und Titel der Post, die von dieser Adresse kam.
Bestimme die Art der Korrespondenz – nach Inhalt und Ton, nicht nach einzelnen Wörtern:
persoenlich (Freund, Bekannter, private Grüße), familie (Verwandte), geschaeftlich (Geschäftspartner, Kunden, eigene Firmen, Mitarbeiter),
behoerde (Amt, Gericht, Finanzamt, Stadt), mieter (Mieter seiner Objekte), dienstleister (Handwerker, Anwalt, Steuerberater, Shops, Support),
bank (Bank, Versicherung), sonstiges.
„sicher“ nur, wenn die Mails die Art klar zeigen; eine Freemail-Adresse allein beweist nichts.
Antworte NUR mit einem JSON-Array: [{"adresse":"…","name":"Vorname Name oder null","art":"…","sicher":true|false,"begruendung":"ein kurzer Satz"}]`;

/** Block für eine Adresse (rein). Höchstens 4 gesendete und 4 eingegangene, Text gekürzt. */
export function empfaengerBlock(adresse: string, gesendet: GesendeteFuerLernen[], eingang: Eingang[]): string {
  const g = gesendet.slice(0, 4).map((m) => `  gesendet ${tag(m.zeit)}: ${m.betreff.slice(0, 120)}${m.text ? ` | ${m.text.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`);
  const e = eingang.slice(0, 4).map((x) => `  erhalten ${tag(x.datum)}: ${x.titel.slice(0, 120)}`);
  return [`Adresse: ${adresse}`, ...g, ...e].join('\n');
}

/** KI-Antwort lesen (rein): nur bekannte Arten und angefragte Adressen. */
export function leseEinordnung(text: string, angefragt: Set<string>): Einordnung[] {
  const roh = /\[[\s\S]*\]/.exec(text)?.[0];
  if (!roh) return [];
  let j: any[];
  try { j = JSON.parse(roh); } catch { return []; }
  return (Array.isArray(j) ? j : []).flatMap((x) => {
    const adresse = adresseVon(String(x?.adresse ?? ''));
    if (!angefragt.has(adresse) || !(KONTAKT_ARTEN as readonly string[]).includes(x?.art)) return [];
    const name = typeof x?.name === 'string' && x.name.trim() && x.name.trim().toLowerCase() !== 'null' ? x.name.trim().slice(0, 60) : null;
    return [{ adresse, name, art: x.art as KontaktArt, sicher: x?.sicher === true, begruendung: String(x?.begruendung ?? '').slice(0, 200) }];
  });
}

/** Empfänger einordnen: Blöcke mit Gesundheitsbezug bleiben lokal; je Aufruf höchstens `jeAufruf` Adressen. */
export async function einordnen(bloecke: Array<{ adresse: string; block: string }>, ki: KiClient, o: { kontaktNamen?: string[]; jeAufruf?: number } = {}) {
  const gesundheit: string[] = [];
  const erlaubt = bloecke.filter((b) => { try { pruefeModellEingabe(b.block); return true; } catch { gesundheit.push(b.adresse); return false; } });
  const ergebnis: Einordnung[] = [];
  let tokensEin = 0, tokensAus = 0, aufrufe = 0;
  const fehler: string[] = [];
  const n = o.jeAufruf ?? 25;
  const namen = o.kontaktNamen?.length ? `\n\nBekannte Kontakte (Name — Rolle):\n${o.kontaktNamen.slice(0, 150).join('\n')}` : '';
  for (let i = 0; i < erlaubt.length; i += n) {
    const teil = erlaubt.slice(i, i + n);
    try {
      const r = await ki([SYSTEM + namen], teil.map((b) => b.block).join('\n\n'));
      aufrufe++; tokensEin += r.tokensEin; tokensAus += r.tokensAus;
      ergebnis.push(...leseEinordnung(r.text, new Set(teil.map((b) => b.adresse))));
    } catch (x: any) {
      fehler.push(String(x?.message ?? x).slice(0, 160));
      /* Sperre (Guthaben/Limit): nicht weiter anfragen; die Adressen kommen beim nächsten Lauf wieder. */
      if (/KI-Sperre/.test(String(x?.message))) break;
    }
  }
  return { ergebnis, gesundheit, fehler, tokensEin, tokensAus, aufrufe };
}

/**
 * Lernsignal übernehmen (Vorrang bestehender Kontakte). Liefert neue, ergänzte (nur eigene Lernsignal-Kontakte) und
 * Widersprüche; unsichere Einordnungen bleiben außen vor.
 */
export function uebernehmen(pfad: string, einordnungen: Einordnung[], erstmals: Map<string, string>, zeit: string, o: { schreiben?: boolean } = {}) {
  const roh = fs.existsSync(pfad) ? JSON.parse(fs.readFileSync(pfad, 'utf-8')) : { version: 1, kontakte: [] };
  const kontakte: Kontakt[] = Array.isArray(roh.kontakte) ? roh.kontakte : [];
  const neu: Array<{ adresse: string; kontakt: Kontakt }> = [], ergaenzt: Array<{ adresse: string; kontakt: Kontakt }> = [], widerspruch: Widerspruch[] = [], unsicher: Einordnung[] = [];
  for (const e of einordnungen) {
    /* „sonstiges“ sagt über die Post nichts aus und bleibt außen vor. Unsichere Einordnungen werden nur als
       „vermutlich …“ vermerkt: Kontext für die KI, aber kein persönlich-Kennzeichen und kein Lernhinweis. */
    if (e.art === 'sonstiges') { unsicher.push(e); continue; }
    const vermutlich = !e.sicher;
    if (vermutlich) unsicher.push(e);
    const herkunft = `aus gesendeter Antwort vom ${tag(erstmals.get(e.adresse) ?? zeit)}`;
    const name = `${e.name ?? e.adresse} (${vermutlich ? 'vermutlich ' : ''}${ART_TEXT[e.art]})`;
    const persoenlich = !vermutlich && PERSOENLICH.includes(e.art);
    const da = kontaktFuer(e.adresse, kontakte);
    if (!da) {
      const k: Kontakt = { name, absender: `^${regexText(e.adresse)}$`, ...(persoenlich ? { persoenlich: true } : {}), art: e.art, herkunft, lernsignal: true,
        ...(vermutlich ? { vermutlich: true } : {}) };
      kontakte.push(k);
      neu.push({ adresse: e.adresse, kontakt: k });
      continue;
    }
    if (da.lernsignal) {
      /* Eigener früherer Lernstand: Art darf sich mit neuen Mails ändern, „vermutlich“ darf sicher werden — nie
         umgekehrt (ein sicherer Lernstand wird von einer unsicheren Einordnung nicht verdrängt); nie ein Owner-Kontakt. */
      if (vermutlich && !da.vermutlich) continue;
      if (da.art !== e.art || !!da.vermutlich !== vermutlich) {
        Object.assign(da, { name, art: e.art, herkunft: `${da.herkunft ?? ''}; ergänzt ${tag(zeit)}`.replace(/^; /, '') });
        if (persoenlich) da.persoenlich = true; else delete da.persoenlich;
        if (vermutlich) da.vermutlich = true; else delete da.vermutlich;
        ergaenzt.push({ adresse: e.adresse, kontakt: da });
      }
      continue;
    }
    /* Bestehender (bestätigter) Kontakt: nur Widerspruch melden, wenn eine sichere Einordnung persönlich/nicht persönlich
       anders sieht. */
    if (!vermutlich && persoenlich !== (da.persoenlich === true)) {
      widerspruch.push({ zeit, adresse: e.adresse, kontakt: da.name, bisher: da.persoenlich ? 'persönlich' : 'nicht persönlich',
        lernsignal: ART_TEXT[e.art], begruendung: e.begruendung });
    }
  }
  if (o.schreiben !== false && (neu.length || ergaenzt.length)) {
    roh.kontakte = kontakte;
    fs.mkdirSync(path.dirname(pfad), { recursive: true });
    const tmp = `${pfad}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(roh, null, 2));
    fs.renameSync(tmp, pfad);
  }
  return { neu, ergaenzt, widerspruch, unsicher };
}

/** Hinweis für die Abruf-Lernschleife (rein): kurz, mit Adresse, damit `passendeKorrekturen` ihn zu dieser Post findet. */
export function lernHinweis(k: Kontakt, adresse: string, zeit: string): Korrektur {
  const persoenlich = k.persoenlich === true;
  return {
    zeit, quelle: 'gesendet-lernsignal', art: 'bestaetigt', bezug: [], element: undefined,
    befund: `Post von ${adresse} (${k.name}) – ${k.herkunft}.${persoenlich
      ? ' Persönlich: ohne Bitte, Frist, Zusage oder Termin „persönlich – kein Handlungsbedarf“, still ablegen.' : ''}`,
  } as Korrektur;
}

/**
 * Ein Lernlauf: neue gesendete Mails (Merker je Mail-ID), unbekannte Empfänger einordnen, übernehmen, Hinweise und
 * Widersprüche ablegen. `eingang` liefert die Titel eingegangener Post je Adresse (nur lesend).
 */
export async function kontakteLernen(d: {
  zustand: string; relevanz: string; mails: GesendeteFuerLernen[]; ki: KiClient; eingang: (adresse: string) => Promise<Eingang[]>;
  kontaktNamen?: string[]; jetzt?: Date; schreiben?: boolean; alleNeu?: boolean; log?: (m: string) => void;
  /** Weitere eigene Adressen (Gmail, Yahoo, GMX-Konto der Eltern) — nie Kontakt. */
  eigeneAdressen?: string[];
}) {
  const zeit = (d.jetzt ?? new Date()).toISOString();
  const merkerDatei = path.join(d.zustand, 'kontakt-lernen-geprueft.json');
  let geprueft: string[] = [];
  try { geprueft = JSON.parse(fs.readFileSync(merkerDatei, 'utf-8')); } catch { /* erster Lauf */ }
  const schon = new Set(geprueft);
  const frisch = d.alleNeu ? d.mails : d.mails.filter((m) => !schon.has(m.mailId.toLowerCase()));
  const { regeln } = ladeRegeln(d.relevanz);
  const eigenAdr = new Set([...regeln.ownerAdressen, ...(d.eigeneAdressen ?? [])].map((a) => a.toLowerCase()));
  const eigen = (a: string) => eigenAdr.has(a) || /@bikolino\.com$/i.test(a);
  const gruppen = empfaengerSammeln(frisch, eigen);
  /* Nur Adressen ohne bestätigten Kontakt anfragen; eigene Lernsignal-Kontakte nur, wenn neue Mails da sind (Art kann sich zeigen). */
  const kontakte = regeln.kontakte as Kontakt[];
  const ziel = [...gruppen.keys()].filter((a) => { const k = kontaktFuer(a, kontakte); return !k || k.lernsignal; });
  const erstmals = new Map<string, string>();
  for (const [a, l] of gruppen) erstmals.set(a, l[l.length - 1].zeit);
  const bloecke: Array<{ adresse: string; block: string }> = [];
  const gesundheitLokal: string[] = [];
  for (const a of ziel) {
    const g = gruppen.get(a)!;
    const ein = await d.eingang(a).catch(() => [] as Eingang[]);
    /* Gesundheitssperre: Betreff/Titel mit Gesundheitsbefund oder Adresse einer Gesundheitsquelle → bleibt lokal. */
    if ([...g.map((m) => m.betreff), ...ein.map((x) => x.titel)].some((t) => gesundheitImText({ titel: t, von: a }))) { gesundheitLokal.push(a); continue; }
    bloecke.push({ adresse: a, block: empfaengerBlock(a, g, ein) });
  }
  const k = bloecke.length ? await einordnen(bloecke, d.ki, { kontaktNamen: d.kontaktNamen }) : { ergebnis: [], gesundheit: [] as string[], fehler: [] as string[], tokensEin: 0, tokensAus: 0, aufrufe: 0 };
  k.gesundheit.unshift(...gesundheitLokal);
  const u = uebernehmen(d.relevanz, k.ergebnis, erstmals, zeit, { schreiben: d.schreiben });
  if (d.schreiben !== false) {
    for (const x of [...u.neu, ...u.ergaenzt]) if (!x.kontakt.vermutlich) speichereKorrektur(d.zustand, lernHinweis(x.kontakt, x.adresse, zeit));
    if (u.widerspruch.length) fs.appendFileSync(path.join(d.zustand, 'kontakt-widersprueche.jsonl'), u.widerspruch.map((w) => JSON.stringify(w)).join('\n') + '\n');
    /* Merker nur für Mails, deren Empfänger beantwortet wurden (bei Sperre/Fehler kommen sie wieder). */
    if (!k.fehler.length) {
      for (const m of frisch) schon.add(m.mailId.toLowerCase());
      fs.mkdirSync(d.zustand, { recursive: true });
      fs.writeFileSync(merkerDatei, JSON.stringify([...schon].slice(-20000)));
    }
  }
  d.log?.(`[kontakt-lernen] ${frisch.length} gesendete Mail(s), ${bloecke.length} Empfänger eingeordnet: ${u.neu.length} neu, ${u.ergaenzt.length} ergänzt, `
    + `${u.widerspruch.length} Widerspruch, ${u.unsicher.length} unsicher, ${k.gesundheit.length} Gesundheit (lokal)${k.fehler.length ? `, Fehler: ${k.fehler[0]}` : ''}`);
  return { mails: frisch.length, empfaenger: gruppen.size, angefragt: bloecke.length, ...u, gesundheit: k.gesundheit, fehler: k.fehler,
    tokensEin: k.tokensEin, tokensAus: k.tokensAus, aufrufe: k.aufrufe };
}
