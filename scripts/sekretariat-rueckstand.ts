#!/usr/bin/env bun
/**
 * sekretariat-rueckstand — Rückstand „🔎 zu prüfen“ von der KI abarbeiten (Owner-Freigabe 19.12.2026 06:54:
 * „Freigegeben, bauen – Rückstand „zu prüfen“ von der KI abarbeiten, mir nur echt offene Fälle zeigen“).
 * Logik und Sicherheitsnetz: src/modules/sekretariat/rueckstand.ts.
 *
 *   bun run scripts/sekretariat-rueckstand.ts lesen     [--max n]           Originale lesen (Mail, Anhänge, Bilder) → gelesen.json
 *   bun run scripts/sekretariat-rueckstand.ts kontext                       Akte, Umsätze, Gesendet, Kontakte → anfragen.json
 *     (vorher: bun run scripts/neuheiten-stunde.ts --kontakte-rueckschau --gesendet-export <arbeitsordner>/gesendet.json)
 *   bun run scripts/sekretariat-rueckstand.ts messen    [--n 40]            Modelle auf einer Stichprobe vergleichen → messung.json
 *   bun run scripts/sekretariat-rueckstand.ts bewerten  --modell <id> [--batch] [--max-usd 60]   → urteile.json
 *   bun run scripts/sekretariat-rueckstand.ts netzpruefen                   still + nur Datums-Netz: Stelle wörtlich belegen → netzpruefung.json
 *   bun run scripts/sekretariat-rueckstand.ts anwenden  [--probe]           Sicherheitsnetz + Schreiben (verlangt Sicherung ≤ 60 min)
 *
 * Arbeitsordner: artifacts/personal/sekretariat/rueckstand/ (persönliche Daten, nicht im Repo). Gesundheit geht nie an die
 * KI (Vorfilter + pruefeModellEingabe vor jedem Aufruf); nichts wird gebucht, kein Entwurf, keine Mail.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { query, closePool } from '../src/shared/db/index.js';
import { verlangeSicherung } from '../src/shared/sicherung.js';
import { anthropicClient, systemBloeckeApi, kostenUsd } from '../src/modules/sekretariat/ki.js';
import { originalAnsicht, originalDatei, pdfAnhaengeText, pdfText, merkeImapOrt } from '../src/modules/sekretariat/original.js';
import { anthropicBildLeser, bildAbschrift, bildDateiText, type BildLeser } from '../src/modules/sekretariat/belegdaten.js';
import { sucheKandidaten, VektorSpeicher, vektorDatei } from '../src/modules/sekretariat/kandidatensuche.js';
import { einbetten } from '../src/modules/hans-dampf/einbettung.js';
import { TEXT_ENDUNGEN, BILD_ENDUNGEN, textDateiInhalt, endung } from '../src/modules/doc-register/relevanz.js';
import { gesundheitBefund, pruefeModellEingabe, zweitesNetz } from '../src/modules/sekretariat/element.js';
import { ladeKorrekturen, passendeKorrekturen } from '../src/modules/sekretariat/korrektur.js';
import { nichtZugeordnet } from '../src/modules/sekretariat/nicht-zugeordnet.js';
import { ladeOffeneEigene } from '../src/modules/sekretariat/gesendet.js';
import { kontaktFuer } from '../src/modules/sekretariat/kontakt-lernen.js';
import { SYSTEM, NETZ_SYSTEM, NUR_DATUM, netzPruefungGilt, nutzerText, leseUrteil, sicherheitsnetz, schreibeUrteil, speichereBewertung, bewertungZeile, betraegeIn, type Urteil } from '../src/modules/sekretariat/rueckstand.js';

const arg = (n: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const env = (k: string) => (process.env[k] ?? '').trim();
const PERSONAL = path.join(os.homedir(), '.openclaw/workspace/artifacts/personal');
const SEK = path.join(PERSONAL, 'sekretariat');
const AUS = path.join(SEK, 'rueckstand');
fs.mkdirSync(AUS, { recursive: true });
const datei = (n: string) => path.join(AUS, n);
const lies = (n: string) => JSON.parse(fs.readFileSync(datei(n), 'utf-8'));
const schreib = (n: string, x: unknown) => fs.writeFileSync(datei(n), JSON.stringify(x, null, 1));
const log = (m: string) => process.stderr.write(`[rueckstand] ${m}\n`);

interface Gelesen { kennung: string; typ: string; quelle: string; datum: string; titel: string; von: string; vonName?: string; text: string; anhaenge: string[];
  lesefehler: string | null; gesundheit: boolean; bisher: string; threadIds: string[]; nummern: string[]; kfVorschlag: string | null }

/* ── 1. Lesen ─────────────────────────────────────────────────────────────────────────────────────────────── */
async function lesen() {
  const nz = (await nichtZugeordnet(SEK, {})).filter((x) => x.art === 'pruefung' || x.art === 'mail' || x.art === 'dokument');
  const ids = nz.map((x) => x.element).slice(0, Number(arg('--max') ?? 1e9));
  const rows = (await query<{ daten: any }>(`SELECT daten FROM sek_elemente WHERE id = ANY($1::text[])`, [ids])).rows.map((r) => r.daten);
  log(`${rows.length} Einträge zu lesen (ohne ${(await nichtZugeordnet(SEK, {})).filter((x) => x.art === 'gesundheit').length} Gesundheit, die lokal bleiben)`);
  let bildKosten = 0;
  const leser = anthropicBildLeser(env('ANTHROPIC_API_KEY'));
  const zaehlLeser: BildLeser = async (b, a) => { const r = await leser(b, a); bildKosten += r.kostenUsd; return r; };
  const bildText = bildAbschrift(zaehlLeser, undefined, 5000);
  const bildDatei = bildDateiText(zaehlLeser, undefined, 5000);
  const alt: Record<string, Gelesen> = fs.existsSync(datei('gelesen.json')) ? Object.fromEntries((lies('gelesen.json') as Gelesen[]).map((g) => [g.kennung, g])) : {};

  async function eins(st: any): Promise<Gelesen> {
    const g: Gelesen = { kennung: st.kennung, typ: st.typ, quelle: st.quelle, datum: st.datum, titel: String(st.titel ?? ''), von: String(st.von ?? ''), vonName: st.vonName,
      text: '', anhaenge: st.anhaenge ?? [], lesefehler: null, gesundheit: false, bisher: String(st.begruendung ?? '').slice(0, 400), threadIds: st.threadIds ?? [],
      nummern: st.bewertung?.fakten?.nummern ?? [], kfVorschlag: st.kiFirstNachpruefung?.vorschlag ?? null };
    if (gesundheitBefund({ typ: st.typ, titel: g.titel, von: g.von, anhaenge: g.anhaenge, pfad: st.pfad ?? st.von ?? '' } as any)) { g.gesundheit = true; return g; }
    try {
      if (st.typ === 'mail') {
        const a = await originalAnsicht(st);
        g.text = String(a.text ?? '');
        g.anhaenge = a.anhaenge.map((x: any) => x.name);
        if (a.anhaenge.length) {
          const t = await pdfAnhaengeText(st, { bildText, bildDatei, maxDateien: 10, seiten: 10 }).catch(() => '');
          if (t) g.text += `\n\n### Anhänge\n${t}`;
        }
      } else {
        const d = await originalDatei(st);
        const end = endung(d.name);
        if (/\.pdf$/i.test(d.name)) {
          g.text = pdfText(d.inhalt, 8);
          if (g.text.trim().length < 40) g.text = await bildText(Buffer.from(d.inhalt)).catch(() => '');
        } else if (TEXT_ENDUNGEN.test(end)) g.text = textDateiInhalt(d.inhalt);
        else if (BILD_ENDUNGEN.test(end)) {
          const bt = await bildDatei(Buffer.from(d.inhalt)).catch(() => '');
          if (bt) g.text = `(Bildinhalt)\n${bt}`;
        }
      }
      if (gesundheitBefund({ typ: st.typ, titel: g.titel, von: g.von, anhaenge: g.anhaenge, pfad: st.pfad ?? '' } as any)) g.gesundheit = true;
    } catch (x: any) { g.lesefehler = `Original nicht lesbar: ${String(x?.message ?? x).slice(0, 100)}`; }
    return g;
  }

  /* Yahoo-Ortsverzeichnis wie in sekretariat-kifirst-probe.ts (eine Verbindung statt Suche über alle Ordner je Mail). */
  {
    const { ImapFlow } = await import('imapflow');
    const c = new ImapFlow({ host: env('YAHOO_IMAP_HOST') || 'imap.mail.yahoo.com', port: Number(env('YAHOO_IMAP_PORT') || 993), secure: true,
      auth: { user: env('YAHOO_USER'), pass: env('YAHOO_APP_PASSWORD') }, logger: false, socketTimeout: 120_000 });
    c.on('error', () => {});
    const norm = (x: string) => x.trim().replace(/^<|>$/g, '').toLowerCase();
    const gesucht = new Map(rows.filter((k: any) => k.quelle === 'yahoo' && k.messageId && !alt[k.kennung]).map((k: any) => [norm(String(k.messageId)), k.kennung]));
    const seit = rows.map((r: any) => String(r.datum)).sort()[0] ?? new Date().toISOString();
    let n = 0;
    if (gesucht.size) try {
      await c.connect();
      for (const o of (await c.list()).filter((o) => !o.flags?.has('\\Noselect'))) {
        try {
          const sp = await c.getMailboxLock(o.path, { readOnly: true });
          try {
            const uids = await c.search({ since: new Date(Date.parse(seit) - 2 * 86_400_000) }, { uid: true });
            if (uids && uids.length) for (const m of await c.fetchAll(uids, { uid: true, envelope: true }, { uid: true })) {
              const k = gesucht.get(norm(String(m.envelope?.messageId ?? '')));
              if (k) { merkeImapOrt(k, o.path, String(m.uid)); n++; }
            }
          } finally { sp.release(); }
        } catch { /* Ordner übergehen */ }
      }
    } catch (x: any) { log(`Yahoo-Ortsverzeichnis: ${String(x?.message ?? x).slice(0, 80)}`); } finally { await c.logout().catch(() => {}); }
    log(`Yahoo-Ortsverzeichnis: ${n} von ${gesucht.size} vorgemerkt`);
  }

  const offen = rows.filter((r: any) => !alt[r.kennung] || alt[r.kennung].lesefehler);
  const fertig: Record<string, Gelesen> = { ...alt };
  let k = 0, z = 0;
  const fenster = () => { const m = new Date().getUTCMinutes(); return m >= 4 && m <= 12; };
  const schlange = async (liste: any[], breite: number, yahoo: boolean) => {
    let i = 0;
    await Promise.all(Array.from({ length: breite }, async () => {
      while (i < liste.length) {
        if (yahoo) while (fenster()) await new Promise((r) => setTimeout(r, 30_000));
        const st = liste[i++];
        fertig[st.kennung] = await eins(st);
        if (++z % 50 === 0) { log(`gelesen ${z}/${offen.length} (Bilder ${bildKosten.toFixed(2)} $)`); schreib('gelesen.json', Object.values(fertig)); }
      }
    }));
  };
  void k;
  await Promise.all([schlange(offen.filter((r: any) => r.quelle === 'yahoo'), 2, true), schlange(offen.filter((r: any) => r.quelle !== 'yahoo'), 3, false)]);
  const liste = rows.map((r: any) => fertig[r.kennung]).filter(Boolean);
  schreib('gelesen.json', liste);
  const lf = liste.filter((g) => g.lesefehler).length;
  console.log(JSON.stringify({ gelesen: liste.length, lesefehler: lf, gesundheit: liste.filter((g) => g.gesundheit).length, bildKostenUsd: Math.round(bildKosten * 100) / 100 }));
}

/* ── 2. Kontext ───────────────────────────────────────────────────────────────────────────────────────────── */
async function kontext() {
  const gelesen: Gelesen[] = lies('gelesen.json');
  const heute = new Date().toISOString().slice(0, 10);
  const vorgaenge = (await query<{ daten: any; status: string }>('SELECT daten, status FROM sek_vorgaenge')).rows.map((r) => ({ ...r.daten, status: r.status }));
  const vMap = new Map(vorgaenge.map((v: any) => [v.kennung, v]));
  const er = (await query<{ daten: any; vorgang: string | null }>(`SELECT daten, vorgang FROM sek_elemente`)).rows;
  const elemente: Record<string, any> = {};
  for (const r of er) elemente[r.daten.kennung] = { ...r.daten, vorgang: r.vorgang ?? r.daten.vorgang ?? null };
  /* Gesendete: Elemente mit Richtung gesendet bzw. Vorfilter „eigene Mail“ + Gesendet-Liste. */
  const gesendet = [
    ...Object.values(elemente).filter((e: any) => e.richtung === 'gesendet' || e.vorfilter === 'eigene Mail')
      .map((e: any) => ({ zeit: String(e.datum ?? ''), betreff: String(e.titel ?? ''), an: (e.an ?? []).map((a: string) => a.toLowerCase()), threads: [e.messageId, ...(e.threadIds ?? [])].filter(Boolean).map((x: string) => x.toLowerCase()) })),
    /* Alle gelesenen gesendeten Mails der letzten 90 Tage, aus `neuheiten-stunde.ts --kontakte-rueckschau --gesendet-export`. */
    ...(fs.existsSync(datei('gesendet.json')) ? (lies('gesendet.json') as any[]) : []).map((m: any) => ({ zeit: String(m.zeit ?? ''), betreff: String(m.betreff ?? ''),
      an: (m.an ?? []).map((a: string) => (/<([^>]+)>/.exec(a)?.[1] ?? a).toLowerCase()), threads: [String(m.mailId ?? '').toLowerCase()].filter(Boolean) })),
    ...ladeOffeneEigene(SEK).map((m: any) => ({ zeit: m.zeit, betreff: m.betreff, an: (m.an ?? []).map((a: string) => (/<([^>]+)>/.exec(a)?.[1] ?? a).toLowerCase()), threads: [String(m.mailId ?? '').toLowerCase()] })),
  ];
  const umsaetze = (await query<any>(`SELECT t.amount, t.counterparty_name, t.reference, t.booking_date, a.display_name AS konto
     FROM banking_transactions t LEFT JOIN banking_accounts a ON a.id = t.account_id WHERE t.duplicate_of IS NULL AND t.booking_date >= now() - interval '200 days'`)).rows
    .map((t: any) => ({ betrag: Number(t.amount), text: `${t.counterparty_name ?? ''} ${t.reference ?? ''}`.replace(/\s+/g, ' ').trim(), datum: new Date(t.booking_date).toISOString().slice(0, 10), konto: t.konto ?? 'Konto' }));
  const kontakte = (JSON.parse(fs.readFileSync(path.join(PERSONAL, 'mail-register/relevanz.json'), 'utf-8')).kontakte ?? []);
  const korrekturen = ladeKorrekturen(SEK);
  const vektorSpeicher = new VektorSpeicher(vektorDatei(SEK));
  const de = (n: number) => n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const anfragen: any[] = [];
  let i = 0;
  for (const g of gelesen) {
    if (++i % 100 === 0) log(`Kontext ${i}/${gelesen.length}`);
    const elementStand = elemente[g.kennung] ?? {};
    const netz = zweitesNetz({ typ: g.typ, titel: g.titel, von: g.von, text: g.text, anhaenge: g.anhaenge, quelle: g.quelle, kopf: {} } as any).map((n) => n.grund);
    const basis = { kennung: g.kennung, netz, gesundheit: g.gesundheit, lesefehler: !!g.lesefehler, titel: g.titel, von: g.von, typ: g.typ, quelle: g.quelle, datum: g.datum };
    if (g.gesundheit) { anfragen.push({ ...basis, nutzer: null }); continue; }
    const kand = await sucheKandidaten({ typ: g.typ, quelle: g.quelle, titel: g.titel, von: g.von, text: g.text.slice(0, 3000), nummern: g.nummern, familie: g.quelle === 'gmx' },
      vorgaenge.filter((v: any) => v.status !== 'abgelegt'), elemente, { vektor: async (t) => (await einbetten(t))?.vektoren ?? null, speicher: vektorSpeicher, max: 8 }).catch(() => []);
    const kz = kand.map((k) => {
      const v: any = vMap.get(k.kennung);
      return `- ${k.kennung} [${v?.status ?? '?'}] ${v?.kurz ?? ''} „${v?.titel ?? ''}“ · Objekt ${v?.objekt ?? '–'} · Stand ${String(v?.aktualisiert ?? '').slice(0, 10)} · nächster Schritt: ${String(v?.naechsterSchritt ?? '').slice(0, 220)}${v?.frist ? ` · Frist ${v.frist}` : ''}`;
    });
    if (g.kfVorschlag && !kand.some((k) => k.kennung === g.kfVorschlag) && vMap.has(g.kfVorschlag)) {
      const v: any = vMap.get(g.kfVorschlag);
      kz.unshift(`- ${v.kennung} [${v.status}] ${v.kurz ?? ''} „${v.titel}“ · Objekt ${v.objekt ?? '–'} · Stand ${String(v.aktualisiert ?? '').slice(0, 10)} · nächster Schritt: ${String(v.naechsterSchritt ?? '').slice(0, 220)} (Vorschlag der Nachprüfung 17.12.)`);
    }
    /* Bank: gleicher Betrag (±0,01) oder Gegenüber mit Wort aus Absenderdomain/Name, ±60 Tage um das Datum. */
    const t0 = Date.parse(g.datum);
    const imFenster = (d: string) => Math.abs(Date.parse(d) - t0) <= 60 * 86_400_000;
    const betraege = betraegeIn(`${g.titel}\n${g.text}`);
    const stamm = [...new Set([...(g.von.split('@')[1]?.split('.').slice(0, -1) ?? []), ...String(g.vonName ?? '').split(/\s+/)]
      .map((w) => w.toLowerCase()).filter((w) => w.length >= 5 && !/^(gmail|yahoo|googlemail|outlook|hotmail|service|noreply|info|newsletter|kundenservice|support|mail)$/.test(w)))];
    const um = umsaetze.filter((u) => imFenster(u.datum) && (betraege.some((b) => Math.abs(Math.abs(u.betrag) - b) < 0.011) || stamm.some((w) => u.text.toLowerCase().includes(w))))
      .slice(0, 8).map((u) => `- ${u.datum} ${u.betrag < 0 ? '−' : '+'}${de(Math.abs(u.betrag))} € ${u.text.slice(0, 90)} (${u.konto})`);
    /* Gesendet: an den Absender nach Eingang, oder im selben Verlauf. */
    const vonA = g.von.toLowerCase();
    const th = new Set(g.threadIds.map((x) => x.toLowerCase()));
    const ge = gesendet.filter((s) => (s.an.includes(vonA) && s.zeit >= g.datum.slice(0, 10)) || s.threads.some((x) => th.has(x)))
      .sort((a, b) => a.zeit.localeCompare(b.zeit)).slice(0, 5).map((s) => `- ${s.zeit.slice(0, 10)} „${s.betreff.slice(0, 100)}“ an ${s.an.slice(0, 3).join(', ')}`);
    const kontakt = kontaktFuer(vonA, kontakte)?.name ?? null;
    const korr = passendeKorrekturen(korrekturen, { titel: g.titel, von: g.von, text: g.text }, 3);
    void elementStand;
    anfragen.push({ ...basis, nutzer: nutzerText({ heute, e: { ...g, lesefehler: g.lesefehler }, bisher: g.bisher, netz, kandidaten: kz, umsaetze: um, gesendet: ge, kontakt, korrekturen: korr }) });
  }
  schreib('anfragen.json', anfragen);
  console.log(JSON.stringify({ anfragen: anfragen.length, gesundheit: anfragen.filter((a) => !a.nutzer).length, mitNetz: anfragen.filter((a) => a.netz.length).length }));
}

/* ── 3. Bewerten (einzeln oder Batch) ─────────────────────────────────────────────────────────────────────── */
type Ergebnis = { kennung: string; text: string; ein: number; aus: number; cacheLesen: number; cacheSchreiben: number; fehler?: string };

async function einzeln(liste: any[], modell: string, maxUsd: number, breite = 4): Promise<Ergebnis[]> {
  const ki = anthropicClient(env('ANTHROPIC_API_KEY'), modell, 4000);
  const out: Ergebnis[] = [];
  let kosten = 0, i = 0;
  await Promise.all(Array.from({ length: breite }, async () => {
    while (i < liste.length && kosten < maxUsd) {
      const a = liste[i++];
      try {
        const r = await ki([SYSTEM], a.nutzer);
        const x: Ergebnis = { kennung: a.kennung, text: r.text, ein: r.tokensEin, aus: r.tokensAus, cacheLesen: r.cacheLesen ?? 0, cacheSchreiben: r.cacheSchreiben ?? 0 };
        kosten += kosten1(x, modell);
        out.push(x);
      } catch (x: any) {
        out.push({ kennung: a.kennung, text: '', ein: 0, aus: 0, cacheLesen: 0, cacheSchreiben: 0, fehler: String(x?.message ?? x).slice(0, 160) });
        if (/KI-Sperre/.test(String(x?.message))) break;
      }
    }
  }));
  return out;
}

/** Message Batches (50 % Preis): einreichen, warten, Ergebnisse holen. Gesundheitssperre vor dem Einreichen je Anfrage. */
async function batch(liste: any[], modell: string): Promise<Ergebnis[]> {
  const kopf = { 'Content-Type': 'application/json', 'x-api-key': env('ANTHROPIC_API_KEY'), 'anthropic-version': '2023-06-01' };
  const requests = liste.map((a) => { pruefeModellEingabe(a.nutzer); return { custom_id: a.kennung, params: { model: modell, max_tokens: 4000, system: systemBloeckeApi([SYSTEM]), messages: [{ role: 'user', content: a.nutzer }] } }; });
  const res = await fetch('https://api.anthropic.com/v1/messages/batches', { method: 'POST', headers: kopf, body: JSON.stringify({ requests }) });
  if (!res.ok) throw new Error(`Batch ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const b: any = await res.json();
  log(`Batch ${b.id} eingereicht (${requests.length} Anfragen)`);
  fs.writeFileSync(datei('batch-id.txt'), b.id);
  return batchAbholen(b.id);
}
async function batchAbholen(id: string): Promise<Ergebnis[]> {
  const kopf = { 'x-api-key': env('ANTHROPIC_API_KEY'), 'anthropic-version': '2023-06-01' };
  let st: any;
  for (;;) {
    st = await (await fetch(`https://api.anthropic.com/v1/messages/batches/${id}`, { headers: kopf })).json();
    if (st.processing_status === 'ended') break;
    log(`Batch ${id}: ${JSON.stringify(st.request_counts)}`);
    await new Promise((r) => setTimeout(r, 60_000));
  }
  const roh = await (await fetch(st.results_url, { headers: kopf })).text();
  return roh.split('\n').filter(Boolean).map((z) => {
    const j = JSON.parse(z);
    if (j.result?.type !== 'succeeded') return { kennung: j.custom_id, text: '', ein: 0, aus: 0, cacheLesen: 0, cacheSchreiben: 0, fehler: `${j.result?.type}: ${JSON.stringify(j.result?.error ?? '').slice(0, 120)}` };
    const m = j.result.message, u = m.usage ?? {};
    return { kennung: j.custom_id, text: String((m.content ?? []).find((c: any) => c.type === 'text')?.text ?? ''),
      ein: Number(u.input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0) + Number(u.cache_read_input_tokens ?? 0), aus: Number(u.output_tokens ?? 0),
      cacheLesen: Number(u.cache_read_input_tokens ?? 0), cacheSchreiben: Number(u.cache_creation_input_tokens ?? 0) };
  });
}
/* Haiku 5.5 fehlt in ki.ts MODELL_PREISE (dort ändern hieße Regressionslauf); Preis $/1M: Eingabe 0,10, Cache lesen 0,01, schreiben 0,125, Ausgabe 0,50. */
const kosten1 = (x: Ergebnis, modell: string) => modell === 'claude-haiku-5-5'
  ? (Math.max(0, x.ein - x.cacheLesen - x.cacheSchreiben) * 0.1 + x.cacheLesen * 0.01 + x.cacheSchreiben * 0.125 + x.aus * 0.5) / 1_000_000
  : kostenUsd(x.ein, x.aus, x.cacheLesen, x.cacheSchreiben, modell);
const kostenVon = (r: Ergebnis[], modell: string, faktor = 1) => Math.round(r.reduce((s, x) => s + kosten1(x, modell), 0) * faktor * 100) / 100;

async function messen() {
  const anfragen = (lies('anfragen.json') as any[]).filter((a) => a.nutzer);
  const n = Number(arg('--n') ?? 40);
  /* Geschichtete Stichprobe: Netz-Treffer, Dokumente, Mails gleichmäßig; fest gemischt (gleiche Stichprobe bei Wiederholung). */
  const misch = (l: any[]) => l.map((x) => [parseInt(x.kennung.slice(2, 10), 16) % 9973, x] as const).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  const netz = misch(anfragen.filter((a) => a.netz.length)), dok = misch(anfragen.filter((a) => !a.netz.length && a.typ === 'dokument')), mail = misch(anfragen.filter((a) => !a.netz.length && a.typ === 'mail'));
  const probe = [...netz.slice(0, Math.ceil(n / 3)), ...dok.slice(0, Math.floor(n / 3)), ...mail.slice(0, n - Math.ceil(n / 3) - Math.floor(n / 3))];
  const modelle = (arg('--modelle') ?? 'claude-opus-5-5,claude-sonnet-5-5,claude-haiku-5-5').split(',');
  const erg: Record<string, Record<string, Urteil>> = {};
  const kosten: Record<string, number> = {};
  for (const m of modelle) {
    const r = await einzeln(probe, m, 20);
    kosten[m] = kostenVon(r, m);
    erg[m] = Object.fromEntries(r.map((x) => [x.kennung, leseUrteil(x.text)]));
    log(`${m}: ${r.length} bewertet, ${kosten[m]} $, Fehler ${r.filter((x) => x.fehler).length}`);
  }
  const ref = modelle[0];
  const vergleich: any = {};
  for (const m of modelle.slice(1)) {
    let gleich = 0, gefaehrlich = 0;
    const abw: any[] = [];
    for (const a of probe) {
      const r = erg[ref][a.kennung], x = erg[m][a.kennung];
      if (!r || !x) continue;
      if (r.kategorie === x.kategorie) gleich++;
      else abw.push({ kennung: a.kennung, titel: a.titel.slice(0, 60), ref: r.kategorie, m: x.kategorie });
      /* gefährlich: Referenz sieht offen/unklar, Kandidat legt still ab */
      if ((r.kategorie === 'offen' || r.kategorie === 'unklar') && (x.kategorie === 'still' || x.kategorie === 'erledigt')) gefaehrlich++;
    }
    vergleich[m] = { gleich, von: probe.length, gefaehrlich, abw };
  }
  const verteilung = Object.fromEntries(modelle.map((m) => [m, ['erledigt', 'still', 'offen', 'unklar'].map((k) => `${k} ${Object.values(erg[m]).filter((u) => u.kategorie === k).length}`).join(', ')]));
  schreib('messung.json', { probe: probe.map((a) => a.kennung), kosten, vergleich, verteilung, erg });
  console.log(JSON.stringify({ n: probe.length, kosten, verteilung, vergleich: Object.fromEntries(Object.entries(vergleich).map(([m, v]: any) => [m, { gleich: v.gleich, von: v.von, gefaehrlich: v.gefaehrlich }])) }, null, 1));
}

async function bewerten() {
  const modell = arg('--modell') ?? 'claude-opus-5-5';
  const anfragen = (lies('anfragen.json') as any[]).filter((a) => a.nutzer);
  const alt: Record<string, any> = fs.existsSync(datei('urteile.json')) ? lies('urteile.json') : {};
  const offen = anfragen.filter((a) => !alt[a.kennung] || alt[a.kennung].fehler);
  log(`${offen.length} zu bewerten mit ${modell}${process.argv.includes('--batch') ? ' (Batch)' : ''}`);
  const r = process.argv.includes('--batch') ? await batch(offen, modell) : await einzeln(offen, modell, Number(arg('--max-usd') ?? 60));
  const faktor = process.argv.includes('--batch') ? 0.5 : 1;
  for (const x of r) alt[x.kennung] = { ...x, modell, urteil: x.fehler ? null : leseUrteil(x.text) };
  schreib('urteile.json', alt);
  const kosten = kostenVon(r, modell, faktor);
  fs.appendFileSync(datei('kosten.jsonl'), JSON.stringify({ zeit: new Date().toISOString(), schritt: 'bewerten', modell, n: r.length, kostenUsd: kosten, batch: faktor < 1 }) + '\n');
  console.log(JSON.stringify({ bewertet: r.length, fehler: r.filter((x) => x.fehler).length, kostenUsd: kosten }));
}

/* ── 3b. Netz-Prüfung: Einträge, die die KI still sieht, deren Netz-Treffer aber nur Datumsmuster sind ────────── */
async function netzpruefen() {
  const anfragen: any[] = lies('anfragen.json');
  const urteile: Record<string, any> = lies('urteile.json');
  const gelesen: Record<string, Gelesen> = Object.fromEntries((lies('gelesen.json') as Gelesen[]).map((g) => [g.kennung, g]));
  const alt: Record<string, any> = fs.existsSync(datei('netzpruefung.json')) ? lies('netzpruefung.json') : {};
  const liste = anfragen.filter((a) => a.nutzer && a.netz.length && a.netz.every((n: string) => NUR_DATUM.has(n))
    && urteile[a.kennung]?.urteil?.kategorie === 'still' && !alt[a.kennung]);
  const modell = arg('--modell') ?? 'claude-opus-5-5';
  const ki = anthropicClient(env('ANTHROPIC_API_KEY'), modell, 2000);
  let kosten = 0, i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (i < liste.length) {
      const a = liste[i++];
      const g = gelesen[a.kennung];
      const text = `${g.titel}\n${g.text}`;
      const nutzer = `Betreff: ${g.titel}\nVon: ${g.von}\nNetz-Treffer: ${a.netz.join('; ')}\n### Text\n${text.slice(0, 9000)}`;
      try {
        const r = await ki([NETZ_SYSTEM], nutzer);
        kosten += kosten1({ kennung: a.kennung, text: '', ein: r.tokensEin, aus: r.tokensAus, cacheLesen: r.cacheLesen ?? 0, cacheSchreiben: r.cacheSchreiben ?? 0 }, modell);
        alt[a.kennung] = { antwort: r.text, beleg: netzPruefungGilt(r.text, text) };
      } catch (x: any) { alt[a.kennung] = { fehler: String(x?.message ?? x).slice(0, 120), beleg: null }; }
    }
  }));
  schreib('netzpruefung.json', alt);
  fs.appendFileSync(datei('kosten.jsonl'), JSON.stringify({ zeit: new Date().toISOString(), schritt: 'netzpruefen', modell, n: liste.length, kostenUsd: Math.round(kosten * 100) / 100 }) + '\n');
  console.log(JSON.stringify({ geprueft: liste.length, belegt: liste.filter((a) => alt[a.kennung]?.beleg).length, kostenUsd: Math.round(kosten * 100) / 100 }));
}

/* ── 4. Anwenden ──────────────────────────────────────────────────────────────────────────────────────────── */
async function anwenden() {
  const probe = process.argv.includes('--probe');
  if (!probe) verlangeSicherung();
  const anfragen: any[] = lies('anfragen.json');
  const urteile: Record<string, any> = lies('urteile.json');
  const vorg = new Set((await query<{ id: string }>('SELECT id FROM sek_vorgaenge')).rows.map((r) => r.id));
  const netzPruefung: Record<string, any> = fs.existsSync(datei('netzpruefung.json')) ? lies('netzpruefung.json') : {};
  const zeit = new Date().toISOString();
  const z: Record<string, number> = {};
  const add = (k: string) => { z[k] = (z[k] ?? 0) + 1; };
  const zeilen: any[] = [];
  for (const a of anfragen) {
    if (!a.nutzer) { add('gesundheit-lokal'); continue; }
    const roh = urteile[a.kennung]?.urteil as Urteil | null;
    if (!roh) { add('ohne-urteil'); continue; }
    const { urteil, herabgestuft } = sicherheitsnetz(roh, { netz: a.netz, vorgangBekannt: (k) => vorg.has(k), lesefehler: a.lesefehler, netzGeprueft: netzPruefung[a.kennung]?.beleg ?? null });
    if (herabgestuft) add('herabgestuft');
    add(urteil.kategorie);
    zeilen.push({ kennung: a.kennung, titel: a.titel, von: a.von, typ: a.typ, quelle: a.quelle, datum: a.datum, netz: a.netz, ki: roh.kategorie, herabgestuft, ...urteil });
    if (probe) continue;
    const w = await schreibeUrteil(a.kennung, urteil, zeit, urteile[a.kennung].modell);
    add(w);
    if (w === 'geschrieben') speichereBewertung(SEK, bewertungZeile({ kennung: a.kennung, titel: a.titel, von: a.von }, urteil, zeit, urteile[a.kennung].modell));
  }
  schreib(probe ? 'anwenden-probe.json' : 'anwenden.json', { zeit, zaehler: z, zeilen });
  console.log(JSON.stringify({ probe, ...z }));
}

const schritt = process.argv[2];
try {
  if (schritt === 'lesen') await lesen();
  else if (schritt === 'kontext') await kontext();
  else if (schritt === 'messen') await messen();
  else if (schritt === 'bewerten') await bewerten();
  else if (schritt === 'abholen') { const r = await batchAbholen(fs.readFileSync(datei('batch-id.txt'), 'utf-8').trim()); console.log(r.length); }
  else if (schritt === 'netzpruefen') await netzpruefen();
  else if (schritt === 'anwenden') await anwenden();
  else { console.error('Schritt: lesen | kontext | messen | bewerten | anwenden'); process.exitCode = 2; }
} finally { await closePool(); }
