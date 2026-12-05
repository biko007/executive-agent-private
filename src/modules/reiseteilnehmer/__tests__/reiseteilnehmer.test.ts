/**
 * Reiseteilnehmer-Register (Owner-Auftrag 05.12.2026). Nur Dateiablage in einem
 * Temp-Ordner; das Audit läuft gegen die Test-DB (C1), sein Ausfall bricht nichts.
 *
 * Belegt:
 *   * Rundlauf Person anlegen/ändern, leeres Feld löscht, Datumsformat, Pflichtname
 *   * Datei liegt mit Rechten 600, keine Temp-Reste (atomar)
 *   * Passkopie: nur PDF/JPG/PNG nach Magic Bytes, ≤ 8 MB, Name aus dem Kürzel
 *   * Pfadausbruch über Kürzel oder Reise-ID abgewiesen
 *   * Reise-Zuordnung nur mit bekannten Kürzeln
 *   * Routen: Audit enthält nur Feldnamen, nie Werte
 *   * Verschlüsselung: keine Klartextdatei, kein Klartextwert auf der Platte, Umstellung
 *     der Klartextablage, falscher Schlüssel und vertauschte Datei scheitern
 *   * Statisch: kein Modul für Telegram, Briefing, Sekretariat, Neuheiten, Report-Watcher liest das Register
 */
import { describe, expect, test, beforeEach, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reiseteilnehmer-'));
process.env.REISETEILNEHMER_DIR = tmp;
process.env.BANKING_ENCRYPTION_KEY ||= 'a'.repeat(64);
const store = await import('../store.js');
const routes = await import('../routes.js');
const krypto = await import('../krypto.js');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);
const PDF = Buffer.from('%PDF-1.4\n%test\n');
const anfrage = (koerper: unknown) => Readable.from([Buffer.from(JSON.stringify(koerper))]) as any;

beforeEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { recursive: true }); });
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

describe('Register', () => {
  test('Rundlauf, leeres Feld löscht, Rechte 600, keine Temp-Reste', () => {
    const a = store.speicherePerson('juergen', { rufname: 'Jürgen', name_im_pass: 'Juergen Bickel', pass_nummer: 'C01X00T47' });
    expect(a.geaendert.sort()).toEqual(['name_im_pass', 'pass_nummer', 'rufname']);
    const b = store.speicherePerson('juergen', { pass_nummer: '', email: 'x@example.org' });
    expect(b.geaendert.sort()).toEqual(['email', 'pass_nummer']);
    const r = store.lade();
    expect(r.personen[0].pass_nummer).toBeUndefined();
    expect(r.personen[0].email).toBe('x@example.org');
    const datei = path.join(tmp, 'teilnehmer.json.enc');
    expect(fs.existsSync(path.join(tmp, 'teilnehmer.json'))).toBe(false);
    expect(fs.readFileSync(datei).includes(Buffer.from('x@example.org'))).toBe(false);
    expect((fs.statSync(datei).mode & 0o777).toString(8)).toBe('600');
    expect(fs.readdirSync(tmp).filter((f) => f.includes('.tmp-'))).toEqual([]);
  });

  test('Datum nur ISO, Name ist Pflicht, unbekannte Felder werden ignoriert', () => {
    expect(() => store.speicherePerson('lea', { rufname: 'Lea', geburtsdatum: '1.2.2005' })).toThrow('JJJJ-MM-TT');
    expect(() => store.speicherePerson('olivia', { email: 'o@example.org' })).toThrow('Pflicht');
    const p = store.speicherePerson('claudia', { rufname: 'Claudia', boese: 'x' }).person;
    expect(p.boese).toBeUndefined();
  });

  test('Kürzel und Reise-ID gegen Pfadausbruch', () => {
    expect(() => store.speicherePerson('../x', { rufname: 'x' })).toThrow('Kürzel');
    expect(() => store.speicherePasskopie('..', PNG)).toThrow('Kürzel');
    expect(() => store.setzeReise('../../etc', [])).toThrow('Reise-ID');
  });

  test('Passkopie: Typ nach Magic Bytes, Größe, Name aus dem Kürzel, Ersatz räumt alte Datei', () => {
    store.speicherePerson('lea', { rufname: 'Lea' });
    expect(() => store.speicherePasskopie('lea', Buffer.from('<html>'))).toThrow('PDF, JPG oder PNG');
    expect(() => store.speicherePasskopie('lea', Buffer.alloc(store.PASS_MAX_BYTES + 1, 0x25))).toThrow('8 MB');
    expect(() => store.speicherePasskopie('fremd', PNG)).toThrow('unbekannt');
    expect(store.speicherePasskopie('lea', PNG).datei).toBe('lea-pass.png.enc');
    expect(store.speicherePasskopie('lea', PDF).datei).toBe('lea-pass.pdf.enc');
    expect(fs.readdirSync(path.join(tmp, 'pass')).sort()).toEqual(['lea-pass.pdf.enc']);
    const roh = fs.readFileSync(path.join(tmp, 'pass', 'lea-pass.pdf.enc'));
    expect(krypto.istVerschluesselt(roh)).toBe(true);
    expect(roh.includes(Buffer.from('%PDF-'))).toBe(false);
    expect((fs.statSync(path.join(tmp, 'pass', 'lea-pass.pdf.enc')).mode & 0o777).toString(8)).toBe('600');
    const k = store.lesePasskopie('lea');
    expect(k.typ).toBe('application/pdf');
    expect(k.name).toBe('lea-pass.pdf');
    expect(k.inhalt.equals(PDF)).toBe(true);
    // Personalausweis als zweite Kopie, eigene Datei und eigene Rolle
    expect(store.speicherePasskopie('lea', PNG, 'ausweis').datei).toBe('lea-ausweis.png.enc');
    expect(fs.readdirSync(path.join(tmp, 'pass')).sort()).toEqual(['lea-ausweis.png.enc', 'lea-pass.pdf.enc']);
    expect(store.lesePasskopie('lea', 'ausweis').inhalt.equals(PNG)).toBe(true);
    expect(store.lesePasskopie('lea', 'pass').inhalt.equals(PDF)).toBe(true);
    expect(() => store.speicherePasskopie('lea', PNG, 'boese' as any)).toThrow('Art');
  });

  test('Reise-Zuordnung nur mit bekannten Kürzeln; leere Liste entfernt die Reise', () => {
    store.speicherePerson('juergen', { rufname: 'Jürgen' });
    expect(() => store.setzeReise('261228-trip-marrakesch', ['juergen', 'niemand'])).toThrow('niemand');
    expect(store.setzeReise('261228-trip-marrakesch', ['juergen', 'juergen'])).toEqual(['juergen']);
    store.setzeReise('261228-trip-marrakesch', []);
    expect(store.lade().reisen['261228-trip-marrakesch']).toBeUndefined();
  });
});

describe('Verschlüsselung', () => {
  test('Klartextablage wird beim ersten Lesen umgestellt, Klartext danach entfernt', () => {
    fs.mkdirSync(path.join(tmp, 'pass'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'pass', 'olivia-pass.png'), PNG);
    fs.writeFileSync(path.join(tmp, 'teilnehmer.json'), JSON.stringify({ personen: [{ id: 'olivia', aktiv: true, rufname: 'Olivia', pass_nummer: 'C9TEST123', pass_kopie: 'olivia-pass.png' }], reisen: { r1: ['olivia'] } }));
    const r = store.lade();
    expect(r.personen[0].pass_nummer).toBe('C9TEST123');
    expect(r.personen[0].pass_kopie).toBe('olivia-pass.png.enc');
    expect(r.reisen.r1).toEqual(['olivia']);
    expect(fs.existsSync(path.join(tmp, 'teilnehmer.json'))).toBe(false);
    expect(fs.readdirSync(path.join(tmp, 'pass'))).toEqual(['olivia-pass.png.enc']);
    expect(store.lesePasskopie('olivia').inhalt.equals(PNG)).toBe(true);
    expect(fs.readFileSync(path.join(tmp, 'teilnehmer.json.enc')).includes(Buffer.from('C9TEST123'))).toBe(false);
  });

  test('falscher Schlüssel und vertauschte Rolle scheitern, fehlender Schlüssel ebenso', () => {
    const c = krypto.verschluessele(Buffer.from('geheim'), 'pass:lea');
    expect(krypto.entschluessele(c, 'pass:lea').toString()).toBe('geheim');
    expect(() => krypto.entschluessele(c, 'pass:olivia')).toThrow('Entschlüsseln');
    const alt = process.env.BANKING_ENCRYPTION_KEY;
    process.env.BANKING_ENCRYPTION_KEY = 'b'.repeat(64);
    try { expect(() => krypto.entschluessele(c, 'pass:lea')).toThrow('Entschlüsseln'); }
    finally { process.env.BANKING_ENCRYPTION_KEY = alt; }
    delete process.env.BANKING_ENCRYPTION_KEY;
    try { expect(() => krypto.verschluessele(Buffer.from('x'), 'r')).toThrow('Schlüssel'); }
    finally { process.env.BANKING_ENCRYPTION_KEY = alt; }
  });
});

describe('Routen', () => {
  test('PUT, Passkopie, Reise, DELETE deaktiviert; unbekannte Route 404', async () => {
    let r = await routes.behandle('PUT', '/api/reiseteilnehmer/person/juergen', anfrage({ rufname: 'Jürgen', pass_nummer: 'C01X00T47' }));
    expect(r.status).toBe(200);
    r = await routes.behandle('POST', '/api/reiseteilnehmer/person/juergen/passkopie', anfrage({ base64: PNG.toString('base64') }));
    expect(r.status).toBe(200);
    r = await routes.behandle('GET', '/api/reiseteilnehmer/person/juergen/passkopie', anfrage({}));
    expect((r.daten as any).typ).toBe('image/png');
    await expect(routes.behandle('GET', '/api/reiseteilnehmer/person/juergen/ausweiskopie', anfrage({}))).rejects.toThrow('Keine Ausweiskopie');
    r = await routes.behandle('POST', '/api/reiseteilnehmer/person/juergen/ausweiskopie', anfrage({ base64: PDF.toString('base64') }));
    expect((r.daten as any).datei).toBe('juergen-ausweis.pdf.enc');
    r = await routes.behandle('GET', '/api/reiseteilnehmer/person/juergen/ausweiskopie', anfrage({}));
    expect((r.daten as any).typ).toBe('application/pdf');
    r = await routes.behandle('PUT', '/api/reiseteilnehmer/reise/261228-trip-marrakesch', anfrage({ teilnehmer: ['juergen'] }));
    expect((r.daten as any).teilnehmer).toEqual(['juergen']);
    r = await routes.behandle('DELETE', '/api/reiseteilnehmer/person/juergen', anfrage({}));
    expect((r.daten as any).aktiv).toBe(false);
    expect(store.lade().personen.length).toBe(1);
    expect((await routes.behandle('GET', '/api/reiseteilnehmer/x', anfrage({}))).status).toBe(404);
  });

  test('Audit-Aufrufe enthalten nur Feldnamen, nie Werte', () => {
    const quelle = fs.readFileSync(path.join(import.meta.dir, '..', 'routes.ts'), 'utf-8');
    const aufrufe = [...quelle.matchAll(/await audit\([^;]+;/g)].map((m) => m[0]);
    expect(aufrufe.length).toBe(4);   // aendern, deaktivieren, Kopie (pass|ausweis), reise
    for (const a of aufrufe) expect(a).not.toMatch(/pass_nummer|miles_and_more|geburtsdatum|eingabe|k\.base64|person\b[^.]/);
  });
});

describe('nie extern', () => {
  test('kein Modul für Telegram, Briefing, Sekretariat, Neuheiten oder Report-Watcher liest das Register', () => {
    const wurzel = path.resolve(import.meta.dir, '..', '..', '..', '..');
    const verdaechtig: string[] = [];
    const durchsuche = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) { if (!['node_modules', '__tests__', 'reiseteilnehmer'].includes(e.name)) durchsuche(p); continue; }
        if (!/\.(ts|mjs|js)$/.test(e.name)) continue;
        if (/reiseteilnehmer/.test(fs.readFileSync(p, 'utf-8'))) verdaechtig.push(path.relative(wurzel, p));
      }
    };
    durchsuche(path.join(wurzel, 'src'));
    // einzig erlaubt: keine Fundstelle außerhalb des Moduls (Registrierung steht in index.ts im Repo-Wurzelverzeichnis)
    expect(verdaechtig).toEqual([]);
  });
});
