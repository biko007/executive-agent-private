#!/usr/bin/env bun
/**
 * Monatlicher Wiederherstellungstest der Borg-Sicherung (Owner 16.12.2026:
 * „Wiederherstellungstest monatlich automatisch einrichten“). Timer
 * `wiederherstellung-probe`, am 2. jedes Monats 06:00 Berliner Zeit.
 *
 * Ablauf (Verfahren wie im Systemhandbuch 4.6, erstmals von Hand am 16.12.2026):
 *   1. `borg check` für daily, weekly, monthly.
 *   2. jüngstes Tagesarchiv, höchstens 36 h alt.
 *   3. Dumps und Ablage in einen eigenen Ordner (~/.cache, Rechte 700) holen.
 *   4. openclaw_core-Dump in die Probe-Datenbank `openclaw_wiederherstellung_probe` einspielen:
 *      Erweiterung vector vorab als Administrator im Container, dann pg_restore ohne
 *      Parallelaufbau der Indizes (64 MB /dev/shm im Container).
 *   5. n8n-Dump in `n8n_wiederherstellung_probe` (im Container als postgres, Rolle n8n).
 *   6. Vergleich mit dem Betrieb: Objekte, Zeilen je Tabelle (Mehrzeilen durch Zeitstempel
 *      nach der Sicherung erklärt), Ablage byteweise.
 *   7. Report nach ~/bikosoc-spec/report-wiederherstellung-probe-<JJJJMMTT>.md; der
 *      Report-Watcher stellt ihn zu.
 *   8. Immer am Ende: Probe-Datenbanken und den geholten Ordner entfernen.
 *
 * Gegenüber dem Betrieb streng lesend: nur SELECT auf openclaw_core und n8n, kein
 * Schreiben auf der Storage Box (borg check ohne --repair). Angelegt und entfernt werden
 * ausschließlich Datenbanken, deren Name auf `_wiederherstellung_probe` endet
 * (`istProbeDatenbank`).
 *
 * Aufruf:  bun scripts/wiederherstellung-probe.ts [--report <datei>]
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import {
  archivAlter, dateienBewerten, gesamt, istMedienpfad, istProbeDatenbank, objekteVergleichen,
  tabellenEingespielt, zahl, zeilenBewerten, type Befund, type Dateivergleich, type Objektzahlen, type Status,
  type Tabellenzeilen,
} from '../src/modules/wiederherstellung/logik.js';

const START = Date.now();
const HEUTE = new Date().toISOString().slice(0, 10);
const argReport = process.argv.indexOf('--report');
const REPORT = argReport > 0 ? process.argv[argReport + 1]
  : path.join(homedir(), 'bikosoc-spec', `report-wiederherstellung-probe-${HEUTE.replace(/-/g, '')}.md`);

const POSTGRES_URL = process.env.POSTGRES_URL ?? '';
/**
 * Repo-Adresse ohne Reihe, gelesen aus BORG_REPO im Sicherungsskript (dort steht die
 * Anmeldeadresse der Storage Box; sie gehört nicht ins Repo). So prüft der Test genau
 * das Ziel, in das gesichert wird.
 */
const SICHERUNGSSKRIPT = path.join(homedir(), '.scripts', 'openclaw-backup');
function borgBasis(): string {
  if (process.env.BORG_REPO_BASIS) return process.env.BORG_REPO_BASIS;
  if (!existsSync(SICHERUNGSSKRIPT)) return '';
  const m = readFileSync(SICHERUNGSSKRIPT, 'utf8').match(/^BORG_REPO="([^"$]+)\/\$TIER"/m);
  return m ? m[1] : '';
}
const BORG_BASIS = borgBasis();
const CONTAINER = 'n8n-docker-postgres-1';
const ARTIFACTS = path.join(homedir(), '.openclaw', 'workspace', 'artifacts', 'personal');
const DB_OC = 'openclaw_wiederherstellung_probe';
const DB_N8N = 'n8n_wiederherstellung_probe';
/** Platz für ~6 GB Ablage + Dumps + Probe-Datenbanken, mit Reserve. */
const MIN_FREI_GB = 20;

const befunde: { bereich: string; b: Befund }[] = [];
const details: string[] = [];
let stufe = 'Start';

function sh(cmd: string, args: string[], opts: { input?: string | Buffer; env?: NodeJS.ProcessEnv; cwd?: string } = {}): string {
  return execFileSync(cmd, args, {
    encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, input: opts.input, cwd: opts.cwd,
    env: opts.env ?? process.env, stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
  });
}
function psql(url: string, sql: string): string {
  return sh('psql', [url, '-X', '-At', '-F', '\t', '-v', 'ON_ERROR_STOP=1', '-c', sql]).trim();
}
function containerPsql(db: string, sql: string): string {
  return sh('docker', ['exec', '-i', CONTAINER, 'psql', '-X', '-U', 'postgres', '-d', db, '-At', '-F', '\t', '-v', 'ON_ERROR_STOP=1'], { input: sql }).trim();
}
const urlFuer = (db: string) => `${POSTGRES_URL.replace(/\/[^/]+$/, '')}/${db}`;

function probeDbEntfernen(): void {
  for (const db of [DB_OC, DB_N8N]) if (!istProbeDatenbank(db)) throw new Error(`Name ${db} ist keine Probe-Datenbank`);
  spawnSync('dropdb', ['--if-exists', `--maintenance-db=${urlFuer('postgres')}`, DB_OC], { stdio: 'ignore' });
  spawnSync('docker', ['exec', CONTAINER, 'dropdb', '-U', 'postgres', '--if-exists', DB_N8N], { stdio: 'ignore' });
}

const BORG_ENV = { ...process.env, BORG_RELOCATED_REPO_ACCESS_IS_OK: 'no' };
function borg(args: string[], cwd?: string): string {
  return sh('borg', ['--lock-wait', '600', ...args], { env: BORG_ENV, cwd });
}

const OBJEKTE_SQL = `select 'Tabellen', count(*) from information_schema.tables where table_schema not in ('pg_catalog','information_schema') and table_type='BASE TABLE'
union all select 'Indizes', count(*) from pg_indexes where schemaname <> 'pg_catalog'
union all select 'Constraints', count(*) from pg_constraint c join pg_namespace n on n.oid=c.connamespace where nspname not in ('pg_catalog','information_schema')
union all select 'Sequenzen', count(*) from pg_sequences
union all select 'Funktionen', count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where nspname='public'
union all select 'Trigger', count(*) from pg_trigger where not tgisinternal
union all select 'Erweiterungen', count(*) from pg_extension`;

function objekte(url: string): Objektzahlen {
  return Object.fromEntries(psql(url, OBJEKTE_SQL).split('\n').map((z) => { const [k, v] = z.split('\t'); return [k, Number(v)]; }));
}

/** Zeilen je Tabelle; die Tabellenliste kommt aus der Probe-Datenbank (= Inhalt der Sicherung). */
function zeilenJeTabelle(abfrage: (sql: string) => string, tabellen: string[]): Map<string, number> {
  const raus = new Map<string, number>();
  if (!tabellen.length) return raus;
  const sql = tabellen.map((t) => { const [s, n] = t.split('.'); return `select '${t}', count(*) from "${s}"."${n}"`; }).join(' union all ');
  for (const z of abfrage(sql).split('\n').filter(Boolean)) { const [t, n] = z.split('\t'); raus.set(t, Number(n)); }
  return raus;
}
function tabellenListe(abfrage: (sql: string) => string): string[] {
  return abfrage(`select table_schema||'.'||table_name from information_schema.tables where table_schema not in ('pg_catalog','information_schema') and table_type='BASE TABLE' order by 1`)
    .split('\n').filter((t) => /^[a-z0-9_]+\.[a-z0-9_]+$/.test(t));
}

/** Zeilen im Betrieb, deren jüngster Zeitstempel nach der Sicherung liegt; null ohne Zeitstempelspalte. */
function neuerAls(tabelle: string, archivZeit: Date): number | null {
  const [s, n] = tabelle.split('.');
  const spalten = psql(POSTGRES_URL, `select column_name from information_schema.columns where table_schema='${s}' and table_name='${n}' and data_type like 'timestamp%'`)
    .split('\n').filter((c) => /^[a-z0-9_]+$/.test(c));
  if (!spalten.length) return null;
  const ausdruck = spalten.length === 1 ? `"${spalten[0]}"` : `greatest(${spalten.map((c) => `"${c}"`).join(', ')})`;
  return Number(psql(POSTGRES_URL, `select count(*) from "${s}"."${n}" where ${ausdruck} > '${archivZeit.toISOString()}'`));
}

function dateienListen(wurzel: string): Map<string, { mtime: number; groesse: number }> {
  const raus = new Map<string, { mtime: number; groesse: number }>();
  const lauf = (rel: string) => {
    for (const e of readdirSync(path.join(wurzel, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) lauf(r);
      else if (e.isFile()) { const st = statSync(path.join(wurzel, r)); raus.set(r, { mtime: st.mtimeMs, groesse: st.size }); }
    }
  };
  if (existsSync(wurzel)) lauf('');
  return raus;
}
function hash(datei: string): Promise<string> {
  return new Promise((ok, fehler) => {
    const h = createHash('sha256');
    createReadStream(datei).on('data', (d) => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', fehler);
  });
}

async function dateienVergleichen(archivWurzel: string, archivZeit: Date): Promise<Dateivergleich> {
  const archiv = dateienListen(archivWurzel);
  const live = dateienListen(ARTIFACTS);
  const grenze = archivZeit.getTime();
  const v: Dateivergleich = { imArchiv: archiv.size, gleich: 0, spaeterGeaendert: 0, seitherWeg: 0, abweichend: [], fehlen: [], neuNachSicherung: 0 };
  for (const [rel, a] of archiv) {
    const l = live.get(rel);
    if (!l) { v.seitherWeg++; continue; }
    if (l.mtime > grenze) { v.spaeterGeaendert++; continue; }
    const gleich = a.groesse === l.groesse && await hash(path.join(archivWurzel, rel)) === await hash(path.join(ARTIFACTS, rel));
    if (gleich) v.gleich++; else v.abweichend.push(rel);
  }
  for (const [rel, l] of live) {
    if (archiv.has(rel) || istMedienpfad(rel)) continue;
    if (l.mtime > grenze) v.neuNachSicherung++; else v.fehlen.push(rel);
  }
  return v;
}

function melde(bereich: string, b: Befund): void { befunde.push({ bereich, b }); }

async function lauf(arbeit: string): Promise<void> {
  if (!POSTGRES_URL) throw new Error('POSTGRES_URL fehlt');
  if (!BORG_BASIS) throw new Error(`Borg-Adresse nicht lesbar (BORG_REPO in ${SICHERUNGSSKRIPT})`);
  const frei = statfsSync(arbeit);
  const freiGb = (frei.bavail * frei.bsize) / 1e9;
  if (freiGb < MIN_FREI_GB) throw new Error(`nur ${Math.round(freiGb)} GB frei, nötig ${MIN_FREI_GB}`);

  stufe = 'borg check';
  for (const reihe of ['daily', 'weekly', 'monthly']) {
    borg(['check', `${BORG_BASIS}/${reihe}`]);
    const anzahl = borg(['list', '--short', `${BORG_BASIS}/${reihe}`]).split('\n').filter(Boolean).length;
    details.push(`- borg check ${reihe}: ohne Befund, ${anzahl} Archive`);
  }
  melde('Bestand', { status: 'ok', text: 'borg check daily, weekly, monthly ohne Befund' });

  stufe = 'Archiv wählen';
  const [name, zeitText] = borg(['list', '--last', '1', '--format', '{archive}\t{time:%Y-%m-%dT%H:%M:%S}{NL}', `${BORG_BASIS}/daily`]).trim().split('\t');
  const archivZeit = new Date(`${zeitText}Z`); // Server läuft auf UTC, borg gibt Ortszeit aus
  const alter = archivAlter(archivZeit, new Date());
  melde('Archiv', { status: alter.status, text: `${name}: ${alter.text}` });
  if (alter.status === 'fehler') return;

  stufe = 'Archiv holen';
  const inhalt = borg(['list', '--short', `${BORG_BASIS}/daily::${name}`]).split('\n');
  const dumpOc = inhalt.find((p) => /^tmp\/openclaw-backup\.[^/]+\/openclaw_core\.pgdump$/.test(p));
  const dumpN8n = inhalt.find((p) => /^tmp\/openclaw-backup\.[^/]+\/n8n-postgres-[0-9-]+\.dump$/.test(p));
  const ablageRel = ARTIFACTS.replace(/^\//, '');
  if (!dumpOc) throw new Error('Dump openclaw_core fehlt im Archiv');
  borg(['extract', `${BORG_BASIS}/daily::${name}`, dumpOc, ...(dumpN8n ? [dumpN8n] : []), ablageRel], arbeit);

  stufe = 'openclaw_core einspielen';
  probeDbEntfernen();
  const dumpPfad = path.join(arbeit, dumpOc);
  const liste = sh('pg_restore', ['-l', dumpPfad]);
  const imDump = liste.split('\n').filter((z) => z.includes(' TABLE DATA ')).length;
  const listeDatei = path.join(arbeit, 'liste.txt');
  writeFileSync(listeDatei, liste.split('\n').filter((z) => !/ EXTENSION .* vector|COMMENT - EXTENSION vector/.test(z)).join('\n'));
  psql(POSTGRES_URL, `create database ${DB_OC}`);
  if (/ EXTENSION .* vector/.test(liste)) containerPsql(DB_OC, 'create extension vector;');
  const t0 = Date.now();
  sh('pg_restore', ['--no-owner', '--no-acl', '--exit-on-error', '-L', listeDatei, '-d', urlFuer(DB_OC), dumpPfad],
    { env: { ...process.env, PGOPTIONS: '-c max_parallel_maintenance_workers=0' } });
  const dauer = Math.round((Date.now() - t0) / 1000);
  const probeUrl = urlFuer(DB_OC);
  const probeTabellen = tabellenListe((s) => psql(probeUrl, s));
  const eing = tabellenEingespielt(imDump, probeTabellen.length);
  melde('Datenbank', { status: eing.status, text: `openclaw_core in ${dauer} s: ${eing.text}` });
  const ungueltig = Number(psql(probeUrl, 'select count(*) from pg_index where not indisvalid'));
  if (ungueltig) melde('Datenbank', { status: 'fehler', text: `${ungueltig} ungültige Indizes nach dem Einspielen` });

  stufe = 'openclaw_core vergleichen';
  const ob = objekte(POSTGRES_URL);
  const os = objekte(probeUrl);
  melde('Datenbank', objekteVergleichen(ob, os));
  details.push(`- Objekte (Betrieb/Sicherung): ${Object.keys(os).map((k) => `${k} ${ob[k] ?? 0}/${os[k]}`).join(', ')}`);
  const betriebTabellen = new Set(tabellenListe((s) => psql(POSTGRES_URL, s)));
  const zb = zeilenJeTabelle((s) => psql(POSTGRES_URL, s), probeTabellen.filter((t) => betriebTabellen.has(t)));
  const zs = zeilenJeTabelle((s) => psql(probeUrl, s), probeTabellen);
  const zeilen: Tabellenzeilen[] = probeTabellen.map((t) => {
    const betrieb = zb.get(t) ?? 0;
    const sicherung = zs.get(t) ?? 0;
    return { tabelle: t, betrieb, sicherung, neuerAlsSicherung: betrieb > sicherung ? neuerAls(t, archivZeit) : 0 };
  });
  const zbw = zeilenBewerten(zeilen);
  melde('Datenbank', {
    status: zbw.status,
    text: `Zeilen ${zahl(zbw.sicherung)} in der Sicherung, ${zahl(zbw.betrieb)} im Betrieb; ${zbw.erklaert.length} Tabellen durch spätere Einträge erklärt`
      + (zbw.unerklaert.length ? `; unerklärt: ${zbw.unerklaert.join(', ')}` : '')
      + (zbw.weniger.length ? `; im Betrieb weniger: ${zbw.weniger.join(', ')}` : ''),
  });
  if (probeTabellen.includes('public.hd_wissen')) {
    const treffer = Number(psql(probeUrl, `select count(*) from (select id from hd_wissen where embedding is not null order by embedding <=> (select embedding from hd_wissen where embedding is not null limit 1) limit 5) x`));
    melde('Datenbank', { status: treffer > 0 ? 'ok' : 'hinweis', text: `Vektorsuche im Wissensspeicher: ${treffer} Treffer` });
  }

  stufe = 'n8n einspielen';
  if (!dumpN8n) melde('n8n', { status: 'hinweis', text: 'kein n8n-Dump im Archiv (Sicherungslauf meldete ihn als fehlgeschlagen)' });
  else {
    const n8nPfad = path.join(arbeit, dumpN8n);
    const n8nImDump = sh('pg_restore', ['-l', n8nPfad]).split('\n').filter((z) => z.includes(' TABLE DATA ')).length;
    sh('docker', ['exec', CONTAINER, 'createdb', '-U', 'postgres', '-O', 'n8n', DB_N8N]);
    // pg_restore im Container liest den Dump über stdin (der Dump ist klein, < 1 MB).
    sh('docker', ['exec', '-i', CONTAINER, 'pg_restore', '-U', 'postgres', '--no-owner', '--role=n8n', '--exit-on-error', '-d', DB_N8N], { input: readFileSync(n8nPfad) });
    melde('n8n', tabellenEingespielt(n8nImDump, tabellenListe((s) => containerPsql(DB_N8N, s)).length));
  }

  stufe = 'Ablage vergleichen';
  const dv = await dateienVergleichen(path.join(arbeit, ablageRel), archivZeit);
  melde('Ablage', dateienBewerten(dv));
}

function reportSchreiben(status: Status, grund?: string): void {
  const dauerMin = Math.max(1, Math.round((Date.now() - START) / 60000));
  const kurz = befunde.filter((x) => x.b.status !== 'ok').map((x) => `${x.bereich}: ${x.b.text}`);
  const ergebnis = (status === 'ok'
    ? ['Archiv', 'Datenbank', 'Ablage'].map((b) => befunde.filter((x) => x.bereich === b).pop()).filter((x) => x !== undefined).map((x) => `${x.bereich}: ${x.b.text}`)
    : grund ? [grund, ...kurz] : kurz).slice(0, 3).map((t) => JSON.stringify(t.slice(0, 160)));
  const titel = { ok: 'Wiederherstellungstest Borg bestanden', hinweis: 'Wiederherstellungstest Borg mit Hinweis', fehler: 'Wiederherstellungstest Borg FEHLGESCHLAGEN' }[status];
  const z = [
    '---',
    `titel: ${titel}`,
    `status: ${status}`,
    `aufgabe: ${status === 'fehler' && grund ? `Monatlicher Wiederherstellungstest; abgebrochen bei „${stufe}“` : 'Monatlicher Wiederherstellungstest der Borg-Sicherung'}`,
    `ergebnis: [ ${ergebnis.join(', ')} ]`,
    'aktion: keine',
    'tests: n/a',
    'rote_zone: nein',
    `dauer_min: ${dauerMin}`,
    '---',
    `# ${titel} – ${HEUTE}`,
    '',
    'AUTO · Timer `wiederherstellung-probe` (monatlich am 2., 06:00 Berlin) · Verfahren: Systemhandbuch 4.6',
    '',
    '## Befunde',
    '| Bereich | Status | Befund |',
    '|---|---|---|',
    ...befunde.map((x) => `| ${x.bereich} | ${x.b.status} | ${x.b.text.replace(/\|/g, '/')} |`),
    ...(grund ? [`| ${stufe} | fehler | ${grund.replace(/\|/g, '/')} |`] : []),
    '',
    '## Einzelheiten',
    ...details,
    '',
    'Gegenüber dem Betrieb nur gelesen; Probe-Datenbanken und der geholte Ordner sind entfernt.',
    status === 'fehler' ? '\nBei „fehler“ prüft cc die Ursache; die Sicherung gilt bis dahin als nicht belegt.' : '',
    '',
    'Push: entfällt (kein Commit)',
    'Rote Zone berührt: nein',
    'Rückweg: entfällt (nichts geändert)',
    '',
    'Owner-Aktion: keine.',
    '',
  ];
  mkdirSync(path.dirname(REPORT), { recursive: true });
  writeFileSync(REPORT, z.join('\n'), 'utf8');
}

async function main(): Promise<void> {
  const basis = path.join(homedir(), '.cache');
  mkdirSync(basis, { recursive: true });
  const arbeit = mkdtempSync(path.join(basis, 'wiederherstellung-probe-'));
  let fehlerGrund: string | undefined;
  try {
    await lauf(arbeit);
  } catch (e) {
    const err = e as { message?: string; stderr?: string };
    const roh = `${err.message ?? String(e)}${err.stderr ? ` – ${String(err.stderr).trim().split('\n').slice(-2).join(' ')}` : ''}`;
    // Anmeldeadresse der Storage Box und Datenbank-URL nicht in den Report (C5).
    const borgHost = BORG_BASIS.match(/^ssh:\/\/(?:[^@/]+@)?([^:/]+)/)?.[1] ?? '';
    fehlerGrund = [BORG_BASIS, POSTGRES_URL, borgHost].filter(Boolean).reduce((t, geheim) => t.split(geheim).join('…'), roh)
      .replace(/postgres(ql)?:\/\/[^\s]+/g, 'postgres://…').replace(/\s+/g, ' ').slice(0, 400);
  } finally {
    try { probeDbEntfernen(); } catch { /* Name-Schutz greift nur bei Programmierfehler */ }
    if (lstatSync(arbeit).isDirectory() && path.dirname(arbeit) === basis) rmSync(arbeit, { recursive: true, force: true });
  }
  const status = fehlerGrund ? 'fehler' : gesamt(befunde.map((x) => x.b.status));
  reportSchreiben(status, fehlerGrund);
  console.log(`${status} → ${REPORT}`);
  if (status === 'fehler') process.exit(1);
}

await main();
