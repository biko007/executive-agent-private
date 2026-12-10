/**
 * banking/fremd-csv — Leser für PayPal-Aktivitäten-CSV und Revolut-Kontoauszug (Owner-Freigabe 10.12.2026, Punkt 3b;
 * erste Dateien vom Owner am 10.12. in /Austausch/privat/Bank/ geliefert). Rein, ohne Datenbank.
 *
 * Ergebnis je Zeile: EUR-Betrag, Datum, Text, Gegenüber, Code, stabiler Schlüssel.
 * Owner-Regel (Punkt 2): Ausgleich/Aufladung ist keine Ausgabe → Code UEBERTRAG (wie LSV der Karte):
 *   - PayPal „Bankgutschrift auf PayPal-Konto“ (PayPal zieht den Betrag vom Bankkonto) und
 *     „Von Nutzer eingeleitete Abbuchung“ (Auszahlung aufs Bankkonto);
 *   - Revolut „Einzahlung“ (Aufladung vom Bankkonto).
 * PayPal-Fremdwährung: Die Zahlung in CHF/USD wird über „Allgemeine Währungsumrechnung“ in EUR bezahlt. Übernommen wird
 * nur die EUR-Seite der Umrechnung, mit Name und Art der zugehörigen Zahlung — so steht jede Ausgabe einmal in EUR.
 * Fremdwährungszeilen selbst werden nicht übernommen (gezählt). Revolut: nur ABGESCHLOSSEN; STORNIERT und AUSSTEHEND
 * werden übersprungen (eine ausstehende Zeile kommt mit dem nächsten Export abgeschlossen).
 */
import crypto from 'node:crypto';

export interface NormZeile {
  schluessel: string; datum: string; betrag: number; text: string; gegenueber: string; code: string; zweck: string;
  roh: Record<string, string | number | null>;
}
export interface LeseErgebnis { zeilen: NormZeile[]; uebersprungen: Record<string, number> }

/** CSV mit Anführungszeichen (RFC 4180, Komma). */
export function csvZeilen(text: string): string[][] {
  const t = text.replace(/^﻿/, '');
  const aus: string[][] = [];
  let zeile: string[] = [];
  let feld = '';
  let inQ = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inQ) {
      if (c === '"') { if (t[i + 1] === '"') { feld += '"'; i++; } else inQ = false; } else feld += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { zeile.push(feld); feld = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      zeile.push(feld); aus.push(zeile); zeile = []; feld = '';
    } else feld += c;
  }
  if (feld || zeile.length) { zeile.push(feld); aus.push(zeile); }
  return aus.filter((z) => z.some((f) => f.trim()));
}

const h = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 24);
const zahlDe = (s: string) => { const t = s.trim(); if (!t) return null; const n = Number(t.replace(/\./g, '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
const zahlPunkt = (s: string) => { const t = s.trim(); if (!t) return null; const n = Number(t.replace(/,/g, '')); return Number.isFinite(n) ? n : null; };
const datumDe = (s: string) => { const m = s.trim().match(/^(\d{2})\.(\d{2})\.(\d{4})$/); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };
const pluszeichen = (n: number) => Math.round(n * 100) / 100;

export const PAYPAL_KOPF = ['Datum', 'Uhrzeit', 'Zeitzone', 'Beschreibung', 'Währung', 'Brutto', 'Entgelt', 'Netto', 'Guthaben', 'Transaktionscode'];
export const REVOLUT_KOPF = ['Art', 'Produkt', 'Datum des Beginns', 'Datum des Abschlusses', 'Beschreibung', 'Betrag', 'Gebühr', 'Währung', 'Status', 'Kontostand'];
const kopfPasst = (kopf: string[], soll: string[]) => soll.every((k, i) => (kopf[i] ?? '').trim() === k);

export function istPaypal(text: string): boolean { const z = csvZeilen(text.slice(0, 2000)); return !!z[0] && kopfPasst(z[0], PAYPAL_KOPF); }
export function istRevolut(text: string): boolean { const z = csvZeilen(text.slice(0, 2000)); return !!z[0] && kopfPasst(z[0], REVOLUT_KOPF); }

const PAYPAL_AUSGLEICH = /^(Bankgutschrift auf PayPal-Konto|Von Nutzer eingeleitete Abbuchung)$/;
const PAYPAL_UMRECHNUNG = /^Allgemeine Währungsumrechnung$/;

export function lesePaypal(text: string): LeseErgebnis {
  const z = csvZeilen(text);
  if (!z[0] || !kopfPasst(z[0], PAYPAL_KOPF)) throw new Error('Unbekannter Kopf (PayPal)');
  const kopf = z[0].map((k) => k.trim());
  const sp = (n: string) => kopf.indexOf(n);
  const iName = sp('Name'), iBezug = sp('Zugehöriger Transaktionscode'), iRechnung = sp('Rechnungsnummer');
  const zeilen = z.slice(1).map((f, nr) => ({ f, nr }));
  const nachCode = new Map(zeilen.map(({ f }) => [f[9], f]));
  const uebersprungen: Record<string, number> = {};
  const aus: NormZeile[] = [];
  for (const { f, nr } of zeilen) {
    const datum = datumDe(f[0]);
    const brutto = zahlDe(f[5]);
    if (!datum || brutto == null || !f[9]) throw new Error(`PayPal Zeile ${nr + 2}: Datum/Betrag/Transaktionscode unlesbar`);
    const art = f[3].trim();
    if (f[4].trim() !== 'EUR') { uebersprungen.fremdwaehrung = (uebersprungen.fremdwaehrung ?? 0) + 1; continue; }
    if (PAYPAL_UMRECHNUNG.test(art) && brutto > 0) { uebersprungen.umrechnungGegenbuchung = (uebersprungen.umrechnungGegenbuchung ?? 0) + 1; continue; }
    /* EUR-Seite einer Umrechnung: Name und Art der zugehörigen Fremdwährungszahlung übernehmen. */
    const bezug = iBezug >= 0 && f[iBezug] ? nachCode.get(f[iBezug]) : undefined;
    const name = (iName >= 0 ? f[iName] : '').trim() || (bezug && iName >= 0 ? bezug[iName].trim() : '');
    const anzeigeArt = PAYPAL_UMRECHNUNG.test(art) && bezug ? `${bezug[3].trim()} (${bezug[5].trim()} ${bezug[4].trim()})` : art;
    const code = PAYPAL_AUSGLEICH.test(art) ? 'UEBERTRAG' : art === 'Rückzahlung' ? 'RUECKZAHLUNG' : PAYPAL_UMRECHNUNG.test(art) ? 'ZAHLUNG_FREMDW' : 'ZAHLUNG';
    aus.push({
      schluessel: `pp:${f[9]}`, datum, betrag: pluszeichen(brutto), gegenueber: (name || anzeigeArt).slice(0, 200), code,
      text: anzeigeArt,
      zweck: `${anzeigeArt}${name ? ` | ${name}` : ''}${iRechnung >= 0 && f[iRechnung] ? ` | Rechnung ${f[iRechnung]}` : ''}${code === 'UEBERTRAG' ? ' | Ausgleich – keine Ausgabe' : ''}`.slice(0, 500),
      roh: { art, transaktion: f[9], bezug: iBezug >= 0 ? f[iBezug] || null : null, entgelt: zahlDe(f[6]), uhrzeit: f[1] },
    });
  }
  return { zeilen: aus, uebersprungen };
}

export function leseRevolut(text: string): LeseErgebnis {
  const z = csvZeilen(text);
  if (!z[0] || !kopfPasst(z[0], REVOLUT_KOPF)) throw new Error('Unbekannter Kopf (Revolut)');
  const uebersprungen: Record<string, number> = {};
  const aus: NormZeile[] = [];
  const zaehler = new Map<string, number>();
  z.slice(1).forEach((f, nr) => {
    const status = f[8].trim();
    const beginn = f[2].trim();
    const betrag = zahlPunkt(f[5]);
    const gebuehr = zahlPunkt(f[6]) ?? 0;
    if (!/^\d{4}-\d{2}-\d{2}/.test(beginn) || betrag == null) throw new Error(`Revolut Zeile ${nr + 2}: Datum/Betrag unlesbar`);
    /* Schlüssel aus Beginn (nicht Abschluss): bleibt gleich, wenn eine ausstehende Zeile später abgeschlossen wird. */
    const basis = `${beginn}|${f[4].trim()}|${betrag.toFixed(2)}|${f[7].trim()}`;
    const lfd = (zaehler.get(basis) ?? 0) + 1;
    zaehler.set(basis, lfd);
    if (status !== 'ABGESCHLOSSEN') { uebersprungen[status.toLowerCase() || 'ohne-status'] = (uebersprungen[status.toLowerCase() || 'ohne-status'] ?? 0) + 1; return; }
    if (f[7].trim() !== 'EUR') { uebersprungen.fremdwaehrung = (uebersprungen.fremdwaehrung ?? 0) + 1; return; }
    const art = f[0].trim().replace(/:$/, '');
    const abschluss = f[3].trim().slice(0, 10) || beginn.slice(0, 10);
    const code = art === 'Einzahlung' ? 'UEBERTRAG' : art === 'Rückerstattung' ? 'RUECKZAHLUNG' : art.toUpperCase().replace(/[^A-ZÄÖÜ]/g, '_').slice(0, 20);
    aus.push({
      schluessel: `rv:${h(`${basis}|${lfd}`)}`, datum: abschluss, betrag: pluszeichen(betrag - gebuehr), gegenueber: f[4].trim().slice(0, 200), code, text: art,
      zweck: `${art} | ${f[4].trim()}${gebuehr ? ` | Gebühr ${gebuehr.toFixed(2)}` : ''} | Beginn ${beginn.slice(0, 10)}${code === 'UEBERTRAG' ? ' | Aufladung – keine Ausgabe' : ''}`.slice(0, 500),
      roh: { art, produkt: f[1].trim(), beginn, gebuehr },
    });
  });
  return { zeilen: aus, uebersprungen };
}
