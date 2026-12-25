import type { TaskItem } from '../types/project.js';
import { getVietnamDateIso } from '../../shared/lunarCalendar.js';
import { getTaskDataReviewSummary } from './taskHelpers.js';

export const RECENT_WINDOW_HOURS = 48;
export const RECENT_WINDOW_MS = RECENT_WINDOW_HOURS * 60 * 60 * 1000;
export const DUE_SOON_MAX_DAYS = 3;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export type TaskFreshnessKind = 'new' | 'updated' | null;

export type TaskDeadlineKind = 'overdue' | 'due_soon' | 'later' | 'none';

export interface TaskDeadlineSignal {
  kind: TaskDeadlineKind;
  /** Calendar day difference (dueDate - todayVN). Negative = overdue, 0 = today, positive = future. */
  daysDiff: number | null;
  overdueDays: number;
  label: string | null;
}

export interface TaskSignals {
  isNew: boolean;
  isRecentlyUpdated: boolean;
  freshnessKind: TaskFreshnessKind;
  freshnessLabel: 'Mới' | 'Vừa cập nhật' | null;
  freshnessRelativeTime: string | null;
  deadline: TaskDeadlineSignal;
  isOverdue: boolean;
  isDueSoon: boolean;
  isMissingNextStep: boolean;
  isPendingApproval: boolean;
  hasDataReviewIssue: boolean;
  needsAttention: boolean;
  attentionReasons: string[];
}

export type TaskQuickFilterKey =
  | 'all'
  | 'overdue'
  | 'due_soon'
  | 'new'
  | 'updated'
  | 'attention';

export interface TaskQuickFilterCounts {
  all: number;
  overdue: number;
  due_soon: number;
  new: number;
  updated: number;
  attention: number;
}

export type ChildGroupSignalKind =
  | 'overdue'
  | 'due_soon'
  | 'new'
  | 'pending_approval'
  | 'data_review'
  | 'updated';

export interface ChildGroupSignalItem {
  kind: ChildGroupSignalKind;
  count: number;
  label: string;
}

export interface ChildGroupSignalsSummary {
  overdueCount: number;
  dueSoonCount: number;
  newCount: number;
  updatedCount: number;
  pendingApprovalCount: number;
  dataReviewCount: number;
  attentionCount: number;
  latestActivityMs: number | null;
  latestActivityRelativeTime: string | null;
  signals: ChildGroupSignalItem[];
  visibleSignals: ChildGroupSignalItem[];
  tooltipText: string;
}

export interface FilteredTaskGroup {
  parent: TaskItem;
  children: TaskItem[];
  parentMatches: boolean;
  /** True when parent is displayed strictly to preserve parent-child context for matching children */
  isContextOnlyParent: boolean;
  /** True when a child task's parent is missing/unreadable in the current pool so it is promoted safely */
  isOrphanChildGroup?: boolean;
  autoExpand: boolean;
}

export interface FilteredTaskTreeResult {
  groups: FilteredTaskGroup[];
  /** Number of tasks that genuinely match the active filters (NEVER counts context-only parent headers) */
  matchedTaskCount: number;
  /** Number of rendered child rows across all visible groups */
  visibleChildCount: number;
}

/**
 * Parses an ISO/date-time string into epoch milliseconds.
 * Returns null for empty, non-string, or invalid values.
 */
export function parseValidTimestampMs(
  value: string | null | undefined
): number | null {
  if (!value || typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Strictly parses a YYYY-MM-DD calendar date string to UTC midnight ms,
 * rejecting impossible calendar dates such as 2026-02-30.
 */
export function parseIsoDateToUtcMidnightMs(
  dateStr: string | null | undefined
): number | null {
  if (!dateStr || typeof dateStr !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  if (!Number.isFinite(ms)) return null;
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return ms;
}

/**
 * Computes whole calendar day difference between a task's dueDate (YYYY-MM-DD)
 * and the current Vietnam date (Asia/Ho_Chi_Minh, UTC+7).
 *
 * Returns:
 * - negative integer: overdue by |diff| days
 * - 0: due today (NOT overdue)
 * - positive integer: due in `diff` days
 * - null: missing or invalid dueDate
 */
export function getVietnamDayDiff(
  dueDate: string | null | undefined,
  referenceDate: Date = new Date()
): number | null {
  const dueMs = parseIsoDateToUtcMidnightMs(dueDate);
  if (dueMs === null) return null;
  const todayVnIso = getVietnamDateIso(referenceDate);
  const todayMs = parseIsoDateToUtcMidnightMs(todayVnIso);
  if (todayMs === null) return null;
  return Math.round((dueMs - todayMs) / MS_PER_DAY);
}

/**
 * Formats relative elapsed time in Vietnamese for valid non-future timestamps within 48 hours.
 */
export function formatRelativeRecentTimeVi(
  iso: string | null | undefined,
  referenceDate: Date = new Date()
): string | null {
  const tsMs = parseValidTimestampMs(iso);
  if (tsMs === null) return null;
  const nowMs = referenceDate.getTime();
  if (!Number.isFinite(nowMs)) return null;
  const diffMs = nowMs - tsMs;
  if (diffMs < 0 || diffMs > RECENT_WINDOW_MS) return null;

  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'vừa xong';
  if (mins < 60) return `${mins} phút trước`;
  const hours = Math.floor(diffMs / 3_600_000);
  return `${hours} giờ trước`;
}

/**
 * "Mới": Task has a valid, non-future createdAt within the last 48 hours.
 * Strictly NEVER falls back to updatedAt.
 */
export function isTaskNew(
  task: Pick<TaskItem, 'createdAt'>,
  referenceDate: Date = new Date()
): boolean {
  const createdMs = parseValidTimestampMs(task.createdAt);
  if (createdMs === null) return false;
  const nowMs = referenceDate.getTime();
  if (!Number.isFinite(nowMs)) return false;
  const elapsedMs = nowMs - createdMs;
  return elapsedMs >= 0 && elapsedMs <= RECENT_WINDOW_MS;
}

/**
 * "Vừa cập nhật": Task has a valid, non-future updatedAt within the last 48 hours
 * AND is NOT simultaneously classified as "Mới".
 */
export function isTaskRecentlyUpdated(
  task: Pick<TaskItem, 'createdAt' | 'updatedAt'>,
  referenceDate: Date = new Date()
): boolean {
  if (isTaskNew(task, referenceDate)) return false;
  const updatedMs = parseValidTimestampMs(task.updatedAt);
  if (updatedMs === null) return false;
  const nowMs = referenceDate.getTime();
  if (!Number.isFinite(nowMs)) return false;
  const elapsedMs = nowMs - updatedMs;
  return elapsedMs >= 0 && elapsedMs <= RECENT_WINDOW_MS;
}

/**
 * Evaluates deadline status in Asia/Ho_Chi_Minh (UTC+7):
 * - Completed, archived, or missing/invalid dueDate -> kind: 'none'
 * - dueDate < todayVN -> kind: 'overdue', label: "Quá hạn X ngày"
 * - dueDate == todayVN -> kind: 'due_soon', label: "Đến hạn hôm nay" (NOT overdue)
 * - 1..3 days ahead -> kind: 'due_soon', label: "Còn X ngày"
 * - > 3 days ahead -> kind: 'later'
 */
export function evaluateTaskDeadline(
  task: Pick<TaskItem, 'dueDate' | 'status' | 'archivedAt'>,
  referenceDate: Date = new Date()
): TaskDeadlineSignal {
  if (!task.dueDate || task.status === 'Hoàn thành' || task.archivedAt) {
    return { kind: 'none', daysDiff: null, overdueDays: 0, label: null };
  }

  const diff = getVietnamDayDiff(task.dueDate, referenceDate);
  if (diff === null) {
    return { kind: 'none', daysDiff: null, overdueDays: 0, label: null };
  }

  if (diff < 0) {
    const overdueDays = Math.abs(diff);
    return {
      kind: 'overdue',
      daysDiff: diff,
      overdueDays,
      label: `Quá hạn ${overdueDays} ngày`,
    };
  }

  if (diff === 0) {
    return {
      kind: 'due_soon',
      daysDiff: 0,
      overdueDays: 0,
      label: 'Đến hạn hôm nay',
    };
  }

  if (diff <= DUE_SOON_MAX_DAYS) {
    return {
      kind: 'due_soon',
      daysDiff: diff,
      overdueDays: 0,
      label: `Còn ${diff} ngày`,
    };
  }

  return {
    kind: 'later',
    daysDiff: diff,
    overdueDays: 0,
    label: null,
  };
}

/**
 * "Thiếu bước tiếp theo": Applies strictly to active, non-archived tasks in status "Đang làm"
 * whose nextStep is empty or whitespace-only.
 */
export function isTaskMissingNextStep(
  task: Pick<TaskItem, 'status' | 'nextStep' | 'archivedAt'>
): boolean {
  if (task.archivedAt) return false;
  return task.status === 'Đang làm' && !(task.nextStep ?? '').trim();
}

/**
 * Computes all UI.2+ smart signals for a single task from already-loaded task fields.
 * Pure, deterministic, zero side effects, reusable across TasksView, Recent Updates (UI.3),
 * and My Tasks (UI.4).
 */
export function evaluateTaskSignals(
  task: Pick<
    TaskItem,
    | 'createdAt'
    | 'updatedAt'
    | 'dueDate'
    | 'nextStep'
    | 'status'
    | 'archivedAt'
    | 'reviewFlags'
  >,
  referenceDate: Date = new Date()
): TaskSignals {
  const newFlag = isTaskNew(task, referenceDate);
  const updatedFlag = !newFlag && isTaskRecentlyUpdated(task, referenceDate);
  const freshnessKind: TaskFreshnessKind = newFlag
    ? 'new'
    : updatedFlag
    ? 'updated'
    : null;
  const freshnessLabel = newFlag
    ? 'Mới'
    : updatedFlag
    ? 'Vừa cập nhật'
    : null;
  const freshnessRelativeTime = newFlag
    ? formatRelativeRecentTimeVi(task.createdAt, referenceDate)
    : updatedFlag
    ? formatRelativeRecentTimeVi(task.updatedAt, referenceDate)
    : null;

  const deadline = evaluateTaskDeadline(task, referenceDate);
  const isOverdue = deadline.kind === 'overdue';
  const isDueSoon = deadline.kind === 'due_soon';
  const missingNextStep = isTaskMissingNextStep(task);
  const isPendingApproval = !task.archivedAt && task.status === 'Chờ duyệt';
  const dataReview = getTaskDataReviewSummary(task);
  const hasDataReviewIssue = !task.archivedAt && dataReview.hasAnyIssue;

  const attentionReasons: string[] = [];
  if (isOverdue && deadline.label) attentionReasons.push(deadline.label);
  if (isDueSoon && deadline.label) attentionReasons.push(deadline.label);
  if (missingNextStep) attentionReasons.push('Thiếu bước tiếp theo');
  if (isPendingApproval) attentionReasons.push('Chờ duyệt');
  if (hasDataReviewIssue) {
    if (dataReview.isMissingStatus) attentionReasons.push('Thiếu trạng thái');
    if (dataReview.dataFlags.length > 0) {
      attentionReasons.push('Cần rà soát dữ liệu');
    }
  }

  // Note: "Mới" and "Vừa cập nhật" NEVER automatically imply "Cần chú ý".
  const needsAttention =
    isOverdue ||
    isDueSoon ||
    missingNextStep ||
    isPendingApproval ||
    hasDataReviewIssue;

  return {
    isNew: newFlag,
    isRecentlyUpdated: updatedFlag,
    freshnessKind,
    freshnessLabel,
    freshnessRelativeTime,
    deadline,
    isOverdue,
    isDueSoon,
    isMissingNextStep: missingNextStep,
    isPendingApproval,
    hasDataReviewIssue,
    needsAttention,
    attentionReasons,
  };
}

export function matchesTaskQuickFilter(
  task: TaskItem,
  quickFilter: TaskQuickFilterKey,
  referenceDate: Date = new Date(),
  precomputed?: TaskSignals
): boolean {
  if (quickFilter === 'all') return true;
  const signals = precomputed ?? evaluateTaskSignals(task, referenceDate);
  switch (quickFilter) {
    case 'overdue':
      return signals.isOverdue;
    case 'due_soon':
      return signals.isDueSoon;
    case 'new':
      return signals.isNew;
    case 'updated':
      return signals.isRecentlyUpdated;
    case 'attention':
      return signals.needsAttention;
    default:
      return true;
  }
}

/**
 * Computes deduplicated quick-filter counters over the valid screen task pool
 * BEFORE applying the active quick filter.
 */
export function computeTaskQuickFilterCounts(
  tasks: TaskItem[],
  referenceDate: Date = new Date(),
  signalsById?: Map<string, TaskSignals>
): TaskQuickFilterCounts {
  const seen = new Set<string>();
  const counts: TaskQuickFilterCounts = {
    all: 0,
    overdue: 0,
    due_soon: 0,
    new: 0,
    updated: 0,
    attention: 0,
  };

  for (const task of tasks) {
    if (seen.has(task.id)) continue;
    seen.add(task.id);

    counts.all += 1;
    const signals =
      signalsById?.get(task.id) ?? evaluateTaskSignals(task, referenceDate);

    if (signals.isOverdue) counts.overdue += 1;
    if (signals.isDueSoon) counts.due_soon += 1;
    if (signals.isNew) counts.new += 1;
    if (signals.isRecentlyUpdated) counts.updated += 1;
    if (signals.needsAttention) counts.attention += 1;
  }

  return counts;
}

/**
 * Summarizes real child signals for a collapsed parent row without ever attributing
 * child overdue/attention state to the parent's own business status.
 */
export function summarizeChildGroupSignals(
  children: TaskItem[],
  referenceDate: Date = new Date(),
  signalsById?: Map<string, TaskSignals>
): ChildGroupSignalsSummary {
  let overdueCount = 0;
  let dueSoonCount = 0;
  let newCount = 0;
  let updatedCount = 0;
  let pendingApprovalCount = 0;
  let dataReviewCount = 0;
  let attentionCount = 0;
  let latestActivityMs: number | null = null;
  let latestActivityIso: string | null = null;
  const nowMs = referenceDate.getTime();

  for (const child of children) {
    const sig =
      signalsById?.get(child.id) ?? evaluateTaskSignals(child, referenceDate);
    if (sig.isOverdue) overdueCount += 1;
    if (sig.isDueSoon) dueSoonCount += 1;
    if (sig.isNew) newCount += 1;
    if (sig.isRecentlyUpdated) updatedCount += 1;
    if (sig.isPendingApproval) pendingApprovalCount += 1;
    if (getTaskDataReviewSummary(child).dataFlags.length > 0) {
      dataReviewCount += 1;
    }
    if (sig.needsAttention) attentionCount += 1;

    if (Number.isFinite(nowMs)) {
      const updatedMs = parseValidTimestampMs(child.updatedAt);
      const createdMs = parseValidTimestampMs(child.createdAt);
      let candidateMs: number | null = null;
      let candidateIso: string | null = null;
      if (updatedMs !== null && updatedMs <= nowMs && child.updatedAt) {
        candidateMs = updatedMs;
        candidateIso = child.updatedAt;
      } else if (createdMs !== null && createdMs <= nowMs && child.createdAt) {
        candidateMs = createdMs;
        candidateIso = child.createdAt;
      }
      if (
        candidateMs !== null &&
        candidateIso !== null &&
        (latestActivityMs === null || candidateMs > latestActivityMs)
      ) {
        latestActivityMs = candidateMs;
        latestActivityIso = candidateIso;
      }
    }
  }

  const latestActivityRelativeTime = latestActivityIso
    ? formatRelativeRecentTimeVi(latestActivityIso, referenceDate)
    : null;

  const signals: ChildGroupSignalItem[] = [];
  if (overdueCount > 0) {
    signals.push({
      kind: 'overdue',
      count: overdueCount,
      label: `${overdueCount} con quá hạn`,
    });
  }
  if (dueSoonCount > 0) {
    signals.push({
      kind: 'due_soon',
      count: dueSoonCount,
      label: `${dueSoonCount} con sắp hạn`,
    });
  }
  if (newCount > 0) {
    signals.push({
      kind: 'new',
      count: newCount,
      label: `${newCount} con mới`,
    });
  }
  if (pendingApprovalCount > 0) {
    signals.push({
      kind: 'pending_approval',
      count: pendingApprovalCount,
      label: `${pendingApprovalCount} con chờ duyệt`,
    });
  }
  if (dataReviewCount > 0) {
    signals.push({
      kind: 'data_review',
      count: dataReviewCount,
      label: `${dataReviewCount} con cần rà soát`,
    });
  }
  if (updatedCount > 0) {
    signals.push({
      kind: 'updated',
      count: updatedCount,
      label: `${updatedCount} con vừa cập nhật`,
    });
  }

  return {
    overdueCount,
    dueSoonCount,
    newCount,
    updatedCount,
    pendingApprovalCount,
    dataReviewCount,
    attentionCount,
    latestActivityMs,
    latestActivityRelativeTime,
    signals,
    visibleSignals: signals.slice(0, 2),
    tooltipText: signals.map((s) => s.label).join(' · '),
  };
}

/**
 * Builds the parent-child task tree while preserving parent context when only children match,
 * using actual parentId relationships (never displayCode inference), preserving orphan children
 * whose parent is missing/unreadable, and excluding context-only parent headers from matchedTaskCount.
 */
export function buildFilteredTaskTree(params: {
  parentTasks: TaskItem[];
  childrenByParent: Record<string, TaskItem[]>;
  orphanChildren?: TaskItem[];
  hasActiveFilter: boolean;
  hasChildRestrictingFilter: boolean;
  matchesTask: (task: TaskItem) => boolean;
}): FilteredTaskTreeResult {
  const {
    parentTasks,
    childrenByParent,
    orphanChildren = [],
    hasActiveFilter,
    hasChildRestrictingFilter,
    matchesTask,
  } = params;

  const groups: FilteredTaskGroup[] = [];
  let matchedTaskCount = 0;
  let visibleChildCount = 0;

  for (const parent of parentTasks) {
    const children = childrenByParent[parent.id] || [];

    if (!hasActiveFilter) {
      groups.push({
        parent,
        children,
        parentMatches: true,
        isContextOnlyParent: false,
        autoExpand: false,
      });
      matchedTaskCount += 1 + children.length;
      visibleChildCount += children.length;
      continue;
    }

    const parentMatches = matchesTask(parent);
    const matchingChildren = children.filter(matchesTask);

    if (matchingChildren.length > 0) {
      const isContextOnlyParent = !parentMatches;
      groups.push({
        parent,
        children: matchingChildren,
        parentMatches,
        isContextOnlyParent,
        autoExpand: true,
      });
      matchedTaskCount +=
        (parentMatches ? 1 : 0) + matchingChildren.length;
      visibleChildCount += matchingChildren.length;
      continue;
    }

    if (parentMatches) {
      const displayedChildren = hasChildRestrictingFilter ? [] : children;
      groups.push({
        parent,
        children: displayedChildren,
        parentMatches: true,
        isContextOnlyParent: false,
        autoExpand: false,
      });
      matchedTaskCount += 1;
      visibleChildCount += displayedChildren.length;
    }
  }

  for (const orphan of orphanChildren) {
    if (!hasActiveFilter || matchesTask(orphan)) {
      groups.push({
        parent: orphan,
        children: [],
        parentMatches: true,
        isContextOnlyParent: false,
        isOrphanChildGroup: true,
        autoExpand: false,
      });
      matchedTaskCount += 1;
    }
  }

  return {
    groups,
    matchedTaskCount,
    visibleChildCount,
  };
}

export interface AttentionBreakdown {
  /** Deduplicated count of tasks with needsAttention === true (matches quickFilterCounts.attention) */
  total: number;
  overdue: number;
  dueSoon: number;
  pendingApproval: number;
  missingNextStep: number;
  dataReview: number;
}

/**
 * Returns true iff at least one active (non-archived) task in the provided scope
 * has a valid YYYY-MM-DD dueDate. Used to conditionally show the subtle deadline note
 * ONLY when real data has zero tasks with due dates.
 */
export function hasAnyValidDueDate(
  tasks: Array<Pick<TaskItem, 'dueDate' | 'archivedAt'>>
): boolean {
  for (const task of tasks) {
    if (task.archivedAt) continue;
    if (parseIsoDateToUtcMidnightMs(task.dueDate) !== null) {
      return true;
    }
  }
  return false;
}

/**
 * Computes deduplicated counts for "Chờ duyệt" and the reason breakdown behind "Cần chú ý".
 * Individual reason counts may sum to more than `total` because one task can carry multiple warnings.
 */
export function computeAttentionBreakdown(
  tasks: TaskItem[],
  referenceDate: Date = new Date(),
  signalsById?: Map<string, TaskSignals>
): AttentionBreakdown {
  const seen = new Set<string>();
  const breakdown: AttentionBreakdown = {
    total: 0,
    overdue: 0,
    dueSoon: 0,
    pendingApproval: 0,
    missingNextStep: 0,
    dataReview: 0,
  };

  for (const task of tasks) {
    if (seen.has(task.id)) continue;
    seen.add(task.id);

    const signals =
      signalsById?.get(task.id) ?? evaluateTaskSignals(task, referenceDate);

    if (signals.needsAttention) breakdown.total += 1;
    if (signals.isOverdue) breakdown.overdue += 1;
    if (signals.isDueSoon) breakdown.dueSoon += 1;
    if (signals.isPendingApproval) breakdown.pendingApproval += 1;
    if (signals.isMissingNextStep) breakdown.missingNextStep += 1;
    if (signals.hasDataReviewIssue) breakdown.dataReview += 1;
  }

  return breakdown;
}

