/** Belegdaten beim ersten Lesen (Owner 13.12.2026, Befund Holzmanufaktur R26.0234: KI rechnete 1.876,08 statt 1.875,98 €). */
import { describe, expect, test } from 'bun:test';
import { zugferdAus, betragImText, betragsFormen, rechenpruefung, pdfLesen } from '../belegdaten.js';

const CII = `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:x" xmlns:udt="urn:y">
  <rsm:ExchangedDocument><ram:ID>R26.0234</ram:ID><ram:TypeCode>380</ram:TypeCode>
    <ram:IssueDateTime><udt:DateTimeString format="102">20261111</udt:DateTimeString></ram:IssueDateTime></rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>
    <ram:ApplicableHeaderTradeAgreement><ram:SellerTradeParty><ram:Name>Holzmanufaktur Rottweil GmbH</ram:Name></ram:SellerTradeParty></ram:ApplicableHeaderTradeAgreement>
    <ram:ApplicableHeaderTradeSettlement>
      <ram:SpecifiedTradeSettlementPaymentMeans><ram:PayeePartyCreditorFinancialAccount><ram:IBANID>DE00123456780000012476</ram:IBANID></ram:PayeePartyCreditorFinancialAccount></ram:SpecifiedTradeSettlementPaymentMeans>
      <ram:SpecifiedTradePaymentTerms><ram:DueDateDateTime><udt:DateTimeString format="102">20261211</udt:DateTimeString></ram:DueDateDateTime></ram:SpecifiedTradePaymentTerms>
      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>
        <ram:LineTotalAmount>1576.45</ram:LineTotalAmount><ram:TaxBasisTotalAmount>1576.45</ram:TaxBasisTotalAmount>
        <ram:TaxTotalAmount currencyID="EUR">299.53</ram:TaxTotalAmount><ram:GrandTotalAmount>1875.98</ram:GrandTotalAmount>
        <ram:DuePayableAmount>1875.98</ram:DuePayableAmount>
      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>
    </ram:ApplicableHeaderTradeSettlement>
  </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`;

describe('ZUGFeRD / XRechnung (CII)', () => {
  test('Kerndaten aus der eingebetteten XML', () => {
    expect(zugferdAus(CII)).toEqual({ nummer: 'R26.0234', datum: '2026-11-11', lieferant: 'Holzmanufaktur Rottweil GmbH',
      netto: 1576.45, ust: 299.53, brutto: 1875.98, zahlbetrag: 1875.98, iban: 'DE00123456780000012476', faellig: '2026-12-11' });
  });
  test('keine Rechnungs-XML → null', () => {
    expect(zugferdAus('<x:Irgendwas/>')).toBeNull();
  });
});

describe('Betrag wörtlich im Beleg', () => {
  test('alle üblichen Schreibweisen', () => {
    expect(betragsFormen(1875.98)).toEqual(expect.arrayContaining(['1.875,98', '1875,98', '1,875.98', '1875.98']));
    expect(betragImText(1875.98, 'Gesamtsumme inkl. 19,0 % Mehrwertsteuer EUR 1.875,98')).toBe(true);
    expect(betragImText(531.63, 'Betrag: 531,63€')).toBe(true);
  });
  test('nicht als Teil einer anderen Zahl', () => {
    expect(betragImText(75.98, 'Gesamt 1.875,98')).toBe(false);
    expect(betragImText(1876.08, 'netto 1.576,45 €')).toBe(false);
  });
});

describe('Rechenprüfung', () => {
  const text = (t: string) => ({ lesart: 'text' as const, text: t, eingebettet: null });
  test('berechneter Bruttobetrag (Holzmanufaktur) wird abgelehnt', () => {
    expect(rechenpruefung({ brutto: 1876.08 }, text('Rechnung R26.0234 über netto 1.576,45 €'))).toMatch(/steht nicht im Beleg/);
  });
  test('Netto + USt muss Brutto ergeben', () => {
    expect(rechenpruefung({ brutto: 1876.08, netto: 1576.45, ust: 299.53 }, text('1.876,08'))).toMatch(/ergibt nicht Brutto/);
    expect(rechenpruefung({ brutto: 1875.98, netto: 1576.45, ust: 299.53 }, text('Gesamt 1.875,98 EUR'))).toBeNull();
  });
  test('ZUGFeRD ist maßgeblich', () => {
    const z = { lesart: 'zugferd' as const, text: '', eingebettet: zugferdAus(CII) };
    expect(rechenpruefung({ brutto: 1875.98 }, z)).toBeNull();
    expect(rechenpruefung({ brutto: 1876.08 }, z)).toMatch(/eingebetteten Rechnungsdaten/);
  });
  test('nicht lesbar wird gemeldet, nie gebucht', () => {
    expect(rechenpruefung({ brutto: 1875.98 }, { lesart: 'leer', text: '', eingebettet: null })).toMatch(/nicht lesbar/);
  });
});

describe('pdfLesen', () => {
  test('Text vorhanden: ohne Bildabschrift', async () => {
    let gerufen = 0;
    const d = await pdfLesen(Buffer.from('kein pdf'), () => 'Rechnung Nr. 4711 Gesamtbetrag 1.875,98 EUR, zahlbar bis 11.12.2026', async () => { gerufen++; return { text: '', kostenUsd: 0 }; });
    expect(d.lesart).toBe('text');
    expect(gerufen).toBe(0);
  });
  test('kein Text und keine Seiten: leer, ohne Bildleser ebenso', async () => {
    expect((await pdfLesen(Buffer.from('kein pdf'), () => '', async () => ({ text: 'x', kostenUsd: 0 }))).lesart).toBe('leer');
    expect((await pdfLesen(Buffer.from('kein pdf'), () => '')).lesart).toBe('leer');
  });
});
