/**
 * Einmal-Lauf (Owner-Entscheidung 22.12.2026 18:00): Einträge in „Nicht zugeordnet“, die nur wegen der Netz-Regeln
 * „Frist/Datum mit Aufforderung“, „Relative Frist“ oder „Beleg-Merkmal“ dort stehen, werden still abgelegt, wenn
 *   1. die KI sie als unwichtig bewertet hat,
 *   2. die Mail einen Abmelde-Kopf trägt (live und nur lesend aus dem Postfach gelesen, `abmeldeKopf`),
 *   3. der Inhalt vollständig gelesen ist (kein Lesefehler, kein ungelesener Anhang, kein Spam mit KI „relevant“).
 * Wie der Stundenlauf (`spam.ts` werbungStill). Owner-Entscheidungen bleiben unberührt.
 *
 * Aufruf: bun run scripts/einmal-netz-werbung.ts [--probe]   (ohne --probe: vorher scripts/cc-pre-backup.sh)
 */
import { query, getClient, closePool } from '../src/shared/db/index.js';
import { verlangeSicherung } from '../src/shared/sicherung.js';
import { schreibeElementZeileIn, schreibeAbbild } from '../src/modules/sekretariat/speicher.js';
import { abmeldeKopf } from '../src/modules/sekretariat/original.js';
import { werbungStill } from '../src/modules/sekretariat/spam.js';
import { log as auditLog } from '../src/shared/audit/index.js';
import { nichtZugeordnet } from '../src/modules/sekretariat/nicht-zugeordnet.js';

const probe = process.argv.includes('--probe');
const ZUSTAND = `${process.env.HOME}/.openclaw/workspace/artifacts/personal/sekretariat`;
const frist = <T>(p: Promise<T>, ms = 40_000) => Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))]);

const { rows } = await query<{ id: string; daten: any }>(
  `SELECT id, daten FROM sek_elemente WHERE coalesce(vorgang, '') = '' AND coalesce(daten->>'vorgang', '') = ''
     AND daten->>'status' = 'netz' AND daten->>'typ' = 'mail' AND daten->'ownerEntscheidung' IS NULL`);
/* Nur, was heute in „Nicht zugeordnet“ sichtbar ist. */
const sichtbar = new Set((await nichtZugeordnet(ZUSTAND)).map((x) => x.element));
const kandidaten = rows.map((r) => r.daten).filter((e) => sichtbar.has(e.kennung)).filter((e) => {
  const unvollstaendig = e.lesefehler || /nicht vollständig gelesen|KI hält für relevant/.test(String(e.begruendung ?? '')) ? 'ja' : null;
  /* Kopf noch unbekannt: Bedingung 2 prüft unten live. */
  return e.bewertung?.relevant === false && !unvollstaendig && werbungStill({ relevant: false, kopf: { 'list-unsubscribe': 'x' }, unvollstaendig: null, netz: e.netz ?? [] });
});
console.error(`Netz-Mails ohne Owner-Entscheidung: ${rows.length}, davon in „Nicht zugeordnet“: ${rows.filter((r) => sichtbar.has(r.daten.kennung)).length}; nur stumme Netz-Regeln, KI unwichtig, voll gelesen: ${kandidaten.length}`);

const treffer: any[] = [];
const ohneKopf: string[] = [];
const unlesbar: string[] = [];
for (const e of kandidaten) {
  const k = await frist(abmeldeKopf(e).catch(() => null));
  if (!k) { unlesbar.push(e.kennung); continue; }
  if (werbungStill({ relevant: false, kopf: { 'list-unsubscribe': k.listUnsubscribe ?? '' }, unvollstaendig: null, netz: e.netz ?? [] })) treffer.push(e);
  else ohneKopf.push(e.kennung);
}
console.error(`mit Abmelde-Kopf: ${treffer.length}; ohne: ${ohneKopf.length}; Kopf nicht lesbar: ${unlesbar.length}`);
for (const e of treffer.slice(0, 10)) console.error(`  ${e.kennung} | ${e.quelle} | ${String(e.von).slice(0, 40)} | ${String(e.titel).slice(0, 60)} | ${(e.netz ?? []).map((n: any) => n.grund).join(', ')}`);

if (!probe && treffer.length) {
  verlangeSicherung();
  const zeit = new Date().toISOString();
  const c = await getClient();
  try {
    await c.query('BEGIN');
    for (const e of treffer) {
      e.vorher = { status: e.status, begruendung: e.begruendung };
      Object.assign(e, { status: 'abgelegt', wartend: undefined,
        begruendung: `Werbung (Massenversand, Netz schweigt: ${(e.netz ?? []).map((n: any) => n.grund).join(', ')}) — Bestand 22.12.2026 — KI: ${e.bewertung?.begruendung ?? ''}` });
      e.kette = { ...e.kette, abgelegt: zeit };
      await schreibeElementZeileIn(c as any, e);
    }
    await c.query('COMMIT');
  } catch (x) { await c.query('ROLLBACK').catch(() => {}); throw x; } finally { c.release(); }
  await auditLog({ actor: 'cc', module: 'sekretariat', action: 'netz.werbung-bestand', entityType: 'element', entityId: 'bestand',
    after: { anzahl: treffer.length, elemente: treffer.map((e) => e.kennung) }, source: 'skript' }).catch(() => {});
  await schreibeAbbild(ZUSTAND);
  console.error(`abgelegt: ${treffer.length}`);
}
console.log(JSON.stringify({ probe, pruefliste: rows.length, sichtbar: rows.filter((r) => sichtbar.has(r.daten.kennung)).length, kandidaten: kandidaten.length, abgelegt: probe ? 0 : treffer.length, treffer: treffer.length, ohneKopf: ohneKopf.length, unlesbar: unlesbar.length,
  beispiele: treffer.slice(0, 3).map((e) => ({ kennung: e.kennung, von: e.von, titel: e.titel, netz: (e.netz ?? []).map((n: any) => n.grund) })) }));
await closePool();
process.exit(0);
