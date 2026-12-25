#!/usr/bin/env bun
/**
 * sekretariat-regression — Regressionslauf über Owner-Korrekturen (Owner-Freigabe 10.12.2026, Punkt 7).
 *
 *   bun run scripts/sekretariat-regression.ts --nachziehen        # nur Fälle ergänzen (keine KI, keine Kosten)
 *   bun run scripts/sekretariat-regression.ts [--max-usd 6]       # nachziehen + Lauf mit aktuellem Modell und Prompt
 *   bun run scripts/sekretariat-regression.ts --modell claude-opus-5-5   # Modellvergleich (zählt fürs Gate nur mit SEK_MODELL)
 *   Erstbefüllung: --modelltest <ergebnis.json> (61-Mail-Satz vom 09.12.2026)
 *
 * Nur lesend gegenüber Akte, Postfächern und Datenbank. Schreibt Fälle, Laufzeile (laeufe.jsonl) und einen Report.
 * Eingabe je Fall wie im Stundenlauf: Original neu gelesen (Mailtext + PDF-Anhänge), Kontext mit offenen Vorgängen
 * und Owner-Korrekturen, Kandidaten wie im Stundenlauf (Nummer, Gegenüber, Hybridsuche, 3–5 passende Korrekturen;
 * KI-first 17.12.2026). Pflichtfälle (PFLICHT in regression.ts) prüfen zusätzlich die Relevanz.
 * Das Gate (`regression-gate.test.ts`) verlangt einen Lauf je KI-Stand, bevor deploy.sh grün wird.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ladeStand } from '../src/modules/sekretariat/speicher.js';
import { originalAnsicht, pdfAnhaengeText } from '../src/modules/sekretariat/original.js';
import { anthropicClient, bewerteMitKi, ladeKorrekturen, korrekturZeilen, passendeKorrekturen, vorgangsListe } from '../src/modules/sekretariat/index.js';
import { SEK_MODELL, KI_TEXT_MAX, kostenUsd } from '../src/modules/sekretariat/ki.js';
import { kandidatenNachGegenueber } from '../src/modules/sekretariat/kandidaten.js';
import { sucheKandidaten, vorgangsInhalt, VektorSpeicher, vektorDatei } from '../src/modules/sekretariat/kandidatensuche.js';
import { einbetten } from '../src/modules/hans-dampf/einbettung.js';
import { kandidatenNachNummer } from '../src/modules/sekretariat/nummern.js';
import { ladeKontext } from '../src/modules/sekretariat/kontext.js';
import { ladeRegeln } from '../src/modules/mail-register/relevanz.js';
import { regelnMitEigenenAdressen } from '../src/modules/neuheiten/mail-lauf.js';
import { query, closePool } from '../src/shared/db/index.js';
import { vergleichsClient, vergleichsKosten, vergleichsModell } from '../src/modules/sekretariat/regression-cloud.js';
import { istLokal, lokalClient, lokalUrl, lokalModell, pruefeMac, MacNichtErreichbar, FREMDE_SCHRIFT, englischeEinsprengsel, type LokalAntwort } from '../src/modules/sekretariat/regression-lokal.js';
import {
  REGRESSION_ABLAGE, sollNachObjektwechsel, ladeFaelle, speichereFaelle, ausModelltest, faelleAusKorrekturen, faelleAusOwnerEntscheidungen, pflichtFaelle, nurOwnerFaelle, ORIGINAL_WEG, ladeEingabe, speichereEingabe, type FallEingabe, ladeErgebnisse, merkeErgebnis, gespeichert, fallInhalt, KOSTEN_JE_FALL_USD, imGateUmfang, hintergrundAuswahl, HINTERGRUND_JE_TAG, ladePruefkosten, merkePruefkosten, berlinDatum, summePruefkosten, pruefeAntwort, kiStand, haengeLauf, gate, ladeLaeufe,
  type Fall, type Herkunft,
} from '../src/modules/sekretariat/regression.js';

const arg = (n: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const env = (k: string) => process.env[k] ?? '';
const PERSONAL = path.join(os.homedir(), '.openclaw/workspace/artifacts/personal');
const Z = path.join(PERSONAL, 'sekretariat');
/* Deckel je Lauf nur gegen Endlosschleifen (Owner 22.12.2026 18:02); ein Gate-Lauf kostet ca. 7 $, ein Volllauf ca. 35 $. */
const MAX_USD = Number(arg('--max-usd') ?? 100);
const MODELL = arg('--modell') ?? SEK_MODELL;

async function nachziehen(s: any): Promise<Fall[]> {
  const faelle = ladeFaelle();
  const zeit = new Date().toISOString();
  if (arg('--modelltest')) {
    const neu = ausModelltest(JSON.parse(fs.readFileSync(arg('--modelltest')!, 'utf-8')), s, zeit).filter((f) => !faelle.some((x) => x.kennung === f.kennung));
    faelle.push(...neu);
    console.error(`61-Satz: ${neu.length} Fälle übernommen`);
  }
  /* Dashboard-Korrekturen (Owner) und Chat/cc-Korrekturen seit Beginn des Satzes. */
  const { rows } = await query<{ vorgang: string; zeit: Date; text: string | null }>(
    `SELECT vorgang, max(zeit) AS zeit, max(text) AS text FROM sek_ereignisse
      WHERE akteur LIKE 'dashboard:%' AND art IN ('bezug','korrektur','statuswechsel') AND zeit >= '2026-11-18' GROUP BY vorgang`);
  const korr: { vorgang: string; herkunft: Herkunft; zeit: string; text: string }[] =
    rows.map((r) => ({ vorgang: r.vorgang, herkunft: 'dashboard', zeit: new Date(r.zeit).toISOString(), text: r.text ?? '' }));
  for (const k of ladeKorrekturen(Z) as any[]) {
    const v = k?.aenderung?.vorgang;
    if (v && (k.aenderung.objekt !== undefined || k.aenderung.element || k.aenderung.kurz || k.aenderung.titel || k.art === 'zuordnung')) {
      korr.push({ vorgang: v, herkunft: k.quelle === 'owner' ? 'chat' : 'cc', zeit: k.zeit ?? zeit, text: k.befund ?? '' });
    }
  }
  const vorhanden = new Set(faelle.map((f) => f.kennung));
  /* Owner-Knöpfe „Nicht zugeordnet“ (17.12.2026): Fehlerbilder mit dem Soll des Owners, vor den Vorgangsfällen. */
  const ausKnoepfen = faelleAusOwnerEntscheidungen(ladeKorrekturen(Z) as any, s as any, vorhanden);
  const neu = [...ausKnoepfen, ...faelleAusKorrekturen(korr, s, vorhanden)];
  faelle.push(...neu);
  /* Pflichtfälle (17.12.2026): ersetzen einen gleichnamigen Fall, damit die Soll-Relevanz gilt. */
  const pflicht = pflichtFaelle(s as any, zeit);
  for (const p of pflicht) {
    const i = faelle.findIndex((f) => f.kennung === p.kennung);
    if (i >= 0) faelle[i] = { ...faelle[i], soll: { ...faelle[i].soll, relevant: p.soll.relevant }, herkunft: faelle[i].herkunft };
    else faelle.push(p);
  }
  /* Soll-Objekt nach späterer Owner-Objektentscheidung (25.12.2026). */
  const { rows: ow } = await query<{ vorgang: string; zeit: Date; text: string }>(
    `SELECT vorgang, zeit, text FROM sek_ereignisse WHERE (akteur = 'owner' OR akteur LIKE 'dashboard:%') AND text ~ '^Objekt \\S+ → \\S+ \\(Owner-Zuordnung\\)'`);
  const wechsel = ow.map((r) => { const m = r.text.match(/^Objekt (\S+) → (\S+) \(Owner-Zuordnung\)/)!; return { vorgang: r.vorgang, von: m[1], nach: m[2], zeit: new Date(r.zeit).toISOString() }; });
  const nachObjekt = sollNachObjektwechsel(faelle, wechsel);
  if (nachObjekt.geaendert.length) console.error(`Soll-Objekt nach Owner-Objektwechsel: ${nachObjekt.geaendert.join('; ')}`);
  faelle.splice(0, faelle.length, ...nachObjekt.faelle);
  const owner = nurOwnerFaelle(faelle, s.elemente);
  if (owner.length < faelle.length) console.error(`cc-eigene Entscheidungen entfernt: ${faelle.length - owner.length}`);
  speichereFaelle(owner);
  console.error(`Fälle: ${owner.length} (neu aus Korrekturen: ${neu.filter((f) => owner.includes(f)).length})`);
  return owner;
}

/* Testadapter „lokal“ (Auftrag ki-mac-regression-lokal, 22.12.2026): `--modell lokal:<name>[+denken]` misst gegen den KI-Mac.
   Strikt nacheinander, kein Cloud-Ausweichen, kein Gate-Eintrag, keine Prüfkosten; Messwerte je Fall in lokal-messung.jsonl. */
const LOKAL = istLokal(MODELL);
/* Die Messvariante `--variante folgepost` (23.12.2026) ist seit 24.12.2026 Grundsatz 6 im produktiven Prompt und entfällt;
   die gemessenen Kennungen `<modell>~folgepost` bleiben im Ergebnisspeicher. */
const KENNUNG = MODELL;
const VERGLEICH = !LOKAL && MODELL !== SEK_MODELL && (MODELL.includes('@') || vergleichsKosten(MODELL, 0, 0) !== null);
const NUR_MESSEN = process.argv.includes('--nur-messen');
/* `--nur-messen --prompt-ablage <dir>` (Auftrag ki-mac-fehleranalyse-hebel, 23.12.2026): den vollständigen Prompt je Fall
   als <kennung>.txt ablegen, ohne Modellaufruf — Grundlage der Fehleranalyse (stand der richtige Vorgang im Prompt?). */
const PROMPT_ABLAGE = NUR_MESSEN ? arg('--prompt-ablage') : undefined;
const LOKAL_URL = LOKAL ? lokalUrl(arg('--lokal-url'), path.join(import.meta.dir, '..')) : '';

async function main() {
  if (LOKAL && !NUR_MESSEN) {
    try { console.error(`KI-Mac ${LOKAL_URL}: Ollama ${await pruefeMac(LOKAL_URL)}`); } catch (x: any) {
      console.error(String(x?.message ?? x)); console.log(JSON.stringify({ abbruch: String(x?.message ?? x), modell: MODELL }));
      process.exitCode = 5; return;
    }
  }
  const s = await ladeStand(Z);
  const alleFaelle = await nachziehen(s);
  if (process.argv.includes('--nachziehen')) return;
  /* Gate-Umfang (Owner 22.12.2026 18:08): nur Pflichtfälle; voll mit --voll oder bei anderem Modell.
     `--hintergrund` (Timer regression-hintergrund, täglich): 25 übrige Fälle ohne Ergebnis für den KI-Stand; zählt nicht
     fürs Gate, hält kein Ausrollen auf, Report nur bei Abweichungen. */
  const hintergrund = process.argv.includes('--hintergrund');
  /* `--zusatz <datei>` (25.12.2026): zu den Pflichtfällen gezielt weitere Fälle (JSON-Liste oder -Objekt mit Kennungen),
     etwa frühere Fehlfälle und die S-Liste. Zählt wie jeder Lauf; der Gate-Lauf danach ohne Zusatz bleibt maßgeblich. */
  const zusatzDatei = arg('--zusatz');
  const zusatzRoh = zusatzDatei ? JSON.parse(fs.readFileSync(zusatzDatei, 'utf-8')) : [];
  const zusatz = new Set<string>(Array.isArray(zusatzRoh) ? zusatzRoh : Object.keys(zusatzRoh));
  const voll = !hintergrund && (process.argv.includes('--voll') || KENNUNG !== SEK_MODELL);
  const stand = kiStand(path.join(import.meta.dir, '../src/modules/sekretariat'));
  const speicher = process.argv.includes('--alle-neu') ? new Map() : ladeErgebnisse(stand, KENNUNG);
  const faelle = hintergrund ? hintergrundAuswahl(alleFaelle, speicher, Number(arg('--anzahl') ?? HINTERGRUND_JE_TAG))
    : voll ? alleFaelle : alleFaelle.filter((f) => imGateUmfang(f) || zusatz.has(f.kennung));
  const AUFTRAG = arg('--auftrag');
  if (hintergrund && !faelle.length) { console.error(`Hintergrund: alle übrigen Fälle für KI-Stand ${stand} geprüft`); return; }

  const regeln = regelnMitEigenenAdressen(ladeRegeln(path.join(PERSONAL, 'mail-register/relevanz.json')).regeln, env);
  const basis = await ladeKontext((q: string, p: any) => query(q, p as any[]), regeln, []);
  const { vorgaenge: _v, ...ohne } = basis as any;
  ohne.vorgaben = [...ohne.vorgaben, ...korrekturZeilen(ladeKorrekturen(Z))];
  const kontext = { ...ohne, vorgaenge: vorgangsListe(s, new Date()) };
  let antworten: LokalAntwort[] = [];
  const groessen: { kennung: string; system: number; nutzer: number }[] = [];
  let aktuell = '';
  const kiRoh = NUR_MESSEN
    ? (async (sys: string | string[], nutzer: string) => {
      const sysText = Array.isArray(sys) ? sys.join('\n\n') : sys;
      groessen.push({ kennung: aktuell, system: sysText.length, nutzer: nutzer.length });
      if (PROMPT_ABLAGE) { fs.mkdirSync(PROMPT_ABLAGE, { recursive: true }); fs.writeFileSync(path.join(PROMPT_ABLAGE, `${aktuell}.txt`), `${sysText}\n\n=====NUTZER=====\n\n${nutzer}`); }
      throw new Error('nur messen'); }) as any
    : LOKAL ? lokalClient(LOKAL_URL, MODELL, (a) => antworten.push(a), undefined, undefined, { ctx: arg('--lokal-ctx') ? Number(arg('--lokal-ctx')) : undefined })
      /* Modellvergleich mit Aufwand (`<modell>@<aufwand>`) oder Modell ohne Preis in ki.ts (ki-mac-fehleranalyse-hebel). */
      : VERGLEICH ? vergleichsClient(env('ANTHROPIC_API_KEY'), MODELL, 8000) : anthropicClient(env('ANTHROPIC_API_KEY'), MODELL, 8000);
  const ki = kiRoh;
  let macAusfaelle = 0, macAbbruch = '';
  const messung = (z: Record<string, unknown>) => { if (LOKAL && !NUR_MESSEN) fs.appendFileSync(path.join(REGRESSION_ABLAGE, 'lokal-messung.jsonl'), `${JSON.stringify({ zeit: new Date().toISOString(), modell: KENNUNG, stand, ...z })}\n`); };
  const korrekturen = ladeKorrekturen(Z);
  /* `--ohne-eigenes` (nur mit --prompt-ablage): Kandidaten so suchen, als wäre die Mail noch keinem Vorgang zugeordnet —
     wie beim ersten Eintreffen im Stundenlauf. Vektorcache dann als Kopie in der Prompt-Ablage (Betriebsdatei bleibt). */
  const OHNE_EIGENES = !!PROMPT_ABLAGE && process.argv.includes('--ohne-eigenes');
  const vektorPfad = OHNE_EIGENES ? path.join(PROMPT_ABLAGE!, 'vektoren-kopie.json') : vektorDatei(Z);
  if (OHNE_EIGENES && !fs.existsSync(vektorPfad) && fs.existsSync(vektorDatei(Z))) { fs.mkdirSync(PROMPT_ABLAGE!, { recursive: true }); fs.copyFileSync(vektorDatei(Z), vektorPfad); }
  const vektorSpeicher = new VektorSpeicher(vektorPfad);
  const objekte = ((basis as any).objekte ?? []).map((o: any) => o.kuerzel);

  let kosten = 0, objektOk = 0, vorgangOk = 0, bewertet = 0, fehler = 0, relevanzFaelle = 0, relevanzOk = 0;
  let gespeicherteEingaben = 0; // Fälle, deren Original weg ist, geprüft mit gespeicherter Eingabe (25.12.2026)
  const entfallen: string[] = [];   // Pflichtfälle, deren Mail nicht mehr im Postfach liegt
  /* Prüfkosten (Owner 22.12.2026 16:12): Ergebnisse desselben KI-Stands weiterverwenden, nur der Rest geht an die KI.
     `--alle-neu` erzwingt einen Volllauf (Modellwechsel, ausdrücklicher Auftrag). */
  let wiederverwendet = 0;
  const offen = faelle.filter((f) => !gespeichert(speicher, f)).length;
  const geschaetztUsd = Math.round(offen * KOSTEN_JE_FALL_USD * 100) / 100;
  console.error(`Prüfkosten geschätzt: ${offen} Fälle neu × ${KOSTEN_JE_FALL_USD} $ ≈ ${geschaetztUsd} $ (${faelle.length - offen} aus dem Ergebnisspeicher)`);
  const abweichungen: string[] = [];
  let n = 0;
  const vNach = new Map<string, any>(s.vorgaenge.map((v: any) => [v.kennung, v]));
  const zielVon = (k: string) => { const seen = new Set<string>(); let z = k; while (vNach.get(z)?.zusammengefuehrtIn && !seen.has(z)) { seen.add(z); z = vNach.get(z).zusammengefuehrtIn; } return z; };
  async function eine(f: Fall) {
    const st = s.elemente[f.kennung];
    const auswerten = (a0: { objekt: string | null; bestehend: string | null; relevant?: boolean }) => {
      /* Ein inzwischen zusammengeführter Vorgang zählt als sein Ziel (Zwillingsbereinigung 25.12.2026). */
      const a = { ...a0, bestehend: a0.bestehend ? zielVon(a0.bestehend) : a0.bestehend };
      const p = pruefeAntwort(f, a);
      if (p.relevanzOk !== null) {
        relevanzFaelle++;
        if (p.relevanzOk) relevanzOk++;
        else abweichungen.push(`${f.kennung} (Pflicht: ${f.korrektur ?? ''}): relevant=${a.relevant} statt ${f.soll.relevant}`);
      }
      if (f.soll.relevant === false) return;
      bewertet++;
      if (p.objektOk) objektOk++;
      if (p.vorgangOk) vorgangOk++;
      if (!p.objektOk || !p.vorgangOk) abweichungen.push(`${f.kennung} (${f.herkunft}): ${!p.objektOk ? `Objekt ${a.objekt ?? '–'} statt ${f.soll.objekt ?? '–'}` : ''}${!p.objektOk && !p.vorgangOk ? ', ' : ''}${!p.vorgangOk ? `Vorgang ${a.bestehend ?? 'neu'} statt ${f.soll.vorgang || 'neu'}` : ''}`);
    };
    const alt = gespeichert(speicher, f);
    if (alt) { wiederverwendet++; auswerten(alt); return; }
    const nicht = (g: string) => { fehler++; if (typeof f.soll.relevant === 'boolean' && ORIGINAL_WEG.test(g)) entfallen.push(f.kennung);
      console.error(`nicht prüfbar ${f.kennung}${typeof f.soll.relevant === 'boolean' ? ' (Pflicht)' : ''}: ${g}`); };
    if (!st || st.typ !== 'mail') { nicht(!st ? 'Element fehlt' : 'kein Mail-Fall'); return; }
    /* Eingabe wie im Stundenlauf seit KI-first: voller Text bis KI_TEXT_MAX (bis 17.12.2026: 3.000 Zeichen). Seit 25.12.2026
       wird sie je Fall gespeichert; ist das Original weg, prüft der Lauf mit der gespeicherten Eingabe (Teil 3). */
    let ein: FallEingabe | null = null;
    try {
      const ans = await originalAnsicht(st as any);
      const pdf = ans.anhaenge.some((a: any) => /\.pdf$/i.test(a.name)) ? await pdfAnhaengeText(st as any, { maxDateien: 20, seiten: 40 }).catch(() => '') : '';
      ein = { kennung: st.kennung, titel: ans.titel ?? st.titel, von: ans.von ?? st.von ?? null, datum: st.datum ?? null, text: `${String(ans.text ?? '')}${pdf ? `\n\n${pdf}` : ''}`.slice(0, KI_TEXT_MAX),
        anhaenge: ans.anhaenge.map((a: any) => a.name), gelesen: new Date().toISOString(), herkunft: 'original' };
      speichereEingabe(ein);
    } catch (x: any) {
      ein = ladeEingabe(st.kennung);
      if (!ein) { nicht(`Original: ${String(x?.message ?? x).slice(0, 80)}`); return; }
      gespeicherteEingaben++;
    }
    const e: any = { typ: 'mail', kennung: st.kennung, quelle: st.quelle, datum: st.datum, titel: ein.titel, von: ein.von,
      text: ein.text, anhaenge: ein.anhaenge, messageId: st.messageId, threadIds: st.threadIds };
    try {
      /* Kandidaten wie im Stundenlauf (lauf.ts): Nummer, Gegenüber, Hybridsuche über alle Vorgänge, passende Korrekturen. */
      const vg: any[] = OHNE_EIGENES ? s.vorgaenge.map((x: any) => (x.elemente.includes(f.kennung) ? { ...x, elemente: x.elemente.filter((k: string) => k !== f.kennung) } : x)) : s.vorgaenge;
      const kNummer = kandidatenNachNummer(e, vg as any, s.elemente as any);
      const passend = kandidatenNachGegenueber(e, vg as any, s.elemente as any, objekte);
      const gesehen = new Set([...kNummer, ...passend].map((z) => z.split(' | ')[0].trim()));
      const hybrid = (await sucheKandidaten({ typ: e.typ, quelle: e.quelle, titel: e.titel, von: e.von, text: e.text }, vg as any, s.elemente as any,
        { vektor: async (t) => (await einbetten(t))?.vektoren ?? null, speicher: vektorSpeicher })).filter((k) => !gesehen.has(k.kennung)).map((k) => k.zeile);
      const beispiele = passendeKorrekturen(korrekturen, { titel: e.titel, text: e.text, von: e.von });
      antworten = []; aktuell = f.kennung;
      const vgK = new Map<string, any>(vg.map((x: any) => [x.kennung, x]));
      const a: any = await bewerteMitKi(e, kontext as any, ki, kNummer, [...passend, ...hybrid], beispiele,
        (k: string) => vorgangsInhalt(vgK.get(k), s.elemente as any, { kennung: e.kennung, titel: e.titel }));
      if (!LOKAL) kosten += (VERGLEICH ? vergleichsKosten(vergleichsModell(MODELL).modell, a.tokensEin, a.tokensAus, a.cacheLesen ?? 0, a.cacheSchreiben ?? 0) : null)
        ?? kostenUsd(a.tokensEin, a.tokensAus, a.cacheLesen ?? 0, a.cacheSchreiben ?? 0, MODELL);
      if (LOKAL) {
        const b: any = a.bewertung;
        const frei = b ? [b.begruendung, b.naechsterSchritt, b.kurzfassung, b.erwartet, b.vorgang?.titel].filter(Boolean).join(' ') : '';
        const p = b ? pruefeAntwort(f, { objekt: b.objekt ?? null, bestehend: b.vorgang?.bestehend ?? null, relevant: b.relevant }) : null;
        messung({ kennung: f.kennung, pflicht: typeof f.soll.relevant === 'boolean', korrektur: f.korrektur ?? null, ms: antworten.reduce((x, y) => x + y.ms, 0),
          aufrufe: a.aufrufe, jsonErster: !!b && a.aufrufe === 1, jsonOk: !!b, promptTokens: Math.max(0, ...antworten.map((y) => y.promptTokens)),
          ausgabeTokens: antworten.reduce((x, y) => x + y.ausgabeTokens, 0), doneReasons: antworten.map((y) => y.doneReason), versuche: antworten.map((y) => y.versuche),
          denkZeichen: antworten.reduce((x, y) => x + y.denkZeichen, 0), fremd: antworten.some((y) => FREMDE_SCHRIFT.test(y.text)), englisch: englischeEinsprengsel(frei),
          objektOk: p?.objektOk ?? false, vorgangOk: p?.vorgangOk ?? false, relevanzOk: p?.relevanzOk ?? null, sollRelevant: f.soll.relevant ?? null, relevant: b?.relevant ?? null,
          fehler: a.fehler ?? antworten.find((y) => y.fehler)?.fehler ?? null });
        macAusfaelle = 0;
      }
      if (!a.bewertung) { nicht('keine Bewertung'); return; }
      const antwort = { objekt: a.bewertung.objekt ?? null, bestehend: a.bewertung.vorgang?.bestehend ?? null, relevant: a.bewertung.relevant };
      merkeErgebnis({ stand, modell: KENNUNG, kennung: f.kennung, inhalt: fallInhalt(f), ...antwort, zeit: new Date().toISOString() });
      auswerten(antwort);
    } catch (x: any) {
      if (LOKAL) {
        messung({ kennung: f.kennung, pflicht: typeof f.soll.relevant === 'boolean', korrektur: f.korrektur ?? null, ms: antworten.reduce((s2, y) => s2 + y.ms, 0),
          jsonOk: false, jsonErster: false, objektOk: false, vorgangOk: false, relevanzOk: typeof f.soll.relevant === 'boolean' ? false : null,
          doneReasons: antworten.map((y) => y.doneReason), fehler: String(x?.message ?? x).slice(0, 200), macAusfall: x instanceof MacNichtErreichbar });
        if (x instanceof MacNichtErreichbar && ++macAusfaelle >= 3) macAbbruch = String(x.message);
      }
      nicht(`KI: ${String(x?.message ?? x).slice(0, 80)}`);
    }
  }
  /* Lokal: strikt nacheinander (der Mac hält nur ein Modell). */
  await Promise.all(Array.from({ length: LOKAL && !NUR_MESSEN ? 1 : 4 }, async () => {
    while (n < faelle.length) {
      if (kosten > MAX_USD) { console.error(`Kostendeckel ${MAX_USD} $ erreicht – Abbruch`); return; }
      if (macAbbruch) { console.error(`${macAbbruch} – Abbruch nach 3 Fällen in Folge`); return; }
      await eine(faelle[n++]);
    }
  }));
  const lauf = { zeit: new Date().toISOString(), stand, modell: KENNUNG, faelle: faelle.length, bewertet, objektOk, vorgangOk, kostenUsd: Math.round(kosten * 100) / 100, fehler, relevanzFaelle, relevanzOk,
    pflichtSoll: faelle.filter((f) => typeof f.soll.relevant === 'boolean').length - entfallen.length, pflichtEntfallen: entfallen.length, wiederverwendet, geschaetztUsd, umfang: (hintergrund ? 'hintergrund' : voll ? 'voll' : 'pflicht') as 'voll' | 'pflicht' | 'hintergrund', imUmfang: faelle.length };
  if (kosten > 0) merkePruefkosten({ zeit: lauf.zeit, datum: berlinDatum(), usd: lauf.kostenUsd, art: hintergrund ? 'hintergrund' : 'regression', auftrag: AUFTRAG });
  if (NUR_MESSEN) {
    if (!PROMPT_ABLAGE) fs.writeFileSync(path.join(REGRESSION_ABLAGE, 'lokal-promptgroessen.json'), JSON.stringify(groessen));
    const z = groessen.map((g2) => g2.system + g2.nutzer).sort((x, y) => x - y);
    console.log(JSON.stringify({ nurMessen: true, faelle: groessen.length, medianZeichen: z[Math.floor(z.length / 2)] ?? 0, maxZeichen: z.at(-1) ?? 0 }));
    return;
  }
  if (LOKAL) {
    /* Lokal: eigene Laufzeile, nie laeufe.jsonl (Gate), nie Prüfkosten. */
    fs.appendFileSync(path.join(REGRESSION_ABLAGE, 'lokal-laeufe.jsonl'), `${JSON.stringify({ ...lauf, vollstaendig: n >= faelle.length && !macAbbruch, macAbbruch: macAbbruch || null, url: LOKAL_URL, denken: lokalModell(MODELL).denken, ctx: arg('--lokal-ctx') ? Number(arg('--lokal-ctx')) : null })}\n`);
    console.log(JSON.stringify({ ...lauf, macAbbruch: macAbbruch || null }));
    return;
  }
  /* Abgebrochener Lauf zählt nicht als Lauf für das Gate. */
  if (!hintergrund && n >= faelle.length && kosten <= MAX_USD) haengeLauf(lauf);
  const g = gate(ladeLaeufe(), stand, MODELL);
  const offenDanach = hintergrundAuswahl(alleFaelle, ladeErgebnisse(stand, KENNUNG), Number.MAX_SAFE_INTEGER).length;
  if (hintergrund) {
    console.error(`Hintergrund: ${faelle.length} Fälle, ${abweichungen.length} Abweichungen, ${lauf.kostenUsd} $, noch offen ${offenDanach}`);
    if (!abweichungen.length) { console.log(JSON.stringify({ ...lauf, offenDanach })); return; }
  }
  const name = `report-sekretariat-regression-${KENNUNG === SEK_MODELL ? '' : 'vergleich-'}${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '').replace(/^(\d{8})(\d{4})$/, '$1-$2')}.md`;
  /* `--ablage`: Report nur in die Regressionsablage (z. B. Modellvergleich innerhalb eines Auftrags, der selbst berichtet). */
  const ziel = process.argv.includes('--ablage') ? REGRESSION_ABLAGE : path.join(os.homedir(), 'bikosoc-spec');
  fs.writeFileSync(path.join(ziel, name), [
    '---', hintergrund ? `titel: Hintergrundprüfung: ${abweichungen.length} Abweichungen` : `titel: Sekretariat-Regressionslauf ${g.ok ? 'bestanden' : 'NICHT bestanden'}`,
    `status: ${hintergrund ? 'hinweis' : g.ok ? 'ok' : 'fehler'}`,
    hintergrund ? `aufgabe: Hintergrundprüfung übriger Regressionsfälle (${faelle.length} heute, noch ${offenDanach} offen), zählt nicht fürs Gate`
      : 'aufgabe: Regressionslauf über die Pflichtfälle aus Owner-Entscheidungen (Punkt 7)',
    `ergebnis: [ "Objekt ${objektOk}/${bewertet}, Vorgang ${vorgangOk}/${bewertet}, Pflicht-Relevanz ${relevanzOk}/${relevanzFaelle}", "${faelle.length}/${alleFaelle.length} Fälle (${hintergrund ? 'Hintergrund' : voll ? 'voll' : 'nur Pflichtfälle'}, ${wiederverwendet} aus dem Ergebnisspeicher), ${fehler} nicht prüfbar, ${lauf.kostenUsd} $ (geschätzt ${geschaetztUsd} $)", "KI-Stand ${stand}, Modell ${KENNUNG}" ]`,
    'aktion: keine', `tests: ${g.ok ? 'ok' : 'fehler'}`, 'rote_zone: nein', 'dauer_min: 6', '---',
    '# Sekretariat-Regressionslauf', '', `AUTO · Fälle in \`${REGRESSION_ABLAGE}\``, '', `Gate: ${g.grund}`, '',
    '## Abweichungen', '', ...(abweichungen.length ? abweichungen.map((x) => `- ${x}`) : ['- keine']), '',
    `Prüfkosten: dieser Lauf ${lauf.kostenUsd} $ (geschätzt ${geschaetztUsd} $), heute gesamt ${summePruefkosten(ladePruefkosten(), (k) => k.datum === berlinDatum())} $${AUFTRAG ? `, Auftrag ${AUFTRAG}: ${summePruefkosten(ladePruefkosten(), (k) => k.auftrag === AUFTRAG)} $` : ''}`, '',
    ...(gespeicherteEingaben ? [`Mit gespeicherter Eingabe geprüft (Original nicht mehr im Postfach): ${gespeicherteEingaben}`, ''] : []),
    ...(entfallen.length ? ['## Pflichtfälle entfallen (Mail nicht mehr im Postfach)', '', ...entfallen.map((x) => `- ${x}`), ''] : []),
    'Push: entfällt (kein Code)', 'Rote Zone berührt: nein', 'Rückweg: entfällt (nur lesend; Laufzeile in laeufe.jsonl)', '',
  ].join('\n'));
  console.log(JSON.stringify({ ...lauf, gate: g }));
}

try { await main(); } finally { await closePool(); }
