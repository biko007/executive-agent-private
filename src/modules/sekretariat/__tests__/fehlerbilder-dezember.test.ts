/**
 * Umbauplan Stufe 0 (Owner-Freigabe 14.12.2026 „go Umbauplan Stufe 0–2“): die elf Fehlerbilder aus dem Betrieb
 * 04.–14.12.2026 (Ist-Dokument „Vorgangsverwaltung bikosoc – Logik Ist“, Abschnitt „Beobachtete Fehlerbilder“)
 * als Messlatte. Jeder Fall prüft das gewünschte Verhalten an der Stelle, die es heute entscheidet.
 *
 * Grün = behoben und gegen Rückfall gesichert (Fall 6 seit 14.12.2026 11:50, Owner-Entscheidung Kartenausgleich). `test.todo` = noch offen; die Stufe steht im Namen. Offene Fälle
 * werden NICHT als grün ausgegeben (C8) — sie sind die Arbeitsliste der folgenden Stufen.
 *
 * Grenze ehrlich benannt: „Ende zu Ende“ heißt hier von der Tatsache (Post, Umsatz, Datei, Owner-Klick) bis zu
 * Status bzw. Einordnung, ohne KI-Bewertung — die KI ist nicht deterministisch und hat ihr eigenes Gate
 * (regression-gate.test.ts). Die Dashboard-Seite von Fall 1 prüft executive-dashboard
 * `test/sekretariat-wartet-knopf.test.mjs`.
 */
import { describe, expect, test } from 'bun:test';
import { pruefeUebergang } from '../uebergaenge.js';
import { wartenBedingung, lastschriftWarten } from '../warten.js';
import { ruhenBedingung } from '../ruhen.js';
import { schlussGrund } from '../schlussregel.js';
import { einordnen } from '../bewegungen.js';
import { eigenesArtefakt } from '../eigene-artefakte.js';
import { findeEigeneAblage } from '../../doc-register/eigene-ablage.js';
import { checkDbUrl } from '../../../core/db-guard.js';
import { merkmaleVon, findeZahlung, beinaheTreffer } from '../zahlungsabgleich.js';
import { kontoMandant } from '../sperren.js';

const ZEIT = '2026-12-14T10:00:00.000Z';
const leer = () => ({ vorgang: new Set<number>(), gebucht: new Set<number>(), miete: new Set<number>(), markiert: new Set<number>(), eigeneIbans: new Set<string>() });

describe('Fehlerbilder Dezember 2026', () => {
  test('1 (14.12.) Knopf „Wartet…“ setzt den Status: worauf + Termin ergeben einen erlaubten Wechsel offen → wartet', () => {
    const w = wartenBedingung('Lastschrift Zisch-Frisch 100,70 €', '2026-12-17', ZEIT, 'owner');
    expect(w.termin).toBe('2026-12-17');
    expect(pruefeUebergang({ von: 'offen', nach: 'wartet', akteur: 'owner', v: { warten: w } as any }).erlaubt).toBe(true);
  });

  test('2 (14.12.) Wiedervorlage + Kommentar sind kein Statuswechsel — Warten geht nur mit Termin und hat damit einen Ausgang', () => {
    /* Bedienung, kein Codefehler: Wiedervorlage = Frist (Handbuch 4.2a). Gesichert wird, dass „wartet“ ohne Termin auffällt. */
    expect(pruefeUebergang({ von: 'offen', nach: 'wartet', akteur: 'owner', v: {} }).verstoesse).toContain('wartet ohne Termin (kein Ausgang)');
  });

  test('3 (14.12.) Rechnung vor angekündigter Lastschrift: wartet bis zur Abbuchung statt Freigabe mit „Pflichtdaten fehlen“', () => {
    const w = lastschriftWarten({ status: 'offen', naechsterSchritt: 'Beleg buchen',
      zahlungsplan: { art: 'lastschrift', faellig: '2026-12-17', hash: 'h1', empfaenger: 'Zisch-Frisch', betrag: 100.7 } as any }, ZEIT);
    expect(w?.art).toBe('lastschrift');
    expect(w?.termin).toBe('2026-12-17');
  });

  test('4 (14.12.) Zahlungsvorschlag nur vom Mandanten des Vorgangs: kein Milkau-Umsatz, kein Mietkonto für Zisch-Frisch privat (Stufe 6)', () => {
    const objekte = new Map([['mg24', 'personal']]);
    const v: any = { kennung: 'v-1e1a727f', kurz: 'Privat-Getraenkerechnung-ZischFrisch', titel: 'Getränkerechnung Zisch Frisch', objekt: 'privat',
      naechsterSchritt: 'Lastschrift abwarten.', erstellt: '2026-12-01T00:00:00Z' };
    const m = merkmaleVon(v, [{ vorgang: v.kennung, datum: '2026-12-01', von: 'Zisch Frisch', betraege: [{ betrag: 100.7 }] }], objekte);
    const umsatz = (id: number, betrag: number, gegenueber: string, inhaber: string, konto: string, kontoId: number) =>
      ({ id, datum: '2026-12-11', betrag, gegenueber, ibanEnde: '', text: 'Lastschrift', konto, kontoId, mandant: kontoMandant(inhaber, kontoId) });
    const miet = umsatz(1, -100.7, 'Zisch Frisch Getränke', 'Jürgen Bickel', 'KSK · JB · Miete & Privat · 9268', 7);
    const milkau = umsatz(2, -143.42, 'Milkau Frischemaerkte KG', 'Jürgen Bickel', 'VOBA · JB · Operativ Privat · 0028', 107);
    expect(findeZahlung(m, [miet, milkau], new Set(), '2026-12-14')).toBeNull();
    expect(beinaheTreffer(m, [miet, milkau], new Set(), '2026-12-14')).toBeNull();
  });

  test('5 (13.12.) Holzmanufaktur: 1.876,08 gebucht, 1.875,98 gezahlt — 10 Cent halten den Vorgang nicht offen', () => {
    const v: any = {
      status: 'offen', titel: 'MG24 Wartung historische Türen und Fenster', kurz: 'MG24-Wartung-TuerenFenster',
      naechsterSchritt: 'Kostenart prüfen.',
      zahlung: { umsatz: 13043, datum: '2026-12-14', betrag: -1875.98, gegenueber: 'HOLZMANUFAKTUR', konto: 'Mietkonto', gesehen: '2026-12-13T17:49:00Z' },
      buchung: { status: 'gebucht', text: '…', zeit: '2026-12-09', buchungId: 135, betrag: 1876.08, kostenart: 'instandhaltung' },
    };
    expect(schlussGrund(v)).not.toBeNull();
  });

  test('6 (11.12.) Kartenausgleich Visa …6047/MC …7303 von …0001 und Visa …6411 von …0028 ist keine offene Bewegung (Owner 14.12.2026 11:50)', () => {
    const bank = { id: 2, datum: '2026-12-01', betrag: -5892.6, konto: 'Volksbank …0001', gegenueber: 'Volksbank Schwarzwald-Donau- Neckar eG',
      zweck: 'VISA Abrechnung EREF: KKV64390130003484012500 MREF: DZ0141003484012520170224 CRED', ibanGegen: '', code: '' };
    const karte = { ...bank, id: 3, betrag: 5892.6, konto: 'Kreditkarte Visa (…6047)', gegenueber: '', zweck: 'Abrechnung vom 20.11.2026 Visa Hauptkarte ' };
    expect(einordnen(bank, leer())).toBe('kartenausgleich');
    expect(einordnen(karte, leer())).toBe('kartenausgleich');
    expect(einordnen({ ...bank, zweck: 'MASTERCARD Abrechnung EREF: KKM64390130003484013300 MREF: DZ01410034840133201702' }, leer())).toBe('kartenausgleich');
    expect(einordnen({ ...bank, konto: 'VR-Giro …0028', zweck: 'VISA Abrechnung EREF: KKV64390130023866411200 MREF: DZ0141023866411220200214' }, leer())).toBe('kartenausgleich');
    /* Abrechnung einer nicht importierten Karte bleibt die einzige Spur ihrer Ausgaben: offen. */
    expect(einordnen({ ...bank, zweck: 'VISA Abrechnung EREF: KKV64390130009999999900' }, leer())).toBe('offen');
    /* Eine Kartenzahlung mit ähnlichem Text ist kein Ausgleich. */
    expect(einordnen({ ...karte, betrag: -5892.6 }, leer())).toBe('offen');
  });

  test('7 (10.12.) Ruhen nur mit Bedingung und Wiedervorlage — sonst kommt der Vorgang nie zurück', () => {
    expect(() => ruhenBedingung('', '2027-01-10', ZEIT)).toThrow();
    const r = ruhenBedingung('bis die Kartenabrechnung importiert ist', '2027-01-10', ZEIT);
    expect(pruefeUebergang({ von: 'offen', nach: 'ruhend', akteur: 'owner', v: { ruhen: r } as any }).erlaubt).toBe(true);
    expect(pruefeUebergang({ von: 'offen', nach: 'ruhend', akteur: 'owner', v: {} }).erlaubt).toBe(false);
  });

  test('8 (10.12.) Geld ohne Akte: ESt Q4 52.578 € ohne Vorgang erscheint als offene Bewegung', () => {
    const b = { id: 1, datum: '2026-12-10', betrag: -52578, konto: 'Volksbank', gegenueber: 'Finanzamt Tuttlingen', zweck: 'ESt Q4/2026', ibanGegen: '', code: 'LASTSCHRIFT' };
    expect(einordnen(b, leer())).toBe('offen');
    expect(einordnen(b, { ...leer(), vorgang: new Set([1]) })).toBe('vorgang');
  });

  test('9 (10.12.) Eigene NK-Versanddatei in /Austausch/ ist eigenes Artefakt, kein neuer Vorgang', () => {
    const berichte = new Map([['n24_nk2025_w3_versand.pdf', 'report-nk-versand-20261210.md']]);
    expect(eigenesArtefakt({ typ: 'dokument', quelle: 'dropbox', pfad: '/Austausch/nk/N24_NK2025_W3_Versand.pdf', titel: 'N24_NK2025_W3_Versand.pdf' }, berichte))
      .toMatch(/cc-Report/);
    expect(eigenesArtefakt({ typ: 'dokument', quelle: 'dropbox', pfad: '/Privat/Post.pdf', titel: 'N24_NK2025_W3_Versand.pdf' }, berichte)).toBeNull();
  });

  test('10 (09.12.) Eigene Ablage wird über ID oder Hash erkannt, nicht als neue Post', () => {
    const ablagen: any[] = [{ quelle: 'sharepoint', id: 'item-1', hash: 'h-1', zeit: '2026-12-09T10:00:00Z', pfad: 'Buchhaltung 2026-12 privat/x.pdf' }];
    expect(findeEigeneAblage(ablagen, { quelle: 'sharepoint', id: 'item-1' })).not.toBeNull();
    expect(findeEigeneAblage(ablagen, { quelle: 'sharepoint', hash: 'h-1' })).not.toBeNull();
    expect(findeEigeneAblage(ablagen, { quelle: 'dropbox', id: 'item-1' })).toBeNull();
  });

  test('11 (04.12.) Tests treffen nie die Produktiv-Akte', () => {
    expect(checkDbUrl('postgres://u:p@127.0.0.1:5432/openclaw_core')).not.toBeNull();
    expect(checkDbUrl('postgres://u:p@127.0.0.1:5432/openclaw_test_sek_1')).toBeNull();
  });
});
