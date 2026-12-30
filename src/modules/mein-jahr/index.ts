/**
 * mein-jahr — Reiter „Mein Jahr“: Aufenthaltstagebuch (Zuhause/Boot/Reise) und Jahreskennzahlen aller Bereiche
 * (Owner-Auftrag 30.12.2026). Lesend über alle Quellen; geschrieben wird nur die Owner-Eingabe je Tag.
 *
 *   GET  /api/mein-jahr?jahr=JJJJ     Tage, Auswertung, Bereiche mit Quellen
 *   POST /api/mein-jahr/tage          { von, bis?, ort: zuhause|boot|reise|null }  (null = zurück zur Ableitung), mit Audit
 *
 * Auth: Bearer CORE_SERVICE_TOKEN wie alle Core-Modulrouten; das Dashboard ruft über proxyToCore hinter Sitzung + CSRF.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { privatausgaben, privatZeilen, privatEinordnen, privatKategorien, autoBuchungen } from '../sekretariat/index.js';
import { REGEL_SATZ, VORGABE_KONFIG, tageAbleiten, auswerten, type Ort } from './aufenthalt.js';
import { landName } from './geo.js';
import {
  SEK_ZUSTAND, ladeEinstellung, ladeErledigte, ladeFahrzeuge, ladeKartenHinweise, ladeKiKosten, ladeOuraTrainings, ladePunkte, ladeReisen,
  ladeSkigebiete, ladeZaehler, setzeTage, standortStand, EingabeFehler,
} from './quellen.js';
import {
  bereichAufenthalt, bereichBoot, bereichFahrzeuge, bereichGeld, bereichHansDampf, bereichImmobilien, bereichReisen, bereichSport, skiTage,
} from './kennzahlen.js';

export { tageAbleiten, auswerten, REGEL_SATZ } from './aufenthalt.js';

export const berlinHeute = (jetzt = new Date()) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(jetzt);
const sicher = async <T>(f: () => Promise<T>): Promise<T | null> => { try { return await f(); } catch { return null; } };

/** Abos je Händler: dieselben Zeilen und Regeln wie die Privatausgaben, nur nach Händler gruppiert. */
async function abosJeHaendler(jahr: number) {
  const { zeilen, rw } = await privatZeilen(SEK_ZUSTAND, jahr);
  const arten = privatKategorien(rw);
  const je = new Map<string, { haendler: string; summe: number; anzahl: number; monate: Set<string> }>();
  for (const z of zeilen) {
    const e = privatEinordnen(z, rw, arten);
    if (e.art !== 'privat' || e.kategorie !== 'Abos/Digital') continue;
    const s = e.haendler.toLowerCase().replace(/\s+/g, ' ').trim();
    const x = je.get(s) ?? { haendler: e.haendler, summe: 0, anzahl: 0, monate: new Set<string>() };
    x.summe += z.betrag; x.anzahl++; x.monate.add(z.datum.slice(0, 7)); je.set(s, x);
  }
  return [...je.values()].map((x) => ({ haendler: x.haendler, summe: Math.round(x.summe * 100) / 100, anzahl: x.anzahl, monate: x.monate.size }))
    .filter((x) => x.summe < 0).sort((a, b) => a.summe - b.summe);
}

export async function meinJahr(jahr: number, jetzt = new Date()) {
  const heute = berlinHeute(jetzt);
  const [punkte, einst, hinweise, stand] = await Promise.all([ladePunkte(jahr), ladeEinstellung(), ladeKartenHinweise(jahr), standortStand()]);
  const reisen = ladeReisen();
  const tage = tageAbleiten({ jahr, heute, punkte, reisen: reisen.map((r) => ({ ...r, land: r.land })), korrekturen: einst.tage, hinweise });
  for (const t of tage) for (const l of t.laender) if (l.name === l.iso) l.name = landName(l.iso) ?? l.iso;
  const [pa, paVor, abos, fz, zaehler, erledigt, auto, ki, gebiete, oura] = await Promise.all([
    sicher(() => privatausgaben(SEK_ZUSTAND, jahr, jetzt)), sicher(() => privatausgaben(SEK_ZUSTAND, jahr - 1, jetzt)), sicher(() => abosJeHaendler(jahr)),
    ladeFahrzeuge(), ladeZaehler(), ladeErledigte(jahr),
    sicher(async () => (await autoBuchungen(800)).filter((b) => !b.zurueckgenommen && b.erstellt.startsWith(String(jahr)))),
    ladeKiKosten(jahr), ladeSkigebiete(), ladeOuraTrainings(jahr),
  ]);
  const kat = (name: string) => pa ? (pa.kategorien.find((k) => k.kategorie === name)?.summe ?? 0) : null;
  const ouraSki = new Set((oura.daten ?? []).filter((w) => /ski/i.test(w.art)).map((w) => w.tag));
  const bereiche = [
    bereichAufenthalt(tage, stand),
    bereichBoot(tage, kat('Boot'), (() => {
      const boote = new Set(fz.fz.filter((f) => /boat/.test(f.typ)).map((f) => f.id));
      const b = fz.srv.filter((x) => boote.has(x.vehicle_id) && String(x.datum).startsWith(String(jahr)) && Number(x.kosten) > 0);
      return { summe: b.reduce((a, x) => a + Number(x.kosten), 0), anzahl: b.length };
    })()),
    bereichFahrzeuge(jahr, fz, { fahrzeuge: kat('Fahrzeuge'), versicherung: kat('Fahrzeuge Versicherung') }),
    bereichSport(jahr, skiTage(punkte, gebiete, ouraSki, jahr), oura, false),
    bereichReisen(jahr, tage, reisen, kat('Reisen/Hotels/Flüge')),
    bereichGeld(jahr, pa, paVor, abos, heute),
    bereichImmobilien(jahr, zaehler.zaehler, zaehler.staende),
    bereichHansDampf(erledigt, auto ? { anzahl: auto.length, summe: auto.reduce((a, b) => a + b.betrag, 0) } : null, ki),
  ];
  return {
    jahr, heute, stand: jetzt.toISOString(), regel: REGEL_SATZ,
    konfig: { zuhause: VORGABE_KONFIG.zuhause.name, liegeplatz: VORGABE_KONFIG.liegeplatz.name },
    standort: stand, auswertung: auswerten(tage), tage, bereiche,
    jahre: Array.from({ length: Math.max(1, Number(heute.slice(0, 4)) - 2026 + 2) }, (_, i) => 2026 + i).filter((j) => j <= Number(heute.slice(0, 4)) + 1),
  };
}

function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
async function koerper(req: IncomingMessage): Promise<any> {
  const teile: Buffer[] = []; let n = 0;
  for await (const c of req) { n += (c as Buffer).length; if (n > 64_000) throw new EingabeFehler('Anfrage zu groß'); teile.push(c as Buffer); }
  try { return JSON.parse(Buffer.concat(teile).toString('utf-8') || '{}'); } catch { throw new EingabeFehler('Kein gültiges JSON'); }
}

export function registerMeinJahrHttpRoutes(api: any) {
  const coreServiceToken = process.env.CORE_SERVICE_TOKEN || '';
  api.registerHttpRoute({
    path: '/api/mein-jahr', auth: 'plugin', match: 'prefix',
    handler: async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
      if (!coreServiceToken || (req.headers?.authorization || '') !== `Bearer ${coreServiceToken}`) { json(res, 401, { error: 'Unauthorized' }); return true; }
      const url = new URL(req.url ?? '/', 'http://localhost');
      const pfad = url.pathname.replace(/\/+$/, '');
      const methode = (req.method || 'GET').toUpperCase();
      try {
        if (methode === 'GET' && pfad === '/api/mein-jahr') {
          const heuteJahr = Number(berlinHeute().slice(0, 4));
          const jahr = Number(url.searchParams.get('jahr') || heuteJahr);
          if (!Number.isInteger(jahr) || jahr < 2026 || jahr > heuteJahr + 1) { json(res, 400, { error: 'Jahr ab 2026' }); return true; }
          json(res, 200, await meinJahr(jahr)); return true;
        }
        if (methode === 'POST' && pfad === '/api/mein-jahr/tage') {
          const b = await koerper(req);
          const ort = b.ort === null || b.ort === '' || b.ort === undefined ? null : String(b.ort) as Ort;
          const r = await setzeTage({ von: String(b.von || ''), bis: b.bis ? String(b.bis) : undefined, ort }, String(req.headers['x-actor'] || 'dashboard'), berlinHeute());
          json(res, 200, { ok: true, ...r }); return true;
        }
        json(res, 404, { error: 'Unbekannte Route' });
      } catch (e: any) {
        if (e instanceof EingabeFehler) json(res, 400, { error: e.message });
        else json(res, 500, { error: e?.message || String(e) });
      }
      return true;
    },
  });
}
