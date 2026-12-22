/**
 * Umbau Stufe 5 (Owner-Freigabe 14.12.2026 17:40): eine Terminüberwachung. Prüffälle laut Plan: je Art Termin
 * erreicht, Nachfrist, Eskalationsstaffel, Kalenderhäkchen; „Dringend“ berücksichtigt Überfälliges; KI-Fristen
 * laut Akte werden sofort überwacht (auch ohne neuen Lauf am Vorgang).
 */
import { describe, expect, test } from 'bun:test';
import { terminliste, terminDringend, DRINGEND_ZEILEN_MAX } from '../termine.js';
import { zombieAuswahl, zaehleGezeigt, handelnGezeigt, ZOMBIE_MAX, STAFFEL_MONTAG_WOCHEN, type HandelnFrist, type DiaetStand } from '../../briefing/index.js';
import { handelnAbschnitt } from '../../briefing/kurz.js';

const v = (kennung: string, kurz: string, extra: Record<string, unknown> = {}): any => ({
  kennung, kurz, titel: kurz, objekt: null, mandant: 'privat', status: 'offen', erstellt: '2026-11-01T00:00:00Z',
  aktualisiert: '2026-11-01T00:00:00Z', frist: null, vorschlag: 'c', naechsterSchritt: 'x', begruendung: '', elemente: [], ...extra,
});
const jetzt = new Date('2026-12-14T10:00:00Z');

describe('Terminliste: alle Arten in einer Liste', () => {
  const liste = terminliste([
    v('v-1', 'A-Frist', { frist: '2026-12-20', fristen: [{ termin: '2026-12-20', was: 'gleich' }, { termin: '2026-12-18', was: 'Unterlagen nachreichen', kalender: { id: 'k' } }] }),
    v('v-2', 'B-Wartet', { status: 'wartet', warten: { worauf: 'Zahlung 120 €', termin: '2026-12-16', seit: '', betrag: 120, worte: [], quelle: 'owner', kalender: { id: 'x', angelegt: '' } } }),
    v('v-3', 'C-Ruht', { status: 'ruhend', ruhen: { bedingung: 'Bescheid', wiedervorlage: '2027-01-10', seit: '', betrag: null, worte: [] } }),
    v('v-4', 'D-Deleg', { fristen: [{ termin: '2026-12-21', was: 'Nachfragen bei Doris: erledigt?', quelle: 'delegation' }, { termin: '2026-12-15', was: 'Wiedervorlage', erledigt: undefined }, { termin: '2026-12-01', was: 'alt', erledigt: '2026-12-02' }] }),
    v('v-5', 'E-Fertig', { status: 'erledigt', frist: '2026-12-15' }),
  ]);
  test('Art, Reihenfolge, keine Doppel, Erledigtes fehlt, Kalenderhäkchen', () => {
    expect(liste.map((t) => `${t.kurz}:${t.art}:${t.termin}:${t.kalender ? 'K' : '-'}`)).toEqual([
      'D-Deleg:wiedervorlage:2026-12-15:-', 'B-Wartet:wartet:2026-12-16:K', 'A-Frist:frist-angelegt:2026-12-18:K',
      'A-Frist:frist:2026-12-20:-', 'D-Deleg:delegation:2026-12-21:-', 'C-Ruht:ruhen:2027-01-10:-']);
    expect(liste.filter((t) => t.ownerPflicht).map((t) => t.art)).toEqual(['frist-angelegt', 'frist', 'delegation']);
  });
});

describe('Dringend aus der Terminliste', () => {
  test('überfällige KI-Frist ohne Lauf am Vorgang → einmal „überfällig“; ruhend/freigegeben nie', () => {
    const vs = [v('v-1', 'Steuer', { frist: '2026-12-10' }), v('v-2', 'Ruht', { status: 'ruhend', frist: '2026-12-01' }),
      v('v-3', 'CcArbeitet', { status: 'freigegeben', frist: '2026-12-01' }), v('v-4', 'Fern', { frist: '2027-02-01' })];
    const r = terminDringend({ vorgaenge: vs, jetzt, merker: {} });
    expect(r.zeilen).toEqual(['⚠️ Dringend: Steuer – Frist überfällig seit 10.12. – Freigabe Vorgang Steuer']);
    expect(terminDringend({ vorgaenge: vs, jetzt, merker: r.merker }).zeilen).toEqual([]);   // genau einmal
  });
  test('Nachfrist: erst „bald“, später noch einmal „überfällig“; wartet ohne Freigabewort', () => {
    const vs = [v('v-1', 'Antwort', { status: 'wartet', frist: '2026-12-16' })];
    const r1 = terminDringend({ vorgaenge: vs, jetzt, merker: {} });
    expect(r1.zeilen).toEqual(['⚠️ Dringend: Antwort – Frist 16.12.']);
    const r2 = terminDringend({ vorgaenge: vs, jetzt: new Date('2026-12-17T10:00:00Z'), merker: r1.merker });
    expect(r2.zeilen).toEqual(['⚠️ Dringend: Antwort – Frist überfällig seit 16.12.']);
  });
  test('vom Lauf schon als „bald“ gemeldet → nicht doppelt; Delegation mit Text; Deckel mit Zähler', () => {
    const r = terminDringend({ vorgaenge: [v('v-1', 'Lauf', { frist: '2026-12-15' })], jetzt, merker: {}, schonGemeldet: (k, t) => k === 'v-1' && t === '2026-12-15' });
    expect(r.zeilen).toEqual([]);
    const d = terminDringend({ vorgaenge: [v('v-2', 'Deleg', { fristen: [{ termin: '2026-12-14', was: 'Nachfragen bei Doris: erledigt?', quelle: 'delegation' }] })], jetzt, merker: {} });
    expect(d.zeilen).toEqual(['⚠️ Dringend: Deleg – Nachfragen bei Doris: erledigt? 14.12. – Freigabe Vorgang Deleg']);
    const viele = Array.from({ length: DRINGEND_ZEILEN_MAX + 2 }, (_, i) => v(`v-${i}`, `V${i}`, { frist: '2026-12-01' }));
    const m = terminDringend({ vorgaenge: viele, jetzt, merker: {} });
    expect(m.zeilen).toHaveLength(DRINGEND_ZEILEN_MAX + 1);
    expect(m.zeilen.at(-1)).toBe('… und 2 weitere Frist(en) → Dashboard, Sekretariat');
    expect(m.gemeldet).toHaveLength(DRINGEND_ZEILEN_MAX + 2);
  });
});

describe('Eskalationsstaffel statt Verstummen', () => {
  const f: HandelnFrist = { bereich: 'privat', titel: 'Steuer A', termin: '2026-11-20', tage: -9 };
  const leer = (): DiaetStand => ({ handeln: {}, zuordnungGezeigt: [], morgen: null });
  let st = leer();
  const sonntag = new Date('2026-11-29T06:00:00Z');
  for (let i = 0; i < ZOMBIE_MAX; i++) {
    const { aktiv } = zombieAuswahl([f], st, { jetzt: sonntag, morgen: true });
    st = { ...st, handeln: zaehleGezeigt(st, [f], handelnGezeigt(aktiv), sonntag) };
  }
  test('täglich → ruht; montags morgens wieder einzeln; abends nicht', () => {
    expect(zombieAuswahl([f], st, { jetzt: new Date('2026-11-29T18:00:00Z'), morgen: true }).ruhend).toHaveLength(1);
    expect(zombieAuswahl([f], st, { jetzt: new Date('2026-11-30T06:00:00Z'), morgen: true }).aktiv).toHaveLength(1);
    expect(zombieAuswahl([f], st, { jetzt: new Date('2026-11-30T20:00:00Z'), morgen: false }).ruhend).toHaveLength(1);
  });
  test(`nach ${STAFFEL_MONTAG_WOCHEN} Wochen nur noch Wochenzähler – aber nie stumm`, () => {
    const spaet = zombieAuswahl([f], st, { jetzt: new Date('2026-12-28T06:00:00Z'), morgen: true });
    expect(spaet.ruhend).toHaveLength(1);
    expect(spaet.wochen).toBe(STAFFEL_MONTAG_WOCHEN);
    const z = handelnAbschnitt(spaet.aktiv, [], { ruhend: spaet.ruhend.length, ruhendWochen: spaet.wochen });
    expect(z.some((x) => x.startsWith('💤 1 schon 3× gemeldet, ältester seit 4 Wochen →'))).toBe(true);
  });
});
