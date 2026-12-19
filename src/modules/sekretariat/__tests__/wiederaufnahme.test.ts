/**
 * Befund 19.12.2026 (Owner-Screenshot „Nicht zugeordnet“): 17 Eingänge vom 18.12. standen auf „KI 3× nicht bewertbar“,
 * Ursache Anthropic-Monatslimit vor dem Guthaben-Alarm. Belegt hier:
 *   - nur Sperrfolgen werden wieder aufgenommen (alter und neuer Fehlertext), gewöhnliche KI-Fehler nicht,
 *   - der Lauf bewertet sie neu (Werbung → still abgelegt, nicht „zu prüfen“),
 *   - Antworten nur an persönliche Kontakte stehen nicht unter „Nicht zugeordnet“.
 */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verarbeite, ladeSpeicher, type Element, type KiClient, type Bewertung } from '../index.js';
import { sperrFolge, sperrFolgenHolen } from '../wiederaufnahme.js';
import { nurPersoenlich, persoenlicheMuster } from '../nicht-zugeordnet.js';
import { STANDARD_REGELN } from '../../mail-register/relevanz.js';
import { STANDARD_DOK_REGELN } from '../../doc-register/relevanz.js';

const ALT = 'Anthropic 400: {"type":"error","error":{"type":"invalid_request_error","message":"You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC."}}';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sek-wiederauf-'));
const stand = (teil: Record<string, unknown> = {}): any => ({ kennung: 'm-w0000001', typ: 'mail', quelle: 'yahoo', datum: '2026-12-18T02:51:28Z',
  titel: 'Greetings', von: 'freund@example.org', status: 'netz', fehler: ALT, messageId: '<w1@x>', threadIds: [], ...teil });

describe('sperrFolge: nur Post, die an einer KI-Sperre scheiterte', () => {
  test('alter Fehlertext (Monatslimit, Guthaben) und neuer Sperrtext → ja', () => {
    expect(sperrFolge(stand())).toBe(true);
    expect(sperrFolge(stand({ fehler: 'Anthropic 400: {"error":{"message":"Your credit balance is too low to access the Anthropic API."}}' }))).toBe(true);
    expect(sperrFolge(stand({ fehler: 'KI-Sperre (Monatslimit erreicht): Anthropic 400: …' }))).toBe(true);
  });
  test('gewöhnlicher KI-Fehler, schon bewertet, anderer Status → nein', () => {
    expect(sperrFolge(stand({ fehler: 'Antwort ist kein JSON' }))).toBe(false);
    expect(sperrFolge(stand({ fehler: 'Anthropic 529: overloaded' }))).toBe(false);
    expect(sperrFolge(stand({ bewertung: { relevant: false } }))).toBe(false);
    expect(sperrFolge(stand({ status: 'abgelegt' }))).toBe(false);
    expect(sperrFolge(stand({ fehler: null }))).toBe(false);
  });
  test('Holen: Original wird zum Element; nicht abrufbar → bleibt für den nächsten Lauf', async () => {
    const els = { a: stand(), b: stand({ kennung: 'm-w0000002', datum: '2026-12-18T01:00:00Z' }), c: stand({ kennung: 'm-w0000003', fehler: 'kein JSON' }) };
    const r = await sperrFolgenHolen(els, async (st) => {
      if (st.kennung === 'm-w0000002') throw new Error('Postfach vorübergehend nicht erreichbar');
      return { titel: 'Greetings', von: 'Freund@Example.org', text: 'Hi Jürgen, greetings!', anhaenge: [] };
    });
    expect(r.offen).toBe(2);
    expect(r.elemente.map((e) => e.kennung)).toEqual(['m-w0000001']);
    expect(r.elemente[0]).toMatchObject({ typ: 'mail', von: 'freund@example.org', text: 'Hi Jürgen, greetings!', messageId: '<w1@x>' });
    expect(r.fehler[0]).toContain('m-w0000002');
  });
});

describe('Lauf nimmt Sperrfolgen wieder auf', () => {
  const bew = (teil: Partial<Bewertung>): Bewertung => ({
    relevant: false, begruendung: 'Werbung ohne Handlungsbedarf', objekt: null, vorgang: { bestehend: null, titel: '' }, art: 'sonstiges',
    fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] }, erwartet: null, bis: null, vorschlag: 'f', naechsterSchritt: '', ...teil,
  } as Bewertung);
  const mail = (k: string, titel: string, text: string): Element => ({ typ: 'mail', kennung: k, quelle: 'yahoo', datum: '2026-12-18T05:00:00Z',
    titel, von: 'news@shop.example', text, messageId: `<${k}@x>`, threadIds: [], ordner: 'Posteingang', kopf: {} } as Element);

  test('drei gesperrte Läufe alter Art → netz; nach Wiederaufnahme bewertet und still abgelegt, Versuche zurückgesetzt', async () => {
    const z = tmp();
    const e = mail('m-w0000010', 'Bis 21.12. bestellen', 'Unser Weihnachtsangebot');
    /* Zustand wie am 18.12.: KI-Fehler mit altem Text, dreimal → „KI 3× nicht bewertbar“. */
    const gesperrt: any = async () => { throw new Error(ALT); };
    const deps = (ki: KiClient, jetzt: string) => ({ zustand: z, regeln: STANDARD_REGELN, dokRegeln: STANDARD_DOK_REGELN, ki,
      kontext: { objekte: [], kontakte: [], fristen: [], vorgaben: [] }, deckelProStunde: null as number | null, jetzt: new Date(jetzt) });
    for (const t of ['2026-12-18T05:07:00Z', '2026-12-18T06:07:00Z', '2026-12-18T07:07:00Z']) {
      const s0: any = ladeSpeicher(z).elemente[e.kennung];
      /* Der alte Client lieferte den Sperrtext als gewöhnlichen Fehler (ohne „KI-Sperre“-Marke). */
      if (!s0 || s0.status !== 'netz') await verarbeite([e], deps(gesperrt, t));
    }
    const vorher: any = ladeSpeicher(z).elemente[e.kennung];
    expect(vorher.status).toBe('netz');
    expect(vorher.begruendung).toContain('nicht bewertbar');
    const aufrufe: string[] = [];
    const ki: any = async (_s: string, n: string) => { aufrufe.push(n); return { text: JSON.stringify(bew({})), tokensEin: 1, tokensAus: 1 }; };
    const r = await verarbeite([e], deps(ki, '2026-12-19T07:07:00Z'));
    expect(aufrufe.length).toBe(1);
    const st: any = ladeSpeicher(z).elemente[e.kennung];
    expect(st.status).toBe('abgelegt');
    expect(st.versuche).toBe(0);
    expect(st.kette.wiederaufnahme).toBe('2026-12-19T07:07:00.000Z');
    expect(r.einzeln.length).toBe(0);
  });

  test('gewöhnlich gescheiterte Post (kein Sperrtext) bleibt Einzelmeldung', async () => {
    const z = tmp();
    const e = mail('m-w0000011', 'Hallo', 'Text');
    const kaputt: any = async () => ({ text: 'kein json', tokensEin: 1, tokensAus: 1 });
    const deps = (ki: KiClient, jetzt: string) => ({ zustand: z, regeln: STANDARD_REGELN, dokRegeln: STANDARD_DOK_REGELN, ki,
      kontext: { objekte: [], kontakte: [], fristen: [], vorgaben: [] }, deckelProStunde: null as number | null, jetzt: new Date(jetzt) });
    for (const t of ['2026-12-18T05:07:00Z', '2026-12-18T06:07:00Z', '2026-12-18T07:07:00Z', '2026-12-18T08:07:00Z']) await verarbeite([e], deps(kaputt, t));
    const st: any = ladeSpeicher(z).elemente[e.kennung];
    expect(st.status).toBe('netz');
    expect(sperrFolge(st)).toBe(false);
  });
});

describe('Persönliche Kontakte (Owner 19.12.2026, „Greetings“)', () => {
  test('nur persönliche Empfänger → nicht unter „Nicht zugeordnet“; gemischt oder leer → sichtbar', () => {
    const m = [/^freund@example\.org$/i];
    expect(nurPersoenlich(['Freund@Example.org'], m)).toBe(true);
    expect(nurPersoenlich(['Elvis <freund@example.org>'], m)).toBe(true);
    expect(nurPersoenlich(['freund@example.org', 'notar@kanzlei.example'], m)).toBe(false);
    expect(nurPersoenlich([], m)).toBe(false);
    expect(nurPersoenlich(['freund@example.org'], [])).toBe(false);
  });
  test('Muster kommen aus relevanz.json neben dem Sekretariat-Zustand, nur `persoenlich: true`', () => {
    const wurzel = tmp();
    fs.mkdirSync(path.join(wurzel, 'mail-register'));
    fs.mkdirSync(path.join(wurzel, 'sekretariat'));
    fs.writeFileSync(path.join(wurzel, 'mail-register', 'relevanz.json'), JSON.stringify({ version: 1, kontakte: [
      { name: 'Elvis – Freund (persönlich)', absender: '^freund@example\\.org$', persoenlich: true },
      { name: 'Hausverwaltung', absender: '@hv\\.example$' }] }));
    const muster = persoenlicheMuster(path.join(wurzel, 'sekretariat'));
    expect(muster.length).toBe(1);
    expect(nurPersoenlich(['freund@example.org'], muster)).toBe(true);
    expect(nurPersoenlich(['a@hv.example'], muster)).toBe(false);
  });
});
