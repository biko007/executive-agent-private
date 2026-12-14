/**
 * Umbau Stufe 6 (Owner-Freigabe 14.12.2026 17:40): Zahlungsabgleich mit harten Sperren. Neue Fälle laut Plan:
 * fremder Mandant, nur Name, Teilzahlung, Rücklastschrift — dazu Sammelzahlung und die eine Toleranzregel.
 */
import { describe, expect, test } from 'bun:test';
import { kontoMandant, vorgangMandant, mandantPasst, betragGleich } from '../sperren.js';
import { findeZahlung, beinaheTreffer, merkmaleVon, type Merkmale, type Umsatz } from '../zahlungsabgleich.js';
import { teilzahlungFinden, sammelzahlungenFinden, ruecklastschriftFinden } from '../zahlungsfaelle.js';
import { schlussGrund } from '../schlussregel.js';
import { bedingungErfuellt, ruhenBedingung } from '../ruhen.js';
import { geschaeftsfakten } from '../fakten.js';

const objekte = new Map([['mg24', 'personal'], ['n24', 'la_perla_gmbh'], ['abc', 'personal']]);
const GIRO = kontoMandant('Jürgen Bickel', 107);       // VOBA …0028
const MIET = kontoMandant('Jürgen Bickel', 7);          // KSK …9268, ohne Eintrag als gemischt
const LAPERLA = kontoMandant('La Perla GmbH', 4);
const u = (id: number, datum: string, betrag: number, gegenueber: string, text = '', mandant = GIRO, konto = 'Giro'): Umsatz =>
  ({ id, datum, betrag, gegenueber, ibanEnde: '', text, konto, mandant });
const m = (teil: Partial<Merkmale>): Merkmale => ({ kennung: 'v-1', betraege: new Map(), richtung: 'aus', worte: [], ibanEnden: [], ...teil });
const HEUTE = '2026-12-14';

describe('(a) Mandant', () => {
  test('Kontoinhaber und Stammdaten', () => {
    expect(kontoMandant(null, 534).traeger).toBe('personal');
    expect(kontoMandant('Sängerheim Holding GmbH', 3).traeger).toBe('saengerheim');
    expect(kontoMandant('Fremde AG', 99).traeger).toBe('unbekannt');
    // Immobilienkonto nach ID, nie nach Name (Owner 14.12.2026: Konten umbenannt)
    expect(kontoMandant('Jürgen Bickel', 6).immobilienKonto).toBe(true);
    expect(kontoMandant('La Perla GmbH', 202).immobilienKonto).toBe(true);
    expect(kontoMandant('Jürgen Bickel', 107).immobilienKonto).toBe(false);
    expect(kontoMandant('Jürgen Bickel', null).immobilienKonto).toBe(false);
    // Objekt einer Gesellschaft (GP9 = Sängerheim, Owner 14.12.2026): Träger aus dem Objekt, nicht „unbekannt“
    const gp9 = vorgangMandant({ objekt: 'GP9' } as any, new Map([['gp9', 'saengerheim']]));
    expect(gp9.traeger).toBe('saengerheim');
    expect(mandantPasst(kontoMandant('Sängerheim Holding GmbH', 3), gp9)).toBe(true);
    expect(mandantPasst(kontoMandant('Jürgen Bickel', 107), gp9)).toBe(false);
    expect(vorgangMandant({ objekt: 'N24', mandant: undefined }, objekte)).toEqual({ traeger: 'la_perla_gmbh', objektVorgang: true });
    expect(vorgangMandant({ objekt: 'abc-raum', mandant: undefined }, objekte)).toEqual({ traeger: 'personal', objektVorgang: true });
    expect(vorgangMandant({ objekt: null, mandant: 'FoTA' }, objekte).traeger).toBe('unbekannt');
  });
  test('Fehlerbild 4: Mietkonto nie für einen privaten Vorgang; Objektvorgang darf privat bezahlt werden; fremde GmbH nie', () => {
    const privat = vorgangMandant({ objekt: 'privat', mandant: undefined }, objekte);
    const mg24 = vorgangMandant({ objekt: 'MG24', mandant: undefined }, objekte);
    const n24 = vorgangMandant({ objekt: 'N24', mandant: undefined }, objekte);
    expect(mandantPasst(MIET, privat)).toBe(false);
    expect(mandantPasst(GIRO, privat)).toBe(true);
    expect(mandantPasst(MIET, mg24)).toBe(true);
    expect(mandantPasst(GIRO, mg24)).toBe(true);
    expect(mandantPasst(GIRO, n24)).toBe(false);
    expect(mandantPasst(LAPERLA, n24)).toBe(true);
    expect(mandantPasst(kontoMandant('Fremde AG', null), privat)).toBe(false);   // unbekannt → fail-closed
  });
  test('Gemischtes Konto (Owner 14.12.2026 19:27, KSK …9268): privat und eigene Objekte ja, fremde Rechtsträger nie', () => {
    const GEMISCHT = kontoMandant('Jürgen Bickel', 7, true);
    const privat = vorgangMandant({ objekt: 'privat', mandant: undefined }, objekte);
    expect(GEMISCHT).toEqual({ traeger: 'personal', immobilienKonto: false });
    expect(mandantPasst(GEMISCHT, privat)).toBe(true);
    expect(mandantPasst(GEMISCHT, vorgangMandant({ objekt: 'MG24', mandant: undefined }, objekte))).toBe(true);
    expect(mandantPasst(GEMISCHT, vorgangMandant({ objekt: 'N24', mandant: undefined }, objekte))).toBe(false);       // La Perla
    expect(mandantPasst(GEMISCHT, vorgangMandant({ objekt: null, mandant: 'bikolino' }, objekte))).toBe(false);
    expect(mandantPasst(GEMISCHT, vorgangMandant({ objekt: null, mandant: 'familie' }, objekte))).toBe(false);
    // Stromkonten bleiben reine Objektkonten (Befund 14.12.2026: nur Mieter-Strom und Gebühren)
    expect(kontoMandant('Bickel / Jürgen', 6).immobilienKonto).toBe(true);
    // Abgleich: privater Vorgang, exakter Betrag vom gemischten Konto → Treffer; La-Perla-Vorgang → kein Treffer
    const umsatz = u(7, '2026-12-11', -100.70, 'Zisch Frisch Getränke', 'Lastschrift', GEMISCHT);
    const betraege = new Map([[10070, { frueh: '2026-12-01', spaet: '2026-12-01' }]]);
    expect(findeZahlung(m({ betraege, worte: ['zisch'], mandant: privat }), [umsatz], new Set(), HEUTE)?.id).toBe(7);
    const laPerla = m({ betraege, worte: ['zisch'], mandant: vorgangMandant({ objekt: 'N24', mandant: undefined }, objekte) });
    expect(findeZahlung(laPerla, [umsatz], new Set(), HEUTE)).toBeNull();
    expect(beinaheTreffer(laPerla, [umsatz], new Set(), HEUTE)).toBeNull();
    // Name nie allein gilt unverändert
    expect(findeZahlung(m({ worte: ['zisch'], mandant: privat }), [umsatz], new Set(), HEUTE)).toBeNull();
  });
  test('Abgleich und Beinahe-Treffer: fremder Mandant → weder Treffer noch Vorschlag', () => {
    const mm = m({ betraege: new Map([[10070, { frueh: '2026-12-01', spaet: '2026-12-01' }]]), worte: ['zisch'], mandant: vorgangMandant({ objekt: 'privat', mandant: undefined }, objekte) });
    const mietUmsatz = u(1, '2026-12-11', -100.70, 'Zisch Frisch Getränke', 'Lastschrift', MIET);
    expect(findeZahlung(mm, [mietUmsatz], new Set(), HEUTE)).toBeNull();
    expect(beinaheTreffer(mm, [mietUmsatz], new Set(), HEUTE)).toBeNull();
    expect(findeZahlung(mm, [{ ...mietUmsatz, mandant: GIRO }], new Set(), HEUTE)?.id).toBe(1);
  });
  test('merkmaleVon trägt den Mandanten nur mit Stammdaten', () => {
    const v: any = { kennung: 'v-1', kurz: 'MG24-X', titel: 'MG24 X', objekt: 'MG24', naechsterSchritt: '', erstellt: '2026-12-01T00:00:00Z' };
    expect(merkmaleVon(v, []).mandant).toBeUndefined();
    expect(merkmaleVon(v, [], objekte).mandant).toEqual({ traeger: 'personal', objektVorgang: true });
  });
});

describe('(b) Name nie allein', () => {
  test('Name ohne belegten Betrag und ohne Nummer: kein Treffer, kein Vorschlag (Milkau ↔ „frisch“)', () => {
    const mm = m({ worte: ['frisch'] });
    const milkau = u(2, '2026-11-30', -143.42, 'Milkau Frischemaerkte KG');
    expect(findeZahlung(mm, [milkau], new Set(), HEUTE)).toBeNull();
    expect(beinaheTreffer(mm, [milkau], new Set(), HEUTE)).toBeNull();
  });
});

describe('(c) eine Toleranzregel', () => {
  test('exakt; ±2 % nur mit Nummer oder Owner', () => {
    expect(betragGleich(-1875.98, 1876.08)).toBe(false);
    expect(betragGleich(-1875.98, 1876.08, { nummer: true })).toBe(true);
    expect(betragGleich(-1875.98, 1876.08, { owner: true })).toBe(true);
    expect(betragGleich(-1700, 1876.08, { owner: true })).toBe(false);
    expect(betragGleich(-100.7, 100.7)).toBe(true);
  });
  const basis: any = { status: 'offen', titel: 'MG24 Wartung', kurz: 'MG24-W', naechsterSchritt: 'Kostenart prüfen.',
    buchung: { status: 'gebucht', text: '…', zeit: '2026-12-09', buchungId: 135, betrag: 1876.08, kostenart: 'instandhaltung' } };
  const z = (zuordnung?: string) => ({ umsatz: 1, datum: '2026-12-14', betrag: -1875.98, gegenueber: 'HOLZ', konto: 'Mietkonto', gesehen: '', ...(zuordnung ? { zuordnung } : {}) });
  test('Schlussregel: Owner-Zuordnung oder Nummer → 10 Cent schließen; Betragstreffer ohne Nummer nicht; Altbestand wie bisher', () => {
    expect(schlussGrund({ ...basis, zahlung: z('owner') })).not.toBeNull();
    expect(schlussGrund({ ...basis, zahlung: z('nummer') })).not.toBeNull();
    expect(schlussGrund({ ...basis, zahlung: z('betrag') })).toBeNull();
    expect(schlussGrund({ ...basis, zahlung: z() })).not.toBeNull();
  });
  test('Wecken: Owner-Betrag „~“ ±2 %; cc-Warten (Beleg-Betrag) nur exakt', () => {
    const r = ruhenBedingung('Kartenumsatz SWISS ~7.561 €', '2027-01-15', '2026-12-01T00:00:00Z');
    const swiss = [{ id: 1, betrag: -7561.44, text: 'SWISS BASEL', datum: '2026-12-10', konto: 'Visa' }];
    expect(bedingungErfuellt(r, swiss, [])).not.toBeNull();
    expect(bedingungErfuellt({ ...r, betrag: 7561, quelle: 'cc' } as any, swiss, [])).toBeNull();
    expect(bedingungErfuellt({ ...r, betrag: 7561.44, quelle: 'cc' } as any, swiss, [])).not.toBeNull();
  });
});

describe('(d) Teilzahlung, Sammelzahlung, Rücklastschrift', () => {
  const rech = (kennung: string, cent: number, nummer: string): Merkmale =>
    m({ kennung, betraege: new Map([[cent, { frueh: '2026-11-20', spaet: '2026-11-20' }]]), nummern: [nummer], mandant: { traeger: 'personal', objektVorgang: false } });
  test('Teilzahlung mit Nummer: erst Teil, dann Rest → vollständig; ohne Nummer nichts', () => {
    const mm = rech('v-1', 100000, 'r20261234');
    const t1 = teilzahlungFinden(mm, [u(1, '2026-12-01', -400, 'Handwerker', 'R2026-1234 Abschlag')], new Set(), HEUTE);
    expect(t1).toMatchObject({ summe: 400, vollstaendig: false });
    const schon = [{ umsatz: 1, datum: '2026-12-01', betrag: -400, gegenueber: 'H', konto: 'Giro', gesehen: '' }];
    const t2 = teilzahlungFinden(mm, [u(2, '2026-12-10', -600, 'Handwerker', 'Rest R2026-1234')], new Set([1]), HEUTE, schon);
    expect(t2).toMatchObject({ summe: 1000, vollstaendig: true });
    expect(teilzahlungFinden(mm, [u(3, '2026-12-01', -400, 'Handwerker', 'Abschlag')], new Set(), HEUTE)).toBeNull();
    expect(teilzahlungFinden(mm, [u(4, '2026-12-01', -1000, 'Handwerker', 'R2026-1234')], new Set(), HEUTE)).toBeNull();   // volle Zahlung: findeZahlung
  });
  test('Sammelzahlung: Summe auf den Cent, je Vorgang sein Anteil; Summe daneben → nichts', () => {
    const a = rech('v-a', 12000, '20260001'), b = rech('v-b', 8050, '20260002');
    const s = sammelzahlungenFinden([a, b], [u(9, '2026-12-05', -200.5, 'Lieferant', 'RE 2026-0001 RE 2026-0002')], new Set(), HEUTE);
    expect(s).toHaveLength(1);
    expect(s[0].anteile).toEqual([{ kennung: 'v-a', betrag: -120 }, { kennung: 'v-b', betrag: -80.5 }]);
    expect(sammelzahlungenFinden([a, b], [u(9, '2026-12-05', -200, 'Lieferant', 'RE 2026-0001 RE 2026-0002')], new Set(), HEUTE)).toEqual([]);
  });
  test('Rücklastschrift: gleicher Betrag, gleiches Konto, Rückgabe-Wort, ≤ 60 Tage — sonst nichts', () => {
    const z = { umsatz: 1, datum: '2026-12-01', betrag: -100.7, gegenueber: 'Zisch', konto: 'Giro', gesehen: '' };
    const rl = u(5, '2026-12-04', 100.7, 'Zisch Frisch', 'RUECKLASTSCHRIFT MANGELNDE DECKUNG');
    expect(ruecklastschriftFinden(z, [rl], new Set())?.id).toBe(5);
    expect(ruecklastschriftFinden(z, [{ ...rl, text: 'Gutschrift' }], new Set())).toBeNull();
    expect(ruecklastschriftFinden(z, [{ ...rl, konto: 'Mietkonto' }], new Set())).toBeNull();
    expect(ruecklastschriftFinden(z, [{ ...rl, datum: '2027-03-01' }], new Set())).toBeNull();

    // Konto umbenannt (Owner 14.12.2026): Zahlung trägt den alten Namen, der Umsatz den neuen — gleiche Konto-ID zählt
    const ursprung = { ...u(1, '2026-12-01', -100.7, 'Zisch'), konto: 'VOBA · JB · Operativ Privat · 0028', kontoId: 107 };
    const zAlt = { ...z, konto: 'Volksbank — VR-Giro M (…0028)' };
    const rlNeu = { ...rl, konto: 'VOBA · JB · Operativ Privat · 0028', kontoId: 107 };
    expect(ruecklastschriftFinden(zAlt, [ursprung, rlNeu], new Set())?.id).toBe(5);
    expect(ruecklastschriftFinden(zAlt, [ursprung, { ...rlNeu, kontoId: 7 }], new Set())).toBeNull();   // anderes Konto
  });
});

describe('(d) Geschäftsfakten mit Quelle', () => {
  test('Buchung vor Beleg vor Zahlungsplan; nichts geraten', () => {
    const plan = { hash: 'h', art: 'ueberweisung', betrag: 99, empfaenger: 'Stadtwerke', faellig: '2026-12-20', konto: null, zweck: null, sicher: true, gelesen: '', quelle: 'ki' } as any;
    const f = geschaeftsfakten({ objekt: 'MG24', mandant: undefined, zahlungsplan: plan, buchung: { status: 'gebucht', betrag: 100, buchungId: 7 } as any },
      [{ kennung: 'm-1', von: 'rechnung@stadtwerke.de', betraege: [{ betrag: 100.5 }], faellig: '2026-12-18' }], objekte);
    expect(f.betrag).toEqual({ wert: 100, quelle: 'Buchung 7' });
    expect(f.faelligkeit).toEqual({ wert: '2026-12-18', quelle: 'Beleg m-1' });
    expect(f.zahlungsart?.quelle).toBe('Zahlungsplan (geprüft)');
    expect(f.mandant).toEqual({ wert: 'personal', quelle: 'Stammdaten Objekt MG24' });
    const leer = geschaeftsfakten({ objekt: null, mandant: 'FoTA', zahlungsplan: { ...plan, sicher: false }, buchung: undefined }, []);
    expect(leer).toEqual({ zahlungsart: null, betrag: null, faelligkeit: null, gegenpartei: null, mandant: null });
  });
});
