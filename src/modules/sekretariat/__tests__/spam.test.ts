/**
 * Spam (Owner-Auftrag 22.12.2026 16:56/16:57): Abmelde-Kopf Varianten a–d mit Beispiel-Mails, Abmeldung nur über Test-Doppel
 * (kein echter Abmelde-Aufruf), Schutz vor internen Zielen, Spam-Liste im Stundenlauf, „ignoriert Abmeldung“.
 */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  abmeldeWeg, abmelden, sichereAdresse, oeffentlicheIp, verlangtEingabe, absenderAdresse, spamTreffer, merkeSpaetePost,
  ignoriertAbmeldung, spamSatz, speichereSpam, ladeSpam, spamListeAnsicht, istEigenesPostfach, type SpamEintrag, werbungStill, umfangVon,
} from '../spam.js';
import { verarbeite, type Element, type KiClient } from '../index.js';
import { STANDARD_REGELN } from '../../mail-register/relevanz.js';
import { STANDARD_DOK_REGELN } from '../../doc-register/relevanz.js';
import { auswahl } from '../nicht-zugeordnet.js';
import { pruefeEingabe, korrekturAus, entscheidungAktiv } from '../zuordnen.js';

/* Beispiel-Mails: die Kopfzeilen, wie sie in Newslettern stehen. */
const BEISPIEL = {
  a: { listUnsubscribe: '<mailto:unsub@news.example.com>, <https://news.example.com/u/abc123>', listUnsubscribePost: 'List-Unsubscribe=One-Click' },
  b: { listUnsubscribe: '<https://shop.example.com/abmelden?id=42>', listUnsubscribePost: null },
  c: { listUnsubscribe: '<mailto:leave-123@list.example.org?subject=unsubscribe>', listUnsubscribePost: null },
  d: { listUnsubscribe: null, listUnsubscribePost: null },
};
const oeffentlich = async () => ['93.184.216.34'];

function doppel(antworten: Array<{ status: number; headers?: Record<string, string>; body?: string }>) {
  const aufrufe: Array<{ url: string; method: string; body?: string }> = [];
  const abruf = (async (url: string, init: any) => {
    aufrufe.push({ url, method: init?.method ?? 'GET', body: init?.body });
    const a = antworten.shift() ?? { status: 500 };
    return new Response(a.body ?? '', { status: a.status, headers: a.headers ?? {} });
  }) as unknown as typeof fetch;
  return { abruf, aufrufe };
}

describe('Abmelde-Kopf: Varianten a–d', () => {
  test('a: HTTPS mit One-Click, b: nur HTTPS, c: nur mailto, d: kein Kopf', () => {
    expect(abmeldeWeg(BEISPIEL.a)).toEqual({ variante: 'a', url: 'https://news.example.com/u/abc123', mailto: 'mailto:unsub@news.example.com' });
    expect(abmeldeWeg(BEISPIEL.b)).toEqual({ variante: 'b', url: 'https://shop.example.com/abmelden?id=42' });
    expect(abmeldeWeg(BEISPIEL.c).variante).toBe('c');
    expect(abmeldeWeg(BEISPIEL.d)).toEqual({ variante: 'd' });
  });
  test('Reihenfolge 16:59: mailto vor HTTPS ohne Ein-Klick', () => {
    expect(abmeldeWeg({ listUnsubscribe: '<https://x.example.com/u>, <mailto:u@x.example.com>' })).toEqual({ variante: 'c', url: 'https://x.example.com/u', mailto: 'mailto:u@x.example.com' });
  });
  test('nur http (unverschlüsselt) gilt nicht als Web-Abmeldung', () => {
    expect(abmeldeWeg({ listUnsubscribe: '<http://x.example.com/u>', listUnsubscribePost: 'List-Unsubscribe=One-Click' }).variante).toBe('d');
    expect(abmeldeWeg({ listUnsubscribe: '<http://x.example.com/u>, <mailto:u@x.example.com>' }).variante).toBe('c');
  });

  test('a: genau ein POST mit List-Unsubscribe=One-Click, 2xx = abgemeldet', async () => {
    const { abruf, aufrufe } = doppel([{ status: 200 }]);
    const r = await abmelden(abmeldeWeg(BEISPIEL.a), { abruf, nachschlagen: oeffentlich });
    expect(r).toEqual({ ergebnis: 'abgemeldet', code: 200 });
    expect(aufrufe).toEqual([{ url: 'https://news.example.com/u/abc123', method: 'POST', body: 'List-Unsubscribe=One-Click' }]);
  });
  test('a: Antwort 4xx = fehlgeschlagen mit Code', async () => {
    const { abruf } = doppel([{ status: 404 }]);
    expect(await abmelden(abmeldeWeg(BEISPIEL.a), { abruf, nachschlagen: oeffentlich })).toMatchObject({ ergebnis: 'fehlgeschlagen', code: 404 });
  });
  test('b: ein GET; Seite ohne Formular = abgemeldet, Seite mit Formular = nicht möglich (nichts ausgefüllt)', async () => {
    const ok = doppel([{ status: 200, headers: { 'content-type': 'text/html' }, body: '<p>Sie wurden abgemeldet.</p>' }]);
    expect((await abmelden(abmeldeWeg(BEISPIEL.b), { abruf: ok.abruf, nachschlagen: oeffentlich })).ergebnis).toBe('abgemeldet');
    expect(ok.aufrufe).toHaveLength(1);
    expect(ok.aufrufe[0].method).toBe('GET');
    const form = doppel([{ status: 200, headers: { 'content-type': 'text/html' }, body: '<form action="/x"><input type="email" name="mail" required></form>' }]);
    expect((await abmelden(abmeldeWeg(BEISPIEL.b), { abruf: form.abruf, nachschlagen: oeffentlich })).ergebnis).toBe('formular');
    expect(form.aufrufe).toHaveLength(1);
  });
  test('c und d: kein Aufruf', async () => {
    const { abruf, aufrufe } = doppel([]);
    expect((await abmelden(abmeldeWeg(BEISPIEL.c), { abruf, nachschlagen: oeffentlich })).ergebnis).toBe('nur-mail');
    expect((await abmelden(abmeldeWeg(BEISPIEL.d), { abruf, nachschlagen: oeffentlich })).ergebnis).toBe('nicht-moeglich');
    expect(aufrufe).toHaveLength(0);
  });
  test('Weiterleitung auf eine interne Adresse wird nicht verfolgt', async () => {
    const { abruf, aufrufe } = doppel([{ status: 302, headers: { location: 'https://127.0.0.1:18789/api/internal/x' } }]);
    const r = await abmelden(abmeldeWeg(BEISPIEL.b), { abruf, nachschlagen: oeffentlich });
    expect(r.ergebnis).toBe('nicht-moeglich');
    expect(aufrufe).toHaveLength(1);
  });
  test('Name, der auf ein privates Netz zeigt, wird nicht aufgerufen', async () => {
    const { abruf, aufrufe } = doppel([{ status: 200 }]);
    const r = await abmelden(abmeldeWeg(BEISPIEL.a), { abruf, nachschlagen: async () => ['10.0.0.5'] });
    expect(r.ergebnis).toBe('nicht-moeglich');
    expect(aufrufe).toHaveLength(0);
  });
});

describe('Adressprüfung', () => {
  test('nur HTTPS, Port 443, öffentliche Ziele', async () => {
    expect(await sichereAdresse('http://example.com/u', oeffentlich)).toBe('nur HTTPS erlaubt');
    expect(await sichereAdresse('https://localhost/u', oeffentlich)).toBe('interne Adresse');
    expect(await sichereAdresse('https://example.com:8443/u', oeffentlich)).toBe('Port nicht erlaubt');
    expect(await sichereAdresse('https://192.168.1.1/u', oeffentlich)).toBe('Ziel ist keine öffentliche Adresse');
    expect(await sichereAdresse('https://example.com/u', oeffentlich)).toBeNull();
  });
  test('private Netze erkannt', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.0.1', '169.254.1.1', '100.121.45.4', '::1', 'fd00::1', '::ffff:127.0.0.1']) expect(oeffentlicheIp(ip)).toBe(false);
    for (const ip of ['93.184.216.34', '2606:2800:220:1::1']) expect(oeffentlicheIp(ip)).toBe(true);
  });
  test('Formularerkennung', () => {
    expect(verlangtEingabe('<form><button>Abmelden bestätigen</button></form>')).toBe(true);
    expect(verlangtEingabe('<input type="hidden" name="t" value="1"><p>Erledigt</p>')).toBe(false);
    expect(verlangtEingabe('<p>Sie sind abgemeldet</p>')).toBe(false);
  });
});

const eintrag = (x: Partial<SpamEintrag> = {}): SpamEintrag => ({
  adresse: 'news@alke.example', seit: '2026-12-22T16:00:00.000Z', von: 'dashboard:biko', element: 'm-1', quelle: 'yahoo', titel: 'Newsletter',
  eigenesPostfach: true, abmeldung: { ergebnis: 'abgemeldet', variante: 'a', zeit: '2026-12-22T16:00:00.000Z' }, verschoben: 'ja', ...x,
});

describe('Spam-Liste', () => {
  test('Absenderadresse aus „Name <adresse>“, Treffer unabhängig von Groß-/Kleinschreibung', () => {
    expect(absenderAdresse('Alkè <News@Alke.example>')).toBe('news@alke.example');
    expect(absenderAdresse('/Scans')).toBeNull();
    const massen = { 'list-unsubscribe': '<https://alke.example/u>' };
    expect(spamTreffer([eintrag()], 'NEWS@alke.example', massen)?.adresse).toBe('news@alke.example');
    expect(spamTreffer([eintrag()], 'info@alke.example', massen)).toBeNull();
  });
  test('Umfang 18:00: „nur Werbung“ sperrt nur Massenversand; „ganz“ alles; Bestand eingeordnet', () => {
    const massen = { 'list-unsubscribe': '<https://alke.example/u>' };
    /* Bestellbestätigung desselben Absenders ohne Abmelde-Kopf läuft durch. */
    expect(spamTreffer([eintrag()], 'news@alke.example', {})).toBeNull();
    expect(spamTreffer([eintrag()], 'news@alke.example', massen)).not.toBeNull();
    expect(spamTreffer([eintrag({ umfang: 'ganz' })], 'news@alke.example', {})).not.toBeNull();
    /* Bestand ohne Feld: Abmelde-Weg bekannt → nur Werbung; „kein Abmelde-Kopf“ → ganz; unbekannt → nur Werbung. */
    expect(umfangVon(eintrag())).toBe('werbung');
    expect(umfangVon(eintrag({ abmeldung: { ergebnis: 'nicht-moeglich', variante: 'd', zeit: '', hinweis: 'kein Abmelde-Kopf' } }))).toBe('ganz');
    expect(umfangVon(eintrag({ abmeldung: { ergebnis: 'fremdes-postfach', variante: null, zeit: '' } }))).toBe('werbung');
    expect(spamSatz(eintrag({ umfang: 'ganz' }))).toContain('Absender ganz gesperrt – auch Bestätigungen und Rechnungen von dieser Adresse');
    expect(spamSatz(eintrag())).toContain('nur Werbung gesperrt');
  });
  test('ignoriert Abmeldung erst bei Post mehr als 14 Tage nach der Abmeldung', () => {
    const x = eintrag();
    merkeSpaetePost(x, '2026-12-30T08:00:00.000Z');
    expect(ignoriertAbmeldung(x)).toBe(false);
    merkeSpaetePost(x, '2027-01-10T08:00:00.000Z');
    expect(x.spaetePost).toEqual({ anzahl: 2, letzte: '2027-01-10T08:00:00.000Z' });
    expect(ignoriertAbmeldung(x)).toBe(true);
    const nicht = eintrag({ abmeldung: { ergebnis: 'nur-mail', variante: 'c', zeit: '2026-12-22T16:00:00.000Z' } });
    merkeSpaetePost(nicht, '2027-02-01T08:00:00.000Z');
    expect(ignoriertAbmeldung(nicht)).toBe(false);
  });
  test('Rückmeldung in einem Satz; fremdes Postfach (Eltern-GMX) nur ausgeblendet', () => {
    expect(spamSatz(eintrag())).toMatch(/^Abgemeldet; nur Werbung gesperrt/);
    expect(spamSatz(eintrag({ abmeldung: { ergebnis: 'formular', variante: 'b', zeit: '' } }))).toMatch(/^Abmeldung nicht möglich; /);
    expect(spamSatz(eintrag({ abmeldung: { ergebnis: 'nur-mail', variante: 'c', zeit: '' } }))).toContain('nur per Mail');
    expect(istEigenesPostfach('gmx')).toBe(false);
    expect(istEigenesPostfach('yahoo')).toBe(true);
    expect(spamSatz(eintrag({ eigenesPostfach: false }))).toContain('nur in bikosoc ausgeblendet');
  });
  test('Ansicht zählt und kennzeichnet', () => {
    const z = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-spam-'));
    const x = eintrag({ spaetePost: { anzahl: 1, letzte: '2027-01-20T00:00:00.000Z' } });
    speichereSpam(z, [x, eintrag({ adresse: 'b@x.example', abmeldung: { ergebnis: 'nur-mail', variante: 'c', zeit: '' } })]);
    const a = spamListeAnsicht(z);
    expect(a.anzahl).toBe(2);
    expect(a.eintraege.find((e) => e.adresse === 'news@alke.example')!.ignoriert).toBe(true);
    expect(a.eintraege.find((e) => e.adresse === 'b@x.example')!.nurMail).toBe(true);
  });
});

describe('Stundenlauf: gesperrter Absender', () => {
  const kontext = { objekte: [], kontakte: [], fristen: [], vorgaben: [] };
  const mail = (kennung: string, von: string, datum = '2026-12-23T08:00:00Z'): Element => ({
    typ: 'mail', kennung, quelle: 'yahoo', datum, titel: 'Adventskalender bis 24.12.2026 – Rechnung sparen', von, vonName: 'Alkè',
    text: 'Nur bis 24.12.2026: bitten wir Sie, jetzt zu bestellen. Rechnung folgt.', messageId: `<${kennung}@x>`, threadIds: [], ordner: 'INBOX',
    kopf: { 'list-unsubscribe': '<https://alke.example/u>' },
  } as Element);
  test('ohne KI und ohne Netz still als Spam abgelegt; nie in „Nicht zugeordnet“; späte Post vermerkt', async () => {
    const z = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-spam-'));
    speichereSpam(z, [eintrag({ abmeldung: { ergebnis: 'abgemeldet', variante: 'a', zeit: '2026-12-01T00:00:00.000Z' } })]);
    let aufrufe = 0;
    const ki: KiClient = async () => { aufrufe++; throw new Error('darf nicht aufgerufen werden'); };
    const r = await verarbeite([mail('m-s1', 'Alkè <news@alke.example>')], { zustand: z, regeln: STANDARD_REGELN, dokRegeln: STANDARD_DOK_REGELN, ki, kontext, deckelProStunde: null, jetzt: new Date('2026-12-23T09:00:00Z') });
    expect(aufrufe).toBe(0);
    expect(r.zaehler.vorgefiltert).toBe(1);
    expect(r.zaehler.netzEinzeln).toBe(0);
    const el = JSON.parse(fs.readFileSync(path.join(z, 'elemente.json'), 'utf-8'))['m-s1'];
    expect(el.status).toBe('abgelegt');
    expect(el.vorfilter).toBe('Spam');
    expect(el.wartend).toBeTruthy();   // für „Kein Spam“
    expect(ladeSpam(z)[0].spaetePost?.anzahl).toBe(1);
    expect(ignoriertAbmeldung(ladeSpam(z)[0])).toBe(true);
    expect(auswahl([{ id: 'm-s1', typ: 'mail', quelle: 'yahoo', datum: '2026-12-23T08:00:00Z', titel: el.titel, von: el.von, status: 'abgelegt', begruendung: el.begruendung, vorfilter: 'Spam' }], new Date('2026-12-23T12:00:00Z'))).toEqual([]);
  });
  test('NEGATIV (18:00): Bestellbestätigung desselben Absenders ohne Abmelde-Kopf geht zur KI', async () => {
    const z = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-spam-'));
    speichereSpam(z, [eintrag()]);
    let aufrufe = 0;
    const ki: KiClient = async () => { aufrufe++; return { text: JSON.stringify({ relevant: true, begruendung: 'Bestellung', objekt: null, vorgang: { bestehend: null, titel: 'Bestellung Alkè' }, art: 'auftragsbestaetigung', fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] }, erwartet: null, bis: null, vorschlag: 'a', naechsterSchritt: '' }), tokensEin: 1, tokensAus: 1 }; };
    await verarbeite([{ ...mail('m-s3', 'news@alke.example'), titel: 'Ihre Bestellung 4711', kopf: {} } as Element], { zustand: z, regeln: STANDARD_REGELN, dokRegeln: STANDARD_DOK_REGELN, ki, kontext, deckelProStunde: null, jetzt: new Date('2026-12-23T09:00:00Z') });
    expect(aufrufe).toBeGreaterThan(0);
    expect(JSON.parse(fs.readFileSync(path.join(z, 'elemente.json'), 'utf-8'))['m-s3'].vorfilter).toBeUndefined();
  });
  test('NEGATIV: anderer Absender geht wie bisher zur KI', async () => {
    const z = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-spam-'));
    speichereSpam(z, [eintrag()]);
    let aufrufe = 0;
    const ki: KiClient = async () => { aufrufe++; return { text: JSON.stringify({ relevant: false, begruendung: 'Werbung', objekt: null, vorgang: null, art: 'werbung', fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] }, erwartet: null, bis: null, vorschlag: 'f', naechsterSchritt: '' }), tokensEin: 1, tokensAus: 1 }; };
    await verarbeite([mail('m-s2', 'info@anders.example')], { zustand: z, regeln: STANDARD_REGELN, dokRegeln: STANDARD_DOK_REGELN, ki, kontext, deckelProStunde: null, jetzt: new Date('2026-12-23T09:00:00Z') });
    expect(aufrufe).toBeGreaterThan(0);
  });
});

describe('Owner-Entscheidung „Spam“', () => {
  test('Eingabe, wirksam wie „unwichtig“, Lernschleife als Owner-Entscheidung', () => {
    expect(pruefeEingabe({ art: 'spam' }, '2026-12-22')).toEqual({ art: 'spam' });
    expect(entscheidungAktiv({ art: 'spam', zeit: 'x', von: 'dashboard:biko' }, '2026-12-22')).toBe(true);
    const e: any = { kennung: 'm-1', titel: 'Adventskalender', von: 'news@alke.example', status: 'abgelegt', ownerVorher: { status: 'netz' },
      bewertung: { relevant: false } };
    const k = korrekturAus(e, { art: 'spam' }, null, '2026-12-22T16:00:00Z')!;
    expect(k.entscheidung).toBe('unwichtig');
    expect(k.art).toBe('fehler');   // lag als Prüfposition vor dem Owner
    expect(k.befund).toContain('Spam');
  });
});

describe('statisch: Spam-Postfach nur verschieben', () => {
  test('kein Löschen, kein Markieren, kein Versand; original.ts bleibt nur lesend', () => {
    const t = fs.readFileSync(path.join(import.meta.dir, '..', 'spam-postfach.ts'), 'utf-8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(t).not.toMatch(/\/send\b|sendMail|createForward|\/forward\b|messageDelete|messageFlags(Add|Set|Remove)|\.append\(|mailboxCreate|expunge|method:\s*'DELETE'/);
    expect(t).toMatch(/messageMove/);
    const s = fs.readFileSync(path.join(import.meta.dir, '..', 'spam.ts'), 'utf-8');
    expect(s).not.toMatch(/mailto:.*fetch|sendMail|\/sendMail/);
  });
});

describe('Abmelde-Mail: Nachricht nur aus dem mailto-Kopf', () => {
  test('Adresse, Betreff, Text aus den Parametern; sonst „unsubscribe“ und leer; keine Kopfzeilen-Einschleusung', async () => {
    const { mailtoNachricht } = await import('../abmelde-mail.js');
    expect(mailtoNachricht('mailto:leave-123@list.example.org?subject=unsubscribe%20me&body=bye')).toEqual({ an: 'leave-123@list.example.org', betreff: 'unsubscribe me', text: 'bye' });
    expect(mailtoNachricht('mailto:u@x.example.com')).toEqual({ an: 'u@x.example.com', betreff: 'unsubscribe', text: '' });
    expect(mailtoNachricht('mailto:a@x.example.com,b@y.example.com?cc=c@z.example.com')!.an).toBe('a@x.example.com');
    expect(mailtoNachricht('mailto:u@x.example.com?subject=a%0D%0ABcc:%20opfer@z.example.com')!.betreff).not.toMatch(/[\r\n]/);
    expect(mailtoNachricht('mailto:keine-adresse')).toBeNull();
  });
  test('statisch: genau eine Sendefunktion, nur in abmelde-mail.ts; Empfänger nur aus dem Kopf', () => {
    const dir = path.join(import.meta.dir, '..');
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.ts') && x !== 'abmelde-mail.ts')) {
      const t = fs.readFileSync(path.join(dir, f), 'utf-8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      expect(`${f}: ${/sendMail|\/send\b|createTransport/.test(t)}`).toBe(`${f}: false`);
    }
    const a = fs.readFileSync(path.join(dir, 'abmelde-mail.ts'), 'utf-8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(a).toMatch(/export async function sendeAbmeldeMail\(zustand: string, kennung: string, actor: string,/);
    expect(a).not.toMatch(/\bcc:|\bbcc:|attachments|signatur/i);
  });
});

describe('Zweites Netz schweigt bei eindeutiger Werbung (Owner 22.12.2026 18:00)', () => {
  const massen = { 'list-unsubscribe': '<https://shop.example/u>' };
  const netz = (...g: string[]) => g.map((grund) => ({ grund }));
  test('nur alle drei Bedingungen zusammen; Bank, Behörde, Betrag bleiben', () => {
    expect(werbungStill({ relevant: false, kopf: massen, unvollstaendig: null, netz: netz('Frist/Datum mit Aufforderung', 'Beleg-Merkmal') })).toBe(true);
    expect(werbungStill({ relevant: false, kopf: massen, unvollstaendig: null, netz: netz('Relative Frist') })).toBe(true);
    expect(werbungStill({ relevant: true, kopf: massen, unvollstaendig: null, netz: netz('Relative Frist') })).toBe(false);
    expect(werbungStill({ relevant: false, kopf: {}, unvollstaendig: null, netz: netz('Relative Frist') })).toBe(false);
    expect(werbungStill({ relevant: false, kopf: massen, unvollstaendig: 'Anhang nicht gelesen: a.pdf', netz: netz('Relative Frist') })).toBe(false);
    for (const g of ['Bank/Versicherung', 'Behördenabsender', 'Behördenbezug', 'Betrag mit Rechnung/Mahnung', 'Vertrag/Kündigung']) {
      expect(werbungStill({ relevant: false, kopf: massen, unvollstaendig: null, netz: netz('Frist/Datum mit Aufforderung', g) })).toBe(false);
    }
  });
  test('Stundenlauf: Werbung mit Abmelde-Kopf still abgelegt, ohne Kopf Prüfposition', async () => {
    const kontext = { objekte: [], kontakte: [], fristen: [], vorgaben: [] };
    const ki: KiClient = async () => ({ text: JSON.stringify({ relevant: false, begruendung: 'Werbe-Newsletter', objekt: null, vorgang: null, art: 'information', fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] }, erwartet: null, bis: null, vorschlag: 'f', naechsterSchritt: '' }), tokensEin: 1, tokensAus: 1 });
    const m = (kennung: string, kopf: Record<string, string>): Element => ({ typ: 'mail', kennung, quelle: 'yahoo', datum: '2026-12-22T08:00:00Z',
      titel: 'Adventsaktion', von: 'news@shop.example', vonName: 'Shop', text: 'Nur bis 24.12.2026: bitten wir Sie, jetzt zu bestellen.',
      messageId: `<${kennung}@x>`, threadIds: [], ordner: 'INBOX', kopf } as Element);
    const z = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-werbung-'));
    const r = await verarbeite([m('m-w1', massen), m('m-w2', {})], { zustand: z, regeln: STANDARD_REGELN, dokRegeln: STANDARD_DOK_REGELN, ki, kontext, deckelProStunde: null, jetzt: new Date('2026-12-22T09:00:00Z') });
    const el = JSON.parse(fs.readFileSync(path.join(z, 'elemente.json'), 'utf-8'));
    expect(el['m-w1'].fehler ?? '').toBe('');
    expect(el['m-w1'].status).toBe('abgelegt');
    expect(el['m-w1'].begruendung).toContain('Netz schweigt');
    expect(el['m-w1'].netz.map((n: any) => n.grund)).toContain('Frist/Datum mit Aufforderung');
    expect(el['m-w2'].status).toBe('netz');
    expect(r.zaehler.netzEinzeln).toBe(1);
  });
});
