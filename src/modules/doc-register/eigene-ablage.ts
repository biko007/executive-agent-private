/**
 * Eigene Ablagen (Owner-Auftrag 10.12.2026).
 *
 * ANLASS: Am 09.12.2026 legte cc in Sekretariat-Aufträgen 49 Belege in den
 * SharePoint-Monatsstapel. Der nächste Stundenlauf las jede dieser Dateien als
 * neue Post: 49 KI-Bewertungen, 9 neue Vorgänge (der Owner bekam dieselbe
 * Freigabe ein zweites Mal), 4 erledigte Vorgänge wieder geöffnet. Der
 * Namensvergleich aus 3e6b1a8 griff nicht, weil SharePoint im Monatsstapel
 * die Datei nach dem Hochladen selbst umbenennt.
 *
 * LÖSUNG: Wer ablegt, vermerkt die Datei hier — mit Datei-ID und Inhalts-Hash
 * in genau der Form, in der das Dokumenten-Register sie später sieht
 * (SharePoint/OneDrive: quickXorHash, Dropbox: content_hash). Der Stundenlauf
 * fragt vor der KI-Bewertung `findeEigeneAblage`: Treffer → kein neues
 * Element, sondern Zuordnung zum vermerkten Vorgang ohne Statuswechsel.
 * ID und Hash überleben das Umbenennen; der Hash auch ein Kopieren.
 *
 * Ablage: `artifacts/personal/doc-register/eigene-ablagen.jsonl` (nur anhängen).
 * Schreiber: Belegautomatik (`sekretariat/belegautomatik.ts` ablegen) und
 * `scripts/eigene-ablage.ts` (cc in Aufträgen). Eine Ablage an diesen Wegen
 * vorbei bleibt unerkannt — deshalb die Regel in CLAUDE.md.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const EIGENE_ABLAGEN_DATEI = 'eigene-ablagen.jsonl';

/* Umbau Stufe 4 (Owner-Freigabe 14.12.2026 17:40, Plan „Herkunftsschutz befristet“): Vermerke gelten dauerhaft.
   Bis 14.12.2026 galten sie 60 Tage — eine später wieder auftauchende eigene Datei (verschoben, erneut gemeldet)
   wäre danach als neue Post gelesen worden. Datei-ID/Hash sind eindeutig; eine Frist schützt vor nichts. */

export interface EigeneAblage {
  zeit: string;
  /** sharepoint | onedrive | dropbox — wie `DokEintrag.quelle`. */
  quelle: string;
  /** Datei-ID der Ablage (Graph driveItem id, Dropbox id:…), falls bekannt. */
  id?: string;
  /** quickXorHash (SharePoint/OneDrive) bzw. content_hash (Dropbox). */
  hash?: string;
  pfad: string;
  /** Vorgang, zu dem die Ablage gehört (v-…), falls bekannt. */
  vorgang?: string;
  /** Wer abgelegt hat: belegautomatik | cc. */
  durch: string;
  /** Freitext, z. B. Report oder Auftrag. */
  anlass?: string;
}

export function eigeneAblagenPfad(zustand: string): string {
  return path.join(zustand, EIGENE_ABLAGEN_DATEI);
}

/** Vermerk anhängen. Ohne ID und Hash wäre er wertlos — dann Fehler statt stiller Lücke. */
export function vermerkeEigeneAblage(zustand: string, a: EigeneAblage): void {
  if (!a.id && !a.hash) throw new Error('Eigene Ablage ohne Datei-ID und Hash kann nicht erkannt werden');
  fs.mkdirSync(zustand, { recursive: true });
  fs.appendFileSync(eigeneAblagenPfad(zustand), JSON.stringify(a) + '\n');
}

// `_jetzt` bleibt für bestehende Aufrufer; seit Stufe 4 ohne Wirkung (Vermerke gelten dauerhaft).
export function ladeEigeneAblagen(zustand: string, _jetzt = new Date()): EigeneAblage[] {
  let text = '';
  try { text = fs.readFileSync(eigeneAblagenPfad(zustand), 'utf-8'); } catch { return []; }
  const raus: EigeneAblage[] = [];
  for (const z of text.split('\n')) {
    if (!z.trim()) continue;
    try {
      const a = JSON.parse(z) as EigeneAblage;
      if (a && a.quelle && (a.id || a.hash)) raus.push(a);
    } catch { /* kaputte Zeile überspringen */ }
  }
  return raus;
}

/**
 * Ist diese Datei eine eigene Ablage? Vergleich nur innerhalb derselben Quelle,
 * über ID oder Hash (nie über den Namen — der ändert sich). Bei mehreren
 * Treffern gilt der jüngste Vermerk.
 */
export function findeEigeneAblage(
  ablagen: EigeneAblage[], datei: { quelle: string; id?: string; hash?: string },
): EigeneAblage | null {
  const passend = ablagen.filter((a) => a.quelle === datei.quelle
    && ((!!a.id && !!datei.id && a.id === datei.id) || (!!a.hash && !!datei.hash && a.hash === datei.hash)));
  if (!passend.length) return null;
  return passend.sort((x, y) => x.zeit.localeCompare(y.zeit)).at(-1)!;
}

/* ── Hashes in der Form der Ablagen ────────────────────────────────────────── */

/**
 * quickXorHash (OneDrive/SharePoint), Base64 — Nachbildung der
 * Referenzimplementierung von Microsoft: 160-Bit-Register, jedes Byte um
 * 11 Bit weiter verschoben hineingexort, am Ende die Länge (64 Bit, little
 * endian) in die letzten 8 Byte gexort.
 */
export function quickXorHash(inhalt: Uint8Array): string {
  const BREITE = 160;
  const SCHRITT = 11;
  const zellen = [0n, 0n, 0n];          // 64 + 64 + 32 Bit
  const BITS_LETZTE = 32;
  let versatz = 0;
  let zelle = 0;
  const durchlaeufe = Math.min(inhalt.length, BREITE);
  for (let i = 0; i < durchlaeufe; i++) {
    const letzte = zelle === zellen.length - 1;
    const bitsInZelle = letzte ? BITS_LETZTE : 64;
    /* Alle Bytes, die auf dieselbe Bitposition fallen (Abstand 160), zuerst
       zusammen-xoren — wie in der Referenz. */
    let x = 0;
    for (let j = i; j < inhalt.length; j += BREITE) x ^= inhalt[j];
    const b = BigInt(x);
    if (versatz <= bitsInZelle - 8) {
      zellen[zelle] ^= b << BigInt(versatz);
    } else {
      const zweite = letzte ? 0 : zelle + 1;
      zellen[zelle] ^= b << BigInt(versatz);
      zellen[zweite] ^= b >> BigInt(bitsInZelle - versatz);
    }
    versatz += SCHRITT;
    while (versatz >= bitsInZelle) {
      zelle = letzte ? 0 : zelle + 1;
      versatz -= bitsInZelle;
    }
  }
  const aus = Buffer.alloc(20);
  const maske64 = (1n << 64n) - 1n;
  aus.writeBigUInt64LE(zellen[0] & maske64, 0);
  aus.writeBigUInt64LE(zellen[1] & maske64, 8);
  aus.writeUInt32LE(Number(zellen[2] & 0xffffffffn), 16);
  const laenge = Buffer.alloc(8);
  laenge.writeBigUInt64LE(BigInt(inhalt.length));
  for (let i = 0; i < 8; i++) aus[BREITE / 8 - 8 + i] ^= laenge[i];
  return aus.toString('base64');
}

/** Dropbox content_hash: SHA-256 je 4-MiB-Block, darüber SHA-256, hex. */
export function dropboxContentHash(inhalt: Uint8Array): string {
  const BLOCK = 4 * 1024 * 1024;
  const gesamt = crypto.createHash('sha256');
  for (let i = 0; i < inhalt.length; i += BLOCK) {
    gesamt.update(crypto.createHash('sha256').update(inhalt.subarray(i, i + BLOCK)).digest());
  }
  return gesamt.digest('hex');
}

/** Hash in der Form, die das Register für diese Quelle führt. */
export function ablageHash(quelle: string, inhalt: Uint8Array): string {
  return quelle === 'dropbox' ? dropboxContentHash(inhalt) : quickXorHash(inhalt);
}
