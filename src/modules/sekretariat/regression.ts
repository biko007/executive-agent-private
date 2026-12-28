/**
 * sekretariat/regression — Owner-Korrekturen werden Regressionsfälle (Owner-Freigabe 10.12.2026, Punkt 7).
 *
 * Basis: der 61-Mail-Satz des Modelltests vom 09.12.2026 (report-sekretariat-modelltest-sonnet55-20261209-2000;
 * 30 Mails aus korrigierten Vorgängen, 30 zufällig, Lazic-Mail). Neue Fälle kommen aus jeder Owner-Korrektur:
 *   - Dashboard: Ereignisse `dashboard:*` der Art bezug/korrektur/statuswechsel am Vorgang;
 *   - Chat und Telegram: `korrekturen.jsonl` (Owner-Korrekturen laufen über cc und `sekretariat-korrektur.ts`).
 * Je korrigiertem Vorgang bis zu zwei Mails (erste und letzte bewertete). Soll = heutiger, korrigierter Stand
 * (Vorgang, Objekt). Fälle enthalten Personendaten → nur unter `artifacts/personal/sekretariat/regression/`, nie im Repo.
 *
 * Gate (Testlauf vor jedem Deploy): `regression-gate.test.ts` läuft in `npm test` und damit in deploy.sh. Es verlangt
 * für den aktuellen Stand der KI-Dateien (Prompt, Schema, Kontext) einen Regressionslauf (`scripts/sekretariat-regression.ts`)
 * mit Quoten über der Schwelle. Unveränderte KI-Dateien → kein neuer Lauf nötig (keine Kosten je Deploy).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const REGRESSION_ABLAGE = path.join(os.homedir(), '.openclaw/workspace/artifacts/personal/sekretariat/regression');
/** Dateien, deren Inhalt die KI-Bewertung bestimmt. Ändert sich eine, ist ein neuer Lauf fällig. */
/* kandidatensuche.ts seit 17.12.2026: bestimmt, welche Vorgänge die KI zur Auswahl sieht. */
export const KI_DATEIEN = ['ki.ts', 'schema.ts', 'kontext.ts', 'nummern.ts', 'korrektur.ts', 'kandidatensuche.ts'];
/** Schwellen aus dem Modelltest 09.12.2026 (Objekt 58/61, Vorgang 47/61), mit kleinem Spielraum. */
export const SCHWELLE = { objekt: 0.9, vorgang: 0.72 };

export type Herkunft = '61-satz' | 'dashboard' | 'chat' | 'cc' | 'pflicht';
export interface Fall {
  kennung: string; titel: string; herkunft: Herkunft; zeit: string;
  /** `relevant`: Pflichtfall (KI-first 17.12.2026, K12) — die Relevanz MUSS stimmen (Rechnung relevant, echter Newsletter
      nicht). Bei `relevant: false` zählen Objekt und Vorgang nicht. */
  soll: { vorgang: string; objekt: string | null; ersteMail: boolean; relevant?: boolean };
  korrektur?: string;
}
export interface Lauf { zeit: string; stand: string; modell: string; faelle: number; bewertet: number; objektOk: number; vorgangOk: number; kostenUsd: number; fehler: number;
  /** Pflichtfälle mit Soll-Relevanz (seit 17.12.2026): geprüft und richtig. */
  relevanzFaelle?: number; relevanzOk?: number;
  /** Pflichtfälle mit Soll-Relevanz im Fallsatz: jeder muss geprüft sein (ein nicht lesbarer Pflichtfall ist nicht bestanden). */
  pflichtSoll?: number;
  /** Pflichtfälle, deren Mail nicht mehr im Postfach liegt (seit 22.12.2026, gemeldet, nicht in pflichtSoll). */
  pflichtEntfallen?: number;
  /** Seit 22.12.2026: aus dem Ergebnisspeicher übernommen bzw. vor dem Lauf geschätzte Kosten. */
  wiederverwendet?: number; geschaetztUsd?: number; umfang?: 'stichprobe' | 'voll' | 'pflicht' | 'hintergrund'; imUmfang?: number }

/** Hash der KI-relevanten Quelldateien (Reihenfolge fest). */
export function kiStand(modulDir: string): string {
  const h = crypto.createHash('sha256');
  for (const f of KI_DATEIEN) {
    const p = path.join(modulDir, f);
    h.update(`${f}\n`);
    if (fs.existsSync(p)) h.update(fs.readFileSync(p));
  }
  return h.digest('hex').slice(0, 16);
}

const datei = (ablage: string, n: string) => path.join(ablage, n);
export function ladeFaelle(ablage = REGRESSION_ABLAGE): Fall[] {
  try { return JSON.parse(fs.readFileSync(datei(ablage, 'faelle.json'), 'utf-8')); } catch { return []; }
}
export function speichereFaelle(f: Fall[], ablage = REGRESSION_ABLAGE): void {
  fs.mkdirSync(ablage, { recursive: true });
  fs.writeFileSync(datei(ablage, 'faelle.json'), JSON.stringify(f, null, 1));
}
export function ladeLaeufe(ablage = REGRESSION_ABLAGE): Lauf[] {
  try { return fs.readFileSync(datei(ablage, 'laeufe.jsonl'), 'utf-8').split('\n').filter(Boolean).map((z) => JSON.parse(z)); } catch { return []; }
}
export function haengeLauf(l: Lauf, ablage = REGRESSION_ABLAGE): void {
  fs.mkdirSync(ablage, { recursive: true });
  fs.appendFileSync(datei(ablage, 'laeufe.jsonl'), `${JSON.stringify(l)}\n`);
}

interface StandV { kennung: string; objekt?: string | null; elemente: string[] }
interface StandE { kennung: string; typ: string; titel: string; bewertung?: unknown; datum: string }

/** Fälle aus dem Modelltest vom 09.12. (ergebnis.json: kennung, titel, soll{vorgang, objekt}) — rein. */
export function ausModelltest(roh: { kennung: string; titel: string; soll?: { vorgang: string; objekt: string | null } }[], s: { vorgaenge: StandV[] }, zeit: string): Fall[] {
  return roh.filter((r) => r.soll?.vorgang).map((r) => {
    const v = s.vorgaenge.find((x) => x.kennung === r.soll!.vorgang);
    return { kennung: r.kennung, titel: r.titel, herkunft: '61-satz' as const, zeit,
      soll: { vorgang: r.soll!.vorgang, objekt: v ? v.objekt ?? null : r.soll!.objekt, ersteMail: v?.elemente[0] === r.kennung } };
  });
}

/** Neue Fälle aus korrigierten Vorgängen (rein): erste und letzte bewertete Mail, ohne schon vorhandene. */
export function faelleAusKorrekturen(korr: { vorgang: string; herkunft: Herkunft; zeit: string; text: string }[],
  s: { vorgaenge: StandV[]; elemente: Record<string, StandE> }, vorhanden: Set<string>): Fall[] {
  const aus: Fall[] = [];
  for (const k of korr) {
    const v = s.vorgaenge.find((x) => x.kennung === k.vorgang);
    if (!v) continue;
    const mails = v.elemente.map((id) => s.elemente[id]).filter((e) => e && e.typ === 'mail' && e.bewertung);
    for (const e of [...new Set([mails[0], mails[mails.length - 1]])].filter(Boolean)) {
      if (vorhanden.has(e.kennung)) continue;
      vorhanden.add(e.kennung);
      aus.push({ kennung: e.kennung, titel: e.titel.slice(0, 80), herkunft: k.herkunft, zeit: k.zeit, korrektur: k.text.slice(0, 200),
        soll: { vorgang: v.kennung, objekt: v.objekt ?? null, ersteMail: v.elemente[0] === e.kennung } });
    }
  }
  return aus;
}

/**
 * Owner-Knöpfe „Nicht zugeordnet“ (Owner-Freigabe 17.12.2026 23:27, „bestätigte Fehlerbilder als Prüffall ins Gate“):
 * Jede Owner-Entscheidung, bei der die KI danebenlag (Korrektur `art: 'fehler'` mit `element`), wird ein Fall mit genau
 * dem Soll des Owners — zu Vorgang/neu: relevant + Vorgang + Objekt; unwichtig: nicht relevant. Nur Mails (das Skript
 * bewertet nur Mails), keine schon vorhandenen Kennungen (rein).
 */
export function faelleAusOwnerEntscheidungen(korr: Array<{ art: string; zeit: string; befund: string; element?: string; entscheidung?: string; sollVorgang?: string; sollObjekt?: string | null }>,
  s: { elemente: Record<string, Pick<StandE, 'kennung' | 'typ' | 'titel'> | undefined> }, vorhanden: Set<string>): Fall[] {
  const aus: Fall[] = [];
  /* Die jüngste Entscheidung je Element zählt (ein später zurückgenommenes „unwichtig“ ersetzt der neue Stand). */
  const juengste = new Map<string, (typeof korr)[number]>();
  for (const k of korr) if (k.element && k.entscheidung) juengste.set(k.element, k);
  for (const k of juengste.values()) {
    const e = s.elemente[k.element!];
    if (k.art !== 'fehler' || !e || e.typ !== 'mail' || vorhanden.has(e.kennung)) continue;
    vorhanden.add(e.kennung);
    const unwichtig = k.entscheidung === 'unwichtig';
    aus.push({ kennung: e.kennung, titel: e.titel.slice(0, 80), herkunft: 'dashboard', zeit: k.zeit, korrektur: k.befund.slice(0, 200),
      soll: { vorgang: unwichtig ? '' : k.sollVorgang ?? '', objekt: unwichtig ? null : k.sollObjekt ?? null, ersteMail: k.entscheidung === 'neu', relevant: !unwichtig } });
  }
  return aus;
}

/** Antwort des Modells gegen das Soll (rein). „privat“ und kein Objekt gelten als gleich (wie im Modelltest). */
/**
 * Soll-Objekt folgt einer späteren Objektentscheidung des Owners (Restfehler-Klassen 25.12.2026): Hat der Owner das
 * Objekt eines Vorgangs nach Entstehen des Falls umgestellt („Objekt X → Y (Owner-Zuordnung)“), gilt Y. Sonst prüft die
 * Regression gegen ein überholtes Soll (Telekom-Festnetz Zelterweg 5: ZZ5 → abc-raum am 14.12.2026).
 */
export function sollNachObjektwechsel(faelle: Fall[], wechsel: Array<{ vorgang: string; von: string; nach: string; zeit: string }>): { faelle: Fall[]; geaendert: string[] } {
  const n = (o: string | null | undefined) => (!o || /^(leer|privat|–)$/i.test(o) ? null : o.toUpperCase());
  const geaendert: string[] = [];
  const raus = faelle.map((f) => {
    if (!f.soll.vorgang) return f;
    const w = wechsel.filter((x) => x.vorgang === f.soll.vorgang && x.zeit > f.zeit).sort((a, b) => a.zeit.localeCompare(b.zeit));
    let o = f.soll.objekt ?? null;
    for (const x of w) if (n(o) === n(x.von)) o = n(x.nach) === null ? (/^privat$/i.test(x.nach) ? 'privat' : null) : x.nach;
    if (n(o) === n(f.soll.objekt)) return f;
    geaendert.push(`${f.kennung}: ${f.soll.objekt ?? '–'} → ${o ?? '–'}`);
    return { ...f, soll: { ...f.soll, objekt: o } };
  });
  return { faelle: raus, geaendert };
}

export function pruefeAntwort(f: Fall, a: { objekt: string | null; bestehend: string | null; relevant?: boolean }): { objektOk: boolean; vorgangOk: boolean; relevanzOk: boolean | null } {
  const norm = (o: string | null) => (!o || /^privat$/i.test(o) ? null : o.toUpperCase());
  const relevanzOk = f.soll.relevant === undefined ? null : a.relevant === f.soll.relevant;
  return {
    objektOk: norm(a.objekt) === norm(f.soll.objekt),
    vorgangOk: a.bestehend === f.soll.vorgang || (f.soll.ersteMail && a.bestehend == null),
    relevanzOk,
  };
}

/**
 * Pflichtfälle (KI-first, Owner-Freigabe 17.12.2026 15:43, Punkt 9 „Gate K12 erweitern“): Kennungen der Elemente und ihr
 * Soll. Die Rechnungen sind die 41 Rechnungsmails vom 17.12.2026 (report-sekretariat-rechnungen-nie-newsletter-20261217-1420,
 * ohne die eine begründet abgelegte), zwei echte DATEV-Newsletter als Gegenprobe, die Krusche-Akte (Rücksendung), die
 * Verbandsmail der MG24-Fehlweckung und der Q05-Fall (Buchung mit Betrag > 100.000 in Fremdwährung und Frist).
 */
export const PFLICHT: Array<{ kennung: string; relevant: boolean; vorgang?: string; was: string }> = [
  ...['m-d7800e5a', 'm-e1e3ac0c', 'm-d6b94695', 'm-6875d3a5', 'm-74928026', 'm-a02a512b', 'm-4f8afaa6', 'm-9dd12125', 'm-245e5f82', 'm-a369cd89',
    'm-8606b8c4', 'm-ee30d539', 'm-42938a92', 'm-2ce44bdd', 'm-9ec1c5a0', 'm-f6b26a20', 'm-e699736f', 'm-9fd10584', 'm-b360cfd0', 'm-0de79fb7',
    'm-3a5d1ec6', 'm-9999c05a', 'm-124bc2cf', 'm-ee586f54', 'm-138d227f', 'm-3266d095', 'm-05204b65', 'm-19b99f1e', 'm-5fc343d5', 'm-6e460632',
    'm-5a313d32', 'm-87bbeb63', 'm-7d4174c2', 'm-45dfb3d7', 'm-8b29fb0d', 'm-8dfd2361', 'm-54c95f39', 'm-e3863478', 'm-0aa458db', 'm-809cfd07']
    .map((kennung) => ({ kennung, relevant: true, was: 'Rechnung (nie Newsletter)' })),
  { kennung: 'm-5ab43c40', relevant: false, was: 'echter Newsletter (Gegenprobe)' },
  { kennung: 'm-6383ca96', relevant: false, was: 'echter Newsletter (Gegenprobe)' },
  ...['m-f8c4681f', 'm-8abf0b12', 'm-903ecb33', 'm-0a1c7f18'].map((kennung) => ({ kennung, relevant: true, vorgang: 'v-1ed21855', was: 'Krusche' })),
  { kennung: 'm-ac668ce7', relevant: true, vorgang: 'v-cc9be6d1', was: 'Fehlweckung MG24 (Verbandsmail)' },
  { kennung: 'm-c09bfa33', relevant: true, vorgang: 'v-98bdd38e', was: 'Q05 (Betrag > 100.000 mit Frist)' },
];

/**
 * Nur Owner-Entscheidungen sind Soll (Befund 22.12.2026): Der cc-Rückstandslauf vom 21.12.2026 schrieb seine eigene
 * Sortierung über denselben Weg wie die Dashboard-Knöpfe (Korrektur „dashboard nicht-zugeordnet“), z. B. Newsletter in den
 * Sammelvorgang „Sichtprüfung“. Fälle aus Knöpfen, deren Element-Entscheidung von cc stammt (`von` = cc…), fallen heraus (rein).
 */
export function nurOwnerFaelle(faelle: Fall[], elemente: Record<string, { ownerEntscheidung?: { von?: string } } | undefined>): Fall[] {
  return faelle.filter((f) => !(f.herkunft === 'dashboard' && /^cc\b/.test(String(elemente[f.kennung]?.ownerEntscheidung?.von ?? ''))));
}

/** Eine Mail, die im Postfach nicht mehr liegt, kann kein Lauf mehr lesen — der Fall entfällt (wird gemeldet), statt das Gate
    dauerhaft zu sperren. Andere Lesefehler und KI-Fehler bleiben „nicht bestanden“ (22.12.2026). */
export const ORIGINAL_WEG = /nicht \(mehr\) gefunden/;

/**
 * Eingabe je Fall (Owner 25.12.2026, Teil 3): Titel, Absender, Mailtext und Text der Anhänge werden beim Lesen des
 * Originals unter `eingaben/<kennung>.json` mitgespeichert. Ist die Mail später gelöscht (Spam, Abmeldung, Papierkorb
 * geleert), prüft der Lauf mit der gespeicherten Eingabe weiter — der Fall entfällt nicht mehr.
 */
export interface FallEingabe { kennung: string; titel: string; von: string | null; datum: string | null; text: string; anhaenge: string[]; gelesen: string; herkunft: 'original' | 'zwillingssuche' }
const eingabeDatei = (ablage: string, kennung: string) => path.join(ablage, 'eingaben', `${kennung.replace(/[^a-zA-Z0-9-]/g, '_')}.json`);
export function ladeEingabe(kennung: string, ablage = REGRESSION_ABLAGE): FallEingabe | null {
  try { return JSON.parse(fs.readFileSync(eingabeDatei(ablage, kennung), 'utf-8')) as FallEingabe; } catch { return null; }
}
export function speichereEingabe(e: FallEingabe, ablage = REGRESSION_ABLAGE): void {
  const d = eingabeDatei(ablage, e.kennung);
  fs.mkdirSync(path.dirname(d), { recursive: true });
  const alt = ladeEingabe(e.kennung, ablage);
  if (alt && alt.text === e.text && alt.titel === e.titel) return;
  fs.writeFileSync(`${d}.tmp`, JSON.stringify(e));
  fs.renameSync(`${d}.tmp`, d);
}

/**
 * Ergebnis je Fall (Owner 22.12.2026 16:12, Prüfkosten): Die Antwort des Modells wird mit KI-Stand, Modell, Kennung und
 * Fallinhalt (Titel) gespeichert. Ein späterer Lauf desselben Stands bewertet nur Fälle ohne gültiges Ergebnis neu;
 * eine Korrektur am Prüfsatz (Soll) kostet so nichts, `pruefeAntwort` läuft mit dem aktuellen Soll erneut.
 */
export interface FallErgebnis { stand: string; modell: string; kennung: string; inhalt: string; objekt: string | null; bestehend: string | null; relevant?: boolean; zeit: string }
export const fallInhalt = (f: Pick<Fall, 'kennung' | 'titel'>): string => crypto.createHash('sha256').update(`${f.kennung}\n${f.titel}`).digest('hex').slice(0, 12);
export function ladeErgebnisse(stand: string, modell: string, ablage = REGRESSION_ABLAGE): Map<string, FallErgebnis> {
  const m = new Map<string, FallErgebnis>();
  try {
    for (const z of fs.readFileSync(datei(ablage, 'ergebnisse.jsonl'), 'utf-8').split('\n')) {
      if (!z.trim()) continue;
      const e = JSON.parse(z) as FallErgebnis;
      if (e.stand === stand && e.modell === modell) m.set(`${e.kennung}|${e.inhalt}`, e);
    }
  } catch { /* noch keine Ablage */ }
  return m;
}
export function merkeErgebnis(e: FallErgebnis, ablage = REGRESSION_ABLAGE): void {
  fs.mkdirSync(ablage, { recursive: true });
  fs.appendFileSync(datei(ablage, 'ergebnisse.jsonl'), `${JSON.stringify(e)}\n`);
}
/** Gespeichertes Ergebnis für diesen Fall (rein bis auf die Map). */
export const gespeichert = (m: Map<string, FallErgebnis>, f: Pick<Fall, 'kennung' | 'titel'>): FallErgebnis | undefined => m.get(`${f.kennung}|${fallInhalt(f)}`);
/** Kosten je neu bewertetem Fall (Mittel der Volläufe 22.12.2026: 34,52 $ / 254). */
export const KOSTEN_JE_FALL_USD = 0.136;

/**
 * Gate-Umfang (Owner 22.12.2026 18:08): nur die Pflichtfälle (Soll-Relevanz aus Owner-Entscheidungen). Den vollen Satz gibt es
 * bei Modellwechsel oder mit `--voll`. Der Rest läuft im Betrieb mit (`hintergrundAuswahl`, Timer regression-hintergrund).
 */
export function imGateUmfang(f: Pick<Fall, 'kennung' | 'soll'>): boolean {
  return typeof f.soll.relevant === 'boolean';
}

/** Hintergrundprüfung (Owner 22.12.2026 18:08): je Tag so viele übrige Fälle ohne Ergebnis für den aktuellen KI-Stand. */
export const HINTERGRUND_JE_TAG = 25;

/** Übrige Fälle (nicht Pflicht) ohne gespeichertes Ergebnis, in fester Reihenfolge (Hash der Kennung), höchstens n (rein). */
export function hintergrundAuswahl(faelle: Fall[], speicher: Map<string, FallErgebnis>, n = HINTERGRUND_JE_TAG): Fall[] {
  const h = (k: string) => crypto.createHash('sha256').update(k).digest('hex');
  return faelle.filter((f) => !imGateUmfang(f) && !gespeichert(speicher, f)).sort((a, b) => h(a.kennung).localeCompare(h(b.kennung))).slice(0, n);
}

/** Prüfkosten je Lauf, für Ausweis je Lauf, Tag und Auftrag; keine Sperre (Tagesbudget entfernt, Owner 22.12.2026 18:02). */
export interface Pruefkosten { zeit: string; datum: string; usd: number; art: string; auftrag?: string; geschaetzt?: boolean }
export const berlinDatum = (d = new Date()): string => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
export function ladePruefkosten(ablage = REGRESSION_ABLAGE): Pruefkosten[] {
  try { return fs.readFileSync(datei(ablage, 'pruefkosten.jsonl'), 'utf-8').split('\n').filter(Boolean).map((z) => JSON.parse(z)); } catch { return []; }
}
export function merkePruefkosten(k: Pruefkosten, ablage = REGRESSION_ABLAGE): void {
  fs.mkdirSync(ablage, { recursive: true });
  fs.appendFileSync(datei(ablage, 'pruefkosten.jsonl'), `${JSON.stringify(k)}\n`);
}
/** Summe eines Tages bzw. eines Auftrags (rein). */
export const summePruefkosten = (l: Pruefkosten[], f: (k: Pruefkosten) => boolean): number => Math.round(l.filter(f).reduce((a, k) => a + k.usd, 0) * 100) / 100;

/** Pflichtfälle aus dem Stand bilden (rein); Soll-Vorgang = heutiger Vorgang des Elements, falls nicht vorgegeben. */
export function pflichtFaelle(s: { vorgaenge: StandV[]; elemente: Record<string, (StandE & { vorgang?: string | null }) | undefined> }, zeit: string): Fall[] {
  const aus: Fall[] = [];
  for (const p of PFLICHT) {
    const e = s.elemente[p.kennung];
    if (!e) continue;
    const vk = p.vorgang ?? s.vorgaenge.find((v) => v.elemente.includes(p.kennung))?.kennung ?? '';
    const v = s.vorgaenge.find((x) => x.kennung === vk);
    aus.push({ kennung: p.kennung, titel: e.titel.slice(0, 80), herkunft: 'pflicht', zeit, korrektur: p.was,
      soll: { vorgang: vk, objekt: v ? v.objekt ?? null : null, ersteMail: !!v && v.elemente[0] === p.kennung, relevant: p.relevant } });
  }
  return aus;
}

/** Gate-Entscheidung (rein): letzter Lauf zum aktuellen KI-Stand und über der Schwelle. */
export function gate(laeufe: Lauf[], stand: string, modell?: string): { ok: boolean; grund: string } {
  /* Seit 17.12.2026 (Modellvergleich): zählt nur ein Lauf mit dem Produktionsmodell. */
  const l = [...laeufe].reverse().find((x) => x.stand === stand && (!modell || x.modell === modell));
  if (!l) return { ok: false, grund: `Kein Regressionslauf für KI-Stand ${stand}${modell ? ` mit ${modell}` : ''} – bitte \`bun run scripts/sekretariat-regression.ts\` (Kosten ca. 4 $)` };
  if (!l.bewertet) return { ok: false, grund: 'Regressionslauf ohne bewertete Fälle' };
  const o = l.objektOk / l.bewertet, v = l.vorgangOk / l.bewertet;
  if (o < SCHWELLE.objekt || v < SCHWELLE.vorgang) {
    return { ok: false, grund: `Regression: Objekt ${l.objektOk}/${l.bewertet}, Vorgang ${l.vorgangOk}/${l.bewertet} unter Schwelle (${SCHWELLE.objekt}/${SCHWELLE.vorgang})` };
  }
  /* Ein Pflichtfall, der nicht geprüft werden konnte (Original nicht lesbar, KI-Fehler), gilt als nicht bestanden. */
  if (l.pflichtSoll && (l.relevanzFaelle ?? 0) < l.pflichtSoll) {
    return { ok: false, grund: `Pflichtfälle: nur ${l.relevanzFaelle ?? 0}/${l.pflichtSoll} geprüft — jeder Pflichtfall muss lesbar und bewertet sein` };
  }
  /* Pflichtfälle (17.12.2026): Relevanz muss in jedem Fall stimmen — keine Rechnung still, kein Newsletter als Vorgang. */
  if (l.relevanzFaelle && (l.relevanzOk ?? 0) < l.relevanzFaelle) {
    return { ok: false, grund: `Pflichtfälle: Relevanz ${l.relevanzOk}/${l.relevanzFaelle} — jede Rechnung muss relevant, jeder echte Newsletter unwichtig sein` };
  }
  return { ok: true, grund: `Objekt ${l.objektOk}/${l.bewertet}, Vorgang ${l.vorgangOk}/${l.bewertet}${l.relevanzFaelle ? `, Pflicht-Relevanz ${l.relevanzOk}/${l.relevanzFaelle}` : ''} (${l.zeit.slice(0, 16)})` };
}

/**
 * Warnzeile im Morgenbriefing (Owner-Entscheidung 28.12.2026, Variante A aus report-sekretariat-nachtpruefung-
 * aktenpruefung-20261227.md): eine Zeile nur, wenn die Hintergrundprüfung nicht gelaufen ist, obwohl noch Prüffälle
 * offen sind. „Gelaufen“ = Eintrag `art: hintergrund` in pruefkosten.jsonl innerhalb der letzten 26 Stunden (der Timer
 * läuft 03:30 UTC; 26 h decken auch ein Briefing vor 03:30 UTC am Aufenthaltsort ab). Sind alle Fälle für den KI-Stand
 * gemessen, beendet sich der Timer ohne Modellaufruf und ohne Eintrag — dann `offen = 0`, keine Zeile (kein Leerlauf-Alarm).
 * Die Regel „Report nur bei Abweichungen“ bleibt unberührt. Rein.
 */
export const NACHTPRUEFUNG_FENSTER_STUNDEN = 26;
export function nachtpruefungFehlt(kosten: Pick<Pruefkosten, 'zeit' | 'art'>[], offen: number, jetzt: Date, stunden = NACHTPRUEFUNG_FENSTER_STUNDEN): boolean {
  if (offen <= 0) return false;
  const grenze = jetzt.getTime() - stunden * 3_600_000;
  return !kosten.some((k) => k.art === 'hintergrund' && Date.parse(k.zeit) >= grenze);
}
export function nachtpruefungZeile(kosten: Pick<Pruefkosten, 'zeit' | 'art'>[], offen: number, jetzt: Date): string | null {
  if (!nachtpruefungFehlt(kosten, offen, jetzt)) return null;
  const letzte = kosten.filter((k) => k.art === 'hintergrund').map((k) => k.zeit).sort().pop();
  const seit = letzte ? `zuletzt ${new Date(letzte).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit' })}` : 'noch nie gelaufen';
  return `⚠️ Nachtprüfung Sekretariat nicht gelaufen (${seit}), ${offen} Prüffälle offen`;
}
/** Offene Hintergrundfälle für den KI-Stand des Moduls `modulDir` (Lesen der Ablage; keine KI). */
export function offeneHintergrundfaelle(modulDir: string, modell: string, ablage = REGRESSION_ABLAGE): number {
  const stand = kiStand(modulDir);
  return hintergrundAuswahl(ladeFaelle(ablage), ladeErgebnisse(stand, modell, ablage), Number.MAX_SAFE_INTEGER).length;
}
