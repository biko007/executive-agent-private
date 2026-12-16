/**
 * Sekretariat — Mails offener Vorgänge mit PDF-Anhang neu bewerten (Owner „Nachbewertung ok“, 08.12.2026).
 *
 * Hintergrund: Bis 07.12.2026 abends sah die KI-Bewertung nur Betreff, Mailtext und die NAMEN der
 * Anhänge. Lieferort, Betrag, Rechnungsnummer und Fristen stehen oft nur im PDF. Seitdem liest der
 * Stundenlauf die Anhänge (lauf.ts, anhangLesen) — dieser Lauf holt das für den Bestand nach.
 *
 *   bun run scripts/sekretariat-nachbewertung.ts                     Trockenlauf: Liste alt → neu, ändert nichts
 *   bun run scripts/sekretariat-nachbewertung.ts --ausfuehren --freigabe-liegt-vor
 *
 * Bewusst enger als verarbeite(): Die Zuordnung Mail → Vorgang und der Vorgangsstatus bleiben,
 * wie sie sind (keine neuen Vorgänge, kein Wiederöffnen). Übernommen werden
 *   - die neue Bewertung am Element (Marke `nachbewertet`),
 *   - das Objekt des Vorgangs NUR, wenn er noch keins hat (gesetzte Objekte sind Entscheidungen),
 *   - Fristen (wie im Stundenlauf aus allen Elementen neu bestimmt),
 *   - Vorschlag und nächster Schritt NUR bei offenen Vorgängen, wenn die Mail die jüngste ist.
 * Ein abweichendes Objekt bei bereits gesetztem Objekt wird nur gemeldet.
 *
 * --ausfuehren ist eine Produktiv-Mutation (C2): vorher frischer Dump (scripts/cc-pre-backup.sh).
 * Rückweg: Sicherung `elemente.json`/`vorgaenge.json.vor-nachbewertung-<zeit>` und der Dump.
 */
import { sicherungFuerSchalter } from '../src/shared/sicherung.js';
sicherungFuerSchalter(); // C2: Schreiben nur mit geprüfter Sicherung (cc-pre-backup.sh), Owner 16.12.2026
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ladeStand, sichereStand, schreibeAbbild } from '../src/modules/sekretariat/speicher.js';
import { originalAnsicht, pdfAnhaengeText } from '../src/modules/sekretariat/original.js';
import { anthropicClient, bewerteMitKi, kostenUsd, ladeKorrekturen, korrekturZeilen, vorgangsListe, vorgangsFrist } from '../src/modules/sekretariat/index.js';
import { ladeKontext } from '../src/modules/sekretariat/kontext.js';
import { ladeRegeln } from '../src/modules/mail-register/relevanz.js';
import { regelnMitEigenenAdressen } from '../src/modules/neuheiten/mail-lauf.js';
import type { Element } from '../src/modules/sekretariat/element.js';
import { query, closePool } from '../src/shared/db/index.js';

const argv = process.argv.slice(2);
const trocken = !argv.includes('--ausfuehren');
if (!trocken && !argv.includes('--freigabe-liegt-vor')) {
  console.error('--ausfuehren nur mit --freigabe-liegt-vor (Owner „Nachbewertung ok“ und frischer Dump, C2).');
  process.exit(2);
}
const env = (k: string) => process.env[k] ?? '';
if (!env('ANTHROPIC_API_KEY')) { console.error('ANTHROPIC_API_KEY fehlt'); process.exit(2); }

const PERSONAL = path.join(os.homedir(), '.openclaw', 'workspace', 'artifacts', 'personal');
const ZUSTAND = path.join(PERSONAL, 'sekretariat');
const REGELN = path.join(PERSONAL, 'mail-register', 'relevanz.json');
const jetzt = new Date();
const zeit = jetzt.toISOString();

try {
  const regeln = regelnMitEigenenAdressen(ladeRegeln(REGELN).regeln, env);
  const kontextBasis = await ladeKontext((s, p) => query(s, p as any[]), regeln, []);
  const { vorgaenge: _v, ...ohneVorgaenge } = kontextBasis;
  ohneVorgaenge.vorgaben = [...ohneVorgaenge.vorgaben, ...korrekturZeilen(ladeKorrekturen(ZUSTAND))];
  const ki = anthropicClient(env('ANTHROPIC_API_KEY'));
  const s = await ladeStand(ZUSTAND);
  const vorgangsListeStart = vorgangsListe(s, jetzt);

  if (!trocken) {
    const stempel = zeit.replace(/[-:]/g, '').slice(0, 13);
    for (const f of ['vorgaenge.json', 'elemente.json']) {
      const p = path.join(ZUSTAND, f);
      if (fs.existsSync(p)) fs.copyFileSync(p, `${p}.vor-nachbewertung-${stempel}`);
    }
    console.error(`Sicherung: *.vor-nachbewertung-${stempel}`);
  }

  const ziele = Object.values(s.elemente).filter((st) => st.typ === 'mail' && st.status === 'vorschlag' && st.vorgang
    && s.vorgaenge.some((v) => v.kennung === st.vorgang && v.status !== 'erledigt'));
  /* Vorauswahl über die Mail-Register (Anhangsnamen je Message-ID): Mails ohne PDF brauchen keinen
     Abruf des Originals. Nur Mails, die in keinem Register stehen, werden einzeln abgerufen. */
  const pdfNachId = new Map<string, boolean>();
  const regDir = path.join(PERSONAL, 'mail-register');
  for (const f of fs.readdirSync(regDir).filter((x) => x.endsWith('.jsonl'))) {
    for (const zeile of fs.readFileSync(path.join(regDir, f), 'utf-8').split('\n')) {
      if (!zeile.trim()) continue;
      try {
        const d = JSON.parse(zeile);
        if (!d.messageId) continue;
        const a = typeof d.anhaenge === 'string' ? JSON.parse(d.anhaenge || '[]') : (d.anhaenge ?? []);
        const pdf = JSON.stringify(a).toLowerCase().includes('pdf');
        pdfNachId.set(d.messageId, (pdfNachId.get(d.messageId) ?? false) || pdf);
      } catch { /* defekte Registerzeile: Mail wird einzeln geprüft */ }
    }
  }
  const zeilen: string[] = [];
  let ein = 0, aus = 0, lesen = 0, schreiben = 0, bewertet = 0, ohnePdf = 0, fehler = 0;
  const beruehrt = new Set<string>();

  /* Sechs Mails gleichzeitig: je Mail Abruf des Originals, PDF-Text und ein KI-Aufruf (~2–3 min seriell).
     Die Änderungen am Stand geschehen erst nach dem await und berühren nur Element und eigenen Vorgang. */
  const GLEICHZEITIG = 6;
  let naechste = 0;
  async function eine(st: (typeof ziele)[number]) {
    const v = s.vorgaenge.find((x) => x.kennung === st.vorgang)!;
    if (st.messageId && pdfNachId.get(st.messageId) === false) { ohnePdf++; return; }
    let ansicht;
    try { ansicht = await originalAnsicht(st as any); }
    catch (x: any) { fehler++; zeilen.push(`| ${v.kurz ?? v.kennung} | ${st.kennung} | Original nicht abrufbar: ${String(x?.message ?? x).slice(0, 60)} | | |`); return; }
    const pdfs = ansicht.anhaenge.filter((a: any) => /\.pdf$/i.test(a.name) || /pdf/i.test(a.typ));
    if (!pdfs.length) { ohnePdf++; return; }

    const anhang = await pdfAnhaengeText(st as any);
    // Wie der Stundenlauf: Mailtext bis 3.000 Zeichen, danach der Text der PDF-Anhänge.
    const e: Element = {
      typ: 'mail', kennung: st.kennung, quelle: st.quelle, datum: st.datum, titel: ansicht.titel ?? st.titel,
      von: ansicht.von ?? st.von, text: `${String(ansicht.text ?? '').slice(0, 3000)}\n\n${anhang}`,
      anhaenge: ansicht.anhaenge.map((a: any) => a.name), messageId: st.messageId, threadIds: st.threadIds,
    };
    let antwort;
    try { antwort = await bewerteMitKi(e, { ...ohneVorgaenge, vorgaenge: vorgangsListeStart }, ki); }
    catch (x: any) { fehler++; zeilen.push(`| ${v.kurz ?? v.kennung} | ${st.kennung} | KI-Fehler: ${String(x?.message ?? x).slice(0, 60)} | | |`); return; }
    ein += antwort.tokensEin; aus += antwort.tokensAus;
    lesen += (antwort as any).cacheLesen ?? 0; schreiben += (antwort as any).cacheSchreiben ?? 0;
    const b = antwort.bewertung;
    if (!b) { fehler++; zeilen.push(`| ${v.kurz ?? v.kennung} | ${st.kennung} | KI nicht bewertbar | | |`); return; }
    bewertet++;

    const alt = st.bewertung as any;
    const fristAlt = (alt?.fakten?.fristen ?? []).map((f: any) => f.datum).join(',');
    const fristNeu = b.fakten.fristen.map((f) => f.datum).join(',');
    const aenderung: string[] = [];
    if ((alt?.objekt ?? null) !== (b.objekt ?? null)) aenderung.push(`Objekt ${alt?.objekt ?? '–'} → ${b.objekt ?? '–'}`);
    if (alt?.art !== b.art) aenderung.push(`Art ${alt?.art ?? '–'} → ${b.art}`);
    if (fristAlt !== fristNeu) aenderung.push(`Frist ${fristAlt || '–'} → ${fristNeu || '–'}`);
    const betraege = b.fakten.betraege.slice(0, 2).map((x) => x.betrag.toFixed(2)).join(' / ');
    let vorgangNeu = '';
    if (!v.objekt && !v.mandant && b.objekt) vorgangNeu = `Vorgang bekommt Objekt ${b.objekt}`;
    else if (v.objekt && b.objekt && v.objekt.toLowerCase() !== b.objekt.toLowerCase()) vorgangNeu = `⚠️ Vorgang hat ${v.objekt}, PDF sagt ${b.objekt} — nicht geändert`;
    zeilen.push(`| ${v.kurz ?? v.kennung} | ${st.kennung} | ${aenderung.join('; ') || 'unverändert'} | ${betraege} | ${vorgangNeu} |`);
    console.error(zeilen[zeilen.length - 1]);

    if (trocken) return;
    st.bewertung = b;
    st.begruendung = b.begruendung;
    (st as any).nachbewertet = zeit;
    if (!v.objekt && !v.mandant && b.objekt) v.objekt = b.objekt;
    Object.assign(v, vorgangsFrist(v.elemente.map((k) => s.elemente[k]), zeit, v.fristen));
    const juengstes = v.elemente.map((k) => s.elemente[k]?.datum ?? '').sort().slice(-1)[0] ?? '';
    if (v.status === 'offen' && b.relevant && st.datum >= juengstes) {
      v.vorschlag = b.vorschlag; v.naechsterSchritt = b.naechsterSchritt; v.begruendung = b.begruendung;
    }
    v.aktualisiert = zeit;
    beruehrt.add(v.kennung);
  }
  const arbeiter = async () => { while (naechste < ziele.length) await eine(ziele[naechste++]); };
  await Promise.all(Array.from({ length: GLEICHZEITIG }, arbeiter));

  if (!trocken) {
    const r = await sichereStand(ZUSTAND, s, { akteur: 'skript', quelle: 'sekretariat-nachbewertung' });
    await schreibeAbbild(ZUSTAND);
    console.error(`geschrieben: ${r.geschrieben}; zusammengeführt: ${r.zusammengefuehrt.join(', ') || '–'}`);
  }
  const usd = kostenUsd(ein, aus, lesen, schreiben);
  console.log([
    `## Nachbewertung ${trocken ? '(Trockenlauf)' : '(ausgeführt)'} — ${ziele.length} Mails in offenen Vorgängen geprüft`, '',
    `mit PDF neu bewertet: ${bewertet} · ohne PDF übersprungen: ${ohnePdf} · Fehler: ${fehler} · Vorgänge berührt: ${beruehrt.size} · KI ≈ ${usd} $`, '',
    '| Vorgang | Mail | Änderung der Bewertung | Beträge | Vorgang |', '|---|---|---|---|---|', ...zeilen,
  ].join('\n'));
} finally {
  await closePool();
}
