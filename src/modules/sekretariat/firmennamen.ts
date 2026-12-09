/**
 * sekretariat/firmennamen — Firmen heißen wie die Firma, nicht wie ihre Internetadresse (Owner 09.12.2026: „Alle möglichen
 * Firmen sind unter deren Internetadressen als Firmen angelegt, wie z. B. enbw.com … das ist ein generelles Problem. Beheben.“
 * Vorher in Vorgängen: „Die Firma nennt sich DATEV und nicht datev.de“, „TobaGrown (und nicht tobagrown.ca)“,
 * „Es gibt nur eine Firma Maurer … Internetadressen sind keine Firmennamen“).
 *
 * Ursache: `bezug.ts` `erkenne` legt für jede Absenderdomain eine Firma an und nimmt die Domain als Titel — es gibt sonst
 * keinen Namen (die Akte speichert keine Anzeigenamen). Die Domain bleibt als Merkmal und Kennung (so findet der Abgleich
 * die Firma weiter); nur der Titel wird ersetzt:
 *   - Das Modell bekommt die Domain, Absenderadressen und Betreffe dazu sowie die Liste der benannten Firmen und sagt:
 *     Name der Firma, oder „gleich wie <bestehende Firma>“.
 *   - gleich → zusammenführen (alle Zuordnungen und Merkmale gehen auf die benannte Firma), sonst umbenennen.
 *   - Zwei Domains mit demselben Namen (aircanada.com/.ca) → zusammenführen.
 * Stammdaten-Firmen werden nie angefasst; sonst nur Domain-Titel (klein, mit Punkt, ohne Leerzeichen) — ein vom Owner
 * gewählter echter Name ist nie ein Domain-Titel und bleibt darum unberührt.
 */
import { query } from '../../shared/db/index.js';
import { jsonAus } from './belegautomatik.js';
import { kostenUsd, type KiClient } from './ki.js';
import { bezugZusammenfuehren, kern } from './bezug.js';

/** Titel, der eine Internetadresse ist: „enbw.com“, „h6.hilton.com“, „ablesen.de“. */
export function istDomainTitel(t: string): boolean {
  return /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(String(t ?? '').trim());
}

export const KI_SYSTEM = `Du benennst Firmen im Sekretariat eines Unternehmers. Gegeben ist eine Internetdomain, von der Mails kamen,
mit Absenderadressen und Betreffen, dazu die Liste bereits benannter Firmen (Kennung | Name).
Gib den gebräuchlichen Namen der Firma an, wie sie sich selbst schreibt (z. B. „EnBW“, „DATEV“, „Air Canada“, „Booking.com“,
„H. Maurer GmbH & Co. KG“) — nie die Domain in Kleinbuchstaben. Rechtsform nur, wenn sie zum üblichen Namen gehört.
Gehört die Domain zu einer Firma aus der Liste (dieselbe Firma, andere Domain oder Abteilung), gib deren Kennung als "gleich" an,
sonst null. Nur bei klarer Übereinstimmung „gleich“ setzen; zwei verschiedene Firmen mit ähnlichem Namen bleiben getrennt.
Antworte nur mit JSON: {"name": "...", "gleich": null, "grund": "kurz"}`;

export interface BenennenOptionen { ki: KiClient; max?: number; log?: (s: string) => void; trocken?: boolean }
export interface Benennung { id: string; domain: string; name: string | null; gleich: string | null; grund: string }

/** Firmen mit Domain-Titel benennen bzw. zusammenführen. Stündlich, höchstens `max` je Lauf. */
export async function firmenBenennen(o: BenennenOptionen): Promise<{ geprueft: number; umbenannt: number; zusammengefuehrt: number; kostenUsd: number; liste: Benennung[] }> {
  const log = o.log ?? (() => {});
  const { rows } = await query<{ id: string; titel: string; quelle: string; merkmale: string[] }>(
    `SELECT id, titel, quelle, merkmale FROM sek_bezuege WHERE art = 'firma' AND status = 'aktiv' ORDER BY id`);
  /* Auch vom Owner zugeordnete Firmen mit Domain-Titel (der Owner hat einen Vorschlag übernommen, keinen Namen gewählt):
     „Internetadressen sind keine Firmennamen“. Stammdaten nie. */
  const kandidaten = rows.filter((r) => r.quelle !== 'stamm' && istDomainTitel(r.titel)).slice(0, o.max ?? 20);
  let umbenannt = 0; let zusammengefuehrt = 0; let kosten = 0;
  const liste: Benennung[] = [];
  for (const f of kandidaten) {
    /* Benannte Firmen (stets frisch, weil ein Lauf selbst umbenennt). */
    const { rows: alle } = await query<{ id: string; titel: string }>(`SELECT id, titel FROM sek_bezuege WHERE art = 'firma' AND status = 'aktiv'`);
    const benannt = alle.filter((b) => b.id !== f.id && !istDomainTitel(b.titel));
    const domain = f.titel;
    const { rows: el } = await query<{ von: string | null; titel: string | null }>(
      `SELECT daten->>'von' AS von, daten->>'titel' AS titel FROM sek_elemente
        WHERE lower(daten->>'von') LIKE '%@' || $1 OR lower(daten->>'von') LIKE '%.' || $1 ORDER BY daten->>'datum' DESC LIMIT 8`, [domain]);
    const nutzer = JSON.stringify({ domain, absender: [...new Set(el.map((e) => e.von).filter(Boolean))].slice(0, 5),
      betreffe: el.map((e) => e.titel).filter(Boolean).slice(0, 8), benannteFirmen: benannt.map((b) => `${b.id} | ${b.titel}`) });
    let a: any;
    try {
      const r = await o.ki(KI_SYSTEM, nutzer);
      kosten += kostenUsd(r.tokensEin, r.tokensAus, r.cacheLesen, r.cacheSchreiben);
      a = JSON.parse(jsonAus(r.text));
    } catch (e: any) { log(`[sekretariat] Firmenname ${domain}: ${String(e?.message ?? e).slice(0, 120)}`); continue; }
    const name = typeof a?.name === 'string' ? a.name.trim().slice(0, 80) : '';
    let gleich: string | null = typeof a?.gleich === 'string' && benannt.some((b) => b.id === a.gleich) ? a.gleich : null;
    /* Gleicher Name wie eine benannte Firma → dieselbe Firma (aircanada.com und aircanada.ca → „Air Canada“). */
    if (!gleich && name) gleich = benannt.find((b) => kern(b.titel) === kern(name))?.id ?? null;
    const b: Benennung = { id: f.id, domain, name: name || null, gleich, grund: String(a?.grund ?? '').slice(0, 160) };
    liste.push(b);
    if (o.trocken) continue;
    if (gleich) {
      await bezugZusammenfuehren(f.id, gleich);
      zusammengefuehrt++;
      log(`[sekretariat] Firma ${domain} → ${gleich} zusammengeführt`);
    } else if (name && !istDomainTitel(name)) {
      /* Quelle bleibt, wie sie ist; eine spätere Owner-Umbenennung ist kein Domain-Titel und wird darum nie überschrieben. */
      await query(`UPDATE sek_bezuege SET titel = $2, daten = coalesce(daten, '{}'::jsonb) || jsonb_build_object('domain', $3::text, 'benannt', now()::text),
                     updated_at = now() WHERE id = $1 AND quelle <> 'stamm' AND status = 'aktiv'`, [f.id, name, domain]);
      umbenannt++;
    }
  }
  return { geprueft: kandidaten.length, umbenannt, zusammengefuehrt, kostenUsd: Math.round(kosten * 1000) / 1000, liste };
}
