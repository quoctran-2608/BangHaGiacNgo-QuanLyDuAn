import crypto from 'node:crypto';
import {
  buildTaskNotificationFromActivityLog,
  type TaskNotificationEventPayload,
  type TaskNotificationSettings,
} from '../../shared/taskActivityEvents.js';
import type {
  FirestorePaginationCursor,
  TaskNotificationFirestoreReader,
} from './firestoreReader.js';

export type TaskNotifierBridgeMode =
  | 'disabled'
  | 'service_account_file'
  | 'metadata';
import type {
  TaskNotificationSettingsPatch,
  TaskNotifierStateStore,
} from './stateStore.js';

export const DEFAULT_TASK_NOTIFY_WORKER_URL =
  'https://tbhgn-notifier-worker.tieuphongdaonhan01051974.workers.dev/internal/task-notify';

export const DEFAULT_POLL_INTERVAL_MS = 60_000;
const MIN_POLL_INTERVAL_MS = 15_000;
const MAX_POLL_INTERVAL_MS = 300_000;
const WORKER_TIMEOUT_MS = 10_000;
const MAX_RETRY_ATTEMPTS = 3;
const RETRY_BACKOFF_SECONDS = [30, 120, 300] as const;
const MIN_RETRY_AFTER_SECONDS = 5;
const MAX_RETRY_AFTER_SECONDS = 3_600;
const PAGE_SIZE = 50;
const MAX_PAGES_PER_TICK = 5;

export interface TaskNotifierRuntimeStatus {
  serverEnvEnabled: boolean;
  enabled: boolean;
  workerConfigured: boolean;
  firestoreBridgeReady: boolean;
  statePersisted: boolean;
  pollIntervalMs: number;
  checkpointIso: string | null;
  pendingRetries: number;
  maxRetryQueueItems: number;
  retryQueueFull: boolean;
  prunedExpiredRetryCount: number;
  lastRetryOverflowAtIso: string | null;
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
  consumeAttempt?: boolean;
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

function clampRetryAfterSeconds(rawSeconds: number): number {
  return Math.min(
    MAX_RETRY_AFTER_SECONDS,
    Math.max(MIN_RETRY_AFTER_SECONDS, Math.ceil(rawSeconds))
  );
}

function extractRetryAfterSeconds(
  parsed: Record<string, unknown> | null,
  retryAfterHeader: string | null,
  nowMs: number
): number | undefined {
  if (
    typeof parsed?.retryAfterSeconds === 'number' &&
    Number.isFinite(parsed.retryAfterSeconds) &&
    parsed.retryAfterSeconds > 0
  ) {
    return clampRetryAfterSeconds(parsed.retryAfterSeconds);
  }
  if (typeof parsed?.nextRetryAt === 'string') {
    const nextMs = Date.parse(parsed.nextRetryAt);
    if (Number.isFinite(nextMs)) {
      const diffSec = (nextMs - nowMs) / 1000;
      if (diffSec > 0) {
        return clampRetryAfterSeconds(diffSec);
      }
      return MIN_RETRY_AFTER_SECONDS;
    }
  }
  if (retryAfterHeader) {
    const trimmed = retryAfterHeader.trim();
    const numeric = Number.parseInt(trimmed, 10);
    if (Number.isFinite(numeric) && numeric > 0) {
      return clampRetryAfterSeconds(numeric);
    }
    const dateMs = Date.parse(trimmed);
    if (Number.isFinite(dateMs)) {
      const diffSec = (dateMs - nowMs) / 1000;
      if (diffSec > 0) {
        return clampRetryAfterSeconds(diffSec);
      }
    }
  }
  return undefined;
}

/**
 * Parses Task Notifier environment configuration.
 * - Safe disabled defaults (`TASK_NOTIFIER_ENABLED=false`, `bridgeMode='disabled'`).
 * - Strictly independent of MCP Firestore Bridge env vars (`MCP_FIRESTORE_BRIDGE_MODE`,
 *   `MCP_FIRESTORE_CREDENTIALS_FILE` are NEVER read or used as fallback).
 */
export function parseTaskNotifierEnvConfig(
  env: NodeJS.ProcessEnv = process.env
): {
  serverEnvEnabled: boolean;
  workerUrl: string;
  hmacSecret: string;
  pollIntervalMs: number;
  bridgeMode: TaskNotifierBridgeMode;
  credentialsFile: string | undefined;
} {
  const rawEnabled = (env.TASK_NOTIFIER_ENABLED ?? 'false').trim().toLowerCase();
  const serverEnvEnabled =
    rawEnabled === 'true' || rawEnabled === '1' || rawEnabled === 'yes';

  const rawUrl =
    (env.TASK_NOTIFIER_WORKER_URL ?? '').trim() || DEFAULT_TASK_NOTIFY_WORKER_URL;
  let workerUrl = DEFAULT_TASK_NOTIFY_WORKER_URL;
  try {
    workerUrl = validateTaskWorkerUrl(rawUrl, false);
  } catch {
    workerUrl = DEFAULT_TASK_NOTIFY_WORKER_URL;
  }

  const hmacSecret = (env.TASK_NOTIFY_HMAC_SECRET ?? '').trim();

  const rawPoll = Number.parseInt((env.TASK_NOTIFIER_POLL_INTERVAL_MS ?? '').trim(), 10);
  const pollIntervalMs = Number.isFinite(rawPoll)
    ? Math.min(MAX_POLL_INTERVAL_MS, Math.max(MIN_POLL_INTERVAL_MS, rawPoll))
    : DEFAULT_POLL_INTERVAL_MS;

  const rawBridgeMode = serverEnvEnabled
    ? (env.TASK_NOTIFIER_FIRESTORE_BRIDGE_MODE ?? 'disabled').trim().toLowerCase()
    : 'disabled';
  const bridgeMode: TaskNotifierBridgeMode =
    rawBridgeMode === 'service_account_file' || rawBridgeMode === 'metadata'
      ? rawBridgeMode
      : 'disabled';
  const credentialsFile =
    bridgeMode === 'service_account_file'
      ? (env.TASK_NOTIFIER_FIRESTORE_CREDENTIALS_FILE ?? '').trim() || undefined
      : undefined;

  return {
    serverEnvEnabled,
    workerUrl,
    hmacSecret,
    pollIntervalMs,
    bridgeMode,
    credentialsFile,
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
  prunedExpiredRetries: number;
  pausedForBacklog: boolean;
}

function compareLogsAsc(
  a: { createdAt: string; id: string },
  b: { createdAt: string; id: string }
): number {
  const diff = Date.parse(a.createdAt) - Date.parse(b.createdAt);
  if (Number.isFinite(diff) && diff !== 0) return diff;
  return a.id.localeCompare(b.id);
}

/**
 * Lightweight, self-contained background processor integrated into Express.
 * - Strictly single-flight (no overlapping ticks).
 * - Never crashes Express on Firestore/Worker/Telegram outages.
 * - Default OFF until server env + Admin master switch + credentials are active.
 * - Backpressure on full retry queue: never evicts valid retries, pauses new ingestion,
 *   and never advances checkpoint past uncommitted events.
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
    const settings = this.stateStore.getSettings();
    const queueStats = this.stateStore.getRetryQueueStats();
    return {
      serverEnvEnabled: this.serverEnvEnabled,
      enabled: settings.enabled,
      workerConfigured: this.hmacSecret.length >= 16,
      firestoreBridgeReady: this.reader.ready,
      statePersisted: this.stateStore.isPersisted,
      pollIntervalMs: this.pollIntervalMs,
      checkpointIso: this.stateStore.getCheckpointIso(),
      pendingRetries: queueStats.pendingRetries,
      maxRetryQueueItems: queueStats.maxRetryQueueItems,
      retryQueueFull: queueStats.pendingRetries >= queueStats.maxRetryQueueItems,
      prunedExpiredRetryCount: queueStats.prunedExpiredRetryCount,
      lastRetryOverflowAtIso: queueStats.lastRetryOverflowAtIso,
    };
  }

  getSettings(): TaskNotificationSettings {
    return this.stateStore.getSettings();
  }

  updateSettings(
    patch: TaskNotificationSettingsPatch,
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
        prunedExpiredRetries: 0,
        pausedForBacklog: false,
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
      prunedExpiredRetries: 0,
      pausedForBacklog: false,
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

      const checkpointMs = Date.parse(checkpointIso);

      // Step 1: Prune expired (>24h) / pre-cutoff retries first, then prioritize draining due retry backlog.
      summary.prunedExpiredRetries += this.stateStore.pruneExpiredRetries(nowMs);

      const dueRetries = this.stateStore
        .getRetryQueue()
        .filter((item) => Date.parse(item.nextAttemptAtIso) <= nowMs);

      for (const retryItem of dueRetries) {
        const preCheck = this.isEventAllowedByLiveSettings(retryItem.event);
        if (!preCheck.allowed) {
          this.stateStore.removeRetry(retryItem.event.eventId);
          if (preCheck.reason === 'before_activation_cutoff') {
            continue;
          }
          summary.skippedReason = preCheck.reason;
          return summary;
        }
        if (this.stateStore.hasProcessedEvent(retryItem.event.eventId)) {
          this.stateStore.removeRetry(retryItem.event.eventId);
          continue;
        }
        const retryRes = await this.deliverWithRetryTracking(
          retryItem.event,
          retryItem.attempts,
          summary
        );
        if (retryRes.abortedDisabled) {
          summary.skippedReason = 'admin_setting_disabled';
          return summary;
        }
      }

      if (!this.isProcessorLiveEnabled()) {
        summary.skippedReason = !this.serverEnvEnabled
          ? 'server_env_disabled'
          : 'admin_setting_disabled';
        return summary;
      }

      // Backpressure guard: if retry queue is still full after draining due retries,
      // pause ingesting new events and NEVER advance checkpoint past unread events.
      if (this.stateStore.isRetryQueueFull(this.now())) {
        const stats = this.stateStore.getRetryQueueStats();
        summary.pausedForBacklog = true;
        summary.skippedReason = 'retry_queue_full';
        console.warn(
          `[TBHGN TaskNotifier] Retry queue is full (${stats.pendingRetries}/${stats.maxRetryQueueItems}). Pausing new event ingestion and holding checkpoint at ${checkpointIso} until backlog drains.`
        );
        return summary;
      }

      // Step 2: Paginated scan of tasks updated at or after checkpointIso
      const memberNames = await this.reader.getMemberDisplayNames();
      const seenTaskIds = new Set<string>();
      let taskWatermarkMs = checkpointMs;
      let taskScanAborted = false;
      let taskCapHit = false;
      let taskCursor: FirestorePaginationCursor | null = null;

      for (let pageIndex = 0; pageIndex < MAX_PAGES_PER_TICK; pageIndex += 1) {
        let pageItems: Awaited<ReturnType<TaskNotificationFirestoreReader['listTasksUpdatedSince']>>;
        let hasMore = false;
        let nextCursor: FirestorePaginationCursor | null = null;

        try {
          if (this.reader.listTasksUpdatedSincePage) {
            const page = await this.reader.listTasksUpdatedSincePage(
              checkpointIso,
              PAGE_SIZE,
              taskCursor
            );
            pageItems = page.items;
            hasMore = page.hasMore;
            nextCursor = page.nextCursor;
          } else {
            pageItems = await this.reader.listTasksUpdatedSince(checkpointIso, PAGE_SIZE);
          }
        } catch (err) {
          taskScanAborted = true;
          console.warn(
            '[TBHGN TaskNotifier] Task page query interrupted:',
            err instanceof Error ? err.message : 'unknown'
          );
          break;
        }

        for (const task of pageItems) {
          if (!this.isProcessorLiveEnabled()) {
            taskScanAborted = true;
            summary.skippedReason = !this.serverEnvEnabled
              ? 'server_env_disabled'
              : 'admin_setting_disabled';
            break;
          }
          if (seenTaskIds.has(task.id)) continue;
          seenTaskIds.add(task.id);
          summary.scannedTasks += 1;

          const taskUpdatedMs = task.updatedAt ? Date.parse(task.updatedAt) : NaN;
          let taskMaxLogMs = Number.isFinite(taskUpdatedMs) ? taskUpdatedMs : NaN;

          if (!task.isTestRecord) {
            let logs: Awaited<ReturnType<TaskNotificationFirestoreReader['listTaskActivityLogs']>>;
            try {
              logs = this.reader.listTaskActivityLogsSince
                ? await this.reader.listTaskActivityLogsSince(task.id, checkpointIso)
                : await this.reader.listTaskActivityLogs(task.id, 100);
            } catch (err) {
              // Stop immediately without advancing checkpoint past the failed task.
              taskScanAborted = true;
              console.warn(
                `[TBHGN TaskNotifier] Activity logs read interrupted for task ${task.id}:`,
                err instanceof Error ? err.message : 'unknown'
              );
              break;
            }

            const sortedLogs = [...logs].sort(compareLogsAsc);

            for (const log of sortedLogs) {
              const liveSettings = this.stateStore.getSettings();
              if (!this.serverEnvEnabled || !liveSettings.enabled) {
                taskScanAborted = true;
                summary.skippedReason = !this.serverEnvEnabled
                  ? 'server_env_disabled'
                  : 'admin_setting_disabled';
                break;
              }
              const logCreatedMs = log.createdAt ? Date.parse(log.createdAt) : NaN;
              if (!Number.isFinite(logCreatedMs)) continue;
              // Use >= so same-millisecond boundary events are never dropped;
              // processedEventIds + Worker SQLite DO prevent duplicate sends.
              if (logCreatedMs < checkpointMs) continue;
              if (!Number.isFinite(taskMaxLogMs) || logCreatedMs > taskMaxLogMs) {
                taskMaxLogMs = logCreatedMs;
              }

              const event = buildTaskNotificationFromActivityLog({
                task,
                log,
                memberNamesByUid: memberNames,
                settings: liveSettings,
              });
              if (!event) continue;
              if (
                this.stateStore.hasProcessedEvent(event.eventId) ||
                this.stateStore.hasPendingRetry(event.eventId)
              ) {
                continue;
              }

              const deliveryRes = await this.deliverWithRetryTracking(event, 0, summary);
              if (deliveryRes.abortedDisabled) {
                taskScanAborted = true;
                summary.skippedReason = 'admin_setting_disabled';
                break;
              }
              if (deliveryRes.queueFull) {
                // Retry queue just hit capacity; abort scan immediately without advancing
                // checkpoint past this uncommitted task/event.
                taskScanAborted = true;
                summary.pausedForBacklog = true;
                console.warn(
                  `[TBHGN TaskNotifier] Retry queue reached capacity while handling ${event.eventId}. Pausing scan and holding checkpoint without evicting valid retries.`
                );
                break;
              }
            }
          }

          if (taskScanAborted) {
            break;
          }

          // Advance watermark only after all logs of this task have been completely handled.
          if (Number.isFinite(taskMaxLogMs) && taskMaxLogMs > taskWatermarkMs) {
            taskWatermarkMs = taskMaxLogMs;
          }
        }

        if (taskScanAborted) {
          break;
        }
        if (!hasMore || !nextCursor) {
          break;
        }
        if (pageIndex === MAX_PAGES_PER_TICK - 1) {
          taskCapHit = true;
          break;
        }
        taskCursor = nextCursor;
      }

      // Step 3: Optional/Auto comment notifications (only when comment mode is not OFF and task scan completed cleanly)
      let commentWatermarkMs = checkpointMs;
      let commentScanAborted = false;
      let commentCapHit = false;
      const shouldScanComments = settings.eventModes.comment !== 'off';

      if (shouldScanComments && !taskScanAborted && !taskCapHit) {
        let commentCursor: FirestorePaginationCursor | null = null;
        const seenCommentLogIds = new Set<string>();

        for (let pageIndex = 0; pageIndex < MAX_PAGES_PER_TICK; pageIndex += 1) {
          let commentItems: Array<{
            taskId: string;
            log: Awaited<ReturnType<TaskNotificationFirestoreReader['listTaskActivityLogs']>>[number];
          }>;
          let hasMore = false;
          let nextCursor: FirestorePaginationCursor | null = null;

          try {
            if (this.reader.listRecentCommentActivityLogsPage) {
              const page = await this.reader.listRecentCommentActivityLogsPage(
                checkpointIso,
                PAGE_SIZE,
                commentCursor
              );
              commentItems = page.items;
              hasMore = page.hasMore;
              nextCursor = page.nextCursor;
            } else {
              commentItems = await this.reader.listRecentCommentActivityLogs(
                checkpointIso,
                50
              );
            }
          } catch (err) {
            commentScanAborted = true;
            console.warn(
              '[TBHGN TaskNotifier] Comment page query interrupted:',
              err instanceof Error ? err.message : 'unknown'
            );
            break;
          }

          for (const item of commentItems) {
            const liveSettings = this.stateStore.getSettings();
            if (!this.serverEnvEnabled || !liveSettings.enabled) {
              commentScanAborted = true;
              summary.skippedReason = !this.serverEnvEnabled
                ? 'server_env_disabled'
                : 'admin_setting_disabled';
              break;
            }

            const dedupeKey = `${item.taskId}:${item.log.id}`;
            if (seenCommentLogIds.has(dedupeKey)) continue;
            seenCommentLogIds.add(dedupeKey);

            const logCreatedMs = item.log.createdAt ? Date.parse(item.log.createdAt) : NaN;
            if (Number.isFinite(logCreatedMs) && logCreatedMs < checkpointMs) {
              continue;
            }

            let task: Awaited<ReturnType<TaskNotificationFirestoreReader['getTaskById']>>;
            try {
              task = await this.reader.getTaskById(item.taskId);
            } catch (err) {
              commentScanAborted = true;
              console.warn(
                `[TBHGN TaskNotifier] Task read interrupted for comment on ${item.taskId}:`,
                err instanceof Error ? err.message : 'unknown'
              );
              break;
            }

            if (task && !task.isTestRecord) {
              const latestSettings = this.stateStore.getSettings();
              if (!this.serverEnvEnabled || !latestSettings.enabled) {
                commentScanAborted = true;
                summary.skippedReason = !this.serverEnvEnabled
                  ? 'server_env_disabled'
                  : 'admin_setting_disabled';
                break;
              }
              const event = buildTaskNotificationFromActivityLog({
                task,
                log: item.log,
                memberNamesByUid: memberNames,
                settings: latestSettings,
              });
              if (
                event &&
                !this.stateStore.hasProcessedEvent(event.eventId) &&
                !this.stateStore.hasPendingRetry(event.eventId)
              ) {
                const deliveryRes = await this.deliverWithRetryTracking(event, 0, summary);
                if (deliveryRes.abortedDisabled) {
                  commentScanAborted = true;
                  summary.skippedReason = 'admin_setting_disabled';
                  break;
                }
                if (deliveryRes.queueFull) {
                  commentScanAborted = true;
                  summary.pausedForBacklog = true;
                  console.warn(
                    `[TBHGN TaskNotifier] Retry queue reached capacity while handling comment ${event.eventId}. Pausing comment scan and holding checkpoint.`
                  );
                  break;
                }
              }
            }

            if (Number.isFinite(logCreatedMs) && logCreatedMs > commentWatermarkMs) {
              commentWatermarkMs = logCreatedMs;
            }
          }

          if (commentScanAborted) {
            break;
          }
          if (!hasMore || !nextCursor) {
            break;
          }
          if (pageIndex === MAX_PAGES_PER_TICK - 1) {
            commentCapHit = true;
            break;
          }
          commentCursor = nextCursor;
        }
      }

      // Compute safe checkpoint advance without skipping failed, backlog-paused, or unpaginated items.
      let nextCheckpointMs = checkpointMs;
      if (taskScanAborted || taskCapHit) {
        nextCheckpointMs = taskWatermarkMs;
      } else if (shouldScanComments && (commentScanAborted || commentCapHit)) {
        nextCheckpointMs = Math.min(taskWatermarkMs, commentWatermarkMs);
      } else {
        nextCheckpointMs = Math.max(taskWatermarkMs, commentWatermarkMs);
      }

      if (this.isProcessorLiveEnabled() && nextCheckpointMs > checkpointMs) {
        this.stateStore.setCheckpointIso(new Date(nextCheckpointMs).toISOString());
      }

      return summary;
    } finally {
      this.tickInFlight = false;
    }
  }

  private isProcessorLiveEnabled(): boolean {
    return this.serverEnvEnabled && this.stateStore.getSettings().enabled;
  }

  private isEventAllowedByLiveSettings(event: TaskNotificationEventPayload): {
    allowed: boolean;
    reason?: 'server_env_disabled' | 'admin_setting_disabled' | 'before_activation_cutoff';
  } {
    if (!this.serverEnvEnabled) {
      return { allowed: false, reason: 'server_env_disabled' };
    }
    const liveSettings = this.stateStore.getSettings();
    if (!liveSettings.enabled) {
      return { allowed: false, reason: 'admin_setting_disabled' };
    }
    if (liveSettings.activatedAt) {
      const activatedMs = Date.parse(liveSettings.activatedAt);
      const occurredMs = Date.parse(event.occurredAtIso);
      if (
        Number.isFinite(activatedMs) &&
        Number.isFinite(occurredMs) &&
        occurredMs < activatedMs
      ) {
        return { allowed: false, reason: 'before_activation_cutoff' };
      }
    }
    return { allowed: true };
  }

  private async deliverWithRetryTracking(
    event: TaskNotificationEventPayload,
    priorAttempts: number,
    summary: TickSummary
  ): Promise<{ queueFull: boolean; abortedDisabled: boolean }> {
    const preCheck = this.isEventAllowedByLiveSettings(event);
    if (!preCheck.allowed) {
      this.stateStore.removeRetry(event.eventId);
      return {
        queueFull: false,
        abortedDisabled: preCheck.reason !== 'before_activation_cutoff',
      };
    }

    summary.dispatched += 1;
    const outcome = await this.sendToWorker(event);

    if (outcome.kind === 'delivered') {
      this.stateStore.markEventProcessed(event.eventId);
      summary.delivered += 1;
      return { queueFull: false, abortedDisabled: false };
    }

    if (outcome.kind === 'delivery_unknown') {
      // NEVER blindly resend ambiguous Telegram outcomes.
      this.stateStore.markEventProcessed(event.eventId);
      summary.unknown += 1;
      return { queueFull: false, abortedDisabled: false };
    }

    const consumeAttempt = outcome.consumeAttempt !== false;
    const nextAttempts = consumeAttempt ? priorAttempts + 1 : priorAttempts;

    if (outcome.kind === 'retryable' && nextAttempts < MAX_RETRY_ATTEMPTS) {
      // Prevent an in-flight request from writing a stale retry back into retryQueue
      // if Admin disabled notifications or raised the activation cutoff while awaiting Worker.
      const postCheck = this.isEventAllowedByLiveSettings(event);
      if (!postCheck.allowed) {
        this.stateStore.removeRetry(event.eventId);
        return {
          queueFull: false,
          abortedDisabled: postCheck.reason !== 'before_activation_cutoff',
        };
      }

      let delaySec: number;
      if (!consumeAttempt && outcome.retryAfterSeconds) {
        delaySec = outcome.retryAfterSeconds;
      } else {
        const backoffIdx = Math.min(
          Math.max(0, nextAttempts - 1),
          RETRY_BACKOFF_SECONDS.length - 1
        );
        delaySec = Math.max(
          RETRY_BACKOFF_SECONDS[backoffIdx],
          outcome.retryAfterSeconds ?? 0
        );
      }

      const queueResult = this.stateStore.upsertRetry(
        {
          event,
          attempts: nextAttempts,
          nextAttemptAtIso: new Date(this.now() + delaySec * 1000).toISOString(),
          lastErrorCode: outcome.errorCode,
        },
        this.now(),
        { enforceActivationCutoff: true }
      );
      summary.prunedExpiredRetries += queueResult.prunedExpiredCount;
      if (queueResult.discarded) {
        return { queueFull: false, abortedDisabled: !this.isProcessorLiveEnabled() };
      }
      if (queueResult.queueFull) {
        // Do NOT mark processed and do NOT evict valid retries — caller must pause & hold checkpoint.
        return { queueFull: true, abortedDisabled: false };
      }
      summary.retried += 1;
      return { queueFull: false, abortedDisabled: false };
    }

    // Permanent failure or max retry attempts exhausted
    this.stateStore.markEventProcessed(event.eventId);
    summary.failed += 1;
    return { queueFull: false, abortedDisabled: false };
  }

  private async sendToWorker(
    event: TaskNotificationEventPayload
  ): Promise<WorkerSendOutcome> {
    const bodyText = JSON.stringify(event);
    const nowMs = this.now();
    const timestamp = String(Math.floor(nowMs / 1000));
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
      const claimReason =
        typeof parsed?.claimReason === 'string' ? parsed.claimReason : '';
      const deliveryStatus =
        typeof parsed?.deliveryStatus === 'string' ? parsed.deliveryStatus : '';
      const errorCode =
        typeof parsed?.errorCode === 'string' ? parsed.errorCode : null;
      const retryAfterSeconds = extractRetryAfterSeconds(
        parsed,
        resp.headers.get('retry-after'),
        this.now()
      );

      if (action === 'delivery_unknown' || deliveryStatus === 'delivery_unknown') {
        return {
          kind: 'delivery_unknown',
          errorCode: errorCode ?? 'WORKER_DELIVERY_UNKNOWN',
        };
      }

      const isAlreadyScheduledByWorker =
        claimReason === 'retry_backoff_active' || claimReason === 'already_in_flight';

      if (
        resp.status === 429 ||
        action === 'retry_scheduled' ||
        isAlreadyScheduledByWorker
      ) {
        return {
          kind: 'retryable',
          errorCode:
            errorCode ??
            (isAlreadyScheduledByWorker
              ? claimReason.toUpperCase()
              : 'WORKER_RETRY_SCHEDULED'),
          retryAfterSeconds: retryAfterSeconds ?? 30,
          consumeAttempt: !isAlreadyScheduledByWorker,
        };
      }

      if (resp.status === 200) {
        if (action === 'sent') {
          return { kind: 'delivered', errorCode: null };
        }
        if (action === 'skipped') {
          if (claimReason === 'already_sent' || deliveryStatus === 'sent') {
            return { kind: 'delivered', errorCode: null };
          }
          if (claimReason === 'delivery_unknown') {
            return {
              kind: 'delivery_unknown',
              errorCode: errorCode ?? 'WORKER_DELIVERY_UNKNOWN',
            };
          }
          return {
            kind: 'permanent',
            errorCode: errorCode ?? (claimReason || 'WORKER_SKIPPED'),
          };
        }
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
