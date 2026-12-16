/**
 * vorgaenge-bereinigen — alle Vorgänge des Sekretariats auf den aktuellen Stand bringen
 * (Owner-Auftrag 08.12.2026: „alle Vorgänge prüfen … offen und doppelt … BEREINIGEN!“).
 *
 *   bun run scripts/vorgaenge-bereinigen.ts            # Probelauf: nur Report, nichts geändert
 *   bun run scripts/vorgaenge-bereinigen.ts --anwenden <plan.json>   # Plan aus dem Probelauf anwenden
 *
 * Ablauf Probelauf:
 *   1. Gruppen bilden: Vorgänge mit gemeinsamer Gegenseite (Absender-Domain) oder gemeinsamem
 *      seltenen Namensbestandteil (z. B. „Vodafone“, „Ontrack“) — erledigte Vorgänge gehen als
 *      Beleg mit (die Kündigung von L19 war erledigt, die Rechnung offen).
 *   2. Je Gruppe eine KI-Prüfung mit der ganzen Akte: Elemente (eingegangen/gesendet, Bewertung),
 *      Notizen und Anweisungen des Owners, offene Schritte. Ergebnis je Vorgang: richtiger Status,
 *      ggf. Ziel einer Zusammenführung, nächster Schritt, Grund, sicher ja/nein.
 *   3. Plan (JSON) und Report (Markdown) — keine Änderung.
 * Anwenden: nur Einträge mit sicher=true; Zusammenführung verschiebt die Elemente zum Ziel, die
 * Quelle wird erledigt mit Verweis; offene Freigaben erledigter Vorgänge erlöschen; jeder Wechsel
 * steht im Verlauf (Ereignis `statuswechsel`, Akteur `bereinigung`). Rückweg: Sicherung der Akte.
 */
import { sicherungFuerSchalter } from '../src/shared/sicherung.js';
sicherungFuerSchalter(); // C2: Schreiben nur mit geprüfter Sicherung (cc-pre-backup.sh), Owner 16.12.2026
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { query, closePool } from '../src/shared/db/index.js';
import { ladeStand, sichereStand, schreibeAbbild } from '../src/modules/sekretariat/speicher.js';
import { ruhenBedingung, type RuhenBedingung } from '../src/modules/sekretariat/ruhen.js';
import { ergaenzeKorrekturStatus } from '../src/modules/sekretariat/uebergaenge.js';

const ZUSTAND = path.join(os.homedir(), '.openclaw', 'workspace', 'artifacts', 'personal', 'sekretariat');
const SPEC = path.join(os.homedir(), 'bikosoc-spec');
const SCRATCH = process.env.BEREINIGUNG_DIR || path.join(ZUSTAND, 'bereinigung');
const env = (k: string) => (process.env[k] ?? '').trim();
const HEUTE = new Date().toISOString().slice(0, 10);
const MODELL = env('BEREINIGUNG_MODELL') || 'claude-sonnet-4-6';

type V = { id: string; kurz: string; status: string; d: any };
type El = { id: string; vorgang: string; datum: string; d: any };

const OHNE_DOMAIN = /^(bikolino\.com|bikobickel\.de|gmail\.com|googlemail\.com|yahoo\.[a-z.]+|gmx\.[a-z.]+|web\.de|t-online\.de|outlook\.[a-z.]+|hotmail\.[a-z.]+|icloud\.com|me\.com|proton(mail)?\.[a-z]+|pm\.me|amazonses\.com|sendgrid\.net|mailchimp\.com|paypal\.[a-z.]+|booking\.com|amazon\.[a-z.]+|apple\.com|google\.com|stripe\.com|docusign\.net|klarna\.[a-z]+)$/i;
function grunddomain(adresse: string): string | null {
  const at = adresse.lastIndexOf('@');
  if (at < 0) return null;
  const teile = adresse.slice(at + 1).toLowerCase().split('.').filter(Boolean);
  if (teile.length < 2) return null;
  const zwei = teile.slice(-2).join('.');
  const d = /^(co|com|org|gv|ac)\.[a-z]{2}$/.test(zwei) && teile.length >= 3 ? teile.slice(-3).join('.') : zwei;
  return OHNE_DOMAIN.test(d) ? null : d;
}
/** Namensbestandteile des Kürzels, z. B. „L19-Kabel-Vodafone“ → kabel, vodafone. */
function teile(kurz: string): string[] {
  return kurz.split(/[-_ ]+/).map((t) => t.toLowerCase()).filter((t) => t.length >= 4 && !/^\d+$/.test(t) && !/\d{4,}/.test(t));
}

async function lade() {
  const vs = (await query<{ id: string; kurz: string; status: string; daten: any }>(`SELECT id, kurz, status, daten FROM sek_vorgaenge`)).rows
    .map((r) => ({ id: r.id, kurz: r.kurz ?? r.daten?.kurz ?? r.id, status: r.status, d: r.daten }) as V);
  const els = (await query<{ id: string; vorgang: string; datum: string; daten: any }>(`SELECT id, vorgang, datum, daten FROM sek_elemente WHERE vorgang IS NOT NULL`)).rows
    .map((r) => ({ id: r.id, vorgang: r.vorgang, datum: r.datum ?? r.daten?.datum ?? '', d: r.daten }) as El);
  const ereignisse = (await query<{ vorgang: string; art: string; text: string; zeit: Date; akteur: string }>(
    `SELECT vorgang, art, text, zeit, akteur FROM sek_ereignisse WHERE art IN ('kommentar','anweisung','entscheidung','statuswechsel','abschluss','ergebnis','wiedervorlage') ORDER BY zeit`)).rows;
  const schritte = (await query<{ id: number; vorgang: string; art: string; status: string }>(
    `SELECT id, vorgang, art, status FROM sek_schritte WHERE status IN ('offen','pruefen','uebergeben')`)).rows;
  return { vs, els, ereignisse, schritte };
}

/** Gruppen über Union-Find: gemeinsame Domain oder seltener Namensteil (≤ 8 Vorgänge). */
function gruppen(vs: V[], els: El[]): V[][] {
  const elVon = new Map<string, El[]>();
  for (const e of els) (elVon.get(e.vorgang) ?? elVon.set(e.vorgang, []).get(e.vorgang)!).push(e);
  const schluessel = new Map<string, Set<string>>();
  const haeufig = new Map<string, number>();
  for (const v of vs) for (const t of new Set(teile(v.kurz))) haeufig.set(t, (haeufig.get(t) ?? 0) + 1);
  for (const v of vs) {
    const s = new Set<string>();
    for (const e of elVon.get(v.id) ?? []) {
      const d = e.d?.richtung === 'gesendet' ? null : grunddomain(String(e.d?.von ?? ''));
      if (d) s.add(`d:${d}`);
    }
    for (const t of teile(v.kurz)) if ((haeufig.get(t) ?? 0) <= 8 && !/^(privat|rechnung|rechnungen|kuendigung|angebot|vertrag|termin|abo|hotel|flug|zahlung|kauf|laden|maut|beleg|nk\d*|familie|bikolino|storzbickel)$/.test(t)) s.add(`t:${t}`);
    schluessel.set(v.id, s);
  }
  const eltern = new Map(vs.map((v) => [v.id, v.id]));
  const finde = (x: string): string => (eltern.get(x) === x ? x : (eltern.set(x, finde(eltern.get(x)!)), eltern.get(x)!));
  const erster = new Map<string, string>();
  for (const v of vs) for (const k of schluessel.get(v.id)!) {
    const a = erster.get(k);
    if (a) eltern.set(finde(v.id), finde(a)); else erster.set(k, v.id);
  }
  const g = new Map<string, V[]>();
  for (const v of vs) (g.get(finde(v.id)) ?? g.set(finde(v.id), []).get(finde(v.id))!).push(v);
  return [...g.values()];
}

const kurzText = (t: unknown, n: number) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

function akte(v: V, els: El[], ereignisse: any[], schritte: any[]): string {
  const z: string[] = [];
  z.push(`### ${v.id} · ${v.kurz} · Status: ${v.status}`);
  z.push(`Titel: ${kurzText(v.d?.titel, 160)} | Objekt: ${v.d?.objekt ?? '–'} | Mandant: ${v.d?.mandant ?? '–'} | angelegt: ${String(v.d?.erstellt ?? '').slice(0, 10)} | Frist: ${v.d?.frist ?? '–'}`);
  if (v.d?.naechsterSchritt) z.push(`Nächster Schritt bisher: ${kurzText(v.d.naechsterSchritt, 400)}`);
  if (v.d?.wartetAuf) z.push(`Wartet auf: ${kurzText(v.d.wartetAuf, 200)}`);
  if (v.d?.verweis) z.push(`Verweis: ${kurzText(v.d.verweis, 200)}`);
  const eigene = els.filter((e) => e.vorgang === v.id).sort((a, b) => String(a.datum).localeCompare(String(b.datum)));
  z.push(`Elemente (${eigene.length}):`);
  for (const e of eigene.slice(-25)) {
    const b = e.d?.bewertung ?? {};
    z.push(`- ${String(e.datum).slice(0, 10)} ${e.d?.richtung === 'gesendet' ? 'GESENDET vom Owner' : e.d?.typ === 'dokument' || !String(e.d?.von ?? '').includes('@') ? 'Dokument' : 'eingegangen'} · ${kurzText(e.d?.von, 60)} · „${kurzText(e.d?.titel, 120)}“`
      + (b.art ? ` · Art: ${b.art}` : '') + (b.begruendung ? ` · ${kurzText(b.begruendung, 260)}` : '')
      + (b.fakten?.fristen?.length ? ` · Fristen: ${kurzText(JSON.stringify(b.fakten.fristen), 160)}` : ''));
  }
  const ev = ereignisse.filter((e) => e.vorgang === v.id && (e.akteur?.startsWith('dashboard') || ['abschluss', 'statuswechsel', 'ergebnis'].includes(e.art)));
  if (ev.length) {
    z.push('Verlauf (Owner-Notizen, Statuswechsel, Ergebnisse):');
    for (const e of ev.slice(-12)) z.push(`- ${new Date(e.zeit).toISOString().slice(0, 10)} ${e.art}${e.akteur?.startsWith('dashboard') ? ' (OWNER)' : ''}: ${kurzText(e.text, 300)}`);
  }
  const st = schritte.filter((s) => s.vorgang === v.id);
  if (st.length) z.push(`Offene Schritte: ${st.map((s) => `${s.art}/${s.status}`).join(', ')}`);
  return z.join('\n');
}

const SYSTEM = `Du bist das Sekretariat von Jürgen Bickel (Unternehmer, Immobilien: Objektkürzel wie L19, N24, MG24, S28, ZZ5; dazu privat und Familie).
Du prüfst eine Gruppe von Vorgängen derselben Gegenseite bzw. desselben Themas und bringst jeden auf den richtigen AKTUELLEN Stand (heute: ${HEUTE}).

Status:
- "erledigt": Für Owner und Sekretariat ist nichts mehr zu tun. Beispiele: Kündigung bestätigt; Rechnung per Lastschrift/abgebucht und Beleg liegt in der Ablage (Elementpfad wie /…/Rechnungen oder /Buchhaltung) ; reine Information ohne Handlung; Termin/Reise vorbei und abgerechnet; Owner-Notiz sagt erledigt.
- "wartet": Owner oder Sekretariat hat gehandelt (GESENDET vom Owner, Kündigung abgeschickt, Auftrag erteilt), Antwort/Leistung der Gegenseite steht aus. Gib "wartetAuf" an.
- "offen": Der Owner oder das Sekretariat muss konkret handeln. Gib einen KONKRETEN nächsten Schritt an (wer, was, bis wann).
- "ruhend": nur behalten, wenn schon ruhend und kein neuer Anlass.
- "unveraendert": wenn die Akte keinen belastbaren Schluss erlaubt.

Zusammenführen ("zusammenfuehrenIn"): NUR wenn zwei Vorgänge dieselbe Sache betreffen — derselbe Vertrag/Kundennummer/Auftrag/Reise/Anliegen bei derselben Gegenseite UND demselben Objekt/Mandanten (z. B. mehrere Monatsrechnungen desselben Kabelvertrags, oder Kündigung und Rechnung desselben Anschlusses L19). Verschiedene Objekte (L19 vs. ZZ5 vs. privat) NIE zusammenführen. Ziel ist der Vorgang, der die Sache am besten trägt (meist der älteste oder der mit den meisten Elementen); das Ziel selbst wird nicht zusammengeführt. Ein Ziel bekommt dann den Status der GANZEN Sache (z. B. Vertrag gekündigt und bestätigt, letzte Rechnung abgebucht → erledigt; Kündigung bestätigt, Schlussrechnung steht aus → wartet).

Regeln: Nur aus der Akte schließen, nichts erfinden. Owner-Notizen (OWNER) haben Vorrang. Eine bestätigte Kündigung beendet laufende Rechnungsvorgänge desselben Vertrags (Rest: Schlussrechnung abwarten). Fristen in der Vergangenheit allein machen nichts erledigt. "sicher": true nur, wenn die Akte den Schluss klar trägt.
Antworte NUR mit JSON: {"vorgaenge":[{"id":"v-…","status":"offen|wartet|erledigt|ruhend|unveraendert","zusammenfuehrenIn":null|"v-…","naechsterSchritt":"…","wartetAuf":"…"|null,"grund":"ein Satz mit Beleg (Datum/Element)","sicher":true|false}]} — für JEDEN nicht erledigten Vorgang der Gruppe genau ein Eintrag; erledigte Vorgänge nur, wenn sie falsch erledigt sind oder als Quelle zusammengeführt werden sollen.`;

async function probelauf() {
  const { vs, els, ereignisse, schritte } = await lade();
  const offen = (v: V) => !['erledigt', 'abgelegt'].includes(v.status);
  const alle = gruppen(vs, els).filter((g) => g.some(offen));
  if (env('BEREINIGUNG_NUR_GRUPPEN')) {
    const groessen = alle.map((g) => g.length).sort((a, b) => b - a);
    console.log(JSON.stringify({ gruppen: alle.length, vorgaenge: groessen.reduce((a, b) => a + b, 0), groesste: groessen.slice(0, 10) }));
    for (const g of alle.filter((x) => x.length >= 6)) console.log(g.length, g.map((v) => `${v.kurz}(${v.status})`).join(' | ').slice(0, 600));
    return;
  }
  /* Eigener Aufruf mit großem Antwortlimit: Gruppen bis 15 Vorgänge (anthropicClient deckelt bei 1.500). */
  const ki = async (system: string, nutzer: string) => {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: AbortSignal.timeout(180_000),
      headers: { 'Content-Type': 'application/json', 'x-api-key': env('ANTHROPIC_API_KEY'), 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODELL, max_tokens: 12_000, system, messages: [{ role: 'user', content: nutzer }] }),
    });
    if (!res.ok) throw new Error(`Anthropic ${res.status}: ${(await res.text().catch(() => '')).slice(0, 160)}`);
    const d: any = await res.json();
    if (d?.stop_reason === 'max_tokens') throw new Error('Antwort abgeschnitten');
    return { text: String(d?.content?.[0]?.text ?? ''), tokensEin: Number(d?.usage?.input_tokens ?? 0), tokensAus: Number(d?.usage?.output_tokens ?? 0) };
  };
  fs.mkdirSync(SCRATCH, { recursive: true });
  const plan: any[] = [];
  let kosten = 0;
  let nr = 0;
  const parallel = 4;
  const warteschlange = [...alle];
  async function arbeiter() {
    while (warteschlange.length) {
      const g = warteschlange.shift()!;
      const n = ++nr;
      const nutzer = `Gruppe ${n} (${g.length} Vorgänge):\n\n` + g.map((v) => akte(v, els, ereignisse, schritte)).join('\n\n');
      let antwort: any = null;
      for (let versuch = 0; versuch < 3 && !antwort; versuch++) {
        try {
          const r = await ki(SYSTEM, nutzer.slice(0, 60_000));
          kosten += r.tokensEin * 3e-6 + r.tokensAus * 15e-6;
          const m = r.text.match(/\{[\s\S]*\}/);
          antwort = m ? JSON.parse(m[0]) : null;
        } catch (e: any) { if (versuch === 2) console.error(`Gruppe ${n}: ${String(e?.message ?? e).slice(0, 120)}`); }
      }
      const ids = new Set(g.map((v) => v.id));
      for (const a of antwort?.vorgaenge ?? []) {
        if (!ids.has(a.id)) continue;
        if (a.zusammenfuehrenIn && (!ids.has(a.zusammenfuehrenIn) || a.zusammenfuehrenIn === a.id)) a.zusammenfuehrenIn = null;
        const v = g.find((x) => x.id === a.id)!;
        plan.push({ gruppe: n, id: a.id, kurz: v.kurz, statusAlt: v.status, ...a });
      }
      if (!antwort) for (const v of g.filter(offen)) plan.push({ gruppe: n, id: v.id, kurz: v.kurz, statusAlt: v.status, status: 'unveraendert', grund: 'KI-Prüfung fehlgeschlagen', sicher: false });
      process.stdout.write(`\rGruppen ${nr}/${alle.length} · ≈ ${kosten.toFixed(2)} $   `);
    }
  }
  await Promise.all(Array.from({ length: parallel }, arbeiter));
  console.log();
  /* Ketten auflösen: Ziel, das selbst zusammengeführt würde → dessen Ziel; Zyklen verwerfen. */
  const ziel = new Map(plan.filter((p) => p.zusammenfuehrenIn).map((p) => [p.id, p.zusammenfuehrenIn]));
  for (const p of plan) if (p.zusammenfuehrenIn) {
    const gesehen = new Set([p.id]);
    let z = p.zusammenfuehrenIn;
    while (ziel.has(z) && !gesehen.has(z)) { gesehen.add(z); z = ziel.get(z); }
    p.zusammenfuehrenIn = gesehen.has(z) ? null : z;
  }
  const stempel = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13);
  const planDatei = path.join(SCRATCH, `plan-${stempel}.json`);
  fs.writeFileSync(planDatei, JSON.stringify({ erstellt: new Date().toISOString(), modell: MODELL, kosten, plan }, null, 1));
  console.log(JSON.stringify({ planDatei, gruppen: alle.length, eintraege: plan.length, kosten: Number(kosten.toFixed(2)) }));
}

async function anwenden(planDatei: string) {
  const { plan } = JSON.parse(fs.readFileSync(planDatei, 'utf-8'));
  const zeit = new Date().toISOString();
  const stempel = zeit.replace(/[-:]/g, '').slice(0, 13);
  for (const f of ['vorgaenge.json', 'elemente.json']) {
    const p = path.join(ZUSTAND, f);
    if (fs.existsSync(p)) fs.copyFileSync(p, `${p}.vor-bereinigung-${stempel}`);
  }
  const s = await ladeStand(ZUSTAND);
  const vMap = new Map(s.vorgaenge.map((v: any) => [v.kennung, v]));
  const ereignisse: Array<[string, string, any]> = [];
  const erloeschen = new Set<string>();
  let geaendert = 0, zusammen = 0;
  const uebersprungen: string[] = [];
  const STATUS = new Set(['offen', 'wartet', 'erledigt', 'ruhend']);
  for (const p of plan.filter((x: any) => x.sicher)) {
    const v: any = vMap.get(p.id);
    if (!v) continue;
    if (p.zusammenfuehrenIn) {
      const z: any = vMap.get(p.zusammenfuehrenIn);
      if (!z) continue;
      for (const k of v.elemente ?? []) {
        if (s.elemente[k]) (s.elemente[k] as any).vorgang = z.kennung;
        if (!z.elemente.includes(k)) z.elemente.push(k);
      }
      const alt = v.status;
      v.elemente = [];
      v.status = 'erledigt';
      v.verweis = `Zusammengeführt in ${z.kurz ?? z.kennung} (Bereinigung ${HEUTE})`;
      v.zusammengefuehrtIn = z.kennung;
      v.aktualisiert = zeit;
      z.aktualisiert = zeit;
      erloeschen.add(v.kennung);
      ereignisse.push([v.kennung, `Bereinigung: zusammengeführt in ${z.kurz ?? z.kennung} (${alt} → erledigt) — ${p.grund}`, { ziel: z.kennung }]);
      ereignisse.push([z.kennung, `Bereinigung: ${v.kurz ?? v.kennung} hierher zusammengeführt — ${p.grund}`, { quelle: v.kennung }]);
      zusammen++;
      continue;
    }
    /* Schutzregeln (08.12.2026): Owner-Abschlüsse werden nie wieder geöffnet, ruhend nie auf offen,
       und ohne Statuswechsel bleibt der bisherige nächste Schritt stehen. */
    if (!STATUS.has(p.status) || p.status === v.status) continue;
    if (v.status === 'erledigt' || (v.status === 'ruhend' && p.status === 'offen')) { uebersprungen.push(`${v.kurz ?? v.kennung}: ${v.status} → ${p.status}`); continue; }
    /* Punkt 1 (Owner 10.12.2026): ruhend nur mit Bedingung und Wiedervorlage (ruhen.ts) — sonst kommt er nie zurück. */
    let ruhen: RuhenBedingung | null = null;
    if (p.status === 'ruhend') {
      try { ruhen = ruhenBedingung(p.bedingung, p.wiedervorlage, zeit); }
      catch { uebersprungen.push(`${v.kurz ?? v.kennung}: ruhend ohne Bedingung/Wiedervorlage`); continue; }
    }
    const alt = v.status;
    v.status = p.status;
    if (ruhen) v.ruhen = ruhen; else delete v.ruhen;
    if (p.naechsterSchritt) v.naechsterSchritt = p.naechsterSchritt;
    if (p.status === 'wartet') v.wartetAuf = p.wartetAuf || v.wartetAuf || 'Antwort der Gegenseite';
    /* Umbau Stufe 2 (Nachtrag 15.12.2026): „wartet“ nur mit Termin – wie die Korrektur (Frist, sonst 14 Tage). */
    if (p.status === 'wartet') { delete v.warten; ergaenzeKorrekturStatus(v, 'wartet', zeit); }
    else if (p.status !== 'ruhend') delete v.warten;
    v.aktualisiert = zeit;
    if (p.status === 'erledigt') erloeschen.add(v.kennung);
    if (alt !== p.status) { ereignisse.push([v.kennung, `Bereinigung: ${alt} → ${p.status} — ${p.grund}`, { alt, neu: p.status }]); geaendert++; }
  }
  /* Ziele, die die KI als „erledigt/wartet“ bewertet hat, wurden oben schon gesetzt (eigener Eintrag). */
  /* Umbau Stufe 2 (Nachtrag 15.12.2026): Das Skript läuft nur durch cc auf Owner-Auftrag → Akteur „cc“, und seine
     Quelle ist verbindlich (uebergaenge.ts VERBINDLICH). Bis dahin lief es als „skript“ nur beobachtet an der Tabelle
     vorbei (11 Regelverstöße 14./15.12.). Abgewiesene Wechsel bekommen weder Verlaufseintrag noch erloschene Schritte. */
  const ergebnis = await sichereStand(ZUSTAND, s, { akteur: 'cc', quelle: 'vorgaenge-bereinigen' });
  const abgewiesen = new Set(ergebnis.abgewiesen ?? []);
  for (const k of abgewiesen) erloeschen.delete(k);
  for (let i = ereignisse.length - 1; i >= 0; i--) if (abgewiesen.has(ereignisse[i][0]) && !ereignisse[i][2]?.ziel && !ereignisse[i][2]?.quelle) ereignisse.splice(i, 1);
  if (abgewiesen.size) uebersprungen.push(...[...abgewiesen].map((k) => `${k}: von der Übergangstabelle abgewiesen`));
  for (const [vorgang, text, daten] of ereignisse) {
    await query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,'statuswechsel','system','bereinigung',$2,$3::jsonb,$4)`,
      [vorgang, text.slice(0, 900), JSON.stringify({ ...daten, plan: path.basename(planDatei) }), zeit]);
  }
  const erl = erloeschen.size ? await query(`UPDATE sek_schritte SET status = 'erloschen', updated_at = now() WHERE vorgang = ANY($1) AND status IN ('offen','pruefen') RETURNING id`, [[...erloeschen]]) : { rows: [] };
  await schreibeAbbild(ZUSTAND);
  console.log(JSON.stringify({ statusGeaendert: geaendert, zusammengefuehrt: zusammen, schritteErloschen: erl.rows.length, sicherung: stempel, abgewiesen: abgewiesen.size, uebersprungen }));
}

try {
  if (process.argv[2] === '--anwenden') await anwenden(process.argv[3]);
  else await probelauf();
} finally { await closePool(); }
