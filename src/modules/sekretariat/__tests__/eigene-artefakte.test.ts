/**
 * Punkt 5 (Owner 10.12.2026): selbst erzeugte Artefakte werden keine neuen Vorgänge.
 * Anlass: NK-Versanddateien aus report-nk-anschreiben-versand-20261129-1935 lösten 13 Vorgänge aus.
 */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dateinamenIn, eigenesArtefakt, berichtsDateien } from '../eigene-artefakte.js';
import { verarbeite, type Element, type KiClient } from '../index.js';
import { STANDARD_REGELN } from '../../mail-register/relevanz.js';
import { STANDARD_DOK_REGELN } from '../../doc-register/relevanz.js';

const REPORT = [
  '**AUTO.** Geschrieben wurde nur nach Dropbox: `/Austausch/nk2025-versand/`, `…/docx/`.',
  '| `2026-11-30_N24 NK 2025 W1 Versand.pdf` | 6 | 1 | – |',
  'Anschreiben als 2026-11-30_N24 NK 2025 W2 Anschreiben.docx abgelegt.',
  'Vorlage Anschreiben.docx und Mietvertrag.pdf gelesen.',
].join('\n');

describe('dateinamenIn', () => {
  const n = dateinamenIn(REPORT);
  test('Namen aus Tabelle und Fließtext', () => {
    expect(n).toContain('2026-11-30_n24 nk 2025 w1 versand.pdf');
    expect(n).toContain('2026-11-30_n24 nk 2025 w2 anschreiben.docx');
  });
  test('allgemeine Namen ohne Ziffer und unter 20 Zeichen zählen nicht', () => {
    expect(n).not.toContain('anschreiben.docx');
    expect(n).not.toContain('mietvertrag.pdf');
  });
});

describe('eigenesArtefakt', () => {
  const b = new Map([['2026-11-30_n24 nk 2025 w1 versand.pdf', 'report-nk-anschreiben-versand-20261129-1935.md']]);
  const dok = (titel: string, pfad: string, quelle = 'dropbox') => ({ typ: 'dokument', titel, pfad, quelle, text: 'Nebenkostenabrechnung 2025' });
  test('Anlass: NK-Versand in /Austausch/ ist eigenes Artefakt', () => {
    expect(eigenesArtefakt(dok('2026-11-30_N24 NK 2025 W1 Versand.pdf', '/Austausch/nk2025-versand/2026-11-30_N24 NK 2025 W1 Versand.pdf'), b)).toContain('report-nk-anschreiben');
  });
  test('gleicher Name außerhalb /Austausch/ oder in SharePoint bleibt Post', () => {
    expect(eigenesArtefakt(dok('2026-11-30_N24 NK 2025 W1 Versand.pdf', '/Scans/2026-11-30_N24 NK 2025 W1 Versand.pdf'), b)).toBeNull();
    expect(eigenesArtefakt(dok('2026-11-30_N24 NK 2025 W1 Versand.pdf', '/Austausch/x.pdf', 'sharepoint'), b)).toBeNull();
  });
  test('Auftrag mit QUELLE-Kopf (Mail oder Dokument) ist keine Post; QUELLE weiter unten zählt nicht', () => {
    expect(eigenesArtefakt({ typ: 'mail', titel: 'Auftrag', text: '\nQUELLE: Claude-Chat bau\nFreigabe …' }, new Map())).toMatch(/^Auftrag \(QUELLE: Claude-Chat bau/);
    expect(eigenesArtefakt({ typ: 'mail', titel: 'Rechnung', text: 'Sehr geehrte …\nQUELLE: Claude-Chat x' }, new Map())).toBeNull();
  });
});

test('berichtsDateien: nur Reports der letzten 14 Tage', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-'));
  fs.writeFileSync(path.join(d, 'report-neu-20261209-1000.md'), REPORT);
  fs.writeFileSync(path.join(d, 'report-alt-20261101-1000.md'), '`2026-11-01_Alt Datei 1.pdf`');
  fs.utimesSync(path.join(d, 'report-alt-20261101-1000.md'), new Date('2026-11-01'), new Date('2026-11-01'));
  fs.writeFileSync(path.join(d, 'notiz.md'), '`2026-12-01_Notiz 1.pdf`');
  const m = berichtsDateien(d, new Date('2026-12-10T12:00:00Z'));
  expect(m.get('2026-11-30_n24 nk 2025 w1 versand.pdf')).toBe('report-neu-20261209-1000.md');
  expect(m.has('2026-11-01_alt datei 1.pdf')).toBe(false);
  expect(m.has('2026-12-01_notiz 1.pdf')).toBe(false);
  fs.rmSync(d, { recursive: true, force: true });
});

test('Stundenlauf: eigenes Artefakt ohne KI und ohne Vorgang; fremde Datei wird bewertet', async () => {
  const z = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-artefakt-'));
  let aufrufe = 0;
  const ki: KiClient = async () => { aufrufe++; return { text: JSON.stringify({ relevant: true, begruendung: 'NK', objekt: 'N24', vorgang: { bestehend: null, titel: 'N24 NK' }, art: 'rechnung',
    fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] }, erwartet: null, bis: null, vorschlag: 'b', naechsterSchritt: 'prüfen' }), tokensEin: 1, tokensAus: 1 }; };
  const dok = (kennung: string, name: string): Element => ({ typ: 'dokument', kennung, quelle: 'dropbox', datum: '2026-12-02T08:00:00Z', titel: name,
    von: '/Austausch/nk2025-versand', pfad: `/Austausch/nk2025-versand/${name}`, text: 'Nebenkostenabrechnung 2025 Wohnung W1', dateiId: `id:${kennung}`, hash: `h${kennung}` } as Element);
  const deps = { zustand: z, regeln: STANDARD_REGELN, dokRegeln: STANDARD_DOK_REGELN, ki, kontext: { objekte: [], kontakte: [], fristen: [], vorgaben: [] },
    deckelProStunde: null, jetzt: new Date('2026-12-02T09:07:00Z'), berichtsDateien: new Map([['2026-11-30_n24 nk 2025 w1 versand.pdf', 'report-nk-x.md']]) };
  const e = await verarbeite([dok('d-1', '2026-11-30_N24 NK 2025 W1 Versand.pdf')], deps);
  expect(aufrufe).toBe(0);
  expect(e.vorgaenge).toHaveLength(0);
  const el = JSON.parse(fs.readFileSync(path.join(z, 'elemente.json'), 'utf-8'))['d-1'];
  expect(el).toMatchObject({ status: 'abgelegt', vorfilter: 'eigenes Artefakt' });
  await verarbeite([dok('d-2', '2026-12-01_Fremde Abrechnung 77.pdf')], deps);
  expect(aufrufe).toBe(1);
  fs.rmSync(z, { recursive: true, force: true });
});

describe('Laufzeit (Owner-Befund 13.12.2026: Stundenlauf 8 min, 379 s in diesem Muster)', () => {
  test('lange Zeilen ohne Endung und Tabellenzeilen: linear, unter 200 ms', () => {
    const { dateinamenIn } = require('../eigene-artefakte.js');
    const zeile = 'Wort mit Leerzeichen, Komma. und Punkt '.repeat(2000);
    const tabelle = Array.from({ length: 500 }, (_, i) => `| 2026-12-${String(i % 28 + 1).padStart(2, '0')} | Rechnung ${i} Stadtwerke Tuttlingen 0001-ARV-2026-${i}.pdf | ${i},00 € |`).join('\n');
    const t0 = performance.now();
    expect(dateinamenIn(zeile)).toEqual([]);
    const namen = dateinamenIn(tabelle);
    expect(performance.now() - t0).toBeLessThan(200);
    expect(namen).toContain('rechnung 7 stadtwerke tuttlingen 0001-arv-2026-7.pdf');
  });
  test('zwei Namen in einer Zeile: beide gefunden', () => {
    const { dateinamenIn } = require('../eigene-artefakte.js');
    const n = dateinamenIn('abgelegt: 2026-12-13_S28 Rechnung 27911.pdf und 2026-12-13_L19 Rechnung 40158.pdf');
    expect(n).toContain('2026-12-13_s28 rechnung 27911.pdf');
    expect(n.some((x: string) => x.endsWith('2026-12-13_l19 rechnung 40158.pdf'))).toBe(true);
  });
});
