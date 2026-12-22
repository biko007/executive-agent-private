/**
 * snow/lauf — ein planmäßiger Durchgang des Snow Monitors.
 *
 *   1. Stammdaten → snow_gebiete, fehlende Zuordnungen (Station, Lawinenregion)
 *   2. Erfassung je Quelle (jede Quelle einzeln abgesichert: fällt eine aus,
 *      läuft der Rest weiter; die Lücke steht im Lauf und senkt die
 *      Datenqualität der betroffenen Gebiete)
 *   3. Speicherung (Prognosen unveränderlich je Lauf)
 *   4. Bewertung je Gebiet (deterministisch, bewertung.ts)
 *   5. Powder Alerts (alarm.ts), gebündelt eine Telegram-Nachricht
 *   6. an Berichtstagen im Morgenlauf: Snow Briefing (briefing.ts)
 *
 * Aufruf über scripts/snow-lauf.ts (systemd-Timer snow-lauf.timer).
 */
import { auswerten, type Tageswert } from './aggregation.js';
import { bewerte, type Kennzahlen, type Bewertung } from './bewertung.js';
import { alarmZeilen, aussergewoehnlich, pruefeAlarme, type AlarmKandidat } from './alarm.js';
import { ladeEinstellungen, type SnowEinstellungen } from './einstellungen.js';
import { holeAlle, MODELLE, type Ort } from './quellen/openmeteo.js';
import { jmaDaten, slfDaten, snotelDaten, type Messwert } from './quellen/messnetz.js';
import { avalancheCanada, avalancheOrgKarte, eawsStufen, punktInGeometrie, stufeOderNull } from './quellen/lawine.js';
import { holeEnso } from './quellen/enso.js';
import { holeEra5, perzentilVon, ERA5_VERZUG_TAGE } from './quellen/klima.js';
import { bezugsHoehe, inSaison, ladeStammdaten, saisonTag, saisonVon, type Gebiet } from './stammdaten.js';
import { braucht, ordneZu, type Zuordnung } from './zuordnung.js';
import * as store from './store.js';

export const DASHBOARD_SNOW_URL = 'https://app.bikobickel.de/dashboard/?tab=snow';
/** Höchstdauer des ERA5-Saisonschritts je Lauf */
export const ERA5_BUDGET_MS = 4 * 60_000;

export interface QuellenStatus { ok: number; fehler: number; letzteMeldung?: string; ausgelassen?: boolean }
export interface LaufOptionen {
  jetzt?: Date;
  /** Quellen, die für einen Test als ausgefallen gelten (openmeteo, snotel, slf, jma, eaws, avalanche.org, avalanche.ca, enso, era5) */
  ausfall?: string[];
  /** Nur diese Gebiete (für Probeläufe) */
  nur?: string[];
  /** Alarme nicht senden, nur protokollieren */
  ohneVersand?: boolean;
  /** Zuordnung (Station, Lawinenregion) für alle gewählten Gebiete neu ermitteln */
  zuordnungNeu?: boolean;
  /** Briefing erzwingen (unabhängig vom Wochentag) */
  briefing?: 'auto' | 'erzwingen' | 'nie';
  /** Ausgabe für den Aufrufer */
  log?: (z: string) => void;
}

export interface Ergebnis {
  laufId: number;
  status: 'ok' | 'teilweise' | 'fehler';
  quellen: Record<string, QuellenStatus>;
  bewertet: number;
  alarme: AlarmKandidat[];
  briefingId: number | null;
  zusammenfassung: string;
}

const tagMinus = (datum: string, n: number) => new Date(Date.parse(`${datum}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
export const berlinDatum = (d: Date) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(d);
export const berlinStunde = (d: Date) => Number(new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', hour12: false }).format(d));
export const berlinWochentag = (d: Date) => {
  const w = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Berlin', weekday: 'short' }).format(d);
  return ({ Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 } as Record<string, number>)[w];
};

/** Zuwachs der Schneehöhe über `tage` aus einer Tagesreihe (nur positiv; Setzung zählt nicht als Minus). */
export function zuwachs(reihe: Array<{ datum: string; schneehoehe_cm: number | null }>, bis: string, tage: number): number | null {
  const jetzt = reihe.find((r) => r.datum === bis)?.schneehoehe_cm ?? null;
  const vorher = reihe.find((r) => r.datum === tagMinus(bis, tage))?.schneehoehe_cm ?? null;
  if (jetzt === null || vorher === null) return null;
  return Math.max(0, Math.round((jetzt - vorher) * 10) / 10);
}

async function sendeTelegram(titel: string, lage: string, zeilen: string[], fuss: string[]): Promise<void> {
  const res = await fetch('http://127.0.0.1:18789/api/internal/notify', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: titel, severity: 'info', lage, titel, zeilen, fuss, role: 'operativ' }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`notify HTTP ${res.status}`);
}
export { sendeTelegram };

export async function planlauf(opt: LaufOptionen = {}): Promise<Ergebnis> {
  const jetzt = opt.jetzt ?? new Date();
  const log = opt.log ?? (() => {});
  const ausfall = new Set(opt.ausfall ?? []);
  const e: SnowEinstellungen = ladeEinstellungen();
  const quellen: Record<string, QuellenStatus> = {};
  const q = (name: string) => (quellen[name] ??= { ok: 0, fehler: 0 });

  // 1. Stammdaten
  const alleStamm = ladeStammdaten();
  await store.syncGebiete(alleStamm, e.ausgeschlossen);
  let zeilen = await store.ladeGebiete(true);
  if (opt.nur?.length) zeilen = zeilen.filter((z) => opt.nur!.includes(z.id));
  // Abgebrochene Läufe (Prozess beendet, Status blieb „läuft") sichtbar als Fehler abschließen
  await store.schliesseVerwaisteLaeufe();
  const laufId = await store.starteLauf('planlauf');
  const fehler = async (quelle: string, gebiet: string | null, meldung: string) => {
    q(quelle).fehler++;
    q(quelle).letzteMeldung = meldung.slice(0, 200);
    await store.protokolliereFehler(laufId, quelle, gebiet, meldung).catch(() => {});
  };

  try {
    // Zuordnung für neue/alte Einträge
    const offen = zeilen.filter((z) => opt.zuordnungNeu || braucht(z.zuordnung_at, jetzt));
    if (offen.length) {
      log(`Zuordnung für ${offen.length} Gebiete …`);
      const { ergebnis, fehler: zf } = await ordneZu(offen.map((z) => z.stammdaten), jetzt);
      for (const [id, zu] of ergebnis) await store.setzeZuordnung(id, zu);
      for (const f of zf) await fehler('zuordnung', null, f);
      zeilen = (await store.ladeGebiete(true)).filter((z) => !opt.nur?.length || opt.nur.includes(z.id));
    }
    const gebiete = new Map<string, { g: Gebiet; zu: Zuordnung; hoehe: number }>(
      zeilen.map((z) => [z.id, { g: z.stammdaten, zu: z.zuordnung as Zuordnung, hoehe: z.hoehe_bezug }]));

    // 2a. Wettermodelle
    const orte: Ort[] = [...gebiete.values()].map(({ g, hoehe }) => ({ id: g.id, lat: g.lat, lon: g.lon, hoehe }));
    const modellErg = new Map<string, ReturnType<typeof auswerten>>();
    if (ausfall.has('openmeteo')) {
      q('openmeteo').ausgelassen = true;
      await fehler('openmeteo', null, 'Simulierter Ausfall (Test)');
    } else {
      log(`Open-Meteo: ${orte.length} Orte …`);
      const { ergebnisse, fehler: of } = await holeAlle(orte);
      for (const f of of) await fehler('openmeteo', f.id, f.meldung);
      const prognosen: store.PrognoseZeile[] = [];
      const beob: store.BeobachtungZeile[] = [];
      for (const o of ergebnisse) {
        if (!o.modelle.length) { await fehler('openmeteo', o.id, 'keine Modellwerte'); continue; }
        const a = auswerten(o, jetzt);
        modellErg.set(o.id, a);
        q('openmeteo').ok++;
        const hoehe = gebiete.get(o.id)!.hoehe;
        for (const m of a.modelle) {
          for (const t of m.tage) {
            const h = Math.round((Date.parse(`${t.datum}T00:00:00Z`) - Date.parse(`${a.heute}T00:00:00Z`)) / 86_400_000);
            if (h >= 0) {
              prognosen.push({
                lauf_id: laufId, gebiet: o.id, modell: m.modell, erstellt_at: jetzt.toISOString(), ziel_datum: t.datum, horizont_tage: h,
                neuschnee_cm: t.neuschnee, niederschlag_mm: t.niederschlag, temp_min: t.tmin, temp_max: t.tmax,
                boeen_max_kmh: t.boeenMax, nullgrad_m: t.nullgradMin, bewoelkung_tag: t.wolkenTag,
              });
            } else if (t.neuschnee !== null) {
              // Vergangene volle Tage: Modellanalyse als modellierte Beobachtung
              beob.push({ gebiet: o.id, datum: t.datum, quelle: `om:${m.modell}`, art: 'modelliert', hoehe_m: hoehe,
                neuschnee_cm: t.neuschnee, schneehoehe_cm: t.schneehoehe, temp_min: t.tmin, temp_max: t.tmax });
            }
          }
        }
      }
      await store.speicherePrognosen(prognosen);
      await store.speichereBeobachtungen(beob);
      log(`Open-Meteo: ${modellErg.size} Gebiete, ${prognosen.length} Prognosezeilen`);
    }

    // 2b. Messnetze
    const messBeob: store.BeobachtungZeile[] = [];
    const heuteB = berlinDatum(jetzt);
    const mitStation = (netz: string) => [...gebiete.values()].filter((x) => x.zu?.station?.netz === netz);
    const snotelGeb = mitStation('snotel');
    if (snotelGeb.length) {
      if (ausfall.has('snotel')) { q('snotel').ausgelassen = true; await fehler('snotel', null, 'Simulierter Ausfall (Test)'); }
      else try {
        const daten = await snotelDaten([...new Set(snotelGeb.map((x) => x.zu.station!.id))], tagMinus(heuteB, 10), heuteB);
        for (const x of snotelGeb) {
          const reihe = daten.get(x.zu.station!.id) ?? [];
          if (!reihe.length) { await fehler('snotel', x.g.id, 'keine Werte'); continue; }
          q('snotel').ok++;
          for (const w of reihe) messBeob.push(messZeile(x.g.id, `snotel:${x.zu.station!.id}`, x.zu.station!.hoehe, w));
        }
      } catch (err: any) { await fehler('snotel', null, err?.message ?? String(err)); }
    }
    const slfGeb = mitStation('slf');
    if (slfGeb.length) {
      if (ausfall.has('slf')) { q('slf').ausgelassen = true; await fehler('slf', null, 'Simulierter Ausfall (Test)'); }
      else {
        const cache = new Map<string, Messwert[]>();
        for (const x of slfGeb) {
          const code = x.zu.station!.id;
          try {
            if (!cache.has(code)) cache.set(code, await slfDaten(code));
            const reihe = cache.get(code)!;
            if (!reihe.length) { await fehler('slf', x.g.id, 'keine Werte'); continue; }
            q('slf').ok++;
            for (const w of reihe) messBeob.push(messZeile(x.g.id, `slf:${code}`, x.zu.station!.hoehe, w));
          } catch (err: any) { await fehler('slf', x.g.id, err?.message ?? String(err)); }
        }
      }
    }
    const jmaGeb = mitStation('jma');
    if (jmaGeb.length) {
      if (ausfall.has('jma')) { q('jma').ausgelassen = true; await fehler('jma', null, 'Simulierter Ausfall (Test)'); }
      else try {
        const { werte } = await jmaDaten();
        for (const x of jmaGeb) {
          const w = werte.get(x.zu.station!.id);
          if (!w) { await fehler('jma', x.g.id, 'Station ohne aktuellen Wert'); continue; }
          q('jma').ok++;
          messBeob.push(messZeile(x.g.id, `jma:${x.zu.station!.id}`, x.zu.station!.hoehe, w));
        }
      } catch (err: any) { await fehler('jma', null, err?.message ?? String(err)); }
    }
    await store.speichereBeobachtungen(messBeob);

    // 2c. Lawinen
    const lawine = new Map<string, { stufe: number | null; quelle: string; region: string | null }>();
    const eawsGeb = [...gebiete.values()].filter((x) => x.zu?.lawinendienst === 'eaws' && x.zu.eawsRegion);
    if (eawsGeb.length) {
      if (ausfall.has('eaws')) { q('eaws').ausgelassen = true; await fehler('eaws', null, 'Simulierter Ausfall (Test)'); }
      else try {
        let stufen: Map<string, number>;
        let datum = heuteB;
        try { stufen = await eawsStufen(datum); } catch { datum = tagMinus(heuteB, 1); stufen = await eawsStufen(datum); }
        for (const x of eawsGeb) {
          const s = stufeOderNull(stufen.get(x.zu.eawsRegion!));
          lawine.set(x.g.id, { stufe: s, quelle: 'EAWS', region: x.zu.eawsRegion });
          await store.speichereLawine(x.g.id, datum, 'eaws', x.zu.eawsRegion, s);
          q('eaws').ok++;
        }
      } catch (err: any) { await fehler('eaws', null, err?.message ?? String(err)); }
    }
    const usGeb = [...gebiete.values()].filter((x) => x.zu?.lawinendienst === 'avalanche.org');
    if (usGeb.length) {
      if (ausfall.has('avalanche.org')) { q('avalanche.org').ausgelassen = true; await fehler('avalanche.org', null, 'Simulierter Ausfall (Test)'); }
      else try {
        const karte = await avalancheOrgKarte();
        for (const x of usGeb) {
          const z = karte.find((f) => punktInGeometrie(x.g.lon, x.g.lat, f.geometrie));
          lawine.set(x.g.id, { stufe: z?.stufe ?? null, quelle: 'avalanche.org', region: z?.zentrum ?? null });
          await store.speichereLawine(x.g.id, heuteB, 'avalanche.org', z?.zentrum ?? null, z?.stufe ?? null);
          q('avalanche.org').ok++;
        }
      } catch (err: any) { await fehler('avalanche.org', null, err?.message ?? String(err)); }
    }
    const caGeb = [...gebiete.values()].filter((x) => x.zu?.lawinendienst === 'avalanche.ca');
    if (caGeb.length) {
      if (ausfall.has('avalanche.ca')) { q('avalanche.ca').ausgelassen = true; await fehler('avalanche.ca', null, 'Simulierter Ausfall (Test)'); }
      else for (const x of caGeb) {
        try {
          const r = await avalancheCanada(x.g.lat, x.g.lon);
          lawine.set(x.g.id, { stufe: r.stufe, quelle: 'Avalanche Canada', region: r.region });
          await store.speichereLawine(x.g.id, heuteB, 'avalanche.ca', r.region, r.stufe);
          q('avalanche.ca').ok++;
        } catch (err: any) { await fehler('avalanche.ca', x.g.id, err?.message ?? String(err)); }
      }
    }

    // 2d. ENSO (einmal täglich)
    const ensoAlt = await store.letzteEnso();
    if (!ensoAlt || ensoAlt.datum !== heuteB) {
      if (ausfall.has('enso')) { q('enso').ausgelassen = true; await fehler('enso', null, 'Simulierter Ausfall (Test)'); }
      else try { await store.speichereEnso(heuteB, await holeEnso()); q('enso').ok++; } catch (err: any) { await fehler('enso', null, err?.message ?? String(err)); }
    }

    // 2e. Laufende Saison aus ERA5 (einmal täglich je Gebiet, nur mit Klimatologie)
    const klima = await store.ladeKlima();
    const saison = saisonVon(heuteB);
    const saisonStand = await store.letzteSaison(saison);
    const era5Bis = tagMinus(heuteB, ERA5_VERZUG_TAGE);
    const saisonStart = `${saison.slice(0, 4)}-07-01`;
    /* Zeitbudget: Die Saisonreihe ist ein langsames Hintergrundsignal. Antwortet das
       ERA5-Archiv zäh (01.12.2026: HTTP 500 in Serie), holt der nächste Lauf den Rest —
       der Lauf selbst bleibt kurz. Je Gebiet ein Versuch, nach 3 Fehlern in Folge Schluss. */
    const era5Ende = Date.now() + ERA5_BUDGET_MS;
    let era5FehlerFolge = 0;
    if (ausfall.has('era5')) { q('era5').ausgelassen = true; await fehler('era5', null, 'Simulierter Ausfall (Test)'); }
    else for (const [id, x] of gebiete) {
      const k = klima.get(id);
      if (!k || saisonStand.get(id)?.bis === era5Bis) continue;
      if (Date.now() > era5Ende || era5FehlerFolge >= 3) {
        q('era5').letzteMeldung = `Zeitbudget/Fehlerfolge erreicht – Rest im nächsten Lauf`;
        break;
      }
      try {
        const reihe = await holeEra5(x.g.lat, x.g.lon, x.hoehe, saisonStart, era5Bis, 1);
        const werte = reihe.map((r) => r.schnee).filter((s): s is number => s !== null);
        if (werte.length < reihe.length * 0.9) { await fehler('era5', id, 'Saisonreihe lückenhaft'); continue; }
        const summe = Math.round(werte.reduce((a, b) => a + b, 0) * 10) / 10;
        const mittel = k.kumuliert[saisonTag(era5Bis)] ?? null;
        await store.speichereSaison(id, saison, era5Bis, summe, mittel);
        saisonStand.set(id, { bis: era5Bis, summe, mittel });
        q('era5').ok++;
        era5FehlerFolge = 0;
      } catch (err: any) { era5FehlerFolge++; await fehler('era5', id, err?.message ?? String(err)); }
    }

    // 4. Bewertung
    const bewertungen = new Map<string, { g: Gebiet; k: Kennzahlen; b: Bewertung }>();
    for (const [id, x] of gebiete) {
      const a = modellErg.get(id);
      if (!a) continue; // ohne Modelldaten keine neue Bewertung; die alte altert sichtbar
      const k = await kennzahlen(x.g, x.zu, x.hoehe, a, lawine.get(id) ?? null, klima.get(id) ?? null, saisonStand.get(id) ?? null);
      const b = bewerte(x.g, k, e.gewichte);
      await store.speichereBewertung(laufId, id, b, k, { ...b.begruendung, fenster: b.fenster });
      bewertungen.set(id, { g: x.g, k, b });
    }
    log(`Bewertet: ${bewertungen.size} Gebiete`);

    // 5. Powder Alerts
    const frueher = await store.frueheAlarme(14);
    const travelVorher = await store.vorherigeTravel(laufId);
    const alarme: AlarmKandidat[] = [];
    for (const { g, k, b } of bewertungen.values()) {
      alarme.push(...pruefeAlarme({ gebiet: g, k, b, travelVorher: travelVorher.get(g.id) ?? null, frueher, e, jetzt }));
    }
    await versendeAlarme(laufId, alarme, e, { ohneVersand: !!opt.ohneVersand, log });

    // 6. Snow Briefing
    let briefingId: number | null = null;
    const tagOk = e.berichtTage.includes(berlinWochentag(jetzt));
    const morgens = berlinStunde(jetzt) < 12;
    if (opt.briefing === 'erzwingen' || (opt.briefing !== 'nie' && tagOk && morgens && e.zustellung !== 'aus')) {
      const letztes = await store.letztesRegulaeresBriefing();
      const schonHeute = letztes && berlinDatum(new Date(letztes.erstellt_at)) === heuteB;
      if (opt.briefing === 'erzwingen' || !schonHeute) {
        const { erstelleUndZustellen } = await import('./briefing.js');
        briefingId = await erstelleUndZustellen({ laufId, art: 'regulaer', e, jetzt, log, ohneVersand: !!opt.ohneVersand });
      }
    }

    const fehlerSumme = Object.values(quellen).reduce((s, x) => s + x.fehler, 0);
    const status: Ergebnis['status'] = bewertungen.size === 0 ? 'fehler' : fehlerSumme > 0 ? 'teilweise' : 'ok';
    const zusammenfassung = `${bewertungen.size}/${gebiete.size} Gebiete bewertet; Alarme: ${alarme.filter((x) => !x.unterdrueckt).length} gemeldet, ${alarme.filter((x) => x.unterdrueckt).length} unterdrückt; Fehler: ${fehlerSumme}${briefingId ? `; Briefing #${briefingId}` : ''}`;
    await store.beendeLauf(laufId, status, quellen, zusammenfassung);
    return { laufId, status, quellen, bewertet: bewertungen.size, alarme, briefingId, zusammenfassung };
  } catch (err: any) {
    await store.beendeLauf(laufId, 'fehler', quellen, `Abbruch: ${err?.message ?? err}`).catch(() => {});
    throw err;
  }
}

function messZeile(gebiet: string, quelle: string, hoehe: number, w: Messwert): store.BeobachtungZeile {
  return { gebiet, datum: w.datum, quelle, art: 'gemessen', hoehe_m: hoehe, neuschnee_cm: w.neuschnee24, schneehoehe_cm: w.schneehoehe, temp_min: null, temp_max: null };
}

async function kennzahlen(
  g: Gebiet, zu: Zuordnung, hoehe: number, a: ReturnType<typeof auswerten>,
  law: { stufe: number | null; quelle: string; region: string | null } | null,
  kl: import('./quellen/klima.js').KlimaDaten | null,
  saison: { bis: string; summe: number; mittel: number | null } | null,
): Promise<Kennzahlen> {
  const c = a.konsens;
  let messung: Kennzahlen['messung'] = { station: null, schneehoehe: null, zuwachs72: null, zuwachs7: null, neuschnee24: null, messDatum: null };
  if (zu?.station) {
    const quelle = `${zu.station.netz}:${zu.station.id}`;
    const reihe = await store.messReihe(g.id, quelle, tagMinus(a.heute, 10));
    const letzte = [...reihe].reverse().find((r) => r.schneehoehe_cm !== null || r.neuschnee_cm !== null);
    // Messung älter als 3 Tage gilt als veraltet und fließt nicht ein
    const frisch = letzte && letzte.datum >= tagMinus(a.heute, 3);
    messung = {
      station: { netz: zu.station.netz, id: zu.station.id, name: zu.station.name, km: zu.station.km, hoehe: zu.station.hoehe },
      schneehoehe: frisch ? letzte!.schneehoehe_cm : null,
      zuwachs72: frisch ? zuwachs(reihe, letzte!.datum, 3) : null,
      zuwachs7: frisch ? zuwachs(reihe, letzte!.datum, 7) : null,
      neuschnee24: frisch ? letzte!.neuschnee_cm : null,
      messDatum: letzte?.datum ?? null,
    };
  }
  let klimaK: Kennzahlen['klima'] = null;
  if (kl) {
    const tag = saisonTag(a.heute);
    const p = c.n7 === null ? null : perzentilVon(c.n7, kl.p7[tag] ?? kl.p7[0]);
    const verh = saison && saison.mittel && saison.mittel > 0 ? Math.round((saison.summe / saison.mittel) * 100) / 100 : null;
    klimaK = { perzentilN7: p, saisonSumme: saison?.summe ?? null, saisonMittelBisher: saison?.mittel ?? null, saisonVerhaeltnis: verh };
  }
  return {
    datum: a.heute,
    inSaison: inSaison(g, a.heute),
    hoeheBezug: hoehe,
    modell: {
      anzahl: a.modelle.length,
      n24: c.n24, n72: c.n72, n7: c.n7, f24: c.f24, f72: c.f72, f7: c.f7, f8bis14: c.f8bis14,
      spanneF72: c.spanne.f72, spanneF7: c.spanne.f7, schneehoehe: c.schneehoeheModell,
      jeModell: a.modelle.map((m) => ({ modell: m.modell, n72: m.n72, f72: m.f72, f7: m.f7 })),
    },
    messung,
    tage: c.tage.filter((t: Tageswert) => t.datum >= a.heute),
    lawine: { stufe: law?.stufe ?? null, quelle: law?.quelle ?? null, region: law?.region ?? null, dienstVorhanden: !!zu?.lawinendienst },
    klima: klimaK,
    datenAlterStunden: 0,
  };
}

/**
 * Alarme speichern und gebündelt senden: eine Nachricht je Lauf mit höchstens
 * drei Gebieten (beste Travel Scores zuerst), Tageslimit aus den Einstellungen.
 */
export async function versendeAlarme(laufId: number | null, alarme: AlarmKandidat[], e: SnowEinstellungen, o: { ohneVersand: boolean; test?: boolean; log?: (z: string) => void }): Promise<{ gesendet: number }> {
  /* Telegram nur bei wirklich außergewöhnlicher Anomalie (Owner 22.12.2026 07:26: „Ich brauche höchstens bei wirklich
     außergewöhnlicher Anomalie eine Meldung, aber nicht, wenn es irgendwo auf der Welt geschneit hat“; Schwelle
     `aussergewoehnlich` in alarm.ts). Alles andere bleibt als Eintrag im Snow Monitor (Dashboard), ungesendet.
     Test-Alarme (Knopf im Dashboard) prüfen weiter den Versandweg. */
  if (!o.test) {
    for (const a of alarme) {
      if (!a.unterdrueckt && !aussergewoehnlich(a, e.alarm)) a.unterdrueckt = 'nur Dashboard: keine außergewöhnliche Anomalie (Owner 22.12.2026)';
    }
  }
  const offen = alarme.filter((a) => !a.unterdrueckt).sort((x, y) => y.bewertung.travel - x.bewertung.travel);
  const heute = o.test ? 0 : await store.alarmNachrichtenHeute();
  /* Höchstens eine Meldung je Tag, auch wenn die Einstellung mehr erlaubt (Owner 22.12.2026). */
  const limitErreicht = !o.test && heute >= Math.min(e.alarm.maxNachrichtenProTag, 1);
  const senden = limitErreicht ? [] : offen.slice(0, 3);
  for (const a of offen) {
    if (!senden.includes(a)) a.unterdrueckt = limitErreicht ? `Tageslimit ${Math.min(e.alarm.maxNachrichtenProTag, 1)} Nachricht erreicht` : 'mehr als drei Gebiete im Lauf (im Dashboard)';
  }
  let ok = false;
  if (senden.length && !o.ohneVersand) {
    const zeilen: string[] = [];
    for (const a of senden) zeilen.push(...alarmZeilen(a, `${DASHBOARD_SNOW_URL}&gebiet=${a.gebiet.id}`), '');
    const titel = `${o.test ? 'TEST – ' : ''}Powder Alert: ${senden.map((a) => a.gebiet.name.split(' (')[0].split(' / ')[0]).join(', ')}`;
    try {
      await sendeTelegram(titel, 'aktion', zeilen.slice(0, -1), [o.test ? 'Simulierter Test-Alarm – keine echte Gelegenheit.' : 'Snow Monitor · Schwellen und Kanäle im Dashboard unter Einstellungen']);
      ok = true;
    } catch (err: any) {
      o.log?.(`Telegram fehlgeschlagen: ${err?.message ?? err}`);
      for (const a of senden) a.unterdrueckt = `Telegram-Versand fehlgeschlagen: ${err?.message ?? err}`;
    }
  }
  for (const a of alarme) {
    await store.speichereAlarm({
      laufId, gebiet: a.gebiet.id, typ: a.typ, test: !!o.test, lage: a.lage,
      gesendet: ok && senden.includes(a), unterdrueckt: a.unterdrueckt ?? (o.ohneVersand && senden.includes(a) ? 'ohne Versand (Probelauf)' : null),
      text: alarmZeilen(a, null).join('\n'), kennzahlen: { menge: a.menge, grund: a.grund, ski: a.bewertung.ski, travel: a.bewertung.travel, anomalie: a.bewertung.anomalie },
    });
  }
  o.log?.(`Alarme: ${alarme.length} geprüft, ${ok ? senden.length : 0} gesendet`);
  return { gesendet: ok ? senden.length : 0 };
}

export { MODELLE, bezugsHoehe };

/**
 * Klimatologie nachrechnen: für Gebiete ohne Eintrag in snow_klima (oder alle
 * mit `neu`), höchstens `max` je Aufruf — das ERA5-Archiv zählt lange
 * Zeiträume als viele Abrufe; die Pause schont das freie Kontingent.
 */
export async function klimaLauf(opt: { max?: number; neu?: boolean; nur?: string[]; log?: (z: string) => void } = {}): Promise<{ berechnet: number; fehler: number; offen: number }> {
  const { holeEra5: hole, berechneKlima, KLIMA_JAHRE } = await import('./quellen/klima.js');
  const { sleep } = await import('../../shared/utils/index.js');
  const log = opt.log ?? (() => {});
  const e = ladeEinstellungen();
  await store.syncGebiete(ladeStammdaten(), e.ausgeschlossen);
  const vorhanden = await store.ladeKlima();
  let zeilen = await store.ladeGebiete(true);
  if (opt.nur?.length) zeilen = zeilen.filter((z) => opt.nur!.includes(z.id));
  const offen = zeilen.filter((z) => opt.neu || !vorhanden.has(z.id));
  const laufId = await store.starteLauf('klima');
  let berechnet = 0; let fehlerZahl = 0;
  for (const z of offen.slice(0, opt.max ?? 25)) {
    try {
      const reihe = await hole(z.stammdaten.lat, z.stammdaten.lon, z.hoehe_bezug, `${KLIMA_JAHRE.von}-07-01`, `${KLIMA_JAHRE.bis + 1}-06-30`);
      const k = berechneKlima(reihe);
      if (k.saisons < 10) throw new Error(`nur ${k.saisons} vollständige Saisons`);
      await store.speichereKlima(z.id, 'ERA5 (Open-Meteo-Archiv)', `${KLIMA_JAHRE.von}/${String(KLIMA_JAHRE.von + 1).slice(2)}–${KLIMA_JAHRE.bis}/${String(KLIMA_JAHRE.bis + 1).slice(2)}`, k);
      berechnet++;
      log(`Klima ${z.id}: Saisonmittel ${Math.round(k.saisonMittel)} cm (${k.saisons} Saisons)`);
    } catch (err: any) {
      fehlerZahl++;
      await store.protokolliereFehler(laufId, 'era5', z.id, err?.message ?? String(err));
      log(`Klima ${z.id}: ${err?.message ?? err}`);
    }
    // ~40 gewichtete Abrufe je Gebiet (15 Jahre); 6 s Pause hält < 600/min und < 5.000/h
    await sleep(6_000);
  }
  const rest = Math.max(0, offen.length - berechnet - fehlerZahl);
  await store.beendeLauf(laufId, fehlerZahl ? (berechnet ? 'teilweise' : 'fehler') : 'ok', { era5: { ok: berechnet, fehler: fehlerZahl } }, `Klimatologie: ${berechnet} berechnet, ${fehlerZahl} Fehler, ${rest} offen`);
  return { berechnet, fehler: fehlerZahl, offen: rest };
}
