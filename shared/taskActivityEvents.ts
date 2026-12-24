/**
 * Shared Task Activity Event Classification & Notification Payload Builder (Phase 3B — KISS/YAGNI)
 *
 * Pure TypeScript, zero external dependencies. Shared by:
 * - Frontend (`src/services/firestoreService.ts`) to prevent no-op writes and emit
 *   clean, structured, PII-free Vietnamese Activity Log summaries (100% compatible with
 *   existing `firestore.rules` without adding new fields or collections).
 * - Express background processor (`server/taskNotifications/`) to turn Activity Logs +
 *   authoritative Task/MemberDirectory docs into consolidated structured payloads.
 * - Cloudflare Worker (`workers/tbhgn-notifier/`) for shared payload contract & formatting.
 */

import type {
  ActivityLog,
  TaskItem,
  TaskStatus,
} from '../src/types/project.js';

export type ActivityAction = ActivityLog['action'];

export type TaskNotificationEventKind =
  | 'created'
  | 'updated'
  | 'completed'
  | 'reopened'
  | 'commented'
  | 'archived'
  | 'restored';

export type TaskNotificationMode = 'off' | 'optional' | 'auto';

export interface TaskNotificationEventModes {
  create: TaskNotificationMode;
  statusChange: TaskNotificationMode;
  complete: TaskNotificationMode;
  reopen: TaskNotificationMode;
  assignee: TaskNotificationMode;
  dueDate: TaskNotificationMode;
  comment: TaskNotificationMode;
  archiveRestore: TaskNotificationMode;
  minorUpdate: TaskNotificationMode;
}

export type TaskNotificationEventKey = keyof TaskNotificationEventModes;

export const TASK_NOTIFICATION_EVENT_MODE_KEYS: readonly TaskNotificationEventKey[] = [
  'create',
  'statusChange',
  'complete',
  'reopen',
  'assignee',
  'dueDate',
  'comment',
  'archiveRestore',
  'minorUpdate',
] as const;

export const DEFAULT_TASK_NOTIFICATION_EVENT_MODES: Readonly<TaskNotificationEventModes> = {
  create: 'optional',
  statusChange: 'optional',
  complete: 'optional',
  reopen: 'optional',
  assignee: 'optional',
  dueDate: 'optional',
  comment: 'off',
  archiveRestore: 'off',
  minorUpdate: 'off',
};

export interface TaskNotificationChanges {
  statusFrom?: string | null;
  statusTo?: string | null;
  dueDateFrom?: string | null;
  dueDateTo?: string | null;
  assigneesText?: string | null;
  assigneesChanged?: boolean;
  completed?: boolean;
  reopened?: boolean;
  summaryNote?: string | null;
}

export interface TaskNotificationEventPayload {
  eventId: string;
  eventKind: TaskNotificationEventKind;
  taskId: string;
  displayCode: string;
  taskTitle: string;
  actorName: string;
  occurredAtIso: string;
  changes: TaskNotificationChanges;
}

export interface TaskNotificationSettings {
  /** Master kill-switch (default false). */
  enabled: boolean;
  activatedAt: string | null;
  eventModes: TaskNotificationEventModes;
  updatedAt: string | null;
  updatedBy: string | null;
}

export const DEFAULT_TASK_NOTIFICATION_SETTINGS: Readonly<TaskNotificationSettings> = {
  enabled: false,
  activatedAt: null,
  eventModes: { ...DEFAULT_TASK_NOTIFICATION_EVENT_MODES },
  updatedAt: null,
  updatedBy: null,
};

export function isValidTaskNotificationMode(
  value: unknown
): value is TaskNotificationMode {
  return value === 'off' || value === 'optional' || value === 'auto';
}

export function shouldSendForMode(
  mode: TaskNotificationMode,
  userOptedIn: boolean
): boolean {
  if (mode === 'off') return false;
  if (mode === 'auto') return true;
  return userOptedIn;
}

export function hasAnyOptionalEditEvent(
  eventModes: TaskNotificationEventModes
): boolean {
  return (
    eventModes.statusChange === 'optional' ||
    eventModes.complete === 'optional' ||
    eventModes.reopen === 'optional' ||
    eventModes.assignee === 'optional' ||
    eventModes.dueDate === 'optional' ||
    eventModes.minorUpdate === 'optional'
  );
}

/**
 * Activity log ID prefixes produced by sandbox seed, official import, UID migration,
 * and Admin bulk task assignment.
 * These are technical / bulk operations and MUST NEVER trigger per-task Telegram notifications.
 */
export const EXCLUDED_ACTIVITY_LOG_PREFIXES = [
  'init_log_',
  'import_b2_',
  'log_xfer_',
  'log_assign_',
] as const;

const SUMMARY_SEPARATOR = ' · ';
const ISO_DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

export function formatDueDateVN(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return 'Chưa đặt';
  const m = ISO_DATE_ONLY_REGEX.exec(trimmed);
  if (m) {
    return `${m[3]}/${m[2]}/${m[1]}`;
  }
  return trimmed.slice(0, 20);
}

function normalizeOptionalText(value: string | null | undefined): string {
  return (value ?? '').trim();
}

function areStringArraysEqual(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined
): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function areLinksEqual(
  a: TaskItem['referenceLinks'] | undefined,
  b: TaskItem['referenceLinks'] | undefined
): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (
      left[i].id !== right[i].id ||
      left[i].label !== right[i].label ||
      (left[i].url ?? null) !== (right[i].url ?? null) ||
      left[i].type !== right[i].type
    ) {
      return false;
    }
  }
  return true;
}

function sanitizeDisplayLabel(raw: string | null | undefined, maxLen = 120): string {
  return (raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function stripEmailsFromText(input: string): string {
  return input
    .replace(/\s*\([^)]*@[^)]*\)/g, '')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface TaskUpdateDiffResult {
  hasAnyChange: boolean;
  action: ActivityAction;
  summary: string;
  statusChanged: boolean;
  completed: boolean;
  reopened: boolean;
  dueDateChanged: boolean;
  assigneesChanged: boolean;
}

/**
 * Evaluates a task update patch against the existing Firestore task document.
 * - Detects true no-op updates (`hasAnyChange === false`) so no unnecessary version bump
 *   or activity log is written.
 * - Produces a single consolidated, human-readable, PII-free Vietnamese summary (<= 500 chars)
 *   containing explicit status, completion/reopen, due-date, and assignee transitions.
 */
export function computeTaskUpdateDiff(
  existing: TaskItem,
  patch: Partial<TaskItem>,
  isManager: boolean
): TaskUpdateDiffResult {
  let hasAnyChange = false;

  const nextStatus: TaskStatus | null =
    patch.status !== undefined ? patch.status : existing.status;
  const statusChanged = patch.status !== undefined && nextStatus !== existing.status;
  const completed = statusChanged && nextStatus === 'Hoàn thành';
  const reopened =
    statusChanged && existing.status === 'Hoàn thành' && nextStatus !== 'Hoàn thành';

  const nextDueDate =
    isManager && patch.dueDate !== undefined ? patch.dueDate : existing.dueDate;
  const dueDateChanged =
    isManager &&
    patch.dueDate !== undefined &&
    normalizeOptionalText(nextDueDate) !== normalizeOptionalText(existing.dueDate);

  const nextAssigneeUids =
    isManager && patch.assigneeUids !== undefined
      ? patch.assigneeUids
      : existing.assigneeUids;
  const nextAssignees =
    isManager && patch.assignees !== undefined ? patch.assignees : existing.assignees;

  const assigneeUidsChanged =
    isManager &&
    patch.assigneeUids !== undefined &&
    !areStringArraysEqual(existing.assigneeUids, nextAssigneeUids);
  const assigneesLabelsChanged =
    isManager &&
    patch.assignees !== undefined &&
    !areStringArraysEqual(existing.assignees, nextAssignees);
  const assigneesChanged = assigneeUidsChanged || assigneesLabelsChanged;

  const titleChanged =
    isManager && patch.title !== undefined && patch.title !== existing.title;
  const categoryChanged =
    isManager &&
    ((patch.categoryId !== undefined &&
      (patch.categoryId ?? null) !== (existing.categoryId ?? null)) ||
      (patch.category !== undefined &&
        (patch.category ?? null) !== (existing.category ?? null)));
  const displayCodeChanged =
    isManager &&
    patch.displayCode !== undefined &&
    patch.displayCode !== existing.displayCode;
  const parentChanged =
    isManager &&
    patch.parentId !== undefined &&
    (patch.parentId ?? null) !== (existing.parentId ?? null);
  const sortOrderChanged =
    isManager && patch.sortOrder !== undefined && patch.sortOrder !== existing.sortOrder;
  const approversChanged =
    isManager &&
    patch.approverUids !== undefined &&
    !areStringArraysEqual(existing.approverUids, patch.approverUids);
  const reviewFlagsChanged =
    isManager &&
    patch.reviewFlags !== undefined &&
    !areStringArraysEqual(existing.reviewFlags, patch.reviewFlags);

  const nextStepChanged =
    patch.nextStep !== undefined &&
    normalizeOptionalText(patch.nextStep) !== normalizeOptionalText(existing.nextStep);
  const notesChanged =
    patch.notes !== undefined &&
    normalizeOptionalText(patch.notes) !== normalizeOptionalText(existing.notes);
  const refLinksChanged =
    patch.referenceLinks !== undefined &&
    !areLinksEqual(existing.referenceLinks, patch.referenceLinks);
  const resLinksChanged =
    patch.resultLinks !== undefined &&
    !areLinksEqual(existing.resultLinks, patch.resultLinks);

  hasAnyChange =
    statusChanged ||
    dueDateChanged ||
    assigneesChanged ||
    titleChanged ||
    categoryChanged ||
    displayCodeChanged ||
    parentChanged ||
    sortOrderChanged ||
    approversChanged ||
    reviewFlagsChanged ||
    nextStepChanged ||
    notesChanged ||
    refLinksChanged ||
    resLinksChanged;

  const parts: string[] = [];

  if (completed) {
    parts.push(
      `Hoàn thành công việc (${existing.status ?? 'Chưa thiết lập'} → Hoàn thành)`
    );
  } else if (reopened) {
    parts.push(
      `Mở lại công việc (Hoàn thành → ${nextStatus ?? 'Chưa thiết lập'})`
    );
  } else if (statusChanged) {
    parts.push(
      `Trạng thái: ${existing.status ?? 'Chưa thiết lập'} → ${
        nextStatus ?? 'Chưa thiết lập'
      }`
    );
  }

  if (dueDateChanged) {
    parts.push(
      `Hạn hoàn thành: ${formatDueDateVN(existing.dueDate)} → ${formatDueDateVN(
        nextDueDate
      )}`
    );
  }

  if (assigneesChanged) {
    const cleanNames = (nextAssignees ?? [])
      .map((name) => stripEmailsFromText(sanitizeDisplayLabel(name, 60)))
      .filter(Boolean);
    if (cleanNames.length > 0) {
      parts.push(`Người phụ trách: ${cleanNames.join(', ')}`);
    } else if ((nextAssigneeUids ?? []).length > 0) {
      parts.push(`Người phụ trách: Đã cập nhật (${nextAssigneeUids.length} thành viên)`);
    } else {
      parts.push('Người phụ trách: Chưa phân công');
    }
  }

  if (titleChanged) {
    parts.push('Đổi tên công việc');
  }
  if (categoryChanged) {
    parts.push('Cập nhật hạng mục');
  }
  if (nextStepChanged) {
    parts.push('Cập nhật bước tiếp theo');
  }
  if (notesChanged || refLinksChanged || resLinksChanged) {
    parts.push('Cập nhật ghi chú/tài liệu');
  }

  const action: ActivityAction = completed
    ? 'approve'
    : statusChanged
      ? 'status_change'
      : 'update';

  const summary = (
    parts.length > 0 ? parts.join(SUMMARY_SEPARATOR) : 'Cập nhật thông tin công việc'
  ).slice(0, 500);

  return {
    hasAnyChange,
    action,
    summary,
    statusChanged,
    completed,
    reopened,
    dueDateChanged,
    assigneesChanged,
  };
}

/**
 * Checks whether a task + activity log pair represents test/seed/import/migration activity
 * that must NEVER emit a Telegram notification.
 */
export function isExcludedTechnicalActivity(
  task: Pick<TaskItem, 'isTestRecord'>,
  logId: string
): boolean {
  if (task.isTestRecord) return true;
  const trimmed = (logId ?? '').trim();
  for (const prefix of EXCLUDED_ACTIVITY_LOG_PREFIXES) {
    if (trimmed.startsWith(prefix)) {
      return true;
    }
  }
  return false;
}

const OPT_IN_TELEGRAM_LOG_ID_REGEX = /^(?:log_v\d+|cmt)_tg(?:_|$)/;

/**
 * Returns true strictly when the user explicitly opted into Telegram notification
 * via the unchecked-by-default UI checkbox (encoded inside the Firestore-valid logId
 * without changing `firestore.rules` or polluting human-readable activity summaries).
 */
export function isUserOptedInTelegramLogId(logId: string): boolean {
  const trimmed = (logId ?? '').trim();
  if (!trimmed) return false;
  for (const prefix of EXCLUDED_ACTIVITY_LOG_PREFIXES) {
    if (trimmed.startsWith(prefix)) return false;
  }
  return OPT_IN_TELEGRAM_LOG_ID_REGEX.test(trimmed);
}

export function buildVersionedActivityLogId(
  version: number,
  suffix: string,
  options?: { notifyTelegram?: boolean; tag?: 'arch' | 'rest' }
): string {
  const safeVersion = Math.max(1, Math.floor(version));
  const safeSuffix = suffix.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || '0';
  const tgPart = options?.notifyTelegram ? '_tg' : '';
  const tagPart = options?.tag ? `_${options.tag}` : '';
  return `log_v${safeVersion}${tgPart}${tagPart}_${safeSuffix}`.slice(0, 128);
}

export function buildCommentActivityLogId(
  suffix: string,
  notifyTelegram = false
): string {
  const safeSuffix = suffix.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80) || '0';
  return `${notifyTelegram ? 'cmt_tg_' : 'cmt_'}${safeSuffix}`.slice(0, 128);
}

/**
 * Resolves clean display names for a task's current assignees from server-read member directory
 * (falling back to sanitized `task.assignees` strings, never emitting emails).
 */
export function resolveCleanAssigneesText(
  task: Pick<TaskItem, 'assignees' | 'assigneeUids'>,
  memberNamesByUid: ReadonlyMap<string, string>
): string | null {
  const resolved: string[] = [];
  const seen = new Set<string>();

  for (const uid of task.assigneeUids ?? []) {
    const name = stripEmailsFromText(
      sanitizeDisplayLabel(memberNamesByUid.get(uid), 80)
    );
    if (name && !seen.has(name.toLowerCase())) {
      seen.add(name.toLowerCase());
      resolved.push(name);
    }
  }

  if (resolved.length === 0) {
    for (const raw of task.assignees ?? []) {
      const name = stripEmailsFromText(sanitizeDisplayLabel(raw, 80));
      if (name && !seen.has(name.toLowerCase())) {
        seen.add(name.toLowerCase());
        resolved.push(name);
      }
    }
  }

  return resolved.length > 0 ? resolved.join(', ') : null;
}

/**
 * Builds a stable, deterministic Event ID for Telegram deduplication inside Cloudflare DO.
 * Never collides with `evt_lunar_*`.
 */
export function buildTaskNotificationEventId(
  taskId: string,
  logId: string,
  action: ActivityAction
): string {
  const prefix = action === 'comment' ? 'evt_comment' : 'evt_task';
  const safeTask = taskId.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 50);
  const safeLog = logId.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 55);
  return `${prefix}_${safeTask}_${safeLog}`.slice(0, 120);
}

interface ParsedSummaryChanges {
  statusFrom: string | null;
  statusTo: string | null;
  completed: boolean;
  reopened: boolean;
  dueDateFrom: string | null;
  dueDateTo: string | null;
  assigneesChanged: boolean;
  assigneesText: string | null;
}

function parseSummarySegments(summary: string): ParsedSummaryChanges {
  const result: ParsedSummaryChanges = {
    statusFrom: null,
    statusTo: null,
    completed: false,
    reopened: false,
    dueDateFrom: null,
    dueDateTo: null,
    assigneesChanged: false,
    assigneesText: null,
  };

  const segments = summary
    .split(/\s*·\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const seg of segments) {
    const completeMatch = /^Hoàn thành công việc\s*\((.+?)\s*(?:→|->)\s*(.+?)\)$/i.exec(
      seg
    );
    if (completeMatch) {
      result.completed = true;
      result.statusFrom = sanitizeDisplayLabel(completeMatch[1], 40);
      result.statusTo = sanitizeDisplayLabel(completeMatch[2], 40);
      continue;
    }

    const reopenMatch = /^Mở lại công việc\s*\((.+?)\s*(?:→|->)\s*(.+?)\)$/i.exec(seg);
    if (reopenMatch) {
      result.reopened = true;
      result.statusFrom = sanitizeDisplayLabel(reopenMatch[1], 40);
      result.statusTo = sanitizeDisplayLabel(reopenMatch[2], 40);
      continue;
    }

    const statusMatch = /^Trạng thái:\s*(.+?)\s*(?:→|->)\s*(.+?)$/i.exec(seg);
    if (statusMatch) {
      result.statusFrom = sanitizeDisplayLabel(statusMatch[1], 40);
      result.statusTo = sanitizeDisplayLabel(statusMatch[2], 40);
      if (result.statusTo === 'Hoàn thành' && result.statusFrom !== 'Hoàn thành') {
        result.completed = true;
      } else if (
        result.statusFrom === 'Hoàn thành' &&
        result.statusTo !== 'Hoàn thành'
      ) {
        result.reopened = true;
      }
      continue;
    }

    const dueMatch = /^Hạn hoàn thành:\s*(.+?)\s*(?:→|->)\s*(.+?)$/i.exec(seg);
    if (dueMatch) {
      result.dueDateFrom = sanitizeDisplayLabel(dueMatch[1], 30);
      result.dueDateTo = sanitizeDisplayLabel(dueMatch[2], 30);
      continue;
    }

    const assigneeMatch = /^Người phụ trách:\s*(.+)$/i.exec(seg);
    if (assigneeMatch) {
      result.assigneesChanged = true;
      result.assigneesText = stripEmailsFromText(
        sanitizeDisplayLabel(assigneeMatch[1], 120)
      );
      continue;
    }

    // Backward-compatible detection for legacy admin assign / UID link logs
    if (
      /^Xác nhận giao việc cho\s+/i.test(seg) ||
      /^Đổi liên kết tài khoản UID/i.test(seg) ||
      /^Thu hồi \d+ UID/i.test(seg) ||
      /^Xác nhận liên kết \d+ UID/i.test(seg)
    ) {
      result.assigneesChanged = true;
    }
  }

  return result;
}

export interface BuildTaskNotificationInput {
  task: TaskItem;
  log: ActivityLog;
  memberNamesByUid: ReadonlyMap<string, string>;
  settings: TaskNotificationSettings;
}

/**
 * Converts a Firestore `(task, activityLog)` pair into a single consolidated
 * `TaskNotificationEventPayload`, or returns `null` when the event is excluded,
 * before activation cutoff, minor/non-notifiable, or disabled in admin settings.
 */
export function buildTaskNotificationFromActivityLog(
  input: BuildTaskNotificationInput
): TaskNotificationEventPayload | null {
  const { task, log, memberNamesByUid, settings } = input;

  if (!settings.enabled) return null;
  if (isExcludedTechnicalActivity(task, log.id)) return null;

  const eventModes: TaskNotificationEventModes = {
    ...DEFAULT_TASK_NOTIFICATION_EVENT_MODES,
    ...(settings.eventModes ?? {}),
  };
  const userOptedIn = isUserOptedInTelegramLogId(log.id);

  const occurredAtMs = log.createdAt ? Date.parse(log.createdAt) : NaN;
  if (!Number.isFinite(occurredAtMs)) return null;

  if (settings.activatedAt) {
    const activatedMs = Date.parse(settings.activatedAt);
    if (Number.isFinite(activatedMs) && occurredAtMs < activatedMs) {
      return null;
    }
  }

  const resolvedActor =
    stripEmailsFromText(
      sanitizeDisplayLabel(memberNamesByUid.get(log.actorUid), 80)
    ) ||
    stripEmailsFromText(sanitizeDisplayLabel(log.actorName, 80)) ||
    'Thành viên';

  const displayCode = sanitizeDisplayLabel(task.displayCode, 24);
  const taskTitle = sanitizeDisplayLabel(task.title, 180) || 'Công việc không tiêu đề';
  const eventId = buildTaskNotificationEventId(task.id, log.id, log.action);
  const occurredAtIso = new Date(occurredAtMs).toISOString();

  // 1. New task created
  if (log.action === 'create') {
    if (!shouldSendForMode(eventModes.create, userOptedIn)) return null;
    const assigneesText = resolveCleanAssigneesText(task, memberNamesByUid);
    return {
      eventId,
      eventKind: 'created',
      taskId: task.id,
      displayCode,
      taskTitle,
      actorName: resolvedActor,
      occurredAtIso,
      changes: {
        statusTo: task.status ?? null,
        dueDateTo: task.dueDate ? formatDueDateVN(task.dueDate) : null,
        assigneesText,
      },
    };
  }

  // 2. Comment added (OFF by default — never includes raw comment content)
  if (log.action === 'comment') {
    if (!shouldSendForMode(eventModes.comment, userOptedIn)) return null;
    return {
      eventId,
      eventKind: 'commented',
      taskId: task.id,
      displayCode,
      taskTitle,
      actorName: resolvedActor,
      occurredAtIso,
      changes: {},
    };
  }

  // 3. Archive / Restore (OFF by default)
  if (log.action === 'archive' || log.action === 'restore') {
    if (!shouldSendForMode(eventModes.archiveRestore, userOptedIn)) return null;
    return {
      eventId,
      eventKind: log.action === 'archive' ? 'archived' : 'restored',
      taskId: task.id,
      displayCode,
      taskTitle,
      actorName: resolvedActor,
      occurredAtIso,
      changes: {},
    };
  }

  // 4. Task updates (status, completion, reopen, assignee, due date, minor edit) — consolidated into ONE message
  const parsed = parseSummarySegments(log.summary ?? '');

  // Fallback for legacy 'approve' logs without explicit parenthetical diff
  if (log.action === 'approve' && !parsed.completed && !parsed.statusTo) {
    parsed.completed = true;
    parsed.statusTo = 'Hoàn thành';
  }

  const changes: TaskNotificationChanges = {};
  let hasNotifiableChange = false;

  const hasStatusSignal =
    parsed.completed ||
    parsed.reopened ||
    Boolean(parsed.statusFrom && parsed.statusTo && parsed.statusFrom !== parsed.statusTo);

  const hasDueDateSignal =
    parsed.dueDateFrom !== null &&
    parsed.dueDateTo !== null &&
    parsed.dueDateFrom !== parsed.dueDateTo;

  const statusMode: TaskNotificationMode = parsed.completed
    ? eventModes.complete
    : parsed.reopened
      ? eventModes.reopen
      : eventModes.statusChange;

  if (hasStatusSignal && shouldSendForMode(statusMode, userOptedIn)) {
    changes.statusFrom = parsed.statusFrom;
    changes.statusTo = parsed.statusTo;
    if (parsed.completed) changes.completed = true;
    if (parsed.reopened) changes.reopened = true;
    hasNotifiableChange = true;
  }

  if (parsed.assigneesChanged && shouldSendForMode(eventModes.assignee, userOptedIn)) {
    changes.assigneesChanged = true;
    changes.assigneesText =
      resolveCleanAssigneesText(task, memberNamesByUid) ??
      parsed.assigneesText ??
      'Chưa phân công';
    hasNotifiableChange = true;
  }

  if (hasDueDateSignal && shouldSendForMode(eventModes.dueDate, userOptedIn)) {
    changes.dueDateFrom = parsed.dueDateFrom;
    changes.dueDateTo = parsed.dueDateTo;
    hasNotifiableChange = true;
  }

  // Minor updates (notes / nextStep / links / title only — no major status/assignee/dueDate change):
  // Default is OFF; only included when Admin explicitly sets minorUpdate to OPTIONAL (with opt-in) or AUTO.
  const isPureMinorUpdate =
    !hasStatusSignal && !parsed.assigneesChanged && !hasDueDateSignal;

  if (
    !hasNotifiableChange &&
    isPureMinorUpdate &&
    shouldSendForMode(eventModes.minorUpdate, userOptedIn)
  ) {
    const cleanNote = stripEmailsFromText(sanitizeDisplayLabel(log.summary, 180));
    if (cleanNote) {
      changes.summaryNote = cleanNote;
      hasNotifiableChange = true;
    }
  }

  if (!hasNotifiableChange) {
    return null;
  }

  const eventKind: TaskNotificationEventKind = changes.completed
    ? 'completed'
    : changes.reopened
      ? 'reopened'
      : 'updated';

  return {
    eventId,
    eventKind,
    taskId: task.id,
    displayCode,
    taskTitle,
    actorName: resolvedActor,
    occurredAtIso,
    changes,
  };
}
