/**
 * snow/routes — Core-Routen für den Dashboard-Reiter „Snow Monitor".
 *
 * Auth: Bearer CORE_SERVICE_TOKEN wie alle Core-Modulrouten; das Dashboard
 * ruft über proxyToCore hinter seiner Sitzungsprüfung (Änderungen zusätzlich
 * hinter CSRF). Lesend bis auf PUT /api/snow/einstellungen (mit Audit).
 *
 *   GET /api/snow/uebersicht           Rangliste, Karte, Alarme, Datenstand
 *   GET /api/snow/gebiet/<id>          Detailansicht mit Verlauf
 *   GET /api/snow/saison               Saisonübersicht und Regionsverlauf
 *   GET /api/snow/briefings            Liste der Snow Briefings
 *   GET /api/snow/briefing/<id>        ein Snow Briefing vollständig
 *   GET /api/snow/status               Läufe, Fehler, letzte Erfolge je Quelle
 *   GET|PUT /api/snow/einstellungen    Konfiguration
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { log as auditLog } from '../../shared/audit/index.js';
import { ladeEinstellungen, speichereEinstellungen, VORGABE } from './einstellungen.js';
import { zeileAus } from './briefing.js';
import { lawinenLink } from './quellen/lawine.js';
import { ENSO_TENDENZEN, phase } from './quellen/enso.js';
import { MODELL_NAME } from './quellen/openmeteo.js';
import { berlinDatum } from './lauf.js';
import { saisonVon } from './stammdaten.js';
import * as store from './store.js';

function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function leseKoerper(req: IncomingMessage, max = 20_000): Promise<any> {
  const teile: Buffer[] = [];
  let laenge = 0;
  for await (const c of req) {
    laenge += (c as Buffer).length;
    if (laenge > max) throw new Error('Anfrage zu groß');
    teile.push(c as Buffer);
  }
  return JSON.parse(Buffer.concat(teile).toString('utf-8') || '{}');
}

/** Stationslink für die Detailansicht. */
function stationLink(st: any): string | null {
  if (!st) return null;
  if (st.netz === 'snotel') return `https://wcc.sc.egov.usda.gov/nwcc/site?sitenum=${encodeURIComponent(String(st.id).split(':')[0])}`;
  if (st.netz === 'slf') return 'https://www.slf.ch/de/lawinenbulletin-und-schneesituation/messwerte/';
  if (st.netz === 'jma') return `https://www.jma.go.jp/bosai/amedas/#amdno=${encodeURIComponent(st.id)}&elem=snow`;
  return null;
}

export async function uebersicht(jetzt = new Date()) {
  const e = ladeEinstellungen();
  const [akt, lauf, erfolge, alarme, enso, briefings] = await Promise.all([
    store.aktuelleBewertungen(), store.letzterLauf(), store.letzteErfolge(), store.listeAlarme(14), store.letzteEnso(), store.listeBriefings(1),
  ]);
  const bevorzugt = new Set(e.bevorzugt);
  const gebiete = akt.map((x) => ({
    ...zeileAus(x, jetzt),
    lat: x.stammdaten.lat, lon: x.stammdaten.lon, bevorzugt: bevorzugt.has(x.gebiet),
    /* Reisezeit (Stammdaten, gerundeter Richtwert) für die Kernaussage der Dashboard-Übersicht */
    reiseStunden: x.stammdaten.reiseStunden ?? null,
    station: x.kennzahlen?.messung?.station?.name ?? null,
  }));
  const ph = enso ? phase(enso) : 'unbekannt';
  return {
    jetzt: jetzt.toISOString(),
    stand: {
      letzterLauf: lauf ? { id: lauf.id, beendet: lauf.beendet_at, status: lauf.status, zusammenfassung: lauf.zusammenfassung, quellen: lauf.quellen } : null,
      letzteErfolge: erfolge,
      veraltet: gebiete.filter((g) => g.alterStunden > 18).map((g) => g.id),
    },
    gebiete,
    alarme: alarme.filter((a) => !a.test).slice(0, 20),
    testAlarme: alarme.filter((a) => a.test).slice(0, 5),
    enso: enso ? { ...enso, phase: ph, tendenzen: ph === 'unbekannt' ? [] : ENSO_TENDENZEN[ph] } : null,
    letztesBriefing: briefings[0] ?? null,
    schwellen: e.alarm,
  };
}

export async function gebietDetail(id: string, jetzt = new Date()) {
  const akt = (await store.aktuelleBewertungen()).find((x) => x.gebiet === id);
  const alle = await store.ladeGebiete(false);
  const zeile = alle.find((z) => z.id === id);
  if (!zeile) return null;
  const verlauf = await store.gebietVerlauf(id, 150);
  const g = zeile.stammdaten;
  return {
    gebiet: g,
    hoeheBezug: zeile.hoehe_bezug,
    zuordnung: zeile.zuordnung,
    bewertung: akt ? { ...zeileAus(akt, jetzt), berechnet_at: akt.berechnet_at, kennzahlen: akt.kennzahlen, begruendung: akt.begruendung } : null,
    verlauf,
    modellNamen: MODELL_NAME,
    links: {
      offiziell: g.web,
      lawine: lawinenLink(g.land, zeile.zuordnung?.eawsRegion),
      station: stationLink(zeile.zuordnung?.station),
      // Webcams liegen beim Betreiber; zusätzlich eine Websuche, weil Webcam-Portale keine stabilen Adressen je Gebiet haben
      webcams: `https://www.google.com/search?q=${encodeURIComponent(g.name.split(' (')[0].split(' / ')[0] + ' webcam live')}`,
    },
  };
}

export function registerSnowHttpRoutes(api: any) {
  const coreServiceToken = process.env.CORE_SERVICE_TOKEN || '';

  api.registerHttpRoute({
    path: '/api/snow',
    auth: 'plugin',
    match: 'prefix',
    handler: async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
      const authHeader = req.headers?.authorization || '';
      if (!coreServiceToken || authHeader !== `Bearer ${coreServiceToken}`) {
        json(res, 401, { error: 'Unauthorized' });
        return true;
      }
      const url = new URL(req.url ?? '/', 'http://localhost');
      const pfad = url.pathname.replace(/\/+$/, '');
      const methode = (req.method || 'GET').toUpperCase();
      try {
        if (methode === 'GET' && pfad === '/api/snow/uebersicht') { json(res, 200, await uebersicht()); return true; }
        const gm = pfad.match(/^\/api\/snow\/gebiet\/([a-z0-9-]{2,40})$/);
        if (methode === 'GET' && gm) {
          const d = await gebietDetail(gm[1]);
          json(res, d ? 200 : 404, d ?? { error: 'Gebiet unbekannt' });
          return true;
        }
        if (methode === 'GET' && pfad === '/api/snow/saison') {
          const saison = saisonVon(berlinDatum(new Date()));
          json(res, 200, { saison, gebiete: await store.saisonUebersicht(saison), regionen: await store.regionsVerlauf(150) });
          return true;
        }
        if (methode === 'GET' && pfad === '/api/snow/briefings') { json(res, 200, { briefings: await store.listeBriefings(40) }); return true; }
        const bm = pfad.match(/^\/api\/snow\/briefing\/(\d{1,9})$/);
        if (methode === 'GET' && bm) {
          const b = await store.holeBriefing(Number(bm[1]));
          json(res, b ? 200 : 404, b ?? { error: 'Briefing unbekannt' });
          return true;
        }
        if (methode === 'GET' && pfad === '/api/snow/status') {
          json(res, 200, { laeufe: await store.listeLaeufe(20), fehler: await store.letzteFehler(40), letzteErfolge: await store.letzteErfolge() });
          return true;
        }
        if (pfad === '/api/snow/einstellungen') {
          if (methode === 'GET') { json(res, 200, { einstellungen: ladeEinstellungen(), vorgabe: VORGABE }); return true; }
          if (methode === 'PUT') {
            const vorher = ladeEinstellungen();
            const nachher = speichereEinstellungen(await leseKoerper(req));
            await auditLog({
              actor: String(req.headers['x-actor'] || 'dashboard'), module: 'snow', action: 'einstellungen.aendern',
              entityType: 'snow_einstellungen', entityId: 'einstellungen', before: vorher as any, after: nachher as any,
              source: 'dashboard', requestId: String(req.headers['x-request-id'] || ''),
            }).catch(() => {});
            json(res, 200, { einstellungen: nachher });
            return true;
          }
        }
        json(res, 404, { error: 'Unbekannte Snow-Route' });
      } catch (err: any) {
        json(res, 500, { error: err?.message || String(err) });
      }
      return true;
    },
  });
}
