/**
 * SQLite-backed Durable Object Delivery Store & Coordinator
 *
 * Manages persistent delivery state, atomic event claim, crash recovery,
 * bounded retry scheduling, retention pruning, and HMAC nonce replay protection
 * inside a Cloudflare Durable Object using parameterized SQLite queries.
 *
 * State Machine (7 logical states):
 *   pending -> sending -> sent
 *                      -> retry_pending -> sending (bounded by MAX_DELIVERY_ATTEMPTS & windowExpiresAt)
 *                      -> delivery_unknown (timeout / network drop / crash mid-send — NEVER auto-retried)
 *                      -> failed (permanent 4xx or max attempts exhausted)
 *                      -> expired (past same-day send window)
 *
 * Reliability Honesty:
 * - Prevents duplicate concurrent sends within the Durable Object via synchronous SQLite claim.
 * - Does NOT claim absolute exactly-once delivery if Telegram delivers a message and the
 *   network response is lost or the Worker crashes before recording `sent`; such cases are
 *   safely isolated into `delivery_unknown` to avoid unconditional duplicate retries.
 */

import type {
  DurableObjectStateLike,
  DurableObjectStorageLike,
  WorkerEnv,
} from './cfTypes.js';
import { parseWorkerConfig } from './cfTypes.js';
import {
  formatLunarReminderMessage,
  type LunarReminderEventPayload,
} from './scheduler.js';
import {
  sanitizeOperationalErrorCode,
  sendTelegramReminder,
  type TelegramSendResult,
} from './adapters/telegram.js';
import { buildDeliveryKey, computeDestinationKey } from './security.js';
import type { TaskNotificationEventPayload } from '../../../shared/taskActivityEvents.js';
import { formatTaskNotificationMessage } from './taskFormatter.js';

export type DeliveryStatus =
  | 'pending'
  | 'sending'
  | 'sent'
  | 'retry_pending'
  | 'delivery_unknown'
  | 'failed'
  | 'expired';

export interface DeliveryRecord {
  deliveryKey: string;
  eventId: string;
  channel: string;
  destinationKey: string;
  lunarYear: number;
  lunarMonth: number;
  lunarDay: number;
  isLeapMonth: boolean;
  scheduledAt: string;
  windowExpiresAt: string;
  status: DeliveryStatus;
  attempts: number;
  nextRetryAt: string | null;
  telegramMessageId: number | null;
  sentAt: string | null;
  lastErrorCode: string | null;
  sendingLeaseUntil: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ClaimEventInput {
  deliveryKey: string;
  event: LunarReminderEventPayload;
  channel: string;
  destinationKey: string;
  now: Date;
  maxAttempts?: number;
  sendingLeaseMs?: number;
}

export interface ClaimEventResult {
  claimed: boolean;
  reason:
    | 'claimed_new'
    | 'claimed_retry'
    | 'already_sent'
    | 'already_in_flight'
    | 'stale_sending_marked_unknown'
    | 'delivery_unknown_manual_check'
    | 'terminal_failed'
    | 'expired'
    | 'before_scheduled_time'
    | 'retry_backoff_active'
    | 'max_attempts_reached';
  record: DeliveryRecord;
}

export interface SanitizedDeliveryStatusItem {
  eventId: string;
  channel: string;
  lunarYear: number;
  lunarMonth: number;
  lunarDay: number;
  isLeapMonth: boolean;
  status: DeliveryStatus;
  attempts: number;
  scheduledAt: string;
  windowExpiresAt: string;
  sentAt: string | null;
  nextRetryAt: string | null;
  telegramMessageId: number | null;
  lastErrorCode: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OperationalStatusReport {
  checkedAtUtc: string;
  totalMatching: number;
  counts: Record<DeliveryStatus, number>;
  deliveries: SanitizedDeliveryStatusItem[];
}

export const ALL_DELIVERY_STATUSES: readonly DeliveryStatus[] = [
  'pending',
  'sending',
  'sent',
  'retry_pending',
  'delivery_unknown',
  'failed',
  'expired',
] as const;

export const DEFAULT_MAX_DELIVERY_ATTEMPTS = 3;
export const DEFAULT_SENDING_LEASE_MS = 30_000;
export const DEFAULT_BACKOFF_SECONDS = [60, 300, 900] as const;

interface RawDeliveryRow {
  delivery_key: string;
  event_id: string;
  channel: string;
  destination_key: string;
  lunar_year: number;
  lunar_month: number;
  lunar_day: number;
  is_leap_month: number;
  scheduled_at: string;
  window_expires_at: string;
  status: string;
  attempts: number;
  next_retry_at: string | null;
  telegram_message_id: number | null;
  sent_at: string | null;
  last_error_code: string | null;
  sending_lease_until: string | null;
  created_at: string;
  updated_at: string;
}

function rowToRecord(row: RawDeliveryRow): DeliveryRecord {
  return {
    deliveryKey: row.delivery_key,
    eventId: row.event_id,
    channel: row.channel,
    destinationKey: row.destination_key,
    lunarYear: row.lunar_year,
    lunarMonth: row.lunar_month,
    lunarDay: row.lunar_day,
    isLeapMonth: row.is_leap_month === 1,
    scheduledAt: row.scheduled_at,
    windowExpiresAt: row.window_expires_at,
    status: row.status as DeliveryStatus,
    attempts: row.attempts,
    nextRetryAt: row.next_retry_at,
    telegramMessageId: row.telegram_message_id,
    sentAt: row.sent_at,
    lastErrorCode: row.last_error_code,
    sendingLeaseUntil: row.sending_lease_until,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class LunarDeliveryRepository {
  private initialized = false;

  constructor(private readonly storage: DurableObjectStorageLike) {}

  private runInTransaction<T>(fn: () => T): T {
    if (typeof this.storage.transactionSync === 'function') {
      return this.storage.transactionSync(fn);
    }
    return fn();
  }

  ensureSchema(): void {
    if (this.initialized) return;
    this.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS lunar_deliveries (
        delivery_key TEXT PRIMARY KEY,
        event_id TEXT NOT NULL,
        channel TEXT NOT NULL,
        destination_key TEXT NOT NULL,
        lunar_year INTEGER NOT NULL,
        lunar_month INTEGER NOT NULL,
        lunar_day INTEGER NOT NULL,
        is_leap_month INTEGER NOT NULL,
        scheduled_at TEXT NOT NULL,
        window_expires_at TEXT NOT NULL,
        status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_retry_at TEXT,
        telegram_message_id INTEGER,
        sent_at TEXT,
        last_error_code TEXT,
        sending_lease_until TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`
    );
    this.storage.sql.exec(
      `CREATE INDEX IF NOT EXISTS idx_lunar_deliveries_event_id ON lunar_deliveries(event_id)`
    );
    this.storage.sql.exec(
      `CREATE INDEX IF NOT EXISTS idx_lunar_deliveries_created_at ON lunar_deliveries(created_at)`
    );
    this.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS hmac_nonces (
        nonce TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      )`
    );
    this.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS task_deliveries (
        delivery_key TEXT PRIMARY KEY,
        event_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        event_kind TEXT NOT NULL,
        channel TEXT NOT NULL,
        destination_key TEXT NOT NULL,
        status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_retry_at TEXT,
        telegram_message_id INTEGER,
        sent_at TEXT,
        last_error_code TEXT,
        sending_lease_until TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`
    );
    this.storage.sql.exec(
      `CREATE INDEX IF NOT EXISTS idx_task_deliveries_created_at ON task_deliveries(created_at)`
    );
    this.initialized = true;
  }

  getRecord(deliveryKey: string): DeliveryRecord | null {
    this.ensureSchema();
    const rows = this.storage.sql
      .exec<RawDeliveryRow>(
        `SELECT * FROM lunar_deliveries WHERE delivery_key = ? LIMIT 1`,
        deliveryKey
      )
      .toArray();
    return rows.length > 0 ? rowToRecord(rows[0]) : null;
  }

  /**
   * Atomically evaluates & claims a lunar reminder event for delivery BEFORE any outbound HTTP call.
   * Synchronous SQLite transaction ensures two concurrent Cron invocations or requests
   * hitting the Durable Object can NEVER both claim the same `deliveryKey`.
   */
  claimEventForDelivery(input: ClaimEventInput): ClaimEventResult {
    this.ensureSchema();
    const maxAttempts = input.maxAttempts ?? DEFAULT_MAX_DELIVERY_ATTEMPTS;
    const leaseMs = input.sendingLeaseMs ?? DEFAULT_SENDING_LEASE_MS;
    const nowMs = input.now.getTime();
    const nowIso = input.now.toISOString();
    const leaseUntilIso = new Date(nowMs + leaseMs).toISOString();
    const windowExpiresMs = Date.parse(input.event.windowExpiresAt);

    return this.runInTransaction(() => {
      const existing = this.getRecord(input.deliveryKey);

      if (!existing) {
        if (Number.isFinite(windowExpiresMs) && nowMs > windowExpiresMs) {
          this.storage.sql.exec(
            `INSERT INTO lunar_deliveries (
              delivery_key, event_id, channel, destination_key,
              lunar_year, lunar_month, lunar_day, is_leap_month,
              scheduled_at, window_expires_at, status, attempts,
              next_retry_at, telegram_message_id, sent_at, last_error_code,
              sending_lease_until, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            input.deliveryKey,
            input.event.eventId,
            input.channel,
            input.destinationKey,
            input.event.lunarYear,
            input.event.lunarMonth,
            input.event.lunarDay,
            input.event.isLeapMonth ? 1 : 0,
            input.event.scheduledAt,
            input.event.windowExpiresAt,
            'expired',
            0,
            null,
            null,
            null,
            'SEND_WINDOW_EXPIRED',
            null,
            nowIso,
            nowIso
          );
          return {
            claimed: false,
            reason: 'expired',
            record: this.getRecord(input.deliveryKey)!,
          };
        }

        // Insert initial `pending` record and transition synchronously to `sending`
        this.storage.sql.exec(
          `INSERT INTO lunar_deliveries (
            delivery_key, event_id, channel, destination_key,
            lunar_year, lunar_month, lunar_day, is_leap_month,
            scheduled_at, window_expires_at, status, attempts,
            next_retry_at, telegram_message_id, sent_at, last_error_code,
            sending_lease_until, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          input.deliveryKey,
          input.event.eventId,
          input.channel,
          input.destinationKey,
          input.event.lunarYear,
          input.event.lunarMonth,
          input.event.lunarDay,
          input.event.isLeapMonth ? 1 : 0,
          input.event.scheduledAt,
          input.event.windowExpiresAt,
          'pending',
          0,
          null,
          null,
          null,
          null,
          null,
          nowIso,
          nowIso
        );

        this.storage.sql.exec(
          `UPDATE lunar_deliveries
           SET status = ?, attempts = 1, sending_lease_until = ?, updated_at = ?
           WHERE delivery_key = ? AND status = 'pending'`,
          'sending',
          leaseUntilIso,
          nowIso,
          input.deliveryKey
        );

        return {
          claimed: true,
          reason: 'claimed_new',
          record: this.getRecord(input.deliveryKey)!,
        };
      }

      if (existing.status === 'sent') {
        return { claimed: false, reason: 'already_sent', record: existing };
      }

      if (existing.status === 'delivery_unknown') {
        return {
          claimed: false,
          reason: 'delivery_unknown_manual_check',
          record: existing,
        };
      }

      if (existing.status === 'failed') {
        return { claimed: false, reason: 'terminal_failed', record: existing };
      }

      if (existing.status === 'expired') {
        return { claimed: false, reason: 'expired', record: existing };
      }

      if (existing.status === 'sending') {
        const leaseMsExisting = existing.sendingLeaseUntil
          ? Date.parse(existing.sendingLeaseUntil)
          : NaN;
        if (Number.isFinite(leaseMsExisting) && nowMs < leaseMsExisting) {
          return { claimed: false, reason: 'already_in_flight', record: existing };
        }

        // Crash recovery: previous Worker/DO execution terminated while `sending`.
        // Because Telegram may have already received the request before the crash,
        // move to `delivery_unknown` instead of blindly re-sending a duplicate.
        this.storage.sql.exec(
          `UPDATE lunar_deliveries
           SET status = ?, sending_lease_until = NULL, last_error_code = ?, updated_at = ?
           WHERE delivery_key = ? AND status = 'sending'`,
          'delivery_unknown',
          'STALE_SENDING_LEASE_RECOVERED',
          nowIso,
          input.deliveryKey
        );
        return {
          claimed: false,
          reason: 'stale_sending_marked_unknown',
          record: this.getRecord(input.deliveryKey)!,
        };
      }

      // Status is `pending` or `retry_pending`
      const storedExpiresMs = Date.parse(existing.windowExpiresAt);
      if (Number.isFinite(storedExpiresMs) && nowMs > storedExpiresMs) {
        this.storage.sql.exec(
          `UPDATE lunar_deliveries
           SET status = ?, next_retry_at = NULL, sending_lease_until = NULL,
               last_error_code = ?, updated_at = ?
           WHERE delivery_key = ? AND status IN ('pending', 'retry_pending')`,
          'expired',
          'SEND_WINDOW_EXPIRED',
          nowIso,
          input.deliveryKey
        );
        return {
          claimed: false,
          reason: 'expired',
          record: this.getRecord(input.deliveryKey)!,
        };
      }

      if (existing.attempts >= maxAttempts) {
        this.storage.sql.exec(
          `UPDATE lunar_deliveries
           SET status = ?, next_retry_at = NULL, sending_lease_until = NULL,
               last_error_code = COALESCE(last_error_code, ?), updated_at = ?
           WHERE delivery_key = ? AND status IN ('pending', 'retry_pending')`,
          'failed',
          'MAX_ATTEMPTS_EXHAUSTED',
          nowIso,
          input.deliveryKey
        );
        return {
          claimed: false,
          reason: 'max_attempts_reached',
          record: this.getRecord(input.deliveryKey)!,
        };
      }

      if (existing.nextRetryAt) {
        const nextRetryMs = Date.parse(existing.nextRetryAt);
        if (Number.isFinite(nextRetryMs) && nowMs < nextRetryMs) {
          return {
            claimed: false,
            reason: 'retry_backoff_active',
            record: existing,
          };
        }
      }

      // Atomic compare-and-swap claim for retry
      this.storage.sql.exec(
        `UPDATE lunar_deliveries
         SET status = ?, attempts = attempts + 1, next_retry_at = NULL,
             sending_lease_until = ?, updated_at = ?
         WHERE delivery_key = ? AND status IN ('pending', 'retry_pending') AND attempts = ?`,
        'sending',
        leaseUntilIso,
        nowIso,
        input.deliveryKey,
        existing.attempts
      );

      const updated = this.getRecord(input.deliveryKey)!;
      if (updated.status !== 'sending' || updated.attempts !== existing.attempts + 1) {
        return { claimed: false, reason: 'already_in_flight', record: updated };
      }

      return { claimed: true, reason: 'claimed_retry', record: updated };
    });
  }

  /**
   * Persists the final or intermediate delivery outcome after `sendTelegramReminder` returns.
   */
  recordDeliveryOutcome(params: {
    deliveryKey: string;
    result: TelegramSendResult;
    now: Date;
    maxAttempts?: number;
  }): DeliveryRecord {
    this.ensureSchema();
    const maxAttempts = params.maxAttempts ?? DEFAULT_MAX_DELIVERY_ATTEMPTS;
    const nowMs = params.now.getTime();
    const nowIso = params.now.toISOString();

    return this.runInTransaction(() => {
      const current = this.getRecord(params.deliveryKey);
      if (!current) {
        throw new Error(`Delivery record not found for key: ${params.deliveryKey}`);
      }

      if (params.result.outcome === 'sent') {
        this.storage.sql.exec(
          `UPDATE lunar_deliveries
           SET status = ?, telegram_message_id = ?, sent_at = ?,
               next_retry_at = NULL, last_error_code = NULL,
               sending_lease_until = NULL, updated_at = ?
           WHERE delivery_key = ?`,
          'sent',
          params.result.telegramMessageId,
          nowIso,
          nowIso,
          params.deliveryKey
        );
        return this.getRecord(params.deliveryKey)!;
      }

      if (params.result.outcome === 'delivery_unknown') {
        this.storage.sql.exec(
          `UPDATE lunar_deliveries
           SET status = ?, next_retry_at = NULL, sending_lease_until = NULL,
               last_error_code = ?, updated_at = ?
           WHERE delivery_key = ?`,
          'delivery_unknown',
          params.result.errorCode ?? 'DELIVERY_OUTCOME_UNKNOWN',
          nowIso,
          params.deliveryKey
        );
        return this.getRecord(params.deliveryKey)!;
      }

      if (params.result.outcome === 'permanent_error') {
        this.storage.sql.exec(
          `UPDATE lunar_deliveries
           SET status = ?, next_retry_at = NULL, sending_lease_until = NULL,
               last_error_code = ?, updated_at = ?
           WHERE delivery_key = ?`,
          'failed',
          params.result.errorCode ?? 'PERMANENT_ERROR',
          nowIso,
          params.deliveryKey
        );
        return this.getRecord(params.deliveryKey)!;
      }

      // Retryable error (429 / 5xx)
      if (current.attempts >= maxAttempts) {
        this.storage.sql.exec(
          `UPDATE lunar_deliveries
           SET status = ?, next_retry_at = NULL, sending_lease_until = NULL,
               last_error_code = ?, updated_at = ?
           WHERE delivery_key = ?`,
          'failed',
          params.result.errorCode ?? 'MAX_ATTEMPTS_EXHAUSTED',
          nowIso,
          params.deliveryKey
        );
        return this.getRecord(params.deliveryKey)!;
      }

      const backoffIdx = Math.min(
        Math.max(0, current.attempts - 1),
        DEFAULT_BACKOFF_SECONDS.length - 1
      );
      const baseDelaySec = DEFAULT_BACKOFF_SECONDS[backoffIdx];
      const delaySec = Math.max(baseDelaySec, params.result.retryAfterSeconds ?? 0);
      const nextRetryMs = nowMs + delaySec * 1000;
      const windowExpiresMs = Date.parse(current.windowExpiresAt);

      if (Number.isFinite(windowExpiresMs) && nextRetryMs > windowExpiresMs) {
        this.storage.sql.exec(
          `UPDATE lunar_deliveries
           SET status = ?, next_retry_at = NULL, sending_lease_until = NULL,
               last_error_code = ?, updated_at = ?
           WHERE delivery_key = ?`,
          'expired',
          params.result.errorCode ?? 'RETRY_BEYOND_SEND_WINDOW',
          nowIso,
          params.deliveryKey
        );
        return this.getRecord(params.deliveryKey)!;
      }

      const nextRetryIso = new Date(nextRetryMs).toISOString();
      this.storage.sql.exec(
        `UPDATE lunar_deliveries
         SET status = ?, next_retry_at = ?, sending_lease_until = NULL,
             last_error_code = ?, updated_at = ?
         WHERE delivery_key = ?`,
        'retry_pending',
        nextRetryIso,
        params.result.errorCode ?? 'RETRYABLE_ERROR',
        nowIso,
        params.deliveryKey
      );
      return this.getRecord(params.deliveryKey)!;
    });
  }

  /**
   * Atomically records a single-use HMAC nonce in SQLite to prevent replay attacks.
   * Returns `true` if the nonce is fresh and newly claimed, `false` if already seen.
   */
  consumeReplayNonce(nonce: string, nowMs: number, expiresAtMs: number): boolean {
    this.ensureSchema();
    return this.runInTransaction(() => {
      this.storage.sql.exec(
        `DELETE FROM hmac_nonces WHERE expires_at <= ?`,
        nowMs
      );
      const existing = this.storage.sql
        .exec<{ nonce: string }>(
          `SELECT nonce FROM hmac_nonces WHERE nonce = ? LIMIT 1`,
          nonce
        )
        .toArray();
      if (existing.length > 0) {
        return false;
      }
      this.storage.sql.exec(
        `INSERT INTO hmac_nonces (nonce, expires_at) VALUES (?, ?)`,
        nonce,
        expiresAtMs
      );
      return true;
    });
  }

  /**
   * Marks an active `sending` claim as `expired` if the live clock crossed `windowExpiresAt`
   * between atomic claim and the outbound Telegram network call.
   */
  markClaimExpiredBeforeSend(
    deliveryKey: string,
    now: Date,
    errorCode = 'PRE_SEND_WINDOW_EXPIRED'
  ): DeliveryRecord {
    this.ensureSchema();
    const nowIso = now.toISOString();
    return this.runInTransaction(() => {
      this.storage.sql.exec(
        `UPDATE lunar_deliveries
         SET status = ?, next_retry_at = NULL, sending_lease_until = NULL,
             last_error_code = ?, updated_at = ?
         WHERE delivery_key = ? AND status = 'sending'`,
        'expired',
        errorCode,
        nowIso,
        deliveryKey
      );
      return this.getRecord(deliveryKey)!;
    });
  }

  /**
   * Strictly read-only operational query for HMAC-authenticated admin status checks.
   * Never mutates records, never retries `delivery_unknown`, and never exposes
   * `delivery_key`, `destination_key`, chat IDs, tokens, or secrets.
   */
  getOperationalStatus(params: {
    now: Date;
    eventId?: string;
    status?: DeliveryStatus;
    limit?: number;
    secretsToRedact?: Array<string | undefined>;
  }): OperationalStatusReport {
    this.ensureSchema();
    const limit = Math.min(50, Math.max(1, Math.floor(params.limit ?? 10)));
    const secrets = params.secretsToRedact ?? [];

    const countRows = this.storage.sql
      .exec<{ status: string; cnt: number }>(
        `SELECT status, COUNT(*) AS cnt FROM lunar_deliveries GROUP BY status`
      )
      .toArray();

    const counts: Record<DeliveryStatus, number> = {
      pending: 0,
      sending: 0,
      sent: 0,
      retry_pending: 0,
      delivery_unknown: 0,
      failed: 0,
      expired: 0,
    };
    for (const row of countRows) {
      if (row.status in counts) {
        counts[row.status as DeliveryStatus] = Number(row.cnt ?? 0);
      }
    }

    let rows: RawDeliveryRow[];
    if (params.eventId && params.status) {
      rows = this.storage.sql
        .exec<RawDeliveryRow>(
          `SELECT * FROM lunar_deliveries
           WHERE event_id = ? AND status = ?
           ORDER BY updated_at DESC
           LIMIT ?`,
          params.eventId,
          params.status,
          limit
        )
        .toArray();
    } else if (params.eventId) {
      rows = this.storage.sql
        .exec<RawDeliveryRow>(
          `SELECT * FROM lunar_deliveries
           WHERE event_id = ?
           ORDER BY updated_at DESC
           LIMIT ?`,
          params.eventId,
          limit
        )
        .toArray();
    } else if (params.status) {
      rows = this.storage.sql
        .exec<RawDeliveryRow>(
          `SELECT * FROM lunar_deliveries
           WHERE status = ?
           ORDER BY updated_at DESC
           LIMIT ?`,
          params.status,
          limit
        )
        .toArray();
    } else {
      rows = this.storage.sql
        .exec<RawDeliveryRow>(
          `SELECT * FROM lunar_deliveries
           ORDER BY updated_at DESC
           LIMIT ?`,
          limit
        )
        .toArray();
    }

    const deliveries: SanitizedDeliveryStatusItem[] = rows.map((row) => ({
      eventId: row.event_id,
      channel: row.channel,
      lunarYear: row.lunar_year,
      lunarMonth: row.lunar_month,
      lunarDay: row.lunar_day,
      isLeapMonth: row.is_leap_month === 1,
      status: row.status as DeliveryStatus,
      attempts: row.attempts,
      scheduledAt: row.scheduled_at,
      windowExpiresAt: row.window_expires_at,
      sentAt: row.sent_at,
      nextRetryAt: row.next_retry_at,
      telegramMessageId: row.telegram_message_id,
      lastErrorCode: sanitizeOperationalErrorCode(row.last_error_code, secrets),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));

    return {
      checkedAtUtc: params.now.toISOString(),
      totalMatching: deliveries.length,
      counts,
      deliveries,
    };
  }

  /**
   * Retention policy: prunes delivery records strictly older than `retentionDays`
   * (default 400 days — more than 1 full lunar year + leap month — so `sent`
   * markers are never evicted prematurely).
   */
  pruneOldRecords(now: Date, retentionDays = 400): number {
    this.ensureSchema();
    const safeDays = Math.max(35, Math.floor(retentionDays));
    const cutoffIso = new Date(now.getTime() - safeDays * 86_400_000).toISOString();
    const cursor = this.storage.sql.exec(
      `DELETE FROM lunar_deliveries WHERE created_at < ?`,
      cutoffIso
    );
    return cursor.rowsWritten;
  }

  // --- Isolated Task Notification Delivery Persistence (Phase 3B) ---

  getTaskRecord(deliveryKey: string): TaskDeliveryRecord | null {
    this.ensureSchema();
    const rows = this.storage.sql
      .exec<RawTaskDeliveryRow>(
        `SELECT * FROM task_deliveries WHERE delivery_key = ? LIMIT 1`,
        deliveryKey
      )
      .toArray();
    return rows.length > 0 ? taskRowToRecord(rows[0]) : null;
  }

  claimTaskEventForDelivery(input: {
    deliveryKey: string;
    event: TaskNotificationEventPayload;
    channel: string;
    destinationKey: string;
    now: Date;
    maxAttempts?: number;
    sendingLeaseMs?: number;
  }): {
    claimed: boolean;
    reason:
      | 'claimed_new'
      | 'claimed_retry'
      | 'already_sent'
      | 'already_in_flight'
      | 'stale_sending_marked_unknown'
      | 'delivery_unknown_manual_check'
      | 'terminal_failed'
      | 'retry_backoff_active'
      | 'max_attempts_reached';
    record: TaskDeliveryRecord;
  } {
    this.ensureSchema();
    const maxAttempts = input.maxAttempts ?? DEFAULT_MAX_DELIVERY_ATTEMPTS;
    const leaseMs = input.sendingLeaseMs ?? DEFAULT_SENDING_LEASE_MS;
    const nowMs = input.now.getTime();
    const nowIso = input.now.toISOString();
    const leaseUntilIso = new Date(nowMs + leaseMs).toISOString();

    return this.runInTransaction(() => {
      const existing = this.getTaskRecord(input.deliveryKey);

      if (!existing) {
        this.storage.sql.exec(
          `INSERT INTO task_deliveries (
            delivery_key, event_id, task_id, event_kind, channel, destination_key,
            status, attempts, next_retry_at, telegram_message_id, sent_at,
            last_error_code, sending_lease_until, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          input.deliveryKey,
          input.event.eventId,
          input.event.taskId,
          input.event.eventKind,
          input.channel,
          input.destinationKey,
          'sending',
          1,
          null,
          null,
          null,
          null,
          leaseUntilIso,
          nowIso,
          nowIso
        );
        return {
          claimed: true,
          reason: 'claimed_new',
          record: this.getTaskRecord(input.deliveryKey)!,
        };
      }

      if (existing.status === 'sent') {
        return { claimed: false, reason: 'already_sent', record: existing };
      }

      if (existing.status === 'delivery_unknown') {
        return {
          claimed: false,
          reason: 'delivery_unknown_manual_check',
          record: existing,
        };
      }

      if (existing.status === 'failed' || existing.status === 'expired') {
        return { claimed: false, reason: 'terminal_failed', record: existing };
      }

      if (existing.status === 'sending') {
        const leaseMsExisting = existing.sendingLeaseUntil
          ? Date.parse(existing.sendingLeaseUntil)
          : NaN;
        if (Number.isFinite(leaseMsExisting) && nowMs < leaseMsExisting) {
          return { claimed: false, reason: 'already_in_flight', record: existing };
        }

        // Crash mid-send -> move to delivery_unknown instead of blindly duplicating
        this.storage.sql.exec(
          `UPDATE task_deliveries
           SET status = ?, sending_lease_until = NULL, last_error_code = ?, updated_at = ?
           WHERE delivery_key = ? AND status = 'sending'`,
          'delivery_unknown',
          'STALE_SENDING_LEASE_RECOVERED',
          nowIso,
          input.deliveryKey
        );
        return {
          claimed: false,
          reason: 'stale_sending_marked_unknown',
          record: this.getTaskRecord(input.deliveryKey)!,
        };
      }

      if (existing.attempts >= maxAttempts) {
        this.storage.sql.exec(
          `UPDATE task_deliveries
           SET status = ?, next_retry_at = NULL, sending_lease_until = NULL,
               last_error_code = COALESCE(last_error_code, ?), updated_at = ?
           WHERE delivery_key = ? AND status IN ('pending', 'retry_pending')`,
          'failed',
          'MAX_ATTEMPTS_EXHAUSTED',
          nowIso,
          input.deliveryKey
        );
        return {
          claimed: false,
          reason: 'max_attempts_reached',
          record: this.getTaskRecord(input.deliveryKey)!,
        };
      }

      if (existing.nextRetryAt) {
        const nextRetryMs = Date.parse(existing.nextRetryAt);
        if (Number.isFinite(nextRetryMs) && nowMs < nextRetryMs) {
          return {
            claimed: false,
            reason: 'retry_backoff_active',
            record: existing,
          };
        }
      }

      this.storage.sql.exec(
        `UPDATE task_deliveries
         SET status = ?, attempts = attempts + 1, next_retry_at = NULL,
             sending_lease_until = ?, updated_at = ?
         WHERE delivery_key = ? AND status IN ('pending', 'retry_pending') AND attempts = ?`,
        'sending',
        leaseUntilIso,
        nowIso,
        input.deliveryKey,
        existing.attempts
      );
      const updated = this.getTaskRecord(input.deliveryKey)!;
      if (updated.status !== 'sending' || updated.attempts !== existing.attempts + 1) {
        return { claimed: false, reason: 'already_in_flight', record: updated };
      }

      return { claimed: true, reason: 'claimed_retry', record: updated };
    });
  }

  recordTaskDeliveryOutcome(params: {
    deliveryKey: string;
    result: TelegramSendResult;
    now: Date;
    maxAttempts?: number;
  }): TaskDeliveryRecord {
    this.ensureSchema();
    const maxAttempts = params.maxAttempts ?? DEFAULT_MAX_DELIVERY_ATTEMPTS;
    const nowMs = params.now.getTime();
    const nowIso = params.now.toISOString();

    return this.runInTransaction(() => {
      const current = this.getTaskRecord(params.deliveryKey);
      if (!current) {
        throw new Error(`Task delivery record not found for key: ${params.deliveryKey}`);
      }

      if (params.result.outcome === 'sent') {
        this.storage.sql.exec(
          `UPDATE task_deliveries
           SET status = ?, telegram_message_id = ?, sent_at = ?,
               next_retry_at = NULL, last_error_code = NULL,
               sending_lease_until = NULL, updated_at = ?
           WHERE delivery_key = ?`,
          'sent',
          params.result.telegramMessageId,
          nowIso,
          nowIso,
          params.deliveryKey
        );
        return this.getTaskRecord(params.deliveryKey)!;
      }

      if (params.result.outcome === 'delivery_unknown') {
        this.storage.sql.exec(
          `UPDATE task_deliveries
           SET status = ?, next_retry_at = NULL, sending_lease_until = NULL,
               last_error_code = ?, updated_at = ?
           WHERE delivery_key = ?`,
          'delivery_unknown',
          params.result.errorCode ?? 'DELIVERY_OUTCOME_UNKNOWN',
          nowIso,
          params.deliveryKey
        );
        return this.getTaskRecord(params.deliveryKey)!;
      }

      if (
        params.result.outcome === 'permanent_error' ||
        current.attempts >= maxAttempts
      ) {
        this.storage.sql.exec(
          `UPDATE task_deliveries
           SET status = ?, next_retry_at = NULL, sending_lease_until = NULL,
               last_error_code = ?, updated_at = ?
           WHERE delivery_key = ?`,
          'failed',
          params.result.errorCode ?? 'PERMANENT_ERROR',
          nowIso,
          params.deliveryKey
        );
        return this.getTaskRecord(params.deliveryKey)!;
      }

      const backoffIdx = Math.min(
        Math.max(0, current.attempts - 1),
        DEFAULT_BACKOFF_SECONDS.length - 1
      );
      const delaySec = Math.max(
        DEFAULT_BACKOFF_SECONDS[backoffIdx],
        params.result.retryAfterSeconds ?? 0
      );
      const nextRetryIso = new Date(nowMs + delaySec * 1000).toISOString();

      this.storage.sql.exec(
        `UPDATE task_deliveries
         SET status = ?, next_retry_at = ?, sending_lease_until = NULL,
             last_error_code = ?, updated_at = ?
         WHERE delivery_key = ?`,
        'retry_pending',
        nextRetryIso,
        params.result.errorCode ?? 'RETRYABLE_ERROR',
        nowIso,
        params.deliveryKey
      );
      return this.getTaskRecord(params.deliveryKey)!;
    });
  }

  pruneOldTaskRecords(now: Date, retentionDays = 90): number {
    this.ensureSchema();
    const safeDays = Math.max(14, Math.floor(retentionDays));
    const cutoffIso = new Date(now.getTime() - safeDays * 86_400_000).toISOString();
    const cursor = this.storage.sql.exec(
      `DELETE FROM task_deliveries WHERE created_at < ?`,
      cutoffIso
    );
    return cursor.rowsWritten;
  }
}

interface RawTaskDeliveryRow {
  delivery_key: string;
  event_id: string;
  task_id: string;
  event_kind: string;
  channel: string;
  destination_key: string;
  status: string;
  attempts: number;
  next_retry_at: string | null;
  telegram_message_id: number | null;
  sent_at: string | null;
  last_error_code: string | null;
  sending_lease_until: string | null;
  created_at: string;
  updated_at: string;
}

export interface TaskDeliveryRecord {
  deliveryKey: string;
  eventId: string;
  taskId: string;
  eventKind: string;
  channel: string;
  destinationKey: string;
  status: DeliveryStatus;
  attempts: number;
  nextRetryAt: string | null;
  telegramMessageId: number | null;
  sentAt: string | null;
  lastErrorCode: string | null;
  sendingLeaseUntil: string | null;
  createdAt: string;
  updatedAt: string;
}

function taskRowToRecord(row: RawTaskDeliveryRow): TaskDeliveryRecord {
  return {
    deliveryKey: row.delivery_key,
    eventId: row.event_id,
    taskId: row.task_id,
    eventKind: row.event_kind,
    channel: row.channel,
    destinationKey: row.destination_key,
    status: row.status as DeliveryStatus,
    attempts: row.attempts,
    nextRetryAt: row.next_retry_at,
    telegramMessageId: row.telegram_message_id,
    sentAt: row.sent_at,
    lastErrorCode: row.last_error_code,
    sendingLeaseUntil: row.sending_lease_until,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface DispatchTaskOutcome {
  ok: boolean;
  action: 'sent' | 'skipped' | 'retry_scheduled' | 'failed' | 'delivery_unknown';
  claimReason: string;
  eventId: string;
  deliveryStatus: DeliveryStatus;
  attempts: number;
  telegramMessageId: number | null;
  errorCode: string | null;
  nextRetryAt: string | null;
  retryAfterSeconds: number | null;
}

export interface CoordinatorDependencies {
  fetchImpl?: typeof fetch;
  nowProvider?: () => Date;
  telegramTimeoutMs?: number;
  maxAttempts?: number;
  sendingLeaseMs?: number;
}

export interface DispatchLunarOutcome {
  ok: boolean;
  action: 'sent' | 'skipped' | 'retry_scheduled' | 'failed' | 'delivery_unknown' | 'expired';
  claimReason: ClaimEventResult['reason'];
  eventId: string;
  deliveryStatus: DeliveryStatus;
  attempts: number;
  telegramMessageId: number | null;
  errorCode: string | null;
  nextRetryAt: string | null;
}

/**
 * Cloudflare SQLite-backed Durable Object Coordinator for TBHGN Lunar Reminders.
 */
export class LunarReminderCoordinator {
  private readonly repo: LunarDeliveryRepository;
  private readonly deps: CoordinatorDependencies;

  constructor(
    private readonly state: DurableObjectStateLike,
    private readonly env: WorkerEnv,
    deps: CoordinatorDependencies = {}
  ) {
    this.repo = new LunarDeliveryRepository(this.state.storage);
    this.deps = deps;
  }

  async dispatchLunarEvent(
    event: LunarReminderEventPayload,
    nowOverride?: Date
  ): Promise<DispatchLunarOutcome> {
    const config = parseWorkerConfig(this.env);
    const getActualNow = () =>
      nowOverride ?? (this.deps.nowProvider ? this.deps.nowProvider() : new Date());
    const now = getActualNow();
    const botToken = (this.env.TELEGRAM_BOT_TOKEN ?? '').trim();
    const chatId = (this.env.TELEGRAM_CHAT_ID ?? '').trim();
    const threadId = (this.env.TELEGRAM_THREAD_ID ?? '').trim() || undefined;

    // Actual-time guard: never send before the event's scheduled start time
    const scheduledMs = Date.parse(event.scheduledAt);
    if (Number.isFinite(scheduledMs) && now.getTime() < scheduledMs) {
      return {
        ok: false,
        action: 'skipped',
        claimReason: 'before_scheduled_time',
        eventId: event.eventId,
        deliveryStatus: 'pending',
        attempts: 0,
        telegramMessageId: null,
        errorCode: 'BEFORE_SCHEDULED_TIME',
        nextRetryAt: null,
      };
    }

    const destinationKey = await computeDestinationKey(
      'telegram',
      chatId || 'unconfigured',
      threadId
    );
    const deliveryKey = buildDeliveryKey(event.eventId, 'telegram', destinationKey);

    // Opportunistic retention cleanup (only deletes rows > retentionDays, default 400 days)
    this.repo.pruneOldRecords(now, config.retentionDays);

    // Step 1: Synchronous atomic SQLite claim BEFORE any outbound network call
    const claim = this.repo.claimEventForDelivery({
      deliveryKey,
      event,
      channel: 'telegram',
      destinationKey,
      now,
      maxAttempts: this.deps.maxAttempts ?? DEFAULT_MAX_DELIVERY_ATTEMPTS,
      sendingLeaseMs: this.deps.sendingLeaseMs ?? DEFAULT_SENDING_LEASE_MS,
    });

    if (!claim.claimed) {
      const actionMap: Record<DeliveryStatus, DispatchLunarOutcome['action']> = {
        sent: 'skipped',
        sending: 'skipped',
        pending: 'skipped',
        retry_pending: 'skipped',
        delivery_unknown: 'delivery_unknown',
        failed: 'failed',
        expired: 'expired',
      };
      return {
        ok: claim.record.status === 'sent',
        action: actionMap[claim.record.status],
        claimReason: claim.reason,
        eventId: event.eventId,
        deliveryStatus: claim.record.status,
        attempts: claim.record.attempts,
        telegramMessageId: claim.record.telegramMessageId,
        errorCode: sanitizeOperationalErrorCode(claim.record.lastErrorCode, [
          botToken,
          chatId,
          this.env.ADMIN_HMAC_SECRET,
        ]),
        nextRetryAt: claim.record.nextRetryAt,
      };
    }

    // Re-check actual time right before network send to guarantee no send after window closure
    const preSendNow = getActualNow();
    const windowExpiresMs = Date.parse(event.windowExpiresAt);
    if (Number.isFinite(windowExpiresMs) && preSendNow.getTime() > windowExpiresMs) {
      const expiredRec = this.repo.markClaimExpiredBeforeSend(
        deliveryKey,
        preSendNow,
        'PRE_SEND_WINDOW_EXPIRED'
      );
      return {
        ok: false,
        action: 'expired',
        claimReason: 'expired',
        eventId: event.eventId,
        deliveryStatus: expiredRec.status,
        attempts: expiredRec.attempts,
        telegramMessageId: expiredRec.telegramMessageId,
        errorCode: expiredRec.lastErrorCode,
        nextRetryAt: expiredRec.nextRetryAt,
      };
    }

    // Step 2: Outbound Telegram sendMessage (ONLY for the single caller that won the atomic claim)
    const formatted = formatLunarReminderMessage(event, config.appUrl);
    const sendResult = await sendTelegramReminder({
      botToken,
      chatId,
      threadId,
      text: formatted.text,
      buttonText: formatted.buttonText,
      buttonUrl: formatted.buttonUrl,
      timeoutMs: this.deps.telegramTimeoutMs,
      fetchImpl: this.deps.fetchImpl,
    });

    // Step 3: Persist final/retry outcome atomically in SQLite
    const finishedAt = getActualNow();
    const finalRecord = this.repo.recordDeliveryOutcome({
      deliveryKey,
      result: sendResult,
      now: finishedAt,
      maxAttempts: this.deps.maxAttempts ?? DEFAULT_MAX_DELIVERY_ATTEMPTS,
    });

    const finalAction: DispatchLunarOutcome['action'] =
      finalRecord.status === 'sent'
        ? 'sent'
        : finalRecord.status === 'retry_pending'
        ? 'retry_scheduled'
        : finalRecord.status === 'delivery_unknown'
        ? 'delivery_unknown'
        : finalRecord.status === 'expired'
        ? 'expired'
        : 'failed';

    return {
      ok: finalRecord.status === 'sent',
      action: finalAction,
      claimReason: claim.reason,
      eventId: event.eventId,
      deliveryStatus: finalRecord.status,
      attempts: finalRecord.attempts,
      telegramMessageId: finalRecord.telegramMessageId,
      errorCode: sanitizeOperationalErrorCode(finalRecord.lastErrorCode, [
        botToken,
        chatId,
        this.env.ADMIN_HMAC_SECRET,
      ]),
      nextRetryAt: finalRecord.nextRetryAt,
    };
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'POST' && url.pathname === '/internal/dispatch-lunar') {
      const body = (await request.json()) as {
        event?: LunarReminderEventPayload;
        nowIso?: string;
      };
      if (!body.event || !body.event.eventId) {
        return Response.json(
          { ok: false, errorCode: 'INVALID_DISPATCH_PAYLOAD' },
          { status: 400 }
        );
      }
      const nowOverride = body.nowIso ? new Date(body.nowIso) : undefined;
      const outcome = await this.dispatchLunarEvent(body.event, nowOverride);
      return Response.json(outcome, { status: 200 });
    }

    if (request.method === 'POST' && url.pathname === '/internal/consume-nonce') {
      const body = (await request.json()) as {
        nonce?: string;
        nowMs?: number;
        expiresAtMs?: number;
      };
      if (
        typeof body.nonce !== 'string' ||
        typeof body.nowMs !== 'number' ||
        typeof body.expiresAtMs !== 'number'
      ) {
        return Response.json({ ok: false, fresh: false }, { status: 400 });
      }
      const fresh = this.repo.consumeReplayNonce(
        body.nonce,
        body.nowMs,
        body.expiresAtMs
      );
      return Response.json({ ok: true, fresh }, { status: 200 });
    }

    if (request.method === 'POST' && url.pathname === '/internal/status') {
      const body = (await request.json()) as {
        eventId?: string;
        status?: DeliveryStatus;
        limit?: number;
        nowIso?: string;
      };
      const now = body.nowIso
        ? new Date(body.nowIso)
        : this.deps.nowProvider
        ? this.deps.nowProvider()
        : new Date();

      const report = this.repo.getOperationalStatus({
        now,
        eventId: body.eventId,
        status: body.status,
        limit: body.limit,
        secretsToRedact: [
          this.env.TELEGRAM_BOT_TOKEN,
          this.env.TELEGRAM_CHAT_ID,
          this.env.TELEGRAM_THREAD_ID,
          this.env.ADMIN_HMAC_SECRET,
          this.env.TASK_NOTIFY_HMAC_SECRET,
        ],
      });
      return Response.json(report, { status: 200 });
    }

    if (request.method === 'POST' && url.pathname === '/internal/dispatch-task') {
      const body = (await request.json()) as {
        event?: TaskNotificationEventPayload;
        nowIso?: string;
      };
      if (!body.event || !body.event.eventId) {
        return Response.json(
          { ok: false, errorCode: 'INVALID_TASK_DISPATCH_PAYLOAD' },
          { status: 400 }
        );
      }
      const nowOverride = body.nowIso ? new Date(body.nowIso) : undefined;
      const outcome = await this.dispatchTaskEvent(body.event, nowOverride);
      return Response.json(outcome, { status: 200 });
    }

    return Response.json({ ok: false, errorCode: 'NOT_FOUND' }, { status: 404 });
  }

  async dispatchTaskEvent(
    event: TaskNotificationEventPayload,
    nowOverride?: Date
  ): Promise<DispatchTaskOutcome> {
    const config = parseWorkerConfig(this.env);
    const getActualNow = () =>
      nowOverride ?? (this.deps.nowProvider ? this.deps.nowProvider() : new Date());
    const now = getActualNow();
    const botToken = (this.env.TELEGRAM_BOT_TOKEN ?? '').trim();
    const chatId = (this.env.TELEGRAM_CHAT_ID ?? '').trim();
    const threadId = (this.env.TELEGRAM_THREAD_ID ?? '').trim() || undefined;

    const destinationKey = await computeDestinationKey(
      'telegram',
      chatId || 'unconfigured',
      threadId
    );
    const deliveryKey = buildDeliveryKey(event.eventId, 'telegram', destinationKey);

    this.repo.pruneOldTaskRecords(now, 90);

    const claim = this.repo.claimTaskEventForDelivery({
      deliveryKey,
      event,
      channel: 'telegram',
      destinationKey,
      now,
      maxAttempts: this.deps.maxAttempts ?? DEFAULT_MAX_DELIVERY_ATTEMPTS,
      sendingLeaseMs: this.deps.sendingLeaseMs ?? DEFAULT_SENDING_LEASE_MS,
    });

    if (!claim.claimed) {
      const isRetryDeferral =
        claim.reason === 'retry_backoff_active' ||
        claim.reason === 'already_in_flight';
      const action: DispatchTaskOutcome['action'] =
        claim.record.status === 'delivery_unknown'
          ? 'delivery_unknown'
          : claim.record.status === 'failed' || claim.record.status === 'expired'
            ? 'failed'
            : isRetryDeferral
              ? 'retry_scheduled'
              : 'skipped';
      const targetWaitIso =
        claim.reason === 'retry_backoff_active'
          ? claim.record.nextRetryAt
          : claim.reason === 'already_in_flight'
            ? claim.record.sendingLeaseUntil
            : null;
      const targetWaitMs = targetWaitIso ? Date.parse(targetWaitIso) : NaN;
      const retryAfterSeconds = isRetryDeferral
        ? Number.isFinite(targetWaitMs)
          ? Math.max(5, Math.ceil((targetWaitMs - now.getTime()) / 1000))
          : 15
        : null;
      return {
        ok: claim.record.status === 'sent',
        action,
        claimReason: claim.reason,
        eventId: event.eventId,
        deliveryStatus: claim.record.status,
        attempts: claim.record.attempts,
        telegramMessageId: claim.record.telegramMessageId,
        errorCode: sanitizeOperationalErrorCode(claim.record.lastErrorCode, [
          botToken,
          chatId,
          this.env.ADMIN_HMAC_SECRET,
          this.env.TASK_NOTIFY_HMAC_SECRET,
        ]),
        nextRetryAt: claim.record.nextRetryAt,
        retryAfterSeconds,
      };
    }

    const formatted = formatTaskNotificationMessage(event, config.appUrl);
    const sendResult = await sendTelegramReminder({
      botToken,
      chatId,
      threadId,
      text: formatted.text,
      buttonText: formatted.buttonText,
      buttonUrl: formatted.buttonUrl,
      timeoutMs: this.deps.telegramTimeoutMs,
      fetchImpl: this.deps.fetchImpl,
    });

    const finishedAt = getActualNow();
    const finalRecord = this.repo.recordTaskDeliveryOutcome({
      deliveryKey,
      result: sendResult,
      now: finishedAt,
      maxAttempts: this.deps.maxAttempts ?? DEFAULT_MAX_DELIVERY_ATTEMPTS,
    });

    const finalAction: DispatchTaskOutcome['action'] =
      finalRecord.status === 'sent'
        ? 'sent'
        : finalRecord.status === 'retry_pending'
          ? 'retry_scheduled'
          : finalRecord.status === 'delivery_unknown'
            ? 'delivery_unknown'
            : 'failed';

    const nextRetryMs = finalRecord.nextRetryAt
      ? Date.parse(finalRecord.nextRetryAt)
      : NaN;
    const retryAfterSeconds =
      finalAction === 'retry_scheduled'
        ? Number.isFinite(nextRetryMs)
          ? Math.max(5, Math.ceil((nextRetryMs - finishedAt.getTime()) / 1000))
          : Math.max(5, sendResult.retryAfterSeconds ?? 30)
        : null;

    return {
      ok: finalRecord.status === 'sent',
      action: finalAction,
      claimReason: claim.reason,
      eventId: event.eventId,
      deliveryStatus: finalRecord.status,
      attempts: finalRecord.attempts,
      telegramMessageId: finalRecord.telegramMessageId,
      errorCode: sanitizeOperationalErrorCode(finalRecord.lastErrorCode, [
        botToken,
        chatId,
        this.env.ADMIN_HMAC_SECRET,
        this.env.TASK_NOTIFY_HMAC_SECRET,
      ]),
      nextRetryAt: finalRecord.nextRetryAt,
      retryAfterSeconds,
    };
  }
}
