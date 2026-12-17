/**
 * Stundenlauf stumm (Auftrag 15.11.2026): Telegram nur noch bei „Dringend";
 * alle neuen Vorgänge sammelt die Vorlauf-Suche fürs nächste Briefing.
 */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { dringendZeilen, dringendAuswahl, dringendGrundstand, betraegeVon, BETRAG_UNPLAUSIBEL, zuordnungsFragen, vorgaengeSeitVorlauf, DRINGEND_BETRAG } from '../index.js';
import { kopfblockLesen, ergebnisNachricht } from '../../report-telegram/index.js';

const vorgang = (teil: any = {}) => ({
  kennung: 'v-00000001', kurz: 'MG24-Dach-Angebot', titel: 'Dach MG24', objekt: 'MG24', status: 'offen',
  erstellt: '2026-11-15T08:00:00Z', aktualisiert: '2026-11-15T08:00:00Z', frist: null, vorschlag: 'a',
  naechsterSchritt: 'Antwort entwerfen', begruendung: 'Angebot', elemente: ['m-1'], ...teil,
});
const element = (teil: any = {}) => ({
  kennung: 'm-1', typ: 'mail', quelle: 'm365', datum: '2026-11-15T07:00:00Z', titel: 'Angebot', von: 'x@y.de',
  status: 'vorschlag', kette: {}, netz: [], vorgang: 'v-00000001', begruendung: '', beleg: '',
  bewertung: { bis: null, fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] } }, ...teil,
});
const jetzt = new Date('2026-11-15T08:07:00Z');
const lauf = (v: any, e: any) => ({
  zaehler: {} as any, vorgaenge: [v], einzeln: [], tokensEin: 0, tokensAus: 0, kostenUsd: 0, alarm: [], elemente: [e],
});

describe('dringendZeilen', () => {
  test('normaler neuer Vorgang: keine Meldung', () => {
    const e = element();
    expect(dringendZeilen({ ergebnis: lauf(vorgang(), e) as any, elemente: { 'm-1': e } as any, jetzt })).toEqual([]);
  });
  test('Frist in 2 Tagen: eine Zeile mit Freigabewort', () => {
    const e = element({ bewertung: { bis: '2026-11-17', fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] } } });
    expect(dringendZeilen({ ergebnis: lauf(vorgang(), e) as any, elemente: { 'm-1': e } as any, jetzt }))
      .toEqual(['⚠️ Dringend: MG24-Dach-Angebot – Frist 17.11. – Freigabe Vorgang MG24-Dach-Angebot']);
  });
  test('Frist in 3 Tagen: Meldung (Telegram-Diät 29.11.2026: ≤ 3 Tage), in 4 Tagen nicht', () => {
    const e = element({ bewertung: { bis: '2026-11-18', fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] } } });
    expect(dringendZeilen({ ergebnis: lauf(vorgang(), e) as any, elemente: { 'm-1': e } as any, jetzt })).toHaveLength(1);
    const e4 = element({ bewertung: { bis: '2026-11-19', fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] } } });
    expect(dringendZeilen({ ergebnis: lauf(vorgang(), e4) as any, elemente: { 'm-1': e4 } as any, jetzt })).toEqual([]);
  });
  test(`Betrag ab ${DRINGEND_BETRAG} € nur mit Frist; „wartet" ohne Freigabewort`, () => {
    const ohneFrist = element({ bewertung: { bis: null, fakten: { betraege: [{ betrag: 20542.65, bezeichnung: 'Rechnung' }], nummern: [], fristen: [], zaehlerstaende: [] } } });
    expect(dringendZeilen({ ergebnis: lauf(vorgang(), ohneFrist) as any, elemente: { 'm-1': ohneFrist } as any, jetzt })).toEqual([]);
    const e = element({ bewertung: { bis: '2026-11-30', fakten: { betraege: [{ betrag: 20542.65, bezeichnung: 'Rechnung' }], nummern: [], fristen: [], zaehlerstaende: [] } } });
    expect(dringendZeilen({ ergebnis: lauf(vorgang({ status: 'wartet' }), e) as any, elemente: { 'm-1': e } as any, jetzt }))
      .toEqual(['⚠️ Dringend: MG24-Dach-Angebot – Frist 30.11., 20.542,65 €']);
  });
  test('Betrag unter 5.000 € (mit ferner Frist) und Kenntnis-Vorgang: keine Meldung', () => {
    const e = element({ bewertung: { bis: '2026-11-30', fakten: { betraege: [{ betrag: 1999.99, bezeichnung: 'R' }], nummern: [], fristen: [], zaehlerstaende: [] } } });
    expect(dringendZeilen({ ergebnis: lauf(vorgang(), e) as any, elemente: { 'm-1': e } as any, jetzt })).toEqual([]);
    const e2 = element({ bewertung: { bis: '2026-11-16', fakten: { betraege: [{ betrag: 5000, bezeichnung: 'R' }], nummern: [], fristen: [], zaehlerstaende: [] } } });
    expect(dringendZeilen({ ergebnis: lauf(vorgang({ vorschlag: 'f' }), e2) as any, elemente: { 'm-1': e2 } as any, jetzt })).toEqual([]);
  });
});

/* Telegram-Diät 29.11.2026: Dringend nur einmal, nur echt. */
describe('dringendAuswahl — Merker', () => {
  const mitFrist = (bis: string, betrag = 0) => element({ bewertung: { bis, fakten: { betraege: betrag ? [{ betrag, bezeichnung: 'R' }] : [], nummern: [], fristen: [], zaehlerstaende: [] } } });
  test('einmal gemeldet → im nächsten Lauf nicht wieder, auch mit anderem Betrag', () => {
    const e = mitFrist('2026-11-17', 20542.65);
    const r1 = dringendAuswahl({ ergebnis: lauf(vorgang(), e) as any, elemente: { 'm-1': e } as any, jetzt, merker: {} });
    expect(r1.zeilen).toHaveLength(1);
    expect(r1.merker['v-00000001'].frist).toBe('2026-11-17');
    const e2 = mitFrist('2026-11-17', 7700.45);
    const r2 = dringendAuswahl({ ergebnis: lauf(vorgang(), e2) as any, elemente: { 'm-1': e2 } as any, jetzt, merker: r1.merker });
    expect(r2.zeilen).toEqual([]);
    expect(r2.gemeldet).toEqual([]);
  });
  test('neue, nähere Frist meldet erneut; spätere nicht', () => {
    const merker = { 'v-00000001': { frist: '2026-11-18', gemeldet: '2026-11-14T08:00:00Z' } };
    const naeher = mitFrist('2026-11-16');
    expect(dringendAuswahl({ ergebnis: lauf(vorgang(), naeher) as any, elemente: { 'm-1': naeher } as any, jetzt, merker }).zeilen).toHaveLength(1);
    const spaeter = mitFrist('2026-11-17');
    const m2 = { 'v-00000001': { frist: '2026-11-16', gemeldet: '2026-11-14T08:00:00Z' } };
    expect(dringendAuswahl({ ergebnis: lauf(vorgang(), spaeter) as any, elemente: { 'm-1': spaeter } as any, jetzt, merker: m2 }).zeilen).toEqual([]);
  });
  test('Betrag > 100.000 € (Extraktionsfehler) löst nie die Betragswarnung aus — die nahe Frist warnt trotzdem (Q05, 17.12.2026)', () => {
    /* Owner-Freigabe 17.12.2026 15:43 („Q05: Betrag > 100.000 € darf die Fristwarnung nicht unterdrücken“): nahe Frist →
       Dringend mit „Betrag unklar“, ohne die Zahl. Bis 17.12.2026 unterdrückte der Betrag die Warnung ganz. */
    const nah = mitFrist('2026-11-16', 1_500_000);
    const z = dringendAuswahl({ ergebnis: lauf(vorgang({ frist: '2026-11-16' }), nah) as any, elemente: { 'm-1': nah } as any, jetzt, merker: {} }).zeilen;
    expect(z).toHaveLength(1);
    expect(z[0]).toContain('Betrag unklar');
    expect(z[0]).not.toContain('1.500.000');
    const e = mitFrist('2026-11-30', 1_500_000);
    expect(dringendAuswahl({ ergebnis: lauf(vorgang(), e) as any, elemente: { 'm-1': e } as any, jetzt, merker: {} }).zeilen).toEqual([]);
    expect(betraegeVon([e as any])).toEqual({ plausibel: 0, unplausibel: 1_500_000 });
    expect(BETRAG_UNPLAUSIBEL).toBe(100_000);
  });
  test('Grundstand: Vorgänge vor dem Lauf gelten als gemeldet, neue nicht', () => {
    const alt = vorgang({ kennung: 'v-alt', erstellt: '2026-11-14T08:00:00Z', frist: '2026-11-16' });
    const neu = vorgang({ kennung: 'v-neu', erstellt: '2026-11-15T08:06:00Z' });
    const erl = vorgang({ kennung: 'v-erl', erstellt: '2026-11-01T08:00:00Z', status: 'erledigt' });
    const m = dringendGrundstand([alt, neu, erl] as any, new Date('2026-11-15T08:05:00Z'));
    expect(Object.keys(m)).toEqual(['v-alt']);
    expect(m['v-alt'].frist).toBe('2026-11-16');
  });
  test('Zuordnungsfrage „Betrag prüfen" bei unplausiblem Betrag', () => {
    const f = zuordnungsFragen([vorgang()] as any, (t) => t, () => 1_500_000);
    expect(f[0].frage.startsWith('Betrag prüfen (1.500.000,00 € unplausibel) · ')).toBe(true);
    expect(zuordnungsFragen([vorgang()] as any)[0].frage.startsWith('Betrag prüfen')).toBe(false);
  });
});

describe('vorgaengeSeitVorlauf', () => {
  test('dieser Lauf plus alles seit der letzten Vorlauf-Suche, ohne Doppel', () => {
    const a = vorgang({ kennung: 'v-a', aktualisiert: '2026-11-15T10:00:00Z' });
    const b = vorgang({ kennung: 'v-b', aktualisiert: '2026-11-15T03:00:00Z' });
    const c = vorgang({ kennung: 'v-c', aktualisiert: '2026-11-14T10:00:00Z' });
    const r = vorgaengeSeitVorlauf([a] as any, [a, b, c] as any, '2026-11-14T19:45:00Z');
    expect(r.map((v) => v.kennung)).toEqual(['v-a', 'v-b']);
  });
  test('ohne früheren Stand: 24 Stunden', () => {
    const c = vorgang({ kennung: 'v-c', aktualisiert: '2026-11-14T10:00:00Z' });
    const d = vorgang({ kennung: 'v-d', aktualisiert: '2026-11-13T10:00:00Z' });
    expect(vorgaengeSeitVorlauf([], [c, d] as any, null, new Date('2026-11-15T05:45:00Z')).map((v) => v.kennung)).toEqual(['v-c']);
  });
});

describe('Stundenlauf-Skript', () => {
  const skript = fs.readFileSync(path.join(import.meta.dir, '../../../../scripts/neuheiten-stunde.ts'), 'utf-8');
  test('kein Telegram je Lauf mehr: telegramZeilen und meldeSpiegel sind raus', () => {
    expect(skript).not.toContain('telegramZeilen(');
    expect(skript).not.toContain('meldeSpiegel(');
    expect(skript).not.toMatch(/await melde\(/);
  });
  test('einzige Meldung des Laufs ist „Dringend"', () => {
    const notify = skript.match(/api\/internal\/notify/g) ?? [];
    // Dringend + Statuskette-Alarm (Fehler an dev) — sonst nichts
    expect(notify.length).toBe(2);
    expect(skript).toContain("titel: 'Dringend'");
  });
});

describe('Wochencheck Banking: Telegram nur Digest', () => {
  test('Kopfblock → Nachricht mit höchstens 3 Ergebnispunkten, ohne Tabellen', () => {
    const report = ['---', 'titel: Wochencheck Banking – 2 Punkte zum Ansehen', 'status: hinweis',
      'aufgabe: Wochencheck Banking 2026-11-16 nach dem Montagsabgleich (automatisch, rein lesend)',
      'ergebnis: [ "Abgleich: Kreissparkasse ok, Volksbank Erinnerung; 12 neue Umsätze", "Saldenprobe ohne Abweichung; 3 neue unklare Buchungen ab 25 €; 0 erwartete Zahlungen ausgeblieben", "Mieterstrom MG24: 0,00 € offen" ]',
      'aktion: keine', 'tests: n/a', 'rote_zone: nein', 'dauer_min: 1', '---', '', '# Wochencheck', '', '| Konto | Institut |', '|---|---|', '| …1234 | KSK |'].join('\n');
    const k = kopfblockLesen(report)!;
    const text = ergebnisNachricht(k, 'report-banking-wochencheck-20261116.md');
    expect(text.split('\n').filter((z) => z.startsWith('• ')).length).toBe(3);
    expect(text).not.toContain('|');
  });
  test('Wochencheck schreibt den Zähler für das Morgenbriefing', () => {
    const wc = fs.readFileSync(path.join(import.meta.dir, '../../../../scripts/banking-wochencheck.ts'), 'utf-8');
    expect(wc).toContain('unklar: unklar.length');
  });
});
