/**
 * Stundenlauf stumm (Auftrag 15.11.2026): Telegram nur noch bei „Dringend";
 * alle neuen Vorgänge sammelt die Vorlauf-Suche fürs nächste Briefing.
 */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { dringendZeilen, vorgaengeSeitVorlauf, DRINGEND_BETRAG } from '../index.js';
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
  test('Frist in 3 Tagen: keine Meldung', () => {
    const e = element({ bewertung: { bis: '2026-11-18', fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] } } });
    expect(dringendZeilen({ ergebnis: lauf(vorgang(), e) as any, elemente: { 'm-1': e } as any, jetzt })).toEqual([]);
  });
  test(`Betrag ab ${DRINGEND_BETRAG} €: Meldung; „wartet" ohne Freigabewort`, () => {
    const e = element({ bewertung: { bis: null, fakten: { betraege: [{ betrag: 1665.99, bezeichnung: 'Rechnung' }], nummern: [], fristen: [], zaehlerstaende: [] } } });
    expect(dringendZeilen({ ergebnis: lauf(vorgang({ status: 'wartet' }), e) as any, elemente: { 'm-1': e } as any, jetzt }))
      .toEqual(['⚠️ Dringend: MG24-Dach-Angebot – 1.665,99 €']);
  });
  test('Betrag unter 1.000 € und Kenntnis-Vorgang: keine Meldung', () => {
    const e = element({ bewertung: { bis: null, fakten: { betraege: [{ betrag: 999, bezeichnung: 'R' }], nummern: [], fristen: [], zaehlerstaende: [] } } });
    expect(dringendZeilen({ ergebnis: lauf(vorgang(), e) as any, elemente: { 'm-1': e } as any, jetzt })).toEqual([]);
    const e2 = element({ bewertung: { bis: null, fakten: { betraege: [{ betrag: 5000, bezeichnung: 'R' }], nummern: [], fristen: [], zaehlerstaende: [] } } });
    expect(dringendZeilen({ ergebnis: lauf(vorgang({ vorschlag: 'f' }), e2) as any, elemente: { 'm-1': e2 } as any, jetzt })).toEqual([]);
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
