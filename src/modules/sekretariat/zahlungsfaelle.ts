/**
 * sekretariat/zahlungsfaelle — Teilzahlung, Sammelzahlung, Rücklastschrift (Umbau Stufe 6 (d),
 * Owner-Freigabe 14.12.2026 17:40). Reine Funktionen; zahlungsabgleich.ts wendet sie an.
 *
 * Alle drei brauchen ein hartes Merkmal, nie nur den Namen (Sperre b) und immer denselben Mandanten (Sperre a):
 *  - TEILZAHLUNG: Rechnungsnummer im Verwendungszweck, genau ein belegter Betrag, gezahlt weniger als dieser
 *    (mehr als die Toleranz darunter). Erreicht die Summe der Teilzahlungen den Betrag (eine Regel, mit Nummer
 *    ±2 %), gilt der Vorgang als bezahlt.
 *  - SAMMELZAHLUNG: Ein Umsatz nennt die Rechnungsnummern von mindestens zwei Vorgängen, und sein Betrag ist auf den
 *    Cent die Summe ihrer (je genau einen) belegten Beträge. Jeder Vorgang bekommt seinen Anteil.
 *  - RÜCKLASTSCHRIFT: Gutschrift mit Rücklastschrift-Wort auf demselben Konto, exakt der Betrag einer zugeordneten
 *    Abbuchung, 0–60 Tage danach, eindeutig. Dann ist die Zahlung nicht geleistet: Sie wird zurückgenommen und der
 *    Vorgang ist wieder offen.
 */
import { centGleich, mandantPasst } from './sperren.js';
import { bisVorlauf, norm, type Merkmale, type Umsatz, type Zahlung } from './zahlungsabgleich.js';

const TAG = 86_400_000;
const cent = (b: number) => Math.round(Math.abs(b) * 100);
const nummerNorm = (t: string) => norm(t).replace(/[^a-z0-9]/g, '');
const frei = (m: Merkmale, u: Umsatz, vergeben: Set<number>, heute: string) =>
  !vergeben.has(u.id) && u.datum <= bisVorlauf(heute) && (m.richtung === 'ein') === (u.betrag > 0)
  && !(m.mandant && u.mandant && !mandantPasst(u.mandant, m.mandant));
const nenntNummer = (m: Merkmale, u: Umsatz) => !!m.nummern?.length && m.nummern.some((n) => nummerNorm(`${u.text} ${u.gegenueber}`).includes(n));
/** Genau ein belegter Betrag (in Cent), sonst null — bei mehreren ist „weniger als“ nicht eindeutig. */
const einBetrag = (m: Merkmale): number | null => (m.betraege.size === 1 ? [...m.betraege.keys()][0] : null);

/** Teilzahlung zum Vorgang: eindeutig, sonst null. `schon` = bisherige Teilzahlungen (Summe zählt mit). */
export function teilzahlungFinden(m: Merkmale, umsaetze: Umsatz[], vergeben: Set<number>, heute: string, schon: Zahlung[] = []):
  { u: Umsatz; summe: number; vollstaendig: boolean } | null {
  const soll = einBetrag(m);
  if (soll == null) return null;
  const bisher = schon.reduce((a, z) => a + cent(z.betrag), 0);
  const kandidaten = umsaetze.filter((u) => {
    if (!frei(m, u, vergeben, heute) || !nenntNummer(m, u)) return false;
    const neu = bisher + cent(u.betrag);
    /* Rest erreicht den Betrag: nur mit Vorzahlung eine Teilzahlung — sonst ist es die volle Zahlung (findeZahlung). */
    if (centGleich(neu, soll, { nummer: true })) return bisher > 0;
    return neu < soll;
  });
  if (kandidaten.length !== 1) return null;
  const u = kandidaten[0];
  const summe = bisher + cent(u.betrag);
  return { u, summe: summe / 100, vollstaendig: centGleich(summe, soll, { nummer: true }) };
}

/** Sammelzahlungen: Umsatz → Vorgänge (je mit ihrem Anteil in Euro). Nur exakte Summe, nur eindeutig. */
export function sammelzahlungenFinden(kandidaten: Merkmale[], umsaetze: Umsatz[], vergeben: Set<number>, heute: string):
  Array<{ u: Umsatz; anteile: Array<{ kennung: string; betrag: number }> }> {
  const aus: Array<{ u: Umsatz; anteile: Array<{ kennung: string; betrag: number }> }> = [];
  const belegt = new Set<string>();
  for (const u of umsaetze) {
    const passend = kandidaten.filter((m) => !belegt.has(m.kennung) && einBetrag(m) != null && frei(m, u, vergeben, heute) && nenntNummer(m, u));
    if (passend.length < 2) continue;
    const summe = passend.reduce((a, m) => a + einBetrag(m)!, 0);
    if (summe !== cent(u.betrag)) continue;
    aus.push({ u, anteile: passend.map((m) => ({ kennung: m.kennung, betrag: (einBetrag(m)! / 100) * Math.sign(u.betrag) })) });
    for (const m of passend) belegt.add(m.kennung);
  }
  return aus;
}

export const RUECKLASTSCHRIFT = /r(ü|ue)cklastschrift|r(ü|ue)ckbuchung\s+lastschrift|lastschrift\s*-?\s*r(ü|ue)ckgabe|retoure\s+lastschrift|\bRLS\b|r(ü|ue)ckbelastung/i;

/** Rücklastschrift zu einer zugeordneten Abbuchung: der Gutschrift-Umsatz, eindeutig, sonst null. */
export function ruecklastschriftFinden(z: Zahlung, umsaetze: Umsatz[], vergeben: Set<number>): Umsatz | null {
  if (!(z.betrag < 0)) return null;
  const ab = Date.parse(z.datum);
  /* Gleiches Konto über die Konto-ID des ursprünglichen Umsatzes (Owner 14.12.2026: Konten umbenannt — der in der
     Zahlung gespeicherte Name ist der alte). Nur wenn der Ursprung nicht mehr in der Liste ist: Vergleich über den Namen. */
  const ursprungKonto = umsaetze.find((x) => x.id === z.umsatz)?.kontoId;
  const gleichesKonto = (u: Umsatz) => ursprungKonto != null && u.kontoId != null ? u.kontoId === ursprungKonto : u.konto === z.konto;
  const treffer = umsaetze.filter((u) => !vergeben.has(u.id) && u.id !== z.umsatz && u.betrag > 0 && cent(u.betrag) === cent(z.betrag)
    && gleichesKonto(u) && RUECKLASTSCHRIFT.test(`${u.text} ${u.gegenueber}`)
    && Date.parse(u.datum) >= ab && Date.parse(u.datum) <= ab + 60 * TAG);
  return treffer.length === 1 ? treffer[0] : null;
}
