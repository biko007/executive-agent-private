/**
 * Stundenlauf überspringt eigene Ablagen (Owner 10.12.2026, Befund 09.12.2026: 9 neue Vorgänge,
 * 4 wieder geöffnet aus Belegen, die cc selbst in den Monatsstapel gelegt hatte).
 */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verarbeite, type Bewertung, type Element, type KiClient } from '../index.js';
import { STANDARD_REGELN } from '../../mail-register/relevanz.js';
import { STANDARD_DOK_REGELN } from '../../doc-register/relevanz.js';
import type { EigeneAblage } from '../../doc-register/eigene-ablage.js';

const kontext = { objekte: [], kontakte: [], fristen: [], vorgaben: [] };
const bew = (titel: string, bestehend: string | null = null): Bewertung => ({
  relevant: true, begruendung: 'Rechnung', objekt: null, vorgang: { bestehend, titel }, art: 'rechnung',
  fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] }, erwartet: null, bis: null,
  vorschlag: 'a', naechsterSchritt: 'Beleg ablegen und buchen',
});
const dok = (kennung: string, name: string, id: string, hash: string): Element => ({
  typ: 'dokument', kennung, quelle: 'sharepoint', datum: '2026-12-09T15:00:00Z', titel: name,
  von: '/Scans/Austausch_SP/Buchhaltung 2026-12 privat', pfad: `/Scans/Austausch_SP/Buchhaltung 2026-12 privat/${name}`,
  text: 'Rechnung Nr. 123', dateiId: id, hash,
});
const mail = (kennung: string, titel: string): Element => ({
  typ: 'mail', kennung, quelle: 'm365', datum: '2026-12-08T08:00:00Z', titel, von: 'shop@x.de', vonName: 'Shop',
  text: 'Rechnung im Anhang', messageId: `<${kennung}@x>`, threadIds: [], ordner: 'Posteingang', kopf: {},
} as Element);

function deps(z: string, ki: KiClient, eigeneAblagen?: EigeneAblage[]) {
  return { zustand: z, regeln: STANDARD_REGELN, dokRegeln: STANDARD_DOK_REGELN, ki, kontext, deckelProStunde: null,
    jetzt: new Date('2026-12-09T16:07:00Z'), eigeneAblagen };
}

describe('Eigene Ablage im Stundenlauf', () => {
  test('erkannte Ablage: keine KI, kein neuer Vorgang, Zuordnung zum vermerkten Vorgang, Vorgang bleibt erledigt', async () => {
    const z = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-eigen-'));
    let aufrufe = 0;
    const ki: KiClient = async () => { aufrufe++; return { text: JSON.stringify(bew('privat BOGNER Rechnung')), tokensEin: 10, tokensAus: 10 }; };
    await verarbeite([mail('m-1', 'BOGNER Rechnung')], deps(z, ki));
    const pv = path.join(z, 'vorgaenge.json');
    const vj = JSON.parse(fs.readFileSync(pv, 'utf-8'));
    const v = vj.vorgaenge[0];
    v.status = 'erledigt';
    fs.writeFileSync(pv, JSON.stringify(vj));
    aufrufe = 0;

    /* SharePoint hat umbenannt: anderer Name als beim Hochladen, ID und Hash gleich. */
    const vermerk: EigeneAblage = { zeit: '2026-12-09T14:50:00.000Z', quelle: 'sharepoint', id: 'SP-ID-1', hash: 'QX1',
      pfad: '/Scans/Austausch_SP/Buchhaltung 2026-12 privat/upload-name.pdf', vorgang: v.kennung, durch: 'cc', anlass: 'report-x' };
    const e = await verarbeite([dok('d-1', '2026-12-09_JB BOGNER Rechnung.pdf', 'SP-ID-1', 'QX1')], deps(z, ki, [vermerk]));

    expect(aufrufe).toBe(0);
    expect(e.zaehler.vorgefiltert).toBe(1);
    expect(e.alarm).toEqual([]);
    const nach = JSON.parse(fs.readFileSync(pv, 'utf-8')).vorgaenge;
    expect(nach).toHaveLength(1);
    expect(nach[0].status).toBe('erledigt');
    expect(nach[0].wiedereroeffnet).toBeUndefined();
    expect(nach[0].elemente).toContain('d-1');
    const el = JSON.parse(fs.readFileSync(path.join(z, 'elemente.json'), 'utf-8'))['d-1'];
    expect(el.status).toBe('abgelegt');
    expect(el.vorfilter).toBe('eigene Ablage');
    expect(el.vorgang).toBe(v.kennung);
    expect(el.begruendung).toContain('cc');
  });

  test('Vermerk ohne Vorgang: still abgelegt, kein neuer Vorgang', async () => {
    const z = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-eigen-'));
    let aufrufe = 0;
    const ki: KiClient = async () => { aufrufe++; return { text: JSON.stringify(bew('X')), tokensEin: 1, tokensAus: 1 }; };
    const vermerk: EigeneAblage = { zeit: '2026-12-09T14:50:00.000Z', quelle: 'sharepoint', hash: 'QX2', pfad: '/a.pdf', durch: 'belegautomatik' };
    const e = await verarbeite([dok('d-2', 'a.pdf', 'NEUE-ID', 'QX2')], deps(z, ki, [vermerk]));
    expect(aufrufe).toBe(0);
    expect(e.vorgaenge).toHaveLength(0);
    expect(fs.existsSync(path.join(z, 'vorgaenge.json')) ? JSON.parse(fs.readFileSync(path.join(z, 'vorgaenge.json'), 'utf-8')).vorgaenge : []).toHaveLength(0);
  });

  test('NEGATIV: fremde Datei (anderer Hash, andere ID) wird wie bisher bewertet', async () => {
    const z = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-eigen-'));
    let aufrufe = 0;
    const ki: KiClient = async () => { aufrufe++; return { text: JSON.stringify(bew('privat Fremd')), tokensEin: 1, tokensAus: 1 }; };
    const vermerk: EigeneAblage = { zeit: '2026-12-09T14:50:00.000Z', quelle: 'sharepoint', id: 'SP-ID-1', hash: 'QX1', pfad: '/a.pdf', durch: 'cc' };
    const e = await verarbeite([dok('d-3', 'fremd.pdf', 'SP-ID-9', 'QX9')], deps(z, ki, [vermerk]));
    expect(aufrufe).toBe(1);
    expect(e.zaehler.vorschlag).toBe(1);
  });

  test('NEGATIV: Mail mit gleicher Kennung wie ein Vermerk-Hash wird nicht übersprungen', async () => {
    const z = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-eigen-'));
    let aufrufe = 0;
    const ki: KiClient = async () => { aufrufe++; return { text: JSON.stringify(bew('privat Mail')), tokensEin: 1, tokensAus: 1 }; };
    const vermerk: EigeneAblage = { zeit: '2026-12-09T14:50:00.000Z', quelle: 'm365', id: 'm-9', hash: 'm-9', pfad: '/a', durch: 'cc' };
    await verarbeite([mail('m-9', 'Rechnung')], deps(z, ki, [vermerk]));
    expect(aufrufe).toBe(1);
  });
});
