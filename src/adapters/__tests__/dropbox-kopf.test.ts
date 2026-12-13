/** Kopfzeile Dropbox-API-Arg mit Umlauten und € (Owner-Befund 13.12.2026: 19 SWT-Dateien nie lesbar). */
import { describe, expect, test } from 'bun:test';
import { apiArgKopf } from '../dropbox.js';

describe('apiArgKopf', () => {
  const pfad = '/Austausch/SWT Rechnungen 2026/2026-01-08_SWT 339065 - Schönhalde 28 Rechnung 4.102,08€.pdf';
  test('nur ASCII, als Kopfzeile zulässig, und JSON ergibt denselben Pfad', () => {
    const k = apiArgKopf({ path: pfad });
    expect(/^[\x20-\x7e]*$/.test(k)).toBe(true);
    expect(k).toContain('Sch\\u00f6nhalde');
    expect(k).toContain('\\u20ac');
    expect(JSON.parse(k)).toEqual({ path: pfad });
    expect(() => new Headers({ 'Dropbox-API-Arg': k })).not.toThrow();
  });
  test('reiner ASCII-Pfad bleibt unverändert', () => {
    expect(apiArgKopf({ path: '/a/b.pdf', mode: 'overwrite' })).toBe(JSON.stringify({ path: '/a/b.pdf', mode: 'overwrite' }));
  });
});
