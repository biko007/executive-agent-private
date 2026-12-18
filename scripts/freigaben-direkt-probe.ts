/**
 * Probelauf „Freigaben direkt“ (Owner-Freigabe 17.12.2026 19:32, Bedingung 5): die bisher von cc ausgeführten
 * Freigaben über den NEUEN Weg nachspielen — ohne Schreibwirkung auf den Bestand — und mit dem vergleichen, was cc tat.
 *
 * Phase 1 (Produktiv-DB, nur SELECT über einen eigenen Pool): je Übergabe an cc den Stand zur Zeit der Freigabe
 *   nachbauen — Schritt und Vorschlag aus dem gespeicherten Freigabeinhalt, Zahlung/Buchung/Elemente nur, wenn sie
 *   damals schon da waren, Owner-Hinweise zwischen Vorschlag und Freigabe, Status vor der Freigabe aus dem
 *   Übergangsprotokoll. Ergebnis von cc: Report-Status und ob der Vorgang danach durch cc erledigt wurde.
 * Phase 2 (frische Test-DB openclaw_test_sek_*, C1-Guard): alle Fälle anlegen und über akte.vorschau + akte.freigeben
 *   spielen (echter Schreibweg, echte Prüfungen), Status, Felder und Ereignisse auslesen, Test-DB wieder löschen.
 *
 * Aufruf: bun run scripts/freigaben-direkt-probe.ts [--letzte 50] [--json <datei>]
 * Ausgabe: Tabelle auf stdout, Einzelergebnisse als JSON (ohne Mailtexte).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { einfacheFreigabe } from '../src/modules/sekretariat/direkt.js';

const arg = (n: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const LETZTE = Number(arg('--letzte') ?? 50);
const JSON_AUS = arg('--json');

function prodUrl(): string {
  if (process.env.POSTGRES_URL) return process.env.POSTGRES_URL;
  const m = fs.readFileSync(path.join(os.homedir(), '.config', 'openclaw', 'env'), 'utf-8').match(/^POSTGRES_URL=(.+)$/m);
  if (!m) throw new Error('POSTGRES_URL fehlt');
  return m[1];
}

interface Fall {
  nr: number; vorgang: string; schritt: number; zeit: string; erstellt: string;
  inhalt: any; v: any; elemente: any[]; hinweise: Array<{ art: string; kanal: string; text: string; zeit: string }>;
  andere: Array<{ art: string; status: string }>;
  cc: { reportStatus: string | null; erledigtDurchCc: boolean; titel: string | null };
}

// ── Phase 1: lesen ─────────────────────────────────────────────────────
async function lesen(): Promise<Fall[]> {
  const p = new pg.Pool({ connectionString: prodUrl() });
  try {
    await p.query('SET default_transaction_read_only = on');
    const { rows: ueb } = await p.query(
      `SELECT u.vorgang, u.schritt, u.zeit, s.inhalt, s.erstellt_at,
              (SELECT e.daten FROM sek_ereignisse e WHERE e.schritt = u.schritt AND e.art = 'ergebnis' ORDER BY e.zeit DESC LIMIT 1) ergebnis,
              (SELECT x.daten->>'von' FROM sek_ereignisse x WHERE x.vorgang = u.vorgang AND x.akteur = 'uebergaenge'
                 AND x.daten->>'nach' = 'freigegeben' AND x.zeit BETWEEN u.zeit - interval '1 minute' AND u.zeit + interval '1 minute' LIMIT 1) von,
              (SELECT min(n.zeit) FROM sek_ereignisse n WHERE n.vorgang = u.vorgang AND n.art = 'uebergabe' AND n.zeit > u.zeit) naechste
         FROM sek_ereignisse u JOIN sek_schritte s ON s.id = u.schritt
        WHERE u.art = 'uebergabe' AND s.art = 'freigabe' ORDER BY u.zeit`);
    const faelle: Fall[] = [];
    for (const [i, r] of ueb.entries()) {
      const zeit = new Date(r.zeit).toISOString();
      const bis = r.naechste ? new Date(r.naechste).toISOString() : new Date(Date.parse(zeit) + 3 * 86400_000).toISOString();
      const { rows: [vr] } = await p.query(`SELECT daten FROM sek_vorgaenge WHERE id = $1`, [r.vorgang]);
      if (!vr) continue;
      const v = structuredClone(vr.daten);
      /* Stand zur Zeit der Freigabe: was danach kam, gab es noch nicht. */
      v.naechsterSchritt = r.inhalt.naechsterSchritt; v.vorschlag = r.inhalt.vorschlag;
      v.status = r.von ?? 'offen';
      if (v.zahlung?.gesehen && v.zahlung.gesehen > zeit) delete v.zahlung;
      if (v.buchung && (v.buchung.nachgezogen ?? v.buchung.zeit ?? '') > zeit) delete v.buchung;
      v.fristen = (v.fristen ?? []).filter((f: any) => !f.angelegt || f.angelegt <= zeit).map((f: any) => (f.erledigt && f.erledigt > zeit ? { ...f, erledigt: undefined } : f));
      delete v.warten; delete v.ruhen; delete v.wartetAuf;
      const { rows: el } = await p.query(`SELECT daten FROM sek_elemente WHERE vorgang = $1`, [r.vorgang]);
      const elemente = el.map((x) => x.daten).filter((e: any) => !e.datum || e.datum <= zeit);
      const { rows: h } = await p.query(
        `SELECT art, kanal, text, zeit FROM sek_ereignisse WHERE vorgang = $1 AND art IN ('kommentar','anweisung') AND kanal IN ('dashboard','telegram')
            AND akteur <> 'cc' AND text IS NOT NULL AND zeit > $2 AND zeit < $3`, [r.vorgang, r.erstellt_at, r.zeit]);
      const { rows: an } = await p.query(
        `SELECT art FROM sek_schritte WHERE vorgang = $1 AND id <> $2 AND art IN ('aufgabe','rueckfrage') AND erstellt_at < $3 AND updated_at > $3`, [r.vorgang, r.schritt, r.zeit]);
      /* Was cc tat: Report-Status und ob der Vorgang im Fenster bis zur nächsten Übergabe durch cc erledigt wurde. */
      const { rows: zu } = await p.query(
        `SELECT 1 FROM sek_ereignisse WHERE vorgang = $1 AND akteur = 'uebergaenge' AND daten->>'nach' = 'erledigt' AND daten->>'erlaubt' = 'true'
            AND daten->>'akteur' IN ('cc','korrektur') AND zeit > $2 AND zeit < $3 LIMIT 1`, [r.vorgang, r.zeit, bis]);
      const { rows: ab } = await p.query(
        `SELECT 1 FROM sek_ereignisse WHERE vorgang = $1 AND art = 'abschluss' AND akteur IN ('sekretariat','cc') AND zeit > $2 AND zeit < $3
            AND (text LIKE 'cc-Report%' OR kanal = 'agent' OR akteur = 'cc') LIMIT 1`, [r.vorgang, r.zeit, bis]);
      faelle.push({
        nr: i + 1, vorgang: r.vorgang, schritt: r.schritt, zeit, erstellt: new Date(r.erstellt_at).toISOString(), inhalt: r.inhalt, v, elemente,
        hinweise: h.map((x) => ({ art: x.art, kanal: x.kanal, text: x.text, zeit: new Date(x.zeit).toISOString() })),
        andere: an.map((x) => ({ art: x.art, status: 'offen' })),
        cc: { reportStatus: r.ergebnis?.status ?? null, erledigtDurchCc: zu.length > 0 || ab.length > 0, titel: r.ergebnis?.titel ?? null },
      });
    }
    return faelle;
  } finally { await p.end(); }
}

// ── Phase 2: nachspielen in der Test-DB ─────────────────────────────────
async function nachspielen(faelle: Fall[]) {
  process.env.OPENCLAW_TEST = '1';
  process.env.SEKRETARIAT_SPEICHER = 'db';
  const { setupTestDb } = await import('../src/modules/sekretariat/__tests__/test-db-setup.js');
  const setup = await setupTestDb();
  const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-probe-'));
  const ergebnisse: any[] = [];
  try {
    const p = new pg.Pool({ connectionString: process.env.POSTGRES_URL });
    const repo = path.join(import.meta.dir, '..');
    await p.query(fs.readFileSync(path.join(repo, 'src/shared/migrations/001_core_tables.sql'), 'utf-8'));
    const v023 = fs.readFileSync(path.join(repo, 'src/modules/assets/migrations/V023__assets_foundation.sql'), 'utf-8');
    await p.query(v023.match(/CREATE TABLE IF NOT EXISTS approval_tokens \([\s\S]*?\);/)![0]);
    await p.end();
    const sp = await import('../src/modules/sekretariat/speicher.js');
    const db = await import('../src/shared/db/index.js');
    const akte = await import('../src/modules/sekretariat/akte.js');
    const { canonicalHash } = await import('../src/util/canonical.js');

    /* Jeder Fall als eigener Vorgang (derselbe Vorgang kann mehrmals freigegeben worden sein). */
    const vorgaenge: any[] = [];
    const elemente: Record<string, any> = {};
    for (const f of faelle) {
      const id = `${f.vorgang}-p${f.nr}`;
      const els = f.elemente.map((e) => ({ ...e, kennung: `${e.kennung}-p${f.nr}`, vorgang: id }));
      for (const e of els) elemente[e.kennung] = e;
      vorgaenge.push({ ...f.v, kennung: id, kurz: `${f.v.kurz ?? f.vorgang}-p${f.nr}`, kurzFrueher: undefined, elemente: els.map((e) => e.kennung) });
    }
    await sp.schreibeAlles(db as any, { vorgaenge, elemente });
    for (const f of faelle) {
      const id = `${f.vorgang}-p${f.nr}`;
      const inhalt = { ...f.inhalt, vorgang: id };
      const { rows: [s] } = await db.query(`INSERT INTO sek_schritte (vorgang, art, inhalt, inhalt_hash, erstellt_at) VALUES ($1,'freigabe',$2::jsonb,$3,$4) RETURNING id`,
        [id, JSON.stringify(inhalt), canonicalHash(inhalt), f.erstellt]);
      for (const a of f.andere) await db.query(`INSERT INTO sek_schritte (vorgang, art, inhalt, inhalt_hash) VALUES ($1,$2,'{}'::jsonb,'x')`, [id, a.art]);
      for (const h of f.hinweise) await db.query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, zeit) VALUES ($1,$2,$3,'owner',$4,$5)`, [id, h.art, h.kanal, h.text, h.zeit]);
      const u = { zustand: path.join(wurzel, 'zustand'), inboxDir: path.join(wurzel, 'inbox'), jetzt: new Date(f.zeit), index: null };
      const sitzung = { sessionId: `probe-${f.nr}`, actor: 'dashboard:biko' };
      let r: any; let fehler: string | null = null;
      try {
        const vs = await akte.vorschau(id, s.id, sitzung);
        r = await akte.freigeben(id, s.id, vs.token, vs.body, sitzung, u as any);
      } catch (e: any) { fehler = `${e.code ?? ''} ${e.message}`.trim(); }
      const { rows: [nach] } = await db.query(`SELECT status, daten->>'verweis' verweis FROM sek_vorgaenge WHERE id = $1`, [id]);
      const { rows: sch } = await db.query(`SELECT status FROM sek_schritte WHERE id = $1`, [s.id]);
      const { rows: ev } = await db.query(`SELECT art, kanal, akteur FROM sek_ereignisse WHERE vorgang = $1 AND zeit >= $2 ORDER BY id`, [id, f.zeit]);
      ergebnisse.push({
        nr: f.nr, vorgang: f.vorgang, zeit: f.zeit.slice(0, 16), vorschlag: f.inhalt.vorschlag,
        einfach: einfacheFreigabe(f.inhalt)?.regel ?? null, schritt: String(f.inhalt.naechsterSchritt ?? '').replace(/\s+/g, ' ').slice(0, 140),
        neu: { direkt: !!r?.direkt, fehlt: r?.direktFehlt ?? [], status: nach?.status, schritt: sch[0]?.status, verweis: nach?.verweis ?? null,
          ereignisse: ev.map((e: any) => `${e.art}${e.akteur === 'uebergaenge' ? '(Übergang)' : ''}`), fehler },
        cc: f.cc,
      });
    }
  } finally {
    await setup.cleanup();
    fs.rmSync(wurzel, { recursive: true, force: true });
  }
  return ergebnisse;
}

// ── Vergleich ──────────────────────────────────────────────────────────
function vergleich(e: any): { urteil: 'gleich' | 'abweichung'; grund: string } {
  if (e.neu.fehler) return { urteil: 'abweichung', grund: `Fehler im neuen Weg: ${e.neu.fehler}` };
  if (!e.neu.direkt) return { urteil: 'gleich', grund: e.einfach ? `an cc wie bisher (es fehlt: ${e.neu.fehlt.join('; ')})` : 'Arbeit → an cc wie bisher' };
  if (e.cc.erledigtDurchCc && e.cc.reportStatus === 'ok') return { urteil: 'gleich', grund: 'direkt erledigt = cc erledigte mit Report ok' };
  return { urteil: 'abweichung', grund: `direkt erledigt, cc dagegen Report ${e.cc.reportStatus ?? 'fehlt'}${e.cc.erledigtDurchCc ? ' (trotzdem erledigt)' : ', nicht erledigt'}` };
}

const faelle = await lesen();
const ergebnisse = (await nachspielen(faelle)).map((e) => ({ ...e, ...vergleich(e) }));
const einfach = ergebnisse.filter((e) => e.einfach);
const probe = einfach.slice(-LETZTE);
const zaehl = (l: any[], f: (x: any) => boolean) => l.filter(f).length;
console.log(`Übergaben an cc gesamt: ${ergebnisse.length}; davon „einfach“ eingestuft: ${einfach.length}; Probe (letzte ${LETZTE}): ${probe.length}`);
console.log(`Probe: direkt ${zaehl(probe, (x) => x.neu.direkt)}, an cc ${zaehl(probe, (x) => !x.neu.direkt)}, gleich ${zaehl(probe, (x) => x.urteil === 'gleich')}, Abweichung ${zaehl(probe, (x) => x.urteil === 'abweichung')}`);
console.log(`Gegenprobe Arbeit (nicht einfach): ${ergebnisse.length - einfach.length}, davon direkt geschlossen: ${zaehl(ergebnisse, (x) => !x.einfach && x.neu.direkt)}, Fehler: ${zaehl(ergebnisse, (x) => !!x.neu.fehler)}`);
for (const e of probe) console.log(`${e.nr}\t${e.zeit}\t${e.vorgang}\t${e.vorschlag}\t${e.neu.direkt ? 'DIREKT' : 'cc'}\t${e.neu.status}\tcc:${e.cc.reportStatus}/${e.cc.erledigtDurchCc ? 'erledigt' : 'offen'}\t${e.urteil}\t${e.grund}\t| ${e.schritt.slice(0, 90)}`);
for (const e of ergebnisse.filter((x) => x.neu.fehler)) console.log(`FEHLER ${e.nr} ${e.vorgang}: ${e.neu.fehler}`);
if (JSON_AUS) fs.writeFileSync(JSON_AUS, JSON.stringify(ergebnisse, null, 1));
process.exit(0);
