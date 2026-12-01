/**
 * Snow Monitor — Bewertung: fehlende Daten, Lawinendeckel, Fernreise-Regel,
 * Saison, Anomalie, Skifenster. Reine Funktionen, keine DB.
 */
import { describe, expect, test } from 'bun:test';
import {
  bewerte, gewichtet, gedaempft, lawinenDeckel, erreichbarkeit, skifenster, besteSchneehoehe, anomalie, type Kennzahlen,
} from '../bewertung.js';
import { VORGABE } from '../einstellungen.js';
import type { Gebiet } from '../stammdaten.js';
import type { Tageswert } from '../aggregation.js';

const alpen: Gebiet = {
  id: 'test-alpen', name: 'Testalp', land: 'CH', region: 'europa', kategorie: 'kern', lat: 46.5, lon: 8.5, tal: 1500, berg: 3000,
  groesse: 4, piste: 4, freeride: 4, infrastruktur: 4, saison: ['11-15', '04-30'], flughafen: ['ZRH'], reiseStunden: 3, anreise: 'Auto', web: 'https://example.org',
};
const fern: Gebiet = { ...alpen, id: 'test-fern', land: 'JP', region: 'japan', reiseStunden: 20 };

function tag(datum: string, w: Partial<Tageswert> = {}): Tageswert {
  return { datum, neuschnee: 0, niederschlag: 0, tmin: -10, tmax: -5, boeenMax: 30, nullgradMin: 1000, wolkenTag: 20, schneehoehe: 120, ...w };
}
const tage = (start: string, n: number, w: Partial<Tageswert> = {}) => Array.from({ length: n }, (_, i) =>
  tag(new Date(Date.parse(`${start}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10), w));

function kz(teil: Partial<Kennzahlen> = {}, modell: Partial<Kennzahlen['modell']> = {}): Kennzahlen {
  return {
    datum: '2027-01-10', inSaison: true, hoeheBezug: 2550,
    modell: { anzahl: 3, n24: 20, n72: 60, n7: 90, f24: 5, f72: 10, f7: 30, f8bis14: 10, spanneF72: 4, spanneF7: 8, schneehoehe: 150,
      jeModell: [{ modell: 'ecmwf_ifs025', n72: 60, f72: 10, f7: 30 }], ...modell },
    messung: { station: null, schneehoehe: null, zuwachs72: null, zuwachs7: null, neuschnee24: null, messDatum: null },
    tage: tage('2027-01-10', 7),
    lawine: { stufe: 2, quelle: 'EAWS', region: 'CH-1', dienstVorhanden: true },
    klima: { perzentilN7: 95, saisonSumme: 300, saisonMittelBisher: 200, saisonVerhaeltnis: 1.5 },
    datenAlterStunden: 0,
    ...teil,
  };
}

describe('Gewichtung bei fehlenden Daten', () => {
  test('fehlender Teil zählt nicht als 0, Abdeckung sinkt', () => {
    const { roh, q } = gewichtet({ a: { gewicht: 1, wert: 1, text: '' }, b: { gewicht: 1, wert: null, text: '' } });
    expect(roh).toBe(100);
    expect(q).toBe(0.5);
  });
  test('Dämpfung verhindert hohe Werte aus Lücken', () => {
    expect(gedaempft(100, 1)).toBe(100);
    expect(gedaempft(100, 0.5)).toBe(80);
    expect(gedaempft(100, 0)).toBe(60);
  });
  test('Gebiet ohne Schneehöhe und Prognose bewertet niedriger als mit vollständigen Daten', () => {
    const voll = bewerte(alpen, kz(), VORGABE.gewichte);
    const luecke = bewerte(alpen, kz({}, { schneehoehe: null, f7: null }), VORGABE.gewichte);
    expect(luecke.begruendung.abdeckung.piste).toBeLessThan(100);
    expect(luecke.ski).toBeLessThanOrEqual(voll.ski);
  });
  test('ohne Klimatologie ist die Anomalie null, nicht 0', () => {
    expect(bewerte(alpen, kz({ klima: null }), VORGABE.gewichte).anomalie).toBeNull();
  });
});

describe('Lawinendeckel', () => {
  test('Stufen', () => {
    expect(lawinenDeckel(null)).toBe(100);
    expect(lawinenDeckel(2)).toBe(100);
    expect(lawinenDeckel(3)).toBe(75);
    expect(lawinenDeckel(4)).toBe(45);
    expect(lawinenDeckel(5)).toBe(25);
  });
  test('viel Neuschnee hebt den Deckel bei Stufe 4 nicht auf', () => {
    const b = bewerte(alpen, kz({ lawine: { stufe: 4, quelle: 'EAWS', region: 'X', dienstVorhanden: true } }, { n72: 150, n7: 200 }), VORGABE.gewichte);
    expect(b.tiefschnee).toBeLessThanOrEqual(45);
    expect(b.begruendung.deckel.join(' ')).toContain('Lawinenwarnstufe 4');
    // Piste bleibt unberührt
    expect(b.piste).toBeGreaterThan(45);
  });
});

describe('Saison und Fernreise', () => {
  test('außerhalb der Saison stark gedeckelt', () => {
    const b = bewerte(alpen, kz({ inSaison: false }), VORGABE.gewichte);
    expect(b.travel).toBeLessThanOrEqual(20);
    expect(b.ski).toBeLessThanOrEqual(30);
  });
  test('Fernreise ohne tragfähige Woche wird auf 60 gedeckelt', () => {
    // nur 2 gute Tage: danach Regen
    const t = [...tage('2027-01-10', 2), ...tage('2027-01-12', 5, { niederschlag: 20, nullgradMin: 3500, tmax: 5 })];
    const b = bewerte(fern, kz({ tage: t, klima: null }, { schneehoehe: 60 }), VORGABE.gewichte);
    expect(b.travel).toBeLessThanOrEqual(60);
    expect(b.begruendung.hinweise.join(' ')).toContain('Fernreise');
  });
  test('Erreichbarkeit fällt mit der Reisezeit', () => {
    expect(erreichbarkeit(2)).toBe(1);
    expect(erreichbarkeit(8)).toBeCloseTo(0.6);
    expect(erreichbarkeit(16)).toBeCloseTo(0.35);
    expect(erreichbarkeit(30)).toBe(0.2);
  });
  test('Travel liegt höchstens 15 über Ski', () => {
    const b = bewerte(alpen, kz({}, { n72: 0, n7: 0, f7: 0, schneehoehe: 25 }), VORGABE.gewichte);
    expect(b.travel).toBeLessThanOrEqual(b.ski + 15);
  });
});

describe('Skifenster', () => {
  test('Powdertag nach Schneefall bei Sonne, Anreise am Vortag (Europa)', () => {
    const t = [tag('2027-01-10', { neuschnee: 30, wolkenTag: 90 }), tag('2027-01-11', { neuschnee: 0, wolkenTag: 10 }), ...tage('2027-01-12', 5)];
    const f = skifenster(kz({ tage: t }, { n24: 5 }), false);
    expect(f.besterTag).toBe('2027-01-11');
    expect(f.anreiseTag).toBe('2027-01-10');
    expect(f.powderTage).toBeGreaterThanOrEqual(1);
  });
  test('Regen macht einen Tag schlecht', () => {
    const t = [tag('2027-01-10', { niederschlag: 15, nullgradMin: 3200, tmax: 4 }), ...tage('2027-01-11', 6)];
    const f = skifenster(kz({ tage: t }), false);
    expect(f.tage[0].gut).toBe(false);
    expect(f.tage[0].regen).toBe(true);
  });
  test('Fernreise: Aufenthalt mindestens 7 Tage, Anreise 2 Tage vorher', () => {
    const f = skifenster(kz({ tage: tage('2027-01-10', 7) }), true);
    expect(f.aufenthaltTage).toBeGreaterThanOrEqual(7);
  });
});

describe('Schneehöhe', () => {
  test('Messung vor Modell', () => {
    const k = kz({ messung: { station: { netz: 'slf', id: 'X', name: 'X', km: 2, hoehe: 2500 }, schneehoehe: 80, zuwachs72: null, zuwachs7: null, neuschnee24: null, messDatum: '2027-01-10' } });
    expect(besteSchneehoehe(k)).toEqual({ wert: 80, art: 'gemessen' });
  });
  test('Talstation ist nur Untergrenze', () => {
    const k = kz({ messung: { station: { netz: 'jma', id: 'K', name: 'Kutchan', km: 7, hoehe: 176 }, schneehoehe: 40, zuwachs72: null, zuwachs7: null, neuschnee24: 10, messDatum: '2027-01-10' } }, { schneehoehe: 150 });
    expect(besteSchneehoehe(k)).toEqual({ wert: 150, art: 'modelliert' });
  });
});

describe('Anomalie', () => {
  test('hohes Perzentil auf kleinen Mengen bleibt ≤ 60', () => {
    const a = anomalie(kz({}, { n7: 8 }));
    expect(a.wert).not.toBeNull();
    expect(a.wert!).toBeLessThanOrEqual(60);
  });
  test('außergewöhnliche Woche in schneearmer Region wird erkannt', () => {
    const a = anomalie(kz({ klima: { perzentilN7: 99, saisonSumme: 180, saisonMittelBisher: 90, saisonVerhaeltnis: 2 } }, { n7: 70 }));
    expect(a.wert!).toBeGreaterThanOrEqual(90);
  });
});
