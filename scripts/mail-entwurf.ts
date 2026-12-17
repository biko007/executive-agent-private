/**
 * Mailentwurf mit Absender A/B anlegen — NUR Entwurf, nie senden
 * (Owner-Freigabe 28.11.2026, 22:45, Probephase).
 *
 *   bun run scripts/mail-entwurf.ts --absender A|B --an x@y.de [--an …] [--cc …]
 *       --betreff "…" --text-datei pfad.txt [--antwort-auf <graph-id>] [--vorgang v-…] [--probe]
 *
 * B legt den Entwurf im Postfach HANS_DAMPF_POSTFACH an (Signatur B, Owner in
 * BCC). Fehlt die Variable, landet er im Owner-Postfach mit der Kennzeichnung
 * „B (Postfach fehlt)". Ausgabe: eine JSON-Zeile mit `zeile` („Absender: …"),
 * Postfach und Entwurfs-ID — für Report (`absender:`) und Vorgang.
 */
import fs from 'node:fs';
import { graphPost } from '../src/shared/m365/index.js';
import { hansDampfPostfach } from '../src/modules/absender/index.js';
import os from 'node:os';
import path from 'node:path';
import { legeEntwurfAn } from '../src/modules/absender/entwurf.js';
import { vermerkeEntwurf } from '../src/modules/sekretariat/index.js';

const argv = process.argv.slice(2);
const alle = (k: string) => argv.flatMap((a, i) => (a === k && argv[i + 1] ? [argv[i + 1]] : []));
const eins = (k: string) => alle(k)[0] ?? '';
const env = (k: string) => (process.env[k] ?? '').trim();

const absender = eins('--absender').toUpperCase();
if (absender !== 'A' && absender !== 'B') { console.error('--absender A|B fehlt'); process.exit(2); }
const textDatei = eins('--text-datei');
if (!textDatei || !fs.existsSync(textDatei)) { console.error('--text-datei fehlt oder existiert nicht'); process.exit(2); }
const probe = argv.includes('--probe');

const post = probe ? undefined
  : (url: string, body: unknown) => graphPost(env('M365_TENANT_ID'), env('M365_CLIENT_ID'), env('M365_CLIENT_SECRET'), url, body);

try {
  const r = await legeEntwurfAn({
    absender, an: alle('--an'), cc: alle('--cc'), betreff: eins('--betreff'),
    text: fs.readFileSync(textDatei, 'utf-8'), antwortAuf: eins('--antwort-auf') || undefined,
  }, { hansDampf: hansDampfPostfach(), post, probe });
  /* Entwurfsregister (Owner 17.12.2026): mit --vorgang v-… erkennt das Sekretariat den späteren Versand sicher. */
  const vorgang = eins('--vorgang');
  if (!probe && vorgang) {
    vermerkeEntwurf(path.join(os.homedir(), '.openclaw', 'workspace', 'artifacts', 'personal', 'sekretariat'), {
      zeit: new Date().toISOString(), postfach: r.ziel.postfach, betreff: String(r.nachricht.subject ?? ''), an: alle('--an'), mailId: null, vorgang });
  }
  console.log(JSON.stringify({ zeile: r.zeile, kennzeichnung: r.ziel.kennzeichnung, postfach: r.ziel.postfach,
    bcc: r.ziel.bcc, id: r.id || null, probe, betreff: r.nachricht.subject }));
} catch (e: any) {
  console.error(String(e?.message ?? e));
  process.exit(1);
}
