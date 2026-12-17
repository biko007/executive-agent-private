/**
 * GMX-Postfach der Eltern (Owner-Auftrag 08.12.2026): klaus.bickel@gmx.de / waltraud.bickel@gmx.de,
 * ein Login. Geprüft wird: nur lesend (EXAMINE), alle Ordner inkl. Spam/Papierkorb, nie Entwürfe;
 * ohne Schlüssel still aus; Adressat aus To/Cc; Familienpost nie in die Buchhaltung; Spam/Papierkorb
 * nur zweites Netz; Statusseite mit 3-Tage-Alarm und GMX-Hinweis; Verbindungstest ohne Inhalte.
 */
import { describe, expect, test, mock } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const geoeffnet: Array<{ pfad: string; readOnly: boolean }> = [];
let ordnerListe: Array<{ path: string; specialUse?: string; flags?: Set<string> }> = [];
const aufgerufen: string[] = [];
class FakeImap {
  constructor(public opts: any) {}
  on() { /* Fehlerereignis */ }
  async connect() { /* verbunden */ }
  async list() { return ordnerListe; }
  async getMailboxLock(pfad: string, o: { readOnly?: boolean }) {
    geoeffnet.push({ pfad, readOnly: !!o?.readOnly });
    return { release() { /* frei */ } };
  }
  async search() { return []; }
  async *fetch() { /* keine Mails */ }
  async fetchOne() { return null; }
  async logout() { /* ende */ }
  close() { /* ende */ }
  /* Schreibende Befehle: dürfen nie aufgerufen werden. */
  async messageMove() { aufgerufen.push('move'); }
  async messageDelete() { aufgerufen.push('delete'); }
  async messageFlagsAdd() { aufgerufen.push('flags'); }
  async append() { aufgerufen.push('append'); }
}
mock.module('imapflow', () => ({ ImapFlow: FakeImap }));

const { erstelleImapQuelle } = await import('../../mail-register/lesend.js');
const { mailLauf, gmxKonfiguriert, quelleEingerichtet, POSTFACH, QUELL_START, QUELLE_ANZEIGE, regelnMitEigenenAdressen, GMX_ADRESSEN } = await import('../mail-lauf.js');
const { STANDARD_REGELN, kopfAusschluss } = await import('../../mail-register/relevanz.js');
const { gmxAdressat, zweitesNetz, istFamilie } = await import('../../sekretariat/element.js');
const { STANDARD_DOK_REGELN } = await import('../../doc-register/relevanz.js');
const { nutzerPrompt, systemPrompt } = await import('../../sekretariat/ki.js');
const { pruefeBeleg } = await import('../../sekretariat/belegautomatik.js');
const { pruefeIntegrationen } = await import('../../../shared/lebenszeichen/index.js');

const ROOT = path.resolve(import.meta.dir, '..', '..', '..', '..');
const envGmx = (k: string) => (k === 'GMX_USER' ? 'login@gmx.de' : k === 'GMX_PASSWORD' ? 'x' : '');

describe('GMX per IMAP', () => {
  test('alle Ordner inkl. Spam/Papierkorb (markiert), nie Entwürfe, nur lesend, nie schreibend', async () => {
    ordnerListe = [
      { path: 'INBOX' }, { path: 'Gesendet', specialUse: '\\Sent' }, { path: 'Entwürfe', specialUse: '\\Drafts' },
      { path: 'Spamverdacht', specialUse: '\\Junk' }, { path: 'Gelöscht', specialUse: '\\Trash' }, { path: 'Rente' },
    ];
    geoeffnet.length = 0; aufgerufen.length = 0;
    const q = erstelleImapQuelle({ host: 'imap.gmx.net', port: 993, user: 'u', pass: 'p', alleOrdner: true, auchSpamPapierkorb: true });
    const namen = (await q.ordner()).map((o) => o.name);
    expect(namen).toContain('INBOX');
    expect(namen).toContain('Rente');
    expect(namen).toContain('Spamverdacht [Spam/Papierkorb]');
    expect(namen).toContain('Gelöscht [Spam/Papierkorb]');
    expect(namen.some((n) => /Entw/.test(n))).toBe(false);
    for (const o of await q.ordner()) await q.mails(o.id, '2026-09-09T00:00:00Z');
    await q.gesendeteIds('2026-11-01T00:00:00Z');
    expect(geoeffnet.length).toBeGreaterThan(0);
    expect(geoeffnet.every((g) => g.readOnly)).toBe(true);
    expect(aufgerufen).toEqual([]);
  });

  test('Yahoo ohne die neue Option liest Spam/Papierkorb weiterhin nicht', async () => {
    ordnerListe = [{ path: 'INBOX' }, { path: 'Bulk', specialUse: '\\Junk' }, { path: 'Trash', specialUse: '\\Trash' }];
    const q = erstelleImapQuelle({ host: 'h', port: 993, user: 'u', pass: 'p', alleOrdner: true });
    expect((await q.ordner()).map((o) => o.id)).toEqual(['INBOX']);
  });

  test('Gmail: „Alle Nachrichten“ plus Spam und Papierkorb (markiert), Owner 08.12.2026', async () => {
    ordnerListe = [{ path: 'INBOX' }, { path: '[Gmail]/Alle Nachrichten', specialUse: '\\All' },
      { path: '[Gmail]/Spam', specialUse: '\\Junk' }, { path: '[Gmail]/Papierkorb', specialUse: '\\Trash' }, { path: '[Gmail]/Entwürfe', specialUse: '\\Drafts' }];
    const q = erstelleImapQuelle({ host: 'h', port: 993, user: 'u', pass: 'p', nurSpezialOrdner: '\\All', auchSpamPapierkorb: true });
    expect((await q.ordner()).map((o) => o.name)).toEqual(['[Gmail]/Alle Nachrichten', '[Gmail]/Spam [Spam/Papierkorb]', '[Gmail]/Papierkorb [Spam/Papierkorb]']);
  });

  test('M365: Junk-E-Mail und Gelöschte Elemente werden mitgelesen und markiert, Entwürfe nicht', async () => {
    const { nurLesendGraph, ordnerAusgeschlossen } = await import('../../mail-register/lesend.js');
    const zugang: any = { ordner: async () => ['Posteingang', 'Junk-E-Mail', 'Gelöschte Elemente', 'Deleted Items', 'Entwürfe']
      .map((name, i) => ({ id: String(i), name, anzahl: 0 })) };
    const q = nurLesendGraph(zugang, { tenantId: 't', clientId: 'c', clientSecret: 's', postfach: 'x@bikolino.com' } as any, async () => ({}));
    const namen = (await q.ordner()).filter((o) => !ordnerAusgeschlossen(o.name)).map((o) => o.name);
    expect(namen).toEqual(['Posteingang', 'Junk-E-Mail [Spam/Papierkorb]', 'Gelöschte Elemente [Spam/Papierkorb]', 'Deleted Items [Spam/Papierkorb]']);
  });

  test('Stundenlauf: Yahoo alle Ordner inkl. Spam/Papierkorb, Gmail mit Spam/Papierkorb (Quellcode)', () => {
    const t = fs.readFileSync(path.join(ROOT, 'src/modules/neuheiten/mail-lauf.ts'), 'utf-8');
    expect(t).toContain("alleOrdner: true, auchSpamPapierkorb: true,\n");
    expect(t).toContain("nurSpezialOrdner: '\\\\All', auchSpamPapierkorb: true");
    const st = fs.readFileSync(path.join(ROOT, 'scripts/neuheiten-stunde.ts'), 'utf-8');
    expect(st).toContain('...imap.map((k) => k.postfach)');
    /* Eigene Antworten auch aus data@ (Hausverwaltung N24/MG24) und rechnung@ (Owner 08.12.2026). */
    expect(st).toContain('postfaecher: [OWNER, DATA, POSTFACH.rechnung, hansDampfPostfach()');
  });

  test('Quellcode: GMX-Pfade ohne Versand, Verschieben, Löschen, Entwurf', () => {
    for (const f of ['scripts/gmx-test.ts', 'src/modules/mail-register/lesend.ts']) {
      const t = fs.readFileSync(path.join(ROOT, f), 'utf-8');
      expect(t).not.toMatch(/messageMove|messageDelete|messageFlagsAdd|\.append\(|sendMail|smtp/i);
    }
  });
});

describe('Quelle gmx im Stundenlauf', () => {
  test('Konstanten: Postfach, Anzeige, Start 90 Tage vor Aufnahme', () => {
    expect(POSTFACH.gmx).toContain('klaus.bickel@gmx.de');
    expect(POSTFACH.gmx).toContain('waltraud.bickel@gmx.de');
    expect(QUELLE_ANZEIGE.gmx).toBe('GMX Eltern');
    expect(QUELL_START.gmx).toBe('2026-09-09T00:00:00.000Z');
    expect((Date.parse('2026-12-08') - Date.parse(QUELL_START.gmx!)) / 86_400_000).toBe(90);
  });

  test('ohne GMX_USER/GMX_PASSWORD still aus, keine Warnung, nicht „nicht abrufbar“', async () => {
    expect(gmxKonfiguriert(() => '')).toBe(false);
    expect(gmxKonfiguriert((k) => (k === 'GMX_USER' ? 'a' : ''))).toBe(false);
    expect(gmxKonfiguriert(envGmx)).toBe(true);
    expect(quelleEingerichtet('gmx', () => '')).toBe(false);
    expect(quelleEingerichtet('m365', () => '')).toBe(true);
    const warnungen: string[] = [];
    const z = fs.mkdtempSync(path.join(os.tmpdir(), 'gmx-'));
    const r = await mailLauf({ zustand: z, regeln: STANDARD_REGELN, env: () => '', warn: (m) => warnungen.push(m), nur: 'gmx' });
    expect(r.laeufe).toHaveLength(0);
    expect(warnungen.join(' ')).not.toMatch(/gmx/i);
  });

  test('Mail der Eltern ins Sekretariat, Register gmx.jsonl', async () => {
    const z = fs.mkdtempSync(path.join(os.tmpdir(), 'gmx-'));
    const r = await mailLauf({
      zustand: z, regeln: STANDARD_REGELN, env: envGmx, jetzt: new Date('2026-12-08T10:07:00Z'),
      sekretariat: { bekannt: () => false },
      quellen: [{ name: 'gmx', zugang: () => ({
        async ordner() { return [{ id: 'INBOX', name: 'INBOX', anzahl: 0 }]; },
        async mails() { return [{ id: 'INBOX\u00001', messageId: '<drv@rente>', empfangenIso: '2026-12-01T09:00:00Z', absender: 'post@drv-bund.de',
          absenderName: 'DRV', betreff: 'Witwenrente – Ihr Antrag', hatAnhaenge: false, kopf: { to: 'waltraud.bickel@gmx.de' } }]; },
        async anhangsnamen() { return []; },
        async text() { return 'Bitte reichen Sie bis 20.12.2026 die Sterbeurkunde ein.'; },
        async gesendeteIds() { return []; },
        async schliessen() { /* */ },
      }) }],
    });
    expect(r.elemente!.map((e) => e.quelle)).toEqual(['gmx']);
    expect(fs.existsSync(path.join(z, 'gmx.jsonl'))).toBe(true);
    expect(gmxAdressat(r.elemente![0].kopf)).toBe('Waltraud Bickel');
  });

  test('beide Eltern-Adressen gelten als eigene Mail (gesendet für die Eltern), aber nur wenn GMX eingerichtet ist', () => {
    const r = regelnMitEigenenAdressen(STANDARD_REGELN, envGmx);
    for (const a of GMX_ADRESSEN) expect(r.ownerAdressen).toContain(a);
    expect(kopfAusschluss({ absender: 'klaus.bickel@gmx.de', absenderName: '', betreff: 'x', ordner: 'Gesendet', kopf: {} }, r)).toBe('eigene Mail');
    expect(regelnMitEigenenAdressen(STANDARD_REGELN, () => '').ownerAdressen).not.toContain('klaus.bickel@gmx.de');
  });
});

describe('Zuordnung zur Familie', () => {
  test('Adressat aus To/Cc', () => {
    expect(gmxAdressat({ to: 'Klaus Bickel <klaus.bickel@gmx.de>' })).toBe('Klaus Bickel');
    expect(gmxAdressat({ to: 'x@y.de', cc: 'WALTRAUD.BICKEL@GMX.DE' })).toBe('Waltraud Bickel');
    expect(gmxAdressat({ to: 'klaus.bickel@gmx.de, waltraud.bickel@gmx.de' })).toBe('Klaus und Waltraud Bickel');
    expect(gmxAdressat({})).toBe('Klaus und Waltraud Bickel');
  });

  test('KI bekommt Adressat und Familienregel; Objekt bleibt leer', () => {
    const p = nutzerPrompt({ typ: 'mail', kennung: 'm-1', quelle: 'gmx', datum: '2026-12-01T09:00:00Z', titel: 'Kontoumschreibung',
      von: 'service@vb.de', text: 'x', kopf: { to: 'klaus.bickel@gmx.de' } } as any);
    expect(p).toContain('Adressat: Klaus Bickel (Postfach der Eltern)');
    const s = systemPrompt({ objekte: [], kontakte: [], fristen: [], vorgaben: [], vorgaenge: [] } as any);
    expect(s).toContain('gmx = Postfach der Eltern');
    expect(s).toContain('Objekt immer leer');
    /* Andere Quellen bekommen keine Adressat-Zeile. */
    expect(nutzerPrompt({ typ: 'mail', kennung: 'm-2', quelle: 'm365', datum: '2026-12-01T09:00:00Z', titel: 't', von: 'a@b.de', text: 'x' } as any)).not.toContain('Adressat:');
  });

  test('neuer Vorgang aus gmx: Mandant familie, kein Objekt (Quellcode lauf.ts)', () => {
    const t = fs.readFileSync(path.join(ROOT, 'src/modules/sekretariat/lauf.ts'), 'utf-8');
    /* Seit 17.12.2026 über istFamilie (GMX oder Eltern-Pfad) und zusätzlich harte Mandantgrenze bei der Zuordnung. */
    expect(t).toMatch(/if \(familie\) \{ v\.objekt = null; v\.mandant = 'familie'; \}/);
    expect(t).toMatch(/if \(v && \(v\.mandant === 'familie'\) !== familie\)/);
    expect(istFamilie({ typ: 'mail', quelle: 'gmx', von: 'a@b.de' } as any, STANDARD_DOK_REGELN)).toBe(true);
    expect(istFamilie({ typ: 'mail', quelle: 'm365', von: 'a@b.de' } as any, STANDARD_DOK_REGELN)).toBe(false);
  });

  test('Belegautomatik bucht Familienpost nie — auch mit Objekt und Rechnung', async () => {
    const p = await pruefeBeleg({ kennung: 'm-9', typ: 'mail', quelle: 'gmx', datum: '2026-12-01', titel: 'Rechnung', von: 'a@b.de',
      status: 'vorschlag', kette: {}, netz: [], begruendung: '', beleg: '', bewertung: { art: 'rechnung', objekt: 'mg24' } } as any, []);
    expect(p.ergebnis).toBe('nicht-betroffen');
    expect(p.grund).toContain('Familienpost');
  });
});

describe('Zweites Netz: Rente und Nachlass', () => {
  const el = (titel: string, von = 'x@y.de') => ({ typ: 'mail', kennung: 'k', quelle: 'gmx', datum: '', titel, von, text: '' } as any);
  test('Rentenversicherung als Absender und Nachlass im Betreff', () => {
    expect(zweitesNetz(el('Ihre Rentenanpassung', 'post@drv-bund.de')).map((n) => n.grund)).toContain('Behördenabsender');
    expect(zweitesNetz(el('Nachlasssache Klaus Bickel – Erbschein')).map((n) => n.grund)).toContain('Behördenbezug');
    expect(zweitesNetz(el('Witwenrente')).map((n) => n.grund)).toContain('Behördenbezug');
  });
  /* KI-first (Owner-Freigabe 17.12.2026 15:43, Punkt 2): Spam und Papierkorb gehen an die KI; Wecken, Buchen oder
     Schließen aus Spam nur mit unabhängiger Bestätigung (Verlauf zu einem Vorgang) — sonst sichtbare Prüfposition.
     Bis 17.12.2026: nur Netz, keine KI. */
  test('Spam/Papierkorb: an die KI, Wirkung nur mit Verlauf, sonst Prüfposition (Quellcode lauf.ts)', () => {
    const t = fs.readFileSync(path.join(ROOT, 'src/modules/sekretariat/lauf.ts'), 'utf-8');
    const spam = t.indexOf("const ausSpam = e.typ === 'mail' && (e.ordner ?? '').includes('[Spam/Papierkorb]')");
    const ki = t.indexOf('bewerteMitKi(e, kontext');
    const regel = t.indexOf('const spamOhneBestaetigung = ausSpam && b.relevant && !perThread;');
    const pruef = t.indexOf("status: 'netz'", regel);
    expect(spam).toBeGreaterThan(0);
    expect(spam).toBeLessThan(ki);
    expect(regel).toBeGreaterThan(ki);
    expect(pruef).toBeGreaterThan(regel);
    expect(pruef).toBeLessThan(t.indexOf('perThread ?? perNummer ?? perKi'));
  });
});

describe('Statusseite und Einrichtung', () => {
  const JETZT = new Date('2026-12-08T10:00:00Z');
  const zugriff = (env: (k: string) => string, stand: Record<string, string>) => ({
    unitAktiv: async () => true, http: async () => ({ ok: true }), dbOk: async () => true,
    query: async () => [], jetzt: JETZT, pausiert: false, env,
    leseJson: (p: string) => (p.endsWith('mail-register/stunde-stand.json') ? { letzterLauf: stand } : null),
  });
  test('ohne Schlüssel „nicht konfiguriert“ ohne Alarm; frisch läuft; > 3 Tage gestört mit GMX-Hinweis', async () => {
    const aus = (await pruefeIntegrationen(zugriff(() => '', {}))).find((x) => x.name === 'GMX Eltern')!;
    expect(aus.status).toBe('paused');
    expect((await pruefeIntegrationen(zugriff(envGmx, { gmx: '2026-12-08T09:07:00Z' }))).find((x) => x.name === 'GMX Eltern')!.status).toBe('up');
    const alt = (await pruefeIntegrationen(zugriff(envGmx, { gmx: '2026-12-04T09:07:00Z' }))).find((x) => x.name === 'GMX Eltern')!;
    expect(alt.status).toBe('down');
    expect(alt.ownerAktion).toContain('GMX schaltet IMAP nach längerer Nichtnutzung');
    expect(aus.ownerAktion).toBeUndefined();
  });
  test('Einrichtung: Werte nur über secret-setzen.sh (read -s), Test gibt nur Zähler aus', () => {
    const sh = fs.readFileSync(path.join(ROOT, 'scripts/gmx-einrichten.sh'), 'utf-8');
    expect(sh).toContain('bash scripts/secret-setzen.sh GMX_USER');
    expect(sh).toContain('bash scripts/secret-setzen.sh GMX_PASSWORD');
    expect(sh).not.toMatch(/echo .*\$GMX_PASSWORD/);
    const ts = fs.readFileSync(path.join(ROOT, 'scripts/gmx-test.ts'), 'utf-8');
    expect(ts).toContain('Login ok');
    expect(ts).not.toMatch(/envelope|subject|fetch\(/);
    expect(ts).not.toMatch(/console\.\w+\([^)]*env\('GMX_(PASSWORD|USER)'\)/);
  });
  test('Einrichtung läuft ohne Login-Shell (ssh vps \'…\'): bun mit festem Pfad, Fehlerarten getrennt', () => {
    const sh = fs.readFileSync(path.join(ROOT, 'scripts/gmx-einrichten.sh'), 'utf-8');
    expect(sh).toContain('BUN="${BUN:-$HOME/.bun/bin/bun}"');
    expect(sh).not.toMatch(/^\s*(if !\s+)?bun run/m);
    expect(sh).toContain('Prüfprogramm (bun) nicht gefunden');
    expect(sh).toContain("grep -q '^GMX_PASSWORD=.'");
    const lauf = Bun.spawnSync(['bash', path.join(ROOT, 'scripts/gmx-einrichten.sh')], {
      env: { HOME: '/nirgends', PATH: '/usr/bin:/bin', BUN: '/nirgends/bun' }, stderr: 'pipe', stdout: 'pipe',
    });
    expect(lauf.exitCode).toBe(3);
    expect(lauf.stderr.toString()).toContain('nicht beim Login');
    const ts = fs.readFileSync(path.join(ROOT, 'scripts/gmx-test.ts'), 'utf-8');
    expect(ts).toContain('Login abgelehnt');
    expect(ts).toContain('Server nicht erreichbar');
  });
});
