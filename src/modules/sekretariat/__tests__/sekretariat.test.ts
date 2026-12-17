import { aendereVorgang } from '../speicher.js';
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  pruefeBewertung, vorfilter, istFamilie, passendeKorrekturen, zweitesNetz, bewerteMitKi, verarbeite, ladeSpeicher, vorgangsZeilen,
  stundenReportSekretariat, telegramZeilen, mieterErsetzer, ohneZugangsdaten, vorgangsTabelle, wendeAn, speichereKorrektur,
  ladeKorrekturen, korrekturZeilen, type Element, type KiClient, type Bewertung,
} from '../index.js';
import { STANDARD_REGELN } from '../../mail-register/relevanz.js';
import { STANDARD_DOK_REGELN } from '../../doc-register/relevanz.js';

const R = STANDARD_REGELN;
const D = STANDARD_DOK_REGELN;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sek-'));

function bew(teil: Partial<Bewertung> = {}): Bewertung {
  return {
    relevant: true, begruendung: 'Stadt fordert Nachweis', objekt: 'MG24',
    vorgang: { bestehend: null, titel: 'MG24 EWärmeG-Erfüllungsnachweis' }, art: 'anfrage',
    fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] },
    erwartet: 'Nachweis einreichen', bis: '2026-11-30', vorschlag: 'c', naechsterSchritt: 'Antwort mit Nachweis an die Stadt', ...teil,
  };
}

function mail(teil: Partial<Element> = {}): Element {
  return {
    typ: 'mail', kennung: 'm-00000001', quelle: 'm365', datum: '2026-10-21T07:19:00Z',
    titel: 'WG: Erfüllungsnachweis EWaermeG Marktgasse24', von: 'marcel.binefeld@tuttlingen.de', vonName: 'Binefeld',
    text: 'Bitte reichen Sie den Erfüllungsnachweis bis 30.11.2026 ein.', messageId: '<a@x>', threadIds: [], ordner: 'Posteingang', kopf: {},
    ...teil,
  };
}

/** Falscher KI-Client: Antworten der Reihe nach, Aufrufe gezählt. */
function fakeKi(antworten: Array<Bewertung | string>): KiClient & { aufrufe: string[] } {
  const aufrufe: string[] = [];
  let i = 0;
  const f: any = async (_s: string, nutzer: string) => {
    aufrufe.push(nutzer);
    const a = antworten[Math.min(i++, antworten.length - 1)];
    return { text: typeof a === 'string' ? a : JSON.stringify(a), tokensEin: 1000, tokensAus: 200 };
  };
  f.aufrufe = aufrufe;
  return f;
}

const kontext = { objekte: [{ kuerzel: 'MG24', adresse: 'Marktgasse 24, 78532 Tuttlingen' }], kontakte: [], fristen: [], vorgaben: [] };
const deps = (zustand: string, ki: KiClient, extra: Record<string, unknown> = {}) =>
  ({ zustand, regeln: R, dokRegeln: D, ki, kontext, deckelProStunde: null as number | null, jetzt: new Date('2026-10-27T12:00:00Z'), ...extra });

describe('Schema', () => {
  test('gültige Antwort wird übernommen und geglättet', () => {
    const p = pruefeBewertung({ ...bew(), begruendung: '  x  ', fakten: undefined });
    expect(p.ok).toBe(true);
    if (p.ok) { expect(p.wert.begruendung).toBe('x'); expect(p.wert.fakten.nummern).toEqual([]); }
  });
  test('Pflichtfelder und Formate werden geprüft', () => {
    for (const kaputt of [{ ...bew(), relevant: 'ja' }, { ...bew(), vorschlag: 'g' }, { ...bew(), bis: '30.11.2026' },
      { ...bew(), vorgang: { bestehend: 'v-1', titel: 'x' } }, { ...bew(), art: 'unbekannt' }, { ...bew(), naechsterSchritt: '' }]) {
      expect(pruefeBewertung(kaputt).ok).toBe(false);
    }
  });
  test('„nicht relevant" ohne Vorgangstitel und Schritt ist gültig, „relevant" nicht', () => {
    expect(pruefeBewertung({ ...bew({ relevant: false }), vorgang: null, naechsterSchritt: '' }).ok).toBe(true);
    expect(pruefeBewertung({ ...bew(), vorgang: { bestehend: null, titel: '' } }).ok).toBe(false);
  });

  test('Fristen mit falschem Datum werden verworfen, nicht erfunden', () => {
    const p = pruefeBewertung({ ...bew(), fakten: { fristen: [{ datum: 'bald', was: 'x' }, { datum: '2026-11-30', was: 'Nachweis' }] } });
    expect(p.ok && p.wert.fakten.fristen).toEqual([{ datum: '2026-11-30', was: 'Nachweis' }]);
  });
});

describe('Vorfilter — nur Offensichtliches', () => {
  /* KI-first (Owner-Freigabe 17.12.2026 15:43, Punkt 1): Newsletter, Paketstatus, Systemmeldung und Social entscheidet die
     KI; ohne KI bleibt nur, was technisch beweisbar ist — eigene Mail nur aus dem Gesendet-Ordner. */
  test('Newsletter, Paketstatus, Systemmeldung, Social gehen an die KI; eigene Mail nur aus Gesendet', () => {
    expect(vorfilter(mail({ von: 'x@shop.de', titel: 'Angebote', kopf: { 'list-unsubscribe': '<x>' } }), R, D)).toBeNull();
    expect(vorfilter(mail({ von: 'zustellung@dhl.de', titel: 'Ihre Sendung kommt', text: '' }), R, D)).toBeNull();
    expect(vorfilter(mail({ von: 'noreply@clockin.de', titel: 'Neue Projektnotiz', text: '' }), R, D)).toBeNull();
    expect(vorfilter(mail({ von: 'messages-noreply@linkedin.com', titel: 'x', text: '' }), R, D)).toBeNull();
    expect(vorfilter(mail({ von: 'juergen.bickel@bikolino.com', titel: 'Abendbriefing', text: '' }), R, D)).toBeNull();
    expect(vorfilter(mail({ von: 'juergen.bickel@bikolino.com', titel: 'Abendbriefing', text: '', ordner: 'Gesendete Elemente' }), R, D)).toBe('eigene Mail');
  });
  test('Ermessensfragen gehen an die KI: Bewerbung, Verein, Werbeordner, Privatkauf', () => {
    expect(vorfilter(mail({ von: 'x@o-vivi.com', titel: 'Projektmanager-Elektroingenieur - Parin Gandhi', text: '' }), R, D)).toBeNull();
    expect(vorfilter(mail({ von: 'verein@historische-fahrraeder.de', titel: 'Der Vorstand informiert', text: '' }), R, D)).toBeNull();
    expect(vorfilter(mail({ von: 'order@hailo-shop.de', titel: 'Rechnung zur Bestellung 354258', text: '', ordner: 'Angebote' }), R, D)).toBeNull();
  });
  test('Gesundheitspost raus bei eindeutigem Absender, Betreff oder Anhang', () => {
    expect(vorfilter(mail({ von: 'info@email-zavamed.com', titel: 'Folgerezept' }), R, D)).toBe('Gesundheit');
    expect(vorfilter(mail({ von: 'service@lkh.de', titel: 'Ihre Erstattung', text: '' }), R, D)).toBe('Gesundheit');
    expect(vorfilter(mail({ von: 'info@praxis-dr-muster.de', titel: 'Termin', text: '' }), R, D)).toBe('Gesundheit');
    expect(vorfilter(mail({ von: 'a@b.de', titel: 'Ihr Arztbrief', text: '' }), R, D)).toBe('Gesundheit');
    expect(vorfilter(mail({ von: 'a@b.de', titel: 'Unterlagen', text: '', anhaenge: ['Laborbefund_2026.pdf'] }), R, D)).toBe('Gesundheit');
    expect(vorfilter({ typ: 'dokument', kennung: 'd-1', quelle: 'sharepoint', datum: '2026-10-27T00:00:00Z', titel: 'Krankenkasse Bescheid.pdf',
      von: '/Scans', pfad: '/Scans/Krankenkasse Bescheid.pdf', text: '' }, R, D)).toBe('Gesundheit');
  });
  test('„Befund" im Text einer Objektmail filtert nicht (Chat-Review 27.10.: Zähler-Mails Bauser)', () => {
    const e = mail({ von: 'matthias.bauser@bikolino.com', titel: 'AW: Zählerfragen MG24 und N24 – bitte prüfen',
      text: 'W3 (E3) Süd/West Befund: 165 kWh Wärme bei 0 m³ Warmwasser. Diagnose der Leittechnik folgt.' });
    expect(vorfilter(e, R, D)).toBeNull();
  });
  test('Dokumente: eigener Kanal bleibt technisch; Eltern und Dateityp gehen zur KI', () => {
    const dok = (pfad: string): Element => ({ typ: 'dokument', kennung: 'd-2', quelle: 'dropbox', datum: '2026-10-27T00:00:00Z', titel: pfad.split('/').pop()!, von: '/', pfad, text: '' });
    expect(vorfilter(dok('/Apps/bikosoc-reports/x/Rechnung.pdf'), R, D)).toBe('eigener Kanal/cc-Ablage');
    /* Seit 17.12.2026: Eltern-Pfad und Dateityp gehen zur KI (Eltern bleiben hart Mandant „familie“, istFamilie). */
    expect(vorfilter(dok('/Papa/Rechnung Hunzinger.pdf'), R, D)).toBeNull();
    expect(istFamilie(dok('/Papa/Rechnung Hunzinger.pdf'), D)).toBe(true);
    expect(istFamilie(dok('/Austausch/x.pdf'), D)).toBe(false);
    expect(vorfilter(dok('/Austausch/daten.csv'), R, D)).toBeNull();
    expect(vorfilter(dok('/Austausch/2026-10-19_MG24 Erfuellungsnachweis EWaermeG.pdf'), R, D)).toBeNull();
  });
});

describe('Zweites Netz — deterministisch', () => {
  test('Frist mit Aufforderung', () => { expect(zweitesNetz(mail()).map((n) => n.grund)).toContain('Frist/Datum mit Aufforderung'); });
  test('Betrag mit Rechnung', () => {
    expect(zweitesNetz(mail({ von: 'x@y.de', titel: 'Ihre Rechnung', text: 'Betrag 1.234,56 € fällig' })).map((n) => n.grund)).toContain('Betrag mit Rechnung/Mahnung');
  });
  test('Behördenabsender', () => { expect(zweitesNetz(mail({ text: '' })).map((n) => n.grund)).toContain('Behördenabsender'); });
  test('Vertrag/Kündigung', () => {
    expect(zweitesNetz(mail({ von: 'kontakt@enbw.com', titel: 'Die Kündigung Ihres Wärmestromvertrags', text: '' })).map((n) => n.grund)).toContain('Vertrag/Kündigung');
  });
  test('Bank/Versicherung über Absender', () => {
    expect(zweitesNetz(mail({ von: 'noreply@ksk-tut.de', titel: 'Neue Nachricht', text: '' }), /@ksk-tut\.de$/).map((n) => n.grund)).toContain('Bank/Versicherung');
  });
  test('harmlose Mail: kein Treffer', () => {
    expect(zweitesNetz(mail({ von: 'freund@web.de', titel: 'Grüße', text: 'Schönes Wochenende!' }))).toEqual([]);
  });
});

describe('KI-Aufruf', () => {
  test('Gesundheitspost erreicht das Modell nie', async () => {
    const ki = fakeKi([bew()]);
    await expect(bewerteMitKi(mail({ titel: 'Ihr Rezept liegt in der Apotheke' }), { ...kontext, vorgaenge: [] }, ki)).rejects.toThrow('Gesundheit');
    await expect(bewerteMitKi(mail({ von: 'praxis@arztpraxis-muster.de', titel: 'Termin' }), { ...kontext, vorgaenge: [] }, ki)).rejects.toThrow('Gesundheit');
    expect(ki.aufrufe).toHaveLength(0);
  });
  test('ungültiges JSON → ein zweiter Versuch, dann Fehler', async () => {
    const ki = fakeKi(['kein json', '{"relevant": "vielleicht"}']);
    const a = await bewerteMitKi(mail(), { ...kontext, vorgaenge: [] }, ki);
    expect(a.bewertung).toBeNull();
    expect(ki.aufrufe).toHaveLength(2);
    expect(a.tokensEin).toBe(2000);
  });
});

describe('Verarbeiten: Vorgänge, Netz, Ablage, Deckel, Statuskette', () => {
  test('Thread-ID ordnet hart zu, auch wenn die KI einen anderen Titel nennt', async () => {
    const z = tmp();
    const ki = fakeKi([bew(), bew({ vorgang: { bestehend: null, titel: 'Etwas ganz anderes' } })]);
    const a = mail({ kennung: 'm-a', messageId: '<a@x>' });
    const b = mail({ kennung: 'm-b', messageId: '<b@x>', datum: '2026-10-22T08:00:00Z', titel: 'AW: Erfüllungsnachweis', threadIds: ['<a@x>'] });
    const e = await verarbeite([a, b], deps(z, ki));
    const s = ladeSpeicher(z);
    expect(s.vorgaenge).toHaveLength(1);
    expect(s.vorgaenge[0].elemente).toEqual(['m-a', 'm-b']);
    expect(e.zaehler.vorschlag).toBe(2);
  });

  test('Dokument zu bestehendem Vorgang über die KI-Kennung; Mail einer anderen Person ebenso', async () => {
    const z = tmp();
    await verarbeite([mail({ kennung: 'm-a' })], deps(z, fakeKi([bew()])));
    const v = ladeSpeicher(z).vorgaenge[0].kennung;
    const dok: Element = { typ: 'dokument', kennung: 'd-1', quelle: 'dropbox', datum: '2026-10-19T17:57:00Z',
      titel: '2026-10-19_MG24 Erfuellungsnachweis EWaermeG.pdf', von: '/Austausch', pfad: '/Austausch/2026-10-19_MG24 Erfuellungsnachweis EWaermeG.pdf', text: 'Erfüllungsnachweis' };
    await verarbeite([dok], deps(z, fakeKi([bew({ vorgang: { bestehend: v, titel: 'egal' }, vorschlag: 'b' })])));
    const s = ladeSpeicher(z);
    expect(s.vorgaenge).toHaveLength(1);
    expect(s.vorgaenge[0].elemente).toEqual(['m-a', 'd-1']);
    /* Das jüngste Element (Mail 21.10.) bestimmt den Schritt, nicht das ältere Dokument. */
    expect(s.vorgaenge[0].vorschlag).toBe('c');
    expect(s.vorgaenge[0].frist).toBe('2026-11-30');
  });

  test('neue relevante Post öffnet einen erledigten Vorgang wieder, Kenntnisnahme landet unter Kenntnis (Owner 03.12.2026)', async () => {
    const z = tmp();
    await verarbeite([mail({ kennung: 'm-a' })], deps(z, fakeKi([bew()])));
    const v = ladeSpeicher(z).vorgaenge[0].kennung;
    await aendereVorgang(z, v, (x) => { x.status = 'erledigt'; x.verweis = 'Dashboard 2026-12-03'; });
    await verarbeite([mail({ kennung: 'm-b', messageId: '<b@x>', datum: '2026-10-23T00:00:00Z' })],
      deps(z, fakeKi([bew({ vorgang: { bestehend: v, titel: 'egal' }, vorschlag: 'f' })])));
    const w = ladeSpeicher(z).vorgaenge[0];
    expect(w.status).toBe('offen');
    expect(w.vorschlag).toBe('f');   // Kenntnisnahme → Ansicht „Kenntnis“
    expect(w.wiedereroeffnet).toMatchObject({ element: 'm-b', vorherVerweis: 'Dashboard 2026-12-03' });
  });

  test('PDF-Anhänge werden vor der Bewertung gelesen (Owner 07.12.2026: „das geht nie ohne“)', async () => {
    const z = tmp();
    const ki = fakeKi([bew()]);
    const gelesen: string[] = [];
    const anhangLesen = async (e: Element) => { gelesen.push(e.kennung); return '--- Anhang Rechnung.pdf ---\nLieferort: Schönhalde 28 · Heizöl 4860,00 €'; };
    await verarbeite([
      mail({ kennung: 'm-h1', messageId: '<h1@x>', titel: 'Rechnung Heizöl', text: 'hier ist die Rechnung', anhaenge: ['Rechnung Heizöl.pdf', 'Prüfbericht.pdf'] }),
      /* Bis 17.12.2026 stand hier 'foto.jpg'; seit KI-first werden Fotos gelesen (eigener Fall unten). Zweck unverändert:
         ohne lesbaren Anhang kein Abruf. */
      mail({ kennung: 'm-h2', messageId: '<h2@x>', titel: 'Termin', text: 'ohne Anhang', anhaenge: ['plan.docx'] }),
      mail({ kennung: 'm-h4', messageId: '<h4@x>', titel: 'Logo', text: 'nur Signatur', anhaenge: ['image001.png'] }),
    ], deps(z, ki, { anhangLesen }));
    expect(gelesen).toEqual(['m-h1']);                       // nur, wo ein lesbarer Anhang hängt (PDF, Foto ohne Dekor)
    expect(ki.aufrufe[0]).toMatch(/Lieferort: Schönhalde 28/);  // der Inhalt erreicht die Bewertung
    expect(ki.aufrufe[1]).not.toMatch(/Anhang Rechnung/);
  });

  test('Foto-Anhang wird vor der Bewertung gelesen (KI-first 17.12.2026)', async () => {
    const z = tmp();
    const ki = fakeKi([bew()]);
    const gelesen: string[] = [];
    const anhangLesen = async (e: Element) => { gelesen.push(e.kennung); return '--- Anhang foto.jpg ---\n(Bildinhalt)\nFoto eines Zählerstands 12345'; };
    await verarbeite([mail({ kennung: 'm-h5', messageId: '<h5@x>', titel: 'Zähler', text: 'siehe Foto', anhaenge: ['foto.jpg'] })], deps(z, ki, { anhangLesen }));
    expect(gelesen).toEqual(['m-h5']);
    expect(ki.aufrufe[0]).toMatch(/Zählerstands 12345/);
  });

  test('nicht lesbarer Anhang wird benannt, die Bewertung läuft trotzdem', async () => {
    const z = tmp();
    const ki = fakeKi([bew()]);
    await verarbeite([mail({ kennung: 'm-h3', messageId: '<h3@x>', anhaenge: ['Rechnung.pdf'] })],
      deps(z, ki, { anhangLesen: async () => { throw new Error('Graph 503'); } }));
    expect(ki.aufrufe[0]).toMatch(/PDF-Anhänge nicht lesbar: Graph 503/);
  });

  /* KI-first (Owner-Freigabe 17.12.2026 15:43, Punkt 5, Gutachten Z07): Gleicher Titel + Objekt ist kein harter Schlüssel
     mehr, sondern ein Kandidat für die KI. Bis 17.12.2026 ordnete der Titel ohne KI zu. */
  test('gleicher Titel und Objekt ohne Kennung → Kandidat für die KI, die KI entscheidet', async () => {
    const z = tmp();
    const ki = fakeKi([bew()]);
    await verarbeite([mail({ kennung: 'm-a' })], deps(z, ki));
    const erster = ladeSpeicher(z).vorgaenge[0].kennung;
    const ki2 = fakeKi([bew({ vorgang: { bestehend: erster, titel: 'egal' } as any, zuordnung: 'bestehend' } as any)]);
    await verarbeite([mail({ kennung: 'm-c', messageId: '<c@x>', datum: '2026-10-23T00:00:00Z' })], deps(z, ki2));
    expect(ki2.aufrufe[0]).toContain(erster);
    expect(ladeSpeicher(z).vorgaenge).toHaveLength(1);
  });

  test('KI „nicht relevant", Netz schlägt an → Einzelzeile, immer gemeldet', async () => {
    const z = tmp();
    const e = await verarbeite([mail()], deps(z, fakeKi([bew({ relevant: false, begruendung: 'nur Information' })])));
    expect(e.einzeln.map((x) => x.kennung)).toEqual(['m-00000001']);
    expect(e.zaehler.netzEinzeln).toBe(1);
    expect(ladeSpeicher(z).vorgaenge).toHaveLength(0);
  });

  test('KI und Netz „unwichtig" → Ablage mit Begründung und Beleg', async () => {
    const z = tmp();
    const harmlos = mail({ von: 'freund@web.de', titel: 'Grüße', text: 'Schönes Wochenende!' });
    await verarbeite([harmlos], deps(z, fakeKi([bew({ relevant: false, begruendung: 'privater Gruß' })])));
    const abl = fs.readFileSync(path.join(z, 'nicht-relevant.jsonl'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
    expect(abl[0].grund).toBe('KI: privater Gruß');
    expect(abl[0].beleg).toContain('m-00000001');
  });

  test('Gesundheitspost: vorgefiltert, Modell nie gefragt', async () => {
    const z = tmp();
    const ki = fakeKi([bew()]);
    const e = await verarbeite([mail({ von: 'info@email-zavamed.com', titel: 'Folgerezept' })], deps(z, ki));
    expect(e.zaehler.vorgefiltert).toBe(1);
    expect(ki.aufrufe).toHaveLength(0);
  });

  test('Deckel: über dem Limit wird gewartet, später nachgeholt', async () => {
    const z = tmp();
    const vier = [1, 2, 3, 4].map((i) => mail({ kennung: `m-${i}`, messageId: `<${i}@x>`, datum: `2026-10-2${i}T00:00:00Z` }));
    const e1 = await verarbeite(vier, deps(z, fakeKi([bew()]), { deckelProStunde: 2 }));
    expect([e1.zaehler.bewertet, e1.zaehler.wartet]).toEqual([2, 2]);
    const e2 = await verarbeite([], deps(z, fakeKi([bew()]), { deckelProStunde: 2, jetzt: new Date('2026-10-27T12:30:00Z') }));
    expect(e2.zaehler.wartet).toBe(2);
    const e3 = await verarbeite([], deps(z, fakeKi([bew()]), { deckelProStunde: 2, jetzt: new Date('2026-10-27T13:30:00Z') }));
    expect(e3.zaehler.bewertet).toBe(2);
    expect(Object.values(ladeSpeicher(z).elemente).every((x) => x.status === 'vorschlag')).toBe(true);
  });

  test('KI-Fehler → Alarm, Element wartet und wird im nächsten Lauf wiederholt', async () => {
    const z = tmp();
    const e1 = await verarbeite([mail()], deps(z, fakeKi(['kaputt'])));
    expect(e1.zaehler.fehler).toBe(1);
    expect(e1.alarm.join(' ')).toContain('fehlgeschlagen');
    const e2 = await verarbeite([], deps(z, fakeKi([bew()])));
    expect(e2.zaehler.vorschlag).toBe(1);
    expect(e2.alarm).toEqual([]);
  });

  test('Statuskette: jede Neuheit genau ein Ausgang; zweiter Lauf fragt das Modell nicht erneut', async () => {
    const z = tmp();
    const ki = fakeKi([bew()]);
    const el = [mail({ kennung: 'm-1' }), mail({ kennung: 'm-2', von: 'zustellung@dhl.de', titel: 'Sendung', text: '' })];
    const e = await verarbeite(el, deps(z, ki));
    expect(e.alarm).toEqual([]);
    expect(e.zaehler.erfasst).toBe(2);
    const laeufe = fs.readFileSync(path.join(z, 'laeufe.jsonl'), 'utf-8').trim().split('\n');
    expect(laeufe).toHaveLength(1);
    /* Seit 17.12.2026 geht auch die Paketmail an die KI (KI-first, Punkt 1); entscheidend: der zweite Lauf fragt nicht erneut. */
    const nachErstem = ki.aufrufe.length;
    expect(nachErstem).toBeGreaterThanOrEqual(2);
    await verarbeite(el, deps(z, ki));
    expect(ki.aufrufe).toHaveLength(nachErstem);
  });

  test('Kosten werden protokolliert', async () => {
    const z = tmp();
    await verarbeite([mail()], deps(z, fakeKi([bew()])));
    const k = JSON.parse(fs.readFileSync(path.join(z, 'kosten.jsonl'), 'utf-8').trim());
    expect([k.aufrufe, k.tokensEin, k.tokensAus, k.modell]).toEqual([1, 1000, 200, SEK_MODELL]);   // Opus 5.5 seit 17.12.2026 (Modell nach Messung)
    expect(k.kostenUsd).toBeCloseTo(0.008, 5);   // Opus 5.5 (seit 17.12.2026): 1000 × 4 $ + 200 × 20 $ je Mio.
  });

  test('Abbruchfest: jede Neuheit liegt als „erfasst" mit Inhalt im Speicher, bevor das Modell gefragt wird', async () => {
    const z = tmp();
    let gesehen: any = null;
    const ki: KiClient = async () => {
      gesehen ??= JSON.parse(fs.readFileSync(path.join(z, 'elemente.json'), 'utf-8'));
      return { text: JSON.stringify(bew()), tokensEin: 10, tokensAus: 5 };
    };
    await verarbeite([mail({ kennung: 'm-1' }), mail({ kennung: 'm-2', messageId: '<b@x>' })], deps(z, ki));
    expect(gesehen['m-1'].status).toBe('erfasst');
    expect(gesehen['m-2'].status).toBe('erfasst');
    expect(gesehen['m-2'].wartend.text).toContain('Erfüllungsnachweis');
    const s = ladeSpeicher(z);
    expect(s.elemente['m-2'].wartend).toBeUndefined();
  });

  test('„erfasst" aus einem abgebrochenen Lauf wird im nächsten Lauf bewertet', async () => {
    const z = tmp();
    const e = mail({ kennung: 'm-x' });
    fs.writeFileSync(path.join(z, 'elemente.json'), JSON.stringify({ 'm-x': { kennung: 'm-x', typ: 'mail', quelle: 'm365', datum: e.datum,
      titel: e.titel, von: e.von, status: 'erfasst', kette: { erfasst: '2026-10-27T11:00:00Z' }, netz: [], begruendung: '', beleg: 'm-x', wartend: e } }));
    const r = await verarbeite([], deps(z, fakeKi([bew()])));
    expect(r.zaehler.vorschlag).toBe(1);
  });

  test('nach drei Fehlversuchen: Einzelmeldung statt endloser Wiederholung', async () => {
    const z = tmp();
    const ki = fakeKi(['kaputt']);
    await verarbeite([mail()], deps(z, ki));
    await verarbeite([], deps(z, ki));
    const r3 = await verarbeite([], deps(z, ki));
    expect(r3.einzeln.map((x) => x.kennung)).toEqual(['m-00000001']);
    expect(r3.alarm.join(' ')).toContain('3× fehlgeschlagen');
    expect(ladeSpeicher(z).elemente['m-00000001'].status).toBe('netz');
    const vorher = ki.aufrufe.length;
    await verarbeite([], deps(z, ki));
    expect(ki.aufrufe.length).toBe(vorher);
  });

  test('Thread-Treffer schlägt die Relevanz: Antwort kommt in den Vorgang, Schritt bleibt', async () => {
    const z = tmp();
    const a = mail({ kennung: 'm-a', messageId: '<a@x>' });
    const b = mail({ kennung: 'm-b', messageId: '<b@x>', datum: '2026-10-22T08:00:00Z', titel: 'AW: danke', text: 'Danke, erledigt.', threadIds: ['<a@x>'], von: 'kopf@maurer.de' });
    await verarbeite([a, b], deps(z, fakeKi([bew(), bew({ relevant: false, begruendung: 'nur Dank', vorschlag: 'f', naechsterSchritt: 'nichts' })])));
    const v = ladeSpeicher(z).vorgaenge[0];
    expect(v.elemente).toEqual(['m-a', 'm-b']);
    expect(v.naechsterSchritt).toBe('Antwort mit Nachweis an die Stadt');
  });

  test('gemeinsame References-Kette ohne direkten Verweis führt nicht zusammen (Ticketsysteme)', async () => {
    const z = tmp();
    const a = mail({ kennung: 'm-a', messageId: '<a@x>', threadIds: ['<ticket@sys>'] });
    const b = mail({ kennung: 'm-b', messageId: '<b@x>', threadIds: ['<ticket@sys>'], titel: 'Anderes Thema' });
    await verarbeite([a, b], deps(z, fakeKi([bew(), bew({ objekt: 'N24', vorgang: { bestehend: null, titel: 'N24 Anderes' } })])));
    expect(ladeSpeicher(z).vorgaenge).toHaveLength(2);
  });

  test('Deckel zählt API-Aufrufe, nicht Elemente; kaputte Kostenzeilen öffnen ihn nicht', async () => {
    const z = tmp();
    const r = await verarbeite([mail({ kennung: 'm-1' }), mail({ kennung: 'm-2', messageId: '<b@x>' })], deps(z, fakeKi(['kaputt']), { deckelProStunde: 2 }));
    expect(r.zaehler.fehler).toBe(1);
    expect(r.zaehler.wartet).toBe(1);
    const z2 = tmp();
    fs.writeFileSync(path.join(z2, 'kosten.jsonl'), '{kaputt\n' + JSON.stringify({ zeit: '2026-10-27T11:30:00Z', aufrufe: 5 }) + '\n');
    const r2 = await verarbeite([mail()], deps(z2, fakeKi([bew()]), { deckelProStunde: 5 }));
    expect(r2.zaehler.wartet).toBe(1);
  });

  test('IBAN verlässt den Server nicht und steht nicht in der Bewertung', async () => {
    const z = tmp();
    const ki = fakeKi([bew({ begruendung: 'Zahlung an DE89 3704 0044 0532 0130 00' })]);
    await verarbeite([mail({ text: 'Bitte überweisen Sie auf DE89370400440532013000 bis 30.11.2026.' })], deps(z, ki));
    expect(ki.aufrufe[0]).not.toContain('DE89370400440532013000');
    expect(JSON.stringify(ladeSpeicher(z).elemente['m-00000001'].bewertung)).not.toMatch(/0532\s?0130/);
  });

  test('Probe schreibt nichts', async () => {
    const z = tmp();
    await verarbeite([mail()], deps(z, fakeKi([bew()]), { probe: true }));
    expect(fs.readdirSync(z)).toEqual([]);
  });
});

describe('Bericht je Vorgang', () => {
  test('eine Zeile je Vorgang mit Freigabe; f nur als Zähler', async () => {
    const z = tmp();
    const e = await verarbeite([mail({ kennung: 'm-a' }),
      mail({ kennung: 'm-k', messageId: '<k@x>', von: 'info@firma.de', titel: 'Info', text: '' })],
    deps(z, fakeKi([bew(), bew({ vorschlag: 'f', vorgang: { bestehend: null, titel: 'Info Firma' }, objekt: null })])));
    const s = ladeSpeicher(z);
    expect(vorgangsZeilen(e.vorgaenge, s.elemente).kenntnis).toBe(1);
    const r = stundenReportSekretariat({ ergebnis: e, elemente: s.elemente, jetzt: new Date('2026-10-27T12:07:00Z'), hinweise: [] });
    /* Owner-Anweisung 03.11.2026: Freigabe mit Kurzbezeichnung, Kennung nur in Klammern. */
    expect(s.vorgaenge[0].kurz).toBeTruthy();
    expect(r).toContain(`Freigabe Vorgang ${s.vorgaenge[0].kurz}`);
    expect(r).not.toContain(`Freigabe Vorgang ${s.vorgaenge[0].kennung}`);
    expect(r).toContain(`**${s.vorgaenge[0].kurz}**`);
    expect(r).toContain(`(\`${s.vorgaenge[0].kennung}\`)`);
    expect(r).toContain('+ 1 zur Kenntnis');
    expect(r).not.toContain('Info Firma');
    const t = telegramZeilen({ ergebnis: e, elemente: s.elemente });
    expect(t.titel).toBe('Neu: 1 Vorgang/Vorgänge');
  });
});

describe('Mieternamen', () => {
  test('voller Name und Nachname; Owner, Behörde, Orte und Lieferanten bleiben', () => {
    const weg = mieterErsetzer(['Erika Musterfrau — Mieter N24 W3', 'Koch Brennstoffe — Dienstleister/Lieferant (MG24)',
      'Beispiel GmbH — Mieter MG24 G1', 'Jürgen Bickel — Mieter L19 W3', 'Anna Bickel — Mieter N24 W5', 'Stadt Tuttlingen — Mieter MG22 G3',
      'Paul Koch — Mieter S28 W1'], ['Tuttlingen']);
    expect(weg('Erika Musterfrau fragt; Musterfrau zahlt; Beispiel GmbH zahlt; WHG W3 Musterfrau')).toBe('Mieter N24 W3 fragt; Mieter N24 W3 zahlt; Mieter MG24 G1 zahlt; WHG W3 Mieter N24 W3');
    expect(weg('Musterfrauenverein')).toBe('Musterfrauenverein');
    expect(weg('Storz&Bickel GmbH, Herr Jürgen Bickel, Anna Bickel')).toBe('Storz&Bickel GmbH, Herr Jürgen Bickel, Mieter N24 W5');
    expect(weg('Nachweis der Stadt Tuttlingen, 78532 Tuttlingen')).toBe('Nachweis der Stadt Tuttlingen, 78532 Tuttlingen');
    expect(weg('Rechnung Koch Brennstoffe; Paul Koch zahlt')).toBe('Rechnung Koch Brennstoffe; Mieter S28 W1 zahlt');
  });
});

describe('Zugangsdaten', () => {
  test('Passwort, PIN, Kennwort werden entfernt — im Prompt und in der Bewertung', async () => {
    expect(ohneZugangsdaten('User: m.b@x.de, PW: Geheim&28; PIN 1234, Kennwort lautet abc')).toBe('User: m.b@x.de, PW: [entfernt]; PIN 1234, Kennwort lautet [entfernt]');
    const z = tmp();
    const ki = fakeKi([bew({ naechsterSchritt: 'Zugang eintragen (User: a, PW: Geheim&28)' })]);
    await verarbeite([mail({ text: 'Zugang: Passwort: Geheim&28 bitte bis 30.11.2026 eintragen' })], deps(z, ki));
    expect(ki.aufrufe[0]).not.toContain('Geheim&28');
    expect(JSON.stringify(ladeSpeicher(z).elemente)).not.toContain('Geheim&28');
  });
});

describe('Fristen, Wartestatus, Netz-Ablage, Korrekturen (Chat-Review 27.10.2026)', () => {
  test('vergangene Frist ist keine Vorgangsfrist, sondern „abgelaufen – prüfen"', async () => {
    const z = tmp();
    await verarbeite([mail({ kennung: 'm-alt' })], deps(z, fakeKi([bew({ bis: '2024-12-31', fakten: { betraege: [], nummern: [], zaehlerstaende: [], fristen: [{ datum: '2025-09-24', was: 'Ablesung' }] } })])));
    const v = ladeSpeicher(z).vorgaenge[0];
    expect([v.frist, v.fristAbgelaufen]).toEqual([null, '2025-09-24']);
    const s = ladeSpeicher(z);
    expect(vorgangsTabelle(vorgangsZeilen(s.vorgaenge, s.elemente, new Date('2026-10-27T12:00:00Z')).zeilen).join('\n')).toContain('abgelaufen 24.09.2025 – prüfen');
  });
  test('künftige Frist gewinnt vor vergangener; am Folgetag wird sie zur abgelaufenen', async () => {
    const z = tmp();
    await verarbeite([mail()], deps(z, fakeKi([bew({ bis: '2026-10-28', fakten: { betraege: [], nummern: [], zaehlerstaende: [], fristen: [{ datum: '2026-10-01', was: 'alt' }] } })])));
    const s = ladeSpeicher(z);
    expect(s.vorgaenge[0].frist).toBe('2026-10-28');
    const morgen = vorgangsZeilen(s.vorgaenge, s.elemente, new Date('2026-10-29T08:00:00Z')).zeilen[0].v;
    expect([morgen.frist, morgen.fristAbgelaufen]).toEqual([null, '2026-10-28']);
  });
  test('wartet auf Owner: Kennzeichen in der Tabelle, keine Freigabezeile; erledigt: nicht mehr gelistet', async () => {
    const z = tmp();
    await verarbeite([mail({ kennung: 'm-1' }), mail({ kennung: 'm-2', messageId: '<b@x>', titel: 'Anderes', text: 'x' })],
      deps(z, fakeKi([bew(), bew({ objekt: 'N24', vorgang: { bestehend: null, titel: 'N24 Anderes' } })])));
    const s = ladeSpeicher(z);
    const [a, b] = s.vorgaenge;
    wendeAn(s.vorgaenge as any, { zeit: '', quelle: 't', art: 'fehler', bezug: [a.kennung], befund: '', aenderung: { vorgang: a.kennung, status: 'wartet', wartetAuf: 'Bauser-Termin 27.10.' } }, '2026-10-27T13:00:00Z');
    wendeAn(s.vorgaenge as any, { zeit: '', quelle: 't', art: 'fehler', bezug: [b.kennung], befund: '', aenderung: { vorgang: b.kennung, status: 'erledigt', verweis: 'Auftrag 20261027-1425' } }, '2026-10-27T13:00:00Z');
    const r = stundenReportSekretariat({ ergebnis: { zaehler: { erfasst: 0, vorgefiltert: 0, bewertet: 0, abgelegtKi: 0, vorschlag: 0, netzEinzeln: 0, wartet: 0, fehler: 0 },
      vorgaenge: s.vorgaenge, einzeln: [], tokensEin: 0, tokensAus: 0, kostenUsd: 0, alarm: [], elemente: [] }, elemente: s.elemente, jetzt: new Date('2026-10-27T14:00:00Z'), hinweise: [] });
    expect(r).toContain('⏸ wartet auf Owner (Bauser-Termin 27.10.)');
    expect(r).not.toContain(`Freigabe Vorgang ${a.kurz}`);
    expect(r).not.toContain(`Freigabe Vorgang ${a.kennung}`);
    expect(r).not.toContain(b.kennung);
  });
  test('Netz-Treffer mit KI „nicht relevant" liegen auch in der Nicht-relevant-Ablage, mit Netz-Vermerk', async () => {
    const z = tmp();
    await verarbeite([mail({ von: 'info@imkerverein.de', titel: 'Rechnung Jahresbeitrag', text: 'Rechnung 25,00 € zahlbar bis 30.11.2026' })],
      deps(z, fakeKi([bew({ relevant: false, begruendung: 'Vereinspost', vorschlag: 'f' })])));
    const nr = JSON.parse(fs.readFileSync(path.join(z, 'nicht-relevant.jsonl'), 'utf-8').trim());
    expect(nr.netz.length).toBeGreaterThan(0);
    expect(ladeSpeicher(z).elemente['m-00000001'].status).toBe('netz');
  });
  test('Korrekturen werden Regeln und Beispiele für das Modell', () => {
    const z = tmp();
    speichereKorrektur(z, { zeit: 'x', quelle: 'Chat', art: 'fehler', bezug: ['v-1'], befund: 'Passwort', regel: 'Zugangsdaten nie speichern.' });
    speichereKorrektur(z, { zeit: 'x', quelle: 'Chat', art: 'bestaetigt', bezug: ['v-2'], befund: 'MG24 EWärmeG: Stadt + Handwerker + PDF ein Vorgang' });
    fs.appendFileSync(path.join(z, 'korrekturen.jsonl'), '{kaputt\n');
    /* Seit 17.12.2026 (KI-first, Punkt 8): global nur allgemeine Regeln; Beispiele und fallbezogene Regeln holt
       passendeKorrekturen je Post (3–5 passende). */
    expect(korrekturZeilen(ladeKorrekturen(z))).toEqual(['Korrektur des Owners: Zugangsdaten nie speichern.']);
    const p = passendeKorrekturen(ladeKorrekturen(z), { titel: 'MG24 EWärmeG Erfüllungsnachweis Stadt', text: 'PDF anbei' });
    expect(p.some((x) => x.includes('MG24 EWärmeG'))).toBe(true);
  });
  test('Lernschleife: fallbezogene Regel mit Kundennummer nur bei passender Post', () => {
    const z = tmp();
    speichereKorrektur(z, { zeit: 'x', quelle: 'Chat', art: 'fehler', bezug: ['v-1'], befund: 'SWT Kundennummer 4711234 gehört zu N24', regel: 'Kundennummer 4711234 ist N24.' });
    expect(korrekturZeilen(ladeKorrekturen(z))).toEqual([]);
    expect(passendeKorrekturen(ladeKorrekturen(z), { titel: 'Rechnung', text: 'Kunden-Nr. 4711234' })).toHaveLength(1);
    expect(passendeKorrekturen(ladeKorrekturen(z), { titel: 'Urlaubsgrüße', text: 'Hallo' })).toHaveLength(0);
  });
});

/* ── Vorlauf-Suche vor dem Briefing (Vorschlag 4a, 07.11.2026) ── */
import { zuordnungsFragen, VORBRIEFING_DECKEL_USD } from '../index.js';
import { SEK_MODELL } from '../ki.js';

describe('4a: Kostendeckel je Lauf und Zuordnungsfragen', () => {
  test('Deckel erreicht → Rest wartet, kein Fehlversuch, Lauf meldet es', async () => {
    const z = tmp();
    const ki = fakeKi([bew()]);
    const liste = ['m-1', 'm-2', 'm-3'].map((k, i) => mail({ kennung: k, messageId: `<${k}@x>`, titel: `Thema ${k}`, datum: `2026-10-2${i + 1}T08:00:00Z` }));
    // je Aufruf 1000/200 Tokens = 0,008 $ (Opus 5.5 seit 17.12.2026; vorher Sonnet 0,004 $); Deckel 0,014 $ → nach zwei Aufrufen Schluss
    const e = await verarbeite(liste, deps(z, ki, { kostenDeckelUsd: 0.014 }));
    expect(ki.aufrufe.length).toBe(2);
    expect(e.kostendeckel).toBe(true);
    expect(e.zaehler.wartet).toBe(1);
    const s = ladeSpeicher(z);
    expect(s.elemente['m-3'].status).toBe('wartet');
    expect(s.elemente['m-3'].versuche).toBeUndefined();
  });
  test('ohne Deckel unverändert', async () => {
    const z = tmp();
    const e = await verarbeite([mail({ kennung: 'm-9' })], deps(z, fakeKi([bew()])));
    expect(e.kostendeckel).toBeUndefined();
    expect(VORBRIEFING_DECKEL_USD).toBe(1.5);
  });
  test('Fragen nur für offene Vorgänge mit Freigabebedarf, mit Freigabewort', () => {
    const v = (teil: any) => ({ kennung: 'v-1', kurz: 'MG24-EWaermeG-Stadt', titel: 't', objekt: 'MG24', status: 'offen', erstellt: '', aktualisiert: '',
      frist: null, vorschlag: 'c', naechsterSchritt: 'Antwort mit Nachweis an die Stadt', begruendung: '', elemente: [], ...teil });
    const f = zuordnungsFragen([v({}), v({ kennung: 'v-2', kurz: 'X', status: 'wartet' }), v({ kennung: 'v-3', kurz: 'Y', vorschlag: 'f' })] as any);
    expect(f).toEqual([{ kurz: 'MG24-EWaermeG-Stadt', frage: 'Antwortentwurf · Absender: A – Antwort mit Nachweis an die Stadt', freigabe: 'Freigabe Vorgang MG24-EWaermeG-Stadt' }]);
    expect(zuordnungsFragen([v({ kurz: 'Mieter Huber' })] as any, (t) => t.replace('Huber', '[Mieter]'))[0].kurz).toBe('Mieter [Mieter]');
  });
});

describe('vorgangsFrist mit eigenen Fristen', () => {
  test('offene Owner-Frist bleibt, wenn Element-Fristen abgelaufen sind (v-02785f44)', async () => {
    const { vorgangsFrist } = await import('../lauf.js');
    const el: any = { bewertung: { bis: '2026-11-09', fakten: { fristen: [] } } };
    expect(vorgangsFrist([el], '2026-11-13T08:00:00Z')).toEqual({ frist: null, fristAbgelaufen: '2026-11-09' });
    expect(vorgangsFrist([el], '2026-11-13T08:00:00Z', [{ termin: '2026-11-20' }, { termin: '2026-11-11', erledigt: '2026-11-09' }]))
      .toEqual({ frist: '2026-11-20', fristAbgelaufen: null });
    expect(vorgangsFrist([el], '2026-11-13T08:00:00Z', [{ termin: '2026-11-21' }, { termin: '2026-12-06' }]).frist).toBe('2026-11-21');
  });
});
