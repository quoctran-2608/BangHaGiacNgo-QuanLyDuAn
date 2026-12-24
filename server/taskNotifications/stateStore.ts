import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_TASK_NOTIFICATION_EVENT_MODES,
  DEFAULT_TASK_NOTIFICATION_SETTINGS,
  isValidTaskNotificationMode,
  TASK_NOTIFICATION_EVENT_MODE_KEYS,
  type TaskNotificationEventModes,
  type TaskNotificationEventPayload,
  type TaskNotificationMode,
  type TaskNotificationSettings,
} from '../../shared/taskActivityEvents.js';

export interface PendingTaskRetry {
  event: TaskNotificationEventPayload;
  attempts: number;
  nextAttemptAtIso: string;
  lastErrorCode: string | null;
}

export interface TaskNotifierPersistedState {
  schemaVersion: 2;
  settings: TaskNotificationSettings;
  checkpointIso: string | null;
  processedEventIds: string[];
  retryQueue: PendingTaskRetry[];
  prunedExpiredRetryCount: number;
  lastRetryOverflowAtIso: string | null;
}

export interface TaskNotifierStateStoreOptions {
  maxProcessedEventIds?: number;
  maxRetryQueueItems?: number;
}

export interface UpsertRetryResult {
  queued: boolean;
  queueFull: boolean;
  prunedExpiredCount: number;
  discarded?: boolean;
}

export interface UpsertRetryOptions {
  enforceActivationCutoff?: boolean;
}

export interface RetryQueueStats {
  pendingRetries: number;
  maxRetryQueueItems: number;
  prunedExpiredRetryCount: number;
  lastRetryOverflowAtIso: string | null;
}

export interface TaskNotificationSettingsPatch {
  enabled?: boolean;
  eventModes?: Partial<TaskNotificationEventModes>;
}

const DEFAULT_MAX_PROCESSED_EVENT_IDS = 1000;
const DEFAULT_MAX_RETRY_QUEUE_ITEMS = 50;
const RETRY_EVENT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function resolveDefaultStateFilePath(): string {
  const fromEnv = (process.env.TASK_NOTIFIER_STATE_FILE ?? '').trim();
  if (fromEnv) {
    return fromEnv;
  }
  if (process.env.NODE_ENV === 'production') {
    return '/var/lib/tbhgn/task-notifier-state.json';
  }
  return path.join(os.tmpdir(), 'tbhgn-task-notifier-state.json');
}

export function assertSafeStateFilePath(filePath: string): string {
  if (!path.isAbsolute(filePath)) {
    throw new Error('TASK_NOTIFIER_STATE_FILE must be an absolute path.');
  }
  const resolved = path.resolve(filePath);
  const cwd = process.cwd();
  const forbiddenDirs = [
    path.resolve(cwd, 'dist'),
    path.resolve(cwd, 'public'),
    path.resolve(cwd, 'src'),
  ];
  for (const dir of forbiddenDirs) {
    if (resolved === dir || resolved.startsWith(dir + path.sep)) {
      throw new Error(
        'TASK_NOTIFIER_STATE_FILE must not reside inside dist/public/src.'
      );
    }
  }
  return resolved;
}

function modePermissivenessRank(mode: TaskNotificationMode): number {
  if (mode === 'auto') return 2;
  if (mode === 'optional') return 1;
  return 0;
}

function legacyBooleanToMode(
  val: unknown,
  fallback: TaskNotificationMode
): TaskNotificationMode {
  if (typeof val === 'boolean') {
    // Safe migration rule: legacy boolean true -> OPTIONAL, false -> OFF (NEVER auto-upgrade to AUTO).
    return val ? 'optional' : 'off';
  }
  return fallback;
}

function cloneDefaultSettings(): TaskNotificationSettings {
  return {
    ...DEFAULT_TASK_NOTIFICATION_SETTINGS,
    eventModes: { ...DEFAULT_TASK_NOTIFICATION_EVENT_MODES },
  };
}

export function sanitizeTaskNotificationSettings(raw: unknown): TaskNotificationSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return cloneDefaultSettings();
  }
  const obj = raw as Record<string, unknown>;
  const eventModes: TaskNotificationEventModes = {
    ...DEFAULT_TASK_NOTIFICATION_EVENT_MODES,
  };

  if (obj.eventModes && typeof obj.eventModes === 'object' && !Array.isArray(obj.eventModes)) {
    const rawModes = obj.eventModes as Record<string, unknown>;
    for (const key of TASK_NOTIFICATION_EVENT_MODE_KEYS) {
      if (isValidTaskNotificationMode(rawModes[key])) {
        eventModes[key] = rawModes[key];
      }
    }
  } else {
    // Safe migration from legacy boolean schema (never auto-upgrades any event to AUTO).
    eventModes.create = legacyBooleanToMode(
      obj.notifyCreate,
      DEFAULT_TASK_NOTIFICATION_EVENT_MODES.create
    );
    eventModes.statusChange = legacyBooleanToMode(
      obj.notifyStatusAndComplete,
      DEFAULT_TASK_NOTIFICATION_EVENT_MODES.statusChange
    );
    eventModes.complete = legacyBooleanToMode(
      obj.notifyStatusAndComplete,
      DEFAULT_TASK_NOTIFICATION_EVENT_MODES.complete
    );
    eventModes.reopen = legacyBooleanToMode(
      obj.notifyStatusAndComplete,
      DEFAULT_TASK_NOTIFICATION_EVENT_MODES.reopen
    );
    eventModes.assignee = legacyBooleanToMode(
      obj.notifyAssignee,
      DEFAULT_TASK_NOTIFICATION_EVENT_MODES.assignee
    );
    eventModes.dueDate = legacyBooleanToMode(
      obj.notifyDueDate,
      DEFAULT_TASK_NOTIFICATION_EVENT_MODES.dueDate
    );
    eventModes.comment = legacyBooleanToMode(
      obj.notifyComment,
      DEFAULT_TASK_NOTIFICATION_EVENT_MODES.comment
    );
    eventModes.archiveRestore = legacyBooleanToMode(
      obj.notifyArchiveRestore,
      DEFAULT_TASK_NOTIFICATION_EVENT_MODES.archiveRestore
    );
    eventModes.minorUpdate = 'off';
  }

  let enabled = false;
  if (typeof obj.enabled === 'boolean') {
    enabled = obj.enabled;
  } else if (obj.mode === 'optional' || obj.mode === 'auto') {
    enabled = true;
  }

  return {
    enabled,
    activatedAt:
      typeof obj.activatedAt === 'string' && Number.isFinite(Date.parse(obj.activatedAt))
        ? new Date(obj.activatedAt).toISOString()
        : null,
    eventModes,
    updatedAt:
      typeof obj.updatedAt === 'string' && Number.isFinite(Date.parse(obj.updatedAt))
        ? new Date(obj.updatedAt).toISOString()
        : null,
    updatedBy:
      typeof obj.updatedBy === 'string' && obj.updatedBy.trim()
        ? obj.updatedBy.trim().slice(0, 128)
        : null,
  };
}

function createInitialState(): TaskNotifierPersistedState {
  return {
    schemaVersion: 2,
    settings: cloneDefaultSettings(),
    checkpointIso: null,
    processedEventIds: [],
    retryQueue: [],
    prunedExpiredRetryCount: 0,
    lastRetryOverflowAtIso: null,
  };
}

export class TaskNotifierStateStore {
  private readonly filePath: string | null;
  private readonly maxProcessedEventIds: number;
  private readonly maxRetryQueueItems: number;
  private state: TaskNotifierPersistedState;
  private persisted = false;

  constructor(filePath?: string, options?: TaskNotifierStateStoreOptions) {
    let safePath: string | null = null;
    try {
      safePath = assertSafeStateFilePath(filePath ?? resolveDefaultStateFilePath());
    } catch {
      safePath = null;
    }
    this.filePath = safePath;
    this.maxProcessedEventIds = Math.max(
      50,
      options?.maxProcessedEventIds ?? DEFAULT_MAX_PROCESSED_EVENT_IDS
    );
    this.maxRetryQueueItems = Math.max(
      1,
      options?.maxRetryQueueItems ?? DEFAULT_MAX_RETRY_QUEUE_ITEMS
    );
    this.state = this.loadFromDisk();
  }

  get isPersisted(): boolean {
    return this.persisted;
  }

  getSettings(): TaskNotificationSettings {
    return {
      ...this.state.settings,
      eventModes: { ...this.state.settings.eventModes },
    };
  }

  getCheckpointIso(): string | null {
    return this.state.checkpointIso;
  }

  hasProcessedEvent(eventId: string): boolean {
    return this.state.processedEventIds.includes(eventId);
  }

  hasPendingRetry(eventId: string): boolean {
    return this.state.retryQueue.some((item) => item.event.eventId === eventId);
  }

  getRetryQueueStats(): RetryQueueStats {
    return {
      pendingRetries: this.state.retryQueue.length,
      maxRetryQueueItems: this.maxRetryQueueItems,
      prunedExpiredRetryCount: this.state.prunedExpiredRetryCount,
      lastRetryOverflowAtIso: this.state.lastRetryOverflowAtIso,
    };
  }

  getRetryQueue(): PendingTaskRetry[] {
    return this.state.retryQueue.map((item) => ({
      ...item,
      event: {
        ...item.event,
        changes: { ...item.event.changes },
      },
    }));
  }

  updateSettings(
    patch: TaskNotificationSettingsPatch,
    actorUid: string,
    nowIso: string
  ): TaskNotificationSettings {
    const prev = this.state.settings;
    const nextEnabled =
      typeof patch.enabled === 'boolean' ? patch.enabled : prev.enabled;

    const nextEventModes: TaskNotificationEventModes = { ...prev.eventModes };
    let anyEventModeMorePermissive = false;
    if (patch.eventModes) {
      for (const key of TASK_NOTIFICATION_EVENT_MODE_KEYS) {
        const candidate = patch.eventModes[key];
        if (isValidTaskNotificationMode(candidate)) {
          if (modePermissivenessRank(candidate) > modePermissivenessRank(prev.eventModes[key])) {
            anyEventModeMorePermissive = true;
          }
          nextEventModes[key] = candidate;
        }
      }
    }

    // Whenever master switch turns OFF -> ON, or an event mode becomes more permissive
    // while notifications are enabled (e.g. OFF -> OPTIONAL/AUTO or OPTIONAL -> AUTO),
    // advance activatedAt & checkpointIso to now so historical logs are NEVER backfilled.
    let nextActivatedAt = prev.activatedAt;
    const shouldAdvanceCutoff =
      (!prev.enabled && nextEnabled) || (nextEnabled && anyEventModeMorePermissive);

    if (shouldAdvanceCutoff) {
      nextActivatedAt = nowIso;
      if (
        !this.state.checkpointIso ||
        Date.parse(this.state.checkpointIso) < Date.parse(nowIso)
      ) {
        this.state.checkpointIso = nowIso;
      }
      const nextActivatedMs = Date.parse(nowIso);
      if (Number.isFinite(nextActivatedMs) && this.state.retryQueue.length > 0) {
        this.state.retryQueue = this.state.retryQueue.filter((item) => {
          const occurredMs = Date.parse(item.event.occurredAtIso);
          return !Number.isFinite(occurredMs) || occurredMs >= nextActivatedMs;
        });
      }
    }

    // Whenever Admin turns the master toggle OFF, immediately cancel all pending retries
    // without touching processedEventIds (delivery history / deduplication stays intact).
    if (!nextEnabled && this.state.retryQueue.length > 0) {
      this.state.retryQueue = [];
    }

    this.state.settings = {
      enabled: nextEnabled,
      activatedAt: nextActivatedAt,
      eventModes: nextEventModes,
      updatedAt: nowIso,
      updatedBy: actorUid.slice(0, 128),
    };

    this.saveToDisk();
    return this.getSettings();
  }

  setCheckpointIso(iso: string): void {
    if (!Number.isFinite(Date.parse(iso))) return;
    if (
      !this.state.checkpointIso ||
      Date.parse(iso) > Date.parse(this.state.checkpointIso)
    ) {
      this.state.checkpointIso = new Date(iso).toISOString();
      this.saveToDisk();
    }
  }

  private recordProcessedEventIdNoSave(eventId: string): void {
    if (!this.state.processedEventIds.includes(eventId)) {
      this.state.processedEventIds.push(eventId);
      if (this.state.processedEventIds.length > this.maxProcessedEventIds) {
        this.state.processedEventIds = this.state.processedEventIds.slice(
          -this.maxProcessedEventIds
        );
      }
    }
  }

  markEventProcessed(eventId: string): void {
    this.recordProcessedEventIdNoSave(eventId);
    this.state.retryQueue = this.state.retryQueue.filter(
      (item) => item.event.eventId !== eventId
    );
    this.saveToDisk();
  }

  /**
   * Prunes items that are already processed, truly expired (>24h old), or
   * invalidated because notifications are disabled / event occurred before activation cutoff.
   * Never deletes valid, unexpired retry events.
   */
  pruneExpiredRetries(nowMs = Date.now()): number {
    let prunedExpiredCount = 0;
    let changed = false;
    const kept: PendingTaskRetry[] = [];
    const enabled = this.state.settings.enabled;
    const activatedMs = this.state.settings.activatedAt
      ? Date.parse(this.state.settings.activatedAt)
      : NaN;

    for (const existing of this.state.retryQueue) {
      if (this.state.processedEventIds.includes(existing.event.eventId)) {
        changed = true;
        continue;
      }
      const occurredMs = Date.parse(existing.event.occurredAtIso);
      if (
        Number.isFinite(occurredMs) &&
        nowMs - occurredMs > RETRY_EVENT_MAX_AGE_MS
      ) {
        this.recordProcessedEventIdNoSave(existing.event.eventId);
        prunedExpiredCount += 1;
        this.state.prunedExpiredRetryCount += 1;
        changed = true;
        continue;
      }
      if (!enabled) {
        changed = true;
        continue;
      }
      if (
        Number.isFinite(activatedMs) &&
        Number.isFinite(occurredMs) &&
        occurredMs < activatedMs
      ) {
        changed = true;
        continue;
      }
      kept.push(existing);
    }

    if (changed) {
      this.state.retryQueue = kept;
      this.saveToDisk();
    }
    return prunedExpiredCount;
  }

  isRetryQueueFull(nowMs = Date.now()): boolean {
    this.pruneExpiredRetries(nowMs);
    return this.state.retryQueue.length >= this.maxRetryQueueItems;
  }

  /**
   * Updates an existing retry item in place, or enqueues a new one if capacity remains
   * after pruning truly expired (>24h) items.
   *
   * Refuses to write back retries when master toggle is OFF (or before activation cutoff
   * when `enforceActivationCutoff` is set), preventing in-flight requests from re-queuing
   * stale retries after Admin disables or re-enables notifications.
   *
   * NEVER evicts a valid retry item when full — instead signals `queueFull: true`
   * so the processor applies backpressure, pauses ingesting new events, and holds checkpoint.
   */
  upsertRetry(
    item: PendingTaskRetry,
    nowMs = Date.now(),
    options?: UpsertRetryOptions
  ): UpsertRetryResult {
    const occurredMs = Date.parse(item.event.occurredAtIso);
    const activatedMs = this.state.settings.activatedAt
      ? Date.parse(this.state.settings.activatedAt)
      : NaN;
    const beforeActivationCutoff =
      Boolean(options?.enforceActivationCutoff) &&
      Number.isFinite(activatedMs) &&
      Number.isFinite(occurredMs) &&
      occurredMs < activatedMs;

    if (!this.state.settings.enabled || beforeActivationCutoff) {
      this.removeRetry(item.event.eventId);
      return {
        queued: false,
        queueFull: false,
        prunedExpiredCount: 0,
        discarded: true,
      };
    }

    const existingIdx = this.state.retryQueue.findIndex(
      (existing) => existing.event.eventId === item.event.eventId
    );
    if (existingIdx >= 0) {
      this.state.retryQueue[existingIdx] = item;
      this.saveToDisk();
      return { queued: true, queueFull: false, prunedExpiredCount: 0 };
    }

    const prunedExpiredCount = this.pruneExpiredRetries(nowMs);

    if (this.state.retryQueue.length >= this.maxRetryQueueItems) {
      this.state.lastRetryOverflowAtIso = new Date(nowMs).toISOString();
      this.saveToDisk();
      return {
        queued: false,
        queueFull: true,
        prunedExpiredCount,
      };
    }

    this.state.retryQueue.push(item);
    this.saveToDisk();
    return {
      queued: true,
      queueFull: false,
      prunedExpiredCount,
    };
  }

  removeRetry(eventId: string): void {
    const before = this.state.retryQueue.length;
    this.state.retryQueue = this.state.retryQueue.filter(
      (item) => item.event.eventId !== eventId
    );
    if (this.state.retryQueue.length !== before) {
      this.saveToDisk();
    }
  }

  private loadFromDisk(): TaskNotifierPersistedState {
    if (!this.filePath) {
      return createInitialState();
    }
    try {
      if (!fs.existsSync(this.filePath)) {
        return createInitialState();
      }
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Record<
        string,
        unknown
      >;
      this.persisted = true;
      const checkpointIso =
        typeof raw.checkpointIso === 'string' &&
        Number.isFinite(Date.parse(raw.checkpointIso))
          ? new Date(raw.checkpointIso).toISOString()
          : null;
      const processedEventIds = Array.isArray(raw.processedEventIds)
        ? raw.processedEventIds
            .filter((v): v is string => typeof v === 'string' && v.length > 0)
            .slice(-this.maxProcessedEventIds)
        : [];
      const retryQueue = Array.isArray(raw.retryQueue)
        ? (raw.retryQueue as PendingTaskRetry[]).filter(
            (item) =>
              item &&
              typeof item === 'object' &&
              item.event &&
              typeof item.event.eventId === 'string' &&
              typeof item.attempts === 'number' &&
              typeof item.nextAttemptAtIso === 'string'
          )
        : [];
      const prunedExpiredRetryCount =
        typeof raw.prunedExpiredRetryCount === 'number' &&
        Number.isFinite(raw.prunedExpiredRetryCount) &&
        raw.prunedExpiredRetryCount >= 0
          ? Math.floor(raw.prunedExpiredRetryCount)
          : 0;
      const lastRetryOverflowAtIso =
        typeof raw.lastRetryOverflowAtIso === 'string' &&
        Number.isFinite(Date.parse(raw.lastRetryOverflowAtIso))
          ? new Date(raw.lastRetryOverflowAtIso).toISOString()
          : null;

      const settings = sanitizeTaskNotificationSettings(raw.settings);
      const activatedMs = settings.activatedAt ? Date.parse(settings.activatedAt) : NaN;
      const effectiveRetryQueue = settings.enabled
        ? retryQueue.filter((item) => {
            if (!Number.isFinite(activatedMs)) return true;
            const occurredMs = Date.parse(item.event.occurredAtIso);
            return !Number.isFinite(occurredMs) || occurredMs >= activatedMs;
          })
        : [];

      return {
        schemaVersion: 2,
        settings,
        checkpointIso,
        processedEventIds,
        retryQueue: effectiveRetryQueue,
        prunedExpiredRetryCount,
        lastRetryOverflowAtIso,
      };
    } catch {
      return createInitialState();
    }
  }

  private saveToDisk(): void {
    if (!this.filePath) return;
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      }
      const tmpPath = `${this.filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.state, null, 2), {
        encoding: 'utf8',
        mode: 0o600,
      });
      fs.renameSync(tmpPath, this.filePath);
      this.persisted = true;
    } catch {
      // Non-fatal: keep running in memory so Express is never affected by disk permission issues.
      this.persisted = false;
    }
  }
}
