/**
 * Gesendete Antworten als Lernsignal (Owner-Freigabe 19.12.2026 06:28): KI-Einordnung je Empfänger, Vorrang bestehender
 * Kontakte, Widerspruch sichtbar, Gesundheitssperre, Merker, Hinweis in der Abruf-Lernschleife.
 */
import { describe, expect, test, beforeEach, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { kontakteLernen, empfaengerSammeln, leseEinordnung, uebernehmen, kontaktFuer } from '../kontakt-lernen.js';
import { ladeKorrekturen, passendeKorrekturen } from '../korrektur.js';
import type { KiClient } from '../ki.js';

const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), 'kontakt-lernen-'));
let zustand = '', relevanz = '';
const kontakte = () => JSON.parse(fs.readFileSync(relevanz, 'utf-8')).kontakte;
beforeEach(() => {
  const d = fs.mkdtempSync(path.join(wurzel, 'f-'));
  zustand = path.join(d, 'sekretariat');
  relevanz = path.join(d, 'relevanz.json');
  fs.writeFileSync(relevanz, JSON.stringify({ version: 1, ownerAdressen: ['owner@yahoo.example'], kontakte: [
    { name: 'Doris (Buchhaltung)', absender: '^doris@firma\\.example$' },
    { name: 'Klaus (persönlich)', absender: '^klaus@web\\.example$', persoenlich: true },
  ] }, null, 2));
});
afterAll(() => fs.rmSync(wurzel, { recursive: true, force: true }));

const mail = (an: string[], betreff: string, zeit = '2026-12-18T09:00:00Z', text?: string) =>
  ({ postfach: 'owner@yahoo.example', mailId: `<${betreff.replace(/\W/g, '')}-${zeit}@x>`, betreff, an, zeit, ...(text ? { text } : {}) });

/** KI-Attrappe: antwortet je Adresse aus einer Tabelle und merkt sich, was sie gesehen hat. */
function attrappe(tabelle: Record<string, { art: string; sicher?: boolean; name?: string }>) {
  const gesehen: string[] = [];
  const ki: KiClient = async (_s, nutzer) => {
    gesehen.push(nutzer);
    const adressen = [...nutzer.matchAll(/^Adresse: (\S+)$/gm)].map((m) => m[1]);
    return { text: JSON.stringify(adressen.map((a) => ({ adresse: a, name: tabelle[a]?.name ?? null, art: tabelle[a]?.art ?? 'sonstiges',
      sicher: tabelle[a]?.sicher ?? true, begruendung: 'Test' }))), tokensEin: 1000, tokensAus: 100 };
  };
  return { ki, gesehen };
}

describe('rein', () => {
  test('Empfänger sammeln: eigene Adressen und bikolino.com zählen nicht, Name<Adresse> wird gelöst', () => {
    const g = empfaengerSammeln([mail(['Elvis <Freund@Example.org>', 'owner@yahoo.example', 'x@bikolino.com', 'unsubscribe-45745e2f@mail10.example', 'noreply@shop.example'], 'Re: Greetings')],
      (a) => a === 'owner@yahoo.example' || a.endsWith('@bikolino.com'));
    expect([...g.keys()]).toEqual(['freund@example.org']);
  });
  test('KI-Antwort: nur angefragte Adressen und bekannte Arten', () => {
    const r = leseEinordnung('Hier: [{"adresse":"a@x.de","art":"persoenlich","sicher":true,"name":"null"},{"adresse":"b@x.de","art":"quatsch"},{"adresse":"c@x.de","art":"behoerde"}]',
      new Set(['a@x.de', 'b@x.de']));
    expect(r).toEqual([{ adresse: 'a@x.de', name: null, art: 'persoenlich', sicher: true, begruendung: '' }]);
  });
  test('Vorrang: bestätigter Kontakt wird nie geändert; Widerspruch persönlich/geschäftlich wird gemeldet', () => {
    const u = uebernehmen(relevanz, [
      { adresse: 'klaus@web.example', name: 'Klaus', art: 'geschaeftlich', sicher: true, begruendung: 'Rechnung' },
      { adresse: 'doris@firma.example', name: 'Doris', art: 'geschaeftlich', sicher: true, begruendung: 'passt' },
      { adresse: 'neu@x.example', name: null, art: 'dienstleister', sicher: false, begruendung: 'unklar' },
    ], new Map(), '2026-12-19T07:00:00Z');
    expect(u.neu.map((x) => x.kontakt)).toEqual([{ name: 'neu@x.example (vermutlich Dienstleister)', absender: '^neu@x\\.example$', art: 'dienstleister',
      herkunft: 'aus gesendeter Antwort vom 19.12.2026', lernsignal: true, vermutlich: true }]);
    expect(u.unsicher.length).toBe(1);
    expect(u.widerspruch).toMatchObject([{ adresse: 'klaus@web.example', bisher: 'persönlich', lernsignal: 'geschäftlich' }]);
    expect(kontakte().slice(0, 2)).toEqual([{ name: 'Doris (Buchhaltung)', absender: '^doris@firma\\.example$' },
      { name: 'Klaus (persönlich)', absender: '^klaus@web\\.example$', persoenlich: true }]);
  });
});

describe('kontakteLernen', () => {
  test('Freund aus „Re: Greetings“: Kontakt persönlich mit Herkunft, Hinweis greift bei seiner nächsten Post', async () => {
    const { ki } = attrappe({ 'monti@gmail.example': { art: 'persoenlich', name: 'Elvis' }, 'amt@stadt.example': { art: 'behoerde', name: 'Stadt' } });
    const r = await kontakteLernen({ zustand, relevanz, ki, eingang: async (a) => a.startsWith('monti') ? [{ titel: 'Greetings', datum: '2026-12-18T02:51:00Z' }] : [],
      mails: [mail(['monti@gmail.example'], 'Re: Greetings', '2026-12-18T09:00:00Z', 'Hi Elvis, thanks!'), mail(['amt@stadt.example'], 'Grundsteuer MG24', '2026-11-02T10:00:00Z')],
      jetzt: new Date('2026-12-19T07:00:00Z') });
    expect(r.neu.length).toBe(2);
    const elvis = kontaktFuer('monti@gmail.example', kontakte());
    expect(elvis).toMatchObject({ name: 'Elvis (persönlich/Freund)', persoenlich: true, art: 'persoenlich', lernsignal: true, herkunft: 'aus gesendeter Antwort vom 18.12.2026' });
    expect(kontaktFuer('amt@stadt.example', kontakte())).toMatchObject({ art: 'behoerde', herkunft: 'aus gesendeter Antwort vom 02.11.2026' });
    expect(kontaktFuer('amt@stadt.example', kontakte())!.persoenlich).toBeUndefined();
    expect(r.unsicher.length).toBe(0);
    const hinweise = passendeKorrekturen(ladeKorrekturen(zustand), { titel: 'Happy New Year', von: 'monti@gmail.example', text: 'Hi Jürgen' });
    expect(hinweise[0]).toContain('monti@gmail.example');
    expect(hinweise[0]).toContain('kein Handlungsbedarf');
  });

  test('Merker: dieselben Mails werden nicht zweimal angefragt; bestätigte Kontakte gehen nicht an die KI', async () => {
    const { ki, gesehen } = attrappe({ 'a@x.example': { art: 'dienstleister' }, 'z@x.example': { art: 'sonstiges' } });
    const mails = [mail(['a@x.example', 'doris@firma.example', 'z@x.example'], 'Angebot')];
    const r = await kontakteLernen({ zustand, relevanz, ki, eingang: async () => [], mails });
    expect(r.neu.map((x) => x.kontakt.name)).toEqual(['a@x.example (Dienstleister)']);
    expect(gesehen.length).toBe(1);
    expect(gesehen[0]).not.toContain('doris@firma.example');
    await kontakteLernen({ zustand, relevanz, ki, eingang: async () => [], mails });
    expect(gesehen.length).toBe(1);
  });

  test('Gesundheitssperre: ein Empfängerblock mit Gesundheitsbezug geht nicht an die KI', async () => {
    const { ki, gesehen } = attrappe({});
    const r = await kontakteLernen({ zustand, relevanz, ki, eingang: async () => [],
      mails: [mail(['praxis@arzt.example'], 'Befund und Diagnose Ihrer Blutuntersuchung')] });
    expect(r.gesundheit).toEqual(['praxis@arzt.example']);
    expect(gesehen.length).toBe(0);
  });

  test('Probe schreibt nichts; KI-Fehler setzt keinen Merker (nächster Lauf fragt erneut)', async () => {
    const vorher = fs.readFileSync(relevanz, 'utf-8');
    const { ki } = attrappe({ 'b@x.example': { art: 'mieter' } });
    const p = await kontakteLernen({ zustand, relevanz, ki, eingang: async () => [], mails: [mail(['b@x.example'], 'Nebenkosten')], schreiben: false });
    expect(p.neu.length).toBe(1);
    expect(fs.readFileSync(relevanz, 'utf-8')).toBe(vorher);
    const kaputt: KiClient = async () => { throw new Error('KI-Sperre: Guthaben'); };
    const f = await kontakteLernen({ zustand, relevanz, ki: kaputt, eingang: async () => [], mails: [mail(['b@x.example'], 'Nebenkosten')] });
    expect(f.fehler.length).toBe(1);
    expect(fs.existsSync(path.join(zustand, 'kontakt-lernen-geprueft.json'))).toBe(false);
  });

  test('eigener Lernkontakt darf sich mit neuen Mails ändern (ergänzt), Owner-Kontakt nie', async () => {
    await kontakteLernen({ zustand, relevanz, ki: attrappe({ 'c@x.example': { art: 'geschaeftlich' } }).ki, eingang: async () => [], mails: [mail(['c@x.example'], 'Projekt')] });
    const r = await kontakteLernen({ zustand, relevanz, ki: attrappe({ 'c@x.example': { art: 'persoenlich' } }).ki, eingang: async () => [],
      mails: [mail(['c@x.example'], 'Geburtstagsgrüße', '2026-12-19T06:00:00Z')], jetzt: new Date('2026-12-19T07:00:00Z') });
    expect(r.ergaenzt.length).toBe(1);
    expect(kontaktFuer('c@x.example', kontakte())).toMatchObject({ art: 'persoenlich', persoenlich: true });
  });

  test('unsicher persönlich: nur „vermutlich“, kein persönlich-Kennzeichen, kein Lernhinweis; später sicher → aufgewertet; eigene Adresse nie', async () => {
    const r = await kontakteLernen({ zustand, relevanz, ki: attrappe({ 'freundin@web.example': { art: 'familie', sicher: false, name: 'Ines' } }).ki,
      eingang: async () => [], mails: [mail(['freundin@web.example', 'ich@gmail.example'], 'Weihnachten')], eigeneAdressen: ['ich@gmail.example'],
      jetzt: new Date('2026-12-19T07:00:00Z') });
    expect(r.neu.map((x) => x.adresse)).toEqual(['freundin@web.example']);
    expect(kontaktFuer('freundin@web.example', kontakte())).toMatchObject({ name: 'Ines (vermutlich Familie)', vermutlich: true });
    expect(kontaktFuer('freundin@web.example', kontakte())!.persoenlich).toBeUndefined();
    expect(ladeKorrekturen(zustand).length).toBe(0);
    const s2 = await kontakteLernen({ zustand, relevanz, ki: attrappe({ 'freundin@web.example': { art: 'familie', name: 'Ines' } }).ki,
      eingang: async () => [], mails: [mail(['freundin@web.example'], 'Frohes Fest, Deine Ines', '2026-12-19T06:30:00Z')], jetzt: new Date('2026-12-19T07:00:00Z') });
    expect(s2.ergaenzt.length).toBe(1);
    expect(kontaktFuer('freundin@web.example', kontakte())).toMatchObject({ name: 'Ines (Familie)', persoenlich: true });
    expect(kontaktFuer('freundin@web.example', kontakte())!.vermutlich).toBeUndefined();
    expect(ladeKorrekturen(zustand).length).toBe(1);
  });
});
