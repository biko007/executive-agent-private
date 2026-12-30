/**
 * Mein Jahr — Aufenthaltsregel, Owner-Vorrang, Fehlortungen, Kennzahlen ohne Quelle. Reine Funktionen, keine DB.
 */
import { describe, expect, test } from 'bun:test';
import { tageAbleiten, auswerten, ohneAusreisser, nachtpunkt, type Punkt } from '../aufenthalt.js';
import { aufBodensee, landVon } from '../geo.js';
import { fahrzeugKm, verbrauchImJahr, bereichBoot, bereichSport, inSaison, zaehlerArt } from '../kennzahlen.js';
import { kartenHinweis } from '../quellen.js';

const ZUHAUSE = { lat: 47.98526, lon: 8.84492 };
const LIEGEPLATZ = { lat: 47.8023, lon: 9.0353 };
const ZUERICH = { lat: 47.3769, lon: 8.5417 };
const p = (datum: string, uhr: string, o: { lat: number; lon: number }, label = ''): Punkt => ({ datum, uhr, ...o, hoehe: null, label });
const ableiten = (punkte: Punkt[], extra: Partial<Parameters<typeof tageAbleiten>[0]> = {}) =>
  tageAbleiten({ jahr: 2026, heute: '2026-12-30', punkte, reisen: [], korrekturen: {}, hinweise: {}, ...extra });
const tag = (t: ReturnType<typeof ableiten>, d: string) => t.find((x) => x.datum === d)!;

describe('Geodaten', () => {
  test('Liegeplatz Bodman liegt auf dem Bodensee, Tuttlingen nicht', () => {
    expect(aufBodensee(LIEGEPLATZ.lat, LIEGEPLATZ.lon)).toBe(true);
    expect(aufBodensee(ZUHAUSE.lat, ZUHAUSE.lon)).toBe(false);
    expect(aufBodensee(47.66, 9.18)).toBe(false); // Konstanz Altstadt (Land)
  });
  test('Länder', () => {
    expect(landVon(ZUHAUSE.lat, ZUHAUSE.lon)?.iso).toBe('DE');
    expect(landVon(ZUERICH.lat, ZUERICH.lon)?.iso).toBe('CH');
    expect(landVon(31.63, -8.0)?.iso).toBe('MA');
  });
});

describe('Nachtort', () => {
  test('erster Punkt des Folgetags vor 10:00 schlägt den Abend', () => {
    const jeTag = new Map([['2026-03-01', [p('2026-03-01', '22:00', ZUERICH)]], ['2026-03-02', [p('2026-03-02', '00:37', ZUHAUSE)]]]);
    expect(nachtpunkt('2026-03-01', jeTag)?.uhr).toBe('00:37');
  });
  test('ohne Morgenpunkt zählt der letzte Punkt ab 20:00, sonst unbekannt', () => {
    const jeTag = new Map([['2026-03-01', [p('2026-03-01', '19:00', ZUERICH), p('2026-03-01', '21:00', ZUHAUSE)]]]);
    expect(nachtpunkt('2026-03-01', jeTag)?.uhr).toBe('21:00');
    expect(nachtpunkt('2026-03-05', jeTag)).toBeNull();
  });
});

describe('Tagesregel', () => {
  test('An- und Abreisetag sind beide Reisetage', () => {
    const t = ableiten([
      p('2026-03-01', '08:00', ZUHAUSE), p('2026-03-02', '07:00', ZUHAUSE), p('2026-03-02', '18:00', ZUERICH),
      p('2026-03-03', '07:00', ZUERICH), p('2026-03-03', '20:30', ZUHAUSE), p('2026-03-04', '07:00', ZUHAUSE), p('2026-03-05', '07:00', ZUHAUSE),
    ]);
    expect(tag(t, '2026-03-01').ort).toBe('zuhause');
    expect(tag(t, '2026-03-02').ort).toBe('reise');
    expect(tag(t, '2026-03-03').ort).toBe('reise');
    expect(tag(t, '2026-03-04').ort).toBe('zuhause');
    expect(tag(t, '2026-03-03').quelle).toContain('Rückreisetag');
  });
  test('Tagesausflug auf den See = Boot, Nacht an Bord = Boot', () => {
    const t = ableiten([
      p('2026-07-01', '07:00', ZUHAUSE), p('2026-07-01', '14:00', { lat: 47.70, lon: 9.20 }), p('2026-07-02', '07:00', ZUHAUSE),
      p('2026-07-02', '18:00', LIEGEPLATZ), p('2026-07-03', '07:00', LIEGEPLATZ), p('2026-07-03', '21:00', ZUHAUSE), p('2026-07-04', '07:00', ZUHAUSE),
    ]);
    expect(tag(t, '2026-07-01').ort).toBe('boot');
    expect(tag(t, '2026-07-02').ort).toBe('boot');
    expect(tag(t, '2026-07-03').ort).toBe('boot');
    expect(auswerten(t).naechteBord).toBe(1);
    expect(auswerten(t).bootFahrtage).toBe(1);
  });
  test('ohne Standortpunkte offen; Reise aus dem Reiter Reisen füllt nur Tage ohne Standort', () => {
    const t = ableiten([p('2026-02-27', '07:00', ZUHAUSE)], { reisen: [{ id: 'r', name: 'Hannover', start: '2026-02-24', ende: '2026-02-27', land: 'DE' }] });
    expect(tag(t, '2026-01-10').ort).toBe('offen');
    expect(tag(t, '2026-02-24').ort).toBe('reise');
    expect(tag(t, '2026-02-24').quelle).toContain('Reiter Reisen');
    expect(tag(t, '2026-02-27').ort).not.toBe('reise');
  });
  test('Kartenumsatz ist nur Hinweis, nie Ableitung', () => {
    const t = ableiten([], { hinweise: { '2026-01-02': ['Kartenumsatz Dubai'] } });
    expect(tag(t, '2026-01-02').ort).toBe('offen');
    expect(tag(t, '2026-01-02').hinweise).toEqual(['Kartenumsatz Dubai']);
  });
  test('Owner-Eingabe geht vor und bleibt sichtbar neben der Ableitung', () => {
    const t = ableiten([p('2026-03-01', '08:00', ZUHAUSE), p('2026-03-02', '07:00', ZUHAUSE)], {
      korrekturen: { '2026-03-01': { ort: 'boot', zeit: '2026-12-30T12:00:00Z', von: 'owner' }, '2026-01-05': { ort: 'reise', zeit: '2026-12-30T12:00:00Z', von: 'owner' } },
    });
    expect(tag(t, '2026-03-01').ort).toBe('boot');
    expect(tag(t, '2026-03-01').abgeleitet).toBe('zuhause');
    expect(tag(t, '2026-03-01').korrigiert).toBe(true);
    expect(tag(t, '2026-01-05').ort).toBe('reise');
    expect(auswerten(t).korrigiert).toBe(2);
  });
  test('künftige Tage zählen nicht', () => {
    const t = ableiten([], { heute: '2026-06-30' });
    expect(tag(t, '2026-07-01').ort).toBe('kuenftig');
    expect(auswerten(t).gezaehlt).toBe(181);
  });
  test('Fehlortung (Myanmar zwischen Los Angeles und Tuttlingen) wird verworfen', () => {
    const lax = p('2026-11-25', '03:41', { lat: 33.94, lon: -118.41 });
    const mm = p('2026-11-25', '15:00', { lat: 19.59, lon: 96.23 });
    const tut = p('2026-11-25', '18:00', ZUHAUSE);
    expect(ohneAusreisser([lax, mm, tut])).toEqual([lax, tut]);
    const zh = p('2026-03-01', '12:00', ZUERICH);
    expect(ohneAusreisser([p('2026-03-01', '08:00', ZUHAUSE), zh, p('2026-03-01', '18:00', ZUHAUSE)])).toHaveLength(3);
  });
});

describe('Kennzahlen', () => {
  test('Motorstunden ohne Quelle', () => {
    const b = bereichBoot([], null);
    const m = b.kennzahlen.find((k) => k.id === 'boot-motorstunden')!;
    expect(m.wert).toBeNull();
    expect(m.quelle).toBe('noch keine Quelle');
    expect(m.fehlt).toBeTruthy();
  });
  test('Skitage ohne Ski-Tracks-Datenfluss: keine Zahl, Aufenthalte im Gebiet getrennt (Owner-Nachtrag 30.12.2026)', () => {
    const b = bereichSport(2026, [{ id: 'g', name: 'Arlberg', skitage: [['2026-12-19', 'Oura']], aufenthalt: ['2026-12-18', '2026-12-19'] }], { daten: [], fehler: null }, false);
    const ski = b.kennzahlen.find((k) => k.id === 'ski-tage')!;
    expect(ski.wert).toBeNull();
    expect(ski.fehlt).toContain('Ski Tracks');
    expect(b.kennzahlen.find((k) => k.id === 'ski-gebiet-tage')!.wert).toBe('2');
  });
  test('Kilometer nur aus zwei widerspruchsfreien Ständen im Jahr', () => {
    const fz = { id: 1, current_mileage_km: null, km_datum: null };
    expect(fahrzeugKm(2026, fz, [{ vehicle_id: 1, datum: '2026-06-02', mileage_km: 11905 }, { vehicle_id: 1, datum: '2026-10-27', mileage_km: 15012 }]).km).toBe(3107);
    expect(fahrzeugKm(2026, fz, [{ vehicle_id: 1, datum: '2026-02-20', mileage_km: 127954 }, { vehicle_id: 1, datum: '2026-02-22', mileage_km: 45000 }]).km).toBeNull();
    expect(fahrzeugKm(2026, fz, [{ vehicle_id: 1, datum: '2026-02-20', mileage_km: 127954 }]).km).toBeNull();
  });
  test('Zählerverbrauch: Stand zum Jahresbeginn bis letzter Stand, negative Differenz = keine Zahl', () => {
    const s = (datum: string, wert: number) => ({ meter_id: 1, datum, wert, einheit: 'kWh', geschaetzt: false });
    expect(verbrauchImJahr(2026, [s('2025-12-31', 100), s('2026-06-30', 400), s('2027-01-01', 700)])?.menge).toBe(600);
    expect(verbrauchImJahr(2026, [s('2026-03-01', 100), s('2026-09-01', 50)])).toBeNull();
    expect(verbrauchImJahr(2026, [s('2026-03-01', 100)])).toBeNull();
  });
  test('Zählerarten', () => {
    const z = { id: 1, objekt: 'MG24', medium: 'electricity', nummer: 'x', haupt: false, zweck: '', notiz: 'ERZEUGUNGSMESSUNG PV' };
    expect(zaehlerArt(z)).toBe('PV-Erzeugung');
    expect(zaehlerArt({ ...z, notiz: '', zweck: 'einspeisung' })).toBe('PV-Einspeisung');
    expect(zaehlerArt({ ...z, notiz: '' })).toBeNull();
    expect(zaehlerArt({ ...z, notiz: '', haupt: true, medium: 'heat' })).toBe('Wärme');
  });
  test('Skisaison über den Jahreswechsel', () => {
    expect(inSaison('2026-12-20', ['11-25', '04-20'])).toBe(true);
    expect(inSaison('2026-03-01', ['11-25', '04-20'])).toBe(true);
    expect(inSaison('2026-07-01', ['11-25', '04-20'])).toBe(false);
  });
  test('Kartenumsatz im Ausland wird erkannt', () => {
    const h = kartenHinweis('UBER TRIP AE Dubai AED 70,93 KURS: 4,2 Umsatz vom 01.01.2026', '');
    expect(h?.datum).toBe('2026-01-01');
    expect(h?.text).toContain('Dubai');
  });
});
