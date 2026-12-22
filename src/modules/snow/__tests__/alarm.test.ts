/**
 * Snow Monitor — Powder Alerts: Arten, Voraussetzungen, Dublettenschutz.
 */
import { describe, expect, test } from 'bun:test';
import { pruefeAlarme, isoWoche, gefallenBelegt, alarmZeilen, type FruehererAlarm } from '../alarm.js';
import { bewerte, type Kennzahlen } from '../bewertung.js';
import { VORGABE, normiere } from '../einstellungen.js';
import type { Gebiet } from '../stammdaten.js';

const g: Gebiet = {
  id: 'alarmalp', name: 'Alarmalp', land: 'AT', region: 'europa', kategorie: 'kern', lat: 47, lon: 10, tal: 1300, berg: 2800,
  groesse: 5, piste: 5, freeride: 5, infrastruktur: 5, saison: ['11-15', '04-30'], flughafen: ['ZRH'], reiseStunden: 2.5, anreise: 'Auto', web: 'https://example.org',
};
const jetzt = new Date('2027-01-10T05:15:00Z');
const tage = Array.from({ length: 7 }, (_, i) => ({
  datum: `2027-01-${String(10 + i).padStart(2, '0')}`, neuschnee: i < 2 ? 30 : 0, niederschlag: i < 2 ? 25 : 0, tmin: -12, tmax: -6,
  boeenMax: 35, nullgradMin: 900, wolkenTag: i < 2 ? 90 : 10, schneehoehe: 180,
}));

function kz(m: Partial<Kennzahlen['modell']> = {}, teil: Partial<Kennzahlen> = {}): Kennzahlen {
  return {
    datum: '2027-01-10', inSaison: true, hoeheBezug: 2350,
    modell: {
      anzahl: 3, n24: 5, n72: 10, n7: 20, f24: 30, f72: 70, f7: 90, f8bis14: 10, spanneF72: 8, spanneF7: 10, schneehoehe: 180,
      jeModell: [
        { modell: 'ecmwf_ifs025', n72: 10, f72: 72, f7: 95 }, { modell: 'gfs_seamless', n72: 9, f72: 65, f7: 85 }, { modell: 'icon_seamless', n72: 11, f72: 70, f7: 90 },
      ], ...m,
    },
    messung: { station: null, schneehoehe: 180, zuwachs72: null, zuwachs7: null, neuschnee24: null, messDatum: '2027-01-10' },
    tage, lawine: { stufe: 2, quelle: 'EAWS', region: 'AT-07-01', dienstVorhanden: true },
    klima: { perzentilN7: 90, saisonSumme: 300, saisonMittelBisher: 250, saisonVerhaeltnis: 1.2 },
    datenAlterStunden: 0, ...teil,
  };
}
const e = normiere({ alarm: { travelMin: 50 } });

describe('Powder Alerts', () => {
  test('ISO-Woche als Kennung der Wetterlage', () => {
    expect(isoWoche('2027-01-10')).toBe('2027-W01');
    expect(isoWoche('2026-12-31')).toBe('2026-W53');
  });

  test('belastbare Prognose (3 Modelle einig) → Reisegelegenheit', () => {
    const k = kz();
    const b = bewerte(g, k, e.gewichte);
    const a = pruefeAlarme({ gebiet: g, k, b, travelVorher: null, frueher: [], e, jetzt });
    expect(b.travel).toBeGreaterThanOrEqual(50);
    expect(a.map((x) => x.typ)).toContain('gelegenheit');
    expect(a.find((x) => x.typ === 'gelegenheit')!.unterdrueckt).toBeNull();
  });

  test('uneinige Modelle → nur Frühwarnung', () => {
    const k = kz({ spanneF72: 90, jeModell: [{ modell: 'ecmwf_ifs025', n72: 10, f72: 110, f7: 130 }, { modell: 'gfs_seamless', n72: 9, f72: 10, f7: 15 }, { modell: 'icon_seamless', n72: 11, f72: 20, f7: 25 }] });
    const b = bewerte(g, k, e.gewichte);
    const a = pruefeAlarme({ gebiet: g, k, b, travelVorher: null, frueher: [], e, jetzt });
    expect(a.map((x) => x.typ)).toEqual(['fruehwarnung']);
  });

  test('gleiche Wetterlage wird nicht erneut gemeldet', () => {
    const k = kz();
    const b = bewerte(g, k, e.gewichte);
    const frueher: FruehererAlarm[] = [{ gebiet: g.id, typ: 'gelegenheit', erstellt_at: '2027-01-09T17:15:00Z', gesendet: true, menge: 90, test: false }];
    const a = pruefeAlarme({ gebiet: g, k, b, travelVorher: null, frueher, e, jetzt });
    expect(a.find((x) => x.typ === 'gelegenheit')!.unterdrueckt).toContain('bereits gemeldet');
  });

  test('wesentliche Änderung (≥ 50 %) darf erneut melden', () => {
    const k = kz({ f7: 200, f72: 150 });
    const b = bewerte(g, k, e.gewichte);
    const frueher: FruehererAlarm[] = [{ gebiet: g.id, typ: 'gelegenheit', erstellt_at: '2027-01-09T17:15:00Z', gesendet: true, menge: 90, test: false }];
    const a = pruefeAlarme({ gebiet: g, k, b, travelVorher: null, frueher, e, jetzt });
    expect(a.find((x) => x.typ === 'gelegenheit')!.unterdrueckt).toBeNull();
  });

  test('Test-Alarme zählen nicht für den Dublettenschutz', () => {
    const k = kz();
    const b = bewerte(g, k, e.gewichte);
    const frueher: FruehererAlarm[] = [{ gebiet: g.id, typ: 'gelegenheit', erstellt_at: '2027-01-09T17:15:00Z', gesendet: true, menge: 90, test: true }];
    const a = pruefeAlarme({ gebiet: g, k, b, travelVorher: null, frueher, e, jetzt });
    expect(a.find((x) => x.typ === 'gelegenheit')!.unterdrueckt).toBeNull();
  });

  test('Bestätigung nach gemeldeter Gelegenheit, wenn Schnee gefallen und belegt ist', () => {
    const k = kz({ n72: 70, n7: 110, f72: 5, f7: 10, jeModell: [{ modell: 'ecmwf_ifs025', n72: 72, f72: 5, f7: 10 }, { modell: 'gfs_seamless', n72: 60, f72: 4, f7: 8 }] });
    const b = bewerte(g, k, e.gewichte);
    const frueher: FruehererAlarm[] = [{ gebiet: g.id, typ: 'gelegenheit', erstellt_at: '2027-01-07T05:15:00Z', gesendet: true, menge: 90, test: false }];
    const a = pruefeAlarme({ gebiet: g, k, b, travelVorher: null, frueher, e, jetzt });
    expect(a.map((x) => x.typ)).toContain('bestaetigung');
  });

  test('Rücknahme, wenn die gemeldete Prognose einbricht', () => {
    const k = kz({ f72: 5, f7: 10, n72: 3, n7: 5, jeModell: [{ modell: 'ecmwf_ifs025', n72: 3, f72: 5, f7: 10 }] });
    const b = bewerte(g, k, e.gewichte);
    const frueher: FruehererAlarm[] = [{ gebiet: g.id, typ: 'gelegenheit', erstellt_at: '2027-01-08T05:15:00Z', gesendet: true, menge: 90, test: false }];
    const a = pruefeAlarme({ gebiet: g, k, b, travelVorher: null, frueher, e, jetzt });
    expect(a.map((x) => x.typ)).toContain('aenderung');
  });

  test('veraltete Daten oder außerhalb der Saison → kein Alarm', () => {
    for (const teil of [{ datenAlterStunden: 30 }, { inSaison: false }] as Partial<Kennzahlen>[]) {
      const k = kz({}, teil);
      const b = bewerte(g, k, e.gewichte);
      expect(pruefeAlarme({ gebiet: g, k, b, travelVorher: null, frueher: [], e, jetzt })).toEqual([]);
    }
  });

  test('ausgeschaltete Alarme melden nichts', () => {
    const aus = normiere({ alarm: { aktiv: false } });
    const k = kz();
    const b = bewerte(g, k, aus.gewichte);
    expect(pruefeAlarme({ gebiet: g, k, b, travelVorher: null, frueher: [], e: aus, jetzt })).toEqual([]);
  });

  test('zweite Quelle: Messstation oder ≥ 2 Modellanalysen', () => {
    const s = VORGABE.alarm;
    expect(gefallenBelegt(kz({ jeModell: [{ modell: 'x', n72: 10, f72: 0, f7: 0 }] }), s).ja).toBe(false);
    expect(gefallenBelegt(kz({}, { messung: { station: { netz: 'slf', id: 'A', name: 'A', km: 1, hoehe: 2300 }, schneehoehe: 200, zuwachs72: 30, zuwachs7: 40, neuschnee24: null, messDatum: '2027-01-10' } }), s).ja).toBe(true);
  });

  test('Meldung beantwortet Wo, Wie viel, Wann, Verlässlichkeit, Anreise, Warum', () => {
    const k = kz();
    const b = bewerte(g, k, e.gewichte);
    const a = pruefeAlarme({ gebiet: g, k, b, travelVorher: null, frueher: [], e, jetzt })[0];
    const text = alarmZeilen(a, 'https://app.bikobickel.de/dashboard/?tab=snow&gebiet=alarmalp').join('\n');
    for (const teil of ['Alarmalp', 'Schnee:', 'Verlässlichkeit', 'Anreise', 'Warum', '→ https://']) expect(text).toContain(teil);
  });
});

describe('Telegram nur bei außergewöhnlicher Anomalie (Owner 22.12.2026)', () => {
  const { aussergewoehnlich } = require('../alarm.js');
  const s = VORGABE.alarm;
  const viel = kz({ n72: 80, n7: 120, jeModell: [{ modell: 'ecmwf_ifs025', n72: 80, f72: 10, f7: 10 }, { modell: 'gfs_seamless', n72: 78, f72: 10, f7: 10 }] });
  const basis = { typ: 'gelegenheit', kennzahlen: viel, bewertung: { anomalie: 97, datenqualitaet: 80 } };

  test('alle Bedingungen erfüllt → melden', () => {
    expect(aussergewoehnlich(basis, s)).toBe(true);
    expect(aussergewoehnlich({ ...basis, typ: 'bestaetigung' }, s)).toBe(true);
  });
  test('Frühwarnung und Änderung nie', () => {
    expect(aussergewoehnlich({ ...basis, typ: 'fruehwarnung' }, s)).toBe(false);
    expect(aussergewoehnlich({ ...basis, typ: 'aenderung' }, s)).toBe(false);
  });
  test('Anomalie 94 reicht nicht (Erciyes-Fall: hoch, aber wenig Schnee, ebenso nicht)', () => {
    expect(aussergewoehnlich({ ...basis, bewertung: { anomalie: 94, datenqualitaet: 80 } }, s)).toBe(false);
    expect(aussergewoehnlich({ ...basis, kennzahlen: kz({ n72: 26, n7: 30 }) }, s)).toBe(false);
  });
  test('viel Schnee ohne Anomalie (Madonna-Fall: 78 cm, Anomalie 67) → nicht melden', () => {
    expect(aussergewoehnlich({ ...basis, bewertung: { anomalie: 67, datenqualitaet: 75 } }, s)).toBe(false);
  });
  test('nur eine Modellanalyse, keine Messung → nicht belegt', () => {
    const k = kz({ n72: 80, n7: 120, jeModell: [{ modell: 'ecmwf_ifs025', n72: 80, f72: 10, f7: 10 }, { modell: 'gfs_seamless', n72: 5, f72: 10, f7: 10 }] });
    expect(aussergewoehnlich({ ...basis, kennzahlen: k }, s)).toBe(false);
  });
  test('Datenqualität unter 60 → nicht melden', () => {
    expect(aussergewoehnlich({ ...basis, bewertung: { anomalie: 97, datenqualitaet: 55 } }, s)).toBe(false);
  });
});
