#!/usr/bin/env bun
/**
 * zwillingssuche — Zwillingsvorgänge im Sekretariatsbestand finden (Auftrag ki-mac-zwillingssuche-bestand, 24.12.2026).
 * NUR LESEN: keine Änderung an Vorgängen oder Elementen; Arbeitsdaten nur unter artifacts/personal/sekretariat/zwillingssuche/.
 *
 *   bun run scripts/zwillingssuche.ts lesen [--nochmal]  # Texte aller Elemente aller Vorgänge holen (Mail, PDF-Anhänge, PDF-Dokumente)
 *   bun run scripts/zwillingssuche.ts nummern      # gespeicherte Nummern übernehmen, Rest vom lokalen Modell (lokal:frei, Denken aus)
 *   bun run scripts/zwillingssuche.ts gruppen      # Gegenprobe (wörtlich im Text) und Gruppen ohne Modell → gruppen.json
 *
 * Jeder Schritt setzt fort, wo er aufgehört hat (eine Datei je Element). Gegenprobe und Gruppenbildung sind rein
 * programmatisch (Funktionen unten, getestet in __tests__/zwillingssuche.test.ts).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ABLAGE = path.join(os.homedir(), '.openclaw/workspace/artifacts/personal/sekretariat/zwillingssuche');
const Z = path.join(os.homedir(), '.openclaw/workspace/artifacts/personal/sekretariat');

/** Arten, die naturgemäß mehrere Vorgänge verbinden: nur schwacher Hinweis, keine Gruppe (Auftrag Schritt 4). */
export const SCHWACHE_ARTEN = new Set(['kunde', 'vertrag', 'konto', 'zaehler', 'steuer', 'mandat', 'mitglied', 'versicherung', 'objekt', 'iban', 'projekt']);
/** Ab so vielen Vorgängen bezeichnet eine Nummer keine einzelne Sache mehr (Kunden-, Objekt-, Projektnummer): nur Hinweis. */
export const HAEUFIG_AB = 5;
export const ARTEN = ['rechnung', 'bestellung', 'auftrag', 'buchung', 'ticket', 'aktenzeichen', 'beleg', 'transaktion', 'lieferung', 'angebot',
  'kunde', 'vertrag', 'konto', 'zaehler', 'steuer', 'mandat', 'mitglied', 'versicherung', 'objekt', 'iban', 'sonstige'] as const;

/** Art aus einer gespeicherten Nummernzeile („Bestellnummer 2071453803“, „Rechnungs-Nr. RE-1234“). */
export function artAusBezeichnung(t: string): string {
  const s = t.toLowerCase();
  const r: Array<[RegExp, string]> = [
    [/iban/, 'iban'], [/kunden|debitor|kd\.?-?nr/, 'kunde'], [/vertrag|police|versicherungsschein|vers\.-?nr/, 'vertrag'],
    [/konto|kreditkarte|karte/, 'konto'], [/zähler|zaehler|messstelle|malo|melo/, 'zaehler'], [/steuer|ust|finanzamt/, 'steuer'],
    [/mandat|gläubiger/, 'mandat'], [/mitglied/, 'mitglied'],
    [/rechnung|invoice|faktur|beleg-?nr|gutschrift/, 'rechnung'], [/bestell|order/, 'bestellung'], [/auftrag/, 'auftrag'],
    [/buchung|booking|reservierung|pnr|flug/, 'buchung'], [/ticket|vorgangs?nummer|case|fall/, 'ticket'],
    [/aktenzeichen|az\.|geschäftszeichen|zeichen/, 'aktenzeichen'], [/transaktion|paypal|zahlung|referenz/, 'transaktion'],
    [/liefer|sendung|tracking/, 'lieferung'], [/angebot/, 'angebot'],
  ];
  for (const [m, a] of r) if (m.test(s)) return a;
  return 'sonstige';
}

/** Art aus der Form der Nummer (ohne Modell): Gläubiger-ID, Mess-/Marktlokation, Zähler, Fahrgestell, IBAN. */
export function artAusForm(nummer: string): string | null {
  const k = schluessel(nummer);
  if (/^[A-Z]{2}\d{2}[A-Z0-9]{3}0{3,}\d+$/.test(k)) return 'mandat';            // Gläubiger-ID DE16SWT00000678099
  if (/^DE\d{11}[A-Z0-9]{20}$/.test(k)) return 'zaehler';                      // Messlokations-ID (33 Zeichen)
  if (/^\d[A-Z]{3}\d{8,}$/.test(k) || /^99\d{11}$/.test(k) || /^5\d{10}$/.test(k)) return 'zaehler'; // Zähler, BDEW-Code, Marktlokation
  if (/^[A-HJ-NPR-Z0-9]{3}ZZZ[A-HJ-NPR-Z0-9]{11}$/.test(k)) return 'objekt';      // Fahrgestellnummer (europäisch, ZZZ)
  if (/^DE\d{20}$/.test(k)) return 'iban';
  if (/^(CH|DE|US|LU|IE|FR|NL|AT|GB)[A-Z0-9]{9}\d$/.test(k) && /\d{6}/.test(k)) return 'konto';      // ISIN (Wertpapier)
  if (/^756\.?\d{4}\.?\d{4}\.?\d{2}/.test(nummer.trim()) || /^\d{2} ?\d{6} ?[A-Z] ?\d{3}$/.test(nummer.trim())) return 'versicherung'; // AHV-, Rentenversicherungsnummer
  return null;
}

/** Wörter direkt vor der Nummer im Text → Art; das nächstgelegene Wort gewinnt. „zugang“ = Zugangsdaten, nie verwenden. */
const KONTEXT: Array<[RegExp, string]> = [
  [/\bpin\b|passwort|kennwort|zugangscode|zugangsdaten/g, 'zugang'],
  [/marktlokation|messlokation|zählernummer|zaehlernummer|zähler-?nr|messstellenbetreiber|netzbetreiber|codenr|zählpunkt|abnahmestelle/g, 'zaehler'],
  [/objekt|liegenschaft|roll no/g, 'objekt'], [/projekt/g, 'projekt'], [/depot|kundenkonto|konto-?nr|kontonummer/g, 'konto'],
  [/mandat|gläubiger/g, 'mandat'], [/\bhrb\b|handelsregister|weee|\bvat\b|ust-?id|steuernummer|steuer-?nr/g, 'steuer'],
  [/versicherungsnummer|vers\.-?nr|versicherungsschein|versicherungsvertrag|police/g, 'versicherung'], [/kundennummer|kunden-?nr|kd\.?-?nr|porsche id/g, 'kunde'],
  [/vertragsnummer|vertrags-?nr|vertragskonto/g, 'vertrag'],
  [/aktenzeichen|\baz\b|\bur nr|uvz/g, 'aktenzeichen'], [/rechnung|invoice|faktura|\bre\b|folio/g, 'rechnung'],
  [/bestell|\border\b/g, 'bestellung'], [/auftrag/g, 'auftrag'], [/buchung|booking|confirmation|reservierung/g, 'buchung'],
  [/transaktion|(?<![a-zäöü])referenz/g, 'transaktion'], [/sendung|tracking|liefer/g, 'lieferung'],
];
export function artAusKontext(nummer: string, text: string): string | null {
  const t = text.replace(/\s+/g, ' ');
  const i = t.toUpperCase().indexOf(nummer.replace(/\s+/g, ' ').toUpperCase());
  if (i < 0) return null;
  const vor = t.slice(Math.max(0, i - 45), i).toLowerCase();
  let best: [number, string] | null = null;
  for (const [re, art] of KONTEXT) for (const m of vor.matchAll(re)) if (!best || m.index! > best[0]) best = [m.index!, art];
  return best?.[1] ?? null;
}

/** Nummer aus einer gespeicherten Nummernzeile: das längste Stück mit Ziffern (Bezeichnung davor fällt weg). */
export function nummerAusBezeichnung(t: string): string | null {
  const teile = t.split(/[\s:;,()]+/).filter((x) => /\d/.test(x) && x.replace(/[^0-9]/g, '').length >= 3);
  if (!teile.length) return null;
  return teile.sort((a, b) => b.length - a.length)[0].replace(/[.\-/]+$/, '');
}

/** Vergleichsform: Großschrift, ohne Leerzeichen. */
export const norm = (s: string) => s.toUpperCase().replace(/\s+/g, '');
/** Gruppenschlüssel einer Nummer: zusätzlich ohne Trenner (RE-2026/123 = RE2026123). */
export const schluessel = (s: string) => norm(s).replace(/[^A-Z0-9]/g, '');

/** Gegenprobe (Auftrag Schritt 3): zählt nur, wenn die Nummer wörtlich im gelesenen Text steht (Leerzeichen und Groß/klein egal). */
export function stehtImText(nummer: string, text: string): boolean {
  const n = norm(nummer);
  return n.length >= 3 && norm(text).includes(n);
}

/** Taugt die Nummer als Erkennungszeichen? Mindestens 5 Ziffern oder 6 Zeichen mit 3 Ziffern; kein Datum, kein Betrag, keine PLZ allein. */
export function taugt(nummer: string): boolean {
  const k = schluessel(nummer);
  const ziffern = k.replace(/[^0-9]/g, '').length;
  if (/^\d{1,2}[.\-/]\d{1,2}[.\-/]\d{2,4}$/.test(nummer.trim()) || /^\d{4}-\d{2}-\d{2}/.test(nummer.trim())) return false;
  if (/^\d+[.,]\d{2}$/.test(nummer.trim())) return false;
  if (/^\d{5}$/.test(k)) return false;
  return ziffern >= 5 || (k.length >= 6 && ziffern >= 3);
}

/** Aussteller-Schlüssel: Mail-Domain ohne Subdomain bzw. Name in Kleinschrift ohne Rechtsform. */
export function ausstellerSchluessel(a: string | null | undefined): string {
  const s = String(a ?? '').toLowerCase().trim();
  if (!s) return '';
  const dom = s.match(/@([a-z0-9.-]+)/)?.[1] ?? (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s) ? s : null);
  if (dom) { const t = dom.split('.'); return t.slice(-2)[0]; }
  return s.replace(/\b(gmbh|ag|kg|se|co|inc|ltd|llc|ohg|ug|e\.?v\.?|mbh|&)\b/g, '').replace(/[^a-z0-9äöüß]+/g, '').slice(0, 24);
}

export interface Fund { vorgang: string; element: string; nummer: string; art: string; aussteller: string; quelle: 'gespeichert' | 'modell'; fundstelle: string }
export interface Gruppe { nummer: string; art: string; aussteller: string; sicherheit: 'hoch' | 'mittel'; vorgaenge: string[]; funde: Fund[] }

/**
 * Gruppen ohne Modell (Auftrag Schritt 4): gleiche geprüfte Nummer + gleicher Aussteller in mindestens zwei Vorgängen.
 * hoch: alle Funde mit demselben Aussteller; mittel: gleiche Nummer, Aussteller nur teils bekannt oder verschieden geschrieben.
 * Schwache Arten bilden keine Gruppe, sondern Hinweise.
 */
export function bildeGruppen(funde: Fund[]): { gruppen: Gruppe[]; hinweise: Gruppe[] } {
  const nachNummer = new Map<string, Fund[]>();
  for (const f of funde) { const k = schluessel(f.nummer); if (!nachNummer.has(k)) nachNummer.set(k, []); nachNummer.get(k)!.push(f); }
  const gruppen: Gruppe[] = []; const hinweise: Gruppe[] = [];
  for (const [k, fs0] of nachNummer) {
    const vg = [...new Set(fs0.map((f) => f.vorgang))];
    if (vg.length < 2) continue;
    const schwach = fs0.filter((f) => SCHWACHE_ARTEN.has(f.art)).length >= fs0.length / 2 || vg.length >= HAEUFIG_AB;
    const aus = [...new Set(fs0.map((f) => f.aussteller).filter(Boolean))];
    /* Aussteller je Vorgang: verschiedene Aussteller ohne Überschneidung → keine Zwillinge (zufällig gleiche Nummer). */
    const jeVorgang = vg.map((v) => new Set(fs0.filter((f) => f.vorgang === v).map((f) => f.aussteller).filter(Boolean)));
    const bekannt = jeVorgang.filter((s) => s.size > 0);
    const gemeinsam = bekannt.length ? [...bekannt[0]].filter((a) => bekannt.every((s) => s.has(a))) : [];
    let sicherheit: 'hoch' | 'mittel' | null;
    if (bekannt.length === vg.length && gemeinsam.length) sicherheit = 'hoch';
    else if (bekannt.length < 2 || gemeinsam.length) sicherheit = 'mittel';
    /* Verschiedene Aussteller-Schreibweisen (PayPal-Beleg zur Händlerrechnung): nur bei langer Nummer, sonst Zufall. */
    else if (k.length >= 8) sicherheit = 'mittel';
    else sicherheit = null;
    if (!sicherheit) continue;
    const art = mehrheit(fs0.map((f) => f.art));
    const g: Gruppe = { nummer: fs0.sort((a, b) => b.nummer.length - a.nummer.length)[0].nummer, art, aussteller: gemeinsam[0] ?? aus[0] ?? '',
      sicherheit, vorgaenge: vg, funde: fs0 };
    (schwach ? hinweise : gruppen).push(g);
  }
  const rang = (g: Gruppe) => (g.sicherheit === 'hoch' ? 0 : 1);
  gruppen.sort((a, b) => rang(a) - rang(b) || b.funde.length - a.funde.length);
  return { gruppen, hinweise };
}
const mehrheit = (xs: string[]) => { const c = new Map<string, number>(); for (const x of xs) c.set(x, (c.get(x) ?? 0) + 1); return [...c].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'sonstige'; };

/** Modellantwort lesen: {"nummern":[{"nummer","art","aussteller"}]} — tolerant gegenüber Codezäunen. */
export function leseAntwort(t: string): Array<{ nummer: string; art: string; aussteller: string }> | null {
  const s = t.replace(/^```(json)?/m, '').replace(/```\s*$/m, '').trim();
  try {
    const d = JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1));
    if (!Array.isArray(d?.nummern)) return null;
    return d.nummern.filter((x: any) => x && typeof x.nummer === 'string' && x.nummer.trim())
      .map((x: any) => ({ nummer: String(x.nummer).trim(), art: ARTEN.includes(x.art) ? x.art : 'sonstige', aussteller: String(x.aussteller ?? '').trim() }));
  } catch { return null; }
}

export const SYSTEM = [
  'Du liest ein Dokument oder eine Mail und gibst alle Kennnummern zurück, die eine bestimmte Sache bezeichnen:',
  'Rechnungs-, Beleg-, Gutschrift-, Bestell-, Auftrags-, Buchungs-, Reservierungs-, Ticket-, Vorgangs-, Liefer-/Sendungs-, Angebots-,',
  'Transaktions-, Kunden-, Vertrags-, Versicherungsschein-, Konto-, Zähler-, Steuer-, Mandats-, Mitgliedsnummern und Aktenzeichen.',
  'Keine Telefonnummern, Postleitzahlen, Hausnummern, Datumsangaben, Beträge, Bankleitzahlen, Uhrzeiten.',
  'Schreibe jede Nummer genau so ab, wie sie im Text steht. Erfinde nichts; ist keine Nummer da, gib eine leere Liste.',
  `art ist eines von: ${ARTEN.join(', ')}.`,
  'aussteller ist die Firma oder Behörde, die die Nummer vergeben hat (z. B. der Rechnungssteller), so wie im Text genannt.',
  'Antworte nur mit JSON: {"nummern":[{"nummer":"…","art":"…","aussteller":"…"}]}',
].join('\n');

// ---------------------------------------------------------------- Ablauf (nur wenn direkt aufgerufen)
const datei = (teil: string, kennung: string, endung: string) => path.join(ABLAGE, teil, `${kennung.replace(/[^a-zA-Z0-9-]/g, '_')}.${endung}`);

const NOCHMAL = process.argv.includes('--nochmal');
const IMAP = new Set(['yahoo', 'gmail', 'gmx']);
/** Pause vor jedem IMAP-Abruf: Yahoo verweigert bei dichter Folge den TLS-Handschlag (Befund 24.12.2026). */
const IMAP_PAUSE_MS = Number(process.env.ZW_IMAP_PAUSE_MS ?? 4000);

async function lesen() {
  const { ladeStand } = await import('../src/modules/sekretariat/speicher.js');
  const { originalAnsicht, originalDatei, pdfText, pdfAnhaengeText } = await import('../src/modules/sekretariat/original.js');
  const s: any = await ladeStand(Z);
  fs.mkdirSync(path.join(ABLAGE, 'texte'), { recursive: true });
  const els = new Set<string>(s.vorgaenge.flatMap((v: any) => v.elemente ?? []));
  let neu = 0, da = 0, leer = 0, fehler = 0;
  const t0 = Date.now();
  for (const k of els) {
    const ziel = datei('texte', k, 'json');
    /* `--nochmal`: Elemente, deren Abruf scheiterte (Yahoo bricht bei schneller Folge die TLS-Verbindung ab), erneut lesen. */
    if (fs.existsSync(ziel) && !(NOCHMAL && /^Original/.test(JSON.parse(fs.readFileSync(ziel, 'utf-8')).grund ?? ''))) { da++; continue; }
    const e = s.elemente[k];
    if (e && IMAP.has(e.quelle)) await new Promise((r) => setTimeout(r, IMAP_PAUSE_MS));
    if (!e) { fs.writeFileSync(ziel, JSON.stringify({ kennung: k, fehler: 'Element fehlt', text: '' })); fehler++; continue; }
    let text = '', grund = '';
    /* Ein hängender Abruf (großer Anhang, Graph ohne Antwort) hält sonst den ganzen Lauf an: höchstens 3 min je Element. */
    const frist = new Promise<never>((_, nein) => setTimeout(() => nein(new Error('Zeitüberschreitung 3 min')), 180_000));
    try {
      await Promise.race([frist, (async () => {
      if (e.typ === 'mail') {
        const a = await originalAnsicht(e);
        const pdf = a.anhaenge.some((x: any) => /\.pdf$/i.test(x.name) || /pdf/i.test(x.typ)) ? await pdfAnhaengeText(e, { maxDateien: 20, seiten: 40 }).catch(() => '') : '';
        text = `${a.titel ?? e.titel}\n${a.von ?? e.von ?? ''}\n\n${a.text ?? ''}${pdf ? `\n\n${pdf}` : ''}`;
      } else {
        /* Belegdatensatz des Stundenlaufs, wenn vorhanden (nur lesen, nie schreiben). */
        const bd = path.join(Z, 'belegdaten', `${k.replace(/[^a-z0-9-]/gi, '')}.json`);
        if (fs.existsSync(bd)) text = JSON.parse(fs.readFileSync(bd, 'utf-8')).text ?? '';
        if (!text.trim()) { const d = await originalDatei(e); text = /\.pdf$/i.test(d.name) ? pdfText(d.inhalt, 40) : ''; if (!text.trim()) grund = `kein Text (${path.extname(d.name) || 'ohne Endung'})`; }
        text = `${e.titel}\n\n${text}`;
      }
      })()]);
    } catch (x: any) { grund = `Original: ${String(x?.message ?? x).slice(0, 100)}`; text = e.titel ?? ''; fehler++; }
    if (grund && !/^Original/.test(grund)) leer++;
    fs.writeFileSync(ziel, JSON.stringify({ kennung: k, typ: e.typ, quelle: e.quelle, von: e.von ?? '', titel: e.titel, datum: e.datum, grund, text }));
    neu++;
    if (neu % 50 === 0) console.error(`${new Date().toISOString()} gelesen ${neu} neu, ${da} vorhanden, ${leer} ohne Text, ${fehler} Fehler`);
  }
  console.log(JSON.stringify({ elemente: els.size, neu, vorhanden: da, ohneText: leer, fehler, sekunden: Math.round((Date.now() - t0) / 1000) }));
}

async function nummern() {
  const { ladeStand } = await import('../src/modules/sekretariat/speicher.js');
  const { lokalUrl } = await import('../src/modules/sekretariat/regression-lokal.js');
  const s: any = await ladeStand(Z);
  const url = lokalUrl(undefined, path.join(import.meta.dir, '..'));
  fs.mkdirSync(path.join(ABLAGE, 'nummern'), { recursive: true });
  const els = [...new Set<string>(s.vorgaenge.flatMap((v: any) => v.elemente ?? []))];
  const t0 = Date.now(); let modell = 0, gesp = 0, da = 0, kaputt = 0;
  for (const k of els) {
    const ziel = datei('nummern', k, 'json');
    if (fs.existsSync(ziel)) { da++; continue; }
    const e = s.elemente[k];
    const gespeichert: string[] = (e?.bewertung?.fakten?.nummern ?? []).map(String).filter((x: string) => x.trim());
    if (gespeichert.length) {
      fs.writeFileSync(ziel, JSON.stringify({ kennung: k, quelle: 'gespeichert', roh: gespeichert,
        nummern: gespeichert.map((z) => ({ nummer: nummerAusBezeichnung(z) ?? z, art: artAusBezeichnung(z), aussteller: e?.von ?? '', bezeichnung: z })) }));
      gesp++; continue;
    }
    const tf = datei('texte', k, 'json');
    const t = fs.existsSync(tf) ? JSON.parse(fs.readFileSync(tf, 'utf-8')) : null;
    const text = String(t?.text ?? '').slice(0, 24_000);
    if (!text.trim()) { fs.writeFileSync(ziel, JSON.stringify({ kennung: k, quelle: 'modell', nummern: [], grund: 'kein Text' })); continue; }
    const start = Date.now(); let antwort = '', fehler = '';
    for (let v = 1; v <= 2 && !antwort; v++) {
      try {
        const r = await fetch(`${url}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10 * 60_000),
          body: JSON.stringify({ model: 'frei', stream: false, think: false, keep_alive: '30m', format: 'json', options: { num_predict: 2000, temperature: 0 },
            messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: `Absender/Quelle: ${t.von || t.quelle}\nTitel: ${t.titel}\n\n${text}` }] }) });
        if (!r.ok) { fehler = `HTTP ${r.status}`; continue; }
        antwort = String((await r.json())?.message?.content ?? '');
      } catch (x: any) { fehler = String(x?.message ?? x).slice(0, 100); }
    }
    const n = leseAntwort(antwort);
    if (!n) kaputt++;
    fs.writeFileSync(ziel, JSON.stringify({ kennung: k, quelle: 'modell', ms: Date.now() - start, roh: antwort.slice(0, 4000), fehler: n ? '' : (fehler || 'kein JSON'), nummern: n ?? [] }));
    modell++;
    if (modell % 25 === 0) console.error(`${new Date().toISOString()} Modell ${modell}, gespeichert übernommen ${gesp}, vorhanden ${da}, ohne JSON ${kaputt}`);
  }
  console.log(JSON.stringify({ elemente: els.length, modell, gespeichert: gesp, vorhanden: da, ohneJson: kaputt, sekunden: Math.round((Date.now() - t0) / 1000) }));
}

async function gruppen() {
  const { ladeStand } = await import('../src/modules/sekretariat/speicher.js');
  const s: any = await ladeStand(Z);
  const funde: Fund[] = []; const verworfen: any[] = []; let gefunden = 0, untauglich = 0, zugang = 0;
  const ohneNummer: string[] = [];
  const zusammengefuehrt = s.vorgaenge.filter((v: any) => v.zusammengefuehrtIn).map((v: any) => v.kennung);
  /* Zusammengeführte Vorgänge zählen als ihr Ziel: eine schon zusammengeführte Doppelung ist kein offener Zwilling. */
  const ziel = (k: string) => { const seen = new Set<string>(); let v = s.vorgaenge.find((x: any) => x.kennung === k);
    while (v?.zusammengefuehrtIn && !seen.has(v.kennung)) { seen.add(v.kennung); const n = s.vorgaenge.find((x: any) => x.kennung === v.zusammengefuehrtIn); if (!n) break; v = n; }
    return v?.kennung ?? k; };
  for (const v of s.vorgaenge) {
    let vgFunde = 0;
    for (const k of v.elemente ?? []) {
      const nf = datei('nummern', k, 'json'); const tf = datei('texte', k, 'json');
      if (!fs.existsSync(nf)) continue;
      const n = JSON.parse(fs.readFileSync(nf, 'utf-8')); const t = fs.existsSync(tf) ? JSON.parse(fs.readFileSync(tf, 'utf-8')) : { text: '' };
      for (const x of n.nummern ?? []) {
        gefunden++;
        if (!taugt(x.nummer)) { untauglich++; continue; }
        if (!stehtImText(x.nummer, t.text ?? '')) { verworfen.push({ vorgang: v.kennung, element: k, quelle: n.quelle, nummer: x.nummer, art: x.art, textDa: !!String(t.text ?? '').trim() }); continue; }
        const art = artAusForm(x.nummer) ?? artAusKontext(x.nummer, t.text ?? '') ?? x.art;
        if (art === 'zugang') { zugang++; continue; }
        const fundstelle = `${t.typ === 'mail' ? 'Mail' : 'Dokument'} ${k} „${String(t.titel ?? '').slice(0, 60)}“`;
        funde.push({ vorgang: ziel(v.kennung), element: k, nummer: x.nummer, art, aussteller: ausstellerSchluessel(n.quelle === 'gespeichert' ? (t.typ === 'mail' ? t.von : '') : (x.aussteller || (t.typ === 'mail' ? t.von : ''))), quelle: n.quelle, fundstelle });
        vgFunde++;
      }
    }
    if (!vgFunde && !v.zusammengefuehrtIn) ohneNummer.push(v.kennung);
  }
  const { gruppen: g, hinweise } = bildeGruppen(funde);
  fs.writeFileSync(path.join(ABLAGE, 'gruppen.json'), JSON.stringify({ zeit: new Date().toISOString(), vorgaenge: s.vorgaenge.length, zusammengefuehrt,
    gefunden, untauglich, zugang, verworfen, funde: funde.length, gruppen: g, hinweise, ohneNummer }, null, 1));
  console.log(JSON.stringify({ vorgaenge: s.vorgaenge.length, gefunden, untauglich, zugang, verworfen: verworfen.length, geprueft: funde.length, gruppen: g.length, hinweise: hinweise.length, ohneNummer: ohneNummer.length }));
}

if (import.meta.main) {
  const schritt = process.argv[2];
  const f = { lesen, nummern, gruppen }[schritt as 'lesen'];
  if (!f) { console.error('Schritt: lesen | nummern | gruppen'); process.exit(2); }
  f().then(async () => { try { (await import('../src/shared/db/index.js')).closePool?.(); } catch { /* ohne DB */ } process.exit(0); },
    (x) => { console.error(x); process.exit(1); });
}
