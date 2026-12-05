/**
 * reiseteilnehmer/krypto — Verschlüsselung der Ablage auf der Platte
 * (Owner 05.12.2026: „Passkopien im Dashboard und auf dem Server verschlüsselt“).
 *
 * AES-256-GCM, je Schreibvorgang neuer Zufalls-IV. Der Schlüssel wird per HKDF
 * aus BANKING_ENCRYPTION_KEY abgeleitet (eigener Zweck „reiseteilnehmer-v1“):
 * kein neues Geheimnis in der env, aber ein anderer Schlüssel als im Banking.
 * Die Zusatzangabe (AAD) bindet jeden Inhalt an seine Rolle, z. B.
 * „register“ oder „pass:lea“ — eine vertauschte Datei lässt sich nicht öffnen.
 *
 * Dateiformat: „RTV1“ (4 Byte) | IV (12) | Tag (16) | Chiffrat.
 */
import crypto from 'node:crypto';

const MAGIE = Buffer.from('RTV1');
const IV_BYTES = 12;
const TAG_BYTES = 16;

export class KryptoFehler extends Error {}

function schluessel(): Buffer {
  const hex = process.env.BANKING_ENCRYPTION_KEY || '';
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new KryptoFehler('Schlüssel fehlt oder ist ungültig (BANKING_ENCRYPTION_KEY)');
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(hex, 'hex'), Buffer.alloc(0), Buffer.from('reiseteilnehmer-v1'), 32));
}

export function istVerschluesselt(b: Buffer): boolean {
  return b.length >= MAGIE.length + IV_BYTES + TAG_BYTES && b.subarray(0, 4).equals(MAGIE);
}

export function verschluessele(klartext: Buffer, rolle: string): Buffer {
  const iv = crypto.randomBytes(IV_BYTES);
  const c = crypto.createCipheriv('aes-256-gcm', schluessel(), iv, { authTagLength: TAG_BYTES });
  c.setAAD(Buffer.from(rolle, 'utf-8'));
  const chiffrat = Buffer.concat([c.update(klartext), c.final()]);
  return Buffer.concat([MAGIE, iv, c.getAuthTag(), chiffrat]);
}

export function entschluessele(b: Buffer, rolle: string): Buffer {
  if (!istVerschluesselt(b)) throw new KryptoFehler('Keine verschlüsselte Datei');
  const iv = b.subarray(4, 4 + IV_BYTES);
  const tag = b.subarray(4 + IV_BYTES, 4 + IV_BYTES + TAG_BYTES);
  const d = crypto.createDecipheriv('aes-256-gcm', schluessel(), iv, { authTagLength: TAG_BYTES });
  d.setAAD(Buffer.from(rolle, 'utf-8'));
  d.setAuthTag(tag);
  try { return Buffer.concat([d.update(b.subarray(4 + IV_BYTES + TAG_BYTES)), d.final()]); }
  catch { throw new KryptoFehler('Entschlüsseln fehlgeschlagen (Schlüssel oder Datei passt nicht)'); }
}
