/**
 * Report-Ablage — Auswahlregel und Lauf, mit Dropbox-Attrappe.
 * Es geht nie ein Aufruf nach aussen.
 */
import { describe, test, expect } from 'bun:test';
import {
  ABLAGE_QUELLE, ABLAGE_ZIEL, ablageLauf, ablageProtokoll, datumAusName, waehleAblage,
} from '../index.js';
import { createDropboxAdapter, DROPBOX_BASE, fehlerPfad } from '../../../adapters/dropbox.js';
import type { DropboxAdapter, DropboxEntry, DropboxMoveAuftrag } from '../../../adapters/dropbox.js';

/** 26.11.2026, 03:00 Berlin = 02:00 UTC. */
const JETZT = new Date('2026-11-26T02:00:00Z');

const datei = (name: string, serverModified = '2026-11-26T01:00:00Z'): DropboxEntry =>
  ({ tag: 'file', name, pathLower: '', pathDisplay: '', size: 1, serverModified });
const ordner = (name: string): DropboxEntry =>
  ({ tag: 'folder', name, pathLower: '', pathDisplay: '', size: 0, serverModified: '' });

describe('datumAusName', () => {
  test('liest JJJJMMTT aus typischen Reportnamen', () => {
    expect(datumAusName('report-nk-vergleich-70-30-20261126-1625.md')).toBe('2026-11-26');
    expect(datumAusName('report-prompt-inbox-20261027-101350.md')).toBe('2026-10-27');
    expect(datumAusName('CLAUDE-bikosoc-20260720.md')).toBe('2026-07-20');
  });
  test('ohne Datum, laengere Ziffernfolgen und unmoegliche Tage → null', () => {
    expect(datumAusName('report-gateway-restart-1257.md')).toBeNull();
    expect(datumAusName('report-x-2026112612.md')).toBeNull();
    expect(datumAusName('report-x-20261131.md')).toBeNull();
    expect(datumAusName('report-x-20261326.md')).toBeNull();
  });
});

describe('waehleAblage', () => {
  test('Datum im Namen: älter als 7 Tage wird verschoben', () => {
    const a = waehleAblage([datei('report-a-20261118-0900.md')], [], JETZT);
    expect(a.verschieben.map((k) => k.name)).toEqual(['report-a-20261118-0900.md']);
    expect(a.verschieben[0].quelle).toBe('name');
    expect(a.verschieben[0].alterTage).toBe(8);
  });

  test('7-Tage-Grenze: genau 7 Tage alt bleibt, 8 Tage geht', () => {
    const a = waehleAblage([datei('report-sieben-20261119.md'), datei('report-acht-20261118.md')], [], JETZT);
    expect(a.verschieben.map((k) => k.name)).toEqual(['report-acht-20261118.md']);
    expect(a.bleiben).toEqual([{ name: 'report-sieben-20261119.md', grund: '7 Tage alt' }]);
  });

  test('heutige Dateien bleiben — auch wenn Dropbox sie früher geändert meldet', () => {
    const a = waehleAblage([datei('report-heute-20261126-0207.md', '2026-10-01T00:00:00Z')], [], JETZT);
    expect(a.verschieben).toHaveLength(0);
    expect(a.bleiben[0].grund).toBe('0 Tage alt');
  });

  test('Datum im Namen hat Vorrang vor dem Änderungsdatum', () => {
    const a = waehleAblage([datei('report-alt-20261001.md', '2026-11-26T01:00:00Z')], [], JETZT);
    expect(a.verschieben.map((k) => k.name)).toEqual(['report-alt-20261001.md']);
  });

  test('ohne Datum im Namen zählt das Dropbox-Änderungsdatum als Berliner Tag', () => {
    const a = waehleAblage([
      datei('report-gateway-restart-1257.md', '2026-09-04T12:58:53Z'),
      datei('report-neu-ohne-datum.md', '2026-11-25T10:00:00Z'),
      // 18.11. 23:30 UTC ist in Berlin schon der 19.11. → genau 7 Tage → bleibt
      datei('report-grenze.md', '2026-11-18T23:30:00Z'),
    ], [], JETZT);
    expect(a.verschieben.map((k) => [k.name, k.quelle])).toEqual([['report-gateway-restart-1257.md', 'geaendert']]);
    expect(a.bleiben.map((b) => b.name).sort()).toEqual(['report-grenze.md', 'report-neu-ohne-datum.md']);
  });

  test('ohne Datum und ohne Änderungsdatum bleibt die Datei liegen', () => {
    const a = waehleAblage([datei('notiz.md', '')], [], JETZT);
    expect(a.verschieben).toHaveLength(0);
    expect(a.bleiben[0].grund).toBe('kein Datum bestimmbar');
  });

  test('Datum in der Zukunft bleibt', () => {
    const a = waehleAblage([datei('report-plan-20261210.md')], [], JETZT);
    expect(a.verschieben).toHaveLength(0);
    expect(a.bleiben[0].grund).toBe('Datum in der Zukunft');
  });

  test('Unterordner werden nie ausgewählt, auch mit altem Datum im Namen', () => {
    const a = waehleAblage([
      ordner('inbox'), ordner('docs'), ordner('transfer'), ordner('casameta'),
      ordner('ALTE REPORTS'), ordner('archiv-20250101'),
      datei('report-a-20261001.md'),
    ], [], JETZT);
    expect(a.ordner).toEqual(['inbox', 'docs', 'transfer', 'casameta', 'ALTE REPORTS', 'archiv-20250101']);
    expect(a.verschieben.map((k) => k.name)).toEqual(['report-a-20261001.md']);
  });

  test('Konfliktfall: Name liegt im Ziel schon (ohne Rücksicht auf Groß/klein) → bleibt liegen', () => {
    const a = waehleAblage([datei('report-a-20261001.md'), datei('report-b-20261001.md')],
      ['REPORT-A-20261001.md'], JETZT);
    expect(a.konflikte.map((k) => k.name)).toEqual(['report-a-20261001.md']);
    expect(a.verschieben.map((k) => k.name)).toEqual(['report-b-20261001.md']);
  });

  test('Laufgrenze: höchstens max Dateien, die ältesten zuerst, Rest zurückgestellt', () => {
    const a = waehleAblage([
      datei('report-c-20261010.md'), datei('report-a-20261001.md'), datei('report-b-20261005.md'),
    ], [], JETZT, { max: 2 });
    expect(a.verschieben.map((k) => k.name)).toEqual(['report-a-20261001.md', 'report-b-20261005.md']);
    expect(a.zurueckgestellt.map((k) => k.name)).toEqual(['report-c-20261010.md']);
  });
});

/** Attrappe: Ordnerinhalt nach Pfad, merkt sich jeden moveBatch-Aufruf. */
function attrappe(inhalt: Record<string, DropboxEntry[]>, konfliktBei: string[] = []) {
  const aufrufe: DropboxMoveAuftrag[][] = [];
  const adapter = {
    listFolder: async (p: string) => inhalt[p] ?? [],
    moveBatch: async (auftraege: DropboxMoveAuftrag[]) => {
      aufrufe.push(auftraege);
      return auftraege.map((a) => konfliktBei.includes(a.from)
        ? { ...a, ok: false, fehler: 'to/conflict/file' } : { ...a, ok: true });
    },
  } as unknown as DropboxAdapter;
  return { adapter, aufrufe };
}

describe('ablageLauf', () => {
  const inhalt = {
    [ABLAGE_QUELLE]: [ordner('inbox'), datei('report-a-20261001.md'), datei('report-heute-20261126.md')],
    [ABLAGE_ZIEL]: [],
  };

  test('Trockenlauf listet nur und verschiebt nichts', async () => {
    const { adapter, aufrufe } = attrappe(inhalt);
    const e = await ablageLauf({ adapter, jetzt: JETZT, trocken: true });
    expect(aufrufe).toHaveLength(0);
    expect(e.auswahl.verschieben.map((k) => k.name)).toEqual(['report-a-20261001.md']);
    expect(ablageProtokoll(e)).toContain('TROCKENLAUF');
  });

  test('scharfer Lauf: oberste Ebene → ALTE REPORTS, Name unverändert', async () => {
    const { adapter, aufrufe } = attrappe(inhalt);
    const e = await ablageLauf({ adapter, jetzt: JETZT });
    expect(aufrufe).toEqual([[{ from: '/bikosoc-reports/report-a-20261001.md', to: '/bikosoc-reports/ALTE REPORTS/report-a-20261001.md' }]]);
    expect(e.verschoben).toBe(1);
    expect(e.fehler).toHaveLength(0);
  });

  test('Konflikt, den erst Dropbox meldet, landet in der Fehlerliste und im Protokoll', async () => {
    const { adapter } = attrappe(inhalt, ['/bikosoc-reports/report-a-20261001.md']);
    const e = await ablageLauf({ adapter, jetzt: JETZT });
    expect(e.verschoben).toBe(0);
    expect(e.fehler).toEqual([{ name: 'report-a-20261001.md', fehler: 'to/conflict/file' }]);
    expect(ablageProtokoll(e)).toContain('1 Fehler');
  });

  test('nichts zu tun → kein moveBatch-Aufruf', async () => {
    const { adapter, aufrufe } = attrappe({ [ABLAGE_QUELLE]: [datei('report-heute-20261126.md')], [ABLAGE_ZIEL]: [] });
    const e = await ablageLauf({ adapter, jetzt: JETZT });
    expect(aufrufe).toHaveLength(0);
    expect(e.verschoben).toBe(0);
  });
});

describe('Adapter moveBatch', () => {
  /** Fängt Dropbox-Aufrufe ab; der Batch läuft einmal über async_job_id. */
  function fetchAttrappe(aufrufe: Array<{ url: string; body: any }>) {
    return (async (url: any, init: any) => {
      const u = String(url);
      let body: any = null;
      try { body = typeof init?.body === 'string' ? JSON.parse(init.body) : null; } catch { /* Formulardaten der Token-Anfrage */ }
      aufrufe.push({ url: u, body });
      if (u.endsWith('/oauth2/token')) return new Response(JSON.stringify({ access_token: 't', expires_in: 14400 }), { status: 200 });
      if (u.endsWith('/files/move_batch_v2')) return new Response(JSON.stringify({ '.tag': 'async_job_id', async_job_id: 'j1' }), { status: 200 });
      if (u.endsWith('/files/move_batch/check_v2')) {
        return new Response(JSON.stringify({ '.tag': 'complete', entries: [
          { '.tag': 'success', success: { metadata: {} } },
          { '.tag': 'failure', failure: { '.tag': 'to', to: { '.tag': 'conflict', conflict: { '.tag': 'file' } } } },
        ] }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
  }

  test('setzt die Basis davor, autorename=false, Ergebnis je Eintrag ohne Basis', async () => {
    const aufrufe: Array<{ url: string; body: any }> = [];
    const a = createDropboxAdapter({ appKey: 'k', refreshToken: 'r', basis: DROPBOX_BASE, fetchImpl: fetchAttrappe(aufrufe) });
    const erg = await a.moveBatch!([
      { from: '/bikosoc-reports/a.md', to: '/bikosoc-reports/ALTE REPORTS/a.md' },
      { from: '/bikosoc-reports/b.md', to: '/bikosoc-reports/ALTE REPORTS/b.md' },
    ]);
    const batch = aufrufe.find((x) => x.url.endsWith('/files/move_batch_v2'))!;
    expect(batch.body.autorename).toBe(false);
    expect(batch.body.entries[0]).toEqual({
      from_path: `${DROPBOX_BASE}/bikosoc-reports/a.md`, to_path: `${DROPBOX_BASE}/bikosoc-reports/ALTE REPORTS/a.md`,
    });
    expect(erg).toEqual([
      { from: '/bikosoc-reports/a.md', to: '/bikosoc-reports/ALTE REPORTS/a.md', ok: true },
      { from: '/bikosoc-reports/b.md', to: '/bikosoc-reports/ALTE REPORTS/b.md', ok: false, fehler: 'to/conflict/file' },
    ]);
    // Kein Lösch-Endpunkt wird je aufgerufen
    expect(aufrufe.some((x) => x.url.includes('delete'))).toBe(false);
  });

  test('vorübergehender Fehler bei der Statusabfrage bricht den Lauf nicht ab', async () => {
    const aufrufe: Array<{ url: string; body: any }> = [];
    const basis = fetchAttrappe(aufrufe);
    let checks = 0;
    const wackelig = (async (url: any, init: any) => {
      if (String(url).endsWith('/files/move_batch/check_v2') && checks++ === 0) return new Response('busy', { status: 503 });
      return basis(url, init);
    }) as unknown as typeof fetch;
    const a = createDropboxAdapter({ appKey: 'k', refreshToken: 'r', fetchImpl: wackelig });
    const erg = await a.moveBatch!([{ from: '/a', to: '/b' }, { from: '/c', to: '/d' }]);
    expect(checks).toBe(2);
    expect(erg.map((e) => e.ok)).toEqual([true, false]);
  });

  test('mehr als 1000 Einträge werden abgelehnt', async () => {
    const a = createDropboxAdapter({ appKey: 'k', refreshToken: 'r', fetchImpl: fetchAttrappe([]) });
    const viele = Array.from({ length: 1001 }, (_, i) => ({ from: `/x/${i}`, to: `/y/${i}` }));
    await expect(a.moveBatch!(viele)).rejects.toThrow('hoechstens 1000');
  });

  test('fehlerPfad kürzt Dropbox-Fehlerobjekte', () => {
    expect(fehlerPfad({ '.tag': 'from_lookup', from_lookup: { '.tag': 'not_found' } })).toBe('from_lookup/not_found');
    expect(fehlerPfad(null)).toBe('unbekannt');
  });
});
