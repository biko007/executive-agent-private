/**
 * sekretariat/vertrag-objekt — Leistungsort statt Postanschrift (Owner 14.12.2026 14:38, „a und b“, Punkt a).
 *
 * Anlass: Die Telekom schreibt die Rechnungsadresse „Zelterweg 5“ in jeden Betreff; die KI machte daraus ZZ5, obwohl
 * der Anschluss im abc-raum (Take-Off Gewerbepark 28) liegt. Ein Vertrag mit Vertrags-/Kunden-/Buchungskontonummer
 * gehört genau zu einem Objekt (Anschluss-, Liefer- oder Verbrauchsstelle). Das steht in den Stammdaten als Bezug
 * „vertrag“ mit vollständigen Merkmalen und dem Objekt als Oberbezug — und hat Vorrang vor der KI:
 *   - im Stundenlauf (lauf.ts): Objekt der Bewertung, Titelkürzel, Vorgangswahl;
 *   - bei Bankbewegungen ohne Vorgang (bewegungen.ts): Vermutung „Vertrag …0708“.
 * Merkmale stehen ungekürzt in der Datenbank (sonst findet sie kein Text); in Vermerken und Reports nur gekürzt.
 */
import { query } from '../../shared/db/index.js';
import { kern, merkmalMuster } from './bezug.js';

export interface VertragObjekt {
  /** Bezug-Kennung, z. B. vertrag:telekom-festnetz-… */
  bezug: string;
  titel: string;
  /** Objekt wie im Feld `objekt` der Vorgänge (Titel des Objekt-Bezugs, z. B. „abc-raum“, „ZZ5“). */
  objekt: string;
  merkmale: string[];
  /** Vorgänge mit diesem Vertrag (aktive Zuordnung), jüngste zuerst; für die Vorgangswahl im Lauf. */
  vorgaenge?: Array<{ kennung: string; status: string; objekt: string | null }>;
}

/** Nur Merkmale, die sicher finden: ungekürzt (kein „…“), mindestens 6 Zeichen Kern. */
export function tauglicheMerkmale(merkmale: string[]): string[] {
  return merkmale.filter((m) => !m.includes('…') && !m.startsWith('@') && kern(m).length >= 6);
}

/** „5627980708“ → „…0708“, „133224-339065“ → „…9065“ (Reports, Vermerke; C5-Stil). */
export function kurzMerkmal(m: string): string {
  const k = kern(m);
  return k.length > 4 ? `…${k.slice(-4)}` : m;
}

/**
 * Welcher Vertrag steht im Text? Trifft keiner oder treffen Verträge verschiedener Objekte, gibt es kein Ergebnis
 * (dann entscheidet wie bisher die KI). Rein, getestet.
 */
export function vertragImText(text: string, liste: VertragObjekt[]): { vertrag: VertragObjekt; merkmal: string } | null {
  const t = String(text ?? '');
  if (!t) return null;
  const treffer: Array<{ vertrag: VertragObjekt; merkmal: string }> = [];
  for (const v of liste) {
    for (const m of tauglicheMerkmale(v.merkmale)) {
      const re = merkmalMuster(m);
      if (re && re.test(t)) { treffer.push({ vertrag: v, merkmal: m }); break; }
    }
  }
  if (!treffer.length) return null;
  if (new Set(treffer.map((x) => x.vertrag.objekt)).size > 1) return null;
  return treffer[0];
}

/** Verträge mit Objekt aus der Datenbank, mit ihren Vorgängen. */
export async function ladeVertragsObjekte(q: (s: string, p?: unknown[]) => Promise<{ rows: any[] }> = query as any): Promise<VertragObjekt[]> {
  const { rows } = await q(
    `SELECT b.id bezug, b.titel, b.merkmale, o.titel objekt,
            coalesce((SELECT json_agg(json_build_object('kennung', v.id, 'status', v.status, 'objekt', v.objekt) ORDER BY v.updated_at DESC)
                        FROM sek_vorgang_bezuege vb JOIN sek_vorgaenge v ON v.id = vb.vorgang
                       WHERE vb.bezug = b.id AND vb.entfernt_at IS NULL), '[]'::json) vorgaenge
       FROM sek_bezuege b JOIN sek_bezuege o ON o.id = b.oberbezug AND o.art = 'objekt'
      WHERE b.art = 'vertrag' AND b.status = 'aktiv'`);
  return rows.map((r) => ({ bezug: r.bezug, titel: r.titel, objekt: r.objekt, merkmale: r.merkmale ?? [], vorgaenge: r.vorgaenge ?? [] }));
}

/**
 * Vorgang für einen Beleg mit erkanntem Vertrag: der jüngste nicht abgeschlossene Vorgang mit diesem Vertrag und
 * demselben Objekt. Erledigte nicht — ein neuer Monat darf einen neuen Vorgang bekommen, die Aktenprüfung meldet Doppel.
 */
export function vorgangZumVertrag(v: VertragObjekt): string | null {
  return (v.vorgaenge ?? []).find((x) => !['erledigt', 'abgelegt'].includes(x.status) && x.objekt === v.objekt)?.kennung ?? null;
}

/**
 * Bekannte Versorgerverträge (einmalig angelegt mit `scripts/vertraege-objekt-anlegen.ts`, Owner 14.12.2026 „a und b“).
 * Nur eindeutige Fälle: Nummer und Anschluss-/Lieferadresse stehen zusammen in den Belegen.
 */
export const BEKANNTE_VERTRAEGE: Array<{ id: string; titel: string; objekt: string; merkmale: string[]; beleg: string }> = [
  { id: 'vertrag:telekom-festnetz-abc-raum-magentazuhause-xs-kundennummer-614', titel: 'Telekom Festnetz abc-raum MagentaZuhause XS',
    objekt: 'objekt:abc-raum', merkmale: ['5627980708', '2745456147'],
    beleg: 'Rechnungen Nov/Dez 2026: Anschluss take-off GewerbePark 28, Neuhausen; Zelterweg 5 nur Postanschrift (Owner-Kommentar 14.12.2026)' },
  { id: 'vertrag:vodafone-kabel-zz5-865104201', titel: 'Vodafone Kabel ZZ5', objekt: 'objekt:zz5', merkmale: ['865104201'],
    beleg: 'Vodafone-West-Rechnungen Okt/Nov 2026: Serviceadresse Zelterweg 5' },
  { id: 'vertrag:vodafone-kabel-402897201', titel: 'Vodafone Kabel L19', objekt: 'objekt:l19', merkmale: ['402897201'],
    beleg: 'Kündigung „Kundennummer 402897201 – Leutenbergstraße 19, Tuttlingen“; Rechnung L19 Nov 2026' },
  { id: 'vertrag:swt-strom-zz5-580375-341620', titel: 'SWT PV/Strom ZZ5', objekt: 'objekt:zz5', merkmale: ['580375-341620'],
    beleg: 'SWT-PV-Abrechnungen 2023–2025 Zelterweg 5' },
  { id: 'vertrag:swt-strom-n24-527415-318635', titel: 'SWT Strom N24', objekt: 'objekt:n24', merkmale: ['527415-318635'],
    beleg: 'SWT-Stromrechnungen 2026 Nonnenburgstr. 24' },
  { id: 'vertrag:swt-pv-n24-580080-348474', titel: 'SWT PV N24', objekt: 'objekt:n24', merkmale: ['580080-348474'],
    beleg: 'SWT-PV-Abrechnung 2025 Nonnenburgstr. 24' },
  { id: 'vertrag:swt-pv-abc-raum-243230-248139', titel: 'SWT PV abc-raum', objekt: 'objekt:abc-raum', merkmale: ['243230-248139'],
    beleg: 'SWT-EEG-Gutschrift 2025 Take-Off Gewerbepark 28' },
  { id: 'vertrag:swt-strom-s28-133224-339065', titel: 'SWT Strom S28', objekt: 'objekt:s28', merkmale: ['133224-339065'],
    beleg: 'SWT-Rechnung S28 Nov 2026' },
  { id: 'vertrag:swt-strom-mg22-133224-307014', titel: 'SWT Strom MG22', objekt: 'objekt:mg22', merkmale: ['133224-307014'],
    beleg: 'SWT-Rechnungen Marktgasse 22 2026' },
  { id: 'vertrag:swt-strom-mg24-133224-307008', titel: 'SWT Strom MG24', objekt: 'objekt:mg24', merkmale: ['133224-307008'],
    beleg: 'SWT-Rechnung Marktgasse 24 Nov 2026' },
];

/**
 * Bekannte Verträge anlegen oder ergänzen (idempotent): Merkmale werden ergänzt (nie entfernt), das Objekt wird
 * Oberbezug. Ein Owner-Titel bleibt. Gibt je Vertrag zurück, was geschah.
 */
export async function vertraegeAnlegen(q: (s: string, p?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> = query as any,
  probe = false): Promise<string[]> {
  const aus: string[] = [];
  for (const b of BEKANNTE_VERTRAEGE) {
    const { rows: o } = await q(`SELECT id FROM sek_bezuege WHERE id = $1 AND art = 'objekt'`, [b.objekt]);
    if (!o[0]) { aus.push(`${b.id}: Objekt ${b.objekt} fehlt — übersprungen`); continue; }
    const { rows: alt } = await q(`SELECT merkmale, oberbezug FROM sek_bezuege WHERE id = $1`, [b.id]);
    if (alt[0]?.oberbezug && alt[0].oberbezug !== b.objekt) { aus.push(`${b.id}: hat schon Objekt ${alt[0].oberbezug} — nicht geändert`); continue; }
    if (probe) { aus.push(`${b.id}: ${alt[0] ? 'ergänzen' : 'anlegen'} → ${b.objekt} (${b.merkmale.map(kurzMerkmal).join(', ')})`); continue; }
    await q(`INSERT INTO sek_bezuege (id, art, titel, merkmale, quelle, oberbezug, daten) VALUES ($1,'vertrag',$2,$3,'stamm',$4,$5::jsonb)
             ON CONFLICT (id) DO UPDATE SET
               merkmale = coalesce((SELECT array_agg(DISTINCT m) FROM unnest(sek_bezuege.merkmale || EXCLUDED.merkmale) m), '{}'),
               oberbezug = EXCLUDED.oberbezug, daten = sek_bezuege.daten || EXCLUDED.daten, updated_at = now()`,
      [b.id, b.titel, b.merkmale, b.objekt, JSON.stringify({ leistungsort: b.beleg, angelegt: 'vertraege-objekt-anlegen 14.12.2026' })]);
    aus.push(`${b.id}: ${alt[0] ? 'ergänzt' : 'angelegt'} → ${b.objekt} (${b.merkmale.map(kurzMerkmal).join(', ')})`);
  }
  return aus;
}

// ── Objekt in Titel und Kurzbezeichnung tauschen (Lauf und Owner-Objektwechsel) ──────────────────

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Straße aus „Zelterweg 5, 78532 Tuttlingen“ → „Zelterweg 5“. */
export function strasseVon(adresse: string | null | undefined): string | null {
  const s = String(adresse ?? '').split(',')[0].trim();
  return s.length >= 5 ? s : null;
}

/**
 * Titel auf ein anderes Objekt umstellen: Objekt am Anfang ersetzen (sonst voranstellen) und die Straße des alten
 * Objekts entfernen — sie war die Postanschrift, nicht die Sache („ZZ5 Telekom Festnetz-Rechnungen Zelterweg 5“
 * → „abc-raum Telekom Festnetz-Rechnungen“). Rein, getestet.
 */
export function titelMitObjekt(titel: string, alt: string | null, neu: string, alteStrasse: string | null = null): string {
  let t = String(titel ?? '').trim();
  if (alt && new RegExp(`^${esc(alt)}(?=[\\s/:–-]|$)`, 'i').test(t)) t = t.slice(alt.length).trim();
  else if (new RegExp(`^${esc(neu)}(?=[\\s/:–-]|$)`, 'i').test(t)) t = t.slice(neu.length).trim();
  if (alteStrasse) t = t.replace(new RegExp(`[\\s,–-]*${esc(alteStrasse)}(?![0-9a-z])`, 'gi'), ' ');
  t = t.replace(/^[\s/:–-]+/, '').replace(/\s{2,}/g, ' ').replace(/[\s,–-]+$/, '').trim();
  return `${neu} ${t}`.trim();
}

/** Präfix der Kurzbezeichnung für ein Objekt: „abc-raum“ → „ABC“, „ZZ5“ → „ZZ5“, „privat“ → „Privat“. */
export function kurzPraefix(objekt: string): string {
  if (/^privat$/i.test(objekt)) return 'Privat';
  return objekt.replace(/ä/gi, 'ae').replace(/ö/gi, 'oe').replace(/ü/gi, 'ue').replace(/ß/g, 'ss')
    .split(/[^A-Za-z0-9]+/).filter(Boolean)[0]?.toUpperCase() ?? objekt.toUpperCase();
}

/** Kurzbezeichnung umstellen: „ZZ5-Festnetz-Telekom“ → „ABC-Festnetz-Telekom“ (ohne Eindeutigkeit, die macht der Aufrufer). */
export function kurzMitObjekt(kurz: string, alt: string | null, neu: string): string {
  const teile = String(kurz ?? '').split('-').filter(Boolean);
  const vorne = teile[0] ?? '';
  const altP = alt ? kurzPraefix(alt) : null;
  const rest = (altP && vorne.toUpperCase() === altP.toUpperCase()) || vorne.toUpperCase() === kurzPraefix(neu).toUpperCase()
    ? teile.slice(1) : teile;
  return [kurzPraefix(neu), ...rest].join('-').slice(0, 40).replace(/-+$/, '');
}
