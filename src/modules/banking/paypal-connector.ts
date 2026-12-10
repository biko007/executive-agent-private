/**
 * banking/paypal-connector — Platzhalter für den PayPal-Abruf per API (Owner-Freigabe 10.12.2026, Punkt 3d).
 *
 * Bewusst ohne Netzaufruf und ohne Zugangsdaten. WARUM: Ob und wie PayPal Umsätze per Schnittstelle
 * herausgibt (Transaction Search, REST-App), hängt vom Kontotyp ab (privat oder geschäftlich). Den nennt
 * der Owner; bis dahin liefert er PayPal-Umsätze als CSV in den Bankordner (Quellenregister `paypal`).
 * Aktivieren = diesen Stub durch einen echten Abruf ersetzen, nur lesend, mit Test (Manifest 5) und
 * eigener Owner-Freigabe; Zugangsdaten nur über `scripts/secret-setzen.sh`.
 */
export const PAYPAL_API_AKTIV = false;

export class PaypalNichtAktiv extends Error {
  code = 'PAYPAL_NICHT_AKTIV';
  constructor() { super('PayPal-API nicht aktiviert (Kontotyp offen) – Umsätze bis dahin als CSV in /Austausch/privat/Bank/'); }
}

/** Künftiger Abruf (nur lesend). Wirft, solange nicht aktiviert. */
export async function holePaypalUmsaetze(_von: string, _bis: string): Promise<never> {
  throw new PaypalNichtAktiv();
}
