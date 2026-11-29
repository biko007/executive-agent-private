/** Bereich Familie — Monatsübersicht, Auffälligkeiten, Briefingzeilen (rein, ohne DB). */
import { describe, test, expect } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { monatsuebersicht, familieMonatszeilen, vormonat, speichereFamilienAbruf, ladeUmsaetze, type FamilieDaten, type FamUmsatz } from '../index.js';

const daten: FamilieDaten = {
  schema: 'familie-v1', stand: '2026-11-29', regel: 'getrennt',
  personen: [
    { id: 'klaus', name: 'Klaus Bickel', rolle: 'Vater', status: 'verstorben' },
    { id: 'claudia', name: 'Claudia Link', rolle: 'Familie', status: 'aktiv' },
  ],
  konten: [
    { kennung: 'vb-6009', person: 'klaus', art: 'giro', bezeichnung: 'Giro', endziffern: '6009', quelle: 'fints', bankAccountId: 126, saldo: 4000, saldoDatum: '2026-11-29' },
    { kennung: 'depot', person: 'klaus', art: 'depot', bezeichnung: 'Depot', endziffern: '6742', quelle: 'manuell', saldo: 42474.61, saldoDatum: '2026-11-29' },
    { kennung: 'karte', person: 'claudia', art: 'kreditkarte', bezeichnung: 'Karte', endziffern: '2557', quelle: 'jb-konto', bankAccountId: 137, saldo: -705.74, saldoDatum: '2026-11-29' },
  ],
};
const u = (datum: string, betrag: number, zweck = '', gegenpartei = ''): FamUmsatz => ({ id: `${datum}${betrag}`, datum, betrag, zweck, gegenpartei });

describe('Monatsübersicht Familie', () => {
  const quellen: Record<string, FamUmsatz[]> = {
    'vb-6009': [u('2026-10-15', -2318.70, 'Rentenrückforderung DRV'), u('2026-10-28', 727.17), u('2026-10-20', -1750, '', 'Gasthof'), u('2026-11-01', -50)],
    karte: [u('2026-10-05', -1500), u('2026-10-12', -807.92), u('2026-10-20', 415)],
  };
  const r = monatsuebersicht(daten, '2026-10', (k) => ({ saldo: k.kennung === 'vb-6009' ? 4418.07 : null, saldoDatum: null, umsaetze: quellen[k.kennung] ?? [] }));
  test('Saldo je Person ohne die Karte, die der Owner zahlt; Veränderung nur aus dem Monat', () => {
    const klaus = r.find((p) => p.person.id === 'klaus')!;
    expect(klaus.saldo).toBeCloseTo(4418.07 + 42474.61, 2);
    expect(klaus.veraenderung).toBeCloseTo(-2318.70 + 727.17 - 1750, 2);
    expect(r.find((p) => p.person.id === 'claudia')!.saldo).toBe(0);
  });
  test('Rückbuchung, hohe Abbuchung, Kreditkarte über 2.000 €', () => {
    const klaus = r.find((p) => p.person.id === 'klaus')!;
    expect(klaus.auffaellig.join(' ')).toContain('Rückbuchung');
    expect(klaus.auffaellig.join(' ')).toContain('hohe Abbuchung');
    expect(r.find((p) => p.person.id === 'claudia')!.auffaellig.join(' ')).toContain('Kreditkarte');
  });
  test('Briefingzeilen nur am Monatsersten, eine Zeile je Person', () => {
    expect(familieMonatszeilen('2026-11-15', r)).toEqual([]);
    const z = familieMonatszeilen('2026-11-01', r);
    expect(z[0]).toBe('👪 Familie Okt. 2026');
    expect(z).toHaveLength(3);
    expect(z.join('\n')).not.toMatch(/DE\d{2}/);
    expect(vormonat('2027-01-01')).toBe('2026-12');
  });
});

describe('Familienablage', () => {
  test('Abruf wird über die Bank-ID entdoppelt, Saldo gesetzt', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'famu-'));
    const t = { bank_transaction_id: 'a', booking_date: '2026-11-03', amount: -1360, counterparty_name: 'La Perla', reference: 'Miete' };
    expect(speichereFamilienAbruf('vb-6009', { balance: 10, transactions: [t, t] }, '2026-11-29T18:00:00Z', dir)).toBe(1);
    expect(speichereFamilienAbruf('vb-6009', { balance: 12, transactions: [t] }, '2026-11-29T19:00:00Z', dir)).toBe(0);
    const d = ladeUmsaetze('vb-6009', dir);
    expect(d.umsaetze).toHaveLength(1);
    expect(d.saldo).toBe(12);
  });
});
