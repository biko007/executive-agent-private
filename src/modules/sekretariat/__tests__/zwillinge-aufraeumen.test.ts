/** Zwillingsbereinigung und Nummern-Nachtrag (Owner 25.12.2026, sekretariat-zwillinge-zusammenfuehren-ursache). */
import { describe, expect, test } from 'bun:test';
import { vervollstaendige } from '../../../../scripts/nummern-nachtragen.ts';
import { leseEntscheidung, schritte, darfStatus } from '../../../../scripts/zwillinge-aufraeumen.ts';

describe('gekürzte Nummer aus dem Original', () => {
  test('IBAN in Vierergruppen über die Gruppengrenze', () => {
    expect(vervollstaendige('IBAN DE97…9268 (NK-Konto)', 'Konto IBAN DE97 6435 0070 0021 4292 68, Zweck')?.neu).toBe('DE97643500700021429268');
  });
  test('Zählpunkt mit Buchstaben am Ende', () => {
    expect(vervollstaendige('Zählpunkt DE00…S003', 'Zählpunkt DE0072147853200000000000000S003 Erzeugung')?.neu).toBe('DE0072147853200000000000000S003');
  });
  test('mehrdeutig oder im Original ebenso gekürzt → nichts', () => {
    expect(vervollstaendige('Konto …2240', 'Konto …2240 Filiale 950')).toBeNull();
    expect(vervollstaendige('IBAN DE14…2240', 'DE14 1111 2222 3333 4444 2240 und DE14 9999 8888 7777 6666 2240')).toBeNull();
  });
});

describe('Entscheidung des Modells', () => {
  const ev = { 'm-1': 'v-a', 'm-2': 'v-b' };
  test('nur Kennungen der Einheit; ungültiges Ziel → verworfen', () => {
    expect(leseEntscheidung('{"befund":"zwilling","ziel":"v-x","zusammenfuehren":["v-a"],"grund":"g"}', ['v-a', 'v-b'], ev)).toBeNull();
    const e = leseEntscheidung('```json\n{"befund":"zwilling","ziel":"v-a","zusammenfuehren":["v-b","v-fremd"],"umhaengen":[{"element":"m-9","nach":"v-a"}],"grund":"g"}\n```', ['v-a', 'v-b'], ev)!;
    expect(e.zusammenfuehren).toEqual(['v-b']);
    expect(e.umhaengen).toEqual([]);
  });
  test('element_falsch ohne gültige Umhängung → verworfen', () => {
    expect(leseEntscheidung('{"befund":"element_falsch","umhaengen":[{"element":"m-1","nach":"v-a"}],"grund":"g"}', ['v-a', 'v-b'], ev)).toBeNull();
    expect(leseEntscheidung('{"befund":"element_falsch","umhaengen":[{"element":"m-1","nach":"v-b"}],"grund":"g"}', ['v-a', 'v-b'], ev)?.umhaengen).toEqual([{ element: 'm-1', nach: 'v-b' }]);
  });
});

describe('Schritte aus dem Plan', () => {
  const v = new Map<string, any>([
    ['v-a', { kennung: 'v-a', objekt: 'MG24' }], ['v-b', { kennung: 'v-b', objekt: 'MG24' }], ['v-c', { kennung: 'v-c', objekt: 'MG24' }],
    ['v-f', { kennung: 'v-f', objekt: null, mandant: 'familie' }], ['v-n', { kennung: 'v-n', objekt: 'N24' }],
  ]);
  const p = (id: string, e: any) => ({ id, entscheidung: { grund: 'g', ...e } });
  test('Ketten werden aufgelöst, Mandant- und Objektgrenze halten', () => {
    const r = schritte([
      p('1', { befund: 'zwilling', ziel: 'v-b', zusammenfuehren: ['v-a'] }),
      p('2', { befund: 'zwilling', ziel: 'v-c', zusammenfuehren: ['v-b'] }),
      p('3', { befund: 'zwilling', ziel: 'v-a', zusammenfuehren: ['v-f'] }),
      p('4', { befund: 'zwilling', ziel: 'v-a', zusammenfuehren: ['v-n'] }),
    ], v, () => true);
    expect(r.zusammenfuehren.map((z) => `${z.quelle}>${z.ziel}`)).toEqual(['v-a>v-c', 'v-b>v-c']);
    expect(r.abgelehnt.map((a) => a.id)).toEqual(['3', '4']);
  });
  test('querverweis, verschieden und unklar ändern nichts; Freigabe filtert', () => {
    const r = schritte([p('1', { befund: 'unklar', frage: 'f' }), p('2', { befund: 'zwilling', ziel: 'v-b', zusammenfuehren: ['v-a'] })], v, (id) => id !== '2');
    expect(r.zusammenfuehren).toEqual([]);
  });
  test('Zielstatus: erledigt bleibt, außer eine zusammengeführte Seite war offen; ruhend nie auf offen', () => {
    expect(darfStatus('erledigt', 'offen', ['erledigt'])).toBe(false);
    expect(darfStatus('erledigt', 'offen', ['offen'])).toBe(true);
    expect(darfStatus('offen', 'erledigt', ['erledigt'])).toBe(true);
    expect(darfStatus('ruhend', 'offen', ['offen'])).toBe(false);
  });
});

import { sollNachziehen } from '../../../../scripts/zwillinge-aufraeumen.ts';
describe('Regressions-Soll nach der Bereinigung', () => {
  const v = new Map<string, any>([
    ['v-a', { kennung: 'v-a', elemente: [], zusammengefuehrtIn: 'v-b' }], ['v-b', { kennung: 'v-b', elemente: ['m-1', 'm-2'] }],
    ['v-c', { kennung: 'v-c', elemente: ['m-3'] }],
  ]);
  const el: any = { 'm-1': { kennung: 'm-1', vorgang: 'v-b', datum: '2026-11-01' }, 'm-2': { kennung: 'm-2', vorgang: 'v-b', datum: '2026-11-05' }, 'm-3': { kennung: 'm-3', vorgang: 'v-c', datum: '2026-11-02' } };
  test('zusammengeführt → Ziel; erste Mail nur, wenn das Element das früheste ist; umgehängt → neuer Vorgang', () => {
    const { faelle, geaendert } = sollNachziehen([
      { kennung: 'm-2', soll: { vorgang: 'v-a', objekt: null, ersteMail: true } },
      { kennung: 'm-1', soll: { vorgang: 'v-a', objekt: null, ersteMail: true } },
      { kennung: 'm-3', soll: { vorgang: 'v-b', objekt: null, ersteMail: false } },
      { kennung: 'm-9', soll: { vorgang: 'v-x', objekt: null, ersteMail: false } },
    ], v, el, new Set(['m-3']));
    expect(faelle.map((f) => `${f.soll.vorgang}/${f.soll.ersteMail}`)).toEqual(['v-b/false', 'v-b/true', 'v-c/false', 'v-x/false']);
    expect(geaendert).toHaveLength(3);
  });
});
