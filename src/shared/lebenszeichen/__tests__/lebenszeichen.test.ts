/** Lebenszeichen (Owner-Auftrag 29.11.2026, Teil A/C): nur läuft/gestört/pausiert, nie unbekannt. */
import { describe, expect, test } from 'bun:test';
import { pruefeDienste, pruefeIntegrationen, DIENSTE, INTEGRATIONEN, INSTAGRAM_ABRUF_STAND, type Zugriff } from '../index.js';

const JETZT = new Date('2026-11-29T12:00:00Z');
const vorTagen = (t: number) => new Date(JETZT.getTime() - t * 86_400_000).toISOString();

function zugriff(over: Partial<Zugriff> = {}, json: Record<string, any> = {}, rows: Record<string, any[]> = {}): Zugriff {
  return {
    unitAktiv: async () => true,
    http: async () => ({ ok: true, json: { connected: true } }),
    dbOk: async () => true,
    query: async (sql) => {
      for (const [k, v] of Object.entries(rows)) if (sql.includes(k)) return v;
      return [];
    },
    leseJson: (p) => {
      for (const [k, v] of Object.entries(json)) if (p.endsWith(k)) return v;
      return null;
    },
    jetzt: JETZT,
    pausiert: false,
    /* Gmail gilt hier als eingerichtet; „nicht konfiguriert“ prüft postfaecher-rechnung-gmail.test.ts. */
    env: (k: string) => (k.startsWith('GMAIL_') || k.startsWith('GMX_') ? 'x' : ''),
    ...over,
  };
}

describe('Dienste', () => {
  test('alle Dienste laufen → up, jeder live mit Zeitpunkt', async () => {
    const b = await pruefeDienste(zugriff());
    expect(b.length).toBe(DIENSTE.length);
    expect(b.every((x) => x.status === 'up' && x.letzterErfolg === JETZT.toISOString())).toBe(true);
  });
  test('Unit aus, HTTP stumm, Prüfung wirft → gestört, nie unbekannt', async () => {
    const aus = await pruefeDienste(zugriff({ unitAktiv: async (u) => u !== 'openclaw-dashboard.service' }));
    expect(aus.find((x) => x.name === 'Dashboard')!.status).toBe('down');
    const stumm = await pruefeDienste(zugriff({ http: async (u) => ({ ok: !u.includes('5678') }) }));
    expect(stumm.find((x) => x.name === 'n8n')!.detail).toContain('keine HTTP-Antwort');
    const wirft = await pruefeDienste(zugriff({ dbOk: async () => { throw new Error('weg'); } }));
    expect(wirft.find((x) => x.name === 'Postgres')!.status).toBe('down');
    for (const x of [...aus, ...stumm, ...wirft]) expect(['up', 'down', 'paused']).toContain(x.status);
  });
  test('n8n ist System-Unit, Rest User-Units', async () => {
    const gesehen: string[] = [];
    await pruefeDienste(zugriff({ unitAktiv: async (u, sys) => { gesehen.push(`${u}:${sys}`); return true; } }));
    expect(gesehen).toContain('n8n.service:true');
    expect(gesehen).toContain('openclaw-gateway.service:false');
  });
  test('Trading-Pause → Trading und IB Gateway paused, ohne Abfrage', async () => {
    const b = await pruefeDienste(zugriff({ pausiert: true, unitAktiv: async () => false }));
    expect(b.filter((x) => x.status === 'paused').map((x) => x.name).sort()).toEqual(['IB Gateway', 'Trading']);
  });
  test('IB Gateway ohne Brokerverbindung → gestört', async () => {
    const b = await pruefeDienste(zugriff({ http: async (u) => ({ ok: true, json: { connected: !u.includes('18793') } }) }));
    expect(b.find((x) => x.name === 'IB Gateway')!.status).toBe('down');
  });
});

describe('Integrationen', () => {
  const frisch = {
    'instagram/abruf-stand.json': { letzterErfolg: vorTagen(0.5) },
    'doc-register/stand.json': { quellen: { dropbox: { letzterLauf: vorTagen(0.1) }, sharepoint: { letzterLauf: vorTagen(0.1) }, onedrive: { letzterLauf: vorTagen(0.1) }, icloud: { letzterLauf: vorTagen(0.1) } } },
    'mail-eingang/verarbeitet.json': { letzterLauf: vorTagen(0.1) },
    'mail-register/stunde-stand.json': { letzterLauf: { m365: vorTagen(0.1), yahoo: vorTagen(0.1), rechnung: vorTagen(0.1), gmail: vorTagen(0.1), gmx: vorTagen(0.1) } },
  };
  const zeilen = {
    health_withings_tokens: [{ last_sync: vorTagen(0.3), last_sync_error: null }],
    health_oura_tokens: [{ last_sync: vorTagen(0.3), last_sync_error: null }],
    "status LIKE 'SUCCESS%'": [{ erfolg: vorTagen(6) }],
    "art = 'planlauf' AND status IN": [{ erfolg: vorTagen(0.4) }],
  };
  test('alles frisch → up; FinTS mit 6 Tagen noch up (Grenze 8)', async () => {
    const b = await pruefeIntegrationen(zugriff({}, frisch, zeilen));
    expect(b.length).toBe(INTEGRATIONEN.length);
    expect(b.filter((x) => x.status !== 'up')).toEqual([]);
  });
  test('Instagram 155 Tage alt → gestört; ohne Zugangsfehler keine Owner-Aktion', async () => {
    const b = await pruefeIntegrationen(zugriff({}, { ...frisch, 'instagram/abruf-stand.json': { letzterErfolg: vorTagen(155) } }, zeilen));
    const i = b.find((x) => x.name === 'Instagram')!;
    expect(i.status).toBe('down');
    expect(i.detail).toContain('155 Tagen');
    expect(i.ownerAktion).toBeUndefined();
  });
  test('Zugangsfehler (Token) → Owner-Aktion mit Anleitung', async () => {
    const b = await pruefeIntegrationen(zugriff({}, frisch, { ...zeilen, health_oura_tokens: [{ last_sync: vorTagen(5), last_sync_error: '401 invalid_token' }] }));
    const o = b.find((x) => x.name === 'Oura')!;
    expect(o.status).toBe('down');
    expect(o.ownerAktion).toContain('/ouraauth');
  });
  test('kein Lebenszeichen erfasst → gestört, Abfragefehler → gestört', async () => {
    const leer = await pruefeIntegrationen(zugriff({}, {}, {}));
    expect(leer.every((x) => x.status === 'down')).toBe(true);
    const wirft = await pruefeIntegrationen(zugriff({ query: async () => { throw new Error('db weg'); } }, frisch));
    expect(wirft.find((x) => x.name === 'Withings')!.detail).toContain('Prüfung fehlgeschlagen');
  });
  test('Instagram: ohne Abrufstand zählt der Insights-Zwischenspeicher', async () => {
    const b = await pruefeIntegrationen(zugriff({}, { ...frisch, 'instagram/abruf-stand.json': null, 'instagram/insights-cache.json': { fetched_at: JETZT.getTime() - 3600_000 } }, zeilen));
    expect(b.find((x) => x.name === 'Instagram')!.status).toBe('up');
    expect(INSTAGRAM_ABRUF_STAND).toMatch(/instagram\/abruf-stand\.json$/);
  });
});

/* Owner 15.12.2026: Postfächer und Ablagen „einwandfrei und immer“ — jede Quelle hat ein Lebenszeichen,
   stündlich gelesene Quellen melden nach 6 Stunden ohne Erfolg. */
describe('Postfächer und Ablagen (15.12.2026)', () => {
  const JSON_FRISCH = (alter: number) => ({
    'instagram/abruf-stand.json': { letzterErfolg: vorTagen(0.5) },
    'doc-register/stand.json': { quellen: { dropbox: { letzterLauf: vorTagen(alter) }, sharepoint: { letzterLauf: vorTagen(alter) }, onedrive: { letzterLauf: vorTagen(alter) }, icloud: { letzterLauf: vorTagen(alter) } } },
    'mail-register/stunde-stand.json': { letzterLauf: { m365: vorTagen(alter), yahoo: vorTagen(alter), rechnung: vorTagen(alter), gmail: vorTagen(alter), gmx: vorTagen(alter) } },
    'mail-eingang/verarbeitet.json': { letzterLauf: vorTagen(alter) },
  });
  const STUENDLICH = ['Dropbox', 'SharePoint', 'OneDrive', 'iCloud-Spiegel', 'Microsoft 365 (Graph)', 'Yahoo', 'rechnung@ (M365)', 'Gmail', 'data@ (M365)'];
  test('jede Quelle ist erfasst', () => {
    const namen = INTEGRATIONEN.map((i) => i.name);
    for (const n of [...STUENDLICH, 'GMX Eltern']) expect(namen).toContain(n);
  });
  test('2 Stunden alt → läuft; 7 Stunden alt → gestört mit Grenze in Stunden', async () => {
    const zwei = await pruefeIntegrationen(zugriff({}, JSON_FRISCH(2 / 24)));
    for (const n of STUENDLICH) expect(zwei.find((x) => x.name === n)!.status).toBe('up');
    const sieben = await pruefeIntegrationen(zugriff({}, JSON_FRISCH(7 / 24)));
    for (const n of STUENDLICH) {
      const b = sieben.find((x) => x.name === n)!;
      expect(b.status).toBe('down');
      expect(b.detail).toContain('Grenze 6 Stunden');
    }
    /* GMX Eltern behält die Owner-Grenze von 3 Tagen (08.12.2026). */
    expect(sieben.find((x) => x.name === 'GMX Eltern')!.status).toBe('up');
  });
});
