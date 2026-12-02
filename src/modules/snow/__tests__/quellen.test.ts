/**
 * Snow Monitor — Parser und Hilfen der Datenquellen, Aggregation, Stammdaten,
 * Einstellungen. Ohne Netz: Eingaben sind kleine Ausschnitte der echten
 * Antwortformate (geprüft 01.12.2026).
 */
import { describe, expect, test } from 'bun:test';
import { parseOni, parseDiskussion, phase } from '../quellen/enso.js';
import { slfTageswerte, jmaZeitstempel, naechsteStation, plausibel, entfernungKm } from '../quellen/messnetz.js';
import { punktInGeometrie, stufeOderNull } from '../quellen/lawine.js';
import { berechneKlima, perzentilVon } from '../quellen/klima.js';
import { parseOrt, baueUrl } from '../quellen/openmeteo.js';
import { summe, modellKennzahlen, konsens, median, ortsStunde } from '../aggregation.js';
import { ladeStammdaten, pruefeGebiet, inSaison, saisonVon, saisonTag, bezugsHoehe } from '../stammdaten.js';
import { normiere } from '../einstellungen.js';
import { zuwachs } from '../lauf.js';

describe('ENSO', () => {
  test('ONI: letzte Zeile', () => {
    expect(parseOni('SEAS  YR   TOTAL   ANOM\n  JAS 2026  29.12   2.16\n  ASO 2026  29.23   2.46\n')).toEqual({ saison: 'ASO 2026', wert: 2.46 });
  });
  test('Status und Synopsis aus der CPC-Seite', () => {
    const html = '<p><b>ENSO Alert System Status: </font>El Ni&ntilde;o Advisory</b></p><p>Synopsis: El Niño continues to strengthen, with a strong El Niño likely. More text.</p>';
    const d = parseDiskussion(html);
    expect(d.status).toBe('El Niño Advisory');
    expect(d.synopsis).toBe('El Niño continues to strengthen, with a strong El Niño likely.');
    expect(phase({ status: d.status, oniWert: 2.46 })).toBe('el_nino');
    expect(phase({ status: null, oniWert: -0.8 })).toBe('la_nina');
    expect(phase({ status: null, oniWert: null })).toBe('unbekannt');
    expect(parseDiskussion('ENSO Alert System Status: El Niño Advisory Synopsis: chance (79&#37;). x').synopsis).toBe('chance (79%).');
  });
});

describe('Messnetze', () => {
  test('SLF: Schneehöhe um 06:00 UTC je Tag', () => {
    const w = slfTageswerte([
      { measure_date: '2026-11-30T00:00:00Z', HS: 35 }, { measure_date: '2026-11-30T06:00:00Z', HS: 36.4 }, { measure_date: '2026-11-30T12:00:00Z', HS: 30 },
    ]);
    expect(w).toEqual([{ datum: '2026-11-30', schneehoehe: 36.4, neuschnee24: null }]);
  });
  test('JMA: Stundendatei', () => {
    expect(jmaZeitstempel('2026-12-01T09:10:00+09:00')).toBe('20261201090000');
  });
  test('unplausible Werte werden verworfen', () => {
    expect(plausibel(-5, 1500)).toBeNull();
    expect(plausibel(2000, 1500)).toBeNull();
    expect(plausibel(55.94, 1500)).toBe(55.9);
  });
  test('nächste Station mit Höhen- und Entfernungsgrenze', () => {
    const st = [
      { netz: 'slf' as const, id: 'NAH', name: 'nah', lat: 46.01, lon: 7.75, hoehe: 2900 },
      { netz: 'slf' as const, id: 'TIEF', name: 'tief', lat: 46.0, lon: 7.75, hoehe: 1200 },
      { netz: 'slf' as const, id: 'WEIT', name: 'weit', lat: 46.5, lon: 7.75, hoehe: 3000 },
    ];
    expect(naechsteStation({ lat: 46.0, lon: 7.75, hoehe: 3000 }, st)?.id).toBe('NAH');
    expect(naechsteStation({ lat: 46.5, lon: 8.5, hoehe: 3000 }, st)).toBeNull();
    expect(entfernungKm({ lat: 0, lon: 0 }, { lat: 1, lon: 0 })).toBeCloseTo(111.2, 0);
  });
  test('Zuwachs der Schneehöhe (nur positiv)', () => {
    const r = [{ datum: '2026-12-01', schneehoehe_cm: 80 }, { datum: '2026-12-04', schneehoehe_cm: 130 }];
    expect(zuwachs(r, '2026-12-04', 3)).toBe(50);
    expect(zuwachs([{ datum: '2026-12-01', schneehoehe_cm: 130 }, { datum: '2026-12-04', schneehoehe_cm: 100 }], '2026-12-04', 3)).toBe(0);
    expect(zuwachs(r, '2026-12-04', 7)).toBeNull();
  });
});

describe('Lawine', () => {
  const quadrat = { type: 'Polygon' as const, coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]] };
  test('Punkt in Polygon mit Loch', () => {
    expect(punktInGeometrie(2, 2, quadrat)).toBe(true);
    expect(punktInGeometrie(5, 5, quadrat)).toBe(false);
    expect(punktInGeometrie(11, 5, quadrat)).toBe(false);
  });
  test('Stufe 0 / −1 heißt keine Bewertung', () => {
    expect(stufeOderNull(0)).toBeNull();
    expect(stufeOderNull(-1)).toBeNull();
    expect(stufeOderNull(3)).toBe(3);
  });
});

describe('Klimatologie', () => {
  test('Mittel, kumuliert und Perzentile aus synthetischen Saisons', () => {
    const reihe: Array<{ datum: string; schnee: number | null }> = [];
    for (let j = 2011; j <= 2025; j++) {
      for (let t = Date.UTC(j, 6, 1); t <= Date.UTC(j + 1, 5, 30); t += 86_400_000) {
        const d = new Date(t).toISOString().slice(0, 10);
        const m = Number(d.slice(5, 7));
        reihe.push({ datum: d, schnee: m >= 12 || m <= 3 ? 2 : 0 });
      }
    }
    const k = berechneKlima(reihe);
    expect(k.saisons).toBe(15);
    expect(k.mittel[saisonTag('2027-01-15')]).toBe(2);
    expect(k.p7[saisonTag('2027-01-15')][0]).toBe(14);
    expect(k.saisonMittel).toBeGreaterThan(200);
  });
  test('Perzentil zwischen Stützstellen', () => {
    const s = [10, 20, 40, 60, 90, 120];
    expect(perzentilVon(0, s)).toBe(0);
    expect(perzentilVon(10, s)).toBe(50);
    expect(perzentilVon(30, s)).toBe(83);
    expect(perzentilVon(200, s)).toBe(100);
  });
});

describe('Open-Meteo und Aggregation', () => {
  const stunden = Array.from({ length: 24 * 4 }, (_, i) => new Date(Date.UTC(2027, 0, 8) + i * 3_600_000).toISOString().slice(0, 16));
  const roh = { timezone: 'Europe/Zurich', utc_offset_seconds: 0, hourly: {
    time: stunden,
    snowfall_ecmwf_ifs025: stunden.map(() => 1), snow_depth_ecmwf_ifs025: stunden.map(() => 1.2),
    temperature_2m_ecmwf_ifs025: stunden.map(() => -5), precipitation_ecmwf_ifs025: stunden.map(() => 1),
    freezing_level_height_ecmwf_ifs025: stunden.map(() => 800), wind_gusts_10m_ecmwf_ifs025: stunden.map(() => 20), cloud_cover_ecmwf_ifs025: stunden.map(() => 50),
    snowfall_gfs_seamless: stunden.map(() => null),
  } };
  test('Modelle ohne Werte fallen weg, Schneehöhe m → cm', () => {
    const o = parseOrt('x', roh);
    expect(o.modelle.map((m) => m.modell)).toEqual(['ecmwf_ifs025']);
    expect(o.modelle[0].werte.snow_depth[0]).toBe(120);
  });
  test('Summen nur bei ≥ 90 % Abdeckung', () => {
    expect(summe([1, 1, null, 1], 0, 4)).toBeNull();
    expect(summe(Array(10).fill(1).map((x, i) => (i === 0 ? null : x)), 0, 10)).toBe(9);
  });
  test('Kennzahlen relativ zur aktuellen Stunde', () => {
    const o = parseOrt('x', roh);
    const k = modellKennzahlen(o.modelle[0], '2027-01-10T00:00');
    expect(k.n24).toBe(24);
    expect(k.n72).toBeNull(); // nur 48 h Vergangenheit vorhanden
    expect(k.f24).toBe(24);
    expect(k.tage.find((t) => t.datum === '2027-01-09')!.neuschnee).toBe(24);
    expect(konsens([k]).n24).toBe(24);
  });
  test('Median und Ortsstunde', () => {
    expect(median([3, null, 1, 2])).toBe(2);
    expect(median([])).toBeNull();
    expect(ortsStunde(new Date('2027-01-10T05:15:00Z'), 3600)).toBe('2027-01-10T06:00');
  });
  test('URL enthält Höhe und drei Modelle', () => {
    const u = baueUrl([{ id: 'a', lat: 46, lon: 7, hoehe: 2900 }]);
    expect(u).toContain('elevation=2900');
    expect(decodeURIComponent(u)).toContain('ecmwf_ifs025,gfs_seamless,icon_seamless');
  });
});

describe('Stammdaten und Einstellungen', () => {
  test('stammdaten.json ist gültig und deckt alle Regionen ab', () => {
    const g = ladeStammdaten();
    expect(g.length).toBeGreaterThanOrEqual(90);
    for (const r of ['europa', 'nordamerika', 'japan', 'international']) expect(g.some((x) => x.region === r)).toBe(true);
    expect(g.filter((x) => x.kategorie === 'hidden_gem').length).toBeGreaterThanOrEqual(10);
  });
  test('Pistenplan: optional, aber nur als https-Link beim Betreiber', () => {
    const basis = ladeStammdaten()[0];
    expect(pruefeGebiet({ ...basis, pistenplan: undefined })).toEqual([]);
    expect(pruefeGebiet({ ...basis, pistenplan: 'https://www.example.org/pistenplan' })).toEqual([]);
    expect(pruefeGebiet({ ...basis, pistenplan: 'javascript:alert(1)' }).join()).toContain('pistenplan');
    for (const g of ladeStammdaten()) if (g.pistenplan) expect(g.pistenplan).not.toMatch(/google\.|duckduckgo\.|bing\./);
  });
  test('Saison über den Jahreswechsel', () => {
    const g = { saison: ['11-28', '04-20'] as [string, string] };
    expect(inSaison(g, '2026-12-15')).toBe(true);
    expect(inSaison(g, '2027-03-01')).toBe(true);
    expect(inSaison(g, '2026-11-01')).toBe(false);
    expect(saisonVon('2027-02-01')).toBe('2026/27');
    expect(saisonTag('2026-07-01')).toBe(0);
    expect(bezugsHoehe({ tal: 1000, berg: 2000 })).toBe(1700);
  });
  test('Einstellungen: Ungültiges fällt auf Vorgaben zurück', () => {
    const e = normiere({ berichtTage: [1, 9, 4, 4], zustellung: 'fax', alarm: { neuschnee72Cm: -3, travelMin: 80 }, bevorzugt: ['niseko', '../x'] });
    expect(e.berichtTage).toEqual([1, 4]);
    expect(e.zustellung).toBe('briefing');
    expect(e.alarm.neuschnee72Cm).toBe(50);
    expect(e.alarm.travelMin).toBe(80);
    expect(e.bevorzugt).toEqual(['niseko']);
  });
});

describe('KI-Einordnung: Nachbearbeitung', () => {
  test('Überschrift und Markdown fallen weg, Kürzung auf ganze Sätze', async () => {
    const { kiText } = await import('../briefing.js');
    expect(kiText('## Titel\n**Fett** und gut.')).toBe('Fett und gut.');
    const lang = 'Satz eins ist hier. '.repeat(40);
    const k = kiText(lang)!;
    expect(k.length).toBeLessThanOrEqual(600);
    expect(k.endsWith('.')).toBe(true);
    expect(kiText('   ')).toBeNull();
  });
});
