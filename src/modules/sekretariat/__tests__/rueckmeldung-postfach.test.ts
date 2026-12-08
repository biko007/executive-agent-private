/**
 * Entwurfspostfach aus dem Reportkopf (Owner 08.12.2026): Entwürfe der Hausverwaltung N24/MG24 liegen in
 * data@bikolino.com. Ohne Zeile `postfach:` fände die Rückmeldung sie nicht, der Schritt bliebe „prüfen“
 * und würde überfällig. Fremde Domains werden nie als Suchpostfach übernommen.
 */
import { describe, expect, test } from 'bun:test';
import { leseReportKopf, entwurfPostfach } from '../rueckmeldung.js';

const kopf = (zeilen: string) => leseReportKopf('r.md', `---\n${zeilen}\n---\n# x\n`)!;

describe('Entwurfspostfach der Rückmeldung', () => {
  test('postfach: data@bikolino.com wird gelesen und geht vor', () => {
    const k = kopf('vorgang: v-1\nbetreff: "AW: Widerspruch"\nabsender: A\npostfach: data@bikolino.com');
    expect(k.postfach).toBe('data@bikolino.com');
    expect(entwurfPostfach(k, 'hans.dampf@bikolino.com')).toBe('data@bikolino.com');
  });

  test('ohne postfach: wie bisher A → Owner-Postfach, B → Hans Dampf', () => {
    expect(entwurfPostfach(kopf('absender: A'), 'hans.dampf@bikolino.com')).toBe('juergen.bickel@bikolino.com');
    expect(entwurfPostfach(kopf('absender: B'), 'hans.dampf@bikolino.com')).toBe('hans.dampf@bikolino.com');
    expect(entwurfPostfach(kopf('absender: B (Postfach fehlt)'), 'hans.dampf@bikolino.com')).toBe('juergen.bickel@bikolino.com');
  });

  test('fremde Domain wird ignoriert', () => {
    expect(entwurfPostfach(kopf('absender: A\npostfach: x@example.org'), null)).toBe('juergen.bickel@bikolino.com');
  });
});
