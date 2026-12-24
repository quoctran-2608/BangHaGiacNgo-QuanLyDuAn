/**
 * TBHGN Notifier Cloudflare Worker — Entrypoint (Phase 2: Lunar Reminder Service)
 *
 * Independent Cloudflare Worker (`tbhgn-notifier-worker`) isolated from
 * `zoom-su-phu-giang` and independent of VPS/Express/Firebase/browser sessions.
 *
 * Public endpoints (strictly read-only, zero secrets/PII/internal DO rows):
 * - GET /health   : Minimal health & scheduler status.
 * - GET /preview  : Side-effect-free preview of upcoming 14 & 28 lunar reminders and template.
 *
 * Protected admin endpoints (HMAC-SHA256 + ±300s timestamp + DO SQLite nonce replay protection):
 * - POST /admin/dry-run   : Evaluate scheduler for a given timestamp without sending Telegram.
 * - POST /admin/status    : Read-only operational visibility into delivery states (sent,
 *                           retry_pending, delivery_unknown, failed, expired), attempts,
 *                           updatedAt, and sanitized error codes — zero secrets/chatId/signatures.
 * - POST /admin/test-send : Disabled by default (`ADMIN_TEST_SEND_ENABLED=false`). When explicitly
 *                           enabled for staging verification, sends ONLY the standard lunar test
 *                           template to the configured `TELEGRAM_CHAT_ID` secret (rejects custom
 *                           chatId or arbitrary message content).
 */

import {
  getCanChiYear,
  parseSolarIso,
  VIETNAM_TIMEZONE,
} from '../../../shared/lunarCalendar.js';
import type {
  ExecutionContextLike,
  ScheduledControllerLike,
  WorkerEnv,
} from './cfTypes.js';
import { parseWorkerConfig } from './cfTypes.js';
import {
  buildReminderPreview,
  evaluateLunarReminderSchedule,
  formatLunarReminderMessage,
} from './scheduler.js';
import {
  ALL_DELIVERY_STATUSES,
  LunarReminderCoordinator,
  type DeliveryStatus,
  type DispatchLunarOutcome,
  type DispatchTaskOutcome,
  type OperationalStatusReport,
} from './deliveryStore.js';
import { sendTelegramReminder } from './adapters/telegram.js';
import { verifyAdminHmacRequest } from './security.js';
import { validateTaskNotificationPayload } from './taskFormatter.js';

export { LunarReminderCoordinator };

const DO_SINGLETON_NAME = 'tbhgn-lunar-primary';
const TASK_DO_SINGLETON_NAME = 'tbhgn-task-events';
const EVENT_ID_PATTERN = /^evt_lunar_\d{4}_\d{2}_[LN]_\d{2}$/;

export interface WorkerRuntimeDeps {
  nowProvider?: () => Date;
  fetchImpl?: typeof fetch;
  telegramTimeoutMs?: number;
}

export interface ScheduledTickResult {
  dispatched: boolean;
  scheduleReason: string;
  cronScheduledAtUtc: string | null;
  evaluatedAtUtc: string;
  vietnamDateIso: string;
  vietnamTime: string;
  eventId: string | null;
  outcome: DispatchLunarOutcome | null;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...(extraHeaders ?? {}),
    },
  });
}

async function consumeNonceInDo(
  env: WorkerEnv,
  nonce: string,
  nowMs: number,
  expiresAtMs: number,
  doInstanceName = DO_SINGLETON_NAME
): Promise<boolean> {
  const id = env.LUNAR_REMINDER_DO.idFromName(doInstanceName);
  const stub = env.LUNAR_REMINDER_DO.get(id);
  const res = await stub.fetch('https://do.internal/internal/consume-nonce', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nonce, nowMs, expiresAtMs }),
  });
  if (!res.ok) return false;
  const parsed = (await res.json()) as { fresh?: boolean };
  return parsed.fresh === true;
}

export function createWorkerHandler(deps: WorkerRuntimeDeps = {}) {
  const getNow = () => (deps.nowProvider ? deps.nowProvider() : new Date());

  /**
   * Executes one Cron tick using ACTUAL runtime clock (`actualNow`) for all
   * Vietnam business date, send window, retry, and expiration decisions.
   * `scheduledTimeMs` (`controller.scheduledTime`) is preserved strictly as metadata
   * so delayed Cron invocations can never fire outside the valid same-day window
   * or backfill a previous lunar day.
   */
  async function handleScheduledTick(
    scheduledTimeMs: number,
    env: WorkerEnv,
    actualNowOverride?: Date
  ): Promise<ScheduledTickResult> {
    const config = parseWorkerConfig(env);
    const actualNow = actualNowOverride ?? getNow();
    const cronScheduledAtUtc = Number.isFinite(scheduledTimeMs)
      ? new Date(scheduledTimeMs).toISOString()
      : null;

    const evaluation = evaluateLunarReminderSchedule(actualNow, config);

    if (!evaluation.shouldDispatch || !evaluation.event) {
      return {
        dispatched: false,
        scheduleReason: evaluation.reason,
        cronScheduledAtUtc,
        evaluatedAtUtc: evaluation.evaluatedAtUtc,
        vietnamDateIso: evaluation.vietnamDateIso,
        vietnamTime: evaluation.vietnamTime,
        eventId: null,
        outcome: null,
      };
    }

    const id = env.LUNAR_REMINDER_DO.idFromName(DO_SINGLETON_NAME);
    const stub = env.LUNAR_REMINDER_DO.get(id);
    const useDeterministicClock = Boolean(actualNowOverride || deps.nowProvider);
    const res = await stub.fetch('https://do.internal/internal/dispatch-lunar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: evaluation.event,
        ...(useDeterministicClock ? { nowIso: actualNow.toISOString() } : {}),
      }),
    });

    const outcome = (await res.json()) as DispatchLunarOutcome;
    return {
      dispatched: true,
      scheduleReason: evaluation.reason,
      cronScheduledAtUtc,
      evaluatedAtUtc: evaluation.evaluatedAtUtc,
      vietnamDateIso: evaluation.vietnamDateIso,
      vietnamTime: evaluation.vietnamTime,
      eventId: evaluation.event.eventId,
      outcome,
    };
  }

  return {
    async fetch(
      request: Request,
      env: WorkerEnv,
      _ctx?: ExecutionContextLike
    ): Promise<Response> {
      const url = new URL(request.url);
      const config = parseWorkerConfig(env);

      // 1. Minimal Public Health Endpoint (zero secrets, zero Chat IDs, zero DO rows)
      if (url.pathname === '/health') {
        if (request.method !== 'GET') {
          return jsonResponse({ ok: false, errorCode: 'METHOD_NOT_ALLOWED' }, 405);
        }
        const telegramSecretsBound =
          Boolean((env.TELEGRAM_BOT_TOKEN ?? '').trim()) &&
          Boolean((env.TELEGRAM_CHAT_ID ?? '').trim());
        const schedulerConfigured = Boolean(env.LUNAR_REMINDER_DO) && telegramSecretsBound;

        return jsonResponse({
          ok: true,
          service: config.serviceName,
          version: config.serviceVersion,
          schedulerConfigured,
          enabled: config.enabled,
          timezone: VIETNAM_TIMEZONE,
          reminderDays: [...config.reminderDays],
          scheduleWindowVN: `${pad2(config.reminderHourVN)}:${pad2(config.reminderMinuteVN)}-${pad2(config.windowEndHourVN)}:${pad2(config.windowEndMinuteVN)}`,
          includeLeapMonths: config.includeLeapMonths,
        });
      }

      // 2. Public Read-Only Dry-Run Preview (zero side effects, zero Telegram calls)
      if (url.pathname === '/preview') {
        if (request.method !== 'GET') {
          return jsonResponse({ ok: false, errorCode: 'METHOD_NOT_ALLOWED' }, 405);
        }
        let referenceDate = getNow();
        const dateParam = url.searchParams.get('date');
        if (dateParam) {
          try {
            const parsed = parseSolarIso(dateParam);
            // Interpret preview date at configured reminder time (default 07:00 Asia/Ho_Chi_Minh)
            referenceDate = new Date(
              `${String(parsed.year).padStart(4, '0')}-${pad2(parsed.month)}-${pad2(parsed.day)}T${pad2(config.reminderHourVN)}:${pad2(config.reminderMinuteVN)}:00+07:00`
            );
          } catch {
            return jsonResponse(
              { ok: false, errorCode: 'INVALID_DATE_PARAM' },
              400
            );
          }
        }
        const countParam = url.searchParams.get('count');
        const count = countParam ? Number.parseInt(countParam, 10) : 6;
        if (!Number.isInteger(count) || count < 1 || count > 12) {
          return jsonResponse(
            { ok: false, errorCode: 'INVALID_COUNT_PARAM' },
            400
          );
        }

        return jsonResponse({
          ok: true,
          mode: 'dry_run_preview',
          preview: buildReminderPreview(referenceDate, config, count),
        });
      }

      // 3. Protected Admin Endpoints (HMAC-SHA256 + timestamp + DO nonce replay protection)
      if (
        url.pathname === '/admin/dry-run' ||
        url.pathname === '/admin/status' ||
        url.pathname === '/admin/test-send'
      ) {
        if (request.method !== 'POST') {
          return jsonResponse({ ok: false, errorCode: 'METHOD_NOT_ALLOWED' }, 405);
        }

        const rawBody = await request.text();
        if (rawBody.length > 8192) {
          return jsonResponse({ ok: false, errorCode: 'PAYLOAD_TOO_LARGE' }, 413);
        }

        const nowMs = getNow().getTime();
        const auth = await verifyAdminHmacRequest({
          secret: env.ADMIN_HMAC_SECRET,
          method: request.method,
          pathname: url.pathname,
          bodyText: rawBody,
          headers: request.headers,
          nowMs,
          consumeNonce: (nonce, expiresAtMs) =>
            consumeNonceInDo(env, nonce, nowMs, expiresAtMs),
        });

        if (!auth.ok) {
          return jsonResponse(
            { ok: false, errorCode: auth.errorCode ?? 'UNAUTHORIZED' },
            auth.status
          );
        }

        let parsedBody: Record<string, unknown> = {};
        if (rawBody.trim().length > 0) {
          try {
            const candidate = JSON.parse(rawBody);
            if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
              return jsonResponse({ ok: false, errorCode: 'INVALID_JSON_OBJECT' }, 400);
            }
            parsedBody = candidate as Record<string, unknown>;
          } catch {
            return jsonResponse({ ok: false, errorCode: 'INVALID_JSON' }, 400);
          }
        }

        // Strict guard: NEVER allow callers to override destination chatId/threadId or inject arbitrary content
        const forbiddenFields = [
          'chatId',
          'chat_id',
          'threadId',
          'message_thread_id',
          'text',
          'message',
          'botToken',
          'token',
        ];
        for (const field of forbiddenFields) {
          if (field in parsedBody) {
            return jsonResponse(
              { ok: false, errorCode: 'FORBIDDEN_OVERRIDE_FIELD' },
              400
            );
          }
        }

        // POST /admin/status — read-only operational visibility (zero secrets, zero retry)
        if (url.pathname === '/admin/status') {
          let eventId: string | undefined;
          if (parsedBody.eventId !== undefined) {
            if (
              typeof parsedBody.eventId !== 'string' ||
              !EVENT_ID_PATTERN.test(parsedBody.eventId.trim())
            ) {
              return jsonResponse({ ok: false, errorCode: 'INVALID_EVENT_ID' }, 400);
            }
            eventId = parsedBody.eventId.trim();
          }

          let statusFilter: DeliveryStatus | undefined;
          if (parsedBody.status !== undefined) {
            if (
              typeof parsedBody.status !== 'string' ||
              !ALL_DELIVERY_STATUSES.includes(parsedBody.status as DeliveryStatus)
            ) {
              return jsonResponse({ ok: false, errorCode: 'INVALID_STATUS_FILTER' }, 400);
            }
            statusFilter = parsedBody.status as DeliveryStatus;
          }

          let limit = 10;
          if (parsedBody.limit !== undefined) {
            if (
              typeof parsedBody.limit !== 'number' ||
              !Number.isInteger(parsedBody.limit) ||
              parsedBody.limit < 1 ||
              parsedBody.limit > 50
            ) {
              return jsonResponse({ ok: false, errorCode: 'INVALID_LIMIT' }, 400);
            }
            limit = parsedBody.limit;
          }

          const id = env.LUNAR_REMINDER_DO.idFromName(DO_SINGLETON_NAME);
          const stub = env.LUNAR_REMINDER_DO.get(id);
          const doRes = await stub.fetch('https://do.internal/internal/status', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              eventId,
              status: statusFilter,
              limit,
              ...(deps.nowProvider ? { nowIso: getNow().toISOString() } : {}),
            }),
          });
          if (!doRes.ok) {
            return jsonResponse({ ok: false, errorCode: 'STATUS_QUERY_FAILED' }, 502);
          }
          const report = (await doRes.json()) as OperationalStatusReport;
          return jsonResponse({
            ok: true,
            mode: 'admin_status',
            statusReport: report,
          });
        }

        let evalDate = getNow();
        if (typeof parsedBody.nowIso === 'string' && parsedBody.nowIso.trim()) {
          const parsedMs = Date.parse(parsedBody.nowIso);
          if (!Number.isFinite(parsedMs)) {
            return jsonResponse({ ok: false, errorCode: 'INVALID_NOW_ISO' }, 400);
          }
          evalDate = new Date(parsedMs);
        }

        if (url.pathname === '/admin/dry-run') {
          return jsonResponse({
            ok: true,
            mode: 'admin_dry_run',
            preview: buildReminderPreview(evalDate, config, 6),
          });
        }

        // POST /admin/test-send — disabled by default unless ADMIN_TEST_SEND_ENABLED="true"
        if (!config.adminTestSendEnabled) {
          return jsonResponse(
            { ok: false, errorCode: 'ADMIN_TEST_SEND_DISABLED' },
            403
          );
        }

        const preview = buildReminderPreview(evalDate, config, 1);
        const target = preview.upcomingReminders[0];
        if (!target) {
          return jsonResponse({ ok: false, errorCode: 'NO_UPCOMING_REMINDER' }, 500);
        }

        const solar = parseSolarIso(target.solarIso);
        const formatted = formatLunarReminderMessage(
          {
            solarDate: solar,
            weekdayName: target.weekdayName,
            lunarDay: target.lunarDay,
            lunarMonth: target.lunarMonth,
            lunarYear: target.lunarYear,
            isLeapMonth: target.isLeapMonth,
            canChiYear: getCanChiYear(target.lunarYear),
          },
          config.appUrl,
          { isStagingTest: true }
        );

        const result = await sendTelegramReminder({
          botToken: (env.TELEGRAM_BOT_TOKEN ?? '').trim(),
          chatId: (env.TELEGRAM_CHAT_ID ?? '').trim(),
          threadId: (env.TELEGRAM_THREAD_ID ?? '').trim() || undefined,
          text: formatted.text,
          buttonText: formatted.buttonText,
          buttonUrl: formatted.buttonUrl,
          timeoutMs: deps.telegramTimeoutMs,
          fetchImpl: deps.fetchImpl,
        });

        return jsonResponse(
          {
            ok: result.outcome === 'sent',
            mode: 'admin_test_send',
            outcome: result.outcome,
            telegramMessageId: result.telegramMessageId,
            errorCode: result.errorCode,
          },
          result.outcome === 'sent' ? 200 : 502
        );
      }

      // 4. Protected Server-to-Server Task Notification Endpoint (Phase 3B)
      // Isolated on separate DO instance (`tbhgn-task-events`), separate HMAC secret
      // (`TASK_NOTIFY_HMAC_SECRET`), and independent kill-switch (`TASK_NOTIFICATIONS_ENABLED=false`).
      if (url.pathname === '/internal/task-notify') {
        if (request.method !== 'POST') {
          return jsonResponse({ ok: false, errorCode: 'METHOD_NOT_ALLOWED' }, 405);
        }

        const rawBody = await request.text();
        if (rawBody.length > 8192) {
          return jsonResponse({ ok: false, errorCode: 'PAYLOAD_TOO_LARGE' }, 413);
        }

        const nowMs = getNow().getTime();
        const auth = await verifyAdminHmacRequest({
          secret: env.TASK_NOTIFY_HMAC_SECRET,
          method: request.method,
          pathname: url.pathname,
          bodyText: rawBody,
          headers: request.headers,
          nowMs,
          consumeNonce: (nonce, expiresAtMs) =>
            consumeNonceInDo(env, nonce, nowMs, expiresAtMs, TASK_DO_SINGLETON_NAME),
        });

        if (!auth.ok) {
          const code =
            auth.errorCode === 'ADMIN_HMAC_NOT_CONFIGURED'
              ? 'TASK_NOTIFY_HMAC_NOT_CONFIGURED'
              : (auth.errorCode ?? 'UNAUTHORIZED');
          return jsonResponse({ ok: false, errorCode: code }, auth.status);
        }

        if (!config.taskNotificationsEnabled) {
          return jsonResponse(
            {
              ok: false,
              errorCode: 'TASK_NOTIFICATIONS_DISABLED',
              retryable: false,
            },
            503
          );
        }

        let parsedBody: unknown;
        try {
          parsedBody = JSON.parse(rawBody);
        } catch {
          return jsonResponse({ ok: false, errorCode: 'INVALID_JSON' }, 400);
        }

        const validation = validateTaskNotificationPayload(parsedBody);
        if (!validation.ok) {
          return jsonResponse({ ok: false, errorCode: validation.errorCode }, 400);
        }

        const taskDoId = env.LUNAR_REMINDER_DO.idFromName(TASK_DO_SINGLETON_NAME);
        const taskStub = env.LUNAR_REMINDER_DO.get(taskDoId);
        const doRes = await taskStub.fetch('https://do.internal/internal/dispatch-task', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            event: validation.payload,
            ...(deps.nowProvider ? { nowIso: getNow().toISOString() } : {}),
          }),
        });

        if (!doRes.ok) {
          return jsonResponse({ ok: false, errorCode: 'TASK_DISPATCH_FAILED' }, 502);
        }

        const outcome = (await doRes.json()) as DispatchTaskOutcome;
        const httpStatus =
          outcome.action === 'sent' || outcome.action === 'skipped'
            ? 200
            : outcome.action === 'retry_scheduled'
              ? 429
              : 502;
        const extraHeaders: Record<string, string> = {};
        if (httpStatus === 429 && outcome.retryAfterSeconds != null) {
          extraHeaders['Retry-After'] = String(
            Math.max(5, Math.ceil(outcome.retryAfterSeconds))
          );
        }
        return jsonResponse(outcome, httpStatus, extraHeaders);
      }

      return jsonResponse({ ok: false, errorCode: 'NOT_FOUND' }, 404);
    },

    async scheduled(
      controller: ScheduledControllerLike,
      env: WorkerEnv,
      ctx?: ExecutionContextLike
    ): Promise<void> {
      const task = handleScheduledTick(controller.scheduledTime, env);
      if (ctx && typeof ctx.waitUntil === 'function') {
        ctx.waitUntil(task);
      }
      await task;
    },

    // Exposed for deterministic integration testing
    handleScheduledTick,
  };
}

const defaultWorker = createWorkerHandler();
export default defaultWorker;
