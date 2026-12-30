/**
 * mein-jahr/kennzahlen — alle Bereiche des Reiters „Mein Jahr“ (Owner-Auftrag 30.12.2026).
 *
 * Jede Kennzahl trägt ihre Quelle. Gibt es keine verlässliche Quelle, ist `wert` null und die Seite zeigt
 * „noch keine Quelle“ samt `fehlt` (was dafür nötig wäre). Geschätzt oder hochgerechnet wird nichts.
 */
import { km } from './geo.js';
import { auswerten, naechsterTag, type Tag } from './aufenthalt.js';

export type Verlaesslich = 'hoch' | 'mittel' | 'niedrig';
export interface Zeile { name: string; wert: string; sub?: string }
export interface Kennzahl {
  id: string; titel: string; wert: string | null; sub?: string; quelle: string; verlaesslich: Verlaesslich | null; fehlt?: string;
  zahl?: number | null; liste?: Zeile[];
}
export interface Bereich { id: string; titel: string; hinweis?: string; kennzahlen: Kennzahl[] }

const de0 = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 });
const de1 = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });
const de2 = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const euro = (n: number) => `${de0.format(Math.round(n))} €`;
export const euro2 = (n: number) => `${de2.format(n)} €`;
export const zahl0 = (n: number) => de0.format(n);
export const zahl1 = (n: number) => de1.format(n);
const datumDe = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
const kurz = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.`;
const tageZwischen = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);

export function ohneQuelle(id: string, titel: string, fehlt: string): Kennzahl {
  return { id, titel, wert: null, quelle: 'noch keine Quelle', verlaesslich: null, fehlt, zahl: null };
}

// ── Aufenthalt ──────────────────────────────────────────────────────────────
export function bereichAufenthalt(tage: Tag[], stand: { erster: string | null }): Bereich {
  const a = auswerten(tage);
  const q = 'iPhone-Standort (Kurzbefehl), Reiter Reisen, Ihre Eingaben';
  const gpsAb = stand.erster ? datumDe(stand.erster.slice(0, 10)) : '–';
  return {
    id: 'aufenthalt', titel: 'Wo ich meine Tage verbringe',
    kennzahlen: [
      { id: 'tage-zuhause', titel: 'Tage zu Hause', wert: zahl0(a.zuhause), zahl: a.zuhause, quelle: q, verlaesslich: 'hoch' },
      { id: 'tage-boot', titel: 'Tage auf dem Boot', wert: zahl0(a.boot), zahl: a.boot, quelle: `${q}; Bodensee-Uferlinie OpenStreetMap`, verlaesslich: 'hoch' },
      { id: 'tage-reise', titel: 'Tage auf Reisen', wert: zahl0(a.reise), zahl: a.reise, sub: `${a.reisen.length} Reisen`, quelle: q, verlaesslich: 'hoch' },
      { id: 'naechte-aus', titel: 'Nächte auswärts', wert: zahl0(a.naechteAuswaerts), zahl: a.naechteAuswaerts,
        sub: `davon ${a.naechteBord} an Bord${a.naechteAusAbgeleitet ? `, ${a.naechteAusAbgeleitet} zwischen zwei Reisetagen ohne Standort` : ''}`,
        quelle: 'Nachtort aus dem iPhone-Standort (erster Punkt am Morgen)', verlaesslich: a.naechteAusAbgeleitet ? 'mittel' : 'hoch' },
      { id: 'tage-offen', titel: 'Tage offen', wert: zahl0(a.offen), zahl: a.offen, sub: `Standort erst ab ${gpsAb}`,
        quelle: 'ohne sichere Ableitung – bitte setzen', verlaesslich: 'hoch' },
      { id: 'laender', titel: 'Tage je Land', wert: a.laender.length ? `${a.laender.length} Länder` : null, zahl: a.laender.length,
        quelle: 'Land jedes Standortpunkts (Natural-Earth-Grenzen, ±100 m an Grenzen); ein Reisetag zählt für jedes Land des Tages',
        verlaesslich: 'hoch', fehlt: a.laender.length ? undefined : 'keine Standortpunkte im Jahr',
        liste: a.laender.map((l) => ({ name: l.name, wert: `${zahl0(l.tage)} Tage` })) },
    ],
  };
}

// ── Boot ────────────────────────────────────────────────────────────────────
export function bereichBoot(tage: Tag[], bootKosten: number | null, werft: { summe: number; anzahl: number } | null = null): Bereich {
  const a = auswerten(tage);
  const k: Kennzahl[] = [
    { id: 'boot-tage', titel: 'Tage an Bord', wert: zahl0(a.boot), zahl: a.boot, sub: `${a.naechteBord} Nächte an Bord`,
      quelle: 'Tage mit Ort „Boot“ (Standort auf dem Bodensee oder am Liegeplatz Bodman, oder Ihre Eingabe)', verlaesslich: 'hoch' },
    { id: 'boot-fahrtage', titel: 'Fahrtage', wert: zahl0(a.bootFahrtage), zahl: a.bootFahrtage,
      sub: 'Standort auf dem See > 1 km vom Liegeplatz',
      quelle: 'iPhone-Standort auf der Bodensee-Wasserfläche (OpenStreetMap)', verlaesslich: 'mittel',
      fehlt: 'Punkte kommen etwa alle 2–3 Stunden; eine kurze Ausfahrt dazwischen fehlt. Fährfahrten zählen mit.' },
    ohneQuelle('boot-motorstunden', 'Motorstunden', 'Betriebsstundenzähler der beiden Motoren: Stand zu Saisonbeginn und -ende (oder je Werftrechnung).'),
  ];
  if (bootKosten !== null && a.boot > 0) {
    k.push({ id: 'boot-kosten-tag', titel: 'Kosten je Bootstag', wert: euro(-bootKosten / a.boot), zahl: Math.round(-bootKosten / a.boot),
      sub: `${euro(-bootKosten)} ÷ ${a.boot} Tage`, quelle: 'Privatausgaben, Kategorie „Boot“ (Bankumsätze) ÷ Tage an Bord', verlaesslich: 'mittel',
      fehlt: `Werftrechnungen fallen nicht im selben Jahr an wie die Nutzung; Investitionen (z. B. OSPA) sind nicht enthalten.${werft && werft.summe > 0
        ? ` Der Reiter Fuhrpark führt für die Boote ${werft.anzahl} Werkstattbelege über ${euro(werft.summe)} in diesem Jahr (${euro(werft.summe / a.boot)} je Bootstag) – woher der Unterschied zu den Bankumsätzen kommt, ist nicht geklärt.` : ''}` });
  } else k.push(ohneQuelle('boot-kosten-tag', 'Kosten je Bootstag', a.boot ? 'Privatausgaben nicht abrufbar' : 'keine Tage an Bord im Jahr'));
  return { id: 'boot', titel: 'Boot (Cranchi T 43)', kennzahlen: k };
}

// ── Fahrzeuge ───────────────────────────────────────────────────────────────
interface FzDaten { fz: any[]; srv: any[]; steuer: any[]; pol: any[] }
export function fahrzeugKm(jahr: number, fz: any, srv: any[]): { km: number | null; von?: string; bis?: string; grund?: string } {
  const staende: { datum: string; km: number }[] = srv.filter((s) => s.vehicle_id === fz.id && s.mileage_km != null)
    .map((s) => ({ datum: String(s.datum).slice(0, 10), km: Number(s.mileage_km) }));
  if (fz.current_mileage_km != null && /^\d{4}-\d{2}-\d{2}$/.test(String(fz.km_datum || ''))) staende.push({ datum: fz.km_datum, km: Number(fz.current_mileage_km) });
  const s = staende.filter((x) => x.datum.startsWith(String(jahr))).sort((a, b) => a.datum.localeCompare(b.datum) || a.km - b.km);
  const einzig = s.filter((x, i) => !i || x.datum !== s[i - 1].datum || x.km !== s[i - 1].km);
  if (einzig.length < 2) return { km: null, grund: einzig.length ? `nur ein Kilometerstand im Jahr (${zahl0(einzig[0].km)} km am ${datumDe(einzig[0].datum)})` : 'kein Kilometerstand im Jahr' };
  for (let i = 1; i < einzig.length; i++) if (einzig[i].km < einzig[i - 1].km) {
    return { km: null, grund: `Kilometerstände widersprechen sich (${zahl0(einzig[i - 1].km)} km am ${datumDe(einzig[i - 1].datum)}, danach ${zahl0(einzig[i].km)} km am ${datumDe(einzig[i].datum)})` };
  }
  const a = einzig[0]; const b = einzig[einzig.length - 1];
  return { km: b.km - a.km, von: a.datum, bis: b.datum };
}
export function bereichFahrzeuge(jahr: number, d: FzDaten, privat: { fahrzeuge: number | null; versicherung: number | null }): Bereich {
  const zeilen: Zeile[] = []; const ohneKm: string[] = [];
  let kostenSumme = 0;
  for (const fz of d.fz.filter((f) => !/boat/.test(f.typ))) {
    const kosten = d.srv.filter((s) => s.vehicle_id === fz.id && String(s.datum).startsWith(String(jahr))).reduce((x, s) => x + (Number(s.kosten) || 0), 0)
      + d.steuer.filter((t) => t.vehicle_id === fz.id && Number(t.tax_year) === jahr).reduce((x, t) => x + (Number(t.betrag) || 0), 0);
    const praemie = d.pol.filter((p) => p.vehicle_id === fz.id && (!p.von || p.von <= `${jahr}-12-31`) && (!p.bis || p.bis >= `${jahr}-01-01`))
      .reduce((x, p) => x + (Number(p.praemie) || 0), 0);
    const gesamt = kosten + praemie; kostenSumme += gesamt;
    const k = fahrzeugKm(jahr, fz, d.srv);
    const voll = k.km !== null && tageZwischen(k.von!, k.bis!) >= 300;
    const kmText = k.km !== null ? `${zahl0(k.km)} km (${kurz(k.von!)}–${kurz(k.bis!)})` : 'km: noch keine Quelle';
    const jeKm = voll && k.km! > 0 ? ` · ${de2.format(gesamt / k.km!)} €/km` : '';
    zeilen.push({ name: `${fz.display_name}${fz.license_plate ? ` (${fz.license_plate})` : ''}`, wert: euro(gesamt), sub: `${kmText}${jeKm} · Werkstatt/HU/Steuer ${euro(kosten)} + Versicherung ${euro(praemie)}` });
    if (k.km === null) ohneKm.push(`${fz.display_name}: ${k.grund}`);
  }
  const k: Kennzahl[] = [
    { id: 'fz-kosten', titel: 'Kosten je Fahrzeug', wert: euro(kostenSumme), zahl: Math.round(kostenSumme), sub: `${zeilen.length} Fahrzeuge (ohne Boote)`,
      quelle: 'Reiter Fuhrpark: Werkstatt/HU/Reifen und Kfz-Steuer des Jahres + Jahresprämie der aktiven Police', verlaesslich: 'mittel',
      fehlt: 'Strom, Kraftstoff, Leasing und Laden sind keinem Fahrzeug zugeordnet; sie stehen in den Privatausgaben (Zeile unten).', liste: zeilen },
  ];
  const mitKm = zeilen.filter((z) => !/km: noch keine Quelle/.test(z.sub ?? ''));
  if (mitKm.length) k.push({ id: 'fz-km', titel: 'Kilometer', wert: `${mitKm.length} von ${zeilen.length} Fahrzeugen`,
    quelle: 'Kilometerstände aus Werkstatt-/HU-Belegen und dem Fuhrpark (nur zwischen zwei Ständen im Jahr)', verlaesslich: 'hoch',
    fehlt: ohneKm.length ? `Ohne zwei Stände im Jahr: ${ohneKm.join('; ')}` : undefined,
    liste: mitKm.map((z) => ({ name: z.name, wert: (z.sub ?? '').split(' · ')[0] })) });
  else k.push(ohneQuelle('fz-km', 'Kilometer', `Je Fahrzeug zwei Kilometerstände im Jahr (am besten zum 01.01.). ${ohneKm.join('; ')}`));
  k.push(ohneQuelle('fz-km-kosten', 'Kosten je Kilometer', 'Erst wenn Kilometer fast das ganze Jahr abdecken (≥ 300 Tage zwischen zwei Ständen) – dann steht der Wert je Fahrzeug oben.'));
  if (mitKm.some((z) => /€\/km/.test(z.sub ?? ''))) k.pop();
  if (privat.fahrzeuge !== null) k.push({ id: 'fz-privat', titel: 'Fahrzeuge laut Privatausgaben', wert: euro(-(privat.fahrzeuge + (privat.versicherung ?? 0))),
    sub: `Fahrzeuge ${euro(-privat.fahrzeuge)} · Versicherung ${euro(-(privat.versicherung ?? 0))}`,
    quelle: 'Privatausgaben, Kategorien „Fahrzeuge“ und „Fahrzeuge Versicherung“ (Bankumsätze, alle Fahrzeuge zusammen)', verlaesslich: 'hoch' });
  return { id: 'fahrzeuge', titel: 'Fahrzeuge', kennzahlen: k };
}

// ── Ski und Sport ───────────────────────────────────────────────────────────
type Gebiet = { id: string; name: string; lat: number; lon: number; tal: number; saison: [string, string] | null };
export function inSaison(datum: string, s: [string, string] | null): boolean {
  if (!s) return false;
  const md = datum.slice(5, 10);
  return s[0] <= s[1] ? md >= s[0] && md <= s[1] : md >= s[0] || md <= s[1];
}
export function skiTage(punkte: { datum: string; uhr: string; lat: number; lon: number; hoehe: number | null }[], gebiete: Gebiet[], ouraSki: Set<string>, jahr: number) {
  const aufenthalt = new Map<string, Set<string>>(); const ski = new Map<string, Map<string, string>>();
  const zaehl = new Map<string, number>();
  for (const p of punkte) {
    if (!p.datum.startsWith(String(jahr))) continue;
    for (const g of gebiete) {
      if (!inSaison(p.datum, g.saison) || km(p, g) > 12) continue;
      const k = `${g.id}|${p.datum}`; zaehl.set(k, (zaehl.get(k) ?? 0) + 1);
      if ((zaehl.get(k) ?? 0) >= 2) (aufenthalt.get(g.id) ?? aufenthalt.set(g.id, new Set()).get(g.id)!).add(p.datum);
      const m = ski.get(g.id) ?? ski.set(g.id, new Map()).get(g.id)!;
      if (p.hoehe != null && p.hoehe >= g.tal + 500) m.set(p.datum, `Standort ${p.uhr} auf ${zahl0(p.hoehe)} m (Tal ${zahl0(g.tal)} m)`);
      if (ouraSki.has(p.datum) && !m.has(p.datum)) m.set(p.datum, 'Oura-Training „Ski alpin“');
    }
  }
  return gebiete.filter((g) => ski.get(g.id)?.size || aufenthalt.get(g.id)?.size).map((g) => ({
    id: g.id, name: g.name, skitage: [...(ski.get(g.id)?.entries() ?? [])].sort(), aufenthalt: [...(aufenthalt.get(g.id) ?? [])].sort(),
  }));
}
export function bereichSport(jahr: number, ski: ReturnType<typeof skiTage>, oura: { daten: { tag: string; art: string; km: number | null }[] | null; fehler: string | null }, jagdrevier: boolean): Bereich {
  const k: Kennzahl[] = [];
  /* Owner-Nachtrag 30.12.2026: Skitage kommen aus der App „Ski Tracks“. Solange kein Datenfluss besteht, keine Zahl —
     auch nicht aus Standorthöhe oder Oura (das wäre eine Schätzung). Die Aufenthalte im Gebiet sind eine Tatsache und stehen getrennt. */
  k.push(ohneQuelle('ski-tage', 'Skitage je Gebiet',
    'Ski Tracks: in der App „In Health sichern“ einschalten und zum Saisonende den Health-Export (Health-App → Profil → „Alle Gesundheitsdaten exportieren“) in Dropbox /Austausch legen; daraus zählen die Skitage je Gebiet.'));
  const imGebiet = ski.reduce((a, g) => a + g.aufenthalt.length, 0);
  k.push({ id: 'ski-gebiet-tage', titel: 'Tage im Skigebiet', wert: zahl0(imGebiet), zahl: imGebiet, sub: `${ski.filter((g) => g.aufenthalt.length).length} Gebiete, in der Saison`,
    quelle: 'iPhone-Standort: mindestens zwei Punkte im 12-km-Umkreis eines Snow-Monitor-Gebiets in dessen Saison', verlaesslich: 'hoch',
    fehlt: `Zählt Aufenthalte, nicht Skitage.${jahr === 2026 ? ' Januar bis 25.02.2026 ohne Standortpunkte (laut Kartenumsätzen u. a. Andermatt, Niseko).' : ''}`,
    liste: ski.filter((g) => g.aufenthalt.length).map((g) => ({ name: g.name, wert: `${g.aufenthalt.length} Tage`,
      sub: g.aufenthalt.map((d) => kurz(d)).join(', ') + (g.skitage.length ? ` · Standort am Berg/Oura „Ski alpin“: ${g.skitage.map(([d]) => kurz(d)).join(', ')}` : '') })) });
  if (oura.daten) {
    const tage = new Set(oura.daten.map((w) => w.tag)).size;
    const arten = new Map<string, number>(); oura.daten.forEach((w) => arten.set(w.art, (arten.get(w.art) ?? 0) + 1));
    k.push({ id: 'training-tage', titel: 'Trainingstage', wert: zahl0(tage), zahl: tage, sub: `${oura.daten.length} Trainings laut Oura`,
      quelle: 'Oura-Ring, Trainings (Workout-Abruf, nur lesend)', verlaesslich: 'niedrig',
      fehlt: 'Oura zählt nur Trainings, die es erkannt und Sie bestätigt haben – echte Trainingstage liegen sehr wahrscheinlich höher. Vollständig wäre ein Export aus Apple Health/Strava.',
      liste: [...arten.entries()].map(([a, n]) => ({ name: a, wert: `${n}×` })) });
  } else k.push(ohneQuelle('training-tage', 'Trainingstage', `Oura nicht abrufbar (${oura.fehler}).`));
  k.push(ohneQuelle('rad-km', 'Radkilometer', 'Oura misst bei Radfahrten keine Strecke. Nötig: Strava-Zugang oder Export aus Apple Health/Fahrradcomputer.'));
  k.push(ohneQuelle('jagd-tage', 'Jagdtage', jagdrevier ? 'Revier hinterlegt, aber keine Standortpunkte dort.' : 'Lage des Jagdreviers (ein Punkt und Umkreis) – dann zählt jeder Tag mit Standort im Revier.'));
  return { id: 'sport', titel: 'Ski und Sport', kennzahlen: k };
}

// ── Reisen ──────────────────────────────────────────────────────────────────
export function bereichReisen(jahr: number, tage: Tag[], reisen: { name: string; start: string; ende: string; buchungen: { anbieter: string; preis: number; waehrung: string }[]; fluege: { datum: string; titel: string }[] }[], reiseKosten: number | null): Bereich {
  const a = auswerten(tage);
  const k: Kennzahl[] = [];
  k.push({ id: 'reisen-anzahl', titel: 'Reisen', wert: zahl0(a.reisen.length), zahl: a.reisen.length, sub: `${a.reise} Reisetage`,
    quelle: 'zusammenhängende Reisetage aus dem Aufenthaltstagebuch', verlaesslich: 'hoch',
    liste: a.reisen.map((r) => ({ name: `${kurz(r.von)}–${kurz(r.bis)}`, wert: `${r.tage} Tage`, sub: r.laender.join(', ') })) });
  if (reiseKosten !== null) k.push({ id: 'reise-kosten', titel: 'Reisekosten', wert: euro(-reiseKosten), zahl: Math.round(-reiseKosten),
    sub: a.reise ? `${euro(-reiseKosten / a.reise)} je Reisetag` : undefined,
    quelle: 'Privatausgaben, Kategorie „Reisen/Hotels/Flüge“ (Bankumsätze) ÷ Reisetage', verlaesslich: 'mittel',
    fehlt: 'Gebucht wird oft Monate vorher: Die Summe des Jahres gehört nicht genau zu den Reisetagen desselben Jahres.' });
  else k.push(ohneQuelle('reise-kosten', 'Reisekosten', 'Privatausgaben nicht abrufbar'));
  const imJahr = reisen.filter((r) => r.start.startsWith(String(jahr)) || r.ende.startsWith(String(jahr)));
  const mitPreis = imJahr.filter((r) => r.buchungen.length);
  if (mitPreis.length) k.push({ id: 'kosten-je-reise', titel: 'Kosten je Reise', wert: `${mitPreis.length} Reisen mit Preisen`,
    quelle: 'Buchungen mit Preis im Reiter Reisen (Originalwährung, nicht umgerechnet)', verlaesslich: 'mittel',
    fehlt: `Nur Reisen, die im Reiter Reisen mit Preisen stehen (${imJahr.length} von ${a.reisen.length}); Nebenkosten vor Ort fehlen.`,
    liste: mitPreis.map((r) => {
      const je = new Map<string, number>(); r.buchungen.forEach((b) => je.set(b.waehrung, (je.get(b.waehrung) ?? 0) + b.preis));
      const dauer = tageZwischen(r.start, r.ende) + 1;
      return { name: r.name, wert: [...je.entries()].map(([w, s]) => `${de0.format(s)} ${w}`).join(' + '),
        sub: `${kurz(r.start)}–${kurz(r.ende)} · ${[...je.entries()].map(([w, s]) => `${de0.format(s / dauer)} ${w}/Tag`).join(' + ')}` };
    }) });
  else k.push(ohneQuelle('kosten-je-reise', 'Kosten je Reise', 'Preise der Buchungen im Reiter Reisen (Flug, Hotel) – bisher ohne Reise mit Preis in diesem Jahr.'));
  const fluege = imJahr.flatMap((r) => r.fluege).filter((f) => f.datum.startsWith(String(jahr)));
  if (fluege.length) k.push({ id: 'fluege', titel: 'Flüge', wert: zahl0(fluege.length), zahl: fluege.length,
    quelle: 'Flugsegmente im Reiter Reisen', verlaesslich: 'niedrig',
    fehlt: `Nur Reisen im Reiter Reisen (${imJahr.length} von ${a.reisen.length} Reisen). Vollständig wäre ein Export der Vielfliegerkonten (Miles & More) oder der Buchungsbestätigungen.`,
    liste: fluege.sort((x, y) => x.datum.localeCompare(y.datum)).map((f) => ({ name: f.titel, wert: kurz(f.datum) })) });
  else k.push(ohneQuelle('fluege', 'Flüge', 'Flüge im Reiter Reisen oder ein Export der Vielfliegerkonten.'));
  const auswaerts = a.laender.filter((l) => l.iso !== 'DE');
  k.push({ id: 'laender-besucht', titel: 'Besuchte Länder', wert: zahl0(auswaerts.length), zahl: auswaerts.length, sub: 'ohne Deutschland',
    quelle: 'Land der Standortpunkte (und Reiter Reisen für Tage ohne Standort)', verlaesslich: jahr === 2026 ? 'mittel' : 'hoch',
    fehlt: jahr === 2026 ? 'Januar bis 25.02.2026 ohne Standortpunkte: Reisen dort (laut Kartenumsätzen Dubai, Japan) fehlen, bis Sie die Tage setzen.' : undefined,
    liste: auswaerts.map((l) => ({ name: l.name, wert: `${l.tage} Tage` })) });
  return { id: 'reisen', titel: 'Reisen', kennzahlen: k };
}

// ── Geld ────────────────────────────────────────────────────────────────────
export function bereichGeld(jahr: number, akt: { burn: { summe: number; monate: Record<string, number> } } | null, vor: { burn: { summe: number; monate: Record<string, number> } } | null,
  abos: { haendler: string; summe: number; anzahl: number; monate: number }[] | null, heute: string): Bereich {
  const k: Kennzahl[] = [];
  if (akt) {
    const bisMonat = heute.startsWith(String(jahr)) ? heute.slice(5, 7) : '12';
    const vorSumme = vor ? Object.entries(vor.burn.monate).filter(([m]) => m.slice(5, 7) <= bisMonat).reduce((a, [, v]) => a + v, 0) : null;
    k.push({ id: 'privat-monate', titel: 'Privatausgaben je Monat', wert: euro(-akt.burn.summe), zahl: Math.round(-akt.burn.summe),
      sub: vorSumme !== null ? `Vorjahr bis ${bisMonat === '12' ? 'Dezember' : 'Monat ' + Number(bisMonat)}: ${euro(-vorSumme)} (${vorSumme ? (akt.burn.summe / vorSumme * 100 - 100 >= 0 ? '+' : '') + de0.format(akt.burn.summe / vorSumme * 100 - 100) + ' %' : '–'})` : undefined,
      quelle: 'Privatausgaben-Auswertung des Sekretariats, unveränderte Regeln (Bankumsätze der Privatkonten)', verlaesslich: 'hoch',
      liste: Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0')).map((m, i) => {
        const a = akt.burn.monate[`${jahr}-${m}`]; const v = vor?.burn.monate[`${jahr - 1}-${m}`];
        return { name: ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'][i], wert: a !== undefined ? euro(-a) : '–', sub: v !== undefined ? `Vorjahr ${euro(-v)}` : 'Vorjahr –' };
      }) });
  } else k.push(ohneQuelle('privat-monate', 'Privatausgaben je Monat', 'Privatausgaben-Auswertung nicht abrufbar'));
  if (abos && abos.length) {
    const summe = abos.reduce((a, x) => a + x.summe, 0);
    k.push({ id: 'abos', titel: 'Abos mit Jahreskosten', wert: euro(-summe), zahl: Math.round(-summe), sub: `${abos.length} Abos/Dienste`,
      quelle: 'Privatausgaben, Kategorie „Abos/Digital“, je Händler die tatsächlich abgebuchten Beträge des Jahres', verlaesslich: 'hoch',
      fehlt: 'Jahreskosten = was im Jahr abgebucht wurde (keine Hochrechnung); ein Abo mit Abbuchung in einem anderen Jahr fehlt.',
      liste: abos.map((x) => ({ name: x.haendler, wert: euro(-x.summe), sub: `${x.anzahl} Abbuchungen in ${x.monate} Monaten` })) });
  } else k.push(ohneQuelle('abos', 'Abos mit Jahreskosten', 'keine Umsätze der Kategorie „Abos/Digital“'));
  return { id: 'geld', titel: 'Geld', kennzahlen: k };
}

// ── Immobilien ──────────────────────────────────────────────────────────────
type ZaehlerZeile = { id: number; objekt: string; medium: string; nummer: string; haupt: boolean; zweck: string; notiz: string };
type Stand = { meter_id: number; datum: string; wert: number; einheit: string; geschaetzt: boolean };
export function zaehlerArt(z: ZaehlerZeile): string | null {
  if (/^ERZEUGUNGSMESSUNG/i.test(z.notiz)) return 'PV-Erzeugung';
  if (z.zweck === 'einspeisung') return 'PV-Einspeisung';
  if (!z.haupt) return null;
  return ({ electricity: 'Strom', heat: 'Wärme', cold_water: 'Wasser', gas: 'Gas' } as Record<string, string>)[z.medium] ?? null;
}
/** Verbrauch eines Zählers im Jahr: Stand zum Jahresbeginn (oder erster Stand im Jahr) bis letzter Stand bis 01.01. des Folgejahrs. */
export function verbrauchImJahr(jahr: number, staende: Stand[]): { menge: number; einheit: string; von: string; bis: string; geschaetzt: boolean } | null {
  const s = [...staende].sort((a, b) => a.datum.localeCompare(b.datum));
  const grenzeA = `${jahr}-01-01`; const grenzeB = `${jahr + 1}-01-01`;
  const start = [...s].reverse().find((x) => x.datum <= grenzeA) ?? s.find((x) => x.datum > grenzeA && x.datum < grenzeB);
  const ende = [...s].reverse().find((x) => x.datum <= grenzeB);
  if (!start || !ende || ende.datum <= start.datum) return null;
  const einheit = (e: string) => e.replace('m³', 'm3');
  if (einheit(start.einheit) !== einheit(ende.einheit)) return null;
  const menge = ende.wert - start.wert;
  if (menge < 0) return null;
  return { menge, einheit: start.einheit.replace('m3', 'm³'), von: start.datum, bis: ende.datum, geschaetzt: start.geschaetzt || ende.geschaetzt };
}
export function bereichImmobilien(jahr: number, zaehler: ZaehlerZeile[], staende: Stand[]): Bereich {
  const je = new Map<string, Zeile[]>(); const ohne: string[] = [];
  for (const z of zaehler) {
    const art = zaehlerArt(z); if (!art) continue;
    const v = verbrauchImJahr(jahr, staende.filter((s) => s.meter_id === z.id));
    const name = /^([A-ZÄÖÜ][A-ZÄÖÜ .\-]{3,40}?)(?: —| -|\.|,)/.exec(z.notiz)?.[1]?.trim();
    if (!v) { if (staende.some((s) => s.meter_id === z.id)) ohne.push(`${z.objekt} ${art} ${z.nummer}`); continue; }
    const l = je.get(z.objekt) ?? []; je.set(z.objekt, l);
    const voll = v.von <= `${jahr}-01-01` && v.bis >= `${jahr}-12-31`;
    l.push({ name: `${art}${name && !/^(NK-RELEVANT|ERZEUGUNGSMESSUNG)/.test(name) ? ` · ${name.toLowerCase()}` : ''}`,
      wert: `${v.einheit === 'MWh' ? de1.format(v.menge) : zahl0(v.menge)} ${v.einheit}`,
      sub: `Zähler ${z.nummer} · ${datumDe(v.von)}–${datumDe(v.bis)}${voll ? '' : ' (nicht das ganze Jahr)'}${v.geschaetzt ? ' · Stand teils Hochrechnung' : ''}` });
  }
  const k: Kennzahl[] = [...je.entries()].map(([objekt, liste]) => ({
    id: `obj-${objekt.toLowerCase()}`, titel: objekt, wert: `${liste.length} Zähler`, quelle: 'Zählerstände (Reiter Immobilien, meter_readings); Verbrauch = Differenz zweier echter Stände',
    verlaesslich: 'hoch' as Verlaesslich, fehlt: liste.some((x) => /nicht das ganze Jahr/.test(x.sub ?? '')) ? 'Zeitraum je Zeile beachten: ohne Stand zum Jahreswechsel endet die Zeile beim letzten Stand.' : undefined, liste,
  }));
  if (!k.length) k.push(ohneQuelle('immobilien', 'Energie und PV', 'keine zwei Zählerstände im Jahr'));
  return { id: 'immobilien', titel: 'Immobilien: Energie und PV', hinweis: ohne.length ? `Ohne zwei Stände im Jahr: ${ohne.join(', ')}` : undefined, kennzahlen: k };
}

// ── Hans Dampf ──────────────────────────────────────────────────────────────
export function bereichHansDampf(erledigt: { gesamt: number; familie: number }, auto: { anzahl: number; summe: number } | null, ki: { usd: number; quellen: { name: string; datei: string; usd: number; ab: string | null }[] }): Bereich {
  const ab = ki.quellen.map((q) => q.ab).filter(Boolean).sort()[0];
  return {
    id: 'hansdampf', titel: 'Hans Dampf',
    kennzahlen: [
      { id: 'hd-erledigt', titel: 'Erledigte Vorgänge', wert: zahl0(erledigt.gesamt), zahl: erledigt.gesamt, sub: erledigt.familie ? `davon ${erledigt.familie} Familie` : undefined,
        quelle: 'Sekretariat: Vorgänge mit Status „erledigt“, Datum des Statuswechsels', verlaesslich: 'hoch' },
      auto ? { id: 'hd-auto', titel: 'Automatisch gebuchte Belege', wert: zahl0(auto.anzahl), zahl: auto.anzahl, sub: `${euro(auto.summe)} gebucht`,
        quelle: 'Belegautomatik (expense_bookings, „Automatisch gebucht“), zurückgenommene nicht mitgezählt', verlaesslich: 'hoch' }
        : ohneQuelle('hd-auto', 'Automatisch gebuchte Belege', 'Belegautomatik nicht abrufbar'),
      { id: 'hd-ki', titel: 'KI-Kosten', wert: `${de2.format(ki.usd)} $`, zahl: ki.usd, sub: ab ? `erfasst ab ${datumDe(ab)}` : undefined,
        quelle: 'Kostenprotokolle der KI-Aufrufe (USD, wie Anthropic abrechnet)', verlaesslich: 'mittel',
        fehlt: 'Nur protokollierte Aufrufe; die Claude-Code-Arbeit (Abo) und Aufrufe vor Beginn der Protokolle fehlen. Genau wäre die Anthropic-Abrechnung (Console-Export).',
        liste: ki.quellen.map((q) => ({ name: q.name, wert: `${de2.format(q.usd)} $`, sub: q.ab ? `ab ${datumDe(q.ab)} · ${q.datei}` : q.datei })) },
    ],
  };
}

export const _intern = { tageZwischen, naechsterTag };
