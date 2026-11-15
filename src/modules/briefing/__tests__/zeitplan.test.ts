/**
 * Briefing zur Ortszeit des Aufenthaltsorts (Owner-Vorgabe 15.11.2026, Nachtrag 22:27).
 * Fixture: die echte Reise 07.–25.11.2026 (Segmente wie in artifacts/personal/travel).
 */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  reiseFluege, aufenthalt, planEintrag, tagesplan, faelligerEintrag, faelligerVorlauf, zustellText,
  aktionNachVerspaetung, schreibeZeitplan, leseZeitplan, morgenNochGeplant, HEIMAT, NACHHOL_FENSTER_MINUTEN,
} from '../index.js';
import type { PlanEintrag, Tagesstand } from '../index.js';

const REISE = [{
  start_date: '2026-11-07', end_date: '2026-11-25',
  segments: [
    { type: 'flight', datetime_local: '2026-11-07 13:20', title: 'LX4640 ZRH → YYZ' },
    { type: 'flight', datetime_local: '2026-11-07 19:25', title: 'AC269 YYZ → YWG' },
    { type: 'flight', datetime_local: '2026-11-10 06:40', title: 'AC293 YWG → YVR' },
    { type: 'flight', datetime_local: '2026-11-10 08:55', title: 'AC8147 YVR → YYJ' },
    { type: 'flight', datetime_local: '2026-11-13 10:30', title: 'Seair 528 Victoria Harbour → Vancouver Harbour' },
    { type: 'flight', datetime_local: '2026-11-15 12:25', title: 'AC564 YVR → SFO' },
    { type: 'flight', datetime_local: '2026-11-24 19:30', title: 'LX41 LAX → ZRH' },
    { type: 'hotel', datetime_local: '2026-11-15 15:00', title: 'Hotel' },
  ],
}];
const R = reiseFluege(REISE);
const ZEITEN = { morgen: '07:00', abend: '21:00' };

describe('Aufenthaltsort', () => {
  test('Winnipeg (UTC−5 dauerhaft): 08.11. 07:00 = 12:00 UTC', () => {
    const e = planEintrag('morgen', '2026-11-08', '07:00', R);
    expect(e.zone).toBe('America/Winnipeg');
    expect(e.sollUtc).toBe('2026-11-08T12:00:00Z');
    expect(zustellText(e)).toBe('07:00 Winnipeg (13:00 Berlin)');
  });
  test('Vancouver/Victoria (UTC−7 dauerhaft): 12.11. 07:00 = 14:00 UTC', () => {
    const e = planEintrag('morgen', '2026-11-12', '07:00', R);
    expect(e.zone).toBe('America/Vancouver');
    expect(e.sollUtc).toBe('2026-11-12T14:00:00Z');
    expect(zustellText(e)).toBe('07:00 Victoria (15:00 Berlin)');
  });
  test('Zürich vor dem Abflug: gleiche Uhrzeit wie Berlin, ohne Klammer', () => {
    const e = planEintrag('morgen', '2026-11-07', '07:00', R);
    expect(e.zone).toBe('Europe/Zurich');
    expect(e.sollUtc).toBe('2026-11-07T06:00:00Z');
    expect(zustellText(e)).toBe('07:00 Zürich');
  });
  test('Reisetag ZRH → YYZ → YWG: morgens Abflugort, abends Ankunftsort', () => {
    expect(aufenthalt('2026-11-07', 'morgen', R).ort).toBe('Zürich');
    expect(aufenthalt('2026-11-07', 'abend', R).ort).toBe('Winnipeg');
    expect(planEintrag('abend', '2026-11-07', '21:00', R).sollUtc).toBe('2026-11-08T02:00:00Z');
  });
  test('16.11. in San Francisco (UTC−8): 07:00 = 15:00 UTC = 16:00 Berlin', () => {
    const e = planEintrag('morgen', '2026-11-16', '07:00', R);
    expect(e.zone).toBe('America/Los_Angeles');
    expect(e.sollUtc).toBe('2026-11-16T15:00:00Z');
    expect(zustellText(e)).toBe('07:00 San Francisco (16:00 Berlin)');
    expect(e.vorlaufUtc).toBe('2026-11-16T14:45:00Z');
  });
  test('Rückkehr 25.11.: Zürich; ab 26.11. Berlin (Tuttlingen)', () => {
    expect(aufenthalt('2026-11-24', 'morgen', R).ort).toBe('San Francisco');
    expect(aufenthalt('2026-11-24', 'abend', R).ort).toBe('Zürich');
    expect(aufenthalt('2026-11-25', 'morgen', R).zone).toBe('Europe/Zurich');
    expect(aufenthalt('2026-11-26', 'morgen', R)).toEqual(HEIMAT);
    expect(planEintrag('morgen', '2026-11-26', '07:00', R).sollUtc).toBe('2026-11-26T06:00:00Z');
  });
  test('ohne Reise: Berlin', () => {
    expect(aufenthalt('2026-12-01', 'abend', R)).toEqual(HEIMAT);
    expect(planEintrag('abend', '2026-12-01', '21:00', []).sollUtc).toBe('2026-12-01T20:00:00Z');
  });
});

/** Taktgeber simulieren: jede Minute faelligerEintrag + Regel, Senden markiert (Art, Datum) als gesendet. */
function simuliere(vonIso: string, bisIso: string, reisen = R) {
  const stand = new Map<string, Tagesstand>();
  const gesendet: Array<{ art: string; datum: string; zeit: string }> = [];
  for (let t = Date.parse(vonIso); t < Date.parse(bisIso); t += 60_000) {
    const jetzt = new Date(t);
    const plan = tagesplan(jetzt, ZEITEN, reisen);
    for (const art of ['morgen', 'abend'] as const) {
      const f = faelligerEintrag(plan, art, jetzt, NACHHOL_FENSTER_MINUTEN);
      if (!f) continue;
      const k = `${art}|${f.eintrag.datum}`;
      const aktion = aktionNachVerspaetung(f.verspaetungMin, stand.get(k) ?? null);
      if (aktion === 'erzeugen' || aktion === 'nachholen') {
        stand.set(k, { status: 'gesendet', versuche: 1, fehlerGemeldet: false });
        gesendet.push({ art, datum: f.eintrag.datum, zeit: jetzt.toISOString().slice(0, 16) });
      }
    }
  }
  return gesendet;
}

describe('keine Doppelsendung', () => {
  test('Rückreise 23.–27.11.: je Art und Tag genau ein Briefing, zur Ortszeit', () => {
    const g = simuliere('2026-11-23T00:00:00Z', '2026-11-27T00:00:00Z');
    const schluessel = g.map(x => `${x.art}|${x.datum}`);
    expect(new Set(schluessel).size).toBe(schluessel.length);
    expect(g).toContainEqual({ art: 'abend', datum: '2026-11-24', zeit: '2026-11-24T20:00' }); // 21:00 Zürich
    expect(g).toContainEqual({ art: 'morgen', datum: '2026-11-25', zeit: '2026-11-25T06:00' });
    expect(g).toContainEqual({ art: 'morgen', datum: '2026-11-26', zeit: '2026-11-26T06:00' }); // Berlin
  });
  test('Hinreise 06.–09.11. nach Westen: kein Briefing doppelt, keines fehlt', () => {
    const g = simuliere('2026-11-06T00:00:00Z', '2026-11-09T13:00:00Z');
    const s = g.map(x => `${x.art}|${x.datum}`);
    expect(new Set(s).size).toBe(s.length);
    expect(s).toEqual(['morgen|2026-11-06', 'abend|2026-11-06', 'morgen|2026-11-07', 'abend|2026-11-07', 'morgen|2026-11-08', 'abend|2026-11-08', 'morgen|2026-11-09']);
  });
  test('Umstellung heute: Abend 15.11. schon um 21:00 Berlin gesendet → nicht noch einmal um 21:00 San Francisco', () => {
    const stand: Tagesstand = { status: 'gesendet', versuche: 1, fehlerGemeldet: false };
    const jetzt = new Date('2026-11-16T05:00:00Z');
    const f = faelligerEintrag(tagesplan(jetzt, ZEITEN, R), 'abend', jetzt, NACHHOL_FENSTER_MINUTEN)!;
    expect(f.eintrag.datum).toBe('2026-11-15');
    expect(aktionNachVerspaetung(f.verspaetungMin, stand)).toBeNull();
  });
});

describe('Vorlauf-Suche folgt mit', () => {
  const plan = tagesplan(new Date('2026-11-16T12:00:00Z'), ZEITEN, R);
  test('15 Minuten vor 07:00 San Francisco', () => {
    expect(faelligerVorlauf(plan, new Date('2026-11-16T14:44:00Z'))).toBeNull();
    expect(faelligerVorlauf(plan, new Date('2026-11-16T14:45:00Z'))?.art).toBe('morgen');
    expect(faelligerVorlauf(plan, new Date('2026-11-16T14:55:00Z'))?.datum).toBe('2026-11-16');
    expect(faelligerVorlauf(plan, new Date('2026-11-16T14:57:00Z'))).toBeNull();
  });
  test('nicht mehr um 06:45 Berlin', () => {
    expect(faelligerVorlauf(plan, new Date('2026-11-16T05:50:00Z'))).toBeNull();
  });
});

describe('Plandatei und NK-Tageslauf', () => {
  test('schreiben, lesen, „kommt noch" nur innerhalb 12 h', () => {
    const datei = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'zp-')), 'zeitplan.json');
    const jetzt = new Date('2026-11-16T07:00:00Z');
    const plan: PlanEintrag[] = tagesplan(jetzt, ZEITEN, R);
    expect(schreibeZeitplan(plan, jetzt, datei)).toBe(true);
    expect(schreibeZeitplan(plan, jetzt, datei)).toBe(false);
    const st = leseZeitplan(datei);
    expect(morgenNochGeplant(st, jetzt)).toBe(true);                       // SF: 15:00 UTC steht aus
    const daheim = tagesplan(new Date('2026-12-02T07:00:00Z'), ZEITEN, R);  // Berlin: nächstes erst morgen
    expect(morgenNochGeplant({ erstellt: '2026-12-02T07:00:00Z', eintraege: daheim }, new Date('2026-12-02T07:00:00Z'))).toBe(false);
    expect(morgenNochGeplant(null, jetzt)).toBe(false);
  });
});
