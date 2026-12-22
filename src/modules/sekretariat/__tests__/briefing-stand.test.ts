/**
 * Briefing aus dem Sekretariat (Owner 22.12.2026): „Jetzt handeln“ = fällige „Für Sie“-Vorgänge; Wartet/Ruhend nur,
 * wenn deren Termin greift. Fälle nach dem Morgenbriefing vom 22.12.2026 (Tesla, it@business, Zisch-Frisch).
 */
import { describe, expect, test } from 'bun:test';
import { briefingAuswahl, type WarteRuheDaten } from '../briefing-stand.js';
import type { ListenZeile } from '../akte.js';

const heute = '2026-12-22';
const jetzt = new Date('2026-12-22T06:00:00Z');

function zeile(p: Partial<ListenZeile> & Pick<ListenZeile, 'kennung' | 'ansicht'>): ListenZeile {
  return {
    kurz: p.kennung, titel: `Titel ${p.kennung}`, objekt: null, mandant: null, status: 'offen', vorschlag: 'd', vorschlagText: '',
    naechsterSchritt: '', kurzfassung: null, frist: null, fristAbgelaufen: null, wartetage: 0, betrag: null, absender: null,
    schritt: null, warten: null, wartegrund: null, fehlt: [], ruhen: null, aktionen: [], anzeige: '', ccWarnung: null,
    erstellt: '2026-12-01T00:00:00Z', delegiert: null, bezuege: [], ...p,
  } as unknown as ListenZeile;
}

describe('briefingAuswahl', () => {
  test('Für Sie mit Frist ≤ 2 Tage oder überfällig → Jetzt handeln, mit Freigabewort nur bei offener Freigabe', () => {
    const z = [
      zeile({ kennung: 'a', ansicht: 'fuer-sie', objekt: 'MG24', frist: '2026-12-04', schritt: { id: 1, art: 'freigabe', status: 'offen' } as any }),
      zeile({ kennung: 'b', ansicht: 'fuer-sie', frist: '2026-12-22', schritt: { id: 2, art: 'freigabe', status: 'pruefen' } as any }),
      zeile({ kennung: 'c', ansicht: 'fuer-sie', frist: '2026-12-24' }),
      zeile({ kennung: 'd', ansicht: 'fuer-sie', frist: '2026-12-25' }),
      zeile({ kennung: 'e', ansicht: 'fuer-sie' }),
    ];
    const st = briefingAuswahl(z, [], heute, jetzt);
    expect(st.punkte.map((p) => p.kennung)).toEqual(['a', 'b', 'c']);
    expect(st.fuerSie).toBe(5);
    expect(st.faellig).toBe(3);
    expect(st.punkte[0]).toMatchObject({ bereich: 'MG24', tage: -18, veraltet: true, freigabe: 'Freigabe Vorgang a' });
    expect(st.punkte[1].freigabe).toBeUndefined();
  });

  test('Wartet: alte Frist zählt nicht, nur der Wartetermin (Zisch-Frisch, it@business)', () => {
    const z = [zeile({ kennung: 'zisch', ansicht: 'wartet', fristAbgelaufen: '2026-12-17' }), zeile({ kennung: 'axis', ansicht: 'wartet', frist: '2026-12-18' })];
    const d: WarteRuheDaten[] = [
      { kennung: 'zisch', fristen: [{ termin: '2026-12-17', was: 'Wiedervorlage: Lastschrift Zisch-Frisch' }], warten: { termin: '2026-12-29', worauf: 'Lastschrift' }, ruhen: null },
      { kennung: 'axis', fristen: [{ termin: '2026-12-18', was: 'Bescheid geben, nur falls …' }], warten: { termin: '2026-12-31', worauf: 'Rückmeldung' }, ruhen: null },
    ];
    expect(briefingAuswahl(z, d, heute, jetzt).punkte).toEqual([]);
  });

  test('Wartet auf Zahlung: erst nach der Nachfrist (Tesla, Termin 22.12., Nachfrist 3 Tage)', () => {
    const z = [zeile({ kennung: 'tesla', ansicht: 'wartet', frist: '2026-12-22' })];
    const d: WarteRuheDaten[] = [{ kennung: 'tesla', fristen: [{ termin: '2026-12-22', was: 'Owner: Rückerstattung eingegangen?' }], warten: { termin: '2026-12-22', art: 'zahlung', nachfristTage: 3, worauf: 'Zahlung Tesla' }, ruhen: null }];
    expect(briefingAuswahl(z, d, heute, jetzt).punkte).toEqual([]);
    const spaeter = briefingAuswahl(z, d, '2026-12-25', new Date('2026-12-25T06:00:00Z')).punkte;
    expect(spaeter).toHaveLength(1);
    expect(spaeter[0]).toMatchObject({ grund: 'wartet-termin', termin: '2026-12-25', tage: 0 });
  });

  test('Wartet ohne Zahlungsart: am Termin', () => {
    const z = [zeile({ kennung: 'w', ansicht: 'wartet' })];
    const d: WarteRuheDaten[] = [{ kennung: 'w', fristen: [], warten: { termin: '2026-12-22', worauf: 'Antwort Vohrer' }, ruhen: null }];
    expect(briefingAuswahl(z, d, heute, jetzt).punkte[0]).toMatchObject({ grund: 'wartet-termin', titel: 'Nicht eingetroffen: Antwort Vohrer' });
  });

  test('Ruhend: Wiedervorlage erreicht; sonst nur eine Frist vor der Wiedervorlage', () => {
    const z = [zeile({ kennung: 'r1', ansicht: 'ruhend' }), zeile({ kennung: 'r2', ansicht: 'ruhend' }), zeile({ kennung: 'r3', ansicht: 'ruhend' })];
    const d: WarteRuheDaten[] = [
      { kennung: 'r1', fristen: [], warten: null, ruhen: { wiedervorlage: '2026-12-21' } },
      { kennung: 'r2', fristen: [{ termin: '2026-12-23', was: 'Einspruch' }, { termin: '2027-02-01', was: 'später' }], warten: null, ruhen: { wiedervorlage: '2027-01-15' } },
      { kennung: 'r3', fristen: [{ termin: '2026-12-23', was: 'nach Wiedervorlage' }], warten: null, ruhen: { wiedervorlage: '2026-12-23' } },
    ];
    const p = briefingAuswahl(z, d, heute, jetzt).punkte;
    expect(p.map((x) => [x.kennung, x.grund])).toEqual([['r1', 'wiedervorlage'], ['r2', 'ruht-aber-frist']]);
    expect(p[1].titel).toBe('ruht, aber Frist 23.12.: Einspruch');
  });

  test('Erledigt, In Arbeit, Kenntnis, Weitere: nie', () => {
    const z = ['erledigt', 'in-arbeit', 'kenntnis', 'weitere'].map((a, i) => zeile({ kennung: `x${i}`, ansicht: a as any, frist: '2026-12-01' }));
    const st = briefingAuswahl(z, [], heute, jetzt);
    expect(st.punkte).toEqual([]);
    expect(st.fuerSie).toBe(0);
  });

  test('neu: in den letzten 24 h angelegt bzw. seit dem Morgen', () => {
    const z = [zeile({ kennung: 'n', ansicht: 'fuer-sie', erstellt: '2026-12-22T01:00:00Z' }), zeile({ kennung: 'o', ansicht: 'fuer-sie', erstellt: '2026-12-20T01:00:00Z' })];
    expect(briefingAuswahl(z, [], heute, jetzt).neu).toBe(1);
    expect(briefingAuswahl(z, [], heute, new Date('2026-12-22T20:00:00Z'), new Date('2026-12-22T06:00:00Z')).neu).toBe(0);
  });
});
