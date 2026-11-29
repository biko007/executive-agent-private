/**
 * banking/sidecar-client — HTTP client for the Python FinTS sidecar.
 * Sprint 7b Etappe c/f: Connects to http://127.0.0.1:18794 (default).
 *
 * Etappe f: All endpoints carry credentials + state blobs for stateless sidecar.
 */
import { fetchWithTimeout } from '../../shared/utils/index.js';
import type { Auszug } from './store.js';

const DEFAULT_BASE_URL = 'http://127.0.0.1:18794';
const TIMEOUT_MS = 30_000;
const MAX_RETRIES = 2;

export class SidecarError extends Error {
  statusCode: number;
  responseBody: string;

  constructor(message: string, statusCode: number, responseBody: string) {
    super(message);
    this.name = 'SidecarError';
    this.statusCode = statusCode;
    this.responseBody = responseBody;
  }
}

function getBaseUrl(): string {
  return process.env.BANKING_SIDECAR_URL || DEFAULT_BASE_URL;
}

function getToken(): string {
  return process.env.CORE_SIDECAR_TOKEN || '';
}

/**
 * Internal fetch helper with retry on 5xx/network errors.
 * No retry on 4xx — those are client errors.
 * @param maxRetries Override default MAX_RETRIES (use 0 for no retry).
 */
async function sidecarFetch(
  path: string,
  init?: RequestInit,
  maxRetries?: number,
  timeoutMs: number = TIMEOUT_MS,
): Promise<Response> {
  const url = `${getBaseUrl()}${path}`;
  const token = getToken();
  const retries = maxRetries ?? MAX_RETRIES;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };

  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetchWithTimeout(url, {
        ...init,
        headers: { ...headers, ...(init?.headers as Record<string, string> || {}) },
      }, timeoutMs);

      // No retry on 4xx
      if (res.status >= 400 && res.status < 500) {
        const body = await res.text();
        throw new SidecarError(
          `Sidecar returned ${res.status}: ${body}`,
          res.status, body,
        );
      }

      // Retry on 5xx
      if (res.status >= 500) {
        const body = await res.text();
        lastError = new SidecarError(
          `Sidecar returned ${res.status}: ${body}`,
          res.status, body,
        );
        if (attempt < retries) continue;
        throw lastError;
      }

      return res;
    } catch (e: any) {
      if (e instanceof SidecarError && e.statusCode >= 400 && e.statusCode < 500) {
        throw e; // Don't retry 4xx
      }
      lastError = e;
      if (attempt >= retries) throw lastError;
    }
  }

  throw lastError || new Error('Sidecar request failed');
}

/**
 * Health check — GET /fints/health
 */
export async function health(): Promise<{ status: string }> {
  const res = await sidecarFetch('/fints/health', { method: 'GET' });
  return res.json();
}

export interface ConnectResponse {
  needs_tan?: boolean;
  /** Dialog nach erfolgreichem Verbinden offen gehalten — Umsatzabruf folgt (20.10.2026) */
  dialog_offen?: boolean;
  tan_type?: string;
  tan_message?: string;
  tan_decoupled?: boolean;
  client_data?: string;
  client_data_b64?: string;
  tan_data?: string;
  accounts?: Array<{
    iban: string; display_name?: string; account_number?: string;
    account_type?: string; owner_name?: string; currency?: string;
    balance?: number;
  }>;
  error?: string;
}

/**
 * Redact `client_data` and `client_data_b64` fields in objects for safe logging.
 * Recursively walks objects and arrays.
 */
const ZUGANGSDATEN = new Set(['pin', 'user_id', 'userId', 'tan', 'tan_code']);

export function redactClientData<T>(obj: T): T {
  if (obj == null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(redactClientData) as T;
  const result: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(obj as Record<string, unknown>)) {
    if ((key === 'client_data_b64' || key === 'client_data') && typeof val === 'string') {
      result[key] = `<REDACTED:${val.length}-chars>`;
    } else if (ZUGANGSDATEN.has(key) && val != null) {
      // C5 (20.10.2026): PIN, Anmeldename und TAN stehen NIE im Log — auch
      // nicht ihre Länge. Vorher ging der connect-Aufruf ungeschwärzt ins Journal.
      result[key] = '<REDACTED>';
    } else if (val != null && typeof val === 'object') {
      result[key] = redactClientData(val);
    } else {
      result[key] = val;
    }
  }
  return result as T;
}

/**
 * Connect to bank — POST /fints/connect
 */
export async function connect(params: {
  session_id: number;
  blz: string;
  user_id: string;
  pin: string;
  fints_url: string;
  product_id?: string;
  client_data_b64?: string | null;
  /** 'SecureGo' = Sidecar wählt SecureGo plus und das TAN-Medium selbst (20.10.2026) */
  tan_verfahren?: string;
}): Promise<ConnectResponse> {
  console.log('[banking/sidecar] connect →', redactClientData(params));
  const res = await sidecarFetch('/fints/connect', {
    method: 'POST',
    body: JSON.stringify(params),
  }, 0);
  const body: ConnectResponse = await res.json();
  console.log('[banking/sidecar] connect ←', redactClientData(body));
  return body;
}

/**
 * Complete TAN challenge — POST /fints/complete-tan
 */
export async function completeTan(params: {
  session_id: number;
  blz: string;
  fints_url: string;
  user_id: string;
  pin: string;
  product_id?: string;
  client_data: string;
  tan_data: string;
  tan: string;
}): Promise<unknown> {
  const res = await sidecarFetch('/fints/complete-tan', {
    method: 'POST',
    body: JSON.stringify(params),
  }, 0);
  return res.json();
}

/**
 * Umsatzabruf im offen gehaltenen Verbindungsdialog — POST /fints/abruf-im-dialog
 * (20.10.2026). Langes Zeitlimit: der Abruf der vollen Historie mehrerer
 * Konten dauert. Keine Wiederholung — der Dialog ist danach geschlossen.
 */
export interface AbrufKonto {
  iban: string;
  status: 'ok' | 'tan_noetig' | 'fehler' | 'uebersprungen';
  ab?: string | null;
  fehler?: string;
  transactions: any[];
  balance: number | null;
  statement_opening: { datum: string; betrag: number } | null;
  statement_closing: { datum: string; betrag: number } | null;
  /** je MT940-Auszug Anfangs-/Endsaldo, Summe und Probe (23.10.2026) */
  auszuege?: Auszug[];
}

export async function abrufImDialog(params: {
  session_id: number;
  ausschliessen_ibans: string[];
  from_date?: string;
  /** Konten mit Freigabe für die volle Historie, in dieser Reihenfolge (23.10.2026) */
  historie_ibans?: string[];
  /** Familienkonten (29.11.2026): ans Ende — eine Freigabe-Forderung dort bricht die Konten des Owners nicht mehr ab */
  zuletzt_ibans?: string[];
}): Promise<{ konten: AbrufKonto[]; client_data?: string }> {
  const res = await sidecarFetch('/fints/abruf-im-dialog', {
    method: 'POST',
    body: JSON.stringify(params),
  // Freigabe je Konto, je bis zu 120 s, dazu der Abruf der vollen Historie
  // für bis zu zehn Konten: 30 Minuten, ohne Wiederholung (eine Wiederholung
  // fände den Dialog ohnehin geschlossen).
  }, 0, 1_800_000);
  return res.json() as Promise<{ konten: AbrufKonto[]; client_data?: string }>;
}

/**
 * Sync account transactions — POST /fints/sync
 */
export async function sync(params: {
  session_id: number;
  blz: string;
  fints_url: string;
  user_id: string;
  pin: string;
  product_id?: string;
  client_data?: string;
  account_iban: string;
  from_date?: string;
  to_date?: string;
}): Promise<unknown> {
  const res = await sidecarFetch('/fints/sync', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  return res.json();
}

/**
 * Refresh an existing session — POST /fints/refresh-session
 */
export async function refreshSession(params: {
  session_id: number;
  blz: string;
  fints_url: string;
  user_id: string;
  pin: string;
  product_id?: string;
  client_data?: string;
}): Promise<unknown> {
  const res = await sidecarFetch('/fints/refresh-session', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  return res.json();
}

/**
 * Phase des Abrufs nach dem Verbinden — GET /fints/abruf-status/:id (23.10.2026).
 * Das Dashboard zeigt damit den Hinweis zur zweiten Freigabe. Bei jedem Fehler
 * `unbekannt`: der Hinweis ist Komfort, nie Voraussetzung.
 */
export interface AbrufStatus {
  phase: string;
  /** beim Warten auf eine Freigabe: n von m, Endziffern des Kontos */
  n: number | null;
  m: number | null;
  konto: string | null;
}

export async function abrufStatus(sessionId: number): Promise<AbrufStatus> {
  const unbekannt: AbrufStatus = { phase: 'unbekannt', n: null, m: null, konto: null };
  try {
    const res = await sidecarFetch(`/fints/abruf-status/${sessionId}`, { method: 'GET' }, 0, 5_000);
    const inhalt = await res.json() as Partial<AbrufStatus>;
    if (typeof inhalt?.phase !== 'string') return unbekannt;
    const zahl = (x: unknown) => (typeof x === 'number' ? x : null);
    return {
      phase: inhalt.phase,
      n: zahl(inhalt.n),
      m: zahl(inhalt.m),
      konto: typeof inhalt.konto === 'string' ? inhalt.konto.replace(/\D/g, '').slice(-4) : null,
    };
  } catch {
    return unbekannt;
  }
}

/**
 * Cancel a parked sidecar session — fire-and-forget.
 * DELETE /fints/session/:id — always 204, errors suppressed.
 */
export async function cancelSession(sessionId: number): Promise<void> {
  try {
    await sidecarFetch(`/fints/session/${sessionId}`, { method: 'DELETE' }, 0);
  } catch { /* fire-and-forget */ }
}
