import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_TASK_NOTIFICATION_SETTINGS,
  resolveEffectiveNotificationMode,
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
  schemaVersion: 1;
  settings: TaskNotificationSettings;
  checkpointIso: string | null;
  processedEventIds: string[];
  retryQueue: PendingTaskRetry[];
  droppedRetryCount: number;
  lastRetryOverflowAtIso: string | null;
}

export interface TaskNotifierStateStoreOptions {
  maxProcessedEventIds?: number;
  maxRetryQueueItems?: number;
}

export interface UpsertRetryResult {
  queued: boolean;
  evictedEventId: string | null;
  prunedExpiredCount: number;
}

export interface RetryOverflowStats {
  droppedRetryCount: number;
  lastRetryOverflowAtIso: string | null;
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

function parseMode(rawMode: unknown, fallbackEnabled: boolean): TaskNotificationMode {
  if (rawMode === 'off' || rawMode === 'optional' || rawMode === 'auto') {
    return rawMode;
  }
  return fallbackEnabled ? 'auto' : 'off';
}

function sanitizeSettings(raw: unknown): TaskNotificationSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_TASK_NOTIFICATION_SETTINGS };
  }
  const obj = raw as Record<string, unknown>;
  const mode = parseMode(obj.mode, obj.enabled === true);
  return {
    mode,
    enabled: mode !== 'off',
    activatedAt:
      typeof obj.activatedAt === 'string' && Number.isFinite(Date.parse(obj.activatedAt))
        ? new Date(obj.activatedAt).toISOString()
        : null,
    notifyCreate:
      typeof obj.notifyCreate === 'boolean'
        ? obj.notifyCreate
        : DEFAULT_TASK_NOTIFICATION_SETTINGS.notifyCreate,
    notifyStatusAndComplete:
      typeof obj.notifyStatusAndComplete === 'boolean'
        ? obj.notifyStatusAndComplete
        : DEFAULT_TASK_NOTIFICATION_SETTINGS.notifyStatusAndComplete,
    notifyAssignee:
      typeof obj.notifyAssignee === 'boolean'
        ? obj.notifyAssignee
        : DEFAULT_TASK_NOTIFICATION_SETTINGS.notifyAssignee,
    notifyDueDate:
      typeof obj.notifyDueDate === 'boolean'
        ? obj.notifyDueDate
        : DEFAULT_TASK_NOTIFICATION_SETTINGS.notifyDueDate,
    notifyComment:
      typeof obj.notifyComment === 'boolean'
        ? obj.notifyComment
        : DEFAULT_TASK_NOTIFICATION_SETTINGS.notifyComment,
    notifyArchiveRestore:
      typeof obj.notifyArchiveRestore === 'boolean'
        ? obj.notifyArchiveRestore
        : DEFAULT_TASK_NOTIFICATION_SETTINGS.notifyArchiveRestore,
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
    schemaVersion: 1,
    settings: { ...DEFAULT_TASK_NOTIFICATION_SETTINGS },
    checkpointIso: null,
    processedEventIds: [],
    retryQueue: [],
    droppedRetryCount: 0,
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
    return { ...this.state.settings };
  }

  getCheckpointIso(): string | null {
    return this.state.checkpointIso;
  }

  hasProcessedEvent(eventId: string): boolean {
    return this.state.processedEventIds.includes(eventId);
  }

  getOverflowStats(): RetryOverflowStats {
    return {
      droppedRetryCount: this.state.droppedRetryCount,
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
    patch: Partial<
      Pick<
        TaskNotificationSettings,
        | 'mode'
        | 'enabled'
        | 'notifyCreate'
        | 'notifyStatusAndComplete'
        | 'notifyAssignee'
        | 'notifyDueDate'
        | 'notifyComment'
        | 'notifyArchiveRestore'
      >
    >,
    actorUid: string,
    nowIso: string
  ): TaskNotificationSettings {
    const prev = this.state.settings;
    const prevMode = resolveEffectiveNotificationMode(prev);

    let nextMode: TaskNotificationMode = prevMode;
    if (patch.mode === 'off' || patch.mode === 'optional' || patch.mode === 'auto') {
      nextMode = patch.mode;
    } else if (typeof patch.enabled === 'boolean') {
      nextMode = patch.enabled ? (prevMode === 'off' ? 'auto' : prevMode) : 'off';
    }

    const nextEnabled = nextMode !== 'off';

    // When transitioning from OFF to OPTIONAL/AUTO, advance activatedAt & checkpoint
    // to now so historical tasks are never backfilled into Telegram.
    let nextActivatedAt = prev.activatedAt;
    if (prevMode === 'off' && nextMode !== 'off') {
      nextActivatedAt = nowIso;
      if (
        !this.state.checkpointIso ||
        Date.parse(this.state.checkpointIso) < Date.parse(nowIso)
      ) {
        this.state.checkpointIso = nowIso;
      }
    }

    this.state.settings = {
      mode: nextMode,
      enabled: nextEnabled,
      activatedAt: nextActivatedAt,
      notifyCreate:
        typeof patch.notifyCreate === 'boolean'
          ? patch.notifyCreate
          : prev.notifyCreate,
      notifyStatusAndComplete:
        typeof patch.notifyStatusAndComplete === 'boolean'
          ? patch.notifyStatusAndComplete
          : prev.notifyStatusAndComplete,
      notifyAssignee:
        typeof patch.notifyAssignee === 'boolean'
          ? patch.notifyAssignee
          : prev.notifyAssignee,
      notifyDueDate:
        typeof patch.notifyDueDate === 'boolean'
          ? patch.notifyDueDate
          : prev.notifyDueDate,
      notifyComment:
        typeof patch.notifyComment === 'boolean'
          ? patch.notifyComment
          : prev.notifyComment,
      notifyArchiveRestore:
        typeof patch.notifyArchiveRestore === 'boolean'
          ? patch.notifyArchiveRestore
          : prev.notifyArchiveRestore,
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

  upsertRetry(item: PendingTaskRetry, nowMs = Date.now()): UpsertRetryResult {
    const existingIdx = this.state.retryQueue.findIndex(
      (existing) => existing.event.eventId === item.event.eventId
    );
    if (existingIdx >= 0) {
      this.state.retryQueue[existingIdx] = item;
      this.saveToDisk();
      return { queued: true, evictedEventId: null, prunedExpiredCount: 0 };
    }

    let prunedExpiredCount = 0;
    if (this.state.retryQueue.length >= this.maxRetryQueueItems) {
      const kept: PendingTaskRetry[] = [];
      for (const existing of this.state.retryQueue) {
        if (this.state.processedEventIds.includes(existing.event.eventId)) {
          continue;
        }
        const occurredMs = Date.parse(existing.event.occurredAtIso);
        if (
          Number.isFinite(occurredMs) &&
          nowMs - occurredMs > RETRY_EVENT_MAX_AGE_MS
        ) {
          this.recordProcessedEventIdNoSave(existing.event.eventId);
          prunedExpiredCount += 1;
          continue;
        }
        kept.push(existing);
      }
      this.state.retryQueue = kept;
    }

    let evictedEventId: string | null = null;
    if (this.state.retryQueue.length >= this.maxRetryQueueItems) {
      const oldest = this.state.retryQueue.shift();
      if (oldest) {
        evictedEventId = oldest.event.eventId;
        // Mark evicted event as processed so polling will never re-queue it and oscillate.
        this.recordProcessedEventIdNoSave(evictedEventId);
        this.state.droppedRetryCount += 1;
        this.state.lastRetryOverflowAtIso = new Date(nowMs).toISOString();
      }
    }

    this.state.retryQueue.push(item);
    this.saveToDisk();
    return {
      queued: true,
      evictedEventId,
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
        ? (raw.retryQueue as PendingTaskRetry[])
            .filter(
              (item) =>
                item &&
                typeof item === 'object' &&
                item.event &&
                typeof item.event.eventId === 'string' &&
                typeof item.attempts === 'number' &&
                typeof item.nextAttemptAtIso === 'string'
            )
            .slice(-this.maxRetryQueueItems)
        : [];
      const droppedRetryCount =
        typeof raw.droppedRetryCount === 'number' &&
        Number.isFinite(raw.droppedRetryCount) &&
        raw.droppedRetryCount >= 0
          ? Math.floor(raw.droppedRetryCount)
          : 0;
      const lastRetryOverflowAtIso =
        typeof raw.lastRetryOverflowAtIso === 'string' &&
        Number.isFinite(Date.parse(raw.lastRetryOverflowAtIso))
          ? new Date(raw.lastRetryOverflowAtIso).toISOString()
          : null;

      return {
        schemaVersion: 1,
        settings: sanitizeSettings(raw.settings),
        checkpointIso,
        processedEventIds,
        retryQueue,
        droppedRetryCount,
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
