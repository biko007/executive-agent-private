import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  bestimmeAbsender, persoenlicheNamen, hansDampfPostfach, entwurfZiel, absenderZeile, brauchtEntwurf,
  SIGNATUR_B, OWNER_POSTFACH, HANS_DAMPF_ANZEIGE,
} from '../index.js';
import { legeEntwurfAn, baueNachricht, entwurfHtml } from '../entwurf.js';
import { pruefeBewertung } from '../../sekretariat/schema.js';
import { absenderVermerk } from '../../sekretariat/bericht.js';
import { zuordnungsFragen } from '../../sekretariat/vorbriefing.js';
import { wendeAn } from '../../sekretariat/korrektur.js';
import { kopfblockLesen, ergebnisNachricht, absenderNormal } from '../../report-telegram/index.js';

describe('bestimmeAbsender — Regel A/B (Owner 28.11.2026)', () => {
  test('Standard ist B (Routine: Beleg nachfordern beim Shop)', () => {
    expect(bestimmeAbsender({ titel: 'Rechnung fehlt zu Bestellung 4711', gegenueber: 'service@shop.example' }))
      .toEqual({ kategorie: 'B', grund: 'Routine (Standard)' });
  });
  test.each([
    ['Finanzamt Tuttlingen Rückfrage Umsatzsteuer', 'Behörde'],
    ['Kündigung Wartungsvertrag Heizung', 'Vertrag/Kündigung'],
    ['Rechtsanwalt Schreiben Mietsache', 'Anwalt/Notar'],
    ['Kreissparkasse Darlehen Zinsbindung', 'Bank'],
    ['Gesellschafterbeschluss La Perla', 'Vermögen'],
    ['MG24 Mieterhöhung W3', 'Mieter'],
    ['N24 Grundsteuerbescheid 2025', 'Behörde'],
    ['ZZ5 wasserrechtliche Genehmigung', 'Behörde'],
    ['privat Trauerkarten Bestellung', 'Familie/persönlich'],
    ['Wartungsvertrag Aufzug Verlängerung', 'Vertrag/Kündigung'],
    ['Postbank Kontoauszug', 'Bank'],
    ['MG24 EWaermeG Nachweis an die Stadt', 'Behörde'],
    ['Mietzahlung März fehlt W3', 'Mieter'],
  ])('A: %s → %s', (titel, grund) => {
    expect(bestimmeAbsender({ titel })).toEqual({ kategorie: 'A', grund });
  });
  test('Art bescheid/vertrag/kuendigung ist immer A', () => {
    expect(bestimmeAbsender({ titel: 'Schreiben', art: 'bescheid' }).kategorie).toBe('A');
    expect(bestimmeAbsender({ titel: 'Schreiben', art: 'kuendigung' }).kategorie).toBe('A');
  });
  test('persönliche Beziehung (Mieter, Familie) im Gegenüber → A', () => {
    expect(bestimmeAbsender({ titel: 'Termin', gegenueber: 'Rudolf Beispiel <r@x.de>', persoenlich: ['Rudolf Beispiel'] }))
      .toEqual({ kategorie: 'A', grund: 'persönliche Beziehung' });
    /* Kurze Namen treffen nicht zufällig. */
    expect(bestimmeAbsender({ titel: 'Termin Abo', persoenlich: ['Abo'] }).kategorie).toBe('B');
  });
  test('Allerweltswörter treffen nicht: Ankündigung, Vertragsnummer, Stadtwerke, Gemeindewerke, Datenbank', () => {
    for (const titel of ['Ankündigung Wartungstermin', 'Rechnung Vertragsnummer 4711', 'Stadtwerke Abschlag', 'Gemeindewerke Zählerablesung', 'Datenbank-Backup Hinweis'])
      expect(bestimmeAbsender({ titel }).kategorie).toBe('B');
  });
  test('Art bescheid schlägt die Intern-Regel (Doris leitet Steuerbescheid weiter)', () => {
    expect(bestimmeAbsender({ titel: 'WG: Steuerbescheid', gegenueber: 'doris.x@bikolino.com', art: 'bescheid' }).kategorie).toBe('A');
  });
  test('Funktionspostfächer zählen nicht als Mitarbeiter', () => {
    expect(bestimmeAbsender({ titel: 'Finanzamt', gegenueber: 'data@bikolino.com' }).kategorie).toBe('A');
  });
  test('Erinnerung an Doris (intern, bikolino.com) bleibt B — auch bei Finanzamt-Thema', () => {
    expect(bestimmeAbsender({ titel: 'Finanzamt-Rückfrage Sängerheim', gegenueber: 'Doris <doris.x@bikolino.com>' }))
      .toEqual({ kategorie: 'B', grund: 'intern (Mitarbeiter)' });
  });
  test('Nur Titel und Gegenüber zählen, nicht der Mailtext (IBAN/Bank steht überall)', () => {
    expect(bestimmeAbsender({ titel: 'Lieferschein fehlt', gegenueber: 'info@handwerk.example' } as any).kategorie).toBe('B');
  });
  test('KI-Einschätzung A gilt, wenn keine Regel B erzwingt', () => {
    expect(bestimmeAbsender({ titel: 'Einladung Abendessen', ki: 'A' })).toEqual({ kategorie: 'A', grund: 'KI-Einschätzung' });
  });
  test('Owner-Umstufung hat Vorrang vor allem', () => {
    expect(bestimmeAbsender({ titel: 'Finanzamt', owner: 'B' })).toEqual({ kategorie: 'B', grund: 'Owner-Umstufung' });
    expect(bestimmeAbsender({ titel: 'Beleg nachfordern', owner: 'A' }).kategorie).toBe('A');
  });
  test('persoenlicheNamen aus den Kontaktzeilen: Mieter mit Nachname, Lieferanten nicht', () => {
    expect(persoenlicheNamen(['Anna Muster — Mieter N24 W6', 'SWT — Dienstleister/Lieferant (N24)']).sort())
      .toEqual(['Anna Muster', 'Muster']);
    /* Firmen, Behörden und der Owner als Mieter werden keine Suchwörter. */
    expect(persoenlicheNamen(['Müller Haustechnik GmbH — Mieter MG24 G1', 'Stadt Tuttlingen — Mieter N24 TG', 'Jürgen Bickel — Mieter S28 W1'])).toEqual([]);
  });
});

describe('Ziel des Entwurfs', () => {
  test('Postfach aus HANS_DAMPF_POSTFACH, sonst null', () => {
    expect(hansDampfPostfach(() => 'Hans.Dampf@bikolino.com')).toBe('hans.dampf@bikolino.com');
    expect(hansDampfPostfach(() => '')).toBeNull();
    expect(hansDampfPostfach(() => 'kein-postfach')).toBeNull();
  });
  test('A: Owner-Postfach, keine Signatur, kein BCC', () => {
    expect(entwurfZiel('A', 'hans.dampf@bikolino.com')).toEqual({ kategorie: 'A', kennzeichnung: 'A', postfach: OWNER_POSTFACH, bcc: [], signatur: null });
  });
  test('B mit Postfach: Hans-Dampf-Postfach, Owner in BCC, Signatur B', () => {
    const z = entwurfZiel('B', 'hans.dampf@bikolino.com');
    expect(z).toMatchObject({ kennzeichnung: 'B', postfach: 'hans.dampf@bikolino.com', bcc: [OWNER_POSTFACH] });
    expect(z.signatur).toBe(SIGNATUR_B);
  });
  test('B ohne Postfach: Owner-Postfach, „B (Postfach fehlt)"', () => {
    const z = entwurfZiel('B', null);
    expect(z.kennzeichnung).toBe('B (Postfach fehlt)');
    expect(z.postfach).toBe(OWNER_POSTFACH);
    expect(absenderZeile(z.kennzeichnung)).toBe('Absender: B (Postfach fehlt)');
  });
  test('Signatur B: genau eine Zeile „Hans Dampf – Agent von Jürgen Bickel" (Owner 29.11.2026)', () => {
    expect(SIGNATUR_B).toEqual(['Hans Dampf – Agent von Jürgen Bickel']);
    // keine Rückfragen-Umleitung an den Owner: Antworten gehen an hans.dampf@
    expect(SIGNATUR_B.join(' ')).not.toContain(OWNER_POSTFACH);
    expect(HANS_DAMPF_ANZEIGE).toBe('Hans Dampf – Agent von Jürgen Bickel');
  });
  test('Entwurf nur bei Vorschlag c und e', () => {
    expect(['a', 'b', 'c', 'd', 'e', 'f'].filter(brauchtEntwurf)).toEqual(['c', 'e']);
  });
});

describe('Entwurf anlegen — nur Entwurf, nie senden', () => {
  const auftrag = { absender: 'B' as const, an: ['service@shop.example'], betreff: 'Rechnung zu Bestellung 4711', text: 'Guten Tag,\n\nbitte senden Sie die Rechnung.' };

  test('B mit Postfach: POST /users/hans.dampf/messages, BCC Owner, Kategorie, Signatur, from Hans Dampf', async () => {
    const aufrufe: Array<{ url: string; body: any }> = [];
    const r = await legeEntwurfAn(auftrag, { hansDampf: 'hans.dampf@bikolino.com',
      post: async (url, body) => { aufrufe.push({ url, body }); return { id: 'AAA', isDraft: true }; } });
    expect(aufrufe).toHaveLength(1);
    expect(aufrufe[0].url).toBe('https://graph.microsoft.com/v1.0/users/hans.dampf%40bikolino.com/messages');
    expect(aufrufe[0].url).not.toMatch(/send/i);
    expect(aufrufe[0].body.bccRecipients).toEqual([{ emailAddress: { address: OWNER_POSTFACH } }]);
    expect(aufrufe[0].body.categories).toEqual(['Absender B']);
    expect(aufrufe[0].body.from.emailAddress.address).toBe('hans.dampf@bikolino.com');
    expect(aufrufe[0].body.from.emailAddress.name).toBe('Hans Dampf – Agent von Jürgen Bickel');
    expect(aufrufe[0].body.replyTo).toBeUndefined(); // Antworten an hans.dampf@, nicht an den Owner
    expect(aufrufe[0].body.body.content).toContain('Hans Dampf – Agent von Jürgen Bickel');
    expect(aufrufe[0].body.body.content).not.toContain('KI');
    expect(r).toMatchObject({ id: 'AAA', zeile: 'Absender: B' });
  });
  test('B ohne Postfach: Owner-Postfach, Kategorie „Absender B (Postfach fehlt)", kein from', async () => {
    let url = ''; let body: any;
    const r = await legeEntwurfAn(auftrag, { hansDampf: null, post: async (u, b) => { url = u; body = b; return { id: 'BBB' }; } });
    expect(url).toContain(encodeURIComponent(OWNER_POSTFACH));
    expect(body.categories).toEqual(['Absender B (Postfach fehlt)']);
    expect(body.from).toBeUndefined();
    expect(body.bccRecipients).toEqual([]);
    expect(r.zeile).toBe('Absender: B (Postfach fehlt)');
  });
  test('A als Antwort im Strang: createReply im Owner-Postfach, ohne Signatur B', async () => {
    let url = ''; let body: any;
    await legeEntwurfAn({ ...auftrag, absender: 'A', antwortAuf: 'X1' }, { hansDampf: 'hans.dampf@bikolino.com',
      post: async (u, b) => { url = u; body = b; return { id: 'CCC' }; } });
    expect(url).toMatch(/\/messages\/X1\/createReply$/);
    expect(body.message.categories).toEqual(['Absender A']);
    expect(body.message.body.content).not.toContain('Hans Dampf');
  });
  test('B im Hans-Dampf-Postfach kann nicht im Owner-Strang antworten', async () => {
    await expect(legeEntwurfAn({ ...auftrag, antwortAuf: 'X1' }, { hansDampf: 'hans.dampf@bikolino.com', post: async () => ({ id: 'x' }) }))
      .rejects.toThrow('Antwort im Strang');
  });
  test('Probe: nichts aufgerufen; ungültige Adresse abgelehnt', async () => {
    let n = 0;
    const r = await legeEntwurfAn(auftrag, { hansDampf: null, probe: true, post: async () => { n++; return { id: 'x' }; } });
    expect(n).toBe(0);
    expect(r.id).toBe('');
    await expect(legeEntwurfAn({ ...auftrag, an: ['kaputt'] }, { hansDampf: null, probe: true })).rejects.toThrow('keine gültige Adresse');
  });
  test('Graph meldet isDraft=false → Fehler statt stiller Erfolg', async () => {
    await expect(legeEntwurfAn(auftrag, { hansDampf: null, post: async () => ({ id: 'x', isDraft: false }) })).rejects.toThrow('keinen Entwurf');
  });
  test('HTML: Text maskiert, Signatur angehängt', () => {
    expect(entwurfHtml('a < b\n\nZeile', SIGNATUR_B)).toContain('a &lt; b');
    expect(baueNachricht(auftrag, entwurfZiel('A', null)).categories).toEqual(['Absender A']);
  });
  test('statisch: kein Versandaufruf im Modul und im Skript', () => {
    const wurzel = path.resolve(import.meta.dir, '..', '..', '..', '..');
    for (const f of ['src/modules/absender/entwurf.ts', 'src/modules/absender/index.ts', 'scripts/mail-entwurf.ts']) {
      const code = fs.readFileSync(path.join(wurzel, f), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(code).not.toMatch(/sendMail|\/send\b|nodemailer|smtp/i);
    }
  });
});

describe('Kennzeichnung in Sekretariat, Briefing und Report', () => {
  const v = (x: any) => ({ kennung: 'v-12345678', kurz: 'Shop-Rechnung-Beispiel', titel: 'Shop Rechnung', objekt: null, status: 'offen',
    erstellt: '', aktualisiert: '', frist: null, vorschlag: 'c', naechsterSchritt: 'Beleg nachfordern', begruendung: '', elemente: [], ...x });

  test('Schema übernimmt absender A/B, sonst null', () => {
    const basis = { relevant: true, begruendung: 'x', objekt: null, vorgang: { bestehend: null, titel: 'T' }, art: 'anfrage', vorschlag: 'c', naechsterSchritt: 's' };
    expect((pruefeBewertung({ ...basis, absender: 'A' }) as any).wert.absender).toBe('A');
    expect((pruefeBewertung({ ...basis, absender: 'X' }) as any).wert.absender).toBeNull();
  });
  test('Vermerk nur bei c/e; ohne Einstufung B; Owner-Umstufung gewinnt', () => {
    expect(absenderVermerk(v({ vorschlag: 'a' }), null)).toBe('');
    expect(absenderVermerk(v({}), null)).toBe('Absender: B (Postfach fehlt)');
    expect(absenderVermerk(v({}), 'hans.dampf@bikolino.com')).toBe('Absender: B');
    expect(absenderVermerk(v({ absender: 'B', absenderOwner: 'A' }), null)).toBe('Absender: A');
  });
  test('Zuordnungsfragen im Briefing tragen den Absender', () => {
    const f = zuordnungsFragen([v({ absender: 'A' })] as any);
    expect(f[0].frage).toContain('Antwortentwurf · Absender: A – Beleg nachfordern');
  });
  test('Korrektur aenderung.absender stuft dauerhaft um', () => {
    const liste: any[] = [v({ absender: 'B' })];
    expect(wendeAn(liste, { zeit: 'z', quelle: 'q', art: 'fehler', bezug: [], befund: 'b', aenderung: { vorgang: 'v-12345678', absender: 'A' } }, 'z')).toBe(true);
    expect(liste[0]).toMatchObject({ absender: 'A', absenderOwner: 'A', absenderGrund: 'Owner-Umstufung' });
  });
  test('Reportkopf: absender: wird gelesen und in Telegram gezeigt; fehlt er bei Entwurf → Warnung', () => {
    const mit = kopfblockLesen('---\ntitel: T\nstatus: aktion\naktion: "Entwurf in Outlook prüfen und senden"\nbetreff: "X"\nabsender: B (Postfach fehlt)\n---\n');
    expect(mit.absender).toBe('B (Postfach fehlt)');
    expect(ergebnisNachricht(mit, 'report-x.md')).toContain('Absender: B (Postfach fehlt)');
    const ohne = kopfblockLesen('---\ntitel: T\nstatus: aktion\naktion: "Entwurf in Outlook prüfen und senden"\nbetreff: "X"\n---\n');
    expect(ergebnisNachricht(ohne, 'report-x.md')).toContain('Kopfzeile „absender:“ fehlt');
    expect(absenderNormal('"a"')).toBe('A');
    expect(absenderNormal('C')).toBeUndefined();
  });
});

describe('Altbestand ohne Einstufung', () => {
  test('Vorgang ohne absender: Regel auf den Titel (Finanzamt → A, Shop → B)', () => {
    const v = (titel: string) => ({ vorschlag: 'c', titel } as any);
    expect(absenderVermerk(v('Firmen Finanzamt-Rückfrage Sängerheim'), null)).toBe('Absender: A');
    expect(absenderVermerk(v('Shop Rechnung fehlt'), null)).toBe('Absender: B (Postfach fehlt)');
  });
});

import { hansDampfEingang, htmlText, HANS_DAMPF_QUELLE } from '../eingang.js';

describe('Eingang hans.dampf@ (nur lesend)', () => {
  test('liest den Posteingang seit Stichtag per GET, überspringt Bekanntes, Text aus HTML', async () => {
    const urls: string[] = [];
    const get = async (u: string) => { urls.push(u); return { value: [
      { internetMessageId: '<a@x>', conversationId: 'K1', subject: 'Re: Rechnung', from: { emailAddress: { address: 'Shop@Example.com', name: 'Shop' } },
        receivedDateTime: '2026-11-29T08:00:00Z', body: { contentType: 'html', content: '<p>Anbei&nbsp;die Rechnung</p>' } },
      { internetMessageId: '<b@x>', subject: 'alt', from: {}, receivedDateTime: '2026-11-29T07:00:00Z', body: { contentType: 'text', content: 'x' } },
      { subject: 'ohne ID' },
    ] }; };
    const bekannt = (k: string) => k === kurzIdTest('<b@x>');
    const e = await hansDampfEingang(get, 'hans.dampf@bikolino.com', '2026-11-26T00:00:00.000Z', bekannt);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain('/users/hans.dampf%40bikolino.com/mailFolders/inbox/messages');
    expect(decodeURIComponent(urls[0])).toContain('receivedDateTime ge 2026-11-26T00:00:00.000Z');
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ quelle: HANS_DAMPF_QUELLE, von: 'shop@example.com', text: 'Anbei die Rechnung', threadIds: ['K1'] });
  });
  test('htmlText entfernt Skripte und Tags', () => {
    expect(htmlText('<style>x</style><b>Hallo</b><br>Welt')).toBe('Hallo\nWelt');
  });
  test('statisch: Eingang nutzt nur GET', () => {
    const code = fs.readFileSync(path.resolve(import.meta.dir, '..', 'eingang.ts'), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(code).not.toMatch(/graphPost|graphRequest|graphDelete|method\s*:|\/move\b|\/send\b|sendMail|createReply/i);
  });
});

import { kurzId as kurzIdTest } from '../../mail-register/relevanz.js';
