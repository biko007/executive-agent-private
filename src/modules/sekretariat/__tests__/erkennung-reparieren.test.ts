/**
 * Erkennung reparieren (Owner-Freigabe 17.12.2026 10:06 „Freigegeben, bauen – Erkennung reparieren (Gesendet, p7m, Scans, Werbung)
 * und Pflichtangaben in der Übersicht“). Gesendet/Krusche steht in gesendet.test.ts; hier: S/MIME (SWT), Bildabschrift (Scan),
 * Werbung weckt nicht (ZZ5), Pflichtangaben, Liste „nicht zugeordnet“. Kein Netz, keine Datenbank.
 */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { entpackeSmime, istSmime, wortDekodieren } from '../smime.js';
import { hatWort } from '../ruhen.js';
import { wartenBedingung } from '../warten.js';
import { fehltKurz } from '../pflichtdaten.js';
import { auswahl, nichtZugeordnetZeile } from '../nicht-zugeordnet.js';
import { bildAbschrift } from '../belegdaten.js';

/* Aufbau wie die SWT-Mail m-c820c844: klar signiert, darin multipart/mixed mit QP-Text, Inline-Logo und PDF-Rechnung. */
const PDF = Buffer.from('%PDF-1.4\n% Rechnung 0001-ARV-2026-21568\n%%EOF\n');
const signiert = [
  'Content-Type: multipart/signed; protocol="application/x-pkcs7-signature"; micalg=sha-256; boundary="----sig"',
  '', '------sig',
  'Content-Type: multipart/mixed; boundary="mix"', '', '--mix',
  'Content-Type: text/plain; charset="utf-8"', 'Content-Transfer-Encoding: quoted-printable', '',
  'Guten=20Morgen,=20anbei=20die=20Rechnung=20f=C3=BCr=20N24.', '--mix',
  'Content-Type: image/png; name="image002.png"', 'Content-ID: <image002.png@01>', 'Content-Transfer-Encoding: base64', '',
  Buffer.from('PNGDATA').toString('base64'), '--mix',
  'Content-Type: application/pdf; name="=?utf-8?Q?0001-ARV-2026-21568.pdf?="', 'Content-Disposition: attachment; filename="0001-ARV-2026-21568.pdf"',
  'Content-Transfer-Encoding: base64', '', PDF.toString('base64'), '--mix--', '',
  '------sig', 'Content-Type: application/x-pkcs7-signature; name="smime.p7s"', 'Content-Transfer-Encoding: base64', '', 'AAAA', '------sig--', '',
].join('\r\n');

describe('S/MIME-Container (SWT 0001-ARV-2026-21568)', () => {
  test('erkennt den Container an Name oder Typ', () => {
    expect(istSmime('smime.p7m', 'multipart/signed')).toBe(true);
    expect(istSmime('x.bin', 'application/pkcs7-mime')).toBe(true);
    expect(istSmime('rechnung.pdf', 'application/pdf')).toBe(false);
  });
  test('liefert Text, PDF-Anhang (bytegenau) und markiert das Logo als eingebettet; Signatur ist kein Teil', () => {
    const r = entpackeSmime(Buffer.from(signiert, 'latin1'));
    expect(r.text).toContain('anbei die Rechnung für N24.');
    const pdf = r.teile.find((t) => t.name === '0001-ARV-2026-21568.pdf');
    expect(pdf?.typ).toBe('application/pdf');
    expect(pdf?.inhalt.equals(PDF)).toBe(true);
    expect(r.teile.find((t) => t.name === 'image002.png')?.eingebettet).toBe(true);
    expect(r.teile.some((t) => /p7s/.test(t.name))).toBe(false);
  });
  test('nicht zu öffnen (kein MIME, kein PKCS7): leer, kein Fehler', () => {
    expect(entpackeSmime(Buffer.from('kein container'))).toEqual({ text: '', teile: [] });
  });
  test('kodierte Wörter in Dateinamen', () => {
    expect(wortDekodieren('=?iso-8859-1?Q?Gr=FC=DFe.pdf?=')).toBe('Grüße.pdf');
    expect(wortDekodieren('=?utf-8?B?UmVjaG51bmc=?= =?utf-8?B?LnBkZg==?=')).toBe('Rechnung.pdf');
  });
});

describe('Bildabschrift für PDFs ohne Textebene (Scan in Scans/)', () => {
  test('gleiche Datei wird nur einmal abgeschrieben (Ablage je Hash)', async () => {
    const ablage = fs.mkdtempSync(path.join(os.tmpdir(), 'abschrift-'));
    let aufrufe = 0;
    const leser = async () => { aufrufe++; return { text: 'Rechnungs-Nr. 0001-ARV-2026-21568', kostenUsd: 0.01 }; };
    // Ein echtes 1-Seiten-PDF ohne Text, damit pdftoppm ein Bild liefert.
    const pdf = Buffer.from('%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
    const lies = bildAbschrift(leser, ablage, 5);
    const a = await lies(pdf);
    const b = await lies(pdf);
    expect(a).toContain('0001-ARV-2026-21568');
    expect(b).toBe(a);
    expect(aufrufe).toBe(1);
  });
});

describe('Werbung weckt nicht (ZZ5: „stand“ traf „Instandhaltungsleitung“)', () => {
  test('Suchwort nur am Wortanfang', () => {
    expect(hatWort(['stand'], 'Ihr Ziel: Robuste Fertigung + Instandhaltungsleitung', 5)).toBe(false);
    expect(hatWort(['stand'], 'Re: Erlaubnis – Stand?', 5)).toBe(true);
    expect(hatWort(['porsche'], 'PORSCHE*CONNECT STORE', 5)).toBe(true);
    expect(hatWort(['krusche'], 'Zahlung an Krusche Outdoor', 5)).toBe(true);
    expect(hatWort(['a.b+'], 'axb', 3)).toBe(false);   // Sonderzeichen werden nicht als Muster gelesen
  });
  test('Owner-Name ist kein Suchwort beim Warten (WGV/ZAS: „[Jürgen Bickel]: Firewall …“ weckte „Klaus Bickel“)', () => {
    const w = wartenBedingung('Inhaltliche Antwort der WGV zu Klaus Bickel †', '2026-12-28', '2026-12-14T18:20:00Z', 'owner');
    expect(w.worte).not.toContain('bickel');
    expect(w.worte).toContain('klaus');
  });
  test('ruhen.ts lädt keine aussortierte Post und baut den Anlass ohne Betreff', () => {
    const quelle = fs.readFileSync(path.join(import.meta.dir, '..', 'ruhen.ts'), 'utf-8');
    expect(quelle).toContain(`AND NOT (daten->>'status' = 'abgelegt' AND coalesce(daten->>'vorgang', '') = '')`);
    expect(quelle).not.toContain('Neue Post: ${p.titel');
    const lauf = fs.readFileSync(path.join(import.meta.dir, '..', 'lauf.ts'), 'utf-8');
    expect(lauf).not.toContain('Neue Post: ${e.titel');
  });
});

describe('Pflichtangaben in der Übersicht', () => {
  const beleg = { vorschlag: 'a', status: 'offen' };
  test('offener Belegvorgang ohne Rechnung und ohne Bankumsatz', () => {
    expect(fehltKurz(beleg, [{ typ: 'mail' }])).toEqual(['Betrag', 'Bankumsatz/Gegenkonto', 'Beleg/Rechnung']);
  });
  test('mit Rechnung im Mailtext und Bankumsatz: nichts', () => {
    expect(fehltKurz({ ...beleg, zahlung: { betrag: -900.18, konto: 'x' } }, [{ typ: 'mail', bewertung: { fakten: { betraege: [{ betrag: 900.18 }] } } }])).toEqual([]);
  });
  test('Familie: Bankumsatz fehlt nie (Familienumsätze liegen getrennt), Beleg schon', () => {
    expect(fehltKurz({ ...beleg, kurz: 'Fam-Waltraud-Rundfunkbeitrag' }, [])).toEqual(['Betrag', 'Beleg/Rechnung']);
    expect(fehltKurz({ ...beleg, mandant: 'familie' }, [{ typ: 'dokument' }])).toEqual(['Betrag']);
  });
  test('wartend, ruhend, erledigt, ohne Geldbezug: keine Zeile', () => {
    for (const status of ['wartet', 'ruhend', 'erledigt']) expect(fehltKurz({ ...beleg, status }, [])).toEqual([]);
    expect(fehltKurz({ vorschlag: 'c', status: 'offen' }, [])).toEqual([]);
  });
});

describe('Liste „nicht zugeordnet“', () => {
  const jetzt = new Date('2026-12-17T12:00:00Z');
  const z = (t: Record<string, unknown>) => ({ id: 'x', typ: 'dokument', quelle: 'sharepoint', datum: '2026-12-17T07:35:39Z', titel: 'Scan.pdf', von: '/Scans', status: 'abgelegt', begruendung: null, ...t }) as any;
  test('Scan ohne Vorgang erscheint; eigene Ablage, Foto, CSV, _Aussortiert nicht; jung (< 2 h) noch nicht', () => {
    const l = auswahl([
      z({ id: 'd-scan' }),
      z({ id: 'd-eigen', begruendung: 'Eigene Ablage (cc)' }),
      z({ id: 'd-foto', begruendung: 'Vorfilter: Foto' }),
      z({ id: 'd-csv', begruendung: 'Vorfilter: Dateityp' }),
      z({ id: 'd-aus', von: '/Austausch/_Aussortiert 2026-12-13' }),
      z({ id: 'd-jung', datum: '2026-12-17T11:00:00Z' }),
    ], jetzt);
    expect(l.map((x) => x.element)).toEqual(['d-scan']);
  });
  test('Mails nur mit Rechnungs-/Vertragsmerkmal im Titel', () => {
    const l = auswahl([
      z({ id: 'm-r', typ: 'mail', titel: 'Ihre Rechnung Nr. 4711', von: 'a@b.de', begruendung: 'Vorfilter: Newsletter' }),
      z({ id: 'm-w', typ: 'mail', titel: 'Ihr Ziel: Robuste Fertigung', von: 'werbung@x.de', begruendung: 'Vorfilter: Spam' }),
    ], jetzt);
    expect(l.map((x) => x.element)).toEqual(['m-r']);
    expect(nichtZugeordnetZeile(l)).toBe('1 nicht zugeordnet (1 Mail mit Rechnung/Vertrag)');
    expect(nichtZugeordnetZeile([])).toBe('');
  });
});
