/**
 * Liquidität aus der Bank (Owner 15.12.2026: „Ja, Behebung bauen, alle vier Punkte“): wiederkehrende Abbuchungen,
 * Kartenabrechnungen, Fälligkeit aus der Frist, Familie ausgeschlossen. Muster aus den Bankumsätzen 08–12/2026.
 */
import { describe, expect, test } from 'bun:test';
import { bildeListe, gleicherEmpfaenger, istFamilie, kartenabrechnungen, naechsterKartentag, planHash, wiederkehrendeAbbuchungen, type Abgang } from '../zahlungslauf.js';
import { familieOhneMandant } from '../aktenpruefung.js';

const HEUTE = '2026-12-15';
const ab = (ende: string, gegenueber: string, betrag: number, datum: string, code = 'FOLGELASTSCHRIFT', referenz = 'Rechnung'): Abgang =>
  ({ ende, gegenueber, betrag, datum, referenz, code, ibanGegen: '' });

describe('wiederkehrendeAbbuchungen', () => {
  test('SWT-Abschläge …9268: viele Lastschriften am selben Tag = eine Zahlung; die Online-Überweisung am 14.12. stört nicht', () => {
    const l: Abgang[] = [];
    for (const d of ['2026-09-15', '2026-10-15', '2026-11-16']) for (let i = 0; i < 17; i++) l.push(ab('9268', 'Stadtwerke Tuttlingen GmbH', -1631 / 17, d));
    l.push(ab('9268', 'Stadtwerke Tuttlingen GmbH', -302.81, '2026-12-14', 'ONLINE-UEBERWEISUNG'));
    const z = wiederkehrendeAbbuchungen(l, HEUTE);
    expect(z).toHaveLength(1);
    expect(z[0]).toMatchObject({ konto: '9268', betrag: 1631, faellig: '2026-12-16', art: 'lastschrift', ausBank: 'wiederkehrend' });
    expect(z[0].zweck).toContain('17 Lastschriften');
  });
  test('Dauerauftrag Gehalt (KSK „EINZELUEBERWEISUNG“) am Monatsersten → 01.01.', () => {
    const l = ['2026-09-01', '2026-10-01', '2026-11-02', '2026-12-01'].map((d) => ab('4305', 'DorisHilsenbeck', -603, d, 'EINZELUEBERWEISUNG'));
    expect(wiederkehrendeAbbuchungen(l, HEUTE)[0]).toMatchObject({ faellig: '2027-01-01', betrag: 603 });
  });
  test('Einkäufe (viele Tage je Monat), Kartenzahlung, Kartenabrechnung, Umbuchung an sich selbst, eigene IBAN, nur 2 Monate → nichts', () => {
    const milkau = ['2026-09-02', '2026-09-09', '2026-09-20', '2026-10-03', '2026-10-12', '2026-10-25', '2026-11-04', '2026-11-15', '2026-11-28']
      .map((d) => ab('0028', 'Milkau Frischemaerkte KG', -50, d, ''));
    const karte = ['2026-09-10', '2026-10-10', '2026-11-10'].map((d) => ab('0028', 'Tankstelle', -60, d, '', 'Tankstelle/10.11.2026 um 16:24:26 Uhr ECTL'));
    const abr = ['2026-09-01', '2026-10-01', '2026-11-02'].map((d) => ab('0001', 'Volksbank', -900, d, '', 'VISA Abrechnung EREF: KKV64390130003484012500'));
    const selbst = ['2026-09-14', '2026-10-14', '2026-11-14'].map((d) => ab('0001', 'Jürgen Bickel', -5000, d, ''));
    const eigen = ['2026-09-05', '2026-10-05', '2026-11-05'].map((d) => ({ ...ab('4305', 'La Perla GmbH', -100, d, ''), ibanGegen: 'DE00EIGEN' }));
    const zwei = ['2026-10-20', '2026-11-20'].map((d) => ab('9268', 'Neu GmbH', -10, d));
    expect(wiederkehrendeAbbuchungen([...milkau, ...karte, ...abr, ...selbst, ...eigen, ...zwei], HEUTE, new Set(['DE00EIGEN']))).toEqual([]);
  });
  test('Tag schwankt mehr als 6 Tage → kein festes Muster', () => {
    const l = ['2026-09-03', '2026-10-12', '2026-11-20'].map((d) => ab('0028', 'Unregelmäßig AG', -40, d));
    expect(wiederkehrendeAbbuchungen(l, HEUTE)).toEqual([]);
  });
});

describe('Kartenabrechnungen', () => {
  test('nächster Abrechnungstag: erster Bankarbeitstag (01.01. frei, Wochenende frei)', () => {
    expect(naechsterKartentag('2026-12-15')).toBe('2027-01-04');
    expect(naechsterKartentag('2026-10-15')).toBe('2026-11-02');
    expect(naechsterKartentag('2026-11-30')).toBe('2026-12-01');
  });
  test('Kartensaldo als Abbuchung auf dem Belastungskonto; Guthaben/ohne Saldo → nichts', () => {
    const z = kartenabrechnungen([
      { karte: 'Visa …6047', belastung: '0001', name: 'VOBA · JB · Visa · 6047', saldo: -8667.87, stand: '2026-12-14' },
      { karte: 'Visa …6411', belastung: '0028', name: null, saldo: 12, stand: null },
      { karte: 'Mastercard …7303', belastung: '0001', name: null, saldo: null, stand: null },
    ], HEUTE);
    expect(z).toHaveLength(1);
    expect(z[0]).toMatchObject({ konto: '0001', betrag: 8667.87, faellig: '2027-01-04', art: 'karte', ausBank: 'karte' });
    expect(z[0].zweck).toContain('Stand 14.12.2026');
  });
});

const v = (kennung: string, extra: Record<string, unknown>): any => {
  const x: any = { kennung, kurz: `K-${kennung}`, titel: kennung, objekt: 'privat', status: 'offen', naechsterSchritt: 'x', kurzfassung: null, frist: null, ...extra };
  x.zahlungsplan = { hash: planHash(x), art: 'lastschrift', betrag: 85.45, empfaenger: 'Zisch-Frisch', faellig: null, konto: '9268', zweck: null,
    sicher: true, gelesen: '2026-12-15T00:00:00Z', quelle: 'ki', ...(extra.plan as object ?? {}) };
  return x;
};

describe('bildeListe mit Bank, Frist und Familie', () => {
  test('Fälligkeit aus der Frist, wenn der Plan keine nennt (gekennzeichnet)', () => {
    const l = bildeListe([v('a', { frist: '2026-12-20' })], HEUTE);
    expect(l.abbuchung[0]).toMatchObject({ faellig: '2026-12-20', faelligAusFrist: true });
    const mitPlan = bildeListe([v('b', { frist: '2026-12-20', plan: { faellig: '2026-12-17' } })], HEUTE);
    expect(mitPlan.abbuchung[0].faellig).toBe('2026-12-17');
    expect(mitPlan.abbuchung[0].faelligAusFrist).toBeUndefined();
  });
  test('Familie fällt heraus: Mandant familie oder Kurzname „Fam-…“ ohne Mandant', () => {
    const l = bildeListe([v('c', { mandant: 'familie' }), v('d', { kurz: 'Fam-Waltraud-Rundfunkbeitrag', objekt: null }), v('e', {})], HEUTE);
    expect(l.abbuchung.map((z) => z.vorgang)).toEqual(['e']);
    expect(istFamilie({ kurz: 'Familie-Portal-NetComBW' } as any)).toBe(true);
    expect(istFamilie({ kurz: 'Privat-Fahrrad' } as any)).toBe(false);
  });
  test('Bankzeile ohne Doppel zum Vorgang; zählt in die Kontosumme', () => {
    const bank = wiederkehrendeAbbuchungen([
      ...['2026-09-19', '2026-10-19', '2026-11-19'].map((d) => ab('9268', 'Zisch Frisch Getränke E. Rübelmann', -78, d)),
      ...['2026-09-26', '2026-10-26', '2026-11-26'].map((d) => ab('9268', 'AOK Baden-Wuerttemberg', -1700, d)),
    ], HEUTE);
    const l = bildeListe([v('f', {})], HEUTE, [{ ende: '9268', name: 'Mietkonto', saldo: 1000, stand: HEUTE }], [], {}, bank);
    expect(l.wiederkehrend.map((z) => z.empfaenger)).toEqual(['AOK Baden-Wuerttemberg']);
    expect(l.konten[0]).toMatchObject({ konto: '…9268', summe: 1785.45, reicht: false });
  });
  test('gleicherEmpfaenger: erstes Wort bzw. SWT; „Stadt Tuttlingen“ ≠ „Stadtwerke Tuttlingen“', () => {
    expect(gleicherEmpfaenger('SWT', 'Stadtwerke Tuttlingen GmbH')).toBe(true);
    expect(gleicherEmpfaenger('Zisch-Frisch', 'Zisch Frisch Getränke')).toBe(true);
    expect(gleicherEmpfaenger('Stadt Tuttlingen Forstamt', 'Stadtwerke Tuttlingen GmbH')).toBe(false);
    expect(gleicherEmpfaenger(null, 'AOK')).toBe(false);
  });
});

describe('Aktenprüfung: Familien-Vorgang ohne Mandant', () => {
  test('meldet Fam-… ohne Mandant, nicht mit Mandant familie, nicht ohne Vorsilbe', () => {
    expect(familieOhneMandant({ kennung: 'v-1', kurz: 'Fam-Waltraud-Rundfunkbeitrag', titel: 't' } as any)?.regel).toBe('familie');
    expect(familieOhneMandant({ kennung: 'v-2', kurz: 'Fam-X', mandant: 'familie', titel: 't' } as any)).toBeNull();
    expect(familieOhneMandant({ kennung: 'v-3', kurz: 'Privat-X', titel: 't' } as any)).toBeNull();
  });
});
