/**
 * Dropbox API adapter — fetch-based, no npm SDK.
 *
 * App-Folder scope: all paths relative to /Apps/<app-name>/.
 * Token refresh: lazy, in-memory caching with proactive refresh.
 * Upload: simple (<=150MB) or chunked session (>150MB).
 */


import type { Readable } from "node:stream";

/**
 * Inhalt der Kopfzeile „Dropbox-API-Arg“ (Owner-Befund 13.12.2026: 19 SWT-Dateien mit „Schönhalde“ bzw. „€“ im Namen
 * waren nie lesbar — fetch lehnt Zeichen außerhalb von Latin-1 in Kopfzeilen ab). Dropbox verlangt dafür JSON mit
 * maskierten Nicht-ASCII-Zeichen (\uXXXX); das ist gleichwertig und kommt bei Dropbox als derselbe Pfad an.
 */
export function apiArgKopf(wert: unknown): string {
  return JSON.stringify(wert).replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type DropboxErrorReason =
  | "auth_expired"
  | "auth_refresh_failed"
  | "quota_exceeded"
  | "rate_limited"
  | "network_error"
  | "timeout"
  | "server_error";

export class DropboxError extends Error {
  constructor(
    public readonly reason: DropboxErrorReason,
    message: string,
  ) {
    super(message);
    this.name = "DropboxError";
  }
}

export interface DropboxUploadResult {
  readonly pathDisplay: string;
  readonly size: number;
  readonly contentHash: string;
}

/** Eintrag aus listFolder — nur die Felder, die hier gebraucht werden. */
export interface DropboxEntry {
  readonly tag: "file" | "folder" | "deleted";
  /** Pfad relativ zum App-Ordner, z. B. "/bikosoc-reports/inbox/a.txt". */
  readonly pathLower: string;
  readonly pathDisplay: string;
  readonly name: string;
  readonly size: number;
  /** ISO, Server-Zeit der letzten Aenderung (nur Dateien; Ordner: leer). */
  readonly serverModified?: string;
}

/** Ein Auftrag fuer moveBatch und sein Ergebnis. */
export interface DropboxMoveAuftrag { readonly from: string; readonly to: string }
export interface DropboxMoveErgebnis {
  readonly from: string;
  readonly to: string;
  readonly ok: boolean;
  /** Dropbox-Fehlerbeschreibung, z. B. "to/conflict/file". */
  readonly fehler?: string;
}

/** Eintrag aus listChanges — mit Aenderungsdatum und Inhalts-Hash. */
export interface DropboxChange {
  readonly tag: "file" | "folder" | "deleted";
  readonly id: string;
  readonly pathLower: string;
  readonly pathDisplay: string;
  readonly name: string;
  readonly size: number;
  /** ISO, Server-Zeit der letzten Aenderung (nur Dateien). */
  readonly serverModified: string;
  readonly contentHash: string;
}

export interface DropboxChangePage {
  readonly entries: DropboxChange[];
  readonly cursor: string;
  readonly hasMore: boolean;
}

export interface DropboxAdapter {
  uploadFile(params: {
    path: string;
    body: Buffer;
    contentType: string;
  }): Promise<DropboxUploadResult>;

  uploadFileStream(params: {
    path: string;
    body: Readable;
    totalBytes: number;
  }): Promise<DropboxUploadResult>;

  createFolder(path: string): Promise<void>;

  /** Inhalt eines Ordners. Ein fehlender Ordner liefert eine leere Liste. */
  listFolder(path: string): Promise<DropboxEntry[]>;

  /** Datei herunterladen. */
  downloadFile(path: string): Promise<Buffer>;

  /** Datei verschieben oder umbenennen. */
  moveFile(fromPath: string, toPath: string): Promise<void>;

  /**
   * Viele Dateien in einem Auftrag verschieben (`move_batch_v2`), OHNE
   * Umbenennen: Liegt am Ziel schon eine Datei, schlaegt nur dieser Eintrag
   * fehl, die Quelle bleibt liegen, nichts wird ueberschrieben. Hoechstens
   * 1.000 Eintraege je Aufruf (Grenze von Dropbox). Ergebnis je Eintrag in
   * derselben Reihenfolge (Report-Ablage 26.11.2026).
   */
  moveBatch?(auftraege: DropboxMoveAuftrag[]): Promise<DropboxMoveErgebnis[]>;

  /**
   * Aenderungen seit einem Cursor, rekursiv und nur lesend (Dokumenten-Register
   * 27.10.2026). Ohne Cursor beginnt die Liste bei `path` von vorn; `latest`
   * liefert nur einen Cursor fuer „ab jetzt", ohne Eintraege. Eine Seite je
   * Aufruf — der Aufrufer blaettert, solange `hasMore` wahr ist.
   */
  listChanges?(params: { path: string; cursor?: string; latest?: boolean }): Promise<DropboxChangePage>;

  healthCheck(): Promise<boolean>;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Dropbox-Fehlerobjekt als kurzer Pfad, z. B. {".tag":"to","to":{".tag":"conflict",...}} -> "to/conflict/file". */
export function fehlerPfad(f: unknown): string {
  const teile: string[] = [];
  let x: any = f;
  for (let n = 0; x && typeof x === "object" && typeof x[".tag"] === "string" && n < 5; n++) {
    teile.push(x[".tag"]);
    x = x[x[".tag"]];
  }
  if (typeof x === "string") teile.push(x);
  return teile.join("/") || "unbekannt";
}

/**
 * Wo der bisherige App-Ordner im gesamten Dropbox-Konto liegt.
 *
 * Die alte App „BikosOpenClaw" war auf ihren App-Ordner beschraenkt; alle
 * Pfade im Code sind relativ dazu geschrieben („/bikosoc-reports/inbox").
 * Die neue App „BikosOpenClawFA" sieht das ganze Konto — dieselben Pfade
 * zeigen dort ins Leere, weil der App-Ordner in Wahrheit unter
 * /Apps/bikosoc-reports liegt.
 *
 * Statt alle Pfade im Code umzuschreiben, setzt der Adapter diese Basis davor
 * und nimmt sie aus den Antworten wieder heraus. Der uebrige Code arbeitet
 * weiter im alten Koordinatensystem, und ein Ordner wird nicht verschoben.
 */
export const DROPBOX_BASE = "/Apps/bikosoc-reports";

const API_BASE = "https://api.dropboxapi.com";
const CONTENT_BASE = "https://content.dropboxapi.com";
const SIMPLE_UPLOAD_LIMIT = 150 * 1024 * 1024; // 150 MB
const CHUNK_TIMEOUT_MS = 120_000;
const REFRESH_BUFFER_MS = 5 * 60 * 1000; // 5 min before expiry

// ---------------------------------------------------------------------------
// Implementation
// ---------------------------------------------------------------------------

interface TokenCache {
  accessToken: string;
  expiresAt: number;
}

export function createDropboxAdapter(params: {
  appKey: string;
  /** Entfaellt bei PKCE: Die neue App arbeitet ohne Secret. */
  appSecret?: string;
  refreshToken: string;
  /** Praefix fuer alle Pfade, siehe DROPBOX_BASE. Leer = App-Ordner-Betrieb. */
  basis?: string;
  fetchImpl?: typeof fetch;
}): DropboxAdapter {
  const { appKey, appSecret, refreshToken } = params;
  const basis = (params.basis ?? "").replace(/\/$/, "");
  const fetchFn = params.fetchImpl ?? fetch;
  let tokenCache: TokenCache | null = null;

  async function refreshAccessToken(): Promise<string> {
    /* Ein mit PKCE geholter Refresh-Token wird ohne Secret erneuert. Die alte
       App braucht es weiterhin — deshalb nur anhaengen, wenn gesetzt. */
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: appKey,
    });
    if (appSecret) body.set("client_secret", appSecret);

    let response: Response;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30_000);
      response = await fetchFn(`${API_BASE}/oauth2/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
        signal: controller.signal,
      });
      clearTimeout(timer);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw new DropboxError("timeout", "Token refresh timed out");
      }
      throw new DropboxError("network_error", `Token refresh failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (!response.ok) {
      throw new DropboxError("auth_refresh_failed", `Token refresh returned ${String(response.status)}`);
    }

    const data = (await response.json()) as Record<string, unknown>;
    const accessToken = data["access_token"] as string;
    const expiresIn = (data["expires_in"] as number) ?? 14400;

    tokenCache = {
      accessToken,
      expiresAt: Date.now() + expiresIn * 1000,
    };

    return accessToken;
  }

  async function getAccessToken(): Promise<string> {
    if (tokenCache && Date.now() < tokenCache.expiresAt - REFRESH_BUFFER_MS) {
      return tokenCache.accessToken;
    }
    return refreshAccessToken();
  }

  function mapError(status: number, body: string): DropboxError {
    if (status === 401) return new DropboxError("auth_expired", "Dropbox token expired or revoked");
    if (status === 429) return new DropboxError("rate_limited", "Dropbox rate limit exceeded");
    if (status >= 500) return new DropboxError("server_error", `Dropbox server error ${String(status)}`);

    // Check for specific error tags in the body
    if (body.includes("insufficient_space")) {
      return new DropboxError("quota_exceeded", "Dropbox storage quota exceeded");
    }

    return new DropboxError("server_error", `Dropbox API error ${String(status)}: ${body.slice(0, 200)}`);
  }

  async function apiCall(
    url: string,
    token: string,
    options: {
      method?: string;
      headers?: Record<string, string>;
      body?: Buffer | string | null;
      timeoutMs?: number;
    },
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 60_000);
    try {
      return await fetchFn(url, {
        method: options.method ?? "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          ...options.headers,
        },
        body: options.body as BodyInit | null | undefined,
        signal: controller.signal,
      });
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw new DropboxError("timeout", "Dropbox API call timed out");
      }
      throw new DropboxError("network_error", `Dropbox network error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Execute an API call with automatic token refresh on 401. */
  async function apiCallWithRefresh(
    url: string,
    options: {
      method?: string;
      headers?: Record<string, string>;
      body?: Buffer | string | null;
      timeoutMs?: number;
    },
  ): Promise<Response> {
    let token = await getAccessToken();
    let response = await apiCall(url, token, options);

    if (response.status === 401) {
      // Token expired — refresh and retry once
      tokenCache = null;
      token = await refreshAccessToken();
      response = await apiCall(url, token, options);
    }

    return response;
  }

  const roh: DropboxAdapter = {
    async uploadFile(uploadParams): Promise<DropboxUploadResult> {
      const apiArg = apiArgKopf({
        path: uploadParams.path,
        mode: "overwrite",
        autorename: false,
        mute: true,
      });

      const response = await apiCallWithRefresh(
        `${CONTENT_BASE}/2/files/upload`,
        {
          headers: {
            "Dropbox-API-Arg": apiArg,
            "Content-Type": "application/octet-stream",
          },
          body: uploadParams.body,
          timeoutMs: CHUNK_TIMEOUT_MS,
        },
      );

      if (!response.ok) {
        const errorBody = await response.text();
        throw mapError(response.status, errorBody);
      }

      const data = (await response.json()) as Record<string, unknown>;
      return {
        pathDisplay: (data["path_display"] as string) ?? uploadParams.path,
        size: (data["size"] as number) ?? uploadParams.body.length,
        contentHash: (data["content_hash"] as string) ?? "",
      };
    },

    async uploadFileStream(streamParams): Promise<DropboxUploadResult> {
      if (streamParams.totalBytes <= SIMPLE_UPLOAD_LIMIT) {
        // Collect stream to buffer and use simple upload
        const chunks: Buffer[] = [];
        for await (const chunk of streamParams.body) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
        }
        const buffer = Buffer.concat(chunks);
        return this.uploadFile({
          path: streamParams.path,
          body: buffer,
          contentType: "application/octet-stream",
        });
      }

      // Chunked session upload
      let token = await getAccessToken();
      let sessionId: string | undefined;
      let offset = 0;

      for await (const rawChunk of streamParams.body) {
        const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk as Uint8Array);

        if (sessionId === undefined) {
          // Start session with first chunk
          const response = await apiCall(
            `${CONTENT_BASE}/2/files/upload_session/start`,
            token,
            {
              headers: {
                "Dropbox-API-Arg": apiArgKopf({ close: false }),
                "Content-Type": "application/octet-stream",
              },
              body: chunk,
              timeoutMs: CHUNK_TIMEOUT_MS,
            },
          );
          if (response.status === 401) {
            tokenCache = null;
            token = await refreshAccessToken();
            const retryResp = await apiCall(
              `${CONTENT_BASE}/2/files/upload_session/start`,
              token,
              {
                headers: {
                  "Dropbox-API-Arg": apiArgKopf({ close: false }),
                  "Content-Type": "application/octet-stream",
                },
                body: chunk,
                timeoutMs: CHUNK_TIMEOUT_MS,
              },
            );
            if (!retryResp.ok) {
              const errorBody = await retryResp.text();
              throw mapError(retryResp.status, errorBody);
            }
            const data = (await retryResp.json()) as Record<string, unknown>;
            sessionId = data["session_id"] as string;
          } else if (!response.ok) {
            const errorBody = await response.text();
            throw mapError(response.status, errorBody);
          } else {
            const data = (await response.json()) as Record<string, unknown>;
            sessionId = data["session_id"] as string;
          }
          offset = chunk.length;
        } else {
          // Append chunk
          const apiArg = apiArgKopf({
            cursor: { session_id: sessionId, offset },
            close: false,
          });
          const response = await apiCall(
            `${CONTENT_BASE}/2/files/upload_session/append_v2`,
            token,
            {
              headers: {
                "Dropbox-API-Arg": apiArg,
                "Content-Type": "application/octet-stream",
              },
              body: chunk,
              timeoutMs: CHUNK_TIMEOUT_MS,
            },
          );
          if (!response.ok) {
            const errorBody = await response.text();
            throw mapError(response.status, errorBody);
          }
          offset += chunk.length;
        }
      }

      // Finish session
      if (sessionId === undefined) {
        throw new DropboxError("network_error", "No data received from stream");
      }

      const finishArg = apiArgKopf({
        cursor: { session_id: sessionId, offset },
        commit: {
          path: streamParams.path,
          mode: "overwrite",
          autorename: false,
          mute: true,
        },
      });

      const finishResp = await apiCall(
        `${CONTENT_BASE}/2/files/upload_session/finish`,
        token,
        {
          headers: {
            "Dropbox-API-Arg": finishArg,
            "Content-Type": "application/octet-stream",
          },
          body: null,
          timeoutMs: CHUNK_TIMEOUT_MS,
        },
      );

      if (!finishResp.ok) {
        const errorBody = await finishResp.text();
        throw mapError(finishResp.status, errorBody);
      }

      const finishData = (await finishResp.json()) as Record<string, unknown>;
      return {
        pathDisplay: (finishData["path_display"] as string) ?? streamParams.path,
        size: (finishData["size"] as number) ?? offset,
        contentHash: (finishData["content_hash"] as string) ?? "",
      };
    },

    async createFolder(folderPath): Promise<void> {
      const response = await apiCallWithRefresh(
        `${API_BASE}/2/files/create_folder_v2`,
        {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: folderPath, autorename: false }),
        },
      );

      if (response.ok) return;

      const errorBody = await response.text();

      // 409 path/conflict/folder is idempotent — ignore
      if (response.status === 409 && errorBody.includes("conflict")) {
        return;
      }

      throw mapError(response.status, errorBody);
    },

    /**
     * Inhalt eines Ordners — VOLLSTAENDIG, ueber alle Seiten.
     *
     * ANLASS (17.10.2026): Hier stand nur der erste Aufruf mit `limit: 200`.
     * Dropbox antwortet dann mit 200 Eintraegen, einem Cursor und
     * `has_more: true`; beides wurde weggeworfen. Der Reportordner enthaelt
     * laengst mehr als 200 Dateien — eine Suche nach den Reports der letzten
     * Tage lief deshalb ins Leere, und zwar ohne Fehlermeldung. Genau der
     * Fall, vor dem die Suchregel warnt: Eine leere Trefferliste belegt
     * nicht, dass nichts da ist.
     *
     * Jetzt wird geblaettert, bis `has_more` falsch ist. Die Obergrenze von
     * 50 Seiten (10.000 Eintraege) ist eine Reissleine gegen eine
     * Endlosschleife, falls der Cursor nicht vorankommt.
     */
    async listFolder(folderPath): Promise<DropboxEntry[]> {
      const roh: Record<string, unknown>[] = [];
      let cursor: string | null = null;
      let seiten = 0;

      for (;;) {
        const response: Response = cursor
          ? await apiCallWithRefresh(`${API_BASE}/2/files/list_folder/continue`, {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cursor }),
          })
          : await apiCallWithRefresh(`${API_BASE}/2/files/list_folder`, {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path: folderPath, recursive: false, limit: 200 }),
          });

        if (!response.ok) {
          const errorBody = await response.text();
          // Ein noch nicht angelegter Ordner ist kein Fehler fuer den Aufrufer.
          if (response.status === 409 && errorBody.includes("not_found")) return [];
          throw mapError(response.status, errorBody);
        }

        const data = (await response.json()) as Record<string, unknown>;
        roh.push(...((data["entries"] as Record<string, unknown>[]) ?? []));

        const weiter = data["has_more"] === true;
        const naechster = (data["cursor"] as string) || "";
        if (!weiter || !naechster || ++seiten >= 50) break;
        cursor = naechster;
      }

      return roh.map((e) => ({
        tag: (e[".tag"] as DropboxEntry["tag"]) ?? "file",
        pathLower: (e["path_lower"] as string) ?? "",
        pathDisplay: (e["path_display"] as string) ?? "",
        name: (e["name"] as string) ?? "",
        size: (e["size"] as number) ?? 0,
        serverModified: (e["server_modified"] as string) ?? "",
      }));
    },

    async downloadFile(filePath): Promise<Buffer> {
      const response = await apiCallWithRefresh(
        `${CONTENT_BASE}/2/files/download`,
        {
          headers: { "Dropbox-API-Arg": apiArgKopf({ path: filePath }) },
          body: null,
        },
      );

      if (!response.ok) {
        const errorBody = await response.text();
        throw mapError(response.status, errorBody);
      }

      return Buffer.from(await response.arrayBuffer());
    },

    async listChanges({ path, cursor, latest }): Promise<DropboxChangePage> {
      const url = cursor
        ? `${API_BASE}/2/files/list_folder/continue`
        : latest
          ? `${API_BASE}/2/files/list_folder/get_latest_cursor`
          : `${API_BASE}/2/files/list_folder`;
      const body = cursor
        ? { cursor }
        : { path, recursive: true, include_deleted: false, limit: 2000 };
      const response = await apiCallWithRefresh(url, {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw mapError(response.status, await response.text());
      const data = (await response.json()) as Record<string, unknown>;
      return {
        entries: ((data["entries"] as Record<string, unknown>[]) ?? []).map((e) => ({
          tag: (e[".tag"] as DropboxChange["tag"]) ?? "file",
          id: (e["id"] as string) ?? "",
          pathLower: (e["path_lower"] as string) ?? "",
          pathDisplay: (e["path_display"] as string) ?? "",
          name: (e["name"] as string) ?? "",
          size: (e["size"] as number) ?? 0,
          serverModified: (e["server_modified"] as string) ?? "",
          contentHash: (e["content_hash"] as string) ?? "",
        })),
        cursor: (data["cursor"] as string) ?? "",
        hasMore: data["has_more"] === true,
      };
    },

    async moveFile(fromPath, toPath): Promise<void> {
      const response = await apiCallWithRefresh(
        `${API_BASE}/2/files/move_v2`,
        {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            from_path: fromPath,
            to_path: toPath,
            autorename: true,
          }),
        },
      );

      if (response.ok) return;

      const errorBody = await response.text();
      throw mapError(response.status, errorBody);
    },

    async moveBatch(auftraege): Promise<DropboxMoveErgebnis[]> {
      if (auftraege.length === 0) return [];
      if (auftraege.length > 1000) throw new Error(`moveBatch: ${auftraege.length} Eintraege, hoechstens 1000`);
      const post = async (pfad: string, body: unknown): Promise<Record<string, any>> => {
        const r = await apiCallWithRefresh(`${API_BASE}/2/${pfad}`, {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (!r.ok) throw mapError(r.status, await r.text());
        return (await r.json()) as Record<string, any>;
      };
      let antwort = await post("files/move_batch_v2", {
        entries: auftraege.map((a) => ({ from_path: a.from, to_path: a.to })),
        autorename: false,
        allow_ownership_transfer: false,
      });
      const jobId = antwort["async_job_id"] as string | undefined;
      let fehlversuche = 0;
      /* Grosse Auftraege laufen bei Dropbox asynchron. Abfragen, bis fertig;
         Reissleine nach 15 Minuten, damit ein haengender Job den Lauf nicht
         ewig festhaelt. Er laeuft bei Dropbox trotzdem zu Ende. */
      for (let n = 0; jobId && (antwort[".tag"] === "async_job_id" || antwort[".tag"] === "in_progress"); n++) {
        if (n >= 450) throw new Error(`moveBatch: Job ${jobId} nach 15 Minuten nicht fertig`);
        await new Promise((res) => setTimeout(res, n === 0 ? 500 : 2000));
        /* Ein voruebergehender Fehler (429/5xx) bei der Statusabfrage darf den
           Lauf nicht abbrechen: Dropbox verschiebt trotzdem weiter, und die
           Meldung „0 verschoben" waere falsch (Review 26.11.2026). Erst nach
           fuenf Fehlversuchen hintereinander wird abgebrochen. */
        try {
          antwort = await post("files/move_batch/check_v2", { async_job_id: jobId });
          fehlversuche = 0;
        } catch (e) {
          if (++fehlversuche >= 5) {
            throw new Error(`moveBatch: Status von Job ${jobId} nicht abrufbar (${e instanceof Error ? e.message : String(e)}) — Dropbox verschiebt moeglicherweise weiter`);
          }
        }
      }
      if (antwort[".tag"] === "failed") throw new Error(`moveBatch: Job fehlgeschlagen ${JSON.stringify(antwort).slice(0, 300)}`);
      const eintraege = (antwort["entries"] as Record<string, any>[]) ?? [];
      return auftraege.map((a, i) => {
        const e = eintraege[i];
        if (e && e[".tag"] === "success") return { ...a, ok: true };
        return { ...a, ok: false, fehler: e ? fehlerPfad(e["failure"]) : "keine Antwort" };
      });
    },

    async healthCheck(): Promise<boolean> {
      const testPath = "/healthcheck.txt";
      const testBody = Buffer.from(`bikosoc Dropbox connection verified: ${new Date().toISOString()}\n`);

      await this.uploadFile({ path: testPath, body: testBody, contentType: "text/plain" });

      // Delete the test file
      const response = await apiCallWithRefresh(
        `${API_BASE}/2/files/delete_v2`,
        {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: testPath }),
        },
      );

      return response.ok;
    },
  };

  if (!basis) return roh;

  /* Pfade hinein praefixen, aus den Antworten wieder herausnehmen. Dropbox
     liefert `path_lower` klein geschrieben — deshalb wird beim Entfernen ohne
     Ruecksicht auf Gross- und Kleinschreibung verglichen. */
  const hinein = (p: string): string =>
    !p ? basis : p.toLowerCase().startsWith(basis.toLowerCase()) ? p : `${basis}${p}`;
  const heraus = (p: string): string =>
    p.toLowerCase().startsWith(basis.toLowerCase()) ? p.slice(basis.length) || "/" : p;

  return {
    async uploadFile(p) {
      const r = await roh.uploadFile({ ...p, path: hinein(p.path) });
      return { ...r, pathDisplay: heraus(r.pathDisplay) };
    },
    async uploadFileStream(p) {
      const r = await roh.uploadFileStream({ ...p, path: hinein(p.path) });
      return { ...r, pathDisplay: heraus(r.pathDisplay) };
    },
    createFolder: (p) => roh.createFolder(hinein(p)),
    async listFolder(p) {
      const eintraege = await roh.listFolder(hinein(p));
      return eintraege.map((e) => ({
        ...e, pathLower: heraus(e.pathLower), pathDisplay: heraus(e.pathDisplay),
      }));
    },
    downloadFile: (p) => roh.downloadFile(hinein(p)),
    moveFile: (von, nach) => roh.moveFile(hinein(von), hinein(nach)),
    async moveBatch(auftraege) {
      const erg = await roh.moveBatch!(auftraege.map((a) => ({ from: hinein(a.from), to: hinein(a.to) })));
      return erg.map((e, i) => ({ ...e, from: auftraege[i].from, to: auftraege[i].to }));
    },
    async listChanges(p) {
      const seite = await roh.listChanges!({ ...p, path: hinein(p.path) });
      return {
        ...seite,
        entries: seite.entries.map((e) => ({
          ...e, pathLower: heraus(e.pathLower), pathDisplay: heraus(e.pathDisplay),
        })),
      };
    },
    /* Bewusst nur lesend: Mit Vollzugriff waere eine Testdatei im Wurzel-
       verzeichnis des Kontos das Letzte, was hier entstehen soll. */
    async healthCheck() {
      await roh.listFolder(basis);
      return true;
    },
  };
}
