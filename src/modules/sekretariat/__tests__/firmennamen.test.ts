/** Firmennamen statt Internetadressen (Owner 09.12.2026: „Internetadressen sind keine Firmennamen … beheben“). */
import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { setupTestDb } from './test-db-setup.js';
import { istDomainTitel } from '../firmennamen.js';

describe('Domain-Titel erkennen', () => {
  test('Internetadressen ja, Namen nein', () => {
    for (const t of ['enbw.com', 'h6.hilton.com', 'ads-tec-energy.com', 'tobagrown.ca']) expect(istDomainTitel(t)).toBe(true);
    for (const t of ['EnBW', 'Booking.com', 'H. Maurer GmbH & Co. KG', 'Digitale-Fotografien.com', 'TobaGrown']) expect(istDomainTitel(t)).toBe(false);
  });
});

describe('Benennen und Zusammenführen (Test-DB)', () => {
  let cleanup: () => Promise<void>;
  beforeAll(async () => { cleanup = (await setupTestDb()).cleanup; });
  afterAll(async () => { if (cleanup) await cleanup(); });

  test('Domain → Name; gleiche Firma → zusammengeführt; Stammdaten und echte Namen unberührt', async () => {
    const db = await import('../../../shared/db/index.js');
    const { firmenBenennen } = await import('../firmennamen.js');
    const ein = (id: string, titel: string, quelle: string, merkmale: string[] = []) =>
      db.query(`INSERT INTO sek_bezuege (id, art, titel, merkmale, quelle) VALUES ($1,'firma',$2,$3,$4)`, [id, titel, merkmale, quelle]);
    await ein('firma:h-maurer-gmbh-co-kg', 'H. Maurer GmbH & Co. KG', 'owner');
    await ein('firma:maurer-schramberg-de', 'maurer-schramberg.de', 'auto', ['@maurer-schramberg.de']);
    await ein('firma:enbw-com', 'enbw.com', 'auto', ['@enbw.com']);
    await ein('firma:aircanada-ca', 'aircanada.ca', 'auto', ['@aircanada.ca']);
    await ein('firma:aircanada-com', 'aircanada.com', 'auto', ['@aircanada.com']);
    await ein('firma:stamm-de', 'stamm.de', 'stamm');
    const antwort: Record<string, string> = {
      'maurer-schramberg.de': '{"name":"H. Maurer","gleich":"firma:h-maurer-gmbh-co-kg","grund":"x"}',
      'enbw.com': '{"name":"EnBW","gleich":null,"grund":"x"}',
      'aircanada.ca': '{"name":"Air Canada","gleich":null,"grund":"x"}',
      'aircanada.com': '{"name":"Air Canada","gleich":null,"grund":"x"}',
    };
    const gefragt: string[] = [];
    const ki = async (_s: string, n: string) => { const d = JSON.parse(n).domain; gefragt.push(d); return { text: antwort[d], tokensEin: 10, tokensAus: 5 }; };
    const r = await firmenBenennen({ ki: ki as any });
    expect(gefragt).not.toContain('stamm.de');
    expect(r).toMatchObject({ geprueft: 4, umbenannt: 2, zusammengefuehrt: 2 });
    const { rows } = await db.query(`SELECT id, titel, status, ziel, merkmale FROM sek_bezuege ORDER BY id`);
    const b = Object.fromEntries(rows.map((x: any) => [x.id, x]));
    expect(b['firma:enbw-com'].titel).toBe('EnBW');
    expect(b['firma:maurer-schramberg-de']).toMatchObject({ status: 'zusammengefuehrt', ziel: 'firma:h-maurer-gmbh-co-kg' });
    expect(b['firma:h-maurer-gmbh-co-kg'].merkmale).toContain('@maurer-schramberg.de');   // Abgleich findet die Domain weiter
    expect(b['firma:aircanada-com']).toMatchObject({ status: 'zusammengefuehrt', ziel: 'firma:aircanada-ca' });
    expect(b['firma:stamm-de'].titel).toBe('stamm.de');
    expect((await firmenBenennen({ ki: ki as any })).geprueft).toBe(0);   // nichts mehr zu tun
  });
});

import { erkenne, NK_MUSTER, nebenkostenThema } from '../bezug.js';
describe('Nebenkosten je Objekt (Owner 09.12.2026: „zusammenführen als Nebenkosten S28 … für alle anderen Objekte“)', () => {
  const v = (titel: string, kurz: string, objekt: string | null): any => ({ kennung: 'v-1', titel, kurz, objekt, elemente: [] });
  const bekannt: any[] = [{ id: 'objekt:s28', art: 'objekt', titel: 'S28', merkmale: [], quelle: 'stamm', oberbezug: null }];
  test('NK-Vorgang mit Objekt → Thema „Nebenkosten <Objekt>“; KI-Jahresthema entfällt', () => {
    const el: any[] = [{ kennung: 'm-1', typ: 'mail', titel: 'x', von: 'a@b', bewertung: { bezuege: [{ art: 'thema', titel: 'NK-Abrechnung S28 2025' }] } }];
    const r = erkenne(v('S28 NK-Abrechnung 2025 W2', 'S28-NK2025-W2-Herr', 'S28'), el, bekannt);
    const ids = r.map((x) => x.bezug);
    expect(ids).toContain('thema:nebenkosten-s28');
    expect(r.find((x) => x.bezug === 'thema:nebenkosten-s28')!.neu?.titel).toBe('Nebenkosten S28');
    expect(ids.some((i) => /nk-abrechnung/.test(i))).toBe(false);
  });
  test('ohne Objekt oder ohne NK kein Nebenkosten-Thema; „Bank“ ist kein NK', () => {
    expect(erkenne(v('privat NK irgendwas', 'Privat-NK', null), [], bekannt).some((x) => x.bezug.startsWith('thema:nebenkosten'))).toBe(false);
    expect(erkenne(v('S28 Heizung Wartung', 'S28-Heizung', 'S28'), [], bekannt).some((x) => x.bezug.startsWith('thema:nebenkosten'))).toBe(false);
    expect(NK_MUSTER.test('Bank Konto')).toBe(false);
    expect(NK_MUSTER.test('L19 NK2025 Versand')).toBe(true);
    expect(nebenkostenThema('L19').id).toBe('thema:nebenkosten-l19');
  });
});
