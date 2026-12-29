/**
 * Oura neu verbinden (Auftrag oura wieder integrieren, 29.12.2026).
 *
 * Warum ein eigenes Skript neben /ouraauth: /ouraauth hält die Rückleitung
 * app.bikobickel.de/oura/callback (nginx → 127.0.0.1:8081) nur 5 Minuten offen.
 * Dieses Skript hält sie bis zu --stunden (Vorgabe 24) offen, schickt den
 * Anmeldelink selbst per Telegram an den Owner und holt nach der Anmeldung die
 * fehlenden Tage ab dem letzten Oura-Eintrag nach (der reguläre Abgleich sieht
 * nur 48 h zurück).
 *
 *   bun run scripts/oura-neu-verbinden.ts --ausfuehren [--stunden 24] [--ohne-telegram]
 */
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { sicherungFuerSchalter } from '../src/shared/sicherung.js';
sicherungFuerSchalter(); // Schreiben (Token, health_logs) nur mit geprüfter Sicherung, Owner 16.12.2026

import { buildOuraAuthUrl, exchangeOuraCode, executeOuraSync } from '../src/modules/health/oura.js';
import { runOuraSync } from '../src/modules/health/commands.js';
import { query } from '../src/shared/db/index.js';

const arg = (n: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
if (!process.argv.includes('--ausfuehren')) { console.error('Nur mit --ausfuehren (schreibt Token und Gesundheitsdaten).'); process.exit(2); }

const clientId = process.env.OURA_CLIENT_ID || '';
const clientSecret = process.env.OURA_CLIENT_SECRET || '';
const redirectUri = process.env.OURA_REDIRECT_URI || 'https://app.bikobickel.de/oura/callback';
if (!clientId || !clientSecret) { console.error('OURA_CLIENT_ID / OURA_CLIENT_SECRET fehlen.'); process.exit(2); }

const stunden = Math.min(48, Math.max(1, Number(arg('--stunden') ?? 24)));
const PORT = 8081;

function melde(lage: string, titel: string, zeilen: string[]): void {
  if (process.argv.includes('--ohne-telegram')) return;
  const a = [lage, titel];
  for (const z of zeilen) a.push('--zeile', z);
  a.push('--rolle', 'operativ');
  try { execFileSync('/home/biko/bin/notify-system', a, { stdio: 'ignore', timeout: 20_000 }); }
  catch (e: any) { console.error(`Telegram-Meldung fehlgeschlagen: ${e.message}`); }
}

async function nachholen(): Promise<string> {
  const r = await query<{ letzte: Date | null }>(`SELECT max(recorded_at) AS letzte FROM health_logs WHERE source = 'oura'`);
  const letzte = r.rows[0]?.letzte ? new Date(r.rows[0].letzte).getTime() : Date.now() - 30 * 864e5;
  const seit = letzte - 2 * 864e5; // zwei Tage Überlappung; Einträge sind je Tag entdoppelt
  let d: any;
  await executeOuraSync(clientId, clientSecret, seit, async (token, since) => {
    d = await runOuraSync(token, since);
    return { total: d.total, newCount: d.newCount };
  });
  return `seit ${new Date(seit).toISOString().slice(0, 10)}: Schlaf ${d.sleepNew} neu, HRV ${d.hrvNew}, Ruhepuls ${d.heartrateNew}, Readiness ${d.readinessNew}, Temperatur ${d.temperatureNew}, Schritte ${d.stepsNew} – zusammen ${d.newCount} Einträge`;
}

const state = crypto.randomUUID().replace(/-/g, '');
const link = buildOuraAuthUrl(clientId, redirectUri, state);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://localhost:${PORT}`);
  if (url.pathname !== '/oura/callback') { res.writeHead(404); res.end('Not found'); return; }
  const seite = (t: string, code = 200) => {
    res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<html><body style="font-family:sans-serif;padding:2em;text-align:center"><h2>${t}</h2></body></html>`);
  };
  const fehler = url.searchParams.get('error');
  if (fehler) { seite(`❌ Oura meldet: ${fehler.replace(/[<>&]/g, '')}`, 400); return; }
  if (url.searchParams.get('state') !== state) { seite('❌ Link veraltet – bitte den neuesten Link aus Telegram verwenden.', 400); return; }
  const code = url.searchParams.get('code');
  if (!code) { seite('❌ Kein Code empfangen.', 400); return; }
  try {
    await exchangeOuraCode(clientId, clientSecret, code, redirectUri);
    seite('✅ Oura ist wieder verbunden. Die fehlenden Tage werden jetzt nachgeholt – Sie können das Fenster schließen.');
    console.log('Anmeldung erfolgreich, hole nach …');
    const bericht = await nachholen();
    console.log(`Nachgeholt ${bericht}`);
    melde('ok', 'Oura wieder verbunden', [`Nachgeholt ${bericht}`]);
    server.close(); setTimeout(() => process.exit(0), 500);
  } catch (e: any) {
    console.error(`Fehler: ${e.message}`);
    seite(`❌ Anmeldung fehlgeschlagen: ${String(e.message).replace(/[<>&]/g, '').slice(0, 200)}`, 500);
    melde('fehler', 'Oura-Anmeldung fehlgeschlagen', [String(e.message).slice(0, 200), 'Der Link bleibt gültig – bitte noch einmal öffnen.']);
  }
});

server.on('error', (e: any) => { console.error(`Rückleitung nicht startbar (Port ${PORT}): ${e.message}`); process.exit(1); });
server.listen(PORT, '127.0.0.1', () => {
  const bis = new Date(Date.now() + stunden * 3600_000).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  console.log(`Rückleitung offen bis ${bis} (Berlin). Link:\n${link}`);
  melde('aktion', 'Oura neu verbinden', [
    'Oura hat die Anmeldung am 25.12. beendet; seitdem kommen keine Ring-Daten.',
    `Bitte diesen Link öffnen und mit dem Oura-Konto bestätigen (gültig bis ${bis}):`,
    link,
    'Die fehlenden Tage ab 25.12. hole ich danach selbst nach.',
  ]);
});
setTimeout(() => { console.error('Zeit abgelaufen, keine Anmeldung.'); server.close(); process.exit(3); }, stunden * 3600_000);
