/**
 * Eigene Ablagen (Owner 10.12.2026): Vermerk, Erkennung über ID/Hash, Hash-Formen der Ablagen.
 * Der quickXorHash wurde am 10.12.2026 gegen zwei echte SharePoint-Dateien geprüft
 * (Register-Hash = berechneter Hash, Report report-eigene-ablagen-20261210-*.md).
 */
import { describe, expect, test } from 'bun:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  quickXorHash, dropboxContentHash, ablageHash, vermerkeEigeneAblage, ladeEigeneAblagen, findeEigeneAblage,
  eigeneAblagenPfad, type EigeneAblage,
} from '../eigene-ablage.js';

describe('quickXorHash', () => {
  test('leere Datei: 20 Nullbytes', () => {
    expect(quickXorHash(new Uint8Array())).toBe(Buffer.alloc(20).toString('base64'));
  });
  test('ein Byte: Byte an Stelle 0, Länge 1 in Byte 12 (von Hand hergeleitet)', () => {
    const soll = Buffer.alloc(20); soll[0] = 0x4a; soll[12] = 1;
    expect(quickXorHash(Buffer.from('J'))).toBe(soll.toString('base64'));
  });
  test('zweites Byte 11 Bit weiter', () => {
    const soll = Buffer.alloc(20); soll[0] = 0x01; soll[1] = 0x01 << 3; soll[12] = 2;
    expect(quickXorHash(Buffer.from([0x01, 0x01]))).toBe(soll.toString('base64'));
  });
  test('Bytes im Abstand 160 fallen auf dieselbe Stelle und löschen sich aus', () => {
    const a = Buffer.alloc(321); a[0] = 7; a[160] = 7;
    const b = Buffer.alloc(321);
    expect(quickXorHash(a)).toBe(quickXorHash(b));
  });
  test('anderer Inhalt, anderer Hash; Umbenennen ändert nichts (nur Inhalt zählt)', () => {
    const x = crypto.randomBytes(5000);
    const y = Buffer.from(x); y[4999] ^= 1;
    expect(quickXorHash(x)).not.toBe(quickXorHash(y));
    expect(quickXorHash(Buffer.from(x))).toBe(quickXorHash(x));
  });
});

describe('Dropbox content_hash', () => {
  test('leere Datei = SHA-256 über nichts', () => {
    expect(dropboxContentHash(new Uint8Array())).toBe(crypto.createHash('sha256').digest('hex'));
  });
  test('ein Block = SHA-256 über den SHA-256 des Blocks', () => {
    const x = Buffer.from('Beleg');
    const block = crypto.createHash('sha256').update(x).digest();
    expect(dropboxContentHash(x)).toBe(crypto.createHash('sha256').update(block).digest('hex'));
  });
  test('ablageHash wählt die Form nach Quelle', () => {
    const x = Buffer.from('x');
    expect(ablageHash('dropbox', x)).toBe(dropboxContentHash(x));
    expect(ablageHash('sharepoint', x)).toBe(quickXorHash(x));
  });
});

describe('Vermerk und Erkennung', () => {
  const basis: EigeneAblage = { zeit: '2026-12-10T08:00:00.000Z', quelle: 'sharepoint', id: 'ID1', hash: 'H1', pfad: '/Scans/a.pdf', vorgang: 'v-11111111', durch: 'cc' };

  test('Vermerk wird angehängt und gelesen; ohne ID und Hash abgelehnt', () => {
    const z = fs.mkdtempSync(path.join(os.tmpdir(), 'eigen-'));
    vermerkeEigeneAblage(z, basis);
    vermerkeEigeneAblage(z, { ...basis, id: 'ID2', hash: 'H2', zeit: '2026-12-10T09:00:00.000Z' });
    fs.appendFileSync(eigeneAblagenPfad(z), 'kaputt\n');
    expect(ladeEigeneAblagen(z, new Date('2026-12-10T10:00:00Z'))).toHaveLength(2);
    expect(() => vermerkeEigeneAblage(z, { ...basis, id: undefined, hash: undefined })).toThrow();
  });

  test('Umbau Stufe 4: alte Vermerke (> 60 Tage) zählen dauerhaft – keine Frist für den Herkunftsschutz', () => {
    const z = fs.mkdtempSync(path.join(os.tmpdir(), 'eigen-'));
    vermerkeEigeneAblage(z, { ...basis, zeit: '2026-09-01T00:00:00.000Z' });
    expect(ladeEigeneAblagen(z, new Date('2027-12-10T10:00:00Z'))).toHaveLength(1);
  });

  test('Treffer über ID (umbenannt, Hash fehlt im Register)', () => {
    expect(findeEigeneAblage([basis], { quelle: 'sharepoint', id: 'ID1', hash: '' })?.vorgang).toBe('v-11111111');
  });
  test('Treffer über Hash (Kopie mit neuer ID)', () => {
    expect(findeEigeneAblage([basis], { quelle: 'sharepoint', id: 'ANDERE', hash: 'H1' })).not.toBeNull();
  });
  test('NEGATIV: gleiche ID in anderer Quelle, leere Werte, fremde Datei', () => {
    expect(findeEigeneAblage([basis], { quelle: 'dropbox', id: 'ID1', hash: 'H1' })).toBeNull();
    expect(findeEigeneAblage([{ ...basis, id: '', hash: '' }], { quelle: 'sharepoint', id: '', hash: '' })).toBeNull();
    expect(findeEigeneAblage([basis], { quelle: 'sharepoint', id: 'X', hash: 'Y' })).toBeNull();
  });
  test('mehrere Treffer: der jüngste Vermerk gilt', () => {
    const neuer = { ...basis, zeit: '2026-12-10T12:00:00.000Z', vorgang: 'v-22222222' };
    expect(findeEigeneAblage([neuer, basis], { quelle: 'sharepoint', id: 'ID1' })?.vorgang).toBe('v-22222222');
  });
});
