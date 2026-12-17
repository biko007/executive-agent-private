/**
 * Owner-Befund 14.12.2026 („Freigabe Fix Vorgangsliste“), Fall N24-Stromliefervertrag:
 * Der Scan des unterschriebenen SWT-Vertrags wurde ein neuer Vorgang, weil die KI nur die ältesten 120 von
 * 353 Vorgängen sah (der richtige stand auf Platz 320). Messlatte:
 *   1. Die KI-Liste bringt offene, zuletzt bearbeitete Vorgänge zuerst — Platz 320 rutscht in die ersten 120.
 *   2. Kandidaten nach Gegenüber/Objekt nennen den richtigen Vorgang auch ohne Liste.
 *   3. Dokument = Anhang einer eigenen Mail (gleicher Dateiname, ±48 h) → deren Vorgang, hart.
 *   4. Scan vor der Mail im selben Lauf: das frische Doppel wird in den Vorgang der Mail geholt und erledigt.
 *   5. „anbei der unterschriebene Vertrag“ → wartet auf Bestätigung, nicht auf „eine Antwort“.
 * Dateispeicher (OPENCLAW_TEST=1 → JSON), keine Datenbank, kein Netz.
 */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verarbeite, ladeSpeicher, type Element, type KiClient, type Bewertung } from '../index.js';
import { vorgangsListe } from '../lauf.js';
import { eigeneAntworten, vorgangPerAnhang } from '../gesendet.js';
import { kandidatenNachGegenueber } from '../kandidaten.js';
import { STANDARD_REGELN } from '../../mail-register/relevanz.js';
import { STANDARD_DOK_REGELN } from '../../doc-register/relevanz.js';

const SCAN = '2026-12-08_N24 Stadtwerke Tuttlingen Stromliefervertrag 2027.pdf';
const OWNER = 'juergen.bickel@bikolino.com';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sek-liste-'));

const vorgang = (i: number, t: Partial<any> = {}) => ({
  kennung: `v-${String(i).padStart(8, '0')}`, kurz: `X-${i}`, titel: `Vorgang ${i}`, objekt: null, status: 'erledigt',
  erstellt: new Date(Date.parse('2026-11-01T00:00:00Z') + i * 3_600_000).toISOString(),
  aktualisiert: new Date(Date.parse('2026-11-01T00:00:00Z') + i * 3_600_000).toISOString(),
  frist: null, vorschlag: 'f', naechsterSchritt: '', begruendung: '', elemente: [], ...t,
});

describe('Vorgangsliste für die KI (Teil 1)', () => {
  test('353 Vorgänge, der offene auf Platz 320 der Anlage: steht in den ersten 120', () => {
    const vorgaenge = Array.from({ length: 353 }, (_, i) => vorgang(i));
    vorgaenge[319] = vorgang(319, { kennung: 'v-b77ee7ba', titel: 'N24 Stromlieferungsangebot 2027 SWT', objekt: 'N24', status: 'wartet',
      aktualisiert: '2026-12-14T19:45:00Z' });
    const liste = vorgangsListe({ vorgaenge, elemente: {} } as any, new Date('2026-12-14T19:45:00Z'));
    const platz = liste.findIndex((z) => z.startsWith('v-b77ee7ba'));
    expect(platz).toBeGreaterThanOrEqual(0);
    expect(platz).toBeLessThan(120);
    expect(platz).toBe(0);   // einziger offener, zuletzt bearbeitet
  });

  test('offene vor erledigten, darin neueste zuerst', () => {
    const vorgaenge = [
      vorgang(1, { status: 'offen', aktualisiert: '2026-12-01T00:00:00Z' }),
      vorgang(2, { status: 'erledigt', aktualisiert: '2026-12-14T00:00:00Z' }),
      vorgang(3, { status: 'offen', aktualisiert: '2026-12-10T00:00:00Z' }),
    ];
    const liste = vorgangsListe({ vorgaenge, elemente: {} } as any, new Date('2026-12-14T12:00:00Z'));
    expect(liste.map((z) => z.split(' | ')[0])).toEqual(['v-00000003', 'v-00000001', 'v-00000002']);
  });
});

describe('Kandidaten nach Gegenüber und Objekt (Teil 1)', () => {
  const vorgaenge = [
    vorgang(1, { kennung: 'v-b77ee7ba', kurz: 'N24-Stromangebot2027-SWT', titel: 'N24 Stromlieferungsangebot 2027 SWT', objekt: 'N24', status: 'wartet', elemente: ['m-swt00001'] }),
    vorgang(2, { kennung: 'v-l19strom', kurz: 'L19-Strom-SWT', titel: 'L19 Stromabrechnung SWT', objekt: 'L19', status: 'offen' }),
    vorgang(3, { kennung: 'v-n24dach0', kurz: 'N24-Dachwartung-HallerGabele', titel: 'N24 Dachwartung Haller & Gabele', objekt: 'N24', status: 'offen' }),
    vorgang(4, { kennung: 'v-n24alt00', kurz: 'N24-Strompreis-SWT', titel: 'N24 Strompreis SWT', objekt: 'N24', status: 'erledigt' }),
  ];
  const elemente = { 'm-swt00001': { typ: 'mail', von: 'vertrieb@swtenergie.de', titel: 'Stromlieferungsangebot 2027' } };
  const objekte = ['N24', 'L19', 'MG24'];

  test('N24-Scan: der wartende Stromvorgang N24 ist Kandidat, Dachwartung und L19 nicht, erledigte nie', () => {
    const k = kandidatenNachGegenueber({ typ: 'dokument', titel: SCAN, von: '/Scans' }, vorgaenge as any, elemente, objekte);
    expect(k.map((z) => z.split(' | ')[0])).toEqual(['v-b77ee7ba']);
  });

  test('Mail derselben Firma: Kandidat über den Absender, auch ohne Objekt im Betreff', () => {
    const k = kandidatenNachGegenueber({ typ: 'mail', titel: 'Auftragsbestätigung', von: 'chrismann@swtenergie.de' }, vorgaenge as any, elemente, objekte);
    expect(k[0]).toContain('v-b77ee7ba');
    expect(k[0]).toContain('gleicher Absender swtenergie.de');
  });

  test('Allerwelts-Domain: nur dieselbe Adresse zählt', () => {
    const el = { 'm-g1': { typ: 'mail', von: 'a.person@gmail.com', titel: 'x' } };
    const v = [vorgang(9, { kennung: 'v-gmail001', status: 'offen', elemente: ['m-g1'] })];
    expect(kandidatenNachGegenueber({ typ: 'mail', titel: 'y', von: 'andere@gmail.com' }, v as any, el, objekte)).toEqual([]);
    expect(kandidatenNachGegenueber({ typ: 'mail', titel: 'y', von: 'A.Person@gmail.com' }, v as any, el, objekte)).toHaveLength(1);
  });
});

describe('Anhang-Regel (Teil 2)', () => {
  const gesendet = (vorgang: string, datum: string) => ({ richtung: 'gesendet' as const, vorgang, datum, anhaenge: [SCAN] });

  test('gleicher Dateiname innerhalb 48 h → Vorgang der Mail; außerhalb oder mehrdeutig → keiner', () => {
    const doc = { typ: 'dokument', titel: SCAN, datum: '2026-12-14T19:17:41Z' };
    expect(vorgangPerAnhang(doc, { a: gesendet('v-b77ee7ba', '2026-12-14T19:22:51Z') })).toBe('v-b77ee7ba');
    expect(vorgangPerAnhang(doc, { a: gesendet('v-b77ee7ba', '2026-12-18T19:22:51Z') })).toBeNull();
    expect(vorgangPerAnhang(doc, { a: gesendet('v-b77ee7ba', '2026-12-14T19:22:51Z'), b: gesendet('v-anderer0', '2026-12-14T20:00:00Z') })).toBeNull();
    expect(vorgangPerAnhang({ ...doc, typ: 'mail' }, { a: gesendet('v-b77ee7ba', '2026-12-14T19:22:51Z') })).toBeNull();
  });
});

/* Ende-zu-Ende im Dateispeicher: Angebotsmail → Vorgang; Scan → (KI irrt: neu) Doppel; eigene Mail mit Anhang. */
const bew = (t: Partial<Bewertung> = {}): Bewertung => ({
  relevant: true, begruendung: 'SWT-Angebot Strom 2027', objekt: 'N24' as any,
  vorgang: { bestehend: null, titel: 'N24 Stromlieferungsangebot 2027 SWT', kurz: 'N24-Stromangebot2027-SWT' } as any, art: 'angebot' as any,
  fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] },
  erwartet: 'Vertrag unterschreiben', bis: null as any, vorschlag: 'c', naechsterSchritt: 'Vertrag unterschreiben und zurücksenden', ...t,
});
const ki = (a: Bewertung[]): KiClient => { let i = 0; return (async () => ({ text: JSON.stringify(a[Math.min(i++, a.length - 1)]), tokensEin: 1, tokensAus: 1 })) as any; };
const deps = (zustand: string, k: KiClient, jetzt: string) => ({ zustand, regeln: STANDARD_REGELN, dokRegeln: STANDARD_DOK_REGELN, ki: k,
  kontext: { objekte: [{ kuerzel: 'N24', adresse: 'Nonnenburgstraße 24' }], kontakte: [], fristen: [], vorgaben: [] },
  deckelProStunde: null as number | null, jetzt: new Date(jetzt) });
const angebot: Element = {
  typ: 'mail', kennung: 'm-swt00001', quelle: 'm365', datum: '2026-12-10T10:00:00Z', titel: 'Stromlieferungsangebot 2027', von: 'vertrieb@swtenergie.de',
  vonName: 'swt-Vertrieb', text: 'Anbei unser Angebot für 2027.', messageId: '<swt-1@x>', threadIds: [], ordner: 'Posteingang', kopf: {},
};
const scan: Element = {
  typ: 'dokument', kennung: 'd-39f04acb', quelle: 'sharepoint', datum: '2026-12-14T19:17:41Z', titel: SCAN, von: '/Scans',
  text: 'Stromliefervertrag Stadtwerke Tuttlingen La Perla GmbH Nonnenburgstr. 24', pfad: `/Scans/${SCAN}`,
} as any;
const eigeneMail = { postfach: OWNER, id: 'g-1', mailId: '<owner-swt@bikolino.com>', betreff: 'AW: Stromlieferungsangebot 2027',
  an: ['vertrieb@swtenergie.de'], zeit: '2026-12-14T19:22:51Z', konversation: 'conv-swt',
  text: 'Hallo Frau Chrismann, anbei der unterschriebene Vertrag.', anhaenge: [SCAN] };

describe('Scan vor der eigenen Mail, unterschriebener Vertrag (Teile 2 und 3)', () => {
  test('Doppel wird zurückgeholt und erledigt; Vorgang wartet auf Bestätigung des unterschriebenen Vertrags', async () => {
    const z = tmp();
    await verarbeite([angebot], deps(z, ki([bew()]), '2026-12-10T11:00:00Z'));
    /* Die KI irrt wie am 14.12.: neuer Vorgang für den Scan (bestehend null, anderer Titel). */
    await verarbeite([scan], deps(z, ki([bew({ art: 'vertrag' as any, vorgang: { bestehend: null, titel: 'N24 Stromliefervertrag SWT 2027', kurz: 'N24-Stromliefervertrag-SWT' } as any,
      naechsterSchritt: 'Vertrag ablegen' })]), '2026-12-14T19:45:00Z'));
    let s = ladeSpeicher(z);
    expect(s.vorgaenge).toHaveLength(2);
    const ziel = s.vorgaenge.find((v) => v.elemente.includes('m-swt00001'))!;
    const doppel = s.vorgaenge.find((v) => v.elemente.includes('d-39f04acb'))!;
    expect(doppel.kennung).not.toBe(ziel.kennung);

    const r = await eigeneAntworten({ zustand: z, postfaecher: [OWNER], jetzt: new Date('2026-12-14T19:45:10Z'),
      holeGesendet: async () => [eigeneMail], holeGespraech: async () => ['<swt-1@x>', '<owner-swt@bikolino.com>'] });
    expect(r.zugeordnet).toHaveLength(1);
    expect(r.zugeordnet[0].nachgezogen).toEqual([{ element: 'd-39f04acb', von: doppel.kennung, leer: true }]);

    s = ladeSpeicher(z);
    const v = s.vorgaenge.find((x) => x.kennung === ziel.kennung)!;
    const d = s.vorgaenge.find((x) => x.kennung === doppel.kennung)!;
    expect(v.elemente).toContain('d-39f04acb');
    expect(s.elemente['d-39f04acb'].vorgang).toBe(v.kennung);
    expect(d.elemente).toEqual([]);
    expect(d.status).toBe('erledigt');
    expect(d.verweis).toContain('Zusammengeführt in');
    expect(v.status).toBe('wartet');
    expect(v.wartetAuf).toBe('Bestätigung des unterschriebenen Vertrags durch vertrieb@swtenergie.de');
    expect(v.warten?.worauf).toBe(v.wartetAuf);
    expect(v.naechsterSchritt).toContain('unterschriebenen Vertrag gesendet');
    expect(s.elemente[r.zugeordnet[0].element]).toMatchObject({ richtung: 'gesendet', anhaenge: [SCAN] });
  });

  /* KI-first (Owner-Freigabe 17.12.2026 15:43, Punkt 5, Gutachten Z03): Der gleiche Anhang ist kein harter Schlüssel mehr,
     sondern ein begründeter Kandidat. Die KI sieht den Vorgang mit dem Grund und entscheidet. Bis 17.12.2026 ordnete die
     Anhang-Regel hart zu, auch gegen ein „neu“ der KI. */
  test('Scan NACH der Mail: Anhang-Treffer geht als Kandidat an die KI; „bestehend“ ordnet zu', async () => {
    const z = tmp();
    await verarbeite([angebot], deps(z, ki([bew()]), '2026-12-10T11:00:00Z'));
    await eigeneAntworten({ zustand: z, postfaecher: [OWNER], jetzt: new Date('2026-12-14T19:30:00Z'),
      holeGesendet: async () => [eigeneMail], holeGespraech: async () => ['<swt-1@x>'] });
    const vorher = ladeSpeicher(z).vorgaenge[0].kennung;
    const prompts: string[] = [];
    const k: KiClient = (async (_s: string, n: string) => { prompts.push(n);
      return { text: JSON.stringify(bew({ vorgang: { bestehend: vorher, titel: 'egal' } as any, zuordnung: 'bestehend' } as any)), tokensEin: 1, tokensAus: 1 }; }) as any;
    await verarbeite([{ ...scan, datum: '2026-12-14T20:30:00Z' }], deps(z, k, '2026-12-14T21:00:00Z'));
    expect(prompts[0]).toContain(vorher);
    expect(prompts[0]).toMatch(/Anhang/);
    const s = ladeSpeicher(z);
    expect(s.vorgaenge).toHaveLength(1);
    expect(s.vorgaenge[0].elemente).toContain('d-39f04acb');
  });

  test('gewachsener Vorgang wird nie zerlegt: Quelle mit weiterer Post bleibt', async () => {
    const z = tmp();
    await verarbeite([angebot], deps(z, ki([bew()]), '2026-12-10T11:00:00Z'));
    await verarbeite([scan], deps(z, ki([bew({ vorgang: { bestehend: null, titel: 'N24 Stromliefervertrag SWT 2027' } as any })]), '2026-12-14T19:45:00Z'));
    const doppel = ladeSpeicher(z).vorgaenge.find((v) => v.elemente.includes('d-39f04acb'))!;
    await verarbeite([{ ...angebot, kennung: 'm-andere01', messageId: '<andere@x>', titel: 'Rückfrage Vertrag', datum: '2026-12-14T19:50:00Z' }],
      deps(z, ki([bew({ vorgang: { bestehend: doppel.kennung, titel: 'egal' } as any })]), '2026-12-14T19:55:00Z'));
    const r = await eigeneAntworten({ zustand: z, postfaecher: [OWNER], jetzt: new Date('2026-12-14T20:00:00Z'),
      holeGesendet: async () => [eigeneMail], holeGespraech: async () => ['<swt-1@x>'] });
    expect(r.zugeordnet[0].nachgezogen).toBeUndefined();
    const s = ladeSpeicher(z);
    expect(s.vorgaenge.find((v) => v.kennung === doppel.kennung)!.status).toBe('offen');
  });

  test('ohne „unterschrieben“: weiter „Warten auf Antwort“', async () => {
    const z = tmp();
    await verarbeite([angebot], deps(z, ki([bew()]), '2026-12-10T11:00:00Z'));
    await eigeneAntworten({ zustand: z, postfaecher: [OWNER], jetzt: new Date('2026-12-14T19:30:00Z'),
      holeGesendet: async () => [{ ...eigeneMail, text: 'Hallo, eine Frage zu § 1.', anhaenge: [] }], holeGespraech: async () => ['<swt-1@x>'] });
    const v = ladeSpeicher(z).vorgaenge[0];
    expect(v.status).toBe('wartet');
    expect(v.naechsterSchritt).toContain('Warten auf Antwort');
    expect(v.wartetAuf).toContain('Antwort auf Ihre Mail');
  });
});
