/**
 * KI-first (Owner-Freigabe 17.12.2026 15:43: „Freigegeben, bauen – Sekretariat KI-first nach Panel (Vorfilter entmachten,
 * Netz auf alles, Kandidatensuche, KI weckt, Recall-Messung)“).
 *
 * Grundsatz: Die KI entscheidet, was eine Nachricht bedeutet. Der Code stellt sicher, dass keine unzulässige oder
 * unbelegte Handlung daraus entsteht. Diese Datei prüft die Sicherungen des Codes:
 *   - Gesundheitssperre vor JEDEM Modellaufruf (nur künstliche Inhalte, C5);
 *   - Ergebnis-Matrix: still nur bei KI „unwichtig“ + kein Netz + vollständig gelesen, sonst Prüfposition;
 *   - Spam: an die KI, Wirkung nur mit Verlauf;
 *   - Kandidatensuche über alle Vorgänge (auch ruhend/erledigt), Mandantgrenze;
 *   - KI weckt: „nur Information“ weckt nicht, „geändert“ schon;
 *   - Prüfliste im Dashboard (Q03/Q06/N07) und Gesundheitsliste;
 *   - Stichprobe stiller Ablagen.
 */
import { describe, expect, test, afterEach } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verarbeite, ladeSpeicher, type Element, type KiClient, type Bewertung } from '../index.js';
import { pruefeModellEingabe, GesundheitsSperre, gesundheitBefund } from '../element.js';
import { anthropicClient } from '../ki.js';
import { sucheKandidaten, aehnlichkeit, trigramme } from '../kandidatensuche.js';
import { aendereVorgang } from '../speicher.js';
import { auswahl } from '../nicht-zugeordnet.js';
import { istStill, waehle, isoWoche, stichprobePruefen } from '../stichprobe.js';
import { inhaltUnvollstaendig } from '../lauf.js';
import { STANDARD_REGELN } from '../../mail-register/relevanz.js';
import { STANDARD_DOK_REGELN } from '../../doc-register/relevanz.js';

const R = STANDARD_REGELN;
const D = STANDARD_DOK_REGELN;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sek-kifirst-'));

function bew(teil: Partial<Bewertung> & Record<string, unknown> = {}): Bewertung {
  return {
    relevant: true, begruendung: 'Test', objekt: 'MG24', vorgang: { bestehend: null, titel: 'MG24 Testvorgang' }, art: 'anfrage',
    fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] }, erwartet: null, bis: null, vorschlag: 'a',
    naechsterSchritt: 'prüfen', ...teil,
  } as Bewertung;
}
function mail(teil: Partial<Element> = {}): Element {
  return { typ: 'mail', kennung: 'm-k0000001', quelle: 'm365', datum: '2026-12-17T07:00:00Z', titel: 'Hallo', von: 'freund@web.de',
    text: 'Schönes Wochenende!', messageId: '<k1@x>', threadIds: [], ordner: 'Posteingang', kopf: {}, ...teil };
}
function fakeKi(antworten: Bewertung[]): KiClient & { aufrufe: string[] } {
  const aufrufe: string[] = [];
  let i = 0;
  const f: any = async (_s: string, n: string) => { aufrufe.push(n); return { text: JSON.stringify(antworten[Math.min(i++, antworten.length - 1)]), tokensEin: 1, tokensAus: 1 }; };
  f.aufrufe = aufrufe;
  return f;
}
const kontext = { objekte: [{ kuerzel: 'MG24', adresse: 'Marktgasse 24, 78532 Tuttlingen' }], kontakte: [], fristen: [], vorgaben: [] };
const deps = (zustand: string, ki: KiClient, jetzt = '2026-12-17T08:00:00Z', extra: Record<string, unknown> = {}) =>
  ({ zustand, regeln: R, dokRegeln: D, ki, kontext, deckelProStunde: null as number | null, jetzt: new Date(jetzt), ...extra });

describe('Gesundheitssperre (künstliche Inhalte)', () => {
  const echtesFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = echtesFetch; });

  test('eindeutige Quelle → sicher; Mischversicherer und Wortanfang → nur Verdacht', () => {
    expect(gesundheitBefund({ typ: 'mail', titel: 'Termin', von: 'info@praxis-muster.example' })?.art).toBe('sicher');
    expect(gesundheitBefund({ typ: 'mail', titel: 'Beitrag', von: 'service@debeka.de' })?.art).toBe('verdacht');
    expect(gesundheitBefund({ typ: 'mail', titel: 'Ihr Arztbrief', von: 'a@b.example' })?.art).toBe('verdacht');
    expect(gesundheitBefund({ typ: 'mail', titel: 'Rechnung Dachdecker', von: 'a@b.example' })).toBeNull();
  });

  test('pruefeModellEingabe sperrt Gesundheitsadressen und -betreffe, lässt Gewöhnliches durch', () => {
    expect(() => pruefeModellEingabe('Von: info@praxis-muster.example\nBetreff: Termin')).toThrow(GesundheitsSperre);
    expect(() => pruefeModellEingabe('Von: a@b.example\nBetreff: Laborbefund 2026')).toThrow(GesundheitsSperre);
    expect(() => pruefeModellEingabe('Von: a@b.example\nAnhänge: Arztbrief.pdf')).toThrow(GesundheitsSperre);
    expect(() => pruefeModellEingabe('Von: handwerker@dach.example\nBetreff: Angebot Dach MG24')).not.toThrow();
  });

  test('der KI-Client ruft das Netz bei gesperrtem Inhalt nie auf', async () => {
    let netz = 0;
    globalThis.fetch = (async () => { netz++; return new Response('{}'); }) as any;
    const ki = anthropicClient('test-schluessel');
    await expect(ki('System', 'Von: info@klinikum-muster.example\nBetreff: Befund')).rejects.toThrow(GesundheitsSperre);
    expect(netz).toBe(0);
  });

  test('Sperre im Lauf: Eingang landet lokal als Gesundheit, kein KI-Fehler, keine Wiederholung', async () => {
    const z = tmp();
    /* Absender unauffällig, aber der Anhang trägt ein Gesundheitswort — die Sperre greift erst im Client. */
    const gesperrt: KiClient = async (_s, n) => { pruefeModellEingabe(n); return { text: JSON.stringify(bew()), tokensEin: 1, tokensAus: 1 }; };
    const e = mail({ kennung: 'm-k0000009', von: 'post@verein.example', titel: 'Unterlagen', anhaenge: ['Laborbefund.pdf'] });
    await verarbeite([e], deps(z, gesperrt));
    const st = ladeSpeicher(z).elemente['m-k0000009'] as any;
    expect(st.status).toBe('abgelegt');
    expect(st.vorfilter).toBe('Gesundheit');
    expect(ladeSpeicher(z).vorgaenge).toHaveLength(0);
  });

  test('Vorfilter Gesundheit: KI wird nie gefragt, Eintrag bleibt für die Liste „Privat/Gesundheit“ sichtbar', async () => {
    const z = tmp();
    const ki = fakeKi([bew()]);
    await verarbeite([mail({ kennung: 'm-k0000002', von: 'info@praxis-muster.example', titel: 'Termin' })], deps(z, ki));
    expect(ki.aufrufe).toHaveLength(0);
    const st = ladeSpeicher(z).elemente['m-k0000002'] as any;
    expect(st.gesundheit.art).toBe('sicher');
    const l = auswahl([{ id: 'm-k0000002', typ: 'mail', quelle: 'm365', datum: '2026-12-16T07:00:00Z', titel: 'Termin', von: 'x', status: 'abgelegt',
      begruendung: st.begruendung, vorfilter: 'Gesundheit' }], new Date('2026-12-17T08:00:00Z'));
    expect(l.map((x) => x.art)).toEqual(['gesundheit']);
  });
});

describe('Ergebnis-Matrix', () => {
  test('KI unwichtig + kein Netz + vollständig gelesen → still abgelegt', async () => {
    const z = tmp();
    await verarbeite([mail()], deps(z, fakeKi([bew({ relevant: false, vorgang: null, naechsterSchritt: '' } as any)])));
    expect((ladeSpeicher(z).elemente['m-k0000001'] as any).status).toBe('abgelegt');
  });
  test('KI unwichtig, aber nicht vollständig gelesen → sichtbare Prüfposition', async () => {
    const z = tmp();
    const e = await verarbeite([mail({ lesefehler: 'Text nicht lesbar' } as any)], deps(z, fakeKi([bew({ relevant: false, vorgang: null, naechsterSchritt: '' } as any)])));
    const st = ladeSpeicher(z).elemente['m-k0000001'] as any;
    expect(st.status).toBe('netz');
    expect(st.begruendung).toContain('nicht vollständig gelesen');
    expect(e.einzeln).toHaveLength(1);
  });
  test('KI unwichtig, Netz schlägt an → Prüfposition mit Fundstelle', async () => {
    const z = tmp();
    await verarbeite([mail({ titel: 'Ihre Rechnung', text: 'Betrag 1.234,56 € fällig bis 30.12.2026, bitte überweisen.' })],
      deps(z, fakeKi([bew({ relevant: false, vorgang: null, naechsterSchritt: '' } as any)])));
    const st = ladeSpeicher(z).elemente['m-k0000001'] as any;
    expect(st.status).toBe('netz');
    expect(st.begruendung).toMatch(/Netz: /);
  });
  test('Spam: geht an die KI; „relevant“ ohne Verlauf → Prüfposition statt Vorgang', async () => {
    const z = tmp();
    const ki = fakeKi([bew()]);
    await verarbeite([mail({ ordner: 'Junk-E-Mail [Spam/Papierkorb]' })], deps(z, ki));
    expect(ki.aufrufe).toHaveLength(1);
    expect((ladeSpeicher(z).elemente['m-k0000001'] as any).status).toBe('netz');
    expect(ladeSpeicher(z).vorgaenge).toHaveLength(0);
  });
  test('Prüfposition erscheint in der Dashboard-Liste, auch ohne Betreff-Merkmal (Q03/Q06/N07)', () => {
    const l = auswahl([{ id: 'm-1', typ: 'mail', quelle: 'yahoo', datum: '2026-12-16T07:00:00Z', titel: 'Hallo', von: 'x@y.example',
      status: 'netz', begruendung: 'Netz: Frist/Datum mit Aufforderung' }], new Date('2026-12-17T08:00:00Z'));
    expect(l).toHaveLength(1);
    expect(l[0].art).toBe('pruefung');
  });
  test('unvollständig: zu langer Text, Lesefehler, nicht lesbarer Anhang', () => {
    expect(inhaltUnvollstaendig(mail({ lesefehler: 'x' } as any))).toBeTruthy();
    expect(inhaltUnvollstaendig(mail({ text: 'a'.repeat(70_000) }))).toBeTruthy();
    expect(inhaltUnvollstaendig(mail({ text: '--- Anhang a.pdf ---\n(PDF ohne Textebene — Scan, nicht lesbar)' }))).toBeTruthy();
    expect(inhaltUnvollstaendig(mail())).toBeFalsy();
  });
});

describe('KI weckt nur mit Wirkung', () => {
  test('„nur Information“ zu einem wartenden Vorgang weckt nicht; „geändert“ weckt', async () => {
    const z = tmp();
    await verarbeite([mail({ titel: 'Angebot Dach MG24', text: 'Angebot anbei.' })], deps(z, fakeKi([bew()])));
    const kennung = ladeSpeicher(z).vorgaenge[0].kennung;
    await aendereVorgang(z, kennung, (v: any) => { v.status = 'wartet'; v.warten = { worauf: 'Antwort Dachdecker', seit: '2026-12-17T08:00:00Z', bis: '2027-01-15', worte: [] }; });
    expect(ladeSpeicher(z).vorgaenge[0].status).toBe('wartet');
    const info = bew({ vorgang: { bestehend: kennung, titel: 'x' }, zuordnung: 'bestehend', wirkung: 'info', fundstelle: 'Danke' } as any);
    await verarbeite([mail({ kennung: 'm-k0000003', messageId: '<k3@x>', titel: 'Danke', text: 'Danke, erhalten.', datum: '2026-12-17T09:00:00Z' })],
      deps(z, fakeKi([info]), '2026-12-17T09:30:00Z'));
    expect(ladeSpeicher(z).vorgaenge.find((v) => v.kennung === kennung)!.status).toBe('wartet');
    const neu = bew({ vorgang: { bestehend: kennung, titel: 'x' }, zuordnung: 'bestehend', wirkung: 'geaendert', fundstelle: 'Preis erhöht' } as any);
    await verarbeite([mail({ kennung: 'm-k0000004', messageId: '<k4@x>', titel: 'Neues Angebot', text: 'Preis erhöht.', datum: '2026-12-17T10:00:00Z' })],
      deps(z, fakeKi([neu]), '2026-12-17T10:30:00Z'));
    expect(ladeSpeicher(z).vorgaenge.find((v) => v.kennung === kennung)!.status).toBe('offen');
  });
});

describe('Kandidatensuche', () => {
  const vorgaenge: any[] = [
    { kennung: 'v-erl00001', kurz: 'MG24-Dach', titel: 'MG24 Dachsanierung Angebot Müller', objekt: 'MG24', status: 'erledigt', elemente: [] },
    { kennung: 'v-ruh00001', kurz: 'N24-Strom', titel: 'N24 Stromliefervertrag SWT 2027', objekt: 'N24', status: 'ruhend', elemente: [] },
    { kennung: 'v-fam00001', kurz: 'Fam-Rente', titel: 'Rente Bescheid DRV', objekt: null, mandant: 'familie', status: 'offen', elemente: [] },
    { kennung: 'v-abg00001', kurz: 'Alt', titel: 'MG24 Dachsanierung alt', objekt: 'MG24', status: 'abgelegt', elemente: [] },
  ];
  test('findet auch erledigte und ruhende Vorgänge, nie abgelegte', async () => {
    const k = await sucheKandidaten({ typ: 'mail', quelle: 'm365', titel: 'Rückfrage Dachsanierung MG24', text: 'Angebot Müller' }, vorgaenge, {});
    expect(k.map((x) => x.kennung)).toContain('v-erl00001');
    expect(k.map((x) => x.kennung)).not.toContain('v-abg00001');
    const k2 = await sucheKandidaten({ typ: 'mail', quelle: 'm365', titel: 'SWT Stromliefervertrag 2027 N24' }, vorgaenge, {});
    expect(k2.map((x) => x.kennung)).toContain('v-ruh00001');
  });
  test('Mandantgrenze: Familienpost sieht nur Familienakten, Owner-Post nie Familienakten', async () => {
    const f = await sucheKandidaten({ typ: 'mail', quelle: 'gmx', titel: 'Rente Bescheid DRV' }, vorgaenge, {});
    expect(f.every((x) => x.kennung === 'v-fam00001')).toBe(true);
    const o = await sucheKandidaten({ typ: 'mail', quelle: 'm365', titel: 'Rente Bescheid DRV' }, vorgaenge, {});
    expect(o.map((x) => x.kennung)).not.toContain('v-fam00001');
  });
  test('Vektor optional: ohne Dienst bleibt die Volltextsuche', async () => {
    const k = await sucheKandidaten({ typ: 'mail', quelle: 'm365', titel: 'Dachsanierung MG24' }, vorgaenge, {}, { vektor: async () => null });
    expect(k.length).toBeGreaterThan(0);
    expect(aehnlichkeit(trigramme('Dachsanierung'), trigramme('Dachsanierung'))).toBeCloseTo(1, 5);
  });
});

describe('Stichprobe stiller Ablagen', () => {
  test('nur still Abgelegtes, nie Gesundheit oder eigene Ablagen', () => {
    expect(istStill({ status: 'abgelegt' })).toBe(true);
    expect(istStill({ status: 'abgelegt', vorgang: 'v-1' })).toBe(false);
    expect(istStill({ status: 'netz' })).toBe(false);
    expect(istStill({ status: 'abgelegt', vorfilter: 'Gesundheit' })).toBe(false);
    expect(istStill({ status: 'abgelegt', begruendung: 'Eigene Ablage (cc)' })).toBe(false);
  });
  test('höchstens 35, je Woche wiederholbar', () => {
    const viele = Array.from({ length: 80 }, (_, i) => ({ id: `m-${i}` }));
    const a = waehle(viele, '2026-W51');
    expect(a).toHaveLength(35);
    expect(waehle(viele, '2026-W51')).toEqual(a);
    expect(isoWoche(new Date('2026-12-17T12:00:00Z'))).toBe('2026-W51');
  });
  test('Zweitprüfung zählt Verdachtsfälle', async () => {
    let i = 0;
    const ki: KiClient = async () => ({ text: JSON.stringify({ urteil: i++ === 0 ? 'relevant' : 'unwichtig', grund: 'x' }), tokensEin: 1, tokensAus: 1 });
    const still = [1, 2, 3].map((n) => ({ id: `m-${n}`, typ: 'mail', quelle: 'm365', datum: '2026-12-16', titel: 't', von: 'v', begruendung: 'KI: Werbung' }));
    const sp = await stichprobePruefen({ still, ki, lesen: async () => 'Text', jetzt: new Date('2026-12-17T12:00:00Z') });
    expect(sp.geprueft).toBe(3);
    expect(sp.relevant).toBe(1);
  });
});

/* Bilder lesen (KI-first 17.12.2026): 90-Tage-Probe — 190 Bildschirmfotos und 40 Foto-Anhänge blieben ungelesen. */
describe('KI-first – Bilder werden gelesen', () => {
  test('bildTyp erkennt PNG, JPEG, GIF, WebP und sonst nichts', async () => {
    const { bildTyp } = await import('../belegdaten.js');
    expect(bildTyp(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]))).toBe('image/png');
    expect(bildTyp(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0]))).toBe('image/jpeg');
    expect(bildTyp(Buffer.from('GIF89a......'))).toBe('image/gif');
    expect(bildTyp(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(bildTyp(Buffer.from('%PDF-1.7 ....'))).toBeNull();
  });

  test('bildDateiText: verkleinert, eigener Auftrag, Ablage je Inhalt, Deckel', async () => {
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const sharp = (await import('sharp')).default;
    const { bildDateiText } = await import('../belegdaten.js');
    const ablage = fs.mkdtempSync(path.join(os.tmpdir(), 'bild-'));
    const gross = await sharp({ create: { width: 4000, height: 3000, channels: 3, background: '#808080' } }).png().toBuffer();
    const aufrufe: Array<{ breite: number; auftrag?: string }> = [];
    const leser = async (bilder: Buffer[], auftrag?: string) => {
      const m = await sharp(bilder[0]).metadata();
      aufrufe.push({ breite: Math.max(m.width ?? 0, m.height ?? 0), auftrag });
      return { text: 'Foto eines grauen Hintergrunds', kostenUsd: 0 };
    };
    const lies = bildDateiText(leser, ablage, 1000);
    expect(await lies(gross)).toBe('Foto eines grauen Hintergrunds');
    expect(await lies(gross)).toBe('Foto eines grauen Hintergrunds');   // aus der Ablage
    expect(aufrufe.length).toBe(1);
    expect(aufrufe[0].breite).toBeLessThanOrEqual(1568);
    expect(aufrufe[0].auftrag).toContain('was das Bild zeigt');
    expect(await lies(Buffer.from('kein Bild'))).toBe('');
    fs.rmSync(ablage, { recursive: true, force: true });
  });

  test('Bildanhang mit eigenem Abschnitt gilt als gelesen, sonst nicht', async () => {
    const { inhaltUnvollstaendig } = await import('../lauf.js');
    const anhaenge = ['icu-server-photo.jpeg', 'image001.png'];
    expect(inhaltUnvollstaendig({ typ: 'mail', text: 'Serverbericht', anhaenge } as any)).toContain('icu-server-photo.jpeg');
    expect(inhaltUnvollstaendig({ typ: 'mail', text: 'Serverbericht\n\n--- Anhang icu-server-photo.jpeg ---\n(Bildinhalt)\nFoto eines Serverschranks', anhaenge } as any)).toBeNull();
    expect(inhaltUnvollstaendig({ typ: 'mail', text: 'x\n\n--- Anhang icu-server-photo.jpeg ---\n(nicht lesbar: Bild nicht gelesen)', anhaenge } as any)).toContain('nicht lesbar');
  });

  test('Dokumentregister liest Bilddateien, HEIC nicht', async () => {
    const { brauchtText } = await import('../../doc-register/relevanz.js');
    expect(brauchtText({ name: 'Bildschirmfoto 2026-12-15 um 10.12.13.png', pfad: '/Austausch/x.png' })).toBe(true);
    expect(brauchtText({ name: 'foto.JPG', pfad: '/Austausch/foto.JPG' })).toBe(true);
    expect(brauchtText({ name: 'IMG_1.heic', pfad: '/Austausch/IMG_1.heic' })).toBe(false);
  });
});

/* Guthaben-Alarm (Owner-Freigabe 17.12.2026 22:21): Sperre zählt nicht als Fehlversuch, keine weiteren Aufrufe im Lauf. */
describe('Guthaben-Alarm – Sekretariat-Lauf', () => {
  const echtesFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = echtesFetch; });

  test('Abrechnungssperre: „nicht bewertet (Guthaben)“, kein Fehlversuch, Rest des Laufs ohne Aufruf, nie still', async () => {
    const { KiSperreFehler } = await import('../../../shared/ki-sperre.js');
    const z = tmp();
    let aufrufe = 0;
    const ki: any = async () => { aufrufe++; throw new KiSperreFehler('Monatslimit erreicht', 'Anthropic 400: You have reached your specified API usage limits'); };
    const els = [mail({ kennung: 'm-s0000001', messageId: '<s1@x>' }), mail({ kennung: 'm-s0000002', messageId: '<s2@x>' }), mail({ kennung: 'm-s0000003', messageId: '<s3@x>' })];
    await verarbeite(els, deps(z, ki));
    await verarbeite(els, deps(z, ki, '2026-12-17T09:00:00Z'));
    await verarbeite(els, deps(z, ki, '2026-12-17T10:00:00Z'));
    expect(aufrufe).toBe(3);   // je Lauf genau ein Aufruf, dann Halt
    const s = ladeSpeicher(z);
    for (const k of ['m-s0000001', 'm-s0000002', 'm-s0000003']) {
      const st: any = s.elemente[k];
      expect(st.status).toBe('fehler');
      expect(st.begruendung).toContain('nicht bewertet (Guthaben)');
      expect(st.versuche ?? 0).toBe(0);   // drei gesperrte Läufe → keine Einzelmeldung
    }
  });

  test('der Client kennzeichnet die echte API-Antwort als Sperre und vermerkt sie', async () => {
    const d = path.join(tmp(), 'ki-sperre.json');
    const { KI_SPERRE_DATEI, istSperreFehler } = await import('../../../shared/ki-sperre.js');
    expect(KI_SPERRE_DATEI.startsWith(os.tmpdir())).toBe(true);   // nie die echte Datei
    globalThis.fetch = (async () => new Response('{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}', { status: 400 })) as any;
    let fehler = '';
    try { await anthropicClient('k')('System', 'Von: a@b.example\nBetreff: Test'); } catch (x: any) { fehler = String(x.message); }
    expect(istSperreFehler(fehler)).toBe(true);
    expect(fehler).toContain('Guthaben leer');
    void d;
  });
});
