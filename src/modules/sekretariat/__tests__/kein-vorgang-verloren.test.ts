/**
 * Messlatte (Umbauplan Stufe 0), Abnahmekriterium „System läuft“ Punkt 5 — Owner 14.12.2026 12:13/12:14:
 * „Es ist ja auch richtig, dass am schluss kein Vorgang verloren geht und zur Not immer wieder darauf
 * zurückgreifen kann.“ → „Ja“ (als ausdrückliches Abnahmekriterium).
 *
 *   5. Kein Vorgang geht verloren: Jeder Vorgang – auch erledigt, ruhend, abgelegt oder automatisch
 *      geschlossen – bleibt mit Akte und Ereignisverlauf erhalten, ist im Dashboard auffindbar und kann
 *      vom Owner wieder geöffnet werden.
 *
 * Geprüft gegen eine frische Test-Datenbank (C1) für alle sechs Status und den Altbestand „wartet ohne Termin“:
 *   A  erhalten: Akte (Elemente) und Verlauf bleiben; der Verlauf ist nur anhängbar, ein Vorgang mit Verlauf
 *      lässt sich nicht löschen (Fremdschlüssel ohne Kaskade), und kein Code außer Tests löscht Vorgänge, Schritte oder Ereignisse.
 *   B  auffindbar: Ansicht „Alle“ und die Suche finden jeden Status.
 *   C  wieder zu öffnen: Server („aufwecken“ als Owner) und Dashboard-Knopf „Wieder öffnen“.
 *
 * Die zwei Lücken aus report-abnahmekriterium-kein-vorgang-verloren-20261214T1135Z (Knopf fehlte bei abgelegt und
 * wartet ohne Termin) sind seit 14.12.2026 geschlossen (Owner 12:28 „Ja“); die `test.failing` sind normale Tests.
 */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import { erlaubteOwnerAktionen } from '../uebergaenge.js';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { setupTestDb } from './test-db-setup.js';

let cleanup: () => Promise<void>;
let akte: typeof import('../akte.js');
let sp: typeof import('../speicher.js');
let db: typeof import('../../../shared/db/index.js');
const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-verloren-'));
const u = { zustand: path.join(wurzel, 'zustand'), inboxDir: path.join(wurzel, 'inbox'), jetzt: new Date('2026-12-14T12:00:00Z') };
const repo = path.join(import.meta.dir, '../../../..');

/* Je Status ein Vorgang; „erledigt“ zweimal: von Hand und automatisch geschlossen (Schlussregel). */
const FAELLE: { kurz: string; status: string; extra?: Record<string, unknown> }[] = [
  { kurz: 'MG24-Verloren-Offen', status: 'offen' },
  { kurz: 'MG24-Verloren-Freigegeben', status: 'freigegeben' },
  { kurz: 'MG24-Verloren-Wartet', status: 'wartet', extra: { warten: { worauf: 'Zahlung Mieter', termin: '2026-12-20', gesetzt: '2026-12-14T08:00:00.000Z' } } },
  { kurz: 'MG24-Verloren-Ruhend', status: 'ruhend', extra: { ruhen: { bedingung: 'bis Abrechnung da', wiedervorlage: '2027-01-10' } } },
  { kurz: 'MG24-Verloren-Erledigt', status: 'erledigt' },
  { kurz: 'MG24-Verloren-Auto', status: 'erledigt', extra: { abschluss: { quelle: 'regel', text: 'Zahlung und Buchung stehen, Beträge passen' } } },
  { kurz: 'MG24-Verloren-Abgelegt', status: 'abgelegt' },
  { kurz: 'MG24-Verloren-AltWartet', status: 'wartet' },   // Altbestand: wartet ohne Termin (9 Stück am 14.12.2026)
];
const kennungVon = (i: number) => `v-0000f${String(i).padStart(3, '0')}`;

beforeAll(async () => {
  const setup = await setupTestDb();
  cleanup = setup.cleanup;
  const p = new pg.Pool({ connectionString: process.env.POSTGRES_URL });
  await p.query(fs.readFileSync(path.join(repo, 'src/shared/migrations/001_core_tables.sql'), 'utf-8'));
  const v023 = fs.readFileSync(path.join(repo, 'src/modules/assets/migrations/V023__assets_foundation.sql'), 'utf-8');
  await p.query(v023.match(/CREATE TABLE IF NOT EXISTS approval_tokens \([\s\S]*?\);/)![0]);
  await p.end();
  process.env.SEKRETARIAT_SPEICHER = 'db';
  akte = await import('../akte.js');
  sp = await import('../speicher.js');
  db = await import('../../../shared/db/index.js');
  const vorgaenge = FAELLE.map((f, i) => ({
    kennung: kennungVon(i), kurz: f.kurz, titel: `Titel ${f.kurz}`, objekt: 'MG24', status: f.status,
    erstellt: '2026-11-01T08:00:00.000Z', aktualisiert: '2026-12-01T08:00:00.000Z', frist: null,
    vorschlag: 'b', naechsterSchritt: 'Fakten ablegen', begruendung: 'Test', elemente: [`e-${kennungVon(i)}`], absender: 'B', ...f.extra,
  })) as any[];
  const elemente = Object.fromEntries(FAELLE.map((_, i) => [`e-${kennungVon(i)}`, {
    kennung: `e-${kennungVon(i)}`, typ: 'mail', quelle: 'm365', datum: '2026-11-25T08:00:00.000Z', titel: 'Betreff', von: 'a@b.de',
    status: 'vorschlag', kette: {}, netz: [], vorgang: kennungVon(i), begruendung: 'x', beleg: 'id',
    bewertung: { art: 'info', vorschlag: 'b', naechsterSchritt: 'x', fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] } },
  }])) as any;
  await sp.schreibeAlles(db as any, { vorgaenge, elemente });
  /* Ein Owner-Kommentar je Vorgang: der Verlauf, der erhalten bleiben muss. */
  for (const f of FAELLE) await akte.ereignis(f.kurz, { art: 'kommentar', text: `Notiz zu ${f.kurz}` }, 'owner', u);
});

afterAll(async () => {
  delete process.env.SEKRETARIAT_SPEICHER;
  fs.rmSync(wurzel, { recursive: true, force: true });
  if (cleanup) await cleanup();
});

describe('A — erhalten', () => {
  test('jeder Status: Akte mit Element und Verlauf mit dem Owner-Kommentar', async () => {
    for (const f of FAELLE) {
      const d = await akte.detail(f.kurz);
      expect(d, f.kurz).not.toBeNull();
      expect(d!.vorgang.status).toBe(f.status);
      expect(d!.vorgang.elemente.length).toBeGreaterThan(0);
      expect(JSON.stringify(d!.zeitleiste)).toContain(`Notiz zu ${f.kurz}`);
    }
  });
  test('Verlauf ist nur anhängbar, ein Vorgang mit Verlauf lässt sich nicht löschen', async () => {
    const p = new pg.Pool({ connectionString: process.env.POSTGRES_URL });
    try {
      await expect(p.query(`UPDATE sek_ereignisse SET text = 'x' WHERE vorgang = $1`, [kennungVon(6)])).rejects.toThrow(/nur anhängbar/);
      /* Fremdschlüssel ohne Kaskade (NO ACTION, wie im Betrieb): Ein Vorgang mit Verlauf lässt sich nicht löschen. */
      await expect(p.query(`DELETE FROM sek_vorgaenge WHERE id = $1`, [kennungVon(6)])).rejects.toThrow(/foreign key|nur anhängbar/);
    } finally { await p.end(); }
  });
  test('kein Code außer Tests löscht Vorgänge, Schritte oder Ereignisse', () => {
    const treffer: string[] = [];
    const lauf = (dir: string) => {
      for (const n of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, n.name);
        if (n.isDirectory()) { if (!['node_modules', '__tests__', 'dist'].includes(n.name)) lauf(p); continue; }
        if (!/\.(ts|js|sql)$/.test(n.name)) continue;
        const s = fs.readFileSync(p, 'utf-8');
        if (/DELETE\s+FROM\s+sek_(vorgaenge|schritte|ereignisse)\b/i.test(s) || /TRUNCATE[^;]*sek_(vorgaenge|schritte|ereignisse)\b/i.test(s)) treffer.push(path.relative(repo, p));
      }
    };
    lauf(path.join(repo, 'src'));
    lauf(path.join(repo, 'scripts'));
    expect(treffer).toEqual([]);
  });
});

describe('B — im Dashboard auffindbar', () => {
  test('Ansicht „Alle“ und Suche finden jeden Status; erledigt, automatisch geschlossen und abgelegt stehen unter „Erledigt“', async () => {
    const alle = await akte.liste({ ansicht: 'alle' }, u.jetzt);
    const erledigt = await akte.liste({ ansicht: 'erledigt' }, u.jetzt);
    for (const f of FAELLE) {
      expect(alle.vorgaenge.map((z: any) => z.kurz), f.kurz).toContain(f.kurz);
      const s = await akte.liste({ ansicht: 'alle', suche: f.kurz } as any, u.jetzt);
      expect(s.vorgaenge.map((z: any) => z.kurz), `Suche ${f.kurz}`).toContain(f.kurz);
      if (['erledigt', 'abgelegt'].includes(f.status)) expect(erledigt.vorgaenge.map((z: any) => z.kurz)).toContain(f.kurz);
    }
  });
});

/* Bedingung des Knopfs „Wieder öffnen“ aus executive-dashboard/public/js/sekretariat.js (Detailansicht). */
const dashboardJs = path.join(repo, '../executive-dashboard/public/js/sekretariat.js');
function knopfWiederOeffnen(): (v: any) => boolean {
  const s = fs.readFileSync(dashboardJs, 'utf-8');
  const m = s.match(/\$\{([^{}]+?) \? `<button[^`]*data-art="aufwecken"[^`]*>Wieder öffnen<\/button>`/);
  if (!m) throw new Error('Knopf „Wieder öffnen“ im Dashboard nicht gefunden');
  /* Umbau Stufe 2: Der Knopf hängt zusätzlich an der Übergangstabelle (sekDarf + aktionen aus erlaubteOwnerAktionen) —
     geprüft wird Dashboard und Tabelle zusammen, so wie der Owner den Knopf sieht. */
  const a = s.indexOf('function sekDarf');
  const sekDarf = new Function(s.slice(a, s.indexOf('\n}\n', a) + 2) + '\nreturn sekDarf;')();
  const f = new Function('v', 'd', 'sekDarf', `return !!(${m[1]});`);
  return (v: any) => f(v, { aktionen: erlaubteOwnerAktionen(v.status) }, sekDarf) as boolean;
}
const geschlossen = (status: string) => !['offen', 'freigegeben'].includes(status);  // offen/freigegeben sind offen, nichts zu öffnen

describe('C — vom Owner wieder zu öffnen', () => {
  test('Server: „Wieder öffnen“ (aufwecken) als Owner führt jeden geschlossenen Status auf offen, der Verlauf bleibt', async () => {
    for (const f of FAELLE.filter((x) => geschlossen(x.status))) {
      const r: any = await akte.ereignis(f.kurz, { art: 'aufwecken' }, 'owner', u);
      expect(r.status, f.kurz).toBe('offen');
      const d = await akte.detail(f.kurz);
      expect(JSON.stringify(d!.zeitleiste)).toContain(`Notiz zu ${f.kurz}`);
    }
  });
  /* Lücken 1 und 2 geschlossen (Owner 14.12.2026 12:28 „Ja“): auch abgelegt und wartet ohne Termin (Altbestand). */
  test('Dashboard: Knopf „Wieder öffnen“ bei jedem geschlossenen Status — auch abgelegt und wartet ohne Termin', () => {
    const zeigt = knopfWiederOeffnen();
    for (const f of FAELLE.filter((x) => geschlossen(x.status))) {
      expect(zeigt({ status: f.status, ...f.extra }), f.kurz).toBe(true);
    }
    expect(zeigt({ status: 'abgelegt' })).toBe(true);
    expect(zeigt({ status: 'wartet' })).toBe(true);
    /* Offen und freigegeben haben nichts zu öffnen. */
    expect(zeigt({ status: 'offen' })).toBe(false);
    expect(zeigt({ status: 'freigegeben' })).toBe(false);
  });
});
