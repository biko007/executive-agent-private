/** Privatausgaben (Owner 10./11.12.2026): Regelwerk Runde 3, Zählregeln, Owner-Korrektur, Montagszeile. Reine Regeln. */
import { expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { einordnen, rechne, privatZeile, ladeRegelwerk, kategorien, SONSTIGES, UEBERTRAG, type Regelwerk, type Zeile } from '../privatausgaben.js';
import { morgenKurzZeilen } from '../../briefing/kurz.js';

const rw: Regelwerk = {
  konten: [1, 2],
  regeln: [
    { kategorie: 'Kapitalbewegung', art: 'nicht_privat', muster: 'revolut' },
    { kategorie: 'Reisen/Hotels/Flüge', art: 'privat', muster: 'swiss|booking' },
    { kategorie: 'Gesundheit/Vorsorge', art: 'privat', muster: 'apotheke' },
    { kategorie: 'Abos/Digital', art: 'privat', muster: 'netflix' },
    { kategorie: 'Investition PV ZZ5', art: 'investition', muster: '^enpla' },
  ],
  korrekturen: [],
};
const u = (betrag: number, gegenpartei: string, zweck = '', extra: Partial<Zeile> = {}): Zeile =>
  ({ konto: 1, datum: '2026-03-05', betrag, gegenpartei, zweck, code: '', eigenesKonto: false, ...extra });

test('Regel nach Händler; erste Regel gewinnt; Unbekanntes → Sonstiges', () => {
  expect(einordnen(u(-100, 'SWISS 724'), rw).kategorie).toBe('Reisen/Hotels/Flüge');
  expect(einordnen(u(-50, 'Bäckerei Maier'), rw)).toMatchObject({ kategorie: SONSTIGES, art: 'privat', quelle: 'unbekannt' });
});

test('Zählregeln: Kartenausgleich, Übertrag, eigenes Konto, Revolut-Aufladung, Zufluss ohne Regel sind keine Ausgabe', () => {
  expect(einordnen(u(20354, '2002 LSV-ZAHLUNG', '', { code: 'KARTENABRECHNUNG' }), rw).kategorie).toBe(UEBERTRAG);
  expect(einordnen(u(12000, 'Zahlung von J', '', { code: 'UEBERTRAG' }), rw).art).toBe('nicht_privat');
  expect(einordnen(u(-500, 'J. Bickel', '', { eigenesKonto: true }), rw).art).toBe('nicht_privat');
  expect(einordnen(u(-12000, 'Jürgen Bickel', 'IBAN LT43… REVOLT21 revolut'), rw).art).toBe('nicht_privat');
  expect(einordnen(u(13426.72, '', 'Abrechnung vom 22.05.2026 Visa Hauptkarte'), rw).art).toBe('einnahme');
});

test('Erstattung mindert die Kategorie des Ursprungs', () => {
  const r = rechne([u(-1000, 'SWISS'), u(913.3, 'SWISS Erstattung')], rw, 2026, new Map());
  expect(r.kategorien.find((k) => k.kategorie === 'Reisen/Hotels/Flüge')?.summe).toBe(-86.7);
  expect(r.burn.summe).toBe(-86.7);
});

test('PayPal: Bankzeile zählt, Händler aus der PayPal-Zeile reichert nur an', () => {
  const e = einordnen(u(-12.99, 'PayPal (Europe) S.a r.l.', '1052 PP.4433.PP', { paypalHaendler: 'Netflix International' }), rw);
  expect(e).toMatchObject({ kategorie: 'Abos/Digital', haendler: 'Netflix International' });
});

test('Owner-Korrektur geht jeder Regel vor (jüngste gilt), nur bestehende Kategorien', () => {
  const mit = { ...rw, korrekturen: [
    { haendler: 'claude', kategorie: SONSTIGES, von: 'x', zeit: '1' },
    { haendler: 'claude', kategorie: 'Abos/Digital', von: 'x', zeit: '2' }] };
  expect(einordnen(u(-20, 'Claude'), mit)).toMatchObject({ kategorie: 'Abos/Digital', quelle: 'korrektur' });
  expect(kategorien(rw).has('Software/KI')).toBe(false);
});

test('Übersicht: Monatssummen, Burn nur privat, Investition getrennt, Sonstiges-Anteil, unbekannte Händler', () => {
  const r = rechne([
    u(-300, 'SWISS'), u(-100, 'Bäckerei', '', { datum: '2026-04-01' }), u(-100, 'Bäckerei', '', { datum: '2026-04-02' }),
    u(-50000, 'ENPLA GmbH'), u(-40, 'Apotheke am Markt', '', { konto: 2 }),
  ], rw, 2026, new Map([[1, 'Giro']]));
  expect(r.burn).toEqual({ summe: -540, monate: { '2026-03': -340, '2026-04': -200 } });
  expect(r.investition).toBe(-50000);
  expect(r.sonstigesAnteil).toBe(37);
  expect(r.unbekannt).toEqual([{ haendler: 'Bäckerei', anzahl: 2, summe: -200 }]);
  expect(r.konten).toEqual([{ id: 1, name: 'Giro', privat: -500 }, { id: 2, name: 'Konto 2', privat: -40 }]);
  /* Gesundheit (C5): nur als Summe, nie als Händler in der Unbekannt-Liste. */
  expect(r.kategorien.find((k) => k.kategorie === 'Gesundheit/Vorsorge')).toMatchObject({ summe: -40, anzahl: 1 });
  expect(JSON.stringify(r.unbekannt)).not.toContain('Apotheke');
});

test('Montagszeile: nur montags, Vormonat/Monat/Jahr, im Morgenbriefing ohne eigene Meldung', () => {
  const r = rechne([u(-300, 'SWISS', '', { datum: '2026-11-03' }), u(-100, 'Bäckerei', '', { datum: '2026-12-01' })], rw, 2026, new Map());
  expect(privatZeile(r, 2, '2026-12-07', 'L')).toBeNull();
  const z = privatZeile(r, 1, '2026-12-07', 'L')!;
  expect(z).toBe('💶 Privat: 11/26 300 € · 12/26 bisher 100 € · 2026 400 € (unklar 25 %) → L');
  const zeilen = morgenKurzZeilen({ datumKurz: 'Mo 07.12.', ort: 'Tuttlingen', astro: null, wetter: null, termineHeute: [], termineMorgen: 0,
    etappenHeute: [], fristen: [], fristAusfall: false, zuordnung: { stand: null, neu: null, offen: null, faellig: null }, banking: [],
    gesundheit: null, trading: null, ccLogin: null, privat: z } as any);
  expect(zeilen.join('\n')).toContain('💶 Privat:');
});

test('Regelwerk-Datei: Korrekturen optional', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-'));
  fs.writeFileSync(path.join(dir, 'regelwerk.json'), JSON.stringify({ konten: [1], regeln: rw.regeln }));
  expect(ladeRegelwerk(dir).korrekturen).toEqual([]);
});
