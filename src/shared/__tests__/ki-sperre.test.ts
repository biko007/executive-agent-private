/* Guthaben-Alarm (Owner-Freigabe 17.12.2026 22:21 „Freigabe Guthaben-Alarm“). Befund: 19:45–20:20 UTC „credit balance is
   too low“, ab 22:50 UTC Monatslimit — niemand wurde benachrichtigt. */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { abrechnungsSperre, vermerkeSperre, vermerkeErfolg, ladeSperre, meldungFaellig, quittiere, kiSperreTakt,
  istSperreFehler, KiSperreFehler, ALARM_ABSTAND_MS, PROBE_ABSTAND_MS } from '../ki-sperre.js';

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kisperre-')), 'ki-sperre.json');
const T0 = new Date('2026-12-17T22:50:00Z');
const plus = (ms: number) => new Date(T0.getTime() + ms);

describe('Guthaben-Alarm – Erkennung', () => {
  test('echte Antworten vom 17.12.2026 werden erkannt', () => {
    expect(abrechnungsSperre(400, '{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}')).toBe('Guthaben leer');
    expect(abrechnungsSperre(400, '{"error":{"message":"You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC."}}')).toBe('Monatslimit erreicht');
    expect(abrechnungsSperre(403, 'This organization has been disabled.')).toBe('Arbeitsbereich gesperrt');
  });
  test('gewöhnliche Fehler sind keine Sperre', () => {
    expect(abrechnungsSperre(429, 'rate_limit_error: Number of request tokens has exceeded your per-minute rate limit')).toBeNull();
    expect(abrechnungsSperre(400, 'messages: text content blocks must be non-empty')).toBeNull();
    expect(abrechnungsSperre(500, 'credit balance')).toBeNull();   // Serverfehler nie als Sperre
    expect(abrechnungsSperre(529, 'overloaded')).toBeNull();
  });
  test('Fehlerkennzeichen für den Sekretariat-Lauf', () => {
    expect(istSperreFehler(new KiSperreFehler('Guthaben leer', 'Anthropic 400: …').message)).toBe(true);
    expect(istSperreFehler('Anthropic 400: credit balance')).toBe(false);
  });
});

describe('Guthaben-Alarm – Melden', () => {
  test('Alarm einmal, dann höchstens 1× je Stunde', () => {
    const d = tmp();
    vermerkeSperre('Monatslimit erreicht', 'sekretariat', T0, d);
    const m = meldungFaellig(ladeSperre(d), T0);
    expect(m?.art).toBe('alarm');
    expect(m?.text).toContain('⚠️ Dringend');
    expect(m?.text).toContain('Settings → Limits');
    quittiere('alarm', T0, d);
    vermerkeSperre('Monatslimit erreicht', 'hans-dampf', plus(5 * 60_000), d);   // weitere Ablehnungen ändern nichts
    expect(meldungFaellig(ladeSperre(d), plus(30 * 60_000))).toBeNull();
    expect(meldungFaellig(ladeSperre(d), plus(ALARM_ABSTAND_MS))?.art).toBe('alarm');
    expect(ladeSperre(d)?.seit).toBe(T0.toISOString());   // Beginn bleibt
  });

  test('Entwarnung beim ersten erfolgreichen Aufruf, danach Ruhe', () => {
    const d = tmp();
    vermerkeSperre('Guthaben leer', 'sekretariat', T0, d);
    quittiere('alarm', T0, d);
    vermerkeErfolg(plus(60_000), d);
    expect(meldungFaellig(ladeSperre(d), plus(60_000))?.art).toBe('entwarnung');
    quittiere('entwarnung', plus(60_000), d);
    expect(ladeSperre(d)).toBeNull();
    vermerkeErfolg(plus(120_000), d);
    expect(ladeSperre(d)).toBeNull();
  });

  test('Sperre ohne Alarm (sofort wieder frei) braucht keine Entwarnung', () => {
    const d = tmp();
    vermerkeSperre('Guthaben leer', 'sekretariat', T0, d);
    vermerkeErfolg(plus(1000), d);
    expect(ladeSperre(d)).toBeNull();
  });

  test('Taktgeber: senden scheitert → nicht quittiert, nächster Takt versucht es erneut', async () => {
    const d = tmp();
    vermerkeSperre('Guthaben leer', 'sekretariat', T0, d);
    expect(await kiSperreTakt({ senden: async () => false, jetzt: T0, datei: d })).toBeNull();
    expect(ladeSperre(d)?.gemeldet).toBeNull();
    const gesendet: string[] = [];
    expect(await kiSperreTakt({ senden: async (t) => { gesendet.push(t); return true; }, jetzt: plus(60_000), datei: d })).toBe('alarm');
    expect(await kiSperreTakt({ senden: async (t) => { gesendet.push(t); return true; }, jetzt: plus(120_000), datei: d })).toBeNull();
    expect(gesendet.length).toBe(1);
  });

  test('Taktgeber: Freigabeprüfung höchstens alle 10 Minuten, 200 → Entwarnung', async () => {
    const d = tmp();
    vermerkeSperre('Monatslimit erreicht', 'sekretariat', T0, d);
    quittiere('alarm', T0, d);
    let proben = 0; let antwort = 400;
    const letzteProbe = { zeit: 0 };
    const senden = async () => true;
    const probe = async () => { proben++; return antwort; };
    expect(await kiSperreTakt({ senden, probe, letzteProbe, jetzt: plus(60_000), datei: d })).toBeNull();
    expect(await kiSperreTakt({ senden, probe, letzteProbe, jetzt: plus(120_000), datei: d })).toBeNull();
    expect(proben).toBe(1);
    antwort = 200;
    expect(await kiSperreTakt({ senden, probe, letzteProbe, jetzt: plus(60_000 + PROBE_ABSTAND_MS), datei: d })).toBe('entwarnung');
    expect(ladeSperre(d)).toBeNull();
  });

  test('ohne Sperre: keine Probe, keine Meldung (kein Dauerverbrauch)', async () => {
    const d = tmp();
    let proben = 0;
    expect(await kiSperreTakt({ senden: async () => true, probe: async () => { proben++; return 200; }, letzteProbe: { zeit: 0 }, jetzt: T0, datei: d })).toBeNull();
    expect(proben).toBe(0);
  });

  test('kaputte Zustandsdatei: kein Absturz, keine Meldung', async () => {
    const d = tmp();
    fs.writeFileSync(d, '{kaputt');
    expect(ladeSperre(d)).toBeNull();
    expect(await kiSperreTakt({ senden: async () => true, jetzt: T0, datei: d })).toBeNull();
  });
});
