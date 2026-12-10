/** Erfundene Beispielzeilen im echten Format von PayPal (Aktivitätenbericht) und Revolut (Kontoauszug). */
export const PP_KOPF = '"Datum","Uhrzeit","Zeitzone","Beschreibung","Währung","Brutto","Entgelt","Netto","Guthaben","Transaktionscode","Absender E-Mail-Adresse","Name","Name der Bank","Bankkonto","Versand- und Bearbeitungsgebühr","Umsatzsteuer","Rechnungsnummer","Zugehöriger Transaktionscode"\n';
const pp = (d: string, b: string, w: string, betrag: string, code: string, name = '', bezug = '') =>
  `"${d}","10:00:00","Europe/Berlin","${b}","${w}","${betrag}","0,00","${betrag}","0,00","${code}","","${name}","","","0,00","0,00","","${bezug}"`;
export const PP_DATEI = '﻿' + PP_KOPF + [
  pp('02.12.2026', 'PayPal Express-Zahlung', 'EUR', '-1.234,56', 'T1', 'Muster Shop GmbH'),
  pp('02.12.2026', 'Bankgutschrift auf PayPal-Konto', 'EUR', '1.234,56', 'T2', '', 'T1'),
  pp('03.12.2026', 'Website-Zahlung', 'CHF', '-100,00', 'T3', 'Hotel Zürich'),
  pp('03.12.2026', 'Allgemeine Währungsumrechnung', 'CHF', '100,00', 'T4', '', 'T3'),
  pp('03.12.2026', 'Allgemeine Währungsumrechnung', 'EUR', '-107,50', 'T5', '', 'T3'),
  pp('03.12.2026', 'Bankgutschrift auf PayPal-Konto', 'EUR', '107,50', 'T6', '', 'T3'),
  pp('05.12.2026', 'Rückzahlung', 'EUR', '19,99', 'T7', 'Muster Shop GmbH'),
].join('\n') + '\n';

const RV_KOPF = 'Art,Produkt,Datum des Beginns,Datum des Abschlusses,Beschreibung,Betrag,Gebühr,Währung,Status,Kontostand\n';
export const RV_DATEI = RV_KOPF + [
  'Kartenbezahlung,Giro,2026-12-01 10:00:00,2026-12-02 08:00:00,Bäckerei,-4.50,0.00,EUR,ABGESCHLOSSEN,95.50',
  'Kartenbezahlung,Giro,2026-12-01 10:00:00,2026-12-02 08:00:00,Bäckerei,-4.50,0.00,EUR,ABGESCHLOSSEN,91.00',
  'Einzahlung,Giro,2026-12-03 09:00:00,2026-12-03 09:00:01,Aufladung von *1234,500.00,0.00,EUR,ABGESCHLOSSEN,591.00',
  'Kartenbezahlung,Giro,2026-12-04 12:00:00,,Tankstelle,-80.00,0.00,EUR,AUSSTEHEND,',
  'Kartenbezahlung,Giro,2026-12-04 13:00:00,2026-12-04 13:00:00,Storno Shop,-20.00,0.00,EUR,STORNIERT,',
  'Geldautomat:,Giro,2026-12-05 12:00:00,2026-12-05 12:00:00,Geldautomat,-100.00,2.00,EUR,ABGESCHLOSSEN,489.00',
].join('\n') + '\n';

