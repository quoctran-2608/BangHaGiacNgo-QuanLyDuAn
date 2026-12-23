import crypto from 'node:crypto';
import {
  buildTaskNotificationFromActivityLog,
  type TaskNotificationEventPayload,
  type TaskNotificationSettings,
} from '../../shared/taskActivityEvents.js';
import type { TaskNotificationFirestoreReader } from './firestoreReader.js';
import type { TaskNotifierStateStore } from './stateStore.js';

export const DEFAULT_TASK_NOTIFY_WORKER_URL =
  'https://tbhgn-notifier-worker.tieuphongdaonhan01051974.workers.dev/internal/task-notify';

const DEFAULT_POLL_INTERVAL_MS = 45_000;
const MIN_POLL_INTERVAL_MS = 15_000;
const MAX_POLL_INTERVAL_MS = 300_000;
const WORKER_TIMEOUT_MS = 10_000;
const MAX_RETRY_ATTEMPTS = 3;
const RETRY_BACKOFF_SECONDS = [30, 120, 300] as const;

export interface TaskNotifierRuntimeStatus {
  serverEnvEnabled: boolean;
  workerConfigured: boolean;
  firestoreBridgeReady: boolean;
  statePersisted: boolean;
  pollIntervalMs: number;
  checkpointIso: string | null;
  pendingRetries: number;
}

export interface TaskNotificationProcessorOptions {
  stateStore: TaskNotifierStateStore;
  reader: TaskNotificationFirestoreReader;
  serverEnvEnabled: boolean;
  workerUrl?: string;
  hmacSecret?: string;
  pollIntervalMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  allowLoopbackWorkerForTest?: boolean;
}

export interface WorkerSendOutcome {
  kind: 'delivered' | 'retryable' | 'delivery_unknown' | 'permanent';
  errorCode: string | null;
  retryAfterSeconds?: number;
}

export function validateTaskWorkerUrl(
  rawUrl: string,
  allowLoopbackForTest = false
): string {
  const parsed = new URL(rawUrl);
  if (parsed.username || parsed.password) {
    throw new Error('Task notify worker URL must not contain credentials.');
  }
  if (parsed.pathname !== '/internal/task-notify') {
    throw new Error('Task notify worker URL path must be /internal/task-notify.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    parsed.protocol === 'https:' &&
    (host === 'tbhgn-notifier-worker.tieuphongdaonhan01051974.workers.dev' ||
      (host.endsWith('.workers.dev') && host.length > '.workers.dev'.length))
  ) {
    return parsed.toString();
  }
  if (
    allowLoopbackForTest &&
    process.env.NODE_ENV !== 'production' &&
    parsed.protocol === 'http:' &&
    (host === '127.0.0.1' || host === 'localhost')
  ) {
    return parsed.toString();
  }
  throw new Error('Task notify worker URL is not allowlisted.');
}

function signTaskNotifyHmac(
  secret: string,
  timestamp: string,
  nonce: string,
  pathname: string,
  bodyText: string
): string {
  const canonical = [timestamp, nonce, 'POST', pathname, bodyText].join('.');
  return crypto.createHmac('sha256', secret).update(canonical, 'utf8').digest('hex');
}

export function parseTaskNotifierEnvConfig(): {
  serverEnvEnabled: boolean;
  workerUrl: string;
  hmacSecret: string;
  pollIntervalMs: number;
} {
  const rawEnabled = (process.env.TASK_NOTIFIER_ENABLED ?? 'false')
    .trim()
    .toLowerCase();
  const serverEnvEnabled =
    rawEnabled === 'true' || rawEnabled === '1' || rawEnabled === 'yes';

  const rawUrl =
    (process.env.TASK_NOTIFIER_WORKER_URL ?? '').trim() ||
    DEFAULT_TASK_NOTIFY_WORKER_URL;
  let workerUrl = DEFAULT_TASK_NOTIFY_WORKER_URL;
  try {
    workerUrl = validateTaskWorkerUrl(rawUrl, false);
  } catch {
    workerUrl = DEFAULT_TASK_NOTIFY_WORKER_URL;
  }

  const hmacSecret = (process.env.TASK_NOTIFY_HMAC_SECRET ?? '').trim();

  const rawPoll = Number.parseInt(
    (process.env.TASK_NOTIFIER_POLL_INTERVAL_MS ?? '').trim(),
    10
  );
  const pollIntervalMs = Number.isFinite(rawPoll)
    ? Math.min(MAX_POLL_INTERVAL_MS, Math.max(MIN_POLL_INTERVAL_MS, rawPoll))
    : DEFAULT_POLL_INTERVAL_MS;

  return {
    serverEnvEnabled,
    workerUrl,
    hmacSecret,
    pollIntervalMs,
  };
}

export interface TickSummary {
  skippedReason?: string;
  scannedTasks: number;
  dispatched: number;
  delivered: number;
  retried: number;
  unknown: number;
  failed: number;
}

/**
 * Lightweight, self-contained background processor integrated into Express.
 * - Strictly single-flight (no overlapping ticks).
 * - Never crashes Express on Firestore/Worker/Telegram outages.
 * - Default OFF until server env + Admin toggle + credentials are all active.
 */
export class TaskNotificationProcessor {
  private readonly stateStore: TaskNotifierStateStore;
  private readonly reader: TaskNotificationFirestoreReader;
  private readonly serverEnvEnabled: boolean;
  private readonly workerUrl: string;
  private readonly hmacSecret: string;
  private readonly pollIntervalMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  private timer: NodeJS.Timeout | null = null;
  private tickInFlight = false;

  constructor(options: TaskNotificationProcessorOptions) {
    this.stateStore = options.stateStore;
    this.reader = options.reader;
    this.serverEnvEnabled = options.serverEnvEnabled;
    this.workerUrl = validateTaskWorkerUrl(
      options.workerUrl ?? DEFAULT_TASK_NOTIFY_WORKER_URL,
      Boolean(options.allowLoopbackWorkerForTest)
    );
    this.hmacSecret = (options.hmacSecret ?? '').trim();
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => Date.now());
  }

  getRuntimeStatus(): TaskNotifierRuntimeStatus {
    return {
      serverEnvEnabled: this.serverEnvEnabled,
      workerConfigured: this.hmacSecret.length >= 16,
      firestoreBridgeReady: this.reader.ready,
      statePersisted: this.stateStore.isPersisted,
      pollIntervalMs: this.pollIntervalMs,
      checkpointIso: this.stateStore.getCheckpointIso(),
      pendingRetries: this.stateStore.getRetryQueue().length,
    };
  }

  getSettings(): TaskNotificationSettings {
    return this.stateStore.getSettings();
  }

  updateSettings(
    patch: Parameters<TaskNotifierStateStore['updateSettings']>[0],
    actorUid: string
  ): TaskNotificationSettings {
    return this.stateStore.updateSettings(
      patch,
      actorUid,
      new Date(this.now()).toISOString()
    );
  }

  start(): void {
    if (this.timer) return;
    if (!this.serverEnvEnabled) {
      return;
    }
    this.timer = setInterval(() => {
      void this.runTick().catch((err) => {
        console.warn(
          '[TBHGN TaskNotifier] Background tick error:',
          err instanceof Error ? err.message : 'unknown'
        );
      });
    }, this.pollIntervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async runTick(): Promise<TickSummary> {
    if (this.tickInFlight) {
      return {
        skippedReason: 'tick_in_flight',
        scannedTasks: 0,
        dispatched: 0,
        delivered: 0,
        retried: 0,
        unknown: 0,
        failed: 0,
      };
    }

    this.tickInFlight = true;
    const summary: TickSummary = {
      scannedTasks: 0,
      dispatched: 0,
      delivered: 0,
      retried: 0,
      unknown: 0,
      failed: 0,
    };

    try {
      const settings = this.stateStore.getSettings();
      if (!this.serverEnvEnabled || !settings.enabled) {
        summary.skippedReason = !this.serverEnvEnabled
          ? 'server_env_disabled'
          : 'admin_setting_disabled';
        return summary;
      }

      if (this.hmacSecret.length < 16) {
        summary.skippedReason = 'worker_hmac_not_configured';
        return summary;
      }

      if (!this.reader.ready) {
        summary.skippedReason = 'firestore_bridge_not_ready';
        return summary;
      }

      const nowMs = this.now();
      const nowIso = new Date(nowMs).toISOString();

      // First run safety: initialize checkpoint to NOW so old historical tasks are NEVER sent.
      const checkpointIso = this.stateStore.getCheckpointIso();
      if (!checkpointIso) {
        this.stateStore.setCheckpointIso(nowIso);
        summary.skippedReason = 'checkpoint_initialized_no_backfill';
        return summary;
      }

      // Step 1: Process due items in retry queue first
      const dueRetries = this.stateStore
        .getRetryQueue()
        .filter((item) => Date.parse(item.nextAttemptAtIso) <= nowMs);

      for (const retryItem of dueRetries) {
        if (this.stateStore.hasProcessedEvent(retryItem.event.eventId)) {
          this.stateStore.removeRetry(retryItem.event.eventId);
          continue;
        }
        summary.dispatched += 1;
        await this.deliverWithRetryTracking(retryItem.event, retryItem.attempts, summary);
      }

      // Step 2: Query newly updated tasks since checkpointIso
      const memberNames = await this.reader.getMemberDisplayNames();
      const updatedTasks = await this.reader.listTasksUpdatedSince(checkpointIso, 50);
      summary.scannedTasks = updatedTasks.length;

      let latestSeenMs = Date.parse(checkpointIso);

      for (const task of updatedTasks) {
        const taskUpdatedMs = task.updatedAt ? Date.parse(task.updatedAt) : NaN;
        if (Number.isFinite(taskUpdatedMs) && taskUpdatedMs > latestSeenMs) {
          latestSeenMs = taskUpdatedMs;
        }
        if (task.isTestRecord) continue;

        const logs = await this.reader.listTaskActivityLogs(task.id, 30);
        for (const log of logs) {
          const logCreatedMs = log.createdAt ? Date.parse(log.createdAt) : NaN;
          if (!Number.isFinite(logCreatedMs)) continue;
          if (logCreatedMs <= Date.parse(checkpointIso)) continue;
          if (logCreatedMs > latestSeenMs) {
            latestSeenMs = logCreatedMs;
          }

          const event = buildTaskNotificationFromActivityLog({
            task,
            log,
            memberNamesByUid: memberNames,
            settings,
          });
          if (!event) continue;
          if (this.stateStore.hasProcessedEvent(event.eventId)) continue;

          summary.dispatched += 1;
          await this.deliverWithRetryTracking(event, 0, summary);
        }
      }

      // Step 3: Optional comment notifications (disabled by default)
      if (settings.notifyComment) {
        const recentComments = await this.reader.listRecentCommentActivityLogs(
          checkpointIso,
          30
        );
        for (const item of recentComments) {
          const logCreatedMs = item.log.createdAt ? Date.parse(item.log.createdAt) : NaN;
          if (Number.isFinite(logCreatedMs) && logCreatedMs > latestSeenMs) {
            latestSeenMs = logCreatedMs;
          }
          const task = await this.reader.getTaskById(item.taskId);
          if (!task || task.isTestRecord) continue;

          const event = buildTaskNotificationFromActivityLog({
            task,
            log: item.log,
            memberNamesByUid: memberNames,
            settings,
          });
          if (!event) continue;
          if (this.stateStore.hasProcessedEvent(event.eventId)) continue;

          summary.dispatched += 1;
          await this.deliverWithRetryTracking(event, 0, summary);
        }
      }

      if (latestSeenMs > Date.parse(checkpointIso)) {
        this.stateStore.setCheckpointIso(new Date(latestSeenMs).toISOString());
      }

      return summary;
    } finally {
      this.tickInFlight = false;
    }
  }

  private async deliverWithRetryTracking(
    event: TaskNotificationEventPayload,
    priorAttempts: number,
    summary: TickSummary
  ): Promise<void> {
    const outcome = await this.sendToWorker(event);

    if (outcome.kind === 'delivered') {
      this.stateStore.markEventProcessed(event.eventId);
      summary.delivered += 1;
      return;
    }

    if (outcome.kind === 'delivery_unknown') {
      // NEVER blindly resend ambiguous Telegram outcomes.
      this.stateStore.markEventProcessed(event.eventId);
      summary.unknown += 1;
      return;
    }

    const nextAttempts = priorAttempts + 1;
    if (outcome.kind === 'retryable' && nextAttempts < MAX_RETRY_ATTEMPTS) {
      const backoffIdx = Math.min(
        nextAttempts - 1,
        RETRY_BACKOFF_SECONDS.length - 1
      );
      const delaySec = Math.max(
        RETRY_BACKOFF_SECONDS[backoffIdx],
        outcome.retryAfterSeconds ?? 0
      );
      this.stateStore.upsertRetry({
        event,
        attempts: nextAttempts,
        nextAttemptAtIso: new Date(this.now() + delaySec * 1000).toISOString(),
        lastErrorCode: outcome.errorCode,
      });
      summary.retried += 1;
      return;
    }

    // Permanent failure or max retry attempts exhausted
    this.stateStore.markEventProcessed(event.eventId);
    summary.failed += 1;
  }

  private async sendToWorker(
    event: TaskNotificationEventPayload
  ): Promise<WorkerSendOutcome> {
    const bodyText = JSON.stringify(event);
    const timestamp = String(Math.floor(this.now() / 1000));
    const nonce = crypto.randomBytes(16).toString('hex');
    const pathname = new URL(this.workerUrl).pathname;
    const signature = signTaskNotifyHmac(
      this.hmacSecret,
      timestamp,
      nonce,
      pathname,
      bodyText
    );

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), WORKER_TIMEOUT_MS);

    try {
      const resp = await this.fetchImpl(this.workerUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'x-tbhgn-timestamp': timestamp,
          'x-tbhgn-nonce': nonce,
          'x-tbhgn-signature': signature,
        },
        body: bodyText,
        redirect: 'error',
        signal: controller.signal,
      });

      let parsed: Record<string, unknown> | null = null;
      try {
        const candidate = await resp.json();
        if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
          parsed = candidate as Record<string, unknown>;
        }
      } catch {
        parsed = null;
      }

      const action = typeof parsed?.action === 'string' ? parsed.action : '';
      const deliveryStatus =
        typeof parsed?.deliveryStatus === 'string' ? parsed.deliveryStatus : '';
      const errorCode =
        typeof parsed?.errorCode === 'string' ? parsed.errorCode : null;

      if (resp.status === 200 && (action === 'sent' || action === 'skipped')) {
        return { kind: 'delivered', errorCode: null };
      }

      if (action === 'delivery_unknown' || deliveryStatus === 'delivery_unknown') {
        return {
          kind: 'delivery_unknown',
          errorCode: errorCode ?? 'WORKER_DELIVERY_UNKNOWN',
        };
      }

      if (resp.status === 429 || action === 'retry_scheduled') {
        return {
          kind: 'retryable',
          errorCode: errorCode ?? 'WORKER_RETRY_SCHEDULED',
        };
      }

      if (resp.status === 503 && errorCode === 'TASK_NOTIFICATIONS_DISABLED') {
        return { kind: 'permanent', errorCode };
      }

      if (resp.status >= 400 && resp.status < 500) {
        return { kind: 'permanent', errorCode: errorCode ?? `HTTP_${resp.status}` };
      }

      // Ambiguous 5xx from Worker after dispatch request was sent -> do NOT blindly duplicate
      return {
        kind: 'delivery_unknown',
        errorCode: errorCode ?? `WORKER_HTTP_${resp.status}_UNKNOWN`,
      };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      // Timeout waiting for Worker response may mean Telegram already sent -> conservative delivery_unknown
      if (isAbort) {
        return { kind: 'delivery_unknown', errorCode: 'WORKER_TIMEOUT_UNKNOWN' };
      }
      // Immediate connection failure before Worker received request -> retryable
      return { kind: 'retryable', errorCode: 'WORKER_NETWORK_ERROR' };
    } finally {
      clearTimeout(timer);
    }
  }
}
