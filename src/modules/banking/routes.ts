/**
 * banking/routes — HTTP API endpoints for Banking module.
 * Sprint 7b Etappe c: Follows fleet/routes.ts pattern exactly.
 * Auth: Bearer CORE_SERVICE_TOKEN. Actor from X-Actor header.
 */
import { quellenStand } from './quellen.js';
import { unterstuetzteBank, bereinigeKennung } from './banken.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseJsonBody } from '../../util/body-parser.js';
import { withContext, generateId } from '../../shared/correlation/index.js';
import * as audit from '../../shared/audit/index.js';
import { createApprovalPreview, validateApprovalToken } from '../../middleware/approval.js';
import { requiresApproval as checkRequiresApproval } from '../../middleware/approval-registry.js';
import { isSensitiveRoute, markSensitiveResponse, checkSensitiveRateLimit } from '../../middleware/sensitive-body.js';
import {
  listInstitutions, listAccounts, listTransactions, listTransactionsForDisplay,
  archiveAccount, deleteAccount,
  upsertInstitution, decideReuse,
  getUniformInstitutionId, bulkArchiveAccounts, renameAccount,
} from './store.js';
import { getClient } from '../../shared/db/index.js';
import { initiateConnect, completeTan } from './tan-bridge.js';
import { getSyncStatus, runWeeklySyncWithReport } from './sync-engine.js';
import { importiereUmsaetze } from './import.js';
import * as sidecar from './sidecar-client.js';

// ── Helpers ──────────────────────────────────────────────────────────────────

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function err(res: ServerResponse, status: number, message: string, code?: string) {
  json(res, status, { ok: false, error: message, ...(code ? { code } : {}) });
}

/** Validate approval token with full signature. Returns true if valid. */
async function checkApproval(
  req: IncomingMessage, res: ServerResponse,
  endpointKey: string, sessionId: string, actor: string,
  method: string, body: unknown,
): Promise<boolean> {
  if (!checkRequiresApproval(endpointKey)) return true;
  const approvalToken = req.headers['x-approval-token'] as string;
  if (!approvalToken) {
    err(res, 403, 'Approval required', 'APPROVAL_REQUIRED');
    return false;
  }
  const result = await validateApprovalToken(approvalToken, sessionId, actor, method, endpointKey, body);
  if (!result.valid) {
    err(res, 403, result.error || 'Invalid approval token', result.code || 'INVALID_APPROVAL');
    return false;
  }
  return true;
}

// ── Route registration ───────────────────────────────────────────────────────

export function registerBankingHttpRoutes(api: any) {
  const coreServiceToken = process.env.CORE_SERVICE_TOKEN || '';

  function authCheck(req: IncomingMessage, res: ServerResponse): boolean {
    const authHeader = req.headers?.authorization || '';
    if (!coreServiceToken || authHeader !== `Bearer ${coreServiceToken}`) {
      err(res, 401, 'Unauthorized');
      return false;
    }
    return true;
  }

  const bankingHandler = async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = url.pathname;

    // Handle both /api/banking and /api/internal/banking
    const isBankingRoute = pathname.startsWith('/api/banking');
    const isInternalRoute = pathname.startsWith('/api/internal/banking');

    if (!authCheck(req, res)) return true;
    const actor = (req.headers['x-actor'] as string) || 'system';
    const requestId = (req.headers['x-request-id'] as string) || generateId();
    const sessionId = (req.headers['x-dashboard-session-id'] as string) || '';

    try {
      // ── Public banking routes (/api/banking/*) ──────────────────────────
      if (isBankingRoute) {
        const rest = pathname.replace(/^\/api\/banking\/?/, '');
        const segments = rest.split('/').filter(Boolean);
        const resource = segments[0] || '';

        // GET /api/banking/quellen — Quellenregister (Owner-Freigabe 10.12.2026, Punkt 3), nur lesend
        if (resource === 'quellen' && !segments[1] && req.method === 'GET') {
          try { json(res, 200, await quellenStand()); } catch (e: any) { err(res, 500, e.message); }
          return true;
        }

        // GET /api/banking/institutions
        if (resource === 'institutions' && req.method === 'GET') {
          await withContext({ requestId, actor, source: 'dashboard' }, async () => {
            try {
              const institutions = await listInstitutions();
              json(res, 200, institutions);
            } catch (e: any) { err(res, 500, e.message); }
          });
          return true;
        }

        // GET /api/banking/accounts
        if (resource === 'accounts' && !segments[1] && req.method === 'GET') {
          await withContext({ requestId, actor, source: 'dashboard' }, async () => {
            try {
              const status = url.searchParams.get('status') || undefined;
              const institutionId = url.searchParams.get('institution_id');
              const accounts = await listAccounts({
                status: status || undefined,
                institution_id: institutionId ? parseInt(institutionId, 10) : undefined,
              });
              json(res, 200, accounts);
            } catch (e: any) { err(res, 500, e.message); }
          });
          return true;
        }

        // POST /api/banking/accounts/bulk-archive
        if (resource === 'accounts' && segments[1] === 'bulk-archive' && req.method === 'POST') {
          await withContext({ requestId, actor, source: 'dashboard' }, async () => {
            try {
              const body = await parseJsonBody(req);
              const rawIds = body.account_ids;

              // Validation: must be non-empty array of positive integers
              if (!Array.isArray(rawIds) || rawIds.length === 0) {
                err(res, 400, 'account_ids must be a non-empty array'); return;
              }
              for (const id of rawIds) {
                if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
                  err(res, 400, 'All account_ids must be positive integers'); return;
                }
              }

              // Dedup + sort for canonical hashing
              const sortedIds = [...new Set(rawIds as number[])].sort((a, b) => a - b);

              // Batch limit
              if (sortedIds.length > 50) {
                err(res, 400, 'Maximum 50 accounts per bulk-archive request'); return;
              }

              // Cross-institution check
              const institutionId = await getUniformInstitutionId(sortedIds);
              if (institutionId === null) {
                err(res, 400, 'All accounts must belong to the same institution'); return;
              }

              // Approval check with normalized body
              const normalizedBody = { account_ids: sortedIds };
              if (!(await checkApproval(req, res, 'banking-accounts.bulk-archive', sessionId, actor, 'POST', normalizedBody))) return;

              // Execute in transaction
              const client = await getClient();
              try {
                await client.query('BEGIN');
                const result = await bulkArchiveAccounts(client, sortedIds, institutionId, actor);
                await client.query('COMMIT');
                json(res, 200, { ok: true, ...result });
              } catch (e) {
                await client.query('ROLLBACK').catch(() => {});
                throw e;
              } finally {
                client.release();
              }
            } catch (e: any) { err(res, 500, e.message); }
          });
          return true;
        }

        // PATCH /api/banking/accounts/:id — Anzeigename und Inhaber setzen
        if (resource === 'accounts' && segments[1] && !segments[2] && req.method === 'PATCH') {
          await withContext({ requestId, actor, source: 'dashboard' }, async () => {
            try {
              const accountId = parseInt(segments[1], 10);
              if (!Number.isInteger(accountId) || accountId <= 0) {
                err(res, 400, 'account id ist ungueltig'); return;
              }
              const body = await parseJsonBody<any>(req);
              const felder: { displayName?: string; ownerName?: string } = {};
              if (typeof body?.display_name === 'string' && body.display_name.trim()) {
                felder.displayName = body.display_name.trim();
              }
              if (typeof body?.owner_name === 'string' && body.owner_name.trim()) {
                felder.ownerName = body.owner_name.trim();
              }
              if (Object.keys(felder).length === 0) {
                err(res, 400, 'display_name oder owner_name erforderlich'); return;
              }
              const konto = await renameAccount(accountId, felder, actor);
              if (!konto) { err(res, 404, 'Konto nicht gefunden'); return; }
              json(res, 200, konto);
            } catch (e: any) { err(res, 500, e.message); }
          });
          return true;
        }

        // Routes on /api/banking/accounts/:id/*
        if (resource === 'accounts' && segments[1]) {
          const accountId = parseInt(segments[1], 10);
          const sub = segments[2];

          // GET /api/banking/accounts/:id/transactions
          if (sub === 'transactions' && req.method === 'GET') {
            await withContext({ requestId, actor, source: 'dashboard' }, async () => {
              try {
                const from = url.searchParams.get('from') || undefined;
                const to = url.searchParams.get('to') || undefined;
                const limit = url.searchParams.get('limit')
                  ? parseInt(url.searchParams.get('limit')!, 10)
                  : undefined;
                /* Fuer die Anzeige: jede Buchung genau einmal und mit ihrer
                   Zuordnung. Wer die Rohliste braucht, haengt ?roh=1 an. */
                const txns = url.searchParams.get('roh') === '1'
                  ? await listTransactions(accountId, from, to, limit)
                  : await listTransactionsForDisplay(accountId, from, to, limit);
                json(res, 200, txns);
              } catch (e: any) { err(res, 500, e.message); }
            });
            return true;
          }

          /* POST /api/banking/accounts/:id/sync — „Abgleich jetzt"
             (Owner-Entscheidung 07.10.2026, loest den Skeleton ab)

             Derselbe Weg wie der Montagslauf: `runWeeklySyncWithReport` holt
             Salden UND Umsaetze aller aktiven Konten des Instituts und
             protokolliert jeden Lauf in `banking_sync_runs`. Es gibt bewusst
             keinen zweiten Abgleichspfad — ein Knopf, der etwas anderes tut als
             der Zeitplan, waere eine zweite Fehlerquelle.

             Die Kennung im Pfad bestimmt das Institut; der Abgleich laeuft
             danach ueber alle aktiven Konten dieses Instituts. Das steht so im
             Genehmigungsdialog.

             Genehmigungspflichtig (`banking-accounts.sync`): der Aufruf nimmt
             Bankkontakt auf und kann eine pushTAN-Anforderung ausloesen. */
          if (sub === 'sync' && req.method === 'POST') {
            await withContext({ requestId, actor, source: 'dashboard' }, async () => {
              try {
                const body = await parseJsonBody(req).catch(() => ({}));
                if (!(await checkApproval(req, res, 'banking-accounts.sync', sessionId, actor, 'POST', body))) return;

                const accounts = await listAccounts({ status: 'active' });
                const konto = accounts.find(a => Number(a.id) === accountId);
                if (!konto) { err(res, 404, 'Aktives Konto nicht gefunden'); return; }

                const report = await runWeeklySyncWithReport({
                  runPhase: 'manual',
                  triggerSource: 'dashboard',
                  triggerId: String(accountId),
                });

                await audit.log({
                  module: 'banking', action: 'account.sync_requested',
                  entityType: 'banking_account', entityId: String(accountId),
                  after: {
                    institution_id: String(konto.institutionId),
                    status: report.status,
                    accounts_synced: report.accountsSynced,
                    transactions_new: report.transactionsNew,
                  },
                });

                json(res, 200, {
                  ok: report.status === 'SUCCESS_FULL',
                  status: report.status,
                  meldung: report.telegram,
                  konten_abgeglichen: report.accountsSynced,
                  umsaetze_neu: report.transactionsNew,
                });
              } catch (e: any) { err(res, 500, e.message); }
            });
            return true;
          }

          // POST /api/banking/accounts/:id/archive
          if (sub === 'archive' && req.method === 'POST') {
            await withContext({ requestId, actor, source: 'dashboard' }, async () => {
              try {
                const body = await parseJsonBody(req).catch(() => ({}));
                if (!(await checkApproval(req, res, 'banking-accounts.archive', sessionId, actor, 'POST', body))) return;
                const result = await archiveAccount(accountId, actor);
                if (!result) { err(res, 404, 'Account not found'); return; }
                json(res, 200, result);
              } catch (e: any) { err(res, 500, e.message); }
            });
            return true;
          }

          // DELETE /api/banking/accounts/:id
          if (!sub && req.method === 'DELETE') {
            await withContext({ requestId, actor, source: 'dashboard' }, async () => {
              try {
                const body = {};
                if (!(await checkApproval(req, res, 'banking-accounts.delete', sessionId, actor, 'DELETE', body))) return;
                const deleted = await deleteAccount(accountId, actor);
                if (!deleted) { err(res, 404, 'Account not found'); return; }
                json(res, 200, { ok: true });
              } catch (e: any) { err(res, 500, e.message); }
            });
            return true;
          }

          return false;
        }

        /**
         * POST /api/banking/connect — Sensitive + approval + rate-limit
         *
         * Two call modes (Etappe d.1):
         *   1. Telegram flow:   { session_id }
         *      → session already exists in DB, go straight to sidecar connect
         *   2. Dashboard flow:  { blz, user_id, pin, bank_name?, fints_url?, product_id?, tan_medium? }
         *      → upsert institution + create session inline, then sidecar connect
         *
         * Both modes funnel into initiateConnect(sessionId) from tan-bridge.ts.
         * PIN is never persisted beyond the encrypted session_state in Postgres.
         */
        if (resource === 'connect' && req.method === 'POST') {
          await withContext({ requestId, actor, source: 'dashboard' }, async () => {
            try {
              // Sensitive route handling
              markSensitiveResponse(res);
              if (!checkSensitiveRateLimit(actor, 'POST', '/api/banking/connect')) {
                err(res, 429, 'Rate limit exceeded for sensitive operation', 'RATE_LIMITED');
                return;
              }

              const body = await parseJsonBody(req);
              if (!(await checkApproval(req, res, 'banking-connect.initiate', sessionId, actor, 'POST', body))) return;

              // Accept either { session_id } or { blz, user_id, pin } (Dashboard form flow)
              let connectSessionId: number;
              let reuseCtx: { reuseMode: 'reuse' | 'fresh'; sessionId: number; clientDataB64: string | null } | undefined;
              if (body.session_id) {
                connectSessionId = Number(body.session_id);
              } else if (body.blz && body.user_id && body.pin) {
                // Dashboard credential flow: upsert institution + decideReuse (find-or-create).
                // Name und FinTS-Adresse kommen aus der festen Bankliste, nicht aus der
                // Anfrage (20.10.2026) — eine bekannte BLZ trifft so immer ihren
                // vorhandenen Institutseintrag, es entsteht kein zweiter.
                if (!bereinigeKennung(body.user_id)) {
                  err(res, 400, 'Kennung fehlt');
                  return;
                }
                const bank = unterstuetzteBank(body.blz);
                if (!bank) {
                  err(res, 400, `Bank ${String(body.blz).slice(0, 8)} wird nicht unterstuetzt`);
                  return;
                }
                const inst = await upsertInstitution(
                  bank.blz,
                  bank.name,
                  null,
                  bank.fintsUrl,
                  actor,
                );
                const ctx = await decideReuse(
                  inst.id,
                  // erst nach checkApproval: die Freigabe ist an den Anfrageinhalt gebunden
                  bereinigeKennung(body.user_id),
                  body.pin,
                  body.product_id || 'env-default',
                  // TAN-Verfahren: bei Banken mit festem Verfahren (Volksbank → SecureGo
                  // plus) aus der Bankliste; sonst wie bisher aus dem Formular, aber
                  // nie „SecureGo" für eine Bank, die es nicht vorsieht.
                  bank.tanVerfahren ?? (body.tan_medium === 'SecureGo' ? undefined : (body.tan_medium || undefined)),
                  actor,
                );
                connectSessionId = ctx.sessionId;
                reuseCtx = ctx;
              } else {
                err(res, 400, 'session_id or (blz, user_id, pin) required');
                return;
              }

              const result = await initiateConnect(connectSessionId, reuseCtx?.clientDataB64 ?? null);

              // Audit successful session reuse
              if (reuseCtx?.reuseMode === 'reuse' && result.status === 'connected') {
                await audit.log({
                  module: 'banking', action: 'session.reused',
                  entityType: 'banking_session', entityId: String(reuseCtx.sessionId),
                  after: null,
                });
              }

              json(res, 200, { ...result, session_id: connectSessionId, reuse_mode: reuseCtx?.reuseMode ?? 'direct' });
            } catch (e: any) { err(res, 500, e.message); }
          });
          return true;
        }

        // POST /api/banking/complete-tan — Sensitive (conditional)
        if (resource === 'complete-tan' && req.method === 'POST') {
          await withContext({ requestId, actor, source: 'dashboard' }, async () => {
            try {
              markSensitiveResponse(res);

              const body = await parseJsonBody(req);
              if (!body.session_id || typeof body.tan !== 'string') {
                err(res, 400, 'session_id and tan (string) required');
                return;
              }

              const result = await completeTan(Number(body.session_id), String(body.tan));
              json(res, 200, result);
            } catch (e: any) { err(res, 500, e.message); }
          });
          return true;
        }

        // DELETE /api/banking/session/:sessionId — fire-and-forget cancel parked sidecar session
        if (resource === 'session' && segments[1] && req.method === 'DELETE') {
          const sid = parseInt(segments[1], 10);
          if (isNaN(sid)) { err(res, 400, 'Invalid session_id'); return true; }
          sidecar.cancelSession(sid).catch(() => {});
          res.writeHead(204);
          res.end();
          return true;
        }

        // GET /api/banking/abruf-status/:sessionId — Phase des Abrufs nach dem
        // Verbinden, für den Hinweis zur zweiten Freigabe (23.10.2026). Nur lesend.
        if (resource === 'abruf-status' && segments[1] && req.method === 'GET') {
          const sid = parseInt(segments[1], 10);
          if (isNaN(sid)) { err(res, 400, 'Invalid session_id'); return true; }
          json(res, 200, await sidecar.abrufStatus(sid));
          return true;
        }

        // POST /api/banking/approval-preview
        if (resource === 'approval-preview' && req.method === 'POST') {
          await withContext({ requestId, actor, source: 'dashboard' }, async () => {
            try {
              const body = await parseJsonBody(req);
              if (!body.endpoint_key || !body.method || !body.body) {
                err(res, 400, 'endpoint_key, method, body required'); return;
              }
              const result = await createApprovalPreview({
                sessionId, actor, method: body.method,
                endpointKey: body.endpoint_key, body: body.body,
                entityVersions: body.entity_versions, diffSummary: body.diff_summary,
              });
              json(res, 200, result);
            } catch (e: any) { err(res, 500, e.message); }
          });
          return true;
        }

        return false;
      }

      // ── Internal banking routes (/api/internal/banking/*) ───────────────
      if (isInternalRoute) {
        const rest = pathname.replace(/^\/api\/internal\/banking\/?/, '');
        const segments = rest.split('/').filter(Boolean);
        const resource = segments[0] || '';

        // POST /api/internal/banking/import-transactions
        // Traegt Umsaetze aus einem Kontoauszug nach. Nur ueber 127.0.0.1
        // erreichbar (nginx-Whitelist fuer /api/internal/*), Bearer-geschuetzt.
        if (resource === 'import-transactions' && req.method === 'POST') {
          await withContext({ requestId, actor: actor || 'system', source: 'internal' }, async () => {
            try {
              const body = await parseJsonBody<any>(req);
              const accountId = parseInt(String(body?.account_id ?? ''), 10);
              if (!Number.isInteger(accountId) || accountId <= 0) {
                err(res, 400, 'account_id fehlt oder ist ungueltig'); return;
              }
              if (!Array.isArray(body?.transactions) || body.transactions.length === 0) {
                err(res, 400, 'transactions fehlt oder ist leer'); return;
              }
              const ergebnis = await importiereUmsaetze(accountId, body.transactions, {
                quelle: typeof body.source === 'string' ? body.source : undefined,
                probelauf: body.dry_run === true,
              });
              json(res, 200, ergebnis);
            } catch (e: any) { err(res, 500, e.message); }
          });
          return true;
        }

        // GET /api/internal/banking/sync-status
        if (resource === 'sync-status' && req.method === 'GET') {
          await withContext({ requestId, actor: 'system', source: 'internal' }, async () => {
            try {
              const status = await getSyncStatus();
              json(res, 200, status);
            } catch (e: any) { err(res, 500, e.message); }
          });
          return true;
        }

        return false;
      }

      return false;
    } catch (e: any) {
      err(res, 500, e.message);
      return true;
    }
  };

  api.registerHttpRoute({ path: '/api/banking', auth: 'plugin', match: 'prefix', handler: bankingHandler });
  api.registerHttpRoute({ path: '/api/internal/banking', auth: 'plugin', match: 'prefix', handler: bankingHandler });

  api.logger.info('[banking] HTTP routes registered');
}
