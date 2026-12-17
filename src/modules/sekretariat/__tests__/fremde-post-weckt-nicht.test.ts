/**
 * Fehlweckung 17.12.2026 (Owner-Freigabe „Freigegeben, bauen – Fehlweckung MG24 durch Vereinspost beheben“):
 * Die weitergeleitete Verbandsmail m-ac668ce7 („… RÜCKMELDUNG erforderlich“), richtig v-cc9be6d1 zugeordnet, weckte über
 * das Wartewort „rückmeldung“ zwei wartende MG24-Vorgänge („Rückmeldung von Matthias“); der Anlass nannte „von unbekannt“.
 * Grundsatz (Owner 15.12.2026): Ein neuer Fakt weckt — aber nur ein Fakt ZUM VORGANG.
 */
import { describe, expect, test } from 'bun:test';
import { anlassSeit, worteAus, type NeueDaten } from '../ruhen.js';
import { wartenBedingung } from '../warten.js';

const seit = '2026-12-14T15:59:00.000Z';
const w = wartenBedingung('Rückmeldung von Matthias', '2027-01-12', seit, 'owner');
const verband = { kennung: 'm-ac668ce7', titel: 'Fwd: [BvCW Vorstand] GBA Stellungnahme (AM-RL) - RÜCKMELDUNG erforderlich',
  von: '', absender: 'mg@cannabiswirtschaft.de', betraege: [], erfasst: '2026-12-17T12:30:11Z' };
const daten = (e: NeueDaten['e']): NeueDaten => ({ u: [], e });

describe('Post weckt nur ihren eigenen Vorgang', () => {
  test('Ausgangslage: das Wartewort „rückmeldung“ steht im Betreff der Verbandsmail', () => {
    expect(w.worte).toContain('rückmeldung');
  });
  test('Post, die einem anderen Vorgang zugeordnet ist, weckt den wartenden Vorgang nicht', () => {
    expect(anlassSeit(w, daten([{ ...verband, vorgang: 'v-cc9be6d1' }]), 'v-01044079')).toBeNull();
  });
  /* KI-first (Owner-Freigabe 17.12.2026 15:43, Punkt 6): Post weckt im Stundenlauf nicht mehr über Wortlisten; die KI
     entscheidet bei der Zuordnung („wirkung“). Die alte Wortprüfung bleibt nur hinter dem Schalter `postWecken`. */
  test('Stundenlauf (Vorgabe): Post weckt nie über Stichworte, auch nicht zum eigenen Vorgang', () => {
    expect(anlassSeit(w, daten([{ ...verband, vorgang: 'v-01044079' }]), 'v-01044079')).toBeNull();
    expect(anlassSeit(w, daten([{ ...verband, vorgang: null }]), 'v-01044079')).toBeNull();
    expect(anlassSeit(w, daten([{ ...verband, vorgang: 'v-cc9be6d1' }]))).toBeNull();
  });
  test('dieselbe Post zum eigenen Vorgang weckt, mit echtem Absender statt „unbekannt“', () => {
    const a = anlassSeit(w, daten([{ ...verband, vorgang: 'v-01044079' }]), 'v-01044079', true);
    expect(a).toBe('Neue Post von mg@cannabiswirtschaft.de (m-ac668ce7)');
  });
  test('Post ohne Vorgang weckt weiter über das Stichwort (bisheriges Verhalten)', () => {
    expect(anlassSeit(w, daten([{ ...verband, vorgang: null }]), 'v-01044079', true)).toMatch(/cannabiswirtschaft/);
  });
  test('ohne Vorgangskennung (alte Aufrufer) bleibt das Verhalten unverändert', () => {
    expect(anlassSeit(w, daten([{ ...verband, vorgang: 'v-cc9be6d1' }]), undefined, true)).not.toBeNull();
  });
  test('Ruhen: fremd zugeordnete Post erfüllt die Bedingung nicht', () => {
    const r = { seit, betrag: null, worte: worteAus('Rückmeldung Verband abwarten') };
    expect(anlassSeit(r, daten([{ ...verband, vorgang: 'v-cc9be6d1' }]), 'v-dc62cde3')).toBeNull();
  });
});
