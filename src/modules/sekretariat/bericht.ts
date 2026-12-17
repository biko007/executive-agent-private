/**
 * sekretariat/bericht — Stundenreport und Telegram je VORGANG (Spec v1).
 *
 * Je Vorgang eine Zeile: Titel, Objekt, Begründung in einem Satz, nächster
 * Schritt, Frist, Freigabezeile `Freigabe Vorgang <Kurzbezeichnung>` (Kennung nur
 * in Klammern, Owner-Anweisung 03.11.2026). Einzelzeilen nur
 * für Netz-Treffer ohne Vorgang. „nur zur Kenntnis" (f) bleibt ein Zähler.
 * In Stufe 1 löst die Freigabe einen cc-Auftrag über den Chat aus — hier wird
 * nichts ausgeführt.
 */

import { zelle, datumKurz } from '../neuheiten/bericht.js';
import { VORSCHLAG_TEXT } from './schema.js';
import { SEK_MODELL } from './ki.js';
import { anzeigeName } from './kurz.js';
import { absenderZeile, bestimmeAbsender, brauchtEntwurf, entwurfZiel, hansDampfPostfach } from '../absender/index.js';
import { vorgangsFrist, type ElementStand, type LaufErgebnis, type Vorgang } from './lauf.js';

const tag = (iso: string | null) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '–');

export function elementKurz(e: ElementStand): string {
  return `${e.typ === 'mail' ? '✉' : '📄'} ${datumKurz(e.datum).slice(0, 6)} ${zelle(e.typ === 'mail' ? e.von.split('@')[0] : e.titel).slice(0, 40)}`;
}

/** Zeilen je Vorgang (f ausgenommen) und die Zahl der Kenntnis-Vorgänge. */
export function vorgangsZeilen(vorgaenge: Vorgang[], elemente: Record<string, ElementStand>, jetzt = new Date()):
{ zeilen: Array<{ v: Vorgang; el: ElementStand[] }>; kenntnis: number } {
  /* Frist immer frisch aus den Elementen: eine gestern gültige Frist ist heute abgelaufen. */
  const zeilen = vorgaenge.filter((v) => v.vorschlag !== 'f' && v.status !== 'erledigt' && v.status !== 'abgelegt')
    .map((v) => ({ v: { ...v, ...vorgangsFrist(v.elemente.map((k) => elemente[k]), jetzt.toISOString(), v.fristen) }, el: v.elemente.map((k) => elemente[k]).filter(Boolean) }))
    .sort((a, b) => (a.v.frist ?? '9999').localeCompare(b.v.frist ?? '9999') || b.v.aktualisiert.localeCompare(a.v.aktualisiert));
  return { zeilen, kenntnis: vorgaenge.filter((v) => v.vorschlag === 'f' && v.status !== 'erledigt').length };
}

/** Spalte „Vorgang": Kurzbezeichnung zuerst, Titel, Kennung in Klammern am Ende. */
export function vorgangZelle(v: Pick<Vorgang, 'kennung' | 'kurz' | 'titel'>): string {
  return v.kurz ? `**${v.kurz}** ${zelle(v.titel)} (\`${v.kennung}\`)` : `${zelle(v.titel)} (\`${v.kennung}\`)`;
}

/** Freigabezeilen für alle nicht wartenden Vorgänge. */
export function freigabeZeilen(z: Array<{ v: Vorgang }>): string[] {
  return z.filter(({ v }) => v.status !== 'wartet').map(({ v }) => `- \`Freigabe Vorgang ${anzeigeName(v)}\``);
}

/**
 * „Absender: A|B|B (Postfach fehlt)" für Entwurfs-Vorschläge (c, e), sonst leer.
 * Vorgänge von vor dem 28.11.2026 ohne Einstufung: Regel auf den Titel.
 */
export function absenderVermerk(v: Pick<Vorgang, 'vorschlag' | 'absender' | 'absenderOwner' | 'titel'> & { kurz?: string }, hansDampf: string | null = hansDampfPostfach()): string {
  if (!brauchtEntwurf(v.vorschlag)) return '';
  const k = v.absenderOwner ?? v.absender ?? bestimmeAbsender({ titel: `${v.titel} ${(v.kurz ?? '').replace(/-/g, ' ')}` }).kategorie;
  return absenderZeile(entwurfZiel(k, hansDampf).kennzeichnung);
}

export function vorgangsTabelle(z: Array<{ v: Vorgang; el: ElementStand[] }>): string[] {
  const t = ['| Vorgang | Objekt | Elemente | Begründung | Nächster Schritt | Frist |', '|---|---|---|---|---|---|'];
  for (const { v, el } of z) {
    t.push(`| ${vorgangZelle(v)} | ${v.objekt ?? (v.mandant ? `– (${v.mandant})` : "–")} | ${el.map(elementKurz).join('<br>')} | ${zelle(v.begruendung)} `
      + `| ${v.status === 'wartet' ? (v.warten ? `⏳ wartet auf ${zelle(v.warten.worauf)} bis ${tag(v.warten.termin)} — ` : `⏸ wartet auf Owner${v.wartetAuf ? ` (${zelle(v.wartetAuf)})` : ''} — `) : ''}**${v.vorschlag})** ${absenderVermerk(v) ? `**${absenderVermerk(v)}** · ` : ''}${zelle(v.naechsterSchritt).slice(0, 400)} `
      + `| ${v.frist ? tag(v.frist) : v.fristAbgelaufen ? `abgelaufen ${tag(v.fristAbgelaufen)} – prüfen` : '–'} |`);
  }
  return t;
}

export function einzelTabelle(einzeln: ElementStand[]): string[] {
  const t = ['| Kennung | Neuheit | Netz | KI-Begründung |', '|---|---|---|---|'];
  for (const e of einzeln) {
    t.push(`| \`${e.kennung}\` | ${elementKurz(e)}: ${zelle(e.titel).slice(0, 70)} | ${e.netz.map((n) => n.grund).join(', ')} | ${zelle(e.bewertung?.begruendung ?? '')} |`);
  }
  return t;
}

export function stundenReportSekretariat(p: {
  ergebnis: LaufErgebnis; elemente: Record<string, ElementStand>; jetzt: Date; hinweise: string[];
}): string {
  const { zeilen, kenntnis } = vorgangsZeilen(p.ergebnis.vorgaenge, p.elemente);
  const z = p.ergebnis.zaehler;
  const out = [
    `# Neuheiten ${p.jetzt.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    '',
    '**AUTO · Sekretariat Stufe 1** · Zeiten UTC · Datenklassifizierung: intern/privat (IBAN maskiert, Gesundheit ausgeschlossen)',
    '',
    `**${zeilen.length} Vorgang/Vorgänge zur Freigabe**${kenntnis ? `, + ${kenntnis} zur Kenntnis` : ''}`
      + `${p.ergebnis.einzeln.length ? `, ${p.ergebnis.einzeln.length} Netz-Treffer` : ''}. Nichts wurde ausgeführt.`,
    '',
  ];
  if (zeilen.length) {
    out.push('## Vorgänge', '', ...vorgangsTabelle(zeilen), '', ...freigabeZeilen(zeilen), '');
  }
  if (p.ergebnis.einzeln.length) {
    out.push('## Netz-Treffer ohne Vorgang (KI: nicht relevant — zur Prüfung)', '', ...einzelTabelle(p.ergebnis.einzeln), '');
  }
  out.push('## Statuskette dieses Laufs', '',
    `erfasst ${z.erfasst} · vorgefiltert ${z.vorgefiltert} · KI bewertet ${z.bewertet} (nicht relevant ${z.abgelegtKi}, Vorschlag ${z.vorschlag}, Netz ${z.netzEinzeln}) · wartet ${z.wartet} · Fehler ${z.fehler}`,
    '', `KI: ${p.ergebnis.tokensEin} Tokens ein${p.ergebnis.cacheLesen ? ` (davon ${p.ergebnis.cacheLesen} aus dem Cache)` : ''} / ${p.ergebnis.tokensAus} aus, ≈ ${p.ergebnis.kostenUsd.toFixed(2).replace('.', ',')} $ (${SEK_MODELL}).`, '');
  if (p.ergebnis.alarm.length || p.hinweise.length) out.push('## Hinweis', '', ...[...p.ergebnis.alarm, ...p.hinweise].map((h) => `- ${h}`), '');
  out.push('Freigabe in Stufe 1: `Freigabe Vorgang <Kurzbezeichnung>` im Chat (mehrere durch Leerzeichen; die Kennung geht weiterhin) — cc führt den Schritt als Auftrag aus (Entwurf, Buchungs- oder Fristvorschlag; nie senden, nie löschen).',
    'Nicht relevant Bewertetes liegt mit Begründung in `artifacts/personal/sekretariat/nicht-relevant.jsonl`.', '');
  return out.join('\n');
}

export function telegramZeilen(p: { ergebnis: LaufErgebnis; elemente: Record<string, ElementStand> }): { titel: string; zeilen: string[] } {
  const { zeilen, kenntnis } = vorgangsZeilen(p.ergebnis.vorgaenge, p.elemente);
  const out = zeilen.slice(0, 10).map(({ v }) =>
    `📁 ${v.kurz ? `${v.kurz}: ` : ''}${zelle(v.titel).slice(0, 50)}${v.frist ? ` (bis ${tag(v.frist).slice(0, 6)})` : ''} → ${v.vorschlag}) ${VORSCHLAG_TEXT[v.vorschlag]}: ${zelle(v.begruendung).slice(0, 90)} (${v.kennung})`);
  if (zeilen.length > 10) out.push(`… und ${zeilen.length - 10} weitere`);
  for (const e of p.ergebnis.einzeln.slice(0, 3)) out.push(`🔎 Netz: ${zelle(e.titel).slice(0, 50)} (${e.netz.map((n) => n.grund).join(', ')})`);
  if (kenntnis) out.push(`+ ${kenntnis} zur Kenntnis`);
  return { titel: `Neu: ${zeilen.length} Vorgang/Vorgänge${p.ergebnis.einzeln.length ? `, ${p.ergebnis.einzeln.length} Netz-Treffer` : ''}`, zeilen: out };
}

/* ── Stundenlauf stumm, außer dringend (Auftrag 15.11.2026, verschärft 29.11.2026) ── */

/** Frist höchstens so viele Tage ab heute → dringend (Telegram-Diät 29.11.2026: 3 statt 2). */
export const DRINGEND_TAGE = 3;
/** Betrag ab dieser Höhe (€) → dringend, aber nur zusammen mit einer Frist (29.11.2026: 5.000 statt 1.000, ohne Frist nie). */
export const DRINGEND_BETRAG = 5000;
/**
 * Beträge darüber aus der Dokumentextraktion gelten als unplausibel (Befund 29.11.2026:
 * „Privat-Zinsbescheid2018-Einspruch-Heni 1.500.000,00 €" — Betrag falsch gelesen).
 * Sie lösen nie die Betragswarnung aus; die Frist-Warnung bleibt (seit 17.12.2026, Q05), die Meldung sagt „Betrag unklar“.
 */
export const BETRAG_UNPLAUSIBEL = 100_000;

/** Merker je Vorgang: einmal gemeldet, mit der Frist, unter der gemeldet wurde. */
export type DringendMerker = Record<string, { frist: string | null; gemeldet: string }>;

/** Größter Betrag der Elemente, getrennt nach plausibel (≤ 100.000 €) und unplausibel. */
export function betraegeVon(elemente: Array<ElementStand | undefined>): { plausibel: number; unplausibel: number } {
  const alle = elemente.flatMap((e) => (e?.bewertung?.fakten?.betraege ?? []).map((b) => Math.abs(Number(b.betrag) || 0)));
  return {
    plausibel: Math.max(0, ...alle.filter((b) => b <= BETRAG_UNPLAUSIBEL)),
    unplausibel: Math.max(0, ...alle.filter((b) => b > BETRAG_UNPLAUSIBEL)),
  };
}

const euroText = (b: number) => `${b.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

/**
 * Auswahl der Dringend-Meldungen eines Stundenlaufs (Telegram-Diät 29.11.2026).
 *
 * ANLASS: Am 29.11. kamen 7 Einzelmeldungen, derselbe Vorgang bis zu dreimal —
 * jedes neue Element machte ihn im nächsten Lauf wieder „dringend". Jetzt:
 *   - dringend nur bei Frist ≤ 3 Tage ODER Betrag ≥ 5.000 € MIT (künftiger) Frist;
 *   - Beträge > 100.000 € zählen nicht für die Betragswarnung (unplausibel, s. o.); die Frist warnt trotzdem (17.12.2026);
 *   - je Vorgang genau einmal (Merker); erneut nur bei einer neuen, NÄHEREN Frist.
 * Rein: Der Aufrufer speichert `merker` erst, wenn die Meldung zugestellt ist.
 */
export function dringendAuswahl(p: {
  ergebnis: LaufErgebnis; elemente: Record<string, ElementStand>; jetzt?: Date; merker?: DringendMerker;
}): { zeilen: string[]; merker: DringendMerker; gemeldet: string[] } {
  const jetzt = p.jetzt ?? new Date();
  const heute = jetzt.toISOString().slice(0, 10);
  const grenze = new Date(Date.parse(`${heute}T00:00:00Z`) + DRINGEND_TAGE * 86_400_000).toISOString().slice(0, 10);
  const merker: DringendMerker = { ...(p.merker ?? {}) };
  const { zeilen } = vorgangsZeilen(p.ergebnis.vorgaenge, p.elemente, jetzt);
  const out: string[] = [];
  const gemeldet: string[] = [];
  for (const { v } of zeilen) {
    const neu = p.ergebnis.elemente.filter((e) => e.vorgang === v.kennung);
    const { plausibel, unplausibel } = betraegeVon(neu);
    /* KI-first (Owner-Freigabe 17.12.2026 15:43, Punkt 0 / Gutachten §6 Nr. 22): Ein unplausibler Betrag (> 100.000 €)
       unterdrückt die Frist-Warnung NICHT mehr. Er zählt nie für die Betragswarnung und wird in der Meldung als
       „Betrag unklar“ gekennzeichnet — die Zahl selbst steht nicht in der Meldung. */
    const kuenftigeFrist = !!v.frist && v.frist >= heute;
    const fristDringend = kuenftigeFrist && v.frist! <= grenze;
    const betragDringend = plausibel >= DRINGEND_BETRAG && kuenftigeFrist;
    if (!fristDringend && !betragDringend) continue;
    /* Schon gemeldet: nur eine neue, nähere Frist meldet erneut. */
    const alt = merker[v.kennung];
    if (alt && !(v.frist && (!alt.frist || v.frist < alt.frist))) continue;
    const was = [
      v.frist ? `Frist ${tag(v.frist).slice(0, 6)}` : '',
      betragDringend ? euroText(plausibel) : '',
      unplausibel > 0 ? 'Betrag unklar' : '',
    ].filter(Boolean).join(', ');
    // „wartet" wartet auf die Gegenseite — dort gibt es nichts freizugeben.
    out.push(`⚠️ Dringend: ${anzeigeName(v)} – ${was}${v.status === 'wartet' ? '' : ` – Freigabe Vorgang ${anzeigeName(v)}`}`);
    merker[v.kennung] = { frist: v.frist, gemeldet: jetzt.toISOString() };
    gemeldet.push(v.kennung);
  }
  return { zeilen: out, merker, gemeldet };
}

/** Kurzform ohne Merker (alte Schnittstelle, Tests). */
export function dringendZeilen(p: { ergebnis: LaufErgebnis; elemente: Record<string, ElementStand>; jetzt?: Date; merker?: DringendMerker }): string[] {
  return dringendAuswahl(p).zeilen;
}

/**
 * Grundstand beim ersten Lauf ohne Merkdatei: alle offenen Vorgänge, die VOR
 * diesem Lauf entstanden sind, gelten als schon gemeldet (sie liefen bis
 * 29.11.2026 unter der alten Regel). Neue Vorgänge dieses Laufs bleiben offen.
 */
export function dringendGrundstand(vorgaenge: Vorgang[], laufBeginn: Date): DringendMerker {
  const m: DringendMerker = {};
  for (const v of vorgaenge) {
    if (v.status === 'erledigt' || v.status === 'abgelegt') continue;
    if (String(v.erstellt || '') >= laufBeginn.toISOString()) continue;
    m[v.kennung] = { frist: v.frist, gemeldet: laufBeginn.toISOString() };
  }
  return m;
}
