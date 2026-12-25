import { describe, it, expect } from 'bun:test';
import { quelleVonPostfach } from '../original.js';

/* Mail-Vorschau gesendeter Mails in „Nicht zugeordnet“ (Owner 25.12.2026): Postfachadresse → Quelle. */
describe('quelleVonPostfach', () => {
  it('ordnet M365-Postfächer, Yahoo, Gmail und GMX zu', () => {
    expect(quelleVonPostfach('juergen.bickel@bikolino.com')).toBe('m365');
    expect(quelleVonPostfach('Data@Bikolino.com')).toBe('data');
    expect(quelleVonPostfach('rechnung@bikolino.com')).toBe('rechnung');
    expect(quelleVonPostfach('jemand@yahoo.de')).toBe('yahoo');
    expect(quelleVonPostfach('jemand@gmail.com')).toBe('gmail');
    expect(quelleVonPostfach('jemand@gmx.de')).toBe('gmx');
  });
  it('unbekannt oder leer → null', () => {
    expect(quelleVonPostfach('x@example.org')).toBeNull();
    expect(quelleVonPostfach('')).toBeNull();
  });
});
