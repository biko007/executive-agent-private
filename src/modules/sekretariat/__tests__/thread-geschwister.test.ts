/**
 * Owner „Freigabe Thread-Geschwister“ (15.12.2026), Fall N24-Aufzug vom 10.12.2026:
 * Bauser schickte „Fw: Aufzug defekt“ (08:06) und „Re: Aufzug defekt“ (08:40). Beide verweisen nur
 * auf die GMX-Mail der Mieterin, die selbst nie erfasst wurde — die Thread-Regel kannte nur
 * Eltern/Kind, die zweite Mail wurde ein eigener Vorgang.
 * Messlatte:
 *   1. Geschwister mit gemeinsamer, unbekannter Ursprungskennung → derselbe Vorgang.
 *   2. Direkter Verweis (Eltern/Kind) hat weiter Vorrang.
 *   3. Geschwister in zwei verschiedenen Vorgängen → keine harte Zuordnung (KI entscheidet).
 *   4. Geschwister älter als GESCHWISTER_TAGE → keine harte Zuordnung (Ticketsysteme).
 *   5. Ohne Verlaufskennungen → nichts.
 *   7. Anderer Betreff (Ticketsystem mit Dauer-Verlauf) → keine harte Zuordnung.
 */
import { describe, expect, test } from 'bun:test';
import { vorgangPerThread, GESCHWISTER_TAGE } from '../lauf.js';

const URSPRUNG = '<222C12E2-4EEE-4586-B87E-0270561EF2B0@gmx.de>';

function stand(datum: string, vorgang: string, extra: Record<string, unknown> = {}) {
  return { kennung: `m-${Math.random().toString(16).slice(2, 10)}`, typ: 'mail', quelle: 'm365', datum, titel: 'Fw: Aufzug defekt ',
    von: 'matthias.bauser@bikolino.com', status: 'vorschlag', kette: {}, netz: [], vorgang, ...extra };
}
function speicher(...el: any[]): any {
  return { vorgaenge: [], elemente: Object.fromEntries(el.map((x) => [x.kennung, x])) };
}
function neueMail(datum: string, threadIds: string[]): any {
  return { typ: 'mail', kennung: 'm-da7d308b', quelle: 'm365', datum, titel: 'Re: Aufzug defekt ', von: 'matthias.bauser@bikolino.com',
    messageId: '<FRVP281MB576758DDD9962499E6D3DA979D542@FRVP281MB5767.DEUP281.PROD.OUTLOOK.COM>', threadIds };
}

describe('Thread-Geschwister (N24-Aufzug 10.12.2026)', () => {
  test('1. Fw und Re zur selben unbekannten Mieterinnen-Mail landen im selben Vorgang', () => {
    const fw = stand('2026-12-10T08:06:20Z', 'v-4f055db4', { messageId: '<FRVP281MB5767FC64B0AD10EED0B50CBA9D542@FRVP281MB5767.DEUP281.PROD.OUTLOOK.COM>', threadIds: [URSPRUNG] });
    expect(vorgangPerThread(neueMail('2026-12-10T08:40:18Z', [URSPRUNG.toLowerCase()]), speicher(fw))).toBe('v-4f055db4');
  });

  test('2. Direkter Verweis auf eine bekannte Mail hat Vorrang vor Geschwistern', () => {
    const eltern = stand('2026-12-09T10:00:00Z', 'v-eltern', { messageId: '<eltern@x.de>' });
    const geschwister = stand('2026-12-10T08:00:00Z', 'v-geschwister', { messageId: '<g@x.de>', threadIds: [URSPRUNG] });
    expect(vorgangPerThread(neueMail('2026-12-10T09:00:00Z', [URSPRUNG, '<eltern@x.de>']), speicher(eltern, geschwister))).toBe('v-eltern');
  });

  test('3. Geschwister in zwei Vorgängen: keine harte Zuordnung', () => {
    const a = stand('2026-12-10T08:00:00Z', 'v-a', { messageId: '<a@x.de>', threadIds: [URSPRUNG] });
    const b = stand('2026-12-10T08:10:00Z', 'v-b', { messageId: '<b@x.de>', threadIds: [URSPRUNG] });
    expect(vorgangPerThread(neueMail('2026-12-10T09:00:00Z', [URSPRUNG]), speicher(a, b))).toBeNull();
  });

  test('4. Geschwister älter als die Frist: keine harte Zuordnung', () => {
    const alt = stand('2026-09-01T08:00:00Z', 'v-alt', { messageId: '<alt@x.de>', threadIds: [URSPRUNG] });
    const tage = (Date.parse('2026-12-10T09:00:00Z') - Date.parse('2026-09-01T08:00:00Z')) / 86_400_000;
    expect(tage).toBeGreaterThan(GESCHWISTER_TAGE);
    expect(vorgangPerThread(neueMail('2026-12-10T09:00:00Z', [URSPRUNG]), speicher(alt))).toBeNull();
  });

  test('5. Ohne Verlaufskennungen und ohne Vorgang: nichts', () => {
    const ohneVorgang = stand('2026-12-10T08:00:00Z', undefined as any, { messageId: '<o@x.de>', threadIds: [URSPRUNG] });
    expect(vorgangPerThread(neueMail('2026-12-10T09:00:00Z', []), speicher(ohneVorgang))).toBeNull();
    expect(vorgangPerThread(neueMail('2026-12-10T09:00:00Z', [URSPRUNG]), speicher(ohneVorgang))).toBeNull();
  });

  test('6. Die eigene Kopie derselben Mail (gleiche Message-ID) zählt nicht als Geschwister', () => {
    const kopie = stand('2026-12-10T08:40:18Z', 'v-kopie', { messageId: '<FRVP281MB576758DDD9962499E6D3DA979D542@FRVP281MB5767.DEUP281.PROD.OUTLOOK.COM>', threadIds: [URSPRUNG] });
    expect(vorgangPerThread(neueMail('2026-12-10T08:40:18Z', [URSPRUNG]), speicher(kopie))).toBeNull();
  });

  test('7. Geschwister mit anderem Betreff (Ticketsystem): keine harte Zuordnung', () => {
    const anders = stand('2026-12-10T08:00:00Z', 'v-ticket', { messageId: '<t@x.de>', threadIds: [URSPRUNG], titel: 'Re: Ihre Anfrage 4711' });
    expect(vorgangPerThread(neueMail('2026-12-10T09:00:00Z', [URSPRUNG]), speicher(anders))).toBeNull();
  });
});
