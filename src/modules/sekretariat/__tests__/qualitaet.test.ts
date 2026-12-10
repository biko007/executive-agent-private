/** Punkt 8 (Owner 10.12.2026): Wochenkennzahlen im Montagsbriefing. Reine Regeln. */
import { expect, test } from 'bun:test';
import { qualitaetZeile, zaehleKorrekturdatei, type Qualitaet } from '../qualitaet.js';
import { morgenKurzZeilen } from '../../briefing/kurz.js';

const q: Qualitaet = { ruhendOhneBedingung: 28, offenOhneSchritt: 0, bewegungenOhneVorgang: 128, quellenUeberfaellig: 2,
  korrekturen: 97, fehlklassifikationen: 50, regression: { objekt: '58/61', vorgang: '47/61', zeit: 'z' } };

test('nur montags eine Zeile mit allen fünf Kennzahlen', () => {
  expect(qualitaetZeile(q, 2, 'L')).toBeNull();
  const z = qualitaetZeile(q, 1, 'L')!;
  for (const t of ['ruhend ohne Bedingung 28', 'offen ohne Schritt 0', 'Bewegungen ohne Vorgang 128', 'Quellen überfällig 2',
    'Owner-Korrekturen 97', 'Fehlklassifikationen 50 (Regression Vorgang 47/61, Objekt 58/61)', '→ L']) expect(z).toContain(t);
});

test('ausgefallene Quelle: „?“ statt Zahl, Zeile bleibt', () => {
  expect(qualitaetZeile({ ...q, bewegungenOhneVorgang: null, regression: null }, 1, 'L')).toContain('Bewegungen ohne Vorgang ?');
});

test('Korrekturdatei: nur Owner der Woche; Objekt/Element/Zuordnung = Fehlklassifikation', () => {
  const k = [
    { quelle: 'owner', art: 'fehler', zeit: '2026-12-09T10:00:00Z', aenderung: { objekt: 'MG24' } },
    { quelle: 'owner', art: 'fehler', zeit: '2026-12-09T10:00:00Z', aenderung: { kurzfassung: 'x' } },
    { quelle: 'owner', art: 'zuordnung', zeit: '2026-12-01T10:00:00Z' },
    { quelle: 'cc', art: 'fehler', zeit: '2026-12-09T10:00:00Z', aenderung: { objekt: 'N24' } },
  ];
  expect(zaehleKorrekturdatei(k, '2026-12-03T00:00:00Z')).toEqual({ korrekturen: 2, fehl: 1 });
});

test('Kurzfassung trägt die Zeile', () => {
  const z = morgenKurzZeilen({ datumKurz: 'Mo 14.12.', ort: 'Berlin', astro: null, wetter: null, termineHeute: [], termineMorgen: 0,
    etappenHeute: [], fristen: [], ruhend: 0, fristAusfall: [], zuordnung: { stand: null, neu: null, offen: null, faellig: null },
    banking: [], gesundheit: null, trading: null, ccLogin: null, qualitaet: '📏 Qualität (Woche): X' } as any);
  expect(z.join('\n')).toContain('📏 Qualität (Woche): X');
});
