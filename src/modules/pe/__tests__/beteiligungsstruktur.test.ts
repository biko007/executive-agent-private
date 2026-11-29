/**
 * Seit 29.11.2026 hält investments.json die Beteiligungsstruktur (Objekt).
 * Telegram /pe zeigt sie nur an; Schreibbefehle dürfen sie nie überschreiben.
 */
import { describe, test, expect, beforeAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-struktur-'));
process.env.HOME = home;
const ablage = path.join(home, '.openclaw/workspace/artifacts/personal/private-equity');
const datei = path.join(ablage, 'investments.json');

const STRUKTUR = {
  schema: 'beteiligungsstruktur-v1',
  stand: '2026-11-29',
  mandanten: [
    { id: 'owner', name: 'Jürgen Bickel', typ: 'person' },
    { id: 'saengerheim', name: 'Sängerheim Holding GmbH', typ: 'gesellschaft' },
    { id: 'bs', name: 'B&S BauKult GmbH', typ: 'gesellschaft', status: 'ehemalig' },
  ],
  dritte: [{ id: 'ms', name: 'M. S.' }],
  beteiligungen: [
    { von: 'owner', an: 'saengerheim', quote_text: '100 %', status: 'aktiv' },
    { von: 'saengerheim', an: 'bs', quote_text: 'ehemals 50 %', status: 'ehemalig' },
  ],
  forderungen: [{ text: 'Darlehen an M. S., offen 700.000 € (lt. Owner)', status: 'offen' }],
  offene_punkte: [{ text: 'Aktionärsregister prüfen', faellig: '2027-03-07' }],
};

let pe: typeof import('../index.js');
let cmd: typeof import('../commands.js');

beforeAll(async () => {
  fs.mkdirSync(ablage, { recursive: true });
  fs.writeFileSync(datei, JSON.stringify(STRUKTUR));
  pe = await import('../index.js');
  cmd = await import('../commands.js');
});

describe('Beteiligungsstruktur in investments.json', () => {
  test('wird erkannt und ist keine Investment-Liste', () => {
    expect(pe.leseBeteiligungsstruktur()?.schema).toBe('beteiligungsstruktur-v1');
    expect(pe.getAllInvestments()).toEqual([]);
  });

  test('/pe zeigt aktive Beteiligungen, Forderung und offene Punkte, nicht die ehemalige', () => {
    const { text } = cmd.handlePE();
    expect(text).toContain('Jürgen Bickel → Sängerheim Holding GmbH: 100 %');
    expect(text).not.toContain('B&S BauKult');
    expect(text).toContain('Darlehen an M. S., offen 700.000 €');
    expect(text).toContain('Aktionärsregister prüfen (fällig 2027-03-07)');
    expect(text).toContain(pe.PE_NUR_LESEN);
  });

  test('Schreiben wird abgelehnt, die Datei bleibt bytegleich', () => {
    const vorher = fs.readFileSync(datei, 'utf-8');
    expect(() => pe.createInvestment('X', 'Y', 1, 1, 1)).toThrow(pe.PE_NUR_LESEN);
    expect(pe.addValuation('x', 1)).toBeNull();
    expect(fs.readFileSync(datei, 'utf-8')).toBe(vorher);
    expect(fs.existsSync(path.join(ablage, 'valuations.jsonl'))).toBe(false);
  });

  test('Schreibbefehle melden „nur lesen“ statt „nicht gefunden“', () => {
    for (const t of [cmd.handlePEShow('x'), cmd.handlePENew('A B 1 1 1'), cmd.handlePEEdit('x notes y'), cmd.handlePEValue('x 1')]) {
      expect(t.text).toBe(pe.PE_NUR_LESEN);
    }
  });

  test('defekte Struktur-Datei wird von /penew nicht überschrieben', () => {
    const vorher = fs.readFileSync(datei, 'utf-8');
    const kaputt = '{"schema":"beteiligungsstruktur-v1"';
    fs.writeFileSync(datei, kaputt);
    try {
      expect(() => pe.createInvestment('X', 'Y', 1, 1, 1)).toThrow(pe.PE_NUR_LESEN);
      expect(fs.readFileSync(datei, 'utf-8')).toBe(kaputt);
    } finally {
      fs.writeFileSync(datei, vorher);
    }
  });
});
