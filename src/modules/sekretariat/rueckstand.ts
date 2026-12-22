/**
 * sekretariat/rueckstand — Rückstand „🔎 zu prüfen“ von der KI abarbeiten (Owner-Freigabe 19.12.2026 06:54:
 * „Freigegeben, bauen – Rückstand „zu prüfen“ von der KI abarbeiten, mir nur echt offene Fälle zeigen“).
 *
 * Je Eintrag (Original vollständig gelesen; Gesundheitspost seit 22.12.2026 wie jede Post) sieht die KI die Akte (Kandidaten-Vorgänge auch
 * erledigt/ruhend), passende Bankumsätze, gesendete Mails an den Absender, den Kontakt und passende Owner-Korrekturen
 * und ordnet ein:
 *   erledigt — überholt/erledigt mit Fundstelle (Vorgang weiter, Zahlung belegt, Antwort gesendet, Termin vorbei)
 *   still    — Werbung, Newsletter, Benachrichtigung ohne Handlungsbedarf, persönliche Post ohne Bitte/Frist/Zusage
 *   offen    — heute echt offen (Frist, Zahlung, Antwort, Entscheidung), mit Dringlichkeit und „was ist zu tun“
 *   unklar   — bleibt sichtbar mit Grund
 * Sicherheitsnetz (Punkt 4): Ein Netz-Treffer (Frist/Betrag/Behörde/Bank) wird nur mit belegter Erledigung still — sonst
 * bleibt er sichtbar. Nichts wird gebucht, kein Entwurf, keine Mail; nur Einordnung und Zuordnung als Information
 * (ohne Wecken). Jede Einordnung wird als Korrektur-taugliche Bewertung gespeichert (`rueckstand-bewertungen.jsonl`),
 * nicht als Owner-Korrektur.
 */
import fs from 'node:fs';
import path from 'node:path';
import { getClient } from '../../shared/db/index.js';
import { schreibeElementZeileIn, schreibeVorgangZeileIn } from './speicher.js';
import type { ElementStand, Vorgang } from './lauf.js';

export const RUECKSTAND_QUELLE = 'KI-Rückstand 19.12.2026';
export type Kategorie = 'erledigt' | 'still' | 'offen' | 'unklar';
export type Fundart = 'vorgang' | 'zahlung' | 'gesendet' | 'termin' | 'inhalt' | 'keine';

export interface Urteil {
  kategorie: Kategorie;
  /** werbung | newsletter | benachrichtigung | persoenlich | ueberholt | erledigt | frist | zahlung | antwort | entscheidung | sonstiges */
  unterart: string;
  begruendung: string;
  /** Beleg der Einordnung: Art + Text (z. B. „zahlung: 25.11.2026 −78,90 € Vodafone“) */
  fundart: Fundart;
  fundstelle: string;
  /** bestehender Vorgang (Kennung), zu dem der Eintrag gehört (Information bei erledigt, Vorschlag bei offen) */
  vorgang: string | null;
  /** nur offen: Vorschlag für einen neuen Vorgang */
  neuerVorgang: { titel: string; objekt: string | null } | null;
  /** nur offen: 1 = heute/überfällig, 2 = diese Woche, 3 = später */
  dringlichkeit: 1 | 2 | 3 | null;
  /** nur offen: ein Satz „was ist zu tun“ */
  wasTun: string | null;
  frist: string | null;
}

export const SYSTEM = [
  'Du bist das Sekretariat von Jürgen Bickel (Owner, Unternehmer und Vermieter in Tuttlingen). Du arbeitest einen Rückstand ab: Post (Mails, Dokumente), die bisher keinem Vorgang zugeordnet ist und als „zu prüfen“ vor dem Owner liegt. Ziel: Der Owner soll nur echt offene Fälle sehen.',
  'Ordne EINEN Eintrag in genau eine Kategorie ein:',
  '- "erledigt": Die Sache ist erledigt oder überholt und das ist BELEGT: ein Vorgang dazu existiert und ist weiter (Stand/nächster Schritt zeigt es), die Zahlung steht in den Bankumsätzen, die Antwort wurde gesendet, oder der Termin/die Veranstaltung ist vorbei und verlangte nichts mehr. Nenne den Beleg in fundart/fundstelle (vorgang/zahlung/gesendet/termin). Gehört der Eintrag zu einem bestehenden Vorgang, nenne ihn in "vorgang".',
  '- "still": Werbung, Newsletter, Benachrichtigung ohne Handlungsbedarf (Versand-, System-, Social-, Sicherheitsmeldung, die nichts verlangt), Spam, persönliche Post ohne Bitte, Frist, Zusage oder Termin, technische Dateien ohne Inhalt für den Owner (Bildschirmfotos, Exporte, Notizen). fundart "inhalt".',
  '- "offen": HEUTE (Datum unten) ist noch etwas zu tun: eine Frist läuft, eine Zahlung/Rechnung ist offen und nicht in den Umsätzen, eine Antwort oder Entscheidung steht aus. Gib dringlichkeit (1 = heute fällig/überfällig, 2 = innerhalb von 7 Tagen, 3 = später), wasTun (EIN Satz, konkret) und, wo eindeutig, "vorgang" (bestehender Vorgang aus den Kandidaten) oder "neuerVorgang" {titel "<Objekt> <Thema>", objekt}.',
  '- "unklar": Du kannst es nicht sicher einordnen (Inhalt nicht lesbar, Bezug unklar, widersprüchlich). Grund in begruendung.',
  'Grundsätze: Rechnungen, Mahnungen, Bescheide, Verträge, Fristen, Bank- und Behördenpost sind nie "still" — sie sind "erledigt" (nur mit Beleg) oder "offen"/"unklar". Im Zweifel "offen" oder "unklar", nie "still". Ein Termin in der Vergangenheit macht eine Einladung/Bestätigung zu "erledigt" (fundart "termin"). Eine Rechnung ist nur erledigt, wenn die Zahlung (Betrag) in den Umsätzen steht oder ein Vorgang sie als gebucht/bezahlt führt. Erfinde keine Belege: Nenne nur, was in den Abschnitten unten steht.',
  'Passwörter und Zugangsdaten gibst du nie wieder.',
  'Antworte NUR mit JSON ohne Erklärtext: {"kategorie":"erledigt|still|offen|unklar","unterart":"werbung|newsletter|benachrichtigung|persoenlich|ueberholt|erledigt|frist|zahlung|antwort|entscheidung|sonstiges","begruendung":"ein bis zwei Sätze","fundart":"vorgang|zahlung|gesendet|termin|inhalt|keine","fundstelle":"kurz, z. B. v-1234abcd Stand … / 25.11.2026 −78,90 € Vodafone / gesendet 03.12.2026 „Re: …“","vorgang":"v-…|null","neuerVorgang":{"titel":"…","objekt":"MG24|null"}|null,"dringlichkeit":1|2|3|null,"wasTun":"…|null","frist":"JJJJ-MM-TT|null"}',
].join('\n');

/** Nutzertext eines Eintrags (rein). */
export function nutzerText(p: {
  heute: string; e: { kennung: string; typ: string; quelle: string; datum: string; titel: string; von: string; text: string; anhaenge: string[]; lesefehler?: string | null };
  bisher: string; netz: string[]; kandidaten: string[]; umsaetze: string[]; gesendet: string[]; kontakt: string | null; korrekturen: string[];
}): string {
  const e = p.e;
  return [
    `Heute: ${p.heute}`,
    `## Eintrag ${e.kennung}`,
    `Art: ${e.typ} · Quelle: ${e.quelle} · Datum: ${e.datum.slice(0, 10)}`,
    `Betreff: ${e.titel}`,
    `Von: ${e.von}${p.kontakt ? ` (Kontakt: ${p.kontakt})` : ''}`,
    e.anhaenge.length ? `Anhänge: ${e.anhaenge.slice(0, 15).join(', ')}` : '',
    e.lesefehler ? `Hinweis: ${e.lesefehler}` : '',
    `Bisherige Einschätzung: ${p.bisher}`,
    p.netz.length ? `Netz-Treffer (Sicherheitsnetz): ${p.netz.join('; ')}` : 'Netz-Treffer: keine',
    '### Inhalt',
    (e.text || '(kein lesbarer Inhalt)').slice(0, 7000),
    '### Kandidaten-Vorgänge (Akte, auch erledigt/ruhend)',
    ...(p.kandidaten.length ? p.kandidaten : ['(keine)']),
    '### Bankumsätze (passender Betrag oder Gegenüber, ±60 Tage)',
    ...(p.umsaetze.length ? p.umsaetze : ['(keine)']),
    '### Gesendete Mails des Owners an diesen Absender bzw. im selben Verlauf',
    ...(p.gesendet.length ? p.gesendet : ['(keine)']),
    p.korrekturen.length ? '### Frühere Owner-Korrekturen zu ähnlicher Post' : '',
    ...p.korrekturen,
  ].filter((z) => z !== '').join('\n');
}

const KATEGORIEN: Kategorie[] = ['erledigt', 'still', 'offen', 'unklar'];
const FUNDARTEN: Fundart[] = ['vorgang', 'zahlung', 'gesendet', 'termin', 'inhalt', 'keine'];

/** KI-Antwort lesen (rein). Unlesbar → unklar. */
export function leseUrteil(text: string): Urteil {
  const roh = /\{[\s\S]*\}/.exec(text)?.[0];
  let j: any = null;
  try { j = roh ? JSON.parse(roh) : null; } catch { j = null; }
  if (!j || !KATEGORIEN.includes(j.kategorie)) {
    return { kategorie: 'unklar', unterart: 'sonstiges', begruendung: 'KI-Antwort nicht lesbar', fundart: 'keine', fundstelle: '', vorgang: null, neuerVorgang: null, dringlichkeit: null, wasTun: null, frist: null };
  }
  const s = (x: any, n = 300) => (typeof x === 'string' && x.trim() && x.trim().toLowerCase() !== 'null' ? x.trim().slice(0, n) : null);
  const d = Number(j.dringlichkeit);
  return {
    kategorie: j.kategorie, unterart: s(j.unterart, 40) ?? 'sonstiges', begruendung: s(j.begruendung, 400) ?? '',
    fundart: FUNDARTEN.includes(j.fundart) ? j.fundart : 'keine', fundstelle: s(j.fundstelle, 300) ?? '',
    vorgang: s(j.vorgang, 20)?.match(/^v-[0-9a-f]{8}$/)?.[0] ?? null,
    neuerVorgang: j.neuerVorgang && s(j.neuerVorgang.titel, 80) ? { titel: s(j.neuerVorgang.titel, 80)!, objekt: s(j.neuerVorgang.objekt, 10) } : null,
    dringlichkeit: d === 1 || d === 2 || d === 3 ? d : null, wasTun: s(j.wasTun, 240), frist: s(j.frist, 10)?.match(/^\d{4}-\d{2}-\d{2}$/)?.[0] ?? null,
  };
}

/**
 * Sicherheitsnetz und Plausibilität (rein). Ergebnis ist das Urteil, das geschrieben wird, plus Herabstufungsgrund.
 * - still/erledigt mit Netz-Treffer: nur mit Beleg (vorgang/zahlung/gesendet/termin) — und ein genannter Vorgang muss
 *   existieren; sonst offen bleibt sichtbar als „unklar“.
 * - erledigt ohne Beleg → unklar. Unlesbares Original: still nur ohne Netz-Treffer (Titel/Absender).
 * - offen ohne Dringlichkeit → 2; ein unbekannter Vorgang wird entfernt.
 */
export function sicherheitsnetz(u: Urteil, o: { netz: string[]; vorgangBekannt: (k: string) => boolean; lesefehler: boolean;
  /** Belegte Netz-Prüfung (`netzPruefungGilt`): wörtlich zitierte Stelle, die nur ein Werbe-/Veranstaltungsdatum ist. */
  netzGeprueft?: string | null }): { urteil: Urteil; herabgestuft: string | null } {
  const x: Urteil = { ...u };
  /* Reine Datumsmuster mit belegter Prüfung: still erlaubt, mit der Stelle als Fundstelle (Betrag/Bank/Behörde/Vertrag nie). */
  if (x.kategorie === 'still' && o.netz.length && o.netzGeprueft && o.netz.every((n) => NUR_DATUM.has(n))) {
    return { urteil: { ...x, fundstelle: `Netz-Treffer geprüft: ${o.netzGeprueft}`.slice(0, 300), dringlichkeit: null, wasTun: null, neuerVorgang: null }, herabgestuft: null };
  }
  if (x.vorgang && !o.vorgangBekannt(x.vorgang)) x.vorgang = null;
  const belegt = ['vorgang', 'zahlung', 'gesendet', 'termin'].includes(x.fundart) && !!x.fundstelle && (x.fundart !== 'vorgang' || !!x.vorgang);
  let herab: string | null = null;
  if (x.kategorie === 'erledigt' && !belegt) herab = 'erledigt ohne Beleg';
  else if (x.kategorie === 'still' && o.netz.length) herab = `Netz-Treffer (${o.netz.join('; ').slice(0, 80)}) ohne belegte Erledigung`;
  else if (x.kategorie === 'erledigt' && o.netz.length && !belegt) herab = 'Netz-Treffer ohne Beleg';
  if (herab) return { urteil: { ...x, kategorie: 'unklar', begruendung: `${x.begruendung} [Sicherheitsnetz: ${herab}]` }, herabgestuft: herab };
  if (x.kategorie === 'offen' && !x.dringlichkeit) x.dringlichkeit = 2;
  if (x.kategorie !== 'offen') { x.dringlichkeit = null; x.wasTun = x.kategorie === 'unklar' ? x.wasTun : null; x.neuerVorgang = x.kategorie === 'unklar' ? x.neuerVorgang : null; }
  void o.lesefehler;
  return { urteil: x, herabgestuft: null };
}

/** Netz-Gründe, die nur ein Datum erkennen (`element.ts` zweitesNetz) — einzig diese darf eine belegte Prüfung entkräften. */
export const NUR_DATUM = new Set(['Frist/Datum mit Aufforderung', 'Relative Frist']);

export const NETZ_SYSTEM = [
  'Du prüfst für das Sekretariat von Jürgen Bickel einen Treffer des Sicherheitsnetzes. Das Netz hat in einem Eingang ein Datum oder eine Frist zusammen mit einer Aufforderung erkannt.',
  'Finde die Stelle, die den Treffer am wahrscheinlichsten auslöst, und entscheide: Verlangt sie vom Owner bis zu einem Datum etwas, das er schuldet oder ohne das ihm ein Nachteil entsteht (Zahlung, Antwort, Widerspruch, Unterlagen, Kündigung, Termin, den er zugesagt hat)? Dann "pflicht".',
  'Ist es nur ein Werbe-, Angebots-, Rabatt-, Gewinnspiel-, Webinar-, Veranstaltungs- oder Newsletterdatum, eine Lieferinfo ohne Handlung oder ein Datum in einem technischen/eigenen Dokument? Dann "werbedatum".',
  'Kannst du es nicht sicher sagen: "unklar". Im Zweifel nie "werbedatum".',
  'Antworte NUR mit JSON: {"art":"pflicht|werbedatum|unklar","zitat":"die auslösende Stelle WÖRTLICH aus dem Text, 5 bis 25 Wörter","begruendung":"ein Satz"}',
].join('\n');

/** Ist die Netz-Prüfung belegt? Nur „werbedatum“ mit einem Zitat, das wörtlich im gelesenen Text steht (rein). */
export function netzPruefungGilt(antwort: string, text: string): string | null {
  const roh = /\{[\s\S]*\}/.exec(antwort)?.[0];
  let j: any = null;
  try { j = roh ? JSON.parse(roh) : null; } catch { return null; }
  const zitat = typeof j?.zitat === 'string' ? j.zitat.trim() : '';
  if (j?.art !== 'werbedatum' || zitat.split(/\s+/).length < 3) return null;
  const n = (t: string) => t.replace(/\s+/g, ' ').toLowerCase();
  if (!n(text).includes(n(zitat))) return null;
  return `„${zitat.slice(0, 160)}“ = Werbe-/Veranstaltungsdatum, keine Pflicht${j.begruendung ? ` (${String(j.begruendung).slice(0, 100)})` : ''}`;
}

const DRINGLICH: Record<number, string> = { 1: 'heute', 2: 'diese Woche', 3: 'später' };

/** Begründung, wie sie in der Liste „Nicht zugeordnet“ steht (rein). */
export function anzeigeGrund(u: Urteil, vorgangKurz?: string | null): string {
  const ort = u.vorgang ? ` · Vorgang ${vorgangKurz ?? u.vorgang}` : u.neuerVorgang ? ` · Vorschlag neuer Vorgang „${u.neuerVorgang.titel}“` : '';
  if (u.kategorie === 'offen') return `OFFEN (${DRINGLICH[u.dringlichkeit ?? 2]}): ${u.wasTun ?? u.begruendung}${u.frist ? ` · Frist ${u.frist}` : ''}${ort} · ${RUECKSTAND_QUELLE}`;
  if (u.kategorie === 'unklar') return `UNKLAR: ${u.begruendung}${ort} · ${RUECKSTAND_QUELLE}`;
  if (u.kategorie === 'erledigt') return `${RUECKSTAND_QUELLE}: erledigt/überholt – ${u.begruendung} (Beleg: ${u.fundart} ${u.fundstelle})`;
  return `${RUECKSTAND_QUELLE}: still – ${u.unterart}: ${u.begruendung}`;
}

/** Korrektur-taugliche Bewertung für die Lernschleife (nicht als Owner-Korrektur gekennzeichnet). */
export function bewertungZeile(e: { kennung: string; titel: string; von: string }, u: Urteil, zeit: string, modell: string) {
  return {
    zeit, quelle: RUECKSTAND_QUELLE, owner: false, modell, art: 'bewertung', element: e.kennung, bezug: [e.kennung],
    befund: `Post „${e.titel.slice(0, 100)}“ von ${e.von}: ${u.kategorie} (${u.unterart}) – ${u.begruendung}`.slice(0, 600),
    entscheidung: u.kategorie === 'still' ? 'unwichtig' : u.kategorie === 'erledigt' ? (u.vorgang ? 'vorgang' : 'unwichtig') : u.kategorie === 'offen' ? (u.vorgang ? 'vorgang' : u.neuerVorgang ? 'neu' : 'offen') : 'unklar',
    ...(u.vorgang ? { vorgang: u.vorgang } : {}), fundart: u.fundart, fundstelle: u.fundstelle,
  };
}

/**
 * Urteil festschreiben (eine Transaktion je Eintrag). Nur wenn das Element noch ohne Vorgang und noch „netz“ ist
 * (Owner oder Stundenlauf waren nicht schneller). still/erledigt → abgelegt; erledigt mit Vorgang → als Information am
 * Vorgang (Element-Liste), Status des Vorgangs unverändert (kein Wecken). offen/unklar → bleibt netz, sichtbar mit Grund.
 */
export async function schreibeUrteil(kennung: string, u: Urteil, zeit: string, modell: string): Promise<'geschrieben' | 'uebersprungen'> {
  const c = await getClient();
  try {
    await c.query('BEGIN');
    const { rows } = await c.query(`SELECT daten, vorgang FROM sek_elemente WHERE id = $1 FOR UPDATE`, [kennung]);
    const e = rows[0]?.daten as ElementStand | undefined;
    if (!e || rows[0].vorgang || e.vorgang || e.status !== 'netz' || (e as any).ownerEntscheidung) { await c.query('ROLLBACK'); return 'uebersprungen'; }
    let kurz: string | null = null;
    if (u.vorgang) {
      const { rows: vr } = await c.query(`SELECT daten FROM sek_vorgaenge WHERE id = $1 FOR UPDATE`, [u.vorgang]);
      const v = vr[0]?.daten as Vorgang | undefined;
      kurz = v?.kurz ?? null;
      /* Information am Vorgang nur bei erledigt; Mandantgrenze (Familie) und abgelegte Vorgänge wie bei der Zuordnung. */
      if (u.kategorie === 'erledigt' && v && v.status !== 'abgelegt' && (v.mandant === 'familie') === (e.quelle === 'gmx')) {
        if (!v.elemente.includes(kennung)) v.elemente.push(kennung);
        await schreibeVorgangZeileIn(c as any, v);
        (e as any).vorgang = v.kennung;
        await c.query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,'bezug','agent','ki-rueckstand',$2,$3::jsonb,$4)`,
          [v.kennung, `Information zugeordnet (Rückstand, ohne Wecken): ${e.titel.slice(0, 120)}`, JSON.stringify({ aktion: 'rueckstand', element: kennung, beleg: `${u.fundart} ${u.fundstelle}`.slice(0, 200) }), zeit]);
      }
    }
    (e as any).rueckstandVorher = { status: e.status, begruendung: e.begruendung };
    (e as any).rueckstand = { zeit, modell, ...u };
    e.begruendung = anzeigeGrund(u, kurz);
    if (u.kategorie === 'still' || u.kategorie === 'erledigt') {
      e.status = 'abgelegt';
      e.kette = { ...e.kette, abgelegt: zeit };
    }
    await schreibeElementZeileIn(c as any, e);
    await c.query('COMMIT');
    return 'geschrieben';
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { c.release(); }
}

export const bewertungenDatei = (zustand: string) => path.join(zustand, 'rueckstand-bewertungen.jsonl');
export function speichereBewertung(zustand: string, z: object): void {
  fs.mkdirSync(zustand, { recursive: true });
  fs.appendFileSync(bewertungenDatei(zustand), JSON.stringify(z) + '\n');
}

/** Beträge im Text (deutsch/englisch), für den Bankabgleich (rein). */
export function betraegeIn(t: string): number[] {
  const out = new Set<number>();
  for (const m of t.matchAll(/(?:€|EUR|eur)\s*-?(\d{1,3}(?:[.\s]\d{3})*(?:,\d{2})|\d+(?:,\d{2}))|(\d{1,3}(?:[.\s]\d{3})*,\d{2}|\d+,\d{2})\s*(?:€|EUR|Euro)/g)) {
    const roh = (m[1] ?? m[2]).replace(/[.\s]/g, '').replace(',', '.');
    const n = Number(roh);
    if (Number.isFinite(n) && n >= 1 && n < 1_000_000) out.add(Math.round(n * 100) / 100);
  }
  return [...out].slice(0, 12);
}
