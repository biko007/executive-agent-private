#!/usr/bin/env bun
/**
 * scripts/eigene-ablage — eine Datei ablegen UND als eigene Ablage vermerken (Owner 10.12.2026).
 *
 * WARUM: Was cc selbst nach SharePoint oder Dropbox legt, liest der Stundenlauf sonst als neue
 * Post (Befund 09.12.2026: 49 eigene Belege, 9 neue Vorgänge, 4 erledigte wieder geöffnet).
 * Der Vermerk (Datei-ID + Inhalts-Hash, `doc-register/eigene-ablagen.jsonl`) sagt dem
 * Stundenlauf: keine neue Post, gehört zu Vorgang v-…. Regel: cc legt nur über dieses Skript ab.
 *
 * Ablegen (lädt hoch, überschreibt nie):
 *   bun run scripts/eigene-ablage.ts --datei <lokale Datei> --ziel "<SharePoint-Pfad>" [--vorgang v-…] [--anlass "<Report>"]
 *   bun run scripts/eigene-ablage.ts --datei <lokale Datei> --ziel "dropbox:/Austausch/…/<name>" [--vorgang v-…]
 *   SharePoint-Pfad ohne führenden Schrägstrich, z. B. "Scans/Austausch_SP/Buchhaltung 2026-12 privat/<name>.pdf".
 *
 * Nur vermerken (die Datei liegt schon, auf anderem Weg hochgeladen):
 *   bun run scripts/eigene-ablage.ts --vermerken --datei <lokale Kopie> --ziel "<Pfad wie oben>" [--id <Datei-ID>] [--vorgang v-…]
 *
 * --probe zeigt nur Ziel und Hash, lädt nichts hoch und vermerkt nichts.
 */
import fs from 'node:fs';
import path from 'node:path';

/* Zugangsdaten wie die Dienste (systemd EnvironmentFile) — für Aufrufe von Hand aus cc. */
function ladeEnv(): void {
  try {
    for (const zeile of fs.readFileSync(`${process.env.HOME}/.config/openclaw/env`, 'utf-8').split('\n')) {
      const m = zeile.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim();
    }
  } catch { /* Dienste setzen die Umgebung selbst */ }
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<number> {
  ladeEnv();
  const { vermerkeEigeneAblage, ablageHash } = await import('../src/modules/doc-register/eigene-ablage.js');
  const datei = arg('datei');
  const zielRoh = arg('ziel');
  const nurVermerken = process.argv.includes('--vermerken');
  const probe = process.argv.includes('--probe');
  const vorgang = arg('vorgang');
  const anlass = arg('anlass');
  if (!datei || !zielRoh) {
    console.error('Aufruf: --datei <lokal> --ziel "<SharePoint-Pfad>|dropbox:/<Pfad>" [--vorgang v-…] [--anlass …] [--vermerken] [--id …] [--probe]');
    return 2;
  }
  if (vorgang && !/^v-[0-9a-f]{8}$/.test(vorgang)) { console.error(`Vorgang „${vorgang}" hat nicht die Form v-xxxxxxxx`); return 2; }
  const inhalt = fs.readFileSync(datei);
  const quelle = zielRoh.startsWith('dropbox:') ? 'dropbox' : 'sharepoint';
  const ziel = quelle === 'dropbox' ? zielRoh.slice('dropbox:'.length) : zielRoh.replace(/^\/+/, '');
  const hash = ablageHash(quelle, inhalt);
  const zustand = path.join(process.env.HOME!, '.openclaw', 'workspace', 'artifacts', 'personal', 'doc-register');
  console.log(`Quelle ${quelle} · Ziel ${ziel} · Hash ${hash}${vorgang ? ` · Vorgang ${vorgang}` : ''}`);
  if (probe) { console.log('PROBE — nichts hochgeladen, nichts vermerkt'); return 0; }

  let id = arg('id');
  if (!nurVermerken) {
    if (quelle === 'sharepoint') {
      const { ablageZiel, graphHochladen } = await import('../src/modules/sekretariat/belegautomatik.js');
      const { upsertSingleFileAfterUpload } = await import('../src/modules/sharepoint/index.js');
      const bibliothek = await ablageZiel(ziel.split('/')[0]);
      if (!bibliothek) { console.error(`Oberordner „${ziel.split('/')[0]}" nicht im SharePoint-Index`); return 1; }
      /* conflictBehavior=fail: Liegt dort schon eine Datei, bricht der Upload ab (nie überschreiben). */
      const item = await graphHochladen(bibliothek, ziel, inhalt);
      id = item.id;
      await upsertSingleFileAfterUpload({
        name: ziel.split('/').pop()!, webUrl: item.webUrl, size: item.size ?? inhalt.length,
        lastModifiedDateTime: item.lastModifiedDateTime ?? new Date().toISOString(),
        createdDateTime: item.createdDateTime ?? new Date().toISOString(), id: item.id,
        file: { mimeType: 'application/pdf' }, ...bibliothek, path: ziel,
      });
      console.log(`Hochgeladen: ${item.webUrl}`);
    } else {
      const { dropboxVollzugang } = await import('../src/adapters/dropbox-zugang.js');
      const zugang = dropboxVollzugang((k) => process.env[k] ?? null);
      if (!zugang) { console.error('Kein Dropbox-Vollzugang in ~/.config/openclaw/env'); return 1; }
      /* Der Adapter lädt mit „overwrite" hoch — deshalb vorher prüfen, dass der Name frei ist. */
      const ordner = ziel.slice(0, ziel.lastIndexOf('/')) || '/';
      const name = ziel.slice(ziel.lastIndexOf('/') + 1).toLowerCase();
      const da = (await zugang.adapter.listFolder(ordner)).some((e) => e.name.toLowerCase() === name);
      if (da) { console.error(`In Dropbox liegt schon ${ziel} — nichts überschrieben`); return 1; }
      const r = await zugang.adapter.uploadFile({ path: ziel, body: inhalt, contentType: 'application/octet-stream' });
      if (r.contentHash && r.contentHash !== hash) console.error(`Hinweis: Dropbox meldet anderen Hash (${r.contentHash})`);
      console.log(`Hochgeladen: ${r.pathDisplay}`);
    }
  }

  vermerkeEigeneAblage(zustand, {
    zeit: new Date().toISOString(), quelle, id, hash, pfad: quelle === 'sharepoint' ? `/${ziel}` : ziel,
    vorgang, durch: 'cc', anlass,
  });
  console.log('Als eigene Ablage vermerkt — der Stundenlauf liest sie nicht als neue Post.');
  return 0;
}

main().then((c) => process.exit(c)).catch((e: any) => { console.error(`Fehler: ${e?.message ?? e}`); process.exit(1); });
