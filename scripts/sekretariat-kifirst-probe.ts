#!/usr/bin/env bun
/**
 * sekretariat-kifirst-probe — Schattenprüfung vor dem Umschalten auf KI-first (Owner-Freigabe 17.12.2026 15:43,
 * „PRÜFEN VOR UMSCHALTEN“): den Bestand der letzten 90 Tage mit der neuen Logik bewerten, OHNE Schreibwirkung.
 *
 *   bun run scripts/sekretariat-kifirst-probe.ts [--tage 90] [--scheiben 8] [--max n] [--max-usd 150]
 *
 * Was geprüft wird: jede still abgelegte Post ohne Vorgang (früher Vorfilter Newsletter/Paket/System/Social/Spam/
 * Dateityp/Eltern/Absender-eigene-Mail oder KI „unwichtig“). Diese Post bewertet die neue Logik erneut — Original neu
 * gelesen (Mailtext + PDF-Anhänge), Netz auf vollem Inhalt, Kandidatensuche, KI. Nicht geprüft: Gesundheit (bleibt
 * lokal), eigene Ablagen/Artefakte, technische Ausschlüsse (System/temporär, cc-Ablage, Foto, Kopie).
 *
 * Schreibschutz: Die Akte wird nur gelesen (sek_vorgaenge/sek_elemente). Der Lauf arbeitet im Probemodus
 * (`probe: true`: kein sichere, kein Vermerk, keine Laufdateien) auf einer Kopie im Scratch-Verzeichnis
 * (SEKRETARIAT_SPEICHER=json). Ausgabe: JSON-Ergebnis und Liste neu sichtbarer Post im Scratch-Verzeichnis.
 */
process.env.SEKRETARIAT_SPEICHER = 'json';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { query, closePool } from '../src/shared/db/index.js';
import { verarbeite, anthropicClient, ladeKontext, ladeKorrekturen, korrekturZeilen, type Element } from '../src/modules/sekretariat/index.js';
import { originalAnsicht, originalDatei, pdfAnhaengeText, pdfText, merkeImapOrt } from '../src/modules/sekretariat/original.js';
import { anthropicBildLeser, bildAbschrift, bildDateiText } from '../src/modules/sekretariat/belegdaten.js';
import { VektorSpeicher, vektorDatei } from '../src/modules/sekretariat/kandidatensuche.js';
import { einbetten } from '../src/modules/hans-dampf/einbettung.js';
import { ladeRegeln } from '../src/modules/mail-register/relevanz.js';
import { STANDARD_DOK_REGELN, TEXT_ENDUNGEN, BILD_ENDUNGEN, textDateiInhalt, endung } from '../src/modules/doc-register/relevanz.js';
import { regelnMitEigenenAdressen } from '../src/modules/neuheiten/mail-lauf.js';
import { gesundheitBefund, pruefeModellEingabe } from '../src/modules/sekretariat/element.js';
import { SEK_MODELL } from '../src/modules/sekretariat/ki.js';

const arg = (n: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const env = (k: string) => process.env[k] ?? '';
const TAGE = Number(arg('--tage') ?? 90);
const SCHEIBEN = Number(arg('--scheiben') ?? 8);
const MAX = Number(arg('--max') ?? 1e9);
const MAX_USD = Number(arg('--max-usd') ?? 150);
/* --nur <Datei>: nur diese Kennungen bewerten (eine je Zeile), z. B. die Fälle, deren KI-Aufruf im ersten Lauf
   fehlschlug (Guthabenausfall 17.12.2026). Die Grundakte bleibt wie im vollen Lauf ohne alle Prüffälle. */
const NUR = arg('--nur') ? new Set(fs.readFileSync(arg('--nur')!, 'utf-8').split(/\s+/).filter(Boolean)) : null;
const PERSONAL = path.join(os.homedir(), '.openclaw/workspace/artifacts/personal');
const SEK = path.join(PERSONAL, 'sekretariat');
const AUS = arg('--aus') ?? fs.mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), 'kifirst-probe-'));

/** Nicht erneut geprüft: lokal (Gesundheit) oder technisch bewiesen (eigene Ablage, Artefakt, Kopie, System, Foto). */
const NICHT_PRUEFEN = /^(Gesundheit|eigene Ablage|eigenes Artefakt|Kopie aus anderer Ablage|System\/temporär|eigener Kanal\/cc-Ablage|Foto)$/;

async function main() {
  const jetzt = new Date();
  const seit = new Date(jetzt.getTime() - TAGE * 86_400_000).toISOString();
  const vr = (await query<{ daten: any }>('SELECT daten FROM sek_vorgaenge')).rows.map((r) => r.daten);
  const er = (await query<{ daten: any; vorgang: string | null }>('SELECT daten, vorgang FROM sek_elemente')).rows;
  const elemente: Record<string, any> = {};
  for (const r of er) elemente[r.daten.kennung] = { ...r.daten, vorgang: r.vorgang ?? r.daten.vorgang ?? null };

  const kandidaten = Object.values(elemente).filter((e: any) => (e.datum ?? '') >= seit && e.status === 'abgelegt' && !e.vorgang
    && !NICHT_PRUEFEN.test(e.vorfilter ?? '') && !/^Eigene Ablage|^Eigenes Artefakt/i.test(String(e.begruendung ?? '')))
    .sort((a: any, b: any) => a.datum.localeCompare(b.datum)).slice(0, MAX);
  const altGrund = (e: any) => (e.vorfilter ? `Vorfilter ${e.vorfilter}` : 'KI unwichtig');
  console.error(`Probe: ${kandidaten.length} still abgelegte Eingänge seit ${seit.slice(0, 10)} (Ausgabe ${AUS})`);

  /* Kopie der Akte ohne die zu prüfenden Elemente (sonst gelten sie als bekannt). */
  const basis = { ...elemente };
  for (const e of kandidaten) delete basis[e.kennung];
  if (NUR) {
    const vorher = kandidaten.length;
    kandidaten.splice(0, kandidaten.length, ...kandidaten.filter((e: any) => NUR.has(e.kennung)));
    console.error(`--nur: ${kandidaten.length} von ${vorher} Prüffällen (Liste: ${NUR.size})`);
  }
  fs.writeFileSync(path.join(AUS, 'elemente.json'), JSON.stringify(basis));
  fs.writeFileSync(path.join(AUS, 'vorgaenge.json'), JSON.stringify({ vorgaenge: vr }));

  const regeln = regelnMitEigenenAdressen(ladeRegeln(path.join(PERSONAL, 'mail-register/relevanz.json')).regeln, env);
  const kontext = await ladeKontext((q: string, p: any) => query(q, p as any[]), regeln, []);
  const { vorgaenge: _v, ...ohne } = kontext as any;
  ohne.vorgaben = [...ohne.vorgaben, ...korrekturZeilen(ladeKorrekturen(SEK))];

  /* KI-Client mit Zählung; die gemeinsame Gesundheitssperre sitzt im Client. Gesperrte Aufrufe werden gezählt. */
  const roh = anthropicClient(env('ANTHROPIC_API_KEY'));
  let sperre = 0, aufrufe = 0, gesundheitDurch = 0;
  const ki = async (s: any, n: string) => {
    try { pruefeModellEingabe(n); } catch (x) { sperre++; throw x; }
    aufrufe++;
    return roh(s, n);
  };
  const bildText = bildAbschrift(anthropicBildLeser(env('ANTHROPIC_API_KEY')));
  /* Bilder wie im Stundenlauf (KI-first 17.12.2026); Deckel hier hoch, die Probe liest 90 Tage auf einmal. */
  const bildDatei = bildDateiText(anthropicBildLeser(env('ANTHROPIC_API_KEY')), undefined, 2000);
  const vektorSpeicher = new VektorSpeicher(vektorDatei(SEK));

  /* Element aus der Akte + Original neu gelesen. Lesefehler → `lesefehler` (wird Prüfposition, gezählt). */
  async function element(st: any): Promise<Element> {
    const e: any = { typ: st.typ, kennung: st.kennung, quelle: st.quelle, datum: st.datum, titel: st.titel, von: st.von, vonName: st.vonName,
      messageId: st.messageId, threadIds: st.threadIds ?? [], ordner: st.ordner, kopf: {}, anhaenge: st.anhaenge ?? [], pfad: st.pfad, text: '' };
    if (gesundheitBefund(e)) { gesundheitDurch++; return e; }   // darf nicht vorkommen (Vorfilter greift im Lauf)
    try {
      if (st.typ === 'mail') {
        const a = await originalAnsicht(st);
        e.text = a.text ?? ''; e.anhaenge = a.anhaenge.map((x) => x.name);
      } else {
        const d = await originalDatei(st);
        e.text = /\.pdf$/i.test(d.name) ? pdfText(d.inhalt, 6) : TEXT_ENDUNGEN.test(endung(d.name)) ? textDateiInhalt(d.inhalt) : '';
        if (BILD_ENDUNGEN.test(endung(d.name)) && !gesundheitBefund({ typ: 'dokument', titel: d.name, pfad: st.pfad ?? st.von ?? '' } as any)) {
          const bt = await bildDatei(Buffer.from(d.inhalt)).catch(() => '');
          if (bt) e.text = `(Bildinhalt)\n${bt}`;
        }
      }
    } catch (x: any) { e.lesefehler = `Original nicht lesbar: ${String(x?.message ?? x).slice(0, 80)}`; }
    return e;
  }

  /* Erst lesen, dann bewerten (17.12.2026): acht gleichzeitige Postfachzugriffe überlasteten Yahoo („SERVERBUG“) und
     störten den Stundenlauf. Gelesen wird mit höchstens drei Zugriffen zugleich. */
  /* Yahoo-Ortsverzeichnis (17.12.2026): eine Verbindung, je Ordner einmal die Umschläge des Zeitraums lesen und
     Message-ID → Ordner vormerken. Ohne das sucht der Leser je Mail bis zu 38 Ordner ab (Stunden statt Minuten). */
  {
    const { ImapFlow } = await import('imapflow');
    const c = new ImapFlow({ host: process.env.YAHOO_IMAP_HOST || 'imap.mail.yahoo.com', port: Number(process.env.YAHOO_IMAP_PORT || 993), secure: true,
      auth: { user: process.env.YAHOO_USER!, pass: process.env.YAHOO_APP_PASSWORD! }, logger: false, socketTimeout: 120_000 });
    const norm = (x: string) => x.trim().replace(/^<|>$/g, '').toLowerCase();
    const gesucht = new Map(kandidaten.filter((k: any) => k.quelle === 'yahoo' && k.messageId).map((k: any) => [norm(String(k.messageId)), k.kennung]));
    let vorgemerkt = 0;
    try {
      await c.connect();
      const ordner = (await c.list()).filter((o) => !o.flags?.has('\\Noselect')).map((o) => o.path);
      for (const pfad of ordner) {
        for (let versuch = 0; versuch < 3; versuch++) {
          try {
            const sperre = await c.getMailboxLock(pfad, { readOnly: true });
            try {
              const uids = await c.search({ since: new Date(Date.parse(seit) - 2 * 86_400_000) }, { uid: true });
              if (uids && uids.length) {
                for (const m of await c.fetchAll(uids, { uid: true, envelope: true }, { uid: true })) {
                  const k = gesucht.get(norm(String(m.envelope?.messageId ?? '')));
                  if (k) { merkeImapOrt(k, pfad, String(m.uid)); vorgemerkt++; gesucht.delete(norm(String(m.envelope?.messageId ?? ''))); }
                }
              }
            } finally { sperre.release(); }
            break;
          } catch { await new Promise((r) => setTimeout(r, 2000 * (versuch + 1))); }
        }
      }
    } catch (x: any) { console.error(`Yahoo-Ortsverzeichnis: ${String(x?.message ?? x).slice(0, 80)}`); }
    finally { await c.logout().catch(() => {}); }
    console.error(`Yahoo-Ortsverzeichnis: ${vorgemerkt} vorgemerkt, ${gesucht.size} ohne Ort (werden wie bisher gesucht)`);
  }
  const gelesen: Element[] = new Array(kandidaten.length);
  let fertig = 0;
  /* Yahoo getrennt mit höchstens zwei Zugriffen und Pause in Minute 0–6 jeder Stunde (Stundenlauf :01, bis 22.12.2026 :07 mit Pause 4–12), übrige Quellen mit drei. */
  const stundenlaufFenster = () => { const m = new Date().getUTCMinutes(); return m <= 6; };
  const warteschlange = async (idx: number[], breite: number, yahoo: boolean) => {
    let k = 0;
    await Promise.all(Array.from({ length: breite }, async () => {
      while (k < idx.length) {
        if (yahoo) while (stundenlaufFenster()) await new Promise((r) => setTimeout(r, 30_000));
        const i = idx[k++];
        gelesen[i] = await element(kandidaten[i]);
        if (++fertig % 100 === 0) console.error(`gelesen: ${fertig}/${kandidaten.length}`);
      }
    }));
  };
  const alle = kandidaten.map((_, i) => i);
  await Promise.all([
    warteschlange(alle.filter((i) => kandidaten[i].quelle === 'yahoo'), 2, true),
    warteschlange(alle.filter((i) => kandidaten[i].quelle !== 'yahoo'), 3, false),
  ]);
  const scheiben: Element[][] = Array.from({ length: SCHEIBEN }, () => []);
  gelesen.forEach((e, i) => scheiben[Math.floor((i * SCHEIBEN) / gelesen.length)].push(e));
  let kosten = 0;
  const ergebnisse: any[] = [];
  const geweckt: any[] = [];
  await Promise.all(scheiben.map(async (teil, nr) => {
    if (!teil.length) return;
    const els: Element[] = teil;
    console.error(`Scheibe ${nr + 1}: ${els.length} gelesen, Bewertung startet`);
    const r = await verarbeite(els, { zustand: AUS, regeln, dokRegeln: STANDARD_DOK_REGELN, ki: ki as any, kontext: ohne, deckelProStunde: null,
      jetzt, probe: true, log: () => {}, kostenDeckelUsd: MAX_USD / SCHEIBEN,
      anhangLesen: (e: Element) => pdfAnhaengeText(e as any, { bildText, bildDatei, maxDateien: 20, seiten: 40 }),
      korrekturen: ladeKorrekturen(SEK), vektor: async (t: string[]) => (await einbetten(t))?.vektoren ?? null, vektorSpeicher } as any);
    kosten += r.kostenUsd;
    const basisV = new Map(vr.map((v: any) => [v.kennung, v]));
    for (const st of r.elemente) {
      if (!st) continue;
      const alt = elemente[st.kennung];
      const v = st.vorgang ? r.vorgaenge.find((x) => x.kennung === st.vorgang) : null;
      ergebnisse.push({ kennung: st.kennung, typ: st.typ, quelle: st.quelle, datum: st.datum, titel: st.titel, von: st.von, alt: altGrund(alt),
        neu: st.status === 'abgelegt' && !st.vorgang ? (st.vorfilter === 'Gesundheit' ? 'gesundheit' : 'still')
          : st.status === 'netz' ? 'pruefposition' : st.vorgang ? (basisV.has(st.vorgang) ? 'bestehend' : 'neuer-vorgang') : st.status,
        vorgang: st.vorgang ?? null, vorgangTitel: v?.titel ?? null, objekt: v?.objekt ?? null, grund: String(st.begruendung ?? '').slice(0, 300),
        lesefehler: /nicht vollständig gelesen: Original nicht lesbar/.test(String(st.begruendung ?? '')),
        unvollstaendig: /nicht vollständig gelesen/.test(String(st.begruendung ?? '')) });
    }
    for (const v of r.vorgaenge) {
      const a: any = basisV.get(v.kennung);
      if (a && ['wartet', 'ruhend'].includes(a.status) && v.status === 'offen') geweckt.push({ kennung: v.kennung, kurz: v.kurz, alt: a.status });
    }
    console.error(`Scheibe ${nr + 1}: fertig (${r.kostenUsd.toFixed(2)} $)`);
  }));

  const zaehle = (k: string) => ergebnisse.filter((x) => x.neu === k).length;
  const neueVorgaenge = new Map<string, any[]>();
  for (const x of ergebnisse.filter((y) => y.neu === 'neuer-vorgang')) neueVorgaenge.set(x.vorgang, [...(neueVorgaenge.get(x.vorgang) ?? []), x]);
  const zusammen = {
    zeit: jetzt.toISOString(), tage: TAGE, modell: SEK_MODELL, geprueft: ergebnisse.length, kostenUsd: Math.round(kosten * 100) / 100,
    still: zaehle('still'), pruefposition: zaehle('pruefposition'), bestehend: zaehle('bestehend'), neuerVorgang: zaehle('neuer-vorgang'),
    neueVorgaenge: neueVorgaenge.size, gesundheitLokal: zaehle('gesundheit'), lesefehler: ergebnisse.filter((x) => x.lesefehler).length,
    unvollstaendig: ergebnisse.filter((x) => x.unvollstaendig).length,
    kiAufrufe: aufrufe, sperreGegriffen: sperre, gesundheitAnModell: gesundheitDurch, geweckt: geweckt.length,
    nachAlt: Object.fromEntries([...new Set(ergebnisse.map((x) => x.alt))].map((a) => [a, {
      n: ergebnisse.filter((x) => x.alt === a).length,
      sichtbar: ergebnisse.filter((x) => x.alt === a && x.neu !== 'still' && x.neu !== 'gesundheit').length }])),
  };
  fs.writeFileSync(path.join(AUS, 'ergebnis.json'), JSON.stringify({ zusammen, ergebnisse, geweckt }, null, 1));
  console.log(JSON.stringify({ aus: AUS, ...zusammen }));
}

try { await main(); } finally { await closePool(); }
