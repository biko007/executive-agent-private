/**
 * reiseteilnehmer/routes — Core-Routen für das Teilnehmer-Register (05.12.2026).
 *
 * Auth: Bearer CORE_SERVICE_TOKEN wie alle Core-Modulrouten; das Dashboard ruft
 * über seine Sitzungsprüfung (Schreiben zusätzlich hinter CSRF).
 *
 *   GET    /api/reiseteilnehmer                     Personen und Zuordnungen
 *   PUT    /api/reiseteilnehmer/person/<id>          anlegen oder ändern
 *   DELETE /api/reiseteilnehmer/person/<id>          deaktivieren (kein Löschen)
 *   POST   /api/reiseteilnehmer/person/<id>/passkopie|ausweiskopie  { base64 } PDF/JPG/PNG ≤ 8 MB
 *   GET    /api/reiseteilnehmer/person/<id>/passkopie|ausweiskopie  { name, typ, base64 }
 *   PUT    /api/reiseteilnehmer/reise/<reiseId>      { teilnehmer: [id, …] }
 *
 * Audit: nur Feldnamen, nie Werte (Pass- und Kartennummern).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { log as auditLog } from '../../shared/audit/index.js';
import * as store from './store.js';

function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

/* Base64 vergrößert um ein Drittel: 8 MB Datei ≈ 11 MB Text. */
async function leseKoerper(req: IncomingMessage, max: number): Promise<any> {
  const teile: Buffer[] = [];
  let laenge = 0;
  for await (const c of req) {
    laenge += (c as Buffer).length;
    if (laenge > max) throw new store.TeilnehmerFehler(413, 'Anfrage zu groß');
    teile.push(c as Buffer);
  }
  try { return JSON.parse(Buffer.concat(teile).toString('utf-8') || '{}'); }
  catch { throw new store.TeilnehmerFehler(400, 'Ungültiges JSON'); }
}

const audit = (action: string, entityId: string, after: Record<string, unknown>) =>
  auditLog({ actor: 'dashboard', module: 'reiseteilnehmer', action, entityType: 'reiseteilnehmer', entityId, after, source: 'dashboard' })
    .catch(() => { /* Audit-Ausfall darf die Eingabe nicht verwerfen; Fehler steht im Gateway-Log */ });

export async function behandle(methode: string, pfad: string, req: IncomingMessage): Promise<{ status: number; daten: unknown }> {
  if (methode === 'GET' && pfad === '/api/reiseteilnehmer') return { status: 200, daten: store.lade() };

  const pm = pfad.match(/^\/api\/reiseteilnehmer\/person\/([^/]+)$/);
  if (pm && methode === 'PUT') {
    const { person, geaendert } = store.speicherePerson(store.pruefeId(pm[1]), await leseKoerper(req, 20_000));
    if (geaendert.length) await audit('reiseteilnehmer.aendern', person.id, { felder: geaendert });
    return { status: 200, daten: person };
  }
  if (pm && methode === 'DELETE') {
    const { person, geaendert } = store.speicherePerson(store.pruefeId(pm[1]), { aktiv: false });
    if (geaendert.length) await audit('reiseteilnehmer.deaktivieren', person.id, { aktiv: false });
    return { status: 200, daten: person };
  }

  const km = pfad.match(/^\/api\/reiseteilnehmer\/person\/([^/]+)\/(pass|ausweis)kopie$/);
  const art = (km?.[2] ?? 'pass') as store.KopieArt;
  if (km && methode === 'POST') {
    const k = await leseKoerper(req, 12_000_000);
    const inhalt = Buffer.from(String(k.base64 || ''), 'base64');
    const r = store.speicherePasskopie(store.pruefeId(km[1]), inhalt, art);
    await audit(`reiseteilnehmer.${art}kopie`, km[1], { typ: r.typ, bytes: inhalt.length });
    return { status: 200, daten: { ok: true, datei: r.datei } };
  }
  if (km && methode === 'GET') {
    const d = store.lesePasskopie(store.pruefeId(km[1]), art);
    return { status: 200, daten: { name: d.name, typ: d.typ, base64: d.inhalt.toString('base64') } };
  }

  const rm = pfad.match(/^\/api\/reiseteilnehmer\/reise\/([^/]+)$/);
  if (rm && methode === 'PUT') {
    const k = await leseKoerper(req, 20_000);
    const liste = store.setzeReise(rm[1], k.teilnehmer);
    await audit('reiseteilnehmer.reise', rm[1], { anzahl: liste.length, teilnehmer: liste });
    return { status: 200, daten: { reise: rm[1], teilnehmer: liste } };
  }
  return { status: 404, daten: { error: 'Unbekannte Route' } };
}

export function registerReiseteilnehmerHttpRoutes(api: any) {
  const coreServiceToken = process.env.CORE_SERVICE_TOKEN || '';
  api.registerHttpRoute({
    path: '/api/reiseteilnehmer',
    auth: 'plugin',
    match: 'prefix',
    handler: async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
      if (!coreServiceToken || (req.headers?.authorization || '') !== `Bearer ${coreServiceToken}`) {
        json(res, 401, { error: 'Unauthorized' });
        return true;
      }
      const url = new URL(req.url ?? '/', 'http://localhost');
      try {
        const r = await behandle((req.method || 'GET').toUpperCase(), url.pathname.replace(/\/+$/, ''), req);
        json(res, r.status, r.daten);
      } catch (e: any) {
        const status = e instanceof store.TeilnehmerFehler ? e.status : 500;
        // Meldungen enthalten nie Feldwerte, nur Feldnamen
        json(res, status, { error: status === 500 ? 'Interner Fehler' : e.message });
        if (status === 500) console.error('[reiseteilnehmer]', e?.message ?? e);
      }
      return true;
    },
  });
}
