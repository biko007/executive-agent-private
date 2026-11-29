/**
 * Trading-Pause (Owner-Entscheidung 29.11.2026): Schalter TRADING_PAUSIERT und
 * die Stellen, die Trading aus Briefing, Wochenbericht, Zustandsprüfung, Smoke-Test
 * und Statusseite nehmen. Die Stellen liegen in großen Dateien mit Netz- und
 * DB-Zugriff; geprüft wird deshalb am Quelltext, dass jede Stelle am Schalter hängt.
 */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { tradingPausiert, tradingNichtErreichbarText, TRADING_PAUSE_TEXT } from '../index.js';

const WURZEL = path.resolve(import.meta.dir, '..', '..', '..', '..');
const lies = (p: string) => fs.readFileSync(path.join(WURZEL, p), 'utf-8');

describe('Schalter TRADING_PAUSIERT', () => {
  test('true/1/ja schalten ein, alles andere aus', () => {
    for (const w of ['true', 'TRUE', '1', 'ja', ' yes ', '"true"']) expect(tradingPausiert({ TRADING_PAUSIERT: w })).toBe(true);
    for (const w of [undefined, '', 'false', '0', 'nein', 'pausiert']) expect(tradingPausiert({ TRADING_PAUSIERT: w })).toBe(false);
  });
  test('Befehlsantwort nennt die Pause statt „nicht erreichbar“', () => {
    expect(tradingNichtErreichbarText({ TRADING_PAUSIERT: 'true' })).toContain(TRADING_PAUSE_TEXT);
    expect(tradingNichtErreichbarText({})).toBe('⚠️ Trading-Service nicht erreichbar.');
  });
});

describe('alle Kommunikationswege hängen am Schalter', () => {
  const index = lies('index.ts');
  test('Briefing Vollfassung: Trading-Abschnitt nur ohne Pause, Quelle nicht abgefragt', () => {
    expect(index).toContain('if (!tradingPausiert()) parts.push(...tradingZeilen(');
    expect(index).toContain('tradingPausiert() ? Promise.resolve(null) : leseTradingStatus()');
    expect(index).toContain('tradingPausiert() ? null : leseTradingTagesbuch()');
  });
  test('Briefing Kurzfassung: keine Trading-Zeile bei Pause', () => {
    expect(index).toContain("trading: tradingPausiert() ? null : !tradingStatus ? ausfallZeile('Trading-Agent')");
  });
  test('Telegram-Befehle: keine feste „nicht erreichbar“-Antwort mehr', () => {
    expect(index).not.toContain("'⚠️ Trading-Service nicht erreichbar.'");
  });
  test('Statusseite: Trading und IB Gateway als paused', () => {
    // seit 29.11.2026 über die gemeinsame Live-Prüfung (Trading/IB Gateway → paused)
    expect(index).toContain('pruefeDienste(lzZugriff)');
  });
  test('Zustandsprüfung, Tagesprüfung, Wochenbericht, Smoke-Test', () => {
    expect(lies('src/modules/executive/health-monitor.ts')).toContain(".filter((b) => b.status !== 'paused')");
    expect(lies('src/shared/lebenszeichen/index.ts')).toContain("if (d.trading && z.pausiert) return { ...basis, status: 'paused'");
    const sh = lies('system-health.ts');
    expect(sh).toContain('isTradingHours && !tradingPausiert()');
    expect(sh).toContain("if (b.status === 'paused') continue;");
    expect(lies('report-ledger.ts')).toContain('tradingPausiert() ? null : await fetchTradingWeekly()');
    expect(lies('scripts/smoke-test.ts')).toContain("if (tradingPausiert({ TRADING_PAUSIERT: readEnvVar('TRADING_PAUSIERT') })) pass('openclaw-trading', TRADING_PAUSE_TEXT);");
  });
});
