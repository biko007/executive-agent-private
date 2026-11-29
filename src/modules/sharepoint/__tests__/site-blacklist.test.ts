/** Systemsite „PointPublishing-Hubwebsite“ raus aus Sync und Siteliste (Owner 29.11.2026). */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

const WURZEL = path.resolve(import.meta.dir, '..', '..', '..', '..');
const lies = (p: string) => fs.readFileSync(path.join(WURZEL, p), 'utf-8');

describe('SITE_BLACKLIST', () => {
  test('enthält die Microsoft-Systemsite und wird im Sync angewandt', () => {
    const s = lies('sharepoint-store.ts');
    expect(s).toMatch(/export const SITE_BLACKLIST: string\[\] = \[[\s\S]*"PointPublishing-Hubwebsite"/);
    expect(s).toContain('SITE_BLACKLIST.some((bl) => site.displayName === bl)');
  });
  test('Siteliste des Dashboards filtert sofort, auch vor dem nächsten Nachtlauf', () => {
    const q = lies('src/modules/sharepoint/queries.ts');
    expect(q).toContain("NOT (site_name = ANY($1::text[]))");
    expect(q).toContain('[SITE_BLACKLIST]');
    expect(q).toContain('AS site_url');
  });
});
