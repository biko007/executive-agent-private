/**
 * Neue Mailquellen (Owner-Auftrag 29.11.2026 17:42): rechnung@bikolino.com (Graph) und
 * biko1001@gmail.com (IMAP). Geprüft wird: Gmail liest nur „Alle Nachrichten“ (Special-Use
 * \All) und nur lesend (EXAMINE), Doppel über Quellen hinweg, Startdatum der neuen Quellen,
 * eigene Gmail-Mails scheiden aus, ohne Schlüssel ist Gmail still aus („nicht konfiguriert“).
 */
import { describe, expect, test, mock } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* ── IMAP-Attrappe statt imapflow: zeichnet auf, welche Ordner wie geöffnet werden. ── */
const geoeffnet: Array<{ pfad: string; readOnly: boolean }> = [];
let ordnerListe: Array<{ path: string; specialUse?: string; flags?: Set<string> }> = [];
class FakeImap {
  constructor(public opts: any) {}
  on() { /* Fehlerereignis */ }
  async connect() { /* verbunden */ }
  async list() { return ordnerListe; }
  async getMailboxLock(pfad: string, o: { readOnly?: boolean }) {
    geoeffnet.push({ pfad, readOnly: !!o?.readOnly });
    return { release() { /* frei */ } };
  }
  async search() { return [1]; }
  async *fetch() {
    yield {
      uid: 1, internalDate: new Date('2026-11-28T10:00:00Z'),
      envelope: { messageId: '<buchung@hotel>', subject: 'Buchungsbestätigung Konferenz', from: [{ address: 'booking@hotel.example', name: 'Hotel' }] },
      bodyStructure: { type: 'text/plain', part: '1' }, headers: Buffer.from(''),
    };
  }
  async fetchOne() { return null; }
  async logout() { /* ende */ }
  close() { /* ende */ }
}
mock.module('imapflow', () => ({ ImapFlow: FakeImap }));

const { erstelleImapQuelle } = await import('../../mail-register/lesend.js');
const { mailLauf, gmailKonfiguriert, POSTFACH, QUELL_START, regelnMitEigenenAdressen } = await import('../mail-lauf.js');
const { kopfAusschluss } = await import('../../mail-register/relevanz.js');
const { STANDARD_REGELN } = await import('../../mail-register/relevanz.js');
const { pruefeIntegrationen } = await import('../../../shared/lebenszeichen/index.js');
import type { LeseQuelle } from '../../mail-register/lesend.js';
import type { RohMail } from '../../mail-register/types.js';

describe('Gmail per IMAP', () => {
  test('liest nur den Ordner \\All (keine Label-Doppel), nur lesend', async () => {
    ordnerListe = [
      { path: 'INBOX' }, { path: 'Reisen' }, { path: '[Gmail]', flags: new Set(['\\Noselect']) },
      { path: '[Gmail]/Alle Nachrichten', specialUse: '\\All' }, { path: '[Gmail]/Gesendet', specialUse: '\\Sent' },
      { path: '[Gmail]/Spam', specialUse: '\\Junk' },
    ];
    geoeffnet.length = 0;
    const q = erstelleImapQuelle({ host: 'imap.gmail.com', port: 993, user: 'u', pass: 'p', nurSpezialOrdner: '\\All' });
    expect(await q.ordner()).toEqual([{ id: '[Gmail]/Alle Nachrichten', name: '[Gmail]/Alle Nachrichten', anzahl: 0 }]);
    const mails = await q.mails('[Gmail]/Alle Nachrichten', '2026-11-22T00:00:00Z');
    expect(mails.map((m) => m.messageId)).toEqual(['<buchung@hotel>']);
    await q.gesendeteIds('2026-11-01T00:00:00Z');
    expect(geoeffnet.length).toBeGreaterThan(0);
    expect(geoeffnet.every((g) => g.readOnly)).toBe(true);
    expect(geoeffnet.map((g) => g.pfad)).toContain('[Gmail]/Gesendet');
  });

  test('ohne \\All fällt die Quelle auf INBOX zurück', async () => {
    ordnerListe = [{ path: 'INBOX' }, { path: 'Archiv' }];
    const q = erstelleImapQuelle({ host: 'h', port: 993, user: 'u', pass: 'p', nurSpezialOrdner: '\\All' });
    expect((await q.ordner()).map((o) => o.id)).toEqual(['INBOX']);
  });
});

describe('Stundenlauf mit rechnung@ und Gmail', () => {
  function quelle(mails: RohMail[]): LeseQuelle {
    return {
      async ordner() { return [{ id: 'in', name: 'Posteingang', anzahl: 0 }]; },
      async mails(_o, seit) { return mails.filter((m) => !seit || m.empfangenIso >= seit); },
      async anhangsnamen() { return []; },
      async text() { return 'Rechnung Nr. 4711, Betrag 1.234,00 EUR, fällig 15.12.2026'; },
      async gesendeteIds() { return []; },
      async schliessen() { /* */ },
    };
  }
  const roh = (o: Partial<RohMail>): RohMail => ({
    id: o.messageId ?? 'x', messageId: '<x@y>', empfangenIso: '2026-11-27T09:00:00Z', absender: 'rechnung@lieferant.example',
    absenderName: 'Lieferant', betreff: 'Rechnung 4711', hatAnhaenge: true, kopf: {}, ...o,
  });

  test('dieselbe Mail in juergen.bickel@ und rechnung@ wird genau einmal erfasst', async () => {
    const z = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-'));
    const gleich = roh({ messageId: '<gleich@lieferant>' });
    const r = await mailLauf({
      zustand: z, regeln: STANDARD_REGELN, env: () => '', jetzt: new Date('2026-11-29T17:00:00Z'),
      sekretariat: { bekannt: () => false },
      quellen: [{ name: 'm365', zugang: () => quelle([gleich]) }, { name: 'rechnung', zugang: () => quelle([gleich]) }],
    });
    expect(r.elemente!.filter((e) => e.messageId === '<gleich@lieferant>')).toHaveLength(1);
    expect(fs.existsSync(path.join(z, 'rechnung.jsonl')) || fs.existsSync(path.join(z, 'm365.jsonl'))).toBe(true);
  });

  test('rechnung@ beginnt am 22.11.2026 — Altpost seit 2022 kommt nicht ins Sekretariat', async () => {
    expect(QUELL_START.rechnung).toBe('2026-11-22T00:00:00.000Z');
    const z = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-'));
    const r = await mailLauf({
      zustand: z, regeln: STANDARD_REGELN, env: () => '', jetzt: new Date('2026-11-29T17:00:00Z'),
      sekretariat: { bekannt: () => false },
      quellen: [{ name: 'rechnung', zugang: () => quelle([roh({ messageId: '<alt@2022>', empfangenIso: '2022-05-27T07:01:45Z' }), roh({ messageId: '<neu@2026>' })]) }],
    });
    expect(r.elemente!.map((e) => e.messageId)).toEqual(['<neu@2026>']);
    expect(r.elemente![0].quelle).toBe('rechnung');
  });

  test('eigene Gmail-Mail (aus „Alle Nachrichten“) scheidet als „eigene Mail“ aus', async () => {
    const z = fs.mkdtempSync(path.join(os.tmpdir(), 'gm-'));
    const env = (k: string) => (k === 'GMAIL_USER' ? 'Biko1001@gmail.com' : k === 'GMAIL_APP_PASSWORD' ? 'x' : '');
    const r = await mailLauf({
      zustand: z, regeln: STANDARD_REGELN, env, jetzt: new Date('2026-11-29T17:00:00Z'),
      quellen: [{ name: 'gmail', zugang: () => quelle([roh({ messageId: '<selbst@gmail>', absender: 'biko1001@gmail.com', betreff: 'Rechnung an mich' })]) }],
    });
    expect(r.vorschlaege).toHaveLength(0);
    expect(r.zaehler['eigene Mail']).toBe(1);
  });

  test('ohne GMAIL_USER/GMAIL_APP_PASSWORD: Gmail still aus, keine Warnung zu Gmail', async () => {
    expect(gmailKonfiguriert(() => '')).toBe(false);
    expect(gmailKonfiguriert((k) => (k === 'GMAIL_USER' ? 'a@gmail.com' : ''))).toBe(false);
    const warnungen: string[] = [];
    const z = fs.mkdtempSync(path.join(os.tmpdir(), 'gm-'));
    await mailLauf({ zustand: z, regeln: STANDARD_REGELN, env: () => '', warn: (m) => warnungen.push(m), nur: 'gmail' });
    expect(warnungen.join(' ')).not.toMatch(/gmail/i);
    expect(POSTFACH.gmail).toBe('biko1001@gmail.com');
  });
});

describe('Gmail-Adresse als eigene Adresse auch im Sekretariat-Zweig (Review 29.11.2026, Befund hoch)', () => {
  test('regelnMitEigenenAdressen ergänzt die Adresse; der Kopf-Vorfilter wertet „eigene Mail“', () => {
    const env = (k: string) => (k === 'GMAIL_USER' ? 'Biko1001@gmail.com' : '');
    const r = regelnMitEigenenAdressen(STANDARD_REGELN, env);
    expect(r.ownerAdressen).toContain('biko1001@gmail.com');
    expect(kopfAusschluss({ absender: 'biko1001@gmail.com', absenderName: '', betreff: 'x', ordner: 'Sent', kopf: {} }, r)).toBe('eigene Mail');
    expect(regelnMitEigenenAdressen(STANDARD_REGELN, () => '')).toBe(STANDARD_REGELN);
  });
  test('der Stundenlauf wendet sie nach JEDEM ladeRegeln an (Regel- und Sekretariat-Zweig)', () => {
    const skript = fs.readFileSync(path.resolve(import.meta.dir, '..', '..', '..', '..', 'scripts', 'neuheiten-stunde.ts'), 'utf-8');
    const laden = skript.match(/ladeRegeln\(REGELN\)/g) ?? [];
    const angewandt = skript.match(/regelnMitEigenenAdressen\(/g) ?? [];
    expect(laden.length).toBeGreaterThan(0);
    expect(angewandt.length).toBe(laden.length);
  });
});

describe('Statusseite: Integrationen rechnung@ und Gmail', () => {
  const JETZT = new Date('2026-11-29T18:00:00Z');
  const zugriff = (env: (k: string) => string, stand: Record<string, string>) => ({
    unitAktiv: async () => true, http: async () => ({ ok: true }), dbOk: async () => true,
    query: async () => [], jetzt: JETZT, pausiert: false, env,
    leseJson: (p: string) => (p.endsWith('mail-register/stunde-stand.json') ? { letzterLauf: stand } : null),
  });
  test('Gmail ohne Schlüssel → pausiert „nicht konfiguriert“, kein Alarm', async () => {
    const b = await pruefeIntegrationen(zugriff(() => '', { rechnung: '2026-11-29T17:07:00Z' }));
    const g = b.find((x) => x.name === 'Gmail')!;
    expect(g.status).toBe('paused');
    expect(g.detail).toContain('nicht konfiguriert');
    expect(b.find((x) => x.name === 'rechnung@ (M365)')!.status).toBe('up');
  });
  test('Gmail mit Schlüssel: frisch → läuft, älter als 3 Tage → gestört', async () => {
    const env = (k: string) => (k.startsWith('GMAIL_') ? 'x' : '');
    expect((await pruefeIntegrationen(zugriff(env, { gmail: '2026-11-29T17:07:00Z' }))).find((x) => x.name === 'Gmail')!.status).toBe('up');
    expect((await pruefeIntegrationen(zugriff(env, { gmail: '2026-11-25T17:07:00Z' }))).find((x) => x.name === 'Gmail')!.status).toBe('down');
  });
});
