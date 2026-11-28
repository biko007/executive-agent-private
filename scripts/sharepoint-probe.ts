/**
 * SharePoint-Schreibprobe (Vorbereitung Leitablage, Owner-Freigabe 28.11.2026 23:04).
 *
 * Erst ausführen nach Owner-Wort „go Probe SharePoint". Ohne `--go` nur Trockenlauf
 * (liest Site und Laufwerk, schreibt nichts).
 *
 *   bun run scripts/sharepoint-probe.ts            # Trockenlauf
 *   bun run scripts/sharepoint-probe.ts --go       # Probe
 *
 * Probe, genau diese Schritte, nur im neuen Ordner `_bikosoc-test/`:
 *   1. Ordner `_bikosoc-test` in „bikolino GmbH / Dokumente" anlegen
 *      (conflictBehavior fail: existiert er schon, Abbruch ohne Änderung)
 *   2. Testdatei `probe-<zeit>.txt` hochladen (conflictBehavior fail)
 *   3. Datei zurücklesen, Inhalt vergleichen
 *   4. Datei löschen, dann den (leeren) Ordner löschen — beides landet im
 *      SharePoint-Papierkorb (93 Tage wiederherstellbar)
 * Ausgabe: eine Zeile je Schritt. Kein anderer Pfad wird angefasst.
 */
import { graphToken } from '../src/shared/m365/index.js';

const SITE = 'bikolino.sharepoint.com:/sites/dms';
const LAUFWERK = 'Dokumente';
const ORDNER = '_bikosoc-test';
const go = process.argv.includes('--go');
const env = (k: string) => (process.env[k] ?? '').trim();
const G = 'https://graph.microsoft.com/v1.0';

async function rufe(method: string, url: string, body?: BodyInit, typ = 'application/json'): Promise<any> {
  const token = await graphToken(env('M365_TENANT_ID'), env('M365_CLIENT_ID'), env('M365_CLIENT_SECRET'));
  const r = await fetch(url, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': typ } : {}) }, body, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`${method} ${url.replace(G, '')} → ${r.status} ${(await r.text()).slice(0, 200)}`);
  if (r.status === 204) return null;
  const t = await r.text();
  try { return JSON.parse(t); } catch { return t; }
}

const site = await rufe('GET', `${G}/sites/${SITE}?$select=id,displayName,webUrl`);
const drives = await rufe('GET', `${G}/sites/${site.id}/drives?$select=id,name`);
const drive = drives.value.find((d: any) => d.name === LAUFWERK || d.name === 'Documents' || d.name === 'Freigegebene Dokumente');
if (!drive) throw new Error(`Laufwerk ${LAUFWERK} nicht gefunden: ${drives.value.map((d: any) => d.name).join(', ')}`);
console.log(`Site: ${site.displayName} (${site.webUrl}) · Laufwerk: ${drive.name}`);
const vorhanden = await rufe('GET', `${G}/drives/${drive.id}/root:/${ORDNER}`).catch(() => null);
if (vorhanden) { console.log(`Abbruch: ${ORDNER}/ existiert bereits — nichts geändert`); process.exit(1); }
if (!go) { console.log(`TROCKENLAUF: würde ${ORDNER}/ anlegen, Testdatei schreiben, lesen, löschen. Mit --go ausführen.`); process.exit(0); }

const ordner = await rufe('POST', `${G}/drives/${drive.id}/root/children`,
  JSON.stringify({ name: ORDNER, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' }));
console.log(`1 Ordner angelegt: ${ORDNER}/ (${ordner.id})`);
const name = `probe-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`;
const inhalt = `bikosoc Schreibprobe ${new Date().toISOString()}\n`;
const datei = await rufe('PUT', `${G}/drives/${drive.id}/items/${ordner.id}:/${name}:/content?@microsoft.graph.conflictBehavior=fail`, inhalt, 'text/plain');
console.log(`2 Datei geschrieben: ${ORDNER}/${name} (${datei.size} Byte)`);
const zurueck = await rufe('GET', `${G}/drives/${drive.id}/items/${datei.id}/content`);
console.log(`3 Zurückgelesen: ${String(zurueck) === inhalt ? 'identisch' : 'ABWEICHUNG'}`);
await rufe('DELETE', `${G}/drives/${drive.id}/items/${datei.id}`);
await rufe('DELETE', `${G}/drives/${drive.id}/items/${ordner.id}`);
console.log('4 Datei und Ordner gelöscht → SharePoint-Papierkorb');
