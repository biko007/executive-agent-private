/**
 * Stichprobe stiller Ablagen (Owner-Screenshot 21.12.2026, W52 „2 von 410 geprüft · 2 unklar“): Lesen über das vollständige
 * Element, Bilderkennung für Bildschirmfotos, Metadaten statt Fehler bei verschwundenem Original,
 * Owner-Knöpfe als Vermerk in stichprobe.json.
 */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stichprobeLesen, vermerkeOwnerUrteil, speichereStichprobe, ladeStichproben, stichprobePruefen, type StichprobeLeser, type StillElement } from '../stichprobe.js';

const still = (id: string, typ = 'mail'): StillElement => ({ id, typ, quelle: typ === 'mail' ? 'yahoo' : 'dropbox', datum: '2026-12-15T08:00:00Z', titel: 'T', von: 'x@y.de', begruendung: 'Vorfilter: Newsletter' });
function leser(over: Partial<StichprobeLeser> = {}): StichprobeLeser & { gesehen: any[] } {
  const gesehen: any[] = [];
  return { gesehen,
    ansicht: async (st) => { gesehen.push(st); return { text: 'Mailtext', anhaenge: [] }; },
    anhaengeText: async () => 'PDF-Anhang', datei: async () => ({ name: 'a.pdf', inhalt: new Uint8Array([1]) }), pdfText: () => 'PDF-Text mit genug Inhalt für die Prüfung hier.',
    bildDatei: async () => 'Bildschirmfoto einer Banking-App: Überweisung 120 € an Stadtwerke', bildText: null, ...over };
}

describe('stichprobeLesen', () => {
  test('Mail: das vollständige Element geht an den Leser (vorher fehlte die Quelle → „Quelle undefined“)', async () => {
    const l = leser({ ansicht: async (st) => { l.gesehen.push(st); return { text: 'Hallo', anhaenge: [{ name: 'r.pdf' }] }; } });
    const st = { kennung: 'm-1', typ: 'mail', quelle: 'yahoo' };
    const t = await stichprobeLesen(still('m-1'), st, l);
    expect(l.gesehen[0]).toBe(st);
    expect(t).toContain('Hallo');
    expect(t).toContain('PDF-Anhang');
  });
  test('Bildschirmfoto: Inhalt über die Bilderkennung statt „Datei ohne lesbaren Text“', async () => {
    const l = leser({ datei: async () => ({ name: 'Bildschirmfoto 2026-12-15 um 09.37.11.png', inhalt: new Uint8Array([1, 2]) }) });
    const t = await stichprobeLesen(still('d-1', 'dokument'), { kennung: 'd-1', typ: 'dokument' }, l);
    expect(t).toStartWith('(Bildinhalt, per Bilderkennung gelesen)');
    expect(t).toContain('Stadtwerke');
  });
  test('Original verschwunden: Bewertung nach Metadaten statt Fehler', async () => {
    const l = leser({ ansicht: async () => { throw new Error('Mail im Postfach nicht (mehr) gefunden'); } });
    const t = await stichprobeLesen(still('m-2'), { kennung: 'm-2', typ: 'mail' }, l);
    expect(t).toContain('Original nicht mehr verfügbar');
    expect(t).toContain('Vorfilter: Newsletter');
  });
  test('Andere Lesefehler bleiben Fehler (Postfach nicht erreichbar)', async () => {
    const l = leser({ ansicht: async () => { throw new Error('Postfach vorübergehend nicht erreichbar'); } });
    await expect(stichprobeLesen(still('m-3'), { kennung: 'm-3', typ: 'mail' }, l)).rejects.toThrow('nicht erreichbar');
  });
  test('Gesundheitspost wird gelesen wie jede Post (Sperre aufgehoben 22.12.2026)', async () => {
    const l = leser();
    const t = await stichprobeLesen(still('m-9'), { kennung: 'm-9', typ: 'mail', titel: 'Ihr Arztbrief', von: 'info@praxis-muster.example' }, l);
    expect(l.gesehen.length).toBe(1);
    expect(t).toContain('Mailtext');
  });
  test('Prüfung mit Lesefunktion: Bildinhalt geht an die KI, Urteil „unwichtig“ statt „unklar“', async () => {
    let frage = '';
    const ki: any = async (_s: string, n: string) => { frage = n; return { text: '{"urteil":"unwichtig","grund":"Zahlungsbeleg ohne offene Frage"}', tokensEin: 1, tokensAus: 1 }; };
    const l = leser({ datei: async () => ({ name: 'x.png', inhalt: new Uint8Array([1]) }) });
    const sp = await stichprobePruefen({ still: [still('d-3', 'dokument')], ki, jetzt: new Date('2026-12-21T12:00:00Z'), lesen: (e) => stichprobeLesen(e, { kennung: e.id, typ: 'dokument' }, l) });
    expect(frage).toContain('Bildinhalt');
    expect(sp.geprueft).toBe(1);
    expect(sp.unklar).toBe(0);
  });
});

describe('vermerkeOwnerUrteil', () => {
  test('vermerkt Knopf am Fall, unbekanntes Element → null', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-'));
    speichereStichprobe(dir, { woche: '2026-W52', zeit: 'z', grundgesamtheit: 1, geprueft: 1, relevant: 0, unklar: 1, fehler: 0, kostenUsd: 0,
      faelle: [{ element: 'd-1', titel: 't', von: 'v', quelle: 'dropbox', datum: 'd', ablage: 'a', urteil: 'unklar', grund: 'g' }] });
    expect(vermerkeOwnerUrteil(dir, 'd-9', 'richtig', 'dashboard:biko', 'z2')).toBeNull();
    const r = vermerkeOwnerUrteil(dir, 'd-1', 'wichtig', 'dashboard:biko', 'z2');
    expect(r?.woche).toBe('2026-W52');
    expect(ladeStichproben(dir)[0].faelle[0].owner).toEqual({ urteil: 'wichtig', zeit: 'z2', von: 'dashboard:biko' });
  });
});
