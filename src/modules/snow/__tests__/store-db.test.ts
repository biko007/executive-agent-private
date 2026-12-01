/**
 * Snow Monitor — Datenhaltung: Prognosen bleiben je Lauf erhalten, Beobachtungen
 * werden je Quelle aktualisiert, Briefing-Vermerk für das Morgenbriefing.
 * Läuft gegen eine frische Test-Datenbank (C1 Test-DB-Isolation).
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { setupTestDb } from './test-db-setup.js';

let cleanup: () => Promise<void>;
let store: typeof import('../store.js');
let stamm: typeof import('../stammdaten.js');

beforeAll(async () => {
  const setup = await setupTestDb();
  cleanup = setup.cleanup;
  store = await import('../store.js');
  stamm = await import('../stammdaten.js');
});

afterAll(async () => {
  if (cleanup) await cleanup();
});

const prognose = (lauf: number, cm: number) => ({
  lauf_id: lauf, gebiet: 'zermatt', modell: 'ecmwf_ifs025', erstellt_at: new Date().toISOString(), ziel_datum: '2027-01-12', horizont_tage: 2,
  neuschnee_cm: cm, niederschlag_mm: cm, temp_min: -10, temp_max: -4, boeen_max_kmh: 30, nullgrad_m: 900, bewoelkung_tag: 40,
});

describe('Snow-Datenhaltung', () => {
  test('Stammdaten-Sync und Deaktivieren entfernter Gebiete', async () => {
    const alle = stamm.ladeStammdaten();
    await store.syncGebiete(alle, ['feldberg']);
    const aktiv = await store.ladeGebiete(true);
    expect(aktiv.length).toBe(alle.length - 1);
    await store.syncGebiete(alle.filter((g) => g.id !== 'akureyri'), []);
    const nachher = await store.ladeGebiete(false);
    expect(nachher.find((g) => g.id === 'akureyri')!.aktiv).toBe(false);
  });

  test('Prognosen werden nie überschrieben', async () => {
    const l1 = await store.starteLauf('test');
    const l2 = await store.starteLauf('test');
    await store.speicherePrognosen([prognose(l1, 40)]);
    await store.speicherePrognosen([prognose(l1, 99)]); // gleicher Lauf: ignoriert
    await store.speicherePrognosen([prognose(l2, 10)]);
    const { query } = await import('../../../shared/db/index.js');
    const r = await query(`SELECT lauf_id, neuschnee_cm::float AS cm FROM snow_prognose WHERE gebiet='zermatt' ORDER BY lauf_id`);
    expect(r.rows).toEqual([{ lauf_id: l1, cm: 40 }, { lauf_id: l2, cm: 10 }]);
  });

  test('Beobachtung: Upsert je Quelle, NULL bleibt NULL', async () => {
    await store.speichereBeobachtungen([{ gebiet: 'zermatt', datum: '2027-01-10', quelle: 'slf:X', art: 'gemessen', hoehe_m: 2950, neuschnee_cm: null, schneehoehe_cm: 100, temp_min: null, temp_max: null }]);
    await store.speichereBeobachtungen([{ gebiet: 'zermatt', datum: '2027-01-10', quelle: 'slf:X', art: 'gemessen', hoehe_m: 2950, neuschnee_cm: null, schneehoehe_cm: 110, temp_min: null, temp_max: null }]);
    const r = await store.messReihe('zermatt', 'slf:X', '2027-01-01');
    expect(r).toEqual([{ datum: '2027-01-10', schneehoehe_cm: 110, neuschnee_cm: null }]);
  });

  test('Bewertung und Alarm-Historie', async () => {
    const l = await store.starteLauf('test');
    await store.speichereBewertung(l, 'zermatt', { ski: 70, piste: 80, tiefschnee: 60, travel: 75, anomalie: null, datenqualitaet: 85, prognosesicherheit: 80 }, { modell: { n7: 50 } }, { fenster: {} });
    const akt = await store.aktuelleBewertungen();
    expect(akt.find((x) => x.gebiet === 'zermatt')!.travel_score).toBe(75);
    expect(akt.find((x) => x.gebiet === 'zermatt')!.anomalie_score).toBeNull();
    await store.speichereAlarm({ laufId: l, gebiet: 'zermatt', typ: 'gelegenheit', test: false, lage: 'zermatt:2027-W02', gesendet: true, unterdrueckt: null, text: 'x', kennzahlen: { menge: 80 } });
    const fr = await store.frueheAlarme(14);
    expect(fr[0]).toMatchObject({ gebiet: 'zermatt', typ: 'gelegenheit', gesendet: true, menge: 80, test: false });
    expect(await store.alarmNachrichtenHeute()).toBe(1);
  });

  test('Briefing-Zeile erscheint genau einmal im Morgenbriefing', async () => {
    const id = await store.speichereBriefing({ laufId: null, art: 'regulaer', inhalt: { titel: 'T' }, telegramText: 't', briefingZeile: '❄️ Snow: …', zustellung: { imMorgenbriefing: true } });
    expect((await store.offeneBriefingZeile())?.id).toBe(id);
    await store.markiereImMorgenbriefing(id);
    expect(await store.offeneBriefingZeile()).toBeNull();
    // Modus „telegram": nicht im Morgenbriefing
    await store.speichereBriefing({ laufId: null, art: 'regulaer', inhalt: { titel: 'T2' }, telegramText: 't', briefingZeile: 'z', zustellung: { imMorgenbriefing: false } });
    expect(await store.offeneBriefingZeile()).toBeNull();
  });
});
