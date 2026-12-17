/**
 * sekretariat/smime — signierte Mail-Container (smime.p7m, multipart/signed) entpacken (Owner 17.12.2026).
 *
 * ANLASS: Die SWT-Rechnung 0001-ARV-2026-21568 kam in einer S/MIME-signierten Mail. Graph liefert solche Mails als
 * einen einzigen Anhang „smime.p7m“ (Typ multipart/signed), der die komplette MIME-Nachricht enthält. Die Belegautomatik
 * sah deshalb „keine Kostenrechnung … liegt im Text nicht vor“ — das PDF steckte im Container.
 *
 * Zwei Formen:
 *   - klar signiert (multipart/signed): der Container ist MIME-Text, die Teile liegen lesbar darin;
 *   - undurchsichtig signiert (application/pkcs7-mime, DER): `openssl smime -verify -noverify` gibt den MIME-Text heraus.
 * Verschlüsselte Mails (enveloped) lassen sich ohne Schlüssel nicht öffnen → leere Liste, der Anhang bleibt sichtbar.
 * Nur lesend; die Signatur wird nicht geprüft (es geht ums Lesen, nicht ums Vertrauen).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/** Kodierte Wörter (RFC 2047, „=?utf-8?Q?…?=“ / „=?iso-8859-1?B?…?=“) — ohne Fremdbibliothek. */
export function wortDekodieren(t: string): string {
  return String(t ?? '').replace(/\?=\s+=\?/g, '?==?').replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_g, cs: string, art: string, daten: string) => {
    const bytes = art.toUpperCase() === 'B' ? Buffer.from(daten, 'base64') : qpDekodieren(daten.replace(/_/g, ' '));
    try { return new TextDecoder(cs.toLowerCase()).decode(bytes); } catch { return bytes.toString('utf-8'); }
  });
}

/** `eingebettet`: Bild im Mailtext (Content-ID/inline), kein Anhang — z. B. Logos der Signatur. */
export interface InnererTeil { name: string; typ: string; inhalt: Buffer; eingebettet?: boolean }
export interface Entpackt { text: string; teile: InnererTeil[] }

/** Ist dieser Anhang ein S/MIME-Container? */
export function istSmime(name: string, typ: string): boolean {
  return /\.p7m$/i.test(name) || /multipart\/signed|application\/(x-)?pkcs7-mime/i.test(typ);
}

const KOPF_ENDE = /\r?\n\r?\n/;

function koepfe(roh: string): Record<string, string> {
  const raus: Record<string, string> = {};
  for (const z of roh.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = z.indexOf(':');
    if (i > 0) raus[z.slice(0, i).trim().toLowerCase()] = z.slice(i + 1).trim();
  }
  return raus;
}

function parameter(kopf: string | undefined, name: string): string | null {
  if (!kopf) return null;
  /* RFC 2231 (filename*=utf-8''…) zuerst, dann einfacher Parameter. */
  const erw = kopf.match(new RegExp(`${name}\\*=([^;]+)`, 'i'));
  if (erw) {
    const v = erw[1].trim().replace(/^"|"$/g, '');
    const m = v.match(/^([^']*)'[^']*'(.*)$/);
    try { return m ? decodeURIComponent(m[2]) : decodeURIComponent(v); } catch { return v; }
  }
  const m = kopf.match(new RegExp(`${name}\\s*=\\s*("([^"]*)"|[^;\\s]+)`, 'i'));
  if (!m) return null;
  const v = m[2] ?? m[1];
  return wortDekodieren(v);
}

/** Quoted-Printable → Bytes (weiche Umbrüche „=\n“ entfernen, „=XX“ als Byte). */
export function qpDekodieren(t: string): Buffer {
  const ohne = t.replace(/=\r?\n/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < ohne.length; i++) {
    const c = ohne[i];
    if (c === '=' && /^[0-9A-Fa-f]{2}$/.test(ohne.slice(i + 1, i + 3))) { bytes.push(parseInt(ohne.slice(i + 1, i + 3), 16)); i += 2; }
    else bytes.push(ohne.charCodeAt(i) & 0xff);
  }
  return Buffer.from(bytes);
}

function koerper(roh: Buffer, kodierung: string | undefined): Buffer {
  const k = String(kodierung ?? '').toLowerCase();
  if (k === 'base64') return Buffer.from(roh.toString('latin1').replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  if (k === 'quoted-printable') return qpDekodieren(roh.toString('latin1'));
  return roh;
}

/** MIME-Text rekursiv zerlegen: Textteile sammeln, Dateien (Anhänge) als Teile zurückgeben. */
export function zerlegeMime(mime: Buffer, tiefe = 0): Entpackt {
  const raus: Entpackt = { text: '', teile: [] };
  if (tiefe > 8) return raus;
  const s = mime.toString('latin1');
  const m = s.match(KOPF_ENDE);
  if (!m || m.index == null) return raus;
  const k = koepfe(s.slice(0, m.index));
  const rumpf = mime.subarray(Buffer.byteLength(s.slice(0, m.index + m[0].length), 'latin1'));
  const typ = (k['content-type'] ?? 'text/plain').toLowerCase();
  if (typ.startsWith('multipart/')) {
    const grenze = parameter(k['content-type'], 'boundary');
    if (!grenze) return raus;
    const teile = rumpf.toString('latin1').split(`--${grenze}`);
    for (const t of teile.slice(1)) {
      if (t.startsWith('--')) break;
      const sub = zerlegeMime(Buffer.from(t.replace(/^\r?\n/, ''), 'latin1'), tiefe + 1);
      raus.text += sub.text;
      raus.teile.push(...sub.teile);
    }
    return raus;
  }
  if (typ.startsWith('message/rfc822')) {
    const sub = zerlegeMime(koerper(rumpf, k['content-transfer-encoding']), tiefe + 1);
    return { text: sub.text, teile: sub.teile };
  }
  const daten = koerper(rumpf, k['content-transfer-encoding']);
  const name = parameter(k['content-disposition'], 'filename') ?? parameter(k['content-type'], 'name');
  /* Die Signatur selbst ist kein Dokument. */
  if (/application\/(x-)?pkcs7-signature/.test(typ)) return raus;
  if (/application\/(x-)?pkcs7-mime/.test(typ)) {
    const innen = oeffneDer(daten);
    return innen ? zerlegeMime(innen, tiefe + 1) : raus;
  }
  if (name || !typ.startsWith('text/')) {
    const dispo = String(k['content-disposition'] ?? '').toLowerCase();
    const eingebettet = dispo.startsWith('inline') || (!!k['content-id'] && !dispo.startsWith('attachment'));
    raus.teile.push({ name: name ?? `teil-${raus.teile.length + 1}`, typ: typ.split(';')[0].trim(), inhalt: daten, ...(eingebettet ? { eingebettet } : {}) });
    return raus;
  }
  const zeichensatz = (parameter(k['content-type'], 'charset') ?? 'utf-8').toLowerCase();
  let text: string;
  try { text = new TextDecoder(zeichensatz).decode(daten); } catch { text = daten.toString('utf-8'); }
  if (typ.startsWith('text/html')) text = text.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/[ \t]+/g, ' ');
  raus.text += `${text.trim()}\n`;
  return raus;
}

/** Undurchsichtig signiert (DER/PEM): Inhalt über openssl herauslösen, ohne Signaturprüfung. */
function oeffneDer(der: Buffer): Buffer | null {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smime-'));
  try {
    const ein = path.join(dir, 'a.p7m');
    fs.writeFileSync(ein, der);
    for (const form of ['DER', 'PEM']) {
      const r = spawnSync('openssl', ['smime', '-verify', '-noverify', '-inform', form, '-in', ein], { timeout: 20_000, maxBuffer: 64 * 1024 * 1024 });
      if (!r.error && r.status === 0 && r.stdout?.length) return Buffer.from(r.stdout);
    }
    return null;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** Container entpacken; leer, wenn er sich nicht öffnen lässt (z. B. verschlüsselt). */
export function entpackeSmime(inhalt: Buffer): Entpackt {
  const kopf = inhalt.subarray(0, 2000).toString('latin1');
  if (/^(content-type|mime-version|to|from|subject|date|received)\s*:/im.test(kopf)) return zerlegeMime(inhalt);
  const innen = oeffneDer(inhalt);
  return innen ? zerlegeMime(innen) : { text: '', teile: [] };
}
