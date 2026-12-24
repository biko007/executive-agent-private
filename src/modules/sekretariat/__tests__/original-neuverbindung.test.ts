/**
 * Mailabruf übersteht eine abgebrochene IMAP-Verbindung (Befund 24.12.2026, Pflichtfall m-364ca73c): GMX trennt
 * nach rund zehn Ordnersuchen. Vorher scheiterte danach jeder weitere Ordner und die Mail galt als „vorübergehend
 * nicht erreichbar“ statt „nicht gefunden“. Jetzt: neue Verbindung, schon durchsuchte Ordner werden übersprungen.
 */
import { describe, expect, test, mock } from 'bun:test';

const ORDNER = ['INBOX', 'A', 'B', 'C', 'D'];
let verbindungen = 0;
let suchenJeVerbindung = 2;      // nach so vielen Suchen bricht die Verbindung weg
let fundOrdner: string | null = 'A';
const durchsucht: string[] = [];
class FakeImap {
  usable = true; suchen = 0; offen = '';
  constructor(public opts: any) { verbindungen++; }
  on() { /* Fehlerereignis */ }
  async connect() { /* verbunden */ }
  async list() { return ORDNER.map((p) => ({ path: p })); }
  async getMailboxLock(pfad: string) {
    if (this.suchen >= suchenJeVerbindung) { this.usable = false; throw new Error('Connection not available'); }
    this.suchen++; this.offen = pfad; durchsucht.push(pfad);
    return { release() { /* frei */ } };
  }
  async search() { return this.offen === fundOrdner ? [7] : []; }
  async fetchAll() { return this.offen === fundOrdner ? [{ uid: 7, envelope: { messageId: '<mid@x>' } }] : []; }
  async fetchOne() { return { uid: 7, envelope: { subject: 'Betreff', from: [{ address: 'a@b.de' }], to: [] }, bodyStructure: null }; }
  async logout() { /* ende */ }
}
mock.module('imapflow', () => ({ ImapFlow: FakeImap }));
process.env.GMX_USER = 'login@gmx.de'; process.env.GMX_PASSWORD = 'x';
const { originalAnsicht } = await import('../original.js');

const element = (kennung: string): any => ({ kennung, typ: 'mail', quelle: 'gmx', titel: 'T', von: 'a@b.de', datum: '2026-12-23T09:00:00Z', messageId: '<mid@x>' });

describe('IMAP-Neuverbindung', () => {
  test('Verbindung bricht weg: neue Verbindung, Fund im letzten Ordner, kein Ordner doppelt', async () => {
    verbindungen = 0; durchsucht.length = 0; fundOrdner = 'A'; suchenJeVerbindung = 2;
    const o = await originalAnsicht(element('m-test-1'));
    expect(o.titel).toBe('Betreff');
    expect(verbindungen).toBe(3);
    /* Suchreihenfolge Posteingang zuerst, dann absteigend; jeder Ordner genau einmal, A zuletzt mit Treffer. */
    expect(durchsucht.slice(0, 5)).toEqual(['INBOX', 'D', 'C', 'B', 'A']);
  });

  test('Mail nirgends: „nicht gefunden“, nicht „vorübergehend nicht erreichbar“', async () => {
    verbindungen = 0; durchsucht.length = 0; fundOrdner = null; suchenJeVerbindung = 2;
    const fehler: any = await originalAnsicht(element('m-test-2')).catch((x) => x);
    expect(fehler.code).toBe('NICHT_GEFUNDEN');
    expect(new Set(durchsucht).size).toBe(ORDNER.length);
    expect(durchsucht.length).toBe(ORDNER.length);
  });

  test('Verbindung bricht dauernd weg: höchstens drei Verbindungen, dann vorübergehend nicht erreichbar', async () => {
    verbindungen = 0; durchsucht.length = 0; fundOrdner = null; suchenJeVerbindung = 1;
    const fehler: any = await originalAnsicht(element('m-test-3')).catch((x) => x);
    expect(fehler.code).toBe('VERBINDUNG_WEG');
    expect(fehler.message).toContain('vorübergehend nicht erreichbar');
    expect(verbindungen).toBe(3);
  });
});
