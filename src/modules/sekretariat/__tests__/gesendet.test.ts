/**
 * Eigene Antworten aus Gesendete Elemente → Vorgang (Owner 03.12.2026, Befund DFB-Pokalfinale).
 * Dateispeicher (OPENCLAW_TEST=1 → JSON), keine Datenbank, kein Netz.
 */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verarbeite, ladeSpeicher, type Element, type KiClient, type Bewertung } from '../index.js';
import { eigeneAntworten, kennungenAus, ladeOffeneEigene, vermerkeEntwurf } from '../gesendet.js';
import { STANDARD_REGELN } from '../../mail-register/relevanz.js';
import { STANDARD_DOK_REGELN } from '../../doc-register/relevanz.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sek-ges-'));
const bew = (t: Partial<Bewertung> = {}): Bewertung => ({
  relevant: true, begruendung: 'DFB bittet um Rechnungsadresse', objekt: null as any,
  vorgang: { bestehend: null, titel: 'Privat VIP DFB-Pokalfinale 2027' }, art: 'anfrage',
  fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] },
  erwartet: 'Rechnungsadresse', bis: '2026-12-01', vorschlag: 'c', naechsterSchritt: 'Antwort mit Rechnungsadresse', ...t,
});
const ki = (a: Bewertung[]): KiClient => { let i = 0; return (async () => ({ text: JSON.stringify(a[Math.min(i++, a.length - 1)]), tokensEin: 1, tokensAus: 1 })) as any; };
const eingang = (t: Partial<Element> = {}): Element => ({
  typ: 'mail', kennung: 'm-dfb00001', quelle: 'm365', datum: '2026-11-30T10:07:00Z', titel: 'AW: Berlin ruft', von: 'hospitality@dfb.de',
  vonName: 'DFB', text: 'Bitte teilen Sie uns die Rechnungsadresse mit.', messageId: '<dfb-2@x>', threadIds: ['<dfb-1@x>', '<owner-1@bikolino.com>'],
  ordner: 'Posteingang', kopf: {}, ...t,
});
const deps = (zustand: string, k: KiClient, jetzt = '2026-11-30T12:00:00Z') => ({ zustand, regeln: STANDARD_REGELN, dokRegeln: STANDARD_DOK_REGELN, ki: k,
  kontext: { objekte: [], kontakte: [], fristen: [], vorgaben: [] }, deckelProStunde: null as number | null, jetzt: new Date(jetzt) });
const OWNER = 'juergen.bickel@bikolino.com';
const gesendet = (mailId: string, zeit: string, konversation: string | null = 'conv-1') =>
  ({ postfach: OWNER, id: 'g-' + mailId, mailId, betreff: 'AW: Berlin ruft', an: ['hospitality@dfb.de'], zeit, konversation });

describe('Eigene Antworten → Vorgang', () => {
  test('über die Gesprächskennung: Element, Vorgang wartet auf die Gegenseite, kein zweites Mal', async () => {
    const z = tmp();
    await verarbeite([eingang()], deps(z, ki([bew()])));
    const d = {
      zustand: z, postfaecher: [OWNER], jetzt: new Date('2026-12-03T13:00:00Z'),
      holeGesendet: async () => [gesendet('<owner-2@bikolino.com>', '2026-11-30T17:51:19Z')],
      holeGespraech: async () => ['<dfb-1@x>', '<owner-1@bikolino.com>', '<dfb-2@x>', '<owner-2@bikolino.com>'],
    };
    const r = await eigeneAntworten(d);
    expect(r.zugeordnet).toHaveLength(1);
    const s = ladeSpeicher(z);
    const v = s.vorgaenge[0];
    expect(v.status).toBe('wartet');
    expect(v.eigeneAntwort?.vorherSchritt).toBe('Antwort mit Rechnungsadresse');
    expect(v.wartetAuf).toContain('hospitality@dfb.de');
    const el = s.elemente[r.zugeordnet[0].element];
    expect(el).toMatchObject({ richtung: 'gesendet', vorgang: v.kennung, status: 'abgelegt', von: OWNER });
    expect((await eigeneAntworten(d)).zugeordnet).toHaveLength(0);   // gemerkt, nicht doppelt
  });

  test('Yahoo (IMAP, Gespräch aus References) und freigegebener Vorgang: wartet danach (Ontrack 08.12.2026)', async () => {
    const z = tmp();
    await verarbeite([eingang()], deps(z, ki([bew()])));
    const datei = path.join(z, 'vorgaenge.json');
    const roh = JSON.parse(fs.readFileSync(datei, 'utf-8'));
    roh.vorgaenge[0].status = 'freigegeben';
    fs.writeFileSync(datei, JSON.stringify(roh));
    const YAHOO = 'jbickel2@yahoo.de';
    const r = await eigeneAntworten({ zustand: z, postfaecher: [YAHOO],
      holeGesendet: async () => [{ postfach: YAHOO, id: 'Sent\u00001', mailId: '<y-1@yahoo.de>', betreff: 'AW: Berlin ruft',
        an: ['hospitality@dfb.de'], zeit: '2026-11-30T17:00:00Z', konversation: null, gespraech: ['<dfb-1@x>', '<dfb-2@x>'] }],
      holeGespraech: async () => { throw new Error('IMAP braucht keine Gesprächsabfrage'); } });
    expect(r.zugeordnet).toHaveLength(1);
    expect(r.zugeordnet[0].wartet).toBe(true);
    const v = ladeSpeicher(z).vorgaenge[0];
    expect(v.status).toBe('wartet');
    expect(v.naechsterSchritt).toContain('jbickel2@yahoo.de');
  });

  test('Yahoo entfernt In-Reply-To: exakter Betreff eines offenen cc-Entwurfs ordnet zu, sonst nichts', async () => {
    const z = tmp();
    await verarbeite([eingang()], deps(z, ki([bew()])));
    const v0 = ladeSpeicher(z).vorgaenge[0];
    const YAHOO = 'jbickel2@yahoo.de';
    const mail = (id: string, betreff: string, an = ['hospitality@dfb.de']) => ({ postfach: YAHOO, id, mailId: `<${id}@yahoo.de>`, betreff,
      an, zeit: '2026-11-30T17:00:00Z', konversation: null, gespraech: [`<${id}.ref@yahoo.de>`] });
    const r = await eigeneAntworten({ zustand: z, postfaecher: [YAHOO], holeGespraech: async () => [],
      holeGesendet: async () => [mail('a', 'AW: Berlin ruft (anders)'), mail('b', 'AW: Berlin ruft', ['privat@web.de']), mail('c', 'AW:  Berlin ruft')],
      offeneEntwuerfe: async () => [{ vorgang: v0.kennung, betreff: 'AW: Berlin ruft' }] });
    expect(r.zugeordnet.map((x) => x.element)).toHaveLength(1);       // nur c: exakter Betreff UND an die Gegenseite
    expect(r.zugeordnet[0].wartet).toBe(true);
  });

  test('über die Thread-Kopfzeilen einer Mail des Vorgangs, auch ohne Gesprächskennung', async () => {
    const z = tmp();
    await verarbeite([eingang()], deps(z, ki([bew()])));
    const r = await eigeneAntworten({ zustand: z, postfaecher: [OWNER],
      holeGesendet: async () => [gesendet('<owner-1@bikolino.com>', '2026-11-27T12:09:48Z', null)], holeGespraech: async () => [] });
    expect(r.zugeordnet).toHaveLength(1);
    expect(r.zugeordnet[0].wartet).toBe(false);          // älter als die DFB-Mail: Status bleibt offen
    expect(ladeSpeicher(z).vorgaenge[0].status).toBe('offen');
  });

  test('schon als Kopie abgelegte eigene Mail (Vorfilter „eigene Mail“, ohne Vorgang) wird übernommen', async () => {
    const z = tmp();
    await verarbeite([eingang()], deps(z, ki([bew()])));
    const { kurzId } = await import('../../mail-register/relevanz.js');
    const { ladeStand, sichereStand } = await import('../speicher.js');
    const k = kurzId('<owner-2@bikolino.com>');
    /* Ausgangslage wie in Produktion: Kopie (Bcc data@) unter der Kennung aus der Message-ID, abgelegt ohne Vorgang. */
    const s = await ladeStand(z);
    s.elemente[k] = { kennung: k, typ: 'mail', quelle: 'data', datum: '2026-11-30T17:51:19Z', titel: 'AW: Berlin ruft', von: OWNER,
      messageId: '<owner-2@bikolino.com>', threadIds: [], status: 'abgelegt', kette: { abgelegt: '2026-11-30T18:07:00Z' }, netz: [],
      vorfilter: 'eigene Mail', begruendung: 'Vorfilter: eigene Mail', beleg: '<owner-2@bikolino.com>' } as any;
    await sichereStand(z, s);
    const r = await eigeneAntworten({ zustand: z, postfaecher: [OWNER],
      holeGesendet: async () => [gesendet('<owner-2@bikolino.com>', '2026-11-30T17:51:19Z')], holeGespraech: async () => ['<dfb-2@x>'] });
    expect(r.zugeordnet).toMatchObject([{ element: k, wartet: true }]);
    const n = ladeSpeicher(z);
    expect(n.elemente[k]).toMatchObject({ richtung: 'gesendet', quelle: 'data', vorgang: n.vorgaenge[0].kennung });
    expect(n.vorgaenge[0].elemente).toContain(k);
    expect(n.vorgaenge[0].status).toBe('wartet');
  });

  test('Weiterleitung, interne Mail und Terminantwort: kein „wartet“ (Probelauf 03.12.2026)', async () => {
    const { antwortetGegenseite } = await import('../gesendet.js');
    const dfb = ['hospitality@dfb.de'];
    expect(antwortetGegenseite({ betreff: 'AW: Berlin ruft', an: ['hospitality@dfb.de'] }, dfb)).toBe(true);
    expect(antwortetGegenseite({ betreff: 'AW: Berlin ruft', an: ['tickets@dfb.de'] }, dfb)).toBe(true);        // gleiche Firma
    expect(antwortetGegenseite({ betreff: 'Fwd: Berlin ruft', an: ['hospitality@dfb.de'] }, dfb)).toBe(false);   // Weiterleitung
    expect(antwortetGegenseite({ betreff: 'AW: Berlin ruft', an: ['matthias.bauser@bikolino.com'] }, dfb)).toBe(false);  // intern
    expect(antwortetGegenseite({ betreff: 'Re: x', an: ['freund@gmail.com'] }, ['jemand@gmail.com'])).toBe(false);       // Allerwelt-Domain
    const z = tmp();
    await verarbeite([eingang()], deps(z, ki([bew()])));
    const r = await eigeneAntworten({ zustand: z, postfaecher: [OWNER], holeGespraech: async () => ['<dfb-2@x>'],
      holeGesendet: async () => [
        { ...gesendet('<fwd@bikolino.com>', '2026-11-30T18:00:00Z'), betreff: 'Fwd: Berlin ruft', an: ['clatut@gmail.com'] },
        { ...gesendet('<termin@bikolino.com>', '2026-11-30T18:01:00Z'), betreff: 'Mit Vorbehalt: Pokalfinale' },
      ] });
    expect(r.zugeordnet.map((x) => x.wartet)).toEqual([false]);   // Weiterleitung in die Akte, Terminantwort gar nicht
    expect(ladeSpeicher(z).vorgaenge[0].status).toBe('offen');
  });

  test('eigene Yahoo-Antwort ohne Verlauf und ohne cc-Entwurf: Betreff-Kern + Absender als Empfänger (ads-tec 14.12.2026)', async () => {
    const z = tmp();
    await verarbeite([eingang({ quelle: 'yahoo', titel: 'AW: case 2985: AW: App-Zugang', von: 'k.sulejmani@ads-tec-energy.com', messageId: '<ads-1@x>', threadIds: [] })],
      deps(z, ki([bew()])));
    const datei = path.join(z, 'vorgaenge.json');
    const roh = JSON.parse(fs.readFileSync(datei, 'utf-8'));
    roh.vorgaenge[0].status = 'freigegeben';
    fs.writeFileSync(datei, JSON.stringify(roh));
    const YAHOO = 'jbickel2@yahoo.de';
    /* Wie in Produktion: kein In-Reply-To, References zeigt nur auf die eigene „.ref“-Kennung. */
    const mail = (id: string, betreff: string, an: string[], gespraech = [`<${id}.ref@mail.yahoo.com>`]) => ({ postfach: YAHOO, id, mailId: `<${id}@mail.yahoo.com>`,
      betreff, an, zeit: '2026-12-14T15:36:24Z', konversation: null, gespraech });
    const r = await eigeneAntworten({ zustand: z, postfaecher: [YAHOO], holeGespraech: async () => [],
      holeGesendet: async () => [
        mail('a', 'Re: AW: case 2985: AW: App-Zugang', ['info@ads-tec-energy.com']),            // anderer Empfänger: nein
        mail('b', 'Re: AW: case 2985: App-Zugang', ['k.sulejmani@ads-tec-energy.com']),         // anderer Betreff-Kern: nein
        mail('c', 'WG: AW: case 2985: AW: App-Zugang', ['k.sulejmani@ads-tec-energy.com']),     // Weiterleitung: nein
        /* Verlauf ohne Vorgangstreffer: seit Owner 14.12.2026 („Freigabe Betreff-Weg M365“) ebenfalls über den Betreff. */
        mail('d', 'Re: AW: case 2985: AW: App-Zugang', ['k.sulejmani@ads-tec-energy.com'], ['<fremd@x>']),  // ja
        mail('e', 'Re: AW: case 2985: AW: App-Zugang', ['K.Sulejmani@ads-tec-energy.com']),     // ja
      ] });
    expect(r.zugeordnet).toHaveLength(2);
    const belege = r.zugeordnet.map((x) => ladeSpeicher(z).elemente[x.element].messageId).sort();
    expect(belege).toEqual(['<d@mail.yahoo.com>', '<e@mail.yahoo.com>']);
    expect(r.zugeordnet[0]).toMatchObject({ wartet: true, postfach: YAHOO });
    const v = ladeSpeicher(z).vorgaenge[0];
    expect(v.status).toBe('wartet');
    expect(v.naechsterSchritt).toContain('selbst geantwortet');
  });

  test('Betreff-Kern trifft zwei offene Vorgänge: nichts zugeordnet', async () => {
    const z = tmp();
    await verarbeite([eingang({ quelle: 'yahoo', titel: 'AW: Termin', von: 'a@firma.de', messageId: '<t-1@x>', threadIds: [] })], deps(z, ki([bew()])));
    await verarbeite([eingang({ kennung: 'm-t0000002', quelle: 'yahoo', titel: 'Termin', von: 'a@firma.de', messageId: '<t-2@x>', threadIds: [] })],
      deps(z, ki([bew({ vorgang: { bestehend: null, titel: 'Anderer Vorgang Termin' } })])));
    expect(ladeSpeicher(z).vorgaenge).toHaveLength(2);
    const YAHOO = 'jbickel2@yahoo.de';
    const r = await eigeneAntworten({ zustand: z, postfaecher: [YAHOO], holeGespraech: async () => [],
      holeGesendet: async () => [{ postfach: YAHOO, id: 'x', mailId: '<x@mail.yahoo.com>', betreff: 'Re: Termin', an: ['a@firma.de'],
        zeit: '2026-12-14T15:00:00Z', konversation: null, gespraech: ['<x.ref@mail.yahoo.com>'] }] });
    expect(r.zugeordnet).toHaveLength(0);
  });

  test('ohne Verlauf-Treffer: nichts, solange Betreff-Kern oder Empfänger nicht passen (kein Raten)', async () => {
    const z = tmp();
    await verarbeite([eingang()], deps(z, ki([bew()])));
    const r = await eigeneAntworten({ zustand: z, postfaecher: [OWNER],
      holeGesendet: async () => [
        { ...gesendet('<fremd-1@bikolino.com>', '2026-12-01T09:00:00Z', 'conv-x'), betreff: 'Ganz anderes Thema' },            // Betreff anders
        { ...gesendet('<fremd-2@bikolino.com>', '2026-12-01T09:05:00Z', 'conv-y'), an: ['jemand@anders.de'] },                 // Empfänger anders
      ], holeGespraech: async () => ['<fremd@bikolino.com>'] });
    expect(r.zugeordnet).toHaveLength(0);
    expect(ladeSpeicher(z).vorgaenge[0].status).toBe('offen');
  });

  test('M365 mit Verlauf ohne Vorgangstreffer: Betreff-Kern + Absender als Empfänger ordnet zu (Owner 14.12.2026)', async () => {
    const z = tmp();
    await verarbeite([eingang()], deps(z, ki([bew()])));
    const r = await eigeneAntworten({ zustand: z, postfaecher: [OWNER],
      holeGesendet: async () => [gesendet('<fremd@bikolino.com>', '2026-12-01T09:00:00Z', 'conv-x')], holeGespraech: async () => ['<fremd@bikolino.com>'] });
    expect(r.zugeordnet).toHaveLength(1);
    expect(ladeSpeicher(z).vorgaenge[0].status).toBe('wartet');
  });

  test('antwortet die Gegenseite danach, ist der Vorgang wieder offen', async () => {
    const z = tmp();
    await verarbeite([eingang()], deps(z, ki([bew()])));
    await eigeneAntworten({ zustand: z, postfaecher: [OWNER],
      holeGesendet: async () => [gesendet('<owner-2@bikolino.com>', '2026-11-30T17:51:19Z')], holeGespraech: async () => ['<dfb-2@x>'] });
    const v0 = ladeSpeicher(z).vorgaenge[0];
    await verarbeite([eingang({ kennung: 'm-dfb00003', messageId: '<dfb-3@x>', datum: '2026-12-02T09:00:00Z', threadIds: ['<owner-2@bikolino.com>'] })],
      deps(z, ki([bew({ vorgang: { bestehend: v0.kennung, titel: 'egal' }, vorschlag: 'f', naechsterSchritt: 'Rechnung folgt' })]), '2026-12-02T10:00:00Z'));
    const v = ladeSpeicher(z).vorgaenge[0];
    expect(v.status).toBe('offen');
    expect(v.eigeneAntwort).toBeUndefined();
    expect(v.naechsterSchritt).toBe('Rechnung folgt');
  });

  /* Owner 17.12.2026 (Krusche): „Beim Vorgang krusche habe ich heute um 8:56 den von dir vorbereiteten widerruf gesendet. das wurde
     auch nicht erkannt.“ Neue Mail ohne Verlauf, Betreff „Widerruf Bestellung #122677524“, eingegangen waren „Rechnung (#122677524)“. */
  const krusche = async () => {
    const z = tmp();
    await verarbeite([eingang({ kennung: 'm-kru00001', titel: 'Rechnung (#122677524)', von: 'info@krusche-outdoor.de', messageId: '<kru-1@x>', threadIds: [],
      text: 'Ihre Rechnung' })], deps(z, ki([bew({ vorgang: { bestehend: null, titel: 'Privat Krusche Bestellung' }, vorschlag: 'a', naechsterSchritt: 'Beleg ablegen' })])));
    return z;
  };
  const widerruf = (t: Record<string, unknown> = {}) => ({ postfach: OWNER, id: 'g-w', mailId: '<widerruf-1@bikolino.com>', betreff: 'Widerruf Bestellung #122677524',
    an: ['info@krusche-outdoor.de'], zeit: '2026-12-17T07:56:00Z', konversation: 'conv-w', ...t });

  test('Krusche: Bestellnummer im Betreff + Empfänger-Domain = Absender des Vorgangs → zugeordnet, wartet auf Erstattung (21 Tage)', async () => {
    const z = await krusche();
    const r = await eigeneAntworten({ zustand: z, postfaecher: [OWNER], jetzt: new Date('2026-12-17T09:07:00Z'),
      holeGesendet: async () => [widerruf()], holeGespraech: async () => ['<widerruf-1@bikolino.com>'], entwurfRegister: () => [] });
    expect(r.zugeordnet).toHaveLength(1);
    const v = ladeSpeicher(z).vorgaenge[0];
    expect(v.status).toBe('wartet');
    expect(v.wartetAuf).toContain('Erstattung');
    expect(v.wartetAuf).toContain('Widerruf vom 17.12.2026');
    expect(v.warten).toMatchObject({ termin: '2027-01-07', worte: ['krusche'], quelle: 'owner' });
    expect(ladeOffeneEigene(z)).toHaveLength(0);
  });

  test('Nummer passt, Domain nicht (oder umgekehrt): nichts — und die Mail steht als „nicht zugeordnet“ und wird wieder versucht', async () => {
    const z = await krusche();
    const d = { zustand: z, postfaecher: [OWNER], jetzt: new Date('2026-12-17T09:07:00Z'), entwurfRegister: () => [] as any[],
      holeGesendet: async () => [widerruf({ an: ['service@paypal.de'] }), widerruf({ mailId: '<w2@bikolino.com>', betreff: 'Widerruf Bestellung #999999999' })],
      holeGespraech: async () => [] };
    expect((await eigeneAntworten(d)).zugeordnet).toHaveLength(0);
    expect(ladeOffeneEigene(z).map((x) => x.betreff).sort()).toEqual(['Widerruf Bestellung #122677524', 'Widerruf Bestellung #999999999']);
    // nicht im Merker: der nächste Lauf prüft beide erneut (z. B. wenn der Vorgang erst später entsteht)
    const zweiter = await eigeneAntworten(d);
    expect(zweiter.geprueft).toBe(2);
    // nach 72 h gilt die Mail als geprüft, bleibt aber in der Liste sichtbar
    expect((await eigeneAntworten({ ...d, jetzt: new Date('2026-12-21T09:00:00Z') })).geprueft).toBe(2);
    expect((await eigeneAntworten({ ...d, jetzt: new Date('2026-12-21T10:00:00Z') })).geprueft).toBe(0);
    expect(ladeOffeneEigene(z)).toHaveLength(2);
  });

  test('Entwurfsregister: von Hans Dampf angelegter Entwurf mit Vorgang wird beim Versand sicher zugeordnet (Betreff + Empfänger)', async () => {
    const z = await krusche();
    const kennung = ladeSpeicher(z).vorgaenge[0].kennung;
    vermerkeEntwurf(z, { zeit: '2026-12-17T07:27:46Z', postfach: OWNER, betreff: 'Rückfrage zur Lieferung', an: ['kontakt@anderer-shop.de'], mailId: null, vorgang: kennung });
    const r = await eigeneAntworten({ zustand: z, postfaecher: [OWNER], jetzt: new Date('2026-12-17T09:07:00Z'),
      holeGesendet: async () => [widerruf({ betreff: 'Rückfrage zur Lieferung', an: ['kontakt@anderer-shop.de'] })], holeGespraech: async () => [] });
    expect(r.zugeordnet).toHaveLength(1);
    expect(r.zugeordnet[0]).toMatchObject({ vorgang: kennung });
  });

  test('Kennungen aus dem Betreff: Bestell-/Rechnungsnummern ja, Datumsangaben und kurze Zahlen nein', () => {
    expect(kennungenAus('Widerruf Bestellung #122677524')).toEqual(['122677524']);
    expect(kennungenAus('Frage zu Rechnung 0001-ARV-2026-21568')).toEqual(['0001ARV202621568']);
    expect(kennungenAus('Termin am 17.12.2026 um 10 Uhr, Zimmer 12345')).toEqual([]);
    expect(kennungenAus('Stand 20261217')).toEqual([]);
  });
});
