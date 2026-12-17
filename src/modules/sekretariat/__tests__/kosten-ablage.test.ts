/**
 * Bereinigung Neuheiten 01.12.2026: Prompt-Cache (Blöcke), Kosten mit Cache,
 * keine Dropbox-Ablagepfade in Vorschlägen, Objekt bleibt leer bei Mandant,
 * Dropbox-Report mit UTF-8-BOM.
 */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  systemBloecke, systemBloeckeApi, systemPrompt, kostenUsd, ohneDropboxAblage, maskiereBewertung, verarbeite, ladeSpeicher, wendeAn,
  type Bewertung, type Element, type KiClient,
} from '../index.js';
import { dropboxText } from '../../neuheiten/bericht.js';
import { STANDARD_REGELN } from '../../mail-register/relevanz.js';
import { STANDARD_DOK_REGELN } from '../../doc-register/relevanz.js';

const kontext = { objekte: [{ kuerzel: 'MG24', adresse: 'Marktgasse 24, 78532 Tuttlingen' }], kontakte: ['A — Mieter (MG24)'], fristen: [], vorgaben: ['Regel X'] };

function bew(teil: Partial<Bewertung> = {}): Bewertung {
  return {
    relevant: true, begruendung: 'Rechnung', objekt: 'abc-raum',
    vorgang: { bestehend: null, titel: 'Rechnung X' }, art: 'rechnung',
    fakten: { betraege: [], nummern: [], fristen: [], zaehlerstaende: [] },
    erwartet: null, bis: null, vorschlag: 'a', naechsterSchritt: 'Beleg ablegen unter /Austausch/Buchhaltung/bikolino/2026-11/; buchen', ...teil,
  };
}
const mail = (kennung: string, titel: string, datum: string): Element => ({
  typ: 'mail', kennung, quelle: 'm365', datum, titel, von: 'x@y.de', vonName: 'X', text: 'Rechnung', messageId: `<${kennung}@x>`,
  threadIds: [], ordner: 'Posteingang', kopf: {},
} as Element);

describe('Prompt-Cache', () => {
  test('fester Teil zuerst, Vorgänge danach, im Lauf Geändertes als eigener Block', () => {
    const b = systemBloecke({ ...kontext, vorgaenge: ['v-1 | K | T | MG24 | –'], vorgaengeNeu: ['v-2 | K2 | T2 | MG24 | –'] });
    expect(b).toHaveLength(3);
    expect(b[0]).toContain('## Owner-Vorgaben');
    expect(b[0]).not.toContain('## Offene Vorgänge');
    expect(b[1]).toContain('v-1');
    expect(b[2]).toContain('v-2');
    const api = systemBloeckeApi(b);
    expect(api.filter((x) => x.cache_control)).toHaveLength(2);
    expect(api[2].cache_control).toBeUndefined();
    expect(systemPrompt({ ...kontext, vorgaenge: [] })).toContain('- keine');
  });

  test('Vorgangsliste bleibt im Lauf gleich, neue Vorgänge kommen als Nachtrag', async () => {
    const z = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-cache-'));
    const systeme: string[][] = [];
    const ki: KiClient = async (s) => {
      systeme.push(Array.isArray(s) ? s : [s]);
      return { text: JSON.stringify(bew({ vorgang: { bestehend: null, titel: `Rechnung ${systeme.length}` } })), tokensEin: 1000, tokensAus: 100, cacheLesen: 800 };
    };
    const e = await verarbeite([mail('m-1', 'Rechnung 1', '2026-12-01T08:00:00Z'), mail('m-2', 'Rechnung 2', '2026-12-01T08:01:00Z')], {
      zustand: z, regeln: STANDARD_REGELN, dokRegeln: STANDARD_DOK_REGELN, ki, kontext, deckelProStunde: null, jetzt: new Date('2026-12-01T09:00:00Z'),
    });
    expect(systeme[0][0]).toBe(systeme[1][0]);
    expect(systeme[0][1]).toBe(systeme[1][1]);
    expect(systeme[1][2]).toContain('Rechnung 1');
    expect(e.cacheLesen).toBe(1600);
    expect(e.kostenUsd).toBeCloseTo(kostenUsd(2000, 200, 1600, 0), 6);
  });
});

describe('Kosten', () => {
  test('Listenpreis claude-sonnet-5-5 (seit 09.12.2026): 2 $ ein, Cache lesen 0,10 $, schreiben 2,50 $, aus 10 $', () => {
    expect(kostenUsd(1_000_000, 0, 0, 0, 'claude-sonnet-5-5')).toBe(2);
    expect(kostenUsd(1_000_000, 0, 1_000_000, 0, 'claude-sonnet-5-5')).toBeCloseTo(0.1, 6);
    expect(kostenUsd(1_000_000, 0, 0, 1_000_000, 'claude-sonnet-5-5')).toBeCloseTo(2.5, 6);
    expect(kostenUsd(0, 1_000_000, 0, 0, 'claude-sonnet-5-5')).toBe(10);
  });
  test('Listenpreis claude-opus-5-5 (Produktionsmodell seit 17.12.2026): 4 $ ein, Cache lesen 0,20 $, schreiben 5 $, aus 20 $', () => {
    expect(kostenUsd(1_000_000, 0)).toBe(4);
    expect(kostenUsd(1_000_000, 0, 1_000_000, 0)).toBeCloseTo(0.2, 6);
    expect(kostenUsd(1_000_000, 0, 0, 1_000_000)).toBeCloseTo(5, 6);
    expect(kostenUsd(0, 1_000_000)).toBe(20);
  });
});

describe('Ablage ohne Dropbox-Pfade', () => {
  test('Dropbox-Pfad wird ersetzt, Austausch_SP bleibt', () => {
    expect(ohneDropboxAblage('Beleg ablegen unter /Austausch/belege-bk2026/ABC/x.pdf; Buchung')).not.toContain('/Austausch/');
    expect(ohneDropboxAblage('in Scans/Austausch_SP/Buchhaltung 2026-11 bikolino')).toBe('in Scans/Austausch_SP/Buchhaltung 2026-11 bikolino');
    expect(maskiereBewertung(bew()).naechsterSchritt).toContain('SharePoint-Monatsstapel');
  });
});

describe('Mandant ohne Objekt', () => {
  test('per Korrektur geleertes Objekt wird nicht wieder gefüllt', async () => {
    const z = fs.mkdtempSync(path.join(os.tmpdir(), 'sek-mandant-'));
    const ki: KiClient = async () => ({ text: JSON.stringify(bew()), tokensEin: 10, tokensAus: 10 });
    const d = { zustand: z, regeln: STANDARD_REGELN, dokRegeln: STANDARD_DOK_REGELN, ki, kontext, deckelProStunde: null, jetzt: new Date('2026-12-01T09:00:00Z') };
    await verarbeite([mail('m-1', 'Rechnung X', '2026-12-01T08:00:00Z')], d);
    const pv = path.join(z, 'vorgaenge.json');
    const vj = JSON.parse(fs.readFileSync(pv, 'utf-8'));
    const v = vj.vorgaenge[0];
    expect(v.objekt).toBe('abc-raum');
    wendeAn(vj.vorgaenge, { zeit: 'z', quelle: 't', art: 'fehler', bezug: [], befund: 'b', aenderung: { vorgang: v.kennung, objekt: null, mandant: 'bikolino' } }, 'z');
    fs.writeFileSync(pv, JSON.stringify(vj));
    const ki2: KiClient = async () => ({ text: JSON.stringify(bew({ vorgang: { bestehend: v.kennung, titel: 'Rechnung X' } })), tokensEin: 10, tokensAus: 10 });
    await verarbeite([mail('m-2', 'Rechnung X Nachtrag', '2026-12-01T08:30:00Z')], { ...d, ki: ki2 });
    const nach = ladeSpeicher(z).vorgaenge.find((x) => x.kennung === v.kennung)!;
    expect(nach.elemente).toHaveLength(2);
    expect(nach.objekt).toBeNull();
    expect(nach.mandant).toBe('bikolino');
  });
});

describe('Dropbox-Report', () => {
  test('UTF-8 mit BOM, genau einmal', () => {
    const b = dropboxText('Vorgänge · €');
    expect(b.subarray(0, 3).toString('hex')).toBe('efbbbf');
    expect(b.subarray(3).toString('utf-8')).toBe('Vorgänge · €');
    expect(dropboxText('﻿x').subarray(3).toString('utf-8')).toBe('x');
  });
});
