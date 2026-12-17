/** Zahlungsabgleich (Owner 09.12.2026, Befund Heizöl Sambale) — die Fälle des Trockenlaufs als Prüfungen. */
import { describe, expect, test } from 'bun:test';
import { rechnungsNummern, zahlungBleibtOffen, schrittNachBuchungOhneKi, tatsachenVon, erwarteteRichtung, findeZahlung, schrittOhneKi, ersatzOhneKi, unterscheidendeWorte, betraegeAusText, type Merkmale, type Umsatz } from '../zahlungsabgleich.js';

const u = (id: number, datum: string, betrag: number, gegenueber: string, text = '', ibanEnde = ''): Umsatz =>
  ({ id, datum, betrag, gegenueber, text, ibanEnde, konto: 'Mietkonto' });
const m = (betraege: Array<[number, string, string?]>, worte: string[], richtung: 'aus' | 'ein' = 'aus', ibanEnden: string[] = []): Merkmale => ({
  kennung: 'v-1', richtung, worte, ibanEnden,
  betraege: new Map(betraege.map(([b, frueh, spaet]) => [Math.round(b * 100), { frueh, spaet: spaet ?? frueh }])),
});
const HEUTE = '2026-12-09';

describe('findeZahlung', () => {
  test('Sambale: Überweisung 4.860,00 € einen Monat nach der Rechnung', () => {
    const r = findeZahlung(m([[4860, '2026-11-04']], ['sambale']), [u(1, '2026-12-09', -4860, 'Daniela Sambale')], new Set(), HEUTE);
    expect(r?.id).toBe(1);
  });
  test('Gegenüber über IBAN-Ende, wenn der Name fehlt', () => {
    expect(findeZahlung(m([[4860, '2026-11-04']], [], 'aus', ['7549']), [u(1, '2026-12-09', -4860, 'D. S.', '', '7549')], new Set(), HEUTE)?.id).toBe(1);
  });
  test('ohne passendes Gegenüber keine Zuordnung, auch bei gleichem Betrag', () => {
    expect(findeZahlung(m([[4860, '2026-11-04']], ['sambale']), [u(1, '2026-12-09', -4860, 'Hilliger')], new Set(), HEUTE)).toBeNull();
  });
  test('Richtung: erwartete Erstattung nimmt nicht den Kauf (Befund Bogner)', () => {
    const kauf = u(1, '2026-11-30', -11550, 'BOGNER', 'bogner');
    expect(findeZahlung(m([[11550, '2026-11-28']], ['bogner'], 'ein'), [kauf], new Set(), HEUTE)).toBeNull();
    expect(findeZahlung(m([[11550, '2026-11-28']], ['bogner'], 'ein'), [kauf, u(2, '2026-12-08', 11550, 'BOGNER')], new Set(), HEUTE)?.id).toBe(2);
  });
  test('Monatsabo: Abbuchung des Vormonats zählt nicht (Befund Telekom ZZ5)', () => {
    /* Vorgang mit November- und Dezember-Rechnung; Dezember-Lastschrift steht noch aus. */
    const r = findeZahlung(m([[58.83, '2026-11-03', '2026-12-02']], ['telekom']), [u(1, '2026-11-12', -58.83, 'Telekom Deutschland GmbH')], new Set(), HEUTE);
    expect(r).toBeNull();
  });
  test('Monatsabo: der zum jüngsten Beleg nächste Umsatz', () => {
    const r = findeZahlung(m([[50, '2026-10-19', '2026-11-19']], ['starlink']),
      [u(1, '2026-10-21', -50, 'Starlink Internet Services'), u(2, '2026-11-23', -50, 'Starlink Internet Services')], new Set(), HEUTE);
    expect(r?.id).toBe(2);
  });
  test('zwei gleich nahe Umsätze: nicht eindeutig, nichts geschieht', () => {
    const r = findeZahlung(m([[100, '2026-11-20']], ['muster']), [u(1, '2026-11-22', -100, 'Muster'), u(2, '2026-11-25', -100, 'Muster')], new Set(), HEUTE);
    expect(r).toBeNull();
  });
  test('ein Umsatz gehört nur einem Vorgang; künftige Buchungen zählen nur bis 5 Tage Vorlauf (Owner 13.12.2026)', () => {
    const umsaetze = [u(1, '2026-12-09', -4860, 'Daniela Sambale')];
    expect(findeZahlung(m([[4860, '2026-11-04']], ['sambale']), umsaetze, new Set([1]), HEUTE)).toBeNull();
    /* Sonntag überwiesen, Buchungstag Montag: zählt. */
    expect(findeZahlung(m([[4860, '2026-11-04']], ['sambale']), umsaetze, new Set(), '2026-12-08')?.id).toBe(1);
    expect(findeZahlung(m([[4860, '2026-11-04']], ['sambale']), umsaetze, new Set(), '2026-12-04')?.id).toBe(1);
    /* Mehr als 5 Tage in der Zukunft (Dauerauftrag, Terminüberweisung): zählt nicht. */
    expect(findeZahlung(m([[4860, '2026-11-04']], ['sambale']), umsaetze, new Set(), '2026-12-03')).toBeNull();
  });
});

describe('Hilfen', () => {
  test('Richtung aus dem Text', () => {
    expect(erwarteteRichtung('Überweisung an Daniela Sambale veranlassen')).toBe('aus');
    expect(erwarteteRichtung('Erstattung BOGNER-Retoure prüfen')).toBe('ein');
    expect(erwarteteRichtung('N24 Ausgangsrechnung 2026-0039, Zahlungseingang prüfen')).toBe('ein');
    expect(erwarteteRichtung('Guthaben Mieter W2 auszahlen, Erstattung NK')).toBe('aus');
  });
  test('Worte: unterscheidend, ohne Allgemeines und Zahlen', () => {
    expect(unterscheidendeWorte({ kurz: 'S28-Heizoel-Sambale-20261104', titel: 'S28 Heizöl-Lieferung Daniela Sambale November 2026' }, ['x@sambale.de']))
      .toEqual(['sambale', 'daniela']);
    expect(unterscheidendeWorte({ kurz: 'ABC-Starlink-Nov2026', titel: 'abc-raum Starlink Monatsrechnung' }, ['no-reply@starlink.com'])).toEqual(['starlink']);
  });
  test('Beträge aus dem Text', () => {
    expect(betraegeAusText('4.860,00 € brutto (Privatverkauf); 50,00 EUR')).toEqual([4860, 50]);
  });
  test('ohne KI: Zahlsätze entfallen, Zahlung wird genannt', () => {
    const r = schrittOhneKi({
      naechsterSchritt: 'Beleg ablegen; Buchungsvorschlag: S28, Heizöl, 4.860,00 €. Überweisung an Daniela Sambale veranlassen.',
      kurzfassung: 'Beleg buchen: S28, Heizöl Sambale, 4.860,00 € brutto – Überweisung veranlassen.',
    }, { umsatz: 1, datum: '2026-12-09', betrag: -4860, gegenueber: 'Daniela Sambale', konto: 'Mietkonto', gesehen: '' });
    expect(r.naechsterSchritt).not.toMatch(/veranlassen/);
    expect(r.naechsterSchritt).toContain('Zahlung erledigt: Abgang 4.860,00 € am 9.12.2026 (Daniela Sambale), Mietkonto');
    expect(r.kurzfassung).toBe('Beleg buchen: S28, Heizöl Sambale, 4.860,00 € brutto – bezahlt 09.12.');
  });
  test('ohne KI: Teilsätze zum Zahlungseingang entfallen, Eingang heißt „eingegangen“', () => {
    const r = schrittOhneKi({ naechsterSchritt: 'Beleg buchen.', kurzfassung: 'Beleg buchen: N24, Mieterlöse Rietzler, 1.789,00 € brutto, Zahlungseingang 07.12. prüfen' },
      { umsatz: 1, datum: '2026-12-04', betrag: 1789, gegenueber: 'RF Maschinen', konto: 'Geschäftsgiro', gesehen: '' });
    expect(r.kurzfassung).toBe('Beleg buchen: N24, Mieterlöse Rietzler, 1.789,00 € brutto – eingegangen 04.12.');
  });
});

describe('P04: Ersatztext bei KI-Ausfall streicht nichts (KI-first 17.12.2026)', () => {
  test('Zahlungssatz bleibt, Zahlung kommt als zu prüfende Tatsache dazu', () => {
    const r = ersatzOhneKi({
      naechsterSchritt: 'Beleg ablegen; Buchungsvorschlag: S28, Heizöl, 4.860,00 €. Überweisung an Daniela Sambale veranlassen.',
      kurzfassung: 'Beleg buchen: S28, Heizöl Sambale, 4.860,00 € brutto – Überweisung veranlassen.',
    }, { umsatz: 1, datum: '2026-12-09', betrag: -4860, gegenueber: 'Daniela Sambale', konto: 'Mietkonto', gesehen: '' });
    expect(r.naechsterSchritt).toContain('Überweisung an Daniela Sambale veranlassen.');
    expect(r.naechsterSchritt).toContain('Zahlung gesehen: Abgang 4.860,00 € am 9.12.2026 (Daniela Sambale), Mietkonto — prüfen, ob damit erledigt.');
    expect(r.kurzfassung).toContain('Überweisung veranlassen');
    expect(r.kurzfassung).toMatch(/Abgang 09\.12\. gesehen, prüfen$/);
  });
});

describe('Neue Tatsachen (Zahlung, Buchung)', () => {
  test('Tatsachen kennen sich gegenseitig: Zahlung und Buchung zusammen an die KI', () => {
    const t = tatsachenVon({ zahlung: { umsatz: 1, datum: '2026-12-09', betrag: -274.93, gegenueber: 'Markus Börtzler', konto: 'Mietkonto', gesehen: '' },
      buchung: { status: 'gebucht', text: '✓ abgelegt · ✓ gebucht: schornstein, 274,93 €', zeit: '' } });
    expect(t).toEqual(['Zahlung gesehen: Abgang 274,93 € am 9.12.2026 (Markus Börtzler), Mietkonto',
      'Beleg abgelegt und gebucht (Belegautomatik): ✓ abgelegt · ✓ gebucht: schornstein, 274,93 €']);
    expect(tatsachenVon({ buchung: { status: 'offen', text: 'x', zeit: '' } })).toEqual([]);
  });
  test('ohne KI: „Beleg buchen“ wird „Verbucht“ (Befund Maurer MG24)', () => {
    const r = schrittNachBuchungOhneKi({ naechsterSchritt: 'Beleg ablegen und buchen.', kurzfassung: 'Beleg buchen: MG24, Zündpatrone (Maurer), 531,63 € brutto, Zahlungsziel 16.12.2026.' });
    expect(r.kurzfassung).toBe('Verbucht: MG24, Zündpatrone (Maurer), 531,63 € brutto, Zahlungsziel 16.12.2026.');
    expect(r.naechsterSchritt).toContain('Beleg ist abgelegt und gebucht');
  });
});

test('offene Zahlung wird nicht gestrichen, solange kein Umsatz da ist (Befund ista S28)', () => {
  const v = { naechsterSchritt: 'Beleg buchen; Überweisung an ista SE veranlassen.', kurzfassung: 'Beleg buchen: S28, ista 256,53 €, Überweisung an ista SE.' };
  const ki = { naechsterSchritt: 'Kostenart in der NK-Abrechnung prüfen.', kurzfassung: 'S28 ista 256,53 €: verbucht – Kostenart prüfen' };
  expect(zahlungBleibtOffen(v, ['Beleg abgelegt und gebucht (Belegautomatik): …'], ki)?.kurzfassung).toBe('S28 ista 256,53 €: verbucht – Kostenart prüfen – Zahlung offen');
  expect(zahlungBleibtOffen(v, ['Zahlung gesehen: Abgang 256,53 € …'], ki)).toBeNull();
  expect(zahlungBleibtOffen({ naechsterSchritt: 'Beleg buchen.', kurzfassung: '' }, [], ki)).toBeNull();
});

describe('Merkmale aus dem Zahlungsplan (Owner 13.12.2026)', () => {
  const { planMerkmale } = require('../zahlungsabgleich.js');
  const plan = (x: any) => ({ hash: 'h', art: 'ueberweisen', betrag: 256.53, empfaenger: 'ista SE', faellig: '2026-12-09', konto: null, zweck: null, sicher: true, gelesen: '', quelle: 'ki', ...x });
  test('sicherer Plan: Empfänger ab 4 Zeichen als Suchwort, belegter Betrag', () => {
    expect(planMerkmale({ zahlungsplan: plan({}), erstellt: '2026-11-11T12:00:00Z' })).toEqual({ worte: ['ista'], betrag: 256.53, datum: '2026-11-11' });
    expect(planMerkmale({ zahlungsplan: plan({ empfaenger: 'Julia Herr / Miguel Angel Santarcieri', betrag: 499.41 }), erstellt: '2026-11-30T11:00:00Z' }).worte)
      .toEqual(['julia', 'miguel', 'angel', 'santarcieri']);
  });
  test('unsicher, Erstattung oder ohne Plan: nichts', () => {
    expect(planMerkmale({ zahlungsplan: plan({ sicher: false }), erstellt: '2026-11-11' })).toEqual({ worte: [], betrag: null, datum: '2026-11-11' });
    expect(planMerkmale({ zahlungsplan: plan({ art: 'erstattung' }), erstellt: '2026-11-11' }).betrag).toBeNull();
    expect(planMerkmale({ erstellt: '2026-11-11' }).worte).toEqual([]);
  });
  test('mit Plan-Merkmalen findet findeZahlung die Sonntagsüberweisung (Buchungstag Montag)', () => {
    const pm = planMerkmale({ zahlungsplan: plan({}), erstellt: '2026-11-11T12:00:00Z' });
    const mm = m([[256.53, pm.datum]], pm.worte);
    expect(findeZahlung(mm, [u(9, '2026-12-14', -256.53, 'ista SE', 'Rechnungsnummer 046725651')], new Set(), '2026-12-13')?.id).toBe(9);
  });
});

describe('Rechnungsnummer im Verwendungszweck (Owner 13.12.2026, Holzmanufaktur R26.0234)', () => {
  const mn = (betrag: number | null, nummern: string[]): Merkmale =>
    ({ ...m(betrag == null ? [] : [[betrag, '2026-11-11']], ['holzmanufaktur']), nummern });
  test('Nummern aus Buchung, Schritt und Zahlungsplan; Daten und Wortteile zählen nicht', () => {
    const n = rechnungsNummern({
      naechsterSchritt: 'Ihre 2026-11-11 Rechnung vom 11.11.2026 prüfen, RE 26115980 offen',
      buchung: { text: '✓ gebucht: instandhaltung, 1876,08 €, Rechnung R26.0234 · prüfen' },
      zahlungsplan: { zweck: '0001-ARV-2026-173291' },
    });
    expect(n.sort()).toEqual(['0001arv2026173291', '26115980', 'r260234'].sort());
  });
  test('10 Cent Abweichung: Zahlung mit „ReNr R26.0234“ wird gefunden', () => {
    const z = u(13043, '2026-12-14', -1875.98, 'HOLZMANUFAKTUR ROTTWEIL GMBH', 'ReNr R26.0234DATUM 13.12.2026, 17.06 UHR');
    expect(findeZahlung(mn(1876.08, ['r260234']), [z], new Set(), '2026-12-13')?.id).toBe(13043);
  });
  test('Nummer passt, Betrag weicht mehr als 2 % ab: keine Zuordnung über die Nummer', () => {
    const z = u(1, '2026-12-14', -900, 'HOLZMANUFAKTUR', 'ReNr R26.0234');
    expect(findeZahlung(mn(1876.08, ['r260234']), [z], new Set(), '2026-12-13')).toBeNull();
  });
  test('zwei Umsätze mit derselben Nummer: keine Zuordnung', () => {
    const a = u(1, '2026-12-01', -1875.98, 'HOLZ', 'R26.0234');
    const b = u(2, '2026-12-05', -1875.98, 'HOLZ', 'R26.0234 Teil 2');
    expect(findeZahlung(mn(null, ['r260234']), [a, b], new Set(), '2026-12-13')).toBeNull();
  });
  test('Eingang statt Abgang zählt nicht', () => {
    expect(findeZahlung(mn(1875.98, ['r260234']), [u(1, '2026-12-14', 1875.98, 'HOLZ', 'R26.0234')], new Set(), '2026-12-13')).toBeNull();
  });
});

describe('Beinahe-Treffer (Owner 13.12.2026, Baustein 3)', () => {
  test('Holzmanufaktur: Name, Datum, Nummer passen, Betrag 0,10 € daneben → Vorschlag statt Zuordnung', async () => {
    const { beinaheTreffer } = await import('../zahlungsabgleich.js');
    const mm = { ...m([[1876.08, '2026-11-11']], ['holzmanufaktur']), nummern: ['r260234'] };
    const umsatz = u(7, '2026-12-01', -1875.98, 'Holzmanufaktur Rottweil GmbH', 'R26.0234');
    expect(findeZahlung(mm, [umsatz], new Set(), HEUTE)?.id).toBe(7);           // über die Nummer schon sicher
    const ohneNr = { ...mm, nummern: [] };
    const b = beinaheTreffer(ohneNr, [u(8, '2026-12-01', -1870, 'Holzmanufaktur Rottweil GmbH')], new Set(), HEUTE);
    expect(b?.u.id).toBe(8);
    expect(b?.merkmale).toEqual(['Name', 'Betrag (fast)', 'Datum']);
  });
  test('nur zwei Merkmale, abgelehnt oder zwei Kandidaten: kein Vorschlag', async () => {
    const { beinaheTreffer } = await import('../zahlungsabgleich.js');
    const mm = m([[500, '2026-11-20']], ['musterfirma']);
    expect(beinaheTreffer(mm, [u(1, '2026-11-25', -500, 'Anderer')], new Set(), HEUTE)).toBeNull();            // Betrag + Datum
    expect(beinaheTreffer(mm, [u(1, '2026-11-25', -490, 'Musterfirma')], new Set(), HEUTE, new Set([1]))).toBeNull();  // abgelehnt
    expect(beinaheTreffer(mm, [u(1, '2026-11-25', -490, 'Musterfirma'), u(2, '2026-11-26', -495, 'Musterfirma')], new Set(), HEUTE)).toBeNull();
    expect(beinaheTreffer(mm, [u(1, '2026-11-25', -700, 'Musterfirma')], new Set(), HEUTE)).toBeNull();             // > 10 % daneben
    const hotel = m([[1251, '2026-11-10']], ['hotel', 'tuttlingen']);                                          // Live-Befund Fairmont
    expect(beinaheTreffer(hotel, [u(1, '2026-11-17', -1269.29, 'Fairmont Hotels')], new Set(), HEUTE)).toBeNull();
  });
});
