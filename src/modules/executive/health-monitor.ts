/**
 * Health Monitor — polls service endpoints, sends Telegram alerts on state changes.
 *
 * Services: Core (18789), Dashboard (18800), Trading (18793), n8n (5678)
 * Polling: every 5 minutes, 10s timeout per check
 * Alerts: throttled to max 1 per service+event per 30 minutes
 * Token checks: daily at 08:00 Europe/Berlin
 * Location staleness: proactive alert when latest location_events.recorded_at > 12h
 */
import { query } from '../../shared/db/index.js';
import { pruefeDienste, pruefeIntegrationen, standardZugriff, type Befund } from '../../shared/lebenszeichen/index.js';

// ── Types ──────────────────────────────────────────────────────────────────

export interface ServiceEntry {
  name: string;
  url: string;
}

export interface ServiceState {
  service: string;
  status: 'up' | 'down' | 'unknown';
  lastCheck: Date | null;
  lastChange: Date | null;
  downtimeStart: Date | null;
}

export interface TokenInfo {
  name: string;
  expiresAt: number; // epoch ms
}

type SendTelegramFn = (chatId: string, text: string) => Promise<boolean>;
type GetChatIdFn = () => string | undefined;
type LoggerFn = { info: (msg: string) => void; error: (msg: string) => void; warn: (msg: string) => void };

// ── Constants ──────────────────────────────────────────────────────────────

const POLL_INTERVAL_MS = 5 * 60 * 1000;       // 5 minutes
const FETCH_TIMEOUT_MS = 10_000;                // 10 seconds
const THROTTLE_WINDOW_MS = 30 * 60 * 1000;     // 30 minutes
const TOKEN_WARNING_DAYS = 7;
const TOKEN_CHECK_HOUR = 8; // 08:00 Europe/Berlin

/** Location staleness alert threshold (default 12h ≈ 4 missed 3h iPhone cycles) */
export const LOCATION_STALE_THRESHOLD_MS = 12 * 60 * 60 * 1000;

/** Re-alert interval while location remains stale (24h) */
export const LOCATION_STALE_RENAG_MS = 24 * 60 * 60 * 1000;

/* Dienstliste seit 29.11.2026 in src/shared/lebenszeichen (DIENSTE). */

// ── Alert Throttling ───────────────────────────────────────────────────────

/** Tracks last alert time per "service:event" key */
const alertThrottleMap = new Map<string, number>();

/**
 * Returns true if the alert should be sent (not throttled).
 * Pure function of the throttle map + current time — easy to test.
 */
export function shouldAlert(
  service: string,
  event: string,
  now: number = Date.now(),
  throttleMap: Map<string, number> = alertThrottleMap,
): boolean {
  const key = `${service}:${event}`;
  const lastSent = throttleMap.get(key);
  if (lastSent && now - lastSent < THROTTLE_WINDOW_MS) {
    return false;
  }
  throttleMap.set(key, now);
  return true;
}

// ── Location Staleness Evaluation ─────────────────────────────────────────

export interface LocationStalenessResult {
  stale: boolean;
  ageHours: number;
  label: string | null;
  noData: boolean;
  updatedAt: string | null;
}

/**
 * Pure function: evaluates whether the latest location event is stale.
 * Returns noData=true when no event exists or updatedAt is invalid — no alert warranted.
 */
export function evaluateLocationStaleness(
  latest: { label: string; updatedAt: string } | null,
  thresholdMs: number = LOCATION_STALE_THRESHOLD_MS,
  now: number = Date.now(),
): LocationStalenessResult {
  if (!latest || !latest.updatedAt) {
    return { stale: false, ageHours: Infinity, label: null, noData: true, updatedAt: null };
  }
  const updatedAtMs = Date.parse(latest.updatedAt);
  if (!Number.isFinite(updatedAtMs)) {
    return { stale: false, ageHours: Infinity, label: latest.label, noData: true, updatedAt: null };
  }
  const ageMs = now - updatedAtMs;
  return {
    stale: ageMs > thresholdMs,
    ageHours: Math.round(ageMs / 3600_000),
    label: latest.label,
    noData: false,
    updatedAt: latest.updatedAt,
  };
}

// ── DB Persistence ─────────────────────────────────────────────────────────

async function loadStateFromDb(): Promise<Map<string, ServiceState>> {
  const map = new Map<string, ServiceState>();
  try {
    const { rows } = await query<{
      service: string;
      status: string;
      last_check: Date | null;
      last_change: Date | null;
      downtime_start: Date | null;
    }>('SELECT service, status, last_check, last_change, downtime_start FROM service_health');

    for (const row of rows) {
      map.set(row.service, {
        service: row.service,
        status: row.status as 'up' | 'down' | 'unknown',
        lastCheck: row.last_check,
        lastChange: row.last_change,
        downtimeStart: row.downtime_start,
      });
    }
  } catch (err: any) {
    // Table might not exist yet on first run before migration
  }
  return map;
}

async function persistState(state: ServiceState): Promise<void> {
  await query(
    `INSERT INTO service_health (service, status, last_check, last_change, downtime_start)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (service) DO UPDATE SET
       status = EXCLUDED.status,
       last_check = EXCLUDED.last_check,
       last_change = EXCLUDED.last_change,
       downtime_start = EXCLUDED.downtime_start`,
    [state.service, state.status, state.lastCheck, state.lastChange, state.downtimeStart],
  );
}

// ── HTTP Health Check ──────────────────────────────────────────────────────


// ── Time Formatting ────────────────────────────────────────────────────────

function berlinTime(date: Date = new Date()): string {
  return date.toLocaleTimeString('de-DE', {
    timeZone: 'Europe/Berlin',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function berlinHour(): number {
  return parseInt(
    new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Berlin', hour: 'numeric', hour12: false }).format(new Date()),
    10,
  );
}

function formatDowntime(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remainMin = minutes % 60;
  return remainMin > 0 ? `${hours}h ${remainMin}m` : `${hours}h`;
}

// ── Token Expiry Check ─────────────────────────────────────────────────────

async function getTokenExpirations(): Promise<TokenInfo[]> {
  const results: TokenInfo[] = [];

  // Instagram (Meta) token monitoring removed 2026-06-28 — Instagram moved to HDCC.

  // Withings: NOT monitored here. The DB field `expires_at` tracks the
  // access token (~3h validity), not the refresh token. The access token is
  // auto-rotated by the Briefing Scheduler (syncWithingsForBriefing), so
  // checking it always yields "0 days" at 08:00 — a false alarm.
  // Real protection: retry-on-401 + Telegram fatal-error in withings.ts.

  return results;
}

// ── Main Monitor Class ─────────────────────────────────────────────────────

export class HealthMonitor {
  private states = new Map<string, ServiceState>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private tokenCheckTimer: ReturnType<typeof setInterval> | null = null;
  private lastTokenCheckDay = '';
  private sendTelegram: SendTelegramFn;
  private getChatId: GetChatIdFn;
  /** Dienst-/Integrationsstörungen gehen an dev (Owner-Auftrag 29.11.2026); Owner nur bei Owner-Aktion */
  private getDevChatId: GetChatIdFn;
  private logger: LoggerFn;
  private locationStale: boolean | null = null;
  private lastStaleAlertAt: number | null = null;

  constructor(opts: {
    sendTelegram: SendTelegramFn;
    getChatId: GetChatIdFn;
    getDevChatId?: GetChatIdFn;
    logger: LoggerFn;
  }) {
    this.sendTelegram = opts.sendTelegram;
    this.getChatId = opts.getChatId;
    this.getDevChatId = opts.getDevChatId ?? opts.getChatId;
    this.logger = opts.logger;
  }

  async start(): Promise<void> {
    // Load persisted state from DB
    this.states = await loadStateFromDb();
    this.logger.info(`[health-monitor] Loaded ${this.states.size} service states from DB`);

    // Run first poll immediately
    await this.pollAll();

    // Schedule periodic polling
    this.pollTimer = setInterval(() => {
      this.pollAll().catch((err) => {
        this.logger.error(`[health-monitor] Poll error: ${err.message}`);
      });
    }, POLL_INTERVAL_MS);

    // Token check every hour (fires at 08:00 Berlin)
    this.tokenCheckTimer = setInterval(() => {
      this.maybeCheckTokens().catch((err) => {
        this.logger.error(`[health-monitor] Token check error: ${err.message}`);
      });
    }, 60 * 60 * 1000); // check hourly whether it's 08:00

    // Also check tokens on start
    await this.maybeCheckTokens();

    this.logger.info('[health-monitor] Started — polling every 5 min, token check daily 08:00');
  }

  stop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.tokenCheckTimer) {
      clearInterval(this.tokenCheckTimer);
      this.tokenCheckTimer = null;
    }
    this.logger.info('[health-monitor] Stopped');
  }

  async pollAll(): Promise<void> {
    const now = new Date();

    /* Seit 29.11.2026 alle Dienste und Integrationen aus src/shared/lebenszeichen (eine Quelle
       mit Statusseite und Tagesprüfung). Pausierte Dienste (Trading) werden nicht überwacht. */
    try {
      const { instagramTaeglicherAbruf } = await import('../instagram/index.js');
      const r = await instagramTaeglicherAbruf();
      if (r.status === 'fehler') this.logger.warn(`[health-monitor] Instagram-Abruf fehlgeschlagen: ${r.fehler}`);
    } catch (err: any) {
      this.logger.error(`[health-monitor] Instagram-Abruf nicht ausführbar: ${err.message}`);
    }
    const zugriff = standardZugriff(query as any);
    let befunde: Befund[] = [];
    try {
      befunde = [...await pruefeDienste(zugriff), ...await pruefeIntegrationen(zugriff)].filter((b) => b.status !== 'paused');
    } catch (err: any) {
      this.logger.error(`[health-monitor] Lebenszeichen nicht prüfbar: ${err.message}`);
    }
    for (const b of befunde) {
      const svc = { name: b.art === 'integration' ? `Integration ${b.name}` : b.name };
      const newStatus: 'up' | 'down' = b.status === 'up' ? 'up' : 'down';
      const prev = this.states.get(svc.name);
      const prevStatus = prev?.status ?? 'unknown';

      const state: ServiceState = {
        service: svc.name,
        status: newStatus,
        lastCheck: now,
        lastChange: prevStatus !== newStatus ? now : (prev?.lastChange ?? now),
        downtimeStart: newStatus === 'down'
          ? (prevStatus === 'down' ? (prev?.downtimeStart ?? now) : now)
          : null,
      };

      this.states.set(svc.name, state);

      // Persist to DB
      try {
        await persistState(state);
      } catch (err: any) {
        this.logger.error(`[health-monitor] DB persist failed for ${svc.name}: ${err.message}`);
      }

      // State transition → alert
      /* Neuer Name ohne Vorzustand (Review 29.11.2026): eine erste Störung meldet sich einmal,
         danach greift der gespeicherte Zustand – kein Alarm alle 5 min. */
      if ((prevStatus !== 'unknown' && prevStatus !== newStatus) || (prevStatus === 'unknown' && newStatus === 'down')) {
        await this.sendAlert(svc.name, newStatus, prev?.downtimeStart ?? null, newStatus === 'down' ? b : undefined);
      }
    }

    // Location staleness check (runs every poll cycle)
    await this.checkLocationStaleness();
  }

  private async sendAlert(
    service: string,
    newStatus: 'up' | 'down',
    prevDowntimeStart: Date | null,
    befund?: Befund,
  ): Promise<void> {
    const chatId = this.getDevChatId();
    if (!chatId) return;

    const event = newStatus === 'down' ? 'down' : 'up';
    if (!shouldAlert(service, event)) {
      this.logger.info(`[health-monitor] Alert throttled: ${service} ${event}`);
      return;
    }

    let text: string;
    if (newStatus === 'down') {
      text = `🔴 ${service} gestört seit ${berlinTime()}${befund ? ` – ${befund.detail}` : ''}`;
      /* Fehlt die dev-Bindung, landet alles bei operativ: dann die Anleitung gleich mitschicken. */
      if (befund?.ownerAktion && this.getChatId() === chatId) text += `\nIhre Aktion: ${befund.ownerAktion}`;
      /* Owner nur, wenn er handeln muss (Zugang neu verbinden), mit Anleitung. */
      const owner = this.getChatId();
      if (befund?.ownerAktion && owner && owner !== chatId) {
        await this.sendTelegram(owner, `⚠️ ${befund.name} gestört – Ihre Aktion: ${befund.ownerAktion}`).catch(() => false);
      }
    } else {
      const downtimeMs = prevDowntimeStart
        ? Date.now() - prevDowntimeStart.getTime()
        : 0;
      text = `✅ ${service} UP at ${berlinTime()}${downtimeMs > 0 ? ` (downtime: ${formatDowntime(downtimeMs)})` : ''}`;
    }

    try {
      await this.sendTelegram(chatId, text);
      this.logger.info(`[health-monitor] Alert sent: ${text}`);
    } catch (err: any) {
      this.logger.error(`[health-monitor] Alert send failed: ${err.message}`);
    }
  }

  private async maybeCheckTokens(): Promise<void> {
    const hour = berlinHour();
    const today = new Date().toISOString().slice(0, 10);

    // Only fire at 08:00 Berlin, once per day
    if (hour !== TOKEN_CHECK_HOUR || this.lastTokenCheckDay === today) return;
    this.lastTokenCheckDay = today;

    const chatId = this.getChatId();
    if (!chatId) return;

    const tokens = await getTokenExpirations();
    const now = Date.now();

    for (const token of tokens) {
      const daysLeft = Math.floor((token.expiresAt - now) / (24 * 60 * 60 * 1000));
      if (daysLeft < TOKEN_WARNING_DAYS) {
        if (shouldAlert(token.name, 'token_expiry')) {
          const text = `⚠️ ${token.name} expires in ${daysLeft} days`;
          try {
            await this.sendTelegram(chatId, text);
            this.logger.info(`[health-monitor] Token alert: ${text}`);
          } catch (err: any) {
            this.logger.error(`[health-monitor] Token alert failed: ${err.message}`);
          }
        }
      }
    }
  }

  // ── Location Staleness Check ───────────────────────────────────────────

  private async checkLocationStaleness(): Promise<void> {
    let latest: { label: string; updatedAt: string } | null = null;
    try {
      const { getLatestLocation } = await import('../../modules/location/store.js');
      latest = await getLatestLocation();
    } catch (err: any) {
      this.logger.error(`[health-monitor] Location query failed: ${err.message}`);
      return;
    }

    const result = evaluateLocationStaleness(latest);

    if (result.noData) {
      this.locationStale = null;
      this.logger.info('[health-monitor] No location events found — skipping staleness check');
      return;
    }

    const now = Date.now();

    if (result.stale && this.locationStale !== true) {
      // Transition fresh → stale: send WARN
      this.locationStale = true;
      this.lastStaleAlertAt = now;
      const chatId = this.getChatId();
      if (chatId && shouldAlert('Location', 'stale')) {
        const time = new Date(result.updatedAt!).toLocaleString('de-DE', { timeZone: 'Europe/Berlin' });
        const text = `⚠️ Standort seit ${result.ageHours}h nicht aktualisiert (letzter: ${result.label}, ${time})`;
        try {
          await this.sendTelegram(chatId, text);
          this.logger.info(`[health-monitor] Alert sent: ${text}`);
        } catch (err: any) {
          this.logger.error(`[health-monitor] Location stale alert failed: ${err.message}`);
        }
      }
    } else if (result.stale && this.locationStale === true) {
      // Still stale: check for 24h reminder
      if (this.lastStaleAlertAt !== null && now - this.lastStaleAlertAt > LOCATION_STALE_RENAG_MS) {
        const chatId = this.getChatId();
        if (chatId && shouldAlert('Location', 'stale_reminder')) {
          const text = `⚠️ Standort weiterhin seit ${result.ageHours}h nicht aktualisiert (letzter: ${result.label})`;
          try {
            await this.sendTelegram(chatId, text);
            this.logger.info(`[health-monitor] Alert sent: ${text}`);
          } catch (err: any) {
            this.logger.error(`[health-monitor] Location stale reminder failed: ${err.message}`);
          }
          this.lastStaleAlertAt = now;
        }
      }
    } else if (!result.stale && this.locationStale === true) {
      // Transition stale → fresh: send recovery
      this.locationStale = false;
      this.lastStaleAlertAt = null;
      const chatId = this.getChatId();
      if (chatId && shouldAlert('Location', 'stale_resolved')) {
        const text = `✅ Standort aktualisiert (${result.label})`;
        try {
          await this.sendTelegram(chatId, text);
          this.logger.info(`[health-monitor] Alert sent: ${text}`);
        } catch (err: any) {
          this.logger.error(`[health-monitor] Location recovery alert failed: ${err.message}`);
        }
      }
    } else {
      // Fresh, was not stale before
      this.locationStale = false;
    }
  }

  /** Get current state (for dashboard API) */
  getStates(): ServiceState[] {
    return Array.from(this.states.values());
  }
}
