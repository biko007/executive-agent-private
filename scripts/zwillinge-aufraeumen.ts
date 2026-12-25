#!/usr/bin/env bun
/**
 * zwillinge-aufraeumen — Zwillingsvorgänge zusammenführen, falsch zugeordnete Elemente umhängen
 * (Auftrag sekretariat-zwillinge-zusammenfuehren-ursache, Owner 25.12.2026; Grundlage report-ki-mac-zwillingssuche-20261224.md).
 *
 *   bun run scripts/zwillinge-aufraeumen.ts pruefen <einheiten.json>     # Betriebsmodell beurteilt jede Einheit → plan.jsonl (setzt fort)
 *   bun run scripts/zwillinge-aufraeumen.ts anwenden <plan.jsonl>        # nur nach cc-pre-backup.sh; schreibt rueckweg-<stempel>.json
 *   bun run scripts/zwillinge-aufraeumen.ts zuruecknehmen <rueckweg.json> # stellt alle berührten Vorgänge und Elemente wieder her
 *
 * Einheit: { id, vorgaenge: [kennung…], hinweis?: string } — zwei oder mehr Vorgänge, die dieselbe Sache sein könnten.
 * Das Modell (SEK_MODELL) liest beide Seiten mit ihren Elementen und antwortet: zwilling (zusammenführen), element_falsch
 * (umhängen), querverweis/verschieden (nichts) oder unklar (Owner-Liste). Zusammenführen wie scripts/vorgaenge-bereinigen.ts:
 * Elemente zum Ziel, Quelle erledigt mit Verweis und `zusammengefuehrtIn`; Ziel = der Vorgang, der die Sache am besten trägt.
 * Nichts wird gelöscht. Mandantgrenze (familie) hart; verschiedene Objekte nur mit ausdrücklicher Objektangabe fürs Ziel.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ZUSTAND = path.join(os.homedir(), '.openclaw', 'workspace', 'artifacts', 'personal', 'sekretariat');
const ABLAGE = path.join(ZUSTAND, 'zwillinge');
const TEXTE = path.join(ZUSTAND, 'zwillingssuche', 'texte');
const env = (k: string) => (process.env[k] ?? '').trim();
const HEUTE = new Date().toISOString().slice(0, 10);

export interface Entscheidung {
  befund: 'zwilling' | 'element_falsch' | 'querverweis' | 'verschieden' | 'unklar';
  ziel?: string | null;
  zusammenfuehren?: string[];
  umhaengen?: Array<{ element: string; nach: string }>;
  zielStatus?: { status: string; naechsterSchritt?: string } | null;
  zielObjekt?: string | null;
  grund: string;
  frage?: string | null;
}

export const SYSTEM = `Du prüfst die Vorgangsakte von Jürgen Bickel (Owner) auf Zwillinge: mehrere Vorgänge, die dieselbe Sache betreffen.
Dieselbe Sache: dieselbe Rechnung, Bestellung, Buchung, derselbe Fall oder Auftrag, dieselbe Reise oder dasselbe Anliegen bei derselben Gegenseite und demselben Objekt bzw. Mandanten — auch über zwei Eingangswege (Mail und abgelegtes Dokument desselben Belegs).
Wiederkehrende Reihen (Monatsrechnungen desselben Vertrags, Serientermin, regelmäßiges Rundschreiben desselben Absenders) gehören in EINEN Vorgang.
Keine Zwillinge: ein bloßer Querverweis (eine Mail nennt die Rechnung eines anderen Vorgangs, ein Sammelbeleg nennt fremde Nummern, eine NK-Abrechnung enthält eine Rechnung als Beleg), gleiche Kunden-, Vertrags-, Zähler- oder Objektnummer bei verschiedenen Sachen, verschiedene Objekte (L19, ZZ5, privat …) oder verschiedene Firmen des Owners, wenn es wirklich zwei Sachen sind.
Antworte nur mit JSON:
{"befund":"zwilling|element_falsch|querverweis|verschieden|unklar",
 "ziel":"<Kennung des Vorgangs, der die Sache am besten trägt — meist der älteste oder der mit den meisten Elementen>",
 "zusammenfuehren":["<Kennungen, die IN das Ziel zusammengeführt werden>"],
 "umhaengen":[{"element":"<Elementkennung>","nach":"<Ziel-Vorgang>"}],
 "zielStatus":{"status":"offen|wartet|erledigt|ruhend","naechsterSchritt":"<ein Satz>"},
 "zielObjekt":"<nur wenn die Vorgänge verschiedene Objekte tragen und eines falsch ist: das richtige Objekt>",
 "grund":"<ein Satz, worum es geht und warum>",
 "frage":"<nur bei unklar: ein Satz an den Owner mit deinem Vorschlag>"}
Regeln: "zwilling" → ziel und zusammenfuehren füllen (bei mehr als zwei Vorgängen nur die echten Zwillinge, andere unberührt lassen); einzelne Elemente, die in einen anderen der gezeigten Vorgänge gehören → "element_falsch" mit umhaengen (Ziel nur ein gezeigter Vorgang). Beides zugleich ist erlaubt (befund dann "zwilling").
zielStatus = Status der GANZEN Sache nach dem Zusammenführen: bezahlt bzw. erledigt und nichts mehr zu tun → "erledigt"; der Owner muss noch etwas tun → "offen"; wartet auf die Gegenseite → "wartet". Ohne Zusammenführung zielStatus weglassen.
Gibt es mehrere Gruppen von Zwillingen in der Liste, nenne die wichtigste und setze die übrigen in "frage".
Sei vorsichtig: im Zweifel "unklar" statt einer falschen Zusammenführung.`;

/** Akte einer Einheit für das Modell: je Vorgang Kopf und bis zu 12 Elemente mit Textanfang. */
export function akteText(vs: any[], elemente: Record<string, any>, text: (k: string) => string): string {
  return vs.map((v) => {
    const els = (v.elemente ?? []).map((k: string) => elemente[k]).filter(Boolean)
      .sort((a: any, b: any) => String(a.datum).localeCompare(String(b.datum)));
    const zeilen = els.slice(-12).map((e: any) => {
      const t = text(e.kennung).replace(/\s+/g, ' ').slice(0, els.length > 6 ? 350 : 700);
      return `  - ${e.kennung} | ${String(e.datum ?? '').slice(0, 10)} | ${e.typ === 'mail' ? 'Mail' : 'Dokument'} von ${e.von ?? e.quelle} | „${e.titel}“ | Nummern: ${(e.bewertung?.fakten?.nummern ?? []).slice(0, 6).join(', ') || '–'}\n    ${t}`;
    });
    return `### ${v.kennung} | ${v.kurz ?? '–'} | ${v.titel} | Objekt ${v.objekt ?? '–'} | Mandant ${v.mandant ?? 'owner'} | Status ${v.status} | angelegt ${String(v.erstellt ?? '').slice(0, 10)}
Nächster Schritt: ${v.naechsterSchritt ?? '–'}
Begründung: ${String(v.begruendung ?? '').slice(0, 300)}
Elemente (${els.length}${els.length > 12 ? ', die jüngsten 12' : ''}):
${zeilen.join('\n')}`;
  }).join('\n\n');
}

/** Antwort lesen und gegen die gezeigten Kennungen prüfen (nichts außerhalb der Einheit). */
export function leseEntscheidung(t: string, vorgaenge: string[], elementeVon: Record<string, string>): Entscheidung | null {
  try {
    const s = t.replace(/^```(json)?/m, '').replace(/```\s*$/m, '');
    const d = JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1));
    const ok = new Set(vorgaenge);
    if (!['zwilling', 'element_falsch', 'querverweis', 'verschieden', 'unklar'].includes(d.befund)) return null;
    const e: Entscheidung = { befund: d.befund, grund: String(d.grund ?? '').slice(0, 400), frage: d.frage ? String(d.frage).slice(0, 400) : null };
    if (d.befund === 'zwilling') {
      if (!ok.has(d.ziel)) return null;
      e.ziel = d.ziel;
      e.zusammenfuehren = [...new Set((d.zusammenfuehren ?? []).filter((k: string) => ok.has(k) && k !== d.ziel))] as string[];
      if (!e.zusammenfuehren.length && !(d.umhaengen ?? []).length) return null;
      if (d.zielStatus && ['offen', 'wartet', 'erledigt', 'ruhend'].includes(d.zielStatus.status)) e.zielStatus = { status: d.zielStatus.status, naechsterSchritt: d.zielStatus.naechsterSchritt ? String(d.zielStatus.naechsterSchritt).slice(0, 300) : undefined };
      if (d.zielObjekt) e.zielObjekt = String(d.zielObjekt).slice(0, 12);
    }
    if (d.befund === 'zwilling' || d.befund === 'element_falsch') {
      e.umhaengen = (d.umhaengen ?? []).filter((u: any) => u && elementeVon[u.element] && ok.has(u.nach) && elementeVon[u.element] !== u.nach)
        .map((u: any) => ({ element: u.element, nach: u.nach }));
      if (d.befund === 'element_falsch' && !e.umhaengen!.length) return null;
    }
    return e;
  } catch { return null; }
}

async function kiAufruf(system: string, nutzer: string): Promise<{ text: string; kosten: number }> {
  const { SEK_MODELL, kostenUsd } = await import('../src/modules/sekretariat/ki.js');
  for (let v = 1; v <= 3; v++) {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: AbortSignal.timeout(300_000),
      headers: { 'Content-Type': 'application/json', 'x-api-key': env('ANTHROPIC_API_KEY'), 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: SEK_MODELL, max_tokens: 16000, system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: nutzer }] }),
    }).catch((x) => ({ ok: false, status: 0, text: async () => String(x) }) as any);
    if (!res.ok) { if (v === 3) throw new Error(`Anthropic ${res.status}: ${(await res.text()).slice(0, 160)}`); await new Promise((r) => setTimeout(r, 5000 * v)); continue; }
    const d: any = await res.json();
    const u = d.usage ?? {};
    return { text: String((d.content ?? []).find((b: any) => b.type === 'text')?.text ?? ''),
      kosten: kostenUsd(Number(u.input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0) + Number(u.cache_read_input_tokens ?? 0), Number(u.output_tokens ?? 0),
        Number(u.cache_read_input_tokens ?? 0), Number(u.cache_creation_input_tokens ?? 0)) };
  }
  throw new Error('unerreichbar');
}

const textVon = (k: string) => { try { return String(JSON.parse(fs.readFileSync(path.join(TEXTE, `${k.replace(/[^a-zA-Z0-9-]/g, '_')}.json`), 'utf-8')).text ?? ''); } catch { return ''; } };

async function pruefen(einheitenDatei: string) {
  const { ladeStand } = await import('../src/modules/sekretariat/speicher.js');
  const s: any = await ladeStand(ZUSTAND);
  const einheiten: Array<{ id: string; vorgaenge: string[]; hinweis?: string }> = JSON.parse(fs.readFileSync(einheitenDatei, 'utf-8'));
  fs.mkdirSync(ABLAGE, { recursive: true });
  const planDatei = path.join(ABLAGE, 'plan.jsonl');
  const fertig = new Set(fs.existsSync(planDatei) ? fs.readFileSync(planDatei, 'utf-8').split('\n').filter(Boolean).map((z) => JSON.parse(z).id) : []);
  let kosten = 0, n = 0;
  for (const u of einheiten) {
    if (fertig.has(u.id)) continue;
    const vs = u.vorgaenge.map((k) => s.vorgaenge.find((v: any) => v.kennung === k)).filter((v: any) => v && !v.zusammengefuehrtIn);
    if (vs.length < 2) { fs.appendFileSync(planDatei, JSON.stringify({ id: u.id, vorgaenge: u.vorgaenge, uebersprungen: 'weniger als zwei aktive Vorgänge' }) + '\n'); continue; }
    const elementeVon: Record<string, string> = {};
    for (const v of vs) for (const k of v.elemente ?? []) elementeVon[k] = v.kennung;
    const nutzer = `${u.hinweis ? `Hinweis aus der Handprüfung: ${u.hinweis}\n\n` : ''}${akteText(vs, s.elemente, textVon)}`;
    let e: Entscheidung | null = null, roh = '', fehler = '';
    for (let v = 1; v <= 2 && !e; v++) {
      try { const r = await kiAufruf(SYSTEM, v === 1 ? nutzer : `${nutzer}\n\nAntworte ausschließlich mit gültigem JSON nach dem Schema.`); kosten += r.kosten; roh = r.text; e = leseEntscheidung(r.text, vs.map((x: any) => x.kennung), elementeVon); }
      catch (x: any) { fehler = String(x?.message ?? x).slice(0, 200); }
    }
    fs.appendFileSync(planDatei, JSON.stringify({ id: u.id, vorgaenge: vs.map((x: any) => x.kennung), hinweis: u.hinweis ?? null, entscheidung: e, ...(e ? {} : { roh: roh.slice(0, 2000), fehler }) }) + '\n');
    if (++n % 10 === 0) console.error(`${new Date().toISOString()} ${n} geprüft, ${kosten.toFixed(2)} $`);
  }
  console.log(JSON.stringify({ geprueft: n, kosten: Number(kosten.toFixed(2)), plan: planDatei }));
}

/** Planeinträge in Schritte übersetzen (rein, getestet): Zusammenführungen und Umhängungen, Ketten aufgelöst, Grenzen geprüft. */
export function schritte(plan: any[], vorgaenge: Map<string, any>, freigabe: (id: string) => boolean) {
  const zus: Array<{ id: string; quelle: string; ziel: string; grund: string }> = [];
  const umh: Array<{ id: string; element: string; nach: string; grund: string }> = [];
  const status = new Map<string, { status: string; naechsterSchritt?: string; objekt?: string | null; id: string }>();
  const abgelehnt: Array<{ id: string; grund: string }> = [];
  for (const p of plan) {
    const e: Entscheidung | null = p.entscheidung;
    if (!e || !['zwilling', 'element_falsch'].includes(e.befund) || !freigabe(p.id)) continue;
    const ziel = e.ziel ? vorgaenge.get(e.ziel) : null;
    for (const q of e.zusammenfuehren ?? []) {
      const v = vorgaenge.get(q);
      if (!v || !ziel) continue;
      if ((v.mandant === 'familie') !== (ziel.mandant === 'familie')) { abgelehnt.push({ id: p.id, grund: `${q} → ${ziel.kennung}: Mandantgrenze` }); continue; }
      if (v.objekt && ziel.objekt && v.objekt !== ziel.objekt && !e.zielObjekt) { abgelehnt.push({ id: p.id, grund: `${q} → ${ziel.kennung}: verschiedene Objekte ohne Objektangabe` }); continue; }
      zus.push({ id: p.id, quelle: q, ziel: ziel.kennung, grund: e.grund });
    }
    for (const u of e.umhaengen ?? []) umh.push({ id: p.id, element: u.element, nach: u.nach, grund: e.grund });
    if (ziel && (e.zusammenfuehren ?? []).length && e.zielStatus) status.set(ziel.kennung, { ...e.zielStatus, objekt: e.zielObjekt ?? null, id: p.id });
  }
  /* Ketten: Ziel, das selbst zusammengeführt wird → dessen Ziel; Zyklen verwerfen. */
  const zielVon = new Map(zus.map((z) => [z.quelle, z.ziel]));
  const ende = (k: string) => { const seen = new Set<string>(); let z = k; while (zielVon.has(z) && !seen.has(z)) { seen.add(z); z = zielVon.get(z)!; } return seen.has(z) ? null : z; };
  const zusOk = zus.map((z) => ({ ...z, ziel: ende(z.ziel) })).filter((z) => z.ziel && z.ziel !== z.quelle) as typeof zus;
  const umhOk = umh.map((u) => ({ ...u, nach: ende(u.nach) ?? u.nach }));
  return { zusammenfuehren: zusOk, umhaengen: umhOk, status, abgelehnt };
}

/** Darf der Zielstatus wechseln? Erledigt bleibt erledigt, außer eine zusammengeführte Seite war noch offen/wartend
 *  (dann trägt das Ziel deren offene Sache weiter); ruhend nie auf offen. */
export function darfStatus(alt: string, neu: string, quellen: string[]): boolean {
  if (alt === neu) return false;
  if (alt === 'ruhend' && neu === 'offen') return false;
  if (alt === 'erledigt' && neu !== 'erledigt') return quellen.some((q) => q === neu || (neu === 'offen' && q === 'wartet'));
  return true;
}

/** Soll der Regressionsfälle auf die neuen Ziele ziehen (Teil 1.7): Soll-Vorgang zusammengeführt → Ziel; Element umgehängt →
 *  sein neuer Vorgang; „erste Mail“ nur, wenn das Element das früheste seines Soll-Vorgangs ist. Rein, getestet. */
export function sollNachziehen(faelle: any[], vorgaenge: Map<string, any>, elemente: Record<string, any>, umgehaengt: Set<string>): { faelle: any[]; geaendert: Array<{ kennung: string; alt: any; neu: any }> } {
  const ziel = (k: string) => { const seen = new Set<string>(); let z = k; while (vorgaenge.get(z)?.zusammengefuehrtIn && !seen.has(z)) { seen.add(z); z = vorgaenge.get(z).zusammengefuehrtIn; } return z; };
  const geaendert: Array<{ kennung: string; alt: any; neu: any }> = [];
  const neu = faelle.map((f) => {
    if (!f.soll?.vorgang && !umgehaengt.has(f.kennung)) return f;
    const v = umgehaengt.has(f.kennung) && elemente[f.kennung]?.vorgang ? elemente[f.kennung].vorgang : f.soll.vorgang ? ziel(f.soll.vorgang) : f.soll.vorgang;
    if (v === f.soll.vorgang) return f;
    const els = (vorgaenge.get(v)?.elemente ?? []).map((k: string) => elemente[k]).filter(Boolean);
    const frueh = els.length ? els.reduce((a: any, b: any) => (String(b.datum) < String(a.datum) ? b : a)).kennung : null;
    const soll = { ...f.soll, vorgang: v, ersteMail: f.soll.ersteMail && frueh === f.kennung };
    geaendert.push({ kennung: f.kennung, alt: f.soll, neu: soll });
    return { ...f, soll };
  });
  return { faelle: neu, geaendert };
}

async function anwenden(planDatei: string, nurIds?: Set<string>, probe = false) {
  const { verlangeSicherung } = await import('../src/shared/sicherung.js');
  if (!probe) verlangeSicherung(); // C2: bricht ab ohne frische cc-pre-backup.sh-Sicherung
  const { query, closePool } = await import('../src/shared/db/index.js');
  const { ladeStand, sichereStand, schreibeAbbild } = await import('../src/modules/sekretariat/speicher.js');
  const { ergaenzeKorrekturStatus } = await import('../src/modules/sekretariat/uebergaenge.js');
  const plan = fs.readFileSync(planDatei, 'utf-8').split('\n').filter(Boolean).map((z) => JSON.parse(z));
  const s: any = await ladeStand(ZUSTAND);
  const vMap = new Map<string, any>(s.vorgaenge.map((v: any) => [v.kennung, v]));
  const { zusammenfuehren, umhaengen, status, abgelehnt } = schritte(plan, vMap, (id) => !nurIds || nurIds.has(id));
  const zeit = new Date().toISOString();
  const stempel = zeit.replace(/[-:]/g, '').slice(0, 13);
  /* Rückweg: Vorher-Abbild jedes berührten Vorgangs und Elements. */
  const vorherV: Record<string, any> = {}, vorherE: Record<string, any> = {};
  const merkeV = (k: string) => { if (!vorherV[k] && vMap.get(k)) vorherV[k] = structuredClone(vMap.get(k)); };
  const merkeE = (k: string) => { if (!vorherE[k] && s.elemente[k]) vorherE[k] = structuredClone(s.elemente[k]); };
  const liste: any[] = [];
  const ereignisse: Array<[string, string, any]> = [];
  const erloeschen = new Set<string>();
  for (const u of umhaengen) {
    const e = s.elemente[u.element];
    const von = e?.vorgang ? vMap.get(e.vorgang) : null;
    const nach = vMap.get(u.nach);
    if (!e || !von || !nach || von.kennung === nach.kennung || (von.mandant === 'familie') !== (nach.mandant === 'familie')) continue;
    merkeV(von.kennung); merkeV(nach.kennung); merkeE(u.element);
    von.elemente = von.elemente.filter((k: string) => k !== u.element);
    if (!nach.elemente.includes(u.element)) nach.elemente.push(u.element);
    e.vorgang = nach.kennung;
    von.aktualisiert = zeit; nach.aktualisiert = zeit;
    liste.push({ art: 'umhaengen', element: u.element, titel: e.titel, alt: von.kennung, altKurz: von.kurz, neu: nach.kennung, neuKurz: nach.kurz, grund: u.grund, einheit: u.id });
    ereignisse.push([von.kennung, `Zwillingsbereinigung: Element „${String(e.titel).slice(0, 60)}“ nach ${nach.kurz ?? nach.kennung} umgehängt — ${u.grund}`, { element: u.element, nach: nach.kennung }]);
    ereignisse.push([nach.kennung, `Zwillingsbereinigung: Element „${String(e.titel).slice(0, 60)}“ aus ${von.kurz ?? von.kennung} hierher umgehängt`, { element: u.element, von: von.kennung }]);
  }
  for (const z of zusammenfuehren) {
    const v = vMap.get(z.quelle), ziel = vMap.get(z.ziel);
    if (!v || !ziel || v.zusammengefuehrtIn) continue;
    merkeV(v.kennung); merkeV(ziel.kennung);
    for (const k of v.elemente ?? []) { merkeE(k); if (s.elemente[k]) s.elemente[k].vorgang = ziel.kennung; if (!ziel.elemente.includes(k)) ziel.elemente.push(k); }
    const alt = v.status;
    liste.push({ art: 'zusammenfuehren', alt: v.kennung, altKurz: v.kurz, neu: ziel.kennung, neuKurz: ziel.kurz, elemente: [...(v.elemente ?? [])], altStatus: alt, grund: z.grund, einheit: z.id });
    v.elemente = [];
    v.status = 'erledigt';
    v.verweis = `Zusammengeführt in ${ziel.kurz ?? ziel.kennung} (Zwillingsbereinigung ${HEUTE})`;
    v.zusammengefuehrtIn = ziel.kennung;
    v.aktualisiert = zeit; ziel.aktualisiert = zeit;
    erloeschen.add(v.kennung);
    ereignisse.push([v.kennung, `Zwillingsbereinigung: zusammengeführt in ${ziel.kurz ?? ziel.kennung} (${alt} → erledigt) — ${z.grund}`, { ziel: ziel.kennung }]);
    ereignisse.push([ziel.kennung, `Zwillingsbereinigung: ${v.kurz ?? v.kennung} hierher zusammengeführt — ${z.grund}`, { quelle: v.kennung }]);
  }
  /* Leer gewordene Quellen von Umhängungen: dieselbe Sache liegt jetzt nur noch am Ziel. */
  for (const l of liste.filter((x) => x.art === 'umhaengen')) {
    const v = vMap.get(l.alt);
    if (v && !v.elemente.length && !v.zusammengefuehrtIn) {
      v.status = 'erledigt'; v.zusammengefuehrtIn = l.neu; v.verweis = `Zusammengeführt in ${l.neuKurz ?? l.neu} (Zwillingsbereinigung ${HEUTE}, alle Elemente umgehängt)`;
      erloeschen.add(v.kennung);
      liste.push({ art: 'zusammenfuehren', alt: v.kennung, altKurz: v.kurz, neu: l.neu, neuKurz: l.neuKurz, elemente: [], altStatus: vorherV[v.kennung]?.status, grund: 'alle Elemente umgehängt', einheit: l.einheit });
    }
  }
  /* Status der ganzen Sache am Ziel (wie vorgaenge-bereinigen): Owner-Abschlüsse bleiben, ruhend nie auf offen. */
  const objekte = new Set<string>(s.vorgaenge.map((v: any) => v.objekt).filter(Boolean));
  const quellenStatus = new Map<string, string[]>();
  for (const l of liste.filter((x) => x.art === 'zusammenfuehren')) quellenStatus.set(l.neu, [...(quellenStatus.get(l.neu) ?? []), l.altStatus]);
  for (const [k, st] of status) {
    const v = vMap.get(k);
    if (!v || v.zusammengefuehrtIn) continue;
    if (st.objekt && st.objekt !== v.objekt && objekte.has(st.objekt)) { merkeV(k); liste.push({ art: 'objekt', vorgang: k, kurz: v.kurz, alt: v.objekt, neu: st.objekt, einheit: st.id }); v.objekt = st.objekt; v.aktualisiert = zeit; }
    if (st.status === v.status || !darfStatus(vorherV[k]?.status ?? v.status, st.status, quellenStatus.get(k) ?? [])) continue;
    merkeV(k);
    const alt = v.status;
    if (st.objekt && st.objekt !== v.objekt) v.objekt = st.objekt;
    v.status = st.status;
    if (st.naechsterSchritt) v.naechsterSchritt = st.naechsterSchritt;
    if (st.status === 'wartet') {
      /* Wartegrund der zusammengeführten Seite übernehmen, sonst aus dem Korrekturstatus ableiten. */
      const quelle = Object.values(vorherV).find((x: any) => x.zusammengefuehrtIn == null && liste.some((l) => l.art === 'zusammenfuehren' && l.alt === x.kennung && l.neu === k) && x.warten);
      delete v.warten;
      if (quelle) v.warten = structuredClone((quelle as any).warten); else ergaenzeKorrekturStatus(v, 'wartet', zeit);
    } else if (st.status === 'ruhend') {
      /* ruhend nur mit Bedingung und Wiedervorlage (ruhen.ts): von der zusammengeführten ruhenden Seite, sonst nicht ändern. */
      const quelle: any = Object.values(vorherV).find((x: any) => liste.some((l) => l.art === 'zusammenfuehren' && l.alt === x.kennung && l.neu === k) && x.ruhen);
      if (!quelle && !v.ruhen) { v.status = alt; continue; }
      if (quelle && !v.ruhen) v.ruhen = structuredClone(quelle.ruhen);
    } else delete v.warten;
    if (st.status === 'erledigt') erloeschen.add(k);
    v.aktualisiert = zeit;
    liste.push({ art: 'status', vorgang: k, kurz: v.kurz, alt, neu: st.status, einheit: st.id });
    ereignisse.push([k, `Zwillingsbereinigung: ${alt} → ${st.status} (Stand der ganzen Sache nach dem Zusammenführen)`, { alt, neu: st.status }]);
  }
  if (probe) {
    fs.writeFileSync(path.join(ABLAGE, 'probe.json'), JSON.stringify({ liste, abgelehnt }, null, 1));
    console.log(JSON.stringify({ probe: path.join(ABLAGE, 'probe.json'), zusammengefuehrt: liste.filter((x) => x.art === 'zusammenfuehren').length,
      umgehaengt: liste.filter((x) => x.art === 'umhaengen').length, status: liste.filter((x) => x.art === 'status').length, abgelehnt: abgelehnt.length }));
    await closePool();
    return;
  }
  fs.mkdirSync(ABLAGE, { recursive: true });
  const rueckweg = path.join(ABLAGE, `rueckweg-${stempel}.json`);
  fs.writeFileSync(rueckweg, JSON.stringify({ zeit, plan: path.basename(planDatei), vorgaenge: vorherV, elemente: vorherE, liste, abgelehnt }, null, 1));
  const ergebnis = await sichereStand(ZUSTAND, s, { akteur: 'cc', quelle: 'vorgaenge-bereinigen' });
  /* Abgewiesene Statuswechsel (Übergangstabelle) erscheinen nicht im Verlauf (SYSTEMHANDBUCH, Nachtrag 15.12.2026). */
  const abgewiesen = new Set<string>(ergebnis.abgewiesen ?? []);
  for (const [vorgang, text, daten] of ereignisse.filter(([v, , d]) => !(abgewiesen.has(v) && 'alt' in d && 'neu' in d))) {
    await query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,'statuswechsel','system','bereinigung',$2,$3::jsonb,$4)`,
      [vorgang, text.slice(0, 900), JSON.stringify({ ...daten, rueckweg: path.basename(rueckweg) }), zeit]);
  }
  const erl = erloeschen.size ? await query(`UPDATE sek_schritte SET status = 'erloschen', updated_at = now() WHERE vorgang = ANY($1) AND status IN ('offen','pruefen') RETURNING id`, [[...erloeschen]]) : { rows: [] };
  await schreibeAbbild(ZUSTAND);
  /* Regressionsfälle: Soll auf die neuen Ziele (vorher-Stand im Rückweg). */
  const { ladeFaelle, speichereFaelle } = await import('../src/modules/sekretariat/regression.js');
  const faelleVorher = ladeFaelle();
  const { faelle: faelleNeu, geaendert } = sollNachziehen(faelleVorher, vMap, s.elemente, new Set(liste.filter((x) => x.art === 'umhaengen').map((x) => x.element)));
  if (geaendert.length) speichereFaelle(faelleNeu);
  const rw = JSON.parse(fs.readFileSync(rueckweg, 'utf-8'));
  fs.writeFileSync(rueckweg, JSON.stringify({ ...rw, regressionSoll: geaendert }, null, 1));
  await closePool();
  console.log(JSON.stringify({ rueckweg, regressionSoll: geaendert.length, zusammengefuehrt: liste.filter((x) => x.art === 'zusammenfuehren').length, umgehaengt: liste.filter((x) => x.art === 'umhaengen').length,
    status: liste.filter((x) => x.art === 'status').length, abgelehnt, uebergangAbgewiesen: ergebnis.abgewiesen ?? [], schritteErloschen: erl.rows.length }));
}

async function zuruecknehmen(datei: string) {
  const { verlangeSicherung } = await import('../src/shared/sicherung.js');
  verlangeSicherung(); // C2: bricht ab ohne frische cc-pre-backup.sh-Sicherung
  const { closePool } = await import('../src/shared/db/index.js');
  const { ladeStand, sichereStand, schreibeAbbild } = await import('../src/modules/sekretariat/speicher.js');
  const r = JSON.parse(fs.readFileSync(datei, 'utf-8'));
  const s: any = await ladeStand(ZUSTAND);
  for (const [k, v] of Object.entries(r.vorgaenge)) { const i = s.vorgaenge.findIndex((x: any) => x.kennung === k); if (i >= 0) s.vorgaenge[i] = v; }
  for (const [k, e] of Object.entries(r.elemente)) s.elemente[k] = e;
  const ergebnis = await sichereStand(ZUSTAND, s, { akteur: 'cc', quelle: 'vorgaenge-bereinigen' });
  await schreibeAbbild(ZUSTAND);
  if (r.regressionSoll?.length) {
    const { ladeFaelle, speichereFaelle } = await import('../src/modules/sekretariat/regression.js');
    const alt = new Map<string, any>(r.regressionSoll.map((g: any) => [g.kennung, g.alt]));
    speichereFaelle(ladeFaelle().map((f: any) => (alt.has(f.kennung) ? { ...f, soll: alt.get(f.kennung) } : f)));
  }
  await closePool();
  console.log(JSON.stringify({ zurueck: Object.keys(r.vorgaenge).length, elemente: Object.keys(r.elemente).length, abgewiesen: ergebnis.abgewiesen ?? [] }));
}

if (import.meta.main) {
  const [schritt, datei, ...rest] = process.argv.slice(2);
  const nur = rest.includes('--nur') ? new Set(rest[rest.indexOf('--nur') + 1].split(',')) : undefined;
  const f = schritt === 'pruefen' ? () => pruefen(datei) : schritt === 'anwenden' ? () => anwenden(datei, nur, rest.includes('--probe')) : schritt === 'zuruecknehmen' ? () => zuruecknehmen(datei) : null;
  if (!f || !datei) { console.error('Schritt: pruefen <einheiten.json> | anwenden <plan.jsonl> [--nur id,…] [--probe] | zuruecknehmen <rueckweg.json>'); process.exit(2); }
  f().then(() => process.exit(0), (x) => { console.error(x); process.exit(1); });
}
