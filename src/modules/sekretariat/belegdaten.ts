/**
 * sekretariat/belegdaten — Rechnungsdaten beim ersten Lesen sichern (Owner 13.12.2026, Baustein 2).
 *
 * WARUM: Bei Holzmanufaktur R26.0234 war das PDF ein Scan ohne Text. Die KI kannte aus der Mail nur den
 * Nettobetrag 1.576,45 € und RECHNETE den Bruttobetrag aus: 1.876,08 € statt 1.875,98 €. Gebucht wurde eine
 * Zahl, die auf keinem Beleg steht. Drei Regeln verhindern das:
 *
 *   1. Eingebettete Rechnungsdaten zuerst: ZUGFeRD/Factur-X/XRechnung-XML im PDF (`pdfdetach`) ist die
 *      maschinenlesbare Wahrheit des Rechnungsstellers. Eine eigene ZUGFeRD-Datei aus Scans zu erzeugen
 *      brächte nichts — sie wäre nur so gut wie das Lesen davor.
 *   2. Scan ohne Text: die Seiten als Bild wörtlich abschreiben lassen (Claude-Bildeingabe, keine neue
 *      Software auf dem Server); ist auch das nicht möglich, heißt es „nicht lesbar“ und es wird nicht gebucht.
 *   3. Rechenprüfung, deterministisch: Der Bruttobetrag muss wörtlich im Beleg stehen (oder dem ZUGFeRD-
 *      Gesamtbetrag gleichen), und Netto + Umsatzsteuer = Brutto, wenn beide gelesen wurden. Sonst keine Buchung.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fetchWithTimeout } from '../../shared/utils/index.js';
import { SEK_MODELL, kostenUsd } from './ki.js';
import { abrechnungsSperre, vermerkeSperre, vermerkeErfolg, KiSperreFehler } from '../../shared/ki-sperre.js';

export type Lesart = 'zugferd' | 'text' | 'bild' | 'leer';

/** Kerndaten einer elektronischen Rechnung (ZUGFeRD/Factur-X/XRechnung, CII-Syntax). */
export interface EingebetteteRechnung {
  nummer: string | null; datum: string | null; lieferant: string | null;
  netto: number | null; ust: number | null; brutto: number | null; zahlbetrag: number | null; iban: string | null; faellig: string | null;
}

const zahl = (s: string | undefined | null): number | null => {
  if (s == null) return null;
  const n = Number(String(s).trim());
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
};
const tag102 = (s: string | undefined | null): string | null => {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(String(s ?? '').trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
};
/** Erstes Element mit diesem lokalen Namen (Namensraum-Präfix egal), Inhalt ohne Tags. */
const feld = (xml: string, name: string, innerhalb?: string): string | null => {
  let quelle = xml;
  if (innerhalb) {
    const b = new RegExp(`<(?:\\w+:)?${innerhalb}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${innerhalb}>`).exec(xml);
    if (!b) return null;
    quelle = b[1];
  }
  const m = new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${name}>`).exec(quelle);
  return m ? m[1].replace(/<[^>]+>/g, '').trim() : null;
};

/** CII-XML (ZUGFeRD 2.x, Factur-X, XRechnung CII) → Kerndaten. Rein, ohne Datei (getestet). */
export function zugferdAus(xml: string): EingebetteteRechnung | null {
  if (!/CrossIndustryInvoice/.test(xml)) return null;
  const summen = 'SpecifiedTradeSettlementHeaderMonetarySummation';
  return {
    nummer: feld(xml, 'ID', 'ExchangedDocument'),
    datum: tag102(feld(xml, 'DateTimeString', 'IssueDateTime')),
    lieferant: feld(xml, 'Name', 'SellerTradeParty'),
    netto: zahl(feld(xml, 'TaxBasisTotalAmount', summen)),
    ust: zahl(feld(xml, 'TaxTotalAmount', summen)),
    brutto: zahl(feld(xml, 'GrandTotalAmount', summen)),
    zahlbetrag: zahl(feld(xml, 'DuePayableAmount', summen)),
    iban: feld(xml, 'IBANID'),
    faellig: tag102(feld(xml, 'DateTimeString', 'DueDateDateTime')),
  };
}

/** Eingebettete Rechnungs-XML eines PDFs (pdfdetach, nur lesend in einem Wegwerfordner). */
export function eingebetteteRechnung(pdf: Buffer | Uint8Array): EingebetteteRechnung | null {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zugferd-'));
  try {
    const datei = path.join(dir, 'a.pdf');
    fs.writeFileSync(datei, pdf);
    const liste = spawnSync('pdfdetach', ['-list', datei], { timeout: 10_000, encoding: 'utf-8' });
    if (liste.error || liste.status !== 0) return null;
    /* Zeilen „1: factur-x.xml“; genommen wird die erste XML-Datei mit üblichem Namen, sonst die erste XML. */
    const namen = [...String(liste.stdout).matchAll(/^\s*(\d+):\s*(.+?\.xml)\s*$/gim)].map((m) => ({ nr: m[1], name: m[2] }));
    const wahl = namen.find((n) => /factur-x|zugferd|xrechnung/i.test(n.name)) ?? namen[0];
    if (!wahl) return null;
    const ziel = path.join(dir, 'r.xml');
    const s = spawnSync('pdfdetach', ['-save', wahl.nr, '-o', ziel, datei], { timeout: 10_000 });
    if (s.error || s.status !== 0 || !fs.existsSync(ziel)) return null;
    return zugferdAus(fs.readFileSync(ziel, 'utf-8'));
  } catch { return null; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** PDF-Seiten als PNG (pdftoppm, 110 dpi wie die Owner-Ansicht; höchstens `seiten`). */
export function seitenAlsBild(pdf: Buffer | Uint8Array, seiten = 3): Buffer[] {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seiten-'));
  try {
    fs.writeFileSync(path.join(dir, 'a.pdf'), pdf);
    const r = spawnSync('pdftoppm', ['-r', '110', '-png', '-f', '1', '-l', String(seiten), path.join(dir, 'a.pdf'), path.join(dir, 's')], { timeout: 60_000 });
    if (r.error) return [];
    return fs.readdirSync(dir).filter((f) => f.endsWith('.png')).sort().map((f) => fs.readFileSync(path.join(dir, f)));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** `auftrag` ersetzt die Rechnungs-Abschrift-Anweisung (z. B. für Fotos und Bildschirmfotos, 17.12.2026). */
export type BildLeser = (bilder: Buffer[], auftrag?: string) => Promise<{ text: string; kostenUsd: number }>;

/** Bildformat am Dateianfang (die API verlangt den richtigen media_type). */
export function bildTyp(b: Buffer): 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | null {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 6 && b.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
  if (b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

const ABSCHRIFT = [
  'Schreibe den Text dieser Rechnungsseiten wörtlich ab, Zeile für Zeile.',
  'Zahlen genau so, wie sie gedruckt sind (Tausenderpunkte, Komma, Vorzeichen) — nichts berechnen, nichts ergänzen, nichts runden.',
  'Unleserliche Stellen als [unleserlich]. Keine Erklärungen, nur der abgeschriebene Text.',
].join('\n');

/** Bildleser über die Anthropic-API (Bildeingabe), Antwort = reiner Text. */
export function anthropicBildLeser(apiKey: string, model = SEK_MODELL): BildLeser {
  return async (bilder, auftrag) => {
    const res = await fetchWithTimeout('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model, max_tokens: 8000, messages: [{ role: 'user', content: [
        ...bilder.map((b) => ({ type: 'image', source: { type: 'base64', media_type: bildTyp(b) ?? 'image/png', data: b.toString('base64') } })),
        { type: 'text', text: auftrag ?? ABSCHRIFT },
      ] }] }),
    }, 120_000);
    if (!res.ok) {
      const f = await res.text().catch(() => '');
      const sperre = abrechnungsSperre(res.status, f);
      if (sperre) { vermerkeSperre(sperre, 'bildleser'); throw new KiSperreFehler(sperre, `Anthropic Bild ${res.status}: ${f.slice(0, 160)}`); }
      throw new Error(`Anthropic Bild ${res.status}: ${f.slice(0, 160)}`);
    }
    vermerkeErfolg();
    const d: any = await res.json();
    const u = d?.usage ?? {};
    return {
      text: String((d?.content ?? []).find((b: any) => b?.type === 'text')?.text ?? ''),
      kostenUsd: kostenUsd(Number(u.input_tokens ?? 0), Number(u.output_tokens ?? 0), 0, 0),
    };
  };
}

/** Ablage der Bildabschriften (je PDF-Inhalt einmal; Schlüssel = SHA-256 der Datei). */
export const ABSCHRIFT_ABLAGE = path.join(os.homedir(), '.openclaw', 'workspace', 'artifacts', 'personal', 'sekretariat', 'bildabschrift');
/** Höchstens so viele neue Abschriften je Prozess (Stundenlauf) — nur Schutz gegen Endlosschleifen (Owner 22.12.2026). */
export const ABSCHRIFT_DECKEL = 1000;

/**
 * Text eines PDFs ohne Textebene über die Bildabschrift, mit Ablage je Dateiinhalt (Owner 17.12.2026: Bild-PDFs —
 * „Print To PDF“, Scans — wurden bei der Erkennung nicht gelesen; SWT 0001-ARV-2026-21568 landete deshalb im falschen
 * Vorgang). Gleiche Datei = gleicher Hash = keine zweite Abschrift, auch wenn sie als Scan und als Mailanhang kommt.
 */
let abschriftenNeu = 0;   // je Prozess, über alle Aufrufer (Stundenlauf = ein Prozess)
export function bildAbschrift(bildLeser: BildLeser, ablage = ABSCHRIFT_ABLAGE, deckel = ABSCHRIFT_DECKEL): (pdf: Buffer) => Promise<string> {
  return async (pdf) => {
    const hash = createHash('sha256').update(pdf).digest('hex');
    const datei = path.join(ablage, `${hash}.txt`);
    try { return fs.readFileSync(datei, 'utf-8'); } catch { /* noch nicht abgeschrieben */ }
    if (abschriftenNeu >= deckel) return '';
    const bilder = seitenAlsBild(pdf, 3);
    if (!bilder.length) return '';
    abschriftenNeu++;
    const r = await bildLeser(bilder);
    fs.mkdirSync(ablage, { recursive: true });
    fs.writeFileSync(datei, r.text);
    return r.text;
  };
}

const BILD_AUFTRAG = [
  'Dieses Bild kam als Datei oder Mailanhang ins Sekretariat (Foto, Bildschirmfoto, Scan).',
  'Erste Zeile: in einem Satz, was das Bild zeigt (z. B. „Bildschirmfoto einer Banking-App“, „Foto eines Serverschranks“).',
  'Danach jeden sichtbaren Text wörtlich, Zeile für Zeile; Zahlen genau wie gedruckt, nichts berechnen oder ergänzen.',
  'Unleserliche Stellen als [unleserlich]. Kein Text im Bild: nur die erste Zeile.',
].join('\n');

/** Bilder ab dieser Kantenlänge werden verkleinert (API-Grenze 8000 px, Empfehlung ≤ 1568 px; Fotos haben oft 4000 px). */
const BILD_KANTE = 1568;

/**
 * Inhalt einer Bilddatei (PNG, JPEG, GIF, WebP) über den Bildleser, mit Ablage je Dateiinhalt wie `bildAbschrift`
 * (KI-first 17.12.2026: 190 Bildschirmfotos und 40 Foto-Anhänge der 90-Tage-Probe blieben ungelesen und wurden
 * Prüfpositionen). Leer, wenn das Format unbekannt ist (HEIC) oder der Deckel erreicht ist — dann bleibt das Element
 * „nicht vollständig gelesen“.
 */
export function bildDateiText(bildLeser: BildLeser, ablage = ABSCHRIFT_ABLAGE, deckel = ABSCHRIFT_DECKEL): (bild: Buffer) => Promise<string> {
  return async (bild) => {
    if (!bildTyp(bild)) return '';
    const hash = createHash('sha256').update(bild).digest('hex');
    const datei = path.join(ablage, `${hash}.bild.txt`);
    try { return fs.readFileSync(datei, 'utf-8'); } catch { /* noch nicht gelesen */ }
    if (abschriftenNeu >= deckel) return '';
    const sharp = (await import('sharp')).default;
    /* Immer neu kodieren: verkleinert große Fotos, dreht nach EXIF und hält die 5-MB-Grenze der API ein. */
    const klein = await sharp(bild, { animated: false }).rotate()
      .resize({ width: BILD_KANTE, height: BILD_KANTE, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
    abschriftenNeu++;
    const r = await bildLeser([klein], BILD_AUFTRAG);
    fs.mkdirSync(ablage, { recursive: true });
    fs.writeFileSync(datei, r.text);
    return r.text;
  };
}

/** Ergebnis des ersten Lesens: Text für die Prüfung, Herkunft und ggf. die eingebetteten Daten. */
export interface Belegdaten { lesart: Lesart; text: string; eingebettet: EingebetteteRechnung | null; kostenUsd: number }

/** Mindestlänge, ab der ein PDF-Text als lesbar gilt (wie bisher in pruefeBeleg). */
export const TEXT_MIN = 40;

/**
 * Ein PDF lesen: ZUGFeRD (zusätzlich zum Text), sonst PDF-Text, sonst Bildabschrift, sonst „leer“.
 * `pdfText` wird übergeben, damit original.ts nicht hier importiert werden muss (und Tests ohne Poppler laufen).
 */
export async function pdfLesen(pdf: Buffer, pdfText: (b: Buffer) => string, bildLeser?: BildLeser): Promise<Belegdaten> {
  const eingebettet = eingebetteteRechnung(pdf);
  const text = pdfText(pdf);
  if (eingebettet) return { lesart: 'zugferd', text: `${eingebettetText(eingebettet)}\n\n${text}`, eingebettet, kostenUsd: 0 };
  if (text.replace(/\s+/g, ' ').trim().length >= TEXT_MIN) return { lesart: 'text', text, eingebettet: null, kostenUsd: 0 };
  if (!bildLeser) return { lesart: 'leer', text, eingebettet: null, kostenUsd: 0 };
  const bilder = seitenAlsBild(pdf);
  if (!bilder.length) return { lesart: 'leer', text, eingebettet: null, kostenUsd: 0 };
  const r = await bildLeser(bilder);
  const lesbar = r.text.replace(/\s+/g, ' ').trim().length >= TEXT_MIN;
  return { lesart: lesbar ? 'bild' : 'leer', text: r.text, eingebettet: null, kostenUsd: r.kostenUsd };
}

const de = (n: number) => n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function eingebettetText(r: EingebetteteRechnung): string {
  return ['Eingebettete Rechnungsdaten (ZUGFeRD/XRechnung):',
    r.nummer && `Rechnungsnummer ${r.nummer}`, r.datum && `Rechnungsdatum ${r.datum}`, r.lieferant && `Lieferant ${r.lieferant}`,
    r.netto != null && `Netto ${de(r.netto)} EUR`, r.ust != null && `Umsatzsteuer ${de(r.ust)} EUR`, r.brutto != null && `Brutto ${de(r.brutto)} EUR`,
    r.zahlbetrag != null && `Zahlbetrag ${de(r.zahlbetrag)} EUR`, r.faellig && `fällig ${r.faellig}`,
  ].filter(Boolean).join('\n');
}

/** Schreibweisen eines Betrags im Beleg: 1.875,98 · 1875,98 · 1,875.98 · 1875.98. */
export function betragsFormen(b: number): string[] {
  const [ganz, nach] = Math.abs(b).toFixed(2).split('.');
  const tausend = (t: string) => ganz.replace(/\B(?=(\d{3})+(?!\d))/g, t);
  return [...new Set([`${tausend('.')},${nach}`, `${ganz},${nach}`, `${tausend(',')}.${nach}`, `${ganz}.${nach}`, `${tausend(' ')},${nach}`])];
}

/** Steht der Betrag wörtlich im Text (nicht als Teil einer längeren Zahl)? */
export function betragImText(b: number, text: string): boolean {
  const t = String(text ?? '');
  return betragsFormen(b).some((f) => {
    for (let i = t.indexOf(f); i >= 0; i = t.indexOf(f, i + 1)) {
      const vor = t[i - 1] ?? ' ';
      const nach = t[i + f.length] ?? ' ';
      if (!/[\d.,]/.test(vor) && !/\d/.test(nach)) return true;
    }
    return false;
  });
}

/**
 * Rechenprüfung einer gelesenen Rechnung. Liefert den Grund, warum NICHT gebucht werden darf, oder null.
 * ZUGFeRD: Brutto muss Gesamt- oder Zahlbetrag der XML sein. Sonst: Brutto wörtlich im Text; Netto + USt = Brutto,
 * wenn beide genannt sind (und dann auch beide wörtlich im Text).
 */
export function rechenpruefung(g: { brutto: number; netto?: number | null; ust?: number | null }, d: Pick<Belegdaten, 'lesart' | 'text' | 'eingebettet'>): string | null {
  if (d.lesart === 'leer') return 'Beleg nicht lesbar (Scan ohne Text, Bild nicht lesbar) — Betrag bitte am Original prüfen';
  if (d.eingebettet && (d.eingebettet.brutto != null || d.eingebettet.zahlbetrag != null)) {
    const ok = [d.eingebettet.brutto, d.eingebettet.zahlbetrag].some((x) => x != null && Math.abs(x - g.brutto) < 0.005);
    return ok ? null : `Bruttobetrag ${de(g.brutto)} € weicht von den eingebetteten Rechnungsdaten ab (${de(d.eingebettet.brutto ?? d.eingebettet.zahlbetrag!)} €)`;
  }
  if (!betragImText(g.brutto, d.text)) return `Bruttobetrag ${de(g.brutto)} € steht nicht im Beleg — nicht gebucht (berechnet statt gelesen?)`;
  if (typeof g.netto === 'number' && typeof g.ust === 'number' && g.netto > 0) {
    if (Math.abs(g.netto + g.ust - g.brutto) > 0.011) return `Netto ${de(g.netto)} + USt ${de(g.ust)} ergibt nicht Brutto ${de(g.brutto)} €`;
  }
  return null;
}
