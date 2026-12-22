/**
 * Fristen: Vorwarnung, Erklärung „wo/wann/danach“, Kalender-Nutzlast (Owner 11.12.2026 10:42) — rein, ohne DB.
 */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  vorwarnungen, vorwarnungZeilen, mitVorwarnung, vorgangFristInfo, fristErklaerung, vermerkeGemeldet, leseGemeldet,
  HANDELN_TAGE, VORLAUF_STANDARD, RUHT_NACH_BRIEFINGS,
} from '../fristinfo.js';
import { kalenderNutzlast, kalenderEintragen, markerZeile, type SekKalenderApi } from '../kalender.js';
import { auftragText } from '../auftrag.js';
import { HANDELN_TAGE as BRIEFING_HANDELN } from '../../briefing/kurz.js';
import { SEKRETARIAT_VORLAUF_TAGE } from '../../briefing/quellen.js';
import { ZOMBIE_MAX } from '../../briefing/diaet.js';

const v = (extra: Record<string, unknown> = {}): any => ({
  kennung: 'v-835d99df', kurz: 'M365-Entra-SMS', titel: 'M365 SMS-Authentifizierung', status: 'offen', vorschlag: 'd',
  erstellt: '2026-12-09T23:07:10.585Z', frist: '2027-02-01', ...extra,
});

describe('Vorwarnung 14 Tage vorher (Fristen > 30 Tage bei Anlage)', () => {
  const lang = v({ fristen: [{ termin: '2027-02-01', was: 'Passkey einrichten', angelegt: '2026-12-11T10:00:00Z' }] });
  const kurz = v({ kennung: 'v-2', fristen: [{ termin: '2026-12-30', was: 'kurz', angelegt: '2026-12-11T10:00:00Z' }] });

  test('nur Fristen, die bei Anlage mehr als 30 Tage entfernt waren', () => {
    expect(mitVorwarnung(lang.fristen[0], lang)).toBe(true);
    expect(mitVorwarnung(kurz.fristen[0], kurz)).toBe(false);
    expect(mitVorwarnung({ termin: '2027-01-10', angelegt: '2026-12-11' }, lang)).toBe(false);   // genau 30 Tage
  });

  test('erscheint am 14. Tag vorher, nicht früher; ab 2 Tagen greift „Jetzt handeln“', () => {
    expect(vorwarnungen([lang], '2027-01-17', new Set())).toEqual([]);
    const l = vorwarnungen([lang], '2027-01-18', new Set());
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ kurz: 'M365-Entra-SMS', termin: '2027-02-01', tage: 14 });
    expect(vorwarnungen([lang], '2027-01-30', new Set())).toEqual([]);
  });

  test('genau einmal: gemeldete kommen nicht wieder; verpasster 14. Tag wird am nächsten Morgen nachgeholt', () => {
    const s = vorwarnungen([lang], '2027-01-18', new Set())[0].schluessel;
    expect(vorwarnungen([lang], '2027-01-19', new Set([s]))).toEqual([]);
    expect(vorwarnungen([lang], '2027-01-20', new Set())[0].tage).toBe(12);
  });

  test('rückwirkend: Altbestand ohne `angelegt` zählt ab Anlage des Vorgangs; erledigte Fristen/Vorgänge nie', () => {
    const alt = v({ erstellt: '2026-10-29T13:07:09Z', fristen: [{ termin: '2026-12-31', was: 'ELSTER' }] });
    expect(vorwarnungen([alt], '2026-12-17', new Set())).toHaveLength(1);
    expect(vorwarnungen([{ ...alt, status: 'erledigt' }], '2026-12-17', new Set())).toEqual([]);
    expect(vorwarnungen([v({ erstellt: '2026-10-01', fristen: [{ termin: '2026-12-31', erledigt: '2026-12-01' }] })], '2026-12-17', new Set())).toEqual([]);
  });

  test('Telegram-Diät: höchstens 3 Zeilen, Rest als Zähler mit Link', () => {
    const viele = [1, 2, 3, 4, 5].map((i) => v({ kennung: `v-${i}`, kurz: `K${i}`, erstellt: '2026-10-01', fristen: [{ termin: `2026-12-2${i}`, was: `F${i}` }] }));
    const z = vorwarnungZeilen(vorwarnungen(viele, '2026-12-17', new Set()), 'LINK');
    expect(z).toHaveLength(4);
    expect(z[0]).toBe('⏳ Vorwarnung: K1 – F1 am 21.12. (in 4 Tagen)');
    expect(z[3]).toBe('⏳ + 2 weitere Vorwarnungen → LINK');
    expect(vorwarnungZeilen([], 'LINK')).toEqual([]);
  });

  test('Gedächtnis: erst vermerken (nach Zustellung), dann gilt es als gemeldet', () => {
    const datei = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vorw-')), 'g.json');
    expect(leseGemeldet(datei).size).toBe(0);
    vermerkeGemeldet(['a|1', 'b|2'], new Date('2027-01-18T07:00:00Z'), datei);
    vermerkeGemeldet(['a|1'], new Date('2027-01-19T07:00:00Z'), datei);
    expect([...leseGemeldet(datei)].sort()).toEqual(['a|1', 'b|2']);
    vermerkeGemeldet(['c|3'], new Date('2027-04-01T07:00:00Z'), datei);     // > 60 Tage alt fällt raus
    expect([...leseGemeldet(datei)]).toEqual(['c|3']);
  });

  test('gespiegelte Werte stimmen mit Briefing überein (Modulgrenze)', () => {
    expect(HANDELN_TAGE).toBe(BRIEFING_HANDELN);
    expect(VORLAUF_STANDARD).toBe(SEKRETARIAT_VORLAUF_TAGE);
    expect(RUHT_NACH_BRIEFINGS).toBe(ZOMBIE_MAX);
  });
});

describe('Anzeige: wo angelegt, Erinnerungen, danach (Beispiel v-835d99df)', () => {
  test('Frist laut Akte, noch nicht angelegt: Hinweis und Vorschau „nach Freigabe“', () => {
    const i = vorgangFristInfo(v(), '2026-12-11');
    expect(i.fristen).toEqual([]);
    expect(i.akte!.datum).toBe('2027-02-01');
    expect(i.akte!.hinweis).toMatch(/noch nicht angelegt/);
    expect(i.akte!.beiFreigabe.erinnerungen.map((e) => [e.datum, e.was.slice(0, 12)])).toEqual([
      ['2027-01-18', 'Dashboard un'], ['2027-01-18', 'Vorwarnung e'], ['2027-01-30', '„⚡ Jetzt han'],
    ]);
    expect(i.akte!.beiFreigabe.wo).toBe('im Vorgang (bikosoc); kein Kalendereintrag');
  });

  test('angelegte Frist mit Kalender: Ort, Outlook-Erinnerung; Vorlauf aus der Frist', () => {
    const f = { termin: '2027-02-01', was: 'Passkey', angelegt: '2026-12-11', vorlaufTage: 7, kalender: { id: 'x', angelegt: '2026-12-11' } };
    const i = vorgangFristInfo(v({ fristen: [f] }), '2026-12-11');
    expect(i.akte).toBeNull();
    expect(i.fristen[0].wo).toMatch(/M365-Kalender/);
    expect(i.fristen[0].erinnerungen.map((e) => e.datum)).toEqual(['2027-01-18', '2027-01-25', '2027-01-30', '2027-01-31']);
  });

  test('Wiedervorlage: Status bleibt; Ruhen: wann wieder offen', () => {
    const w = fristErklaerung({ termin: '2027-01-20', was: 'Wiedervorlage' }, { erstellt: '2026-12-01', status: 'wartet' }, '2026-12-11', false);
    expect(w.danach).toMatch(/Status bleibt „wartet“/);
    const r = vorgangFristInfo(v({ status: 'ruhend', ruhen: { bedingung: 'Kartenumsatz SWISS', wiedervorlage: '2027-01-05' } }), '2026-12-11');
    expect(r.ruhen).toMatch(/spätestens am 05\.01\.2027/);
  });
});

describe('Kalender nur per Häkchen', () => {
  test('Nutzlast: ganztägig bzw. mit Uhrzeit, Marker, Link, Erinnerung 1 Tag', () => {
    const e = { kennung: 'v-835d99df', kurz: 'M365-Entra-SMS', titel: 'M365', text: 'Passkey', datum: '2027-02-01', art: 'Frist' };
    const g: any = kalenderNutzlast(e);
    expect(g).toMatchObject({ isAllDay: true, subject: 'Frist: M365', isReminderOn: true, reminderMinutesBeforeStart: 1440 });
    expect(g.end.dateTime).toBe('2027-02-02T00:00:00');
    expect(g.body.content).toContain(markerZeile('v-835d99df', '2027-02-01'));
    expect(g.body.content).toContain('vorgang=M365-Entra-SMS');
    const t: any = kalenderNutzlast({ ...e, uhrzeit: '09:30' });
    expect(t).toMatchObject({ isAllDay: false, start: { dateTime: '2027-02-01T09:30:00' }, end: { dateTime: '2027-02-01T10:30:00' } });
    expect(() => kalenderNutzlast({ ...e, uhrzeit: '25:00' })).toThrow();
    expect(() => kalenderNutzlast({ ...e, datum: '1.2.2027' })).toThrow();
  });

  test('genau ein Eintrag je Vorgang und Tag (Marker)', async () => {
    const angelegt: any[] = [];
    const api: SekKalenderApi = {
      amTag: async () => angelegt.map((p, i) => ({ id: `id${i}`, text: p.body.content })),
      anlegen: async (p) => { angelegt.push(p); return `id${angelegt.length - 1}`; },
    };
    const e = { kennung: 'v-1', kurz: 'K', titel: 'T', text: 'x', datum: '2027-02-01', art: 'Frist' };
    expect(await kalenderEintragen(e, api)).toMatchObject({ neu: true, id: 'id0' });
    expect(await kalenderEintragen(e, api)).toMatchObject({ neu: false, id: 'id0' });
    expect(angelegt).toHaveLength(1);
  });

  test('Auftrag Art d: mit Häkchen Kalenderzeile, ohne ausdrücklich keiner; andere Arten nie', () => {
    const basis = { auftragNr: 'A1', freigegebenVon: 'owner', zeit: 'z', ownerHinweise: [] as string[],
      vorgang: { kennung: 'v-835d99df', kurz: 'K', titel: 'T', objekt: null, mandant: null, absender: 'B', naechsterSchritt: 'Frist 2027-02-01 anlegen', vorschlag: 'd' } as any };
    expect(auftragText({ ...basis, kalender: true })).toContain('scripts/sek-kalender.ts --vorgang v-835d99df');
    expect(auftragText(basis)).toContain('Kein Kalendereintrag');
    expect(auftragText(basis)).not.toContain('sek-kalender');
    const b = auftragText({ ...basis, kalender: true, vorgang: { ...basis.vorgang, vorschlag: 'b' } });
    expect(b).not.toContain('sek-kalender');
    expect(b).not.toContain('Kein Kalendereintrag');
  });
  test('Art d: nach dem Eintragen wartet der Vorgang bis zur Frist statt still erledigt zu sein (Owner 22.12.2026)', () => {
    const basis = { auftragNr: 'A1', freigegebenVon: 'owner', zeit: 'z', ownerHinweise: [] as string[],
      vorgang: { kennung: 'v-fa6baea5', kurz: 'S28-Zaehlerstand-SWT', titel: 'T', objekt: 's28', mandant: null, absender: 'B', naechsterSchritt: 'Frist 2026-12-31 anlegen', vorschlag: 'd' } as any };
    const t = auftragText(basis);
    expect(t).toContain('Danach wartet der Vorgang bis zur Frist');
    expect(t).toContain('`owner_aufgabe: nein`');
    expect(t).toContain('`termin: <Datum der Frist>`');
    expect(auftragText({ ...basis, vorgang: { ...basis.vorgang, vorschlag: 'b' } })).not.toContain('Danach wartet der Vorgang bis zur Frist');
  });
});
