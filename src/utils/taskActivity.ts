import type { TaskItem } from '../types/project.js';
import {
  evaluateTaskSignals,
  formatRelativeRecentTimeVi,
  parseIsoDateToUtcMidnightMs,
  parseValidTimestampMs,
  RECENT_WINDOW_MS,
  type FilteredTaskGroup,
  type TaskSignals,
} from './taskSignals.js';

export type TaskViewMode = 'grouped' | 'flat';
export type TaskSortMode = 'code' | 'recent' | 'priority';

export interface RecentActivityItem {
  task: TaskItem;
  parent: TaskItem | null;
  isOrphanChild: boolean;
  activityTimestampMs: number;
  activityIso: string;
  freshnessLabel: 'Mới' | 'Vừa cập nhật';
  relativeTimeLabel: string;
  signals: TaskSignals;
}

/**
 * Normalizes Vietnamese text for diacritic-insensitive search matching.
 * Supports both accented ("Đề cương") and unaccented ("de cuong") queries.
 */
export function normalizeVietnameseSearchText(
  value: string | null | undefined
): string {
  if (!value) return '';
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .trim();
}

/**
 * Checks whether ANY task in the given dataset has a valid, non-future createdAt timestamp.
 * Used to avoid showing an always-0 "Mới" quick filter when the current dataset does not store createdAt.
 */
export function hasAnyValidCreatedAt(
  tasks: Array<Pick<TaskItem, 'createdAt'>>,
  referenceDate: Date = new Date()
): boolean {
  const nowMs = referenceDate.getTime();
  if (!Number.isFinite(nowMs)) return false;
  for (const task of tasks) {
    const createdMs = parseValidTimestampMs(task.createdAt);
    if (createdMs !== null && createdMs <= nowMs) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves the effective activity timestamp for a task:
 * - Primary: valid, non-future updatedAt.
 * - Fallback: valid, non-future createdAt when updatedAt is missing/invalid/future.
 * Strictly rejects invalid and future timestamps.
 */
export function getTaskActivityTimestamp(
  task: Pick<TaskItem, 'createdAt' | 'updatedAt'>,
  referenceDate: Date = new Date()
): { ms: number; iso: string } | null {
  const nowMs = referenceDate.getTime();
  if (!Number.isFinite(nowMs)) return null;

  const updatedMs = parseValidTimestampMs(task.updatedAt);
  if (updatedMs !== null && updatedMs <= nowMs && task.updatedAt) {
    return { ms: updatedMs, iso: task.updatedAt };
  }

  const createdMs = parseValidTimestampMs(task.createdAt);
  if (createdMs !== null && createdMs <= nowMs && task.createdAt) {
    return { ms: createdMs, iso: task.createdAt };
  }

  return null;
}

/**
 * Returns true if the task has a valid, non-future activity timestamp within the last 48 hours.
 * Includes BOTH newly created tasks (Mới) and recently updated tasks (Vừa cập nhật),
 * including completed tasks — without inferring what changed.
 */
export function isTaskInRecentActivity(
  task: Pick<TaskItem, 'createdAt' | 'updatedAt'>,
  referenceDate: Date = new Date()
): boolean {
  const activity = getTaskActivityTimestamp(task, referenceDate);
  if (!activity) return false;
  const elapsedMs = referenceDate.getTime() - activity.ms;
  return elapsedMs >= 0 && elapsedMs <= RECENT_WINDOW_MS;
}

/**
 * Splits displayCode into natural numeric/text segments so "2" < "10" < "100"
 * and "3.2" < "3.10". Does not mutate displayCode or sortOrder.
 */
function tokenizeDisplayCode(code: string | null | undefined): Array<number | string> {
  const raw = (code ?? '').trim();
  if (!raw) return [];
  const matches = raw.match(/\d+|[^\d.]+/g);
  if (!matches) return [raw.toLowerCase()];
  return matches.map((part) => (/^\d+$/.test(part) ? Number(part) : part.toLowerCase()));
}

/**
 * Natural comparator for task display codes (e.g., 1, 2, 3, 3.2, 3.10, 4, 10, 100),
 * with deterministic tie-breaking via sortOrder and id.
 */
export function compareTasksByNaturalCode(
  a: Pick<TaskItem, 'id' | 'displayCode' | 'sortOrder'>,
  b: Pick<TaskItem, 'id' | 'displayCode' | 'sortOrder'>
): number {
  const tokensA = tokenizeDisplayCode(a.displayCode);
  const tokensB = tokenizeDisplayCode(b.displayCode);
  const maxLen = Math.max(tokensA.length, tokensB.length);

  for (let i = 0; i < maxLen; i += 1) {
    const segA = tokensA[i];
    const segB = tokensB[i];
    if (segA === undefined) return -1;
    if (segB === undefined) return 1;
    if (typeof segA === 'number' && typeof segB === 'number') {
      if (segA !== segB) return segA - segB;
    } else if (typeof segA === 'number') {
      return -1;
    } else if (typeof segB === 'number') {
      return 1;
    } else {
      const cmp = segA.localeCompare(segB, 'vi');
      if (cmp !== 0) return cmp;
    }
  }

  if (a.sortOrder !== b.sortOrder) {
    return a.sortOrder - b.sortOrder;
  }
  return a.id.localeCompare(b.id);
}

/**
 * Priority tier (lower number = higher urgency) per UI.3 specification:
 * 1. Quá hạn
 * 2. Đến hạn hôm nay
 * 3. Sắp đến hạn (1..3 ngày)
 * 4. Chờ duyệt hoặc cảnh báo nghiệp vụ cần xử lý (data review issues)
 * 5. Thiếu bước tiếp theo
 * 6. Các việc còn lại (chưa hoàn thành)
 * 7. Việc hoàn thành không còn cảnh báo cần xử lý
 *
 * Note: "Mới" and "Vừa cập nhật" NEVER elevate priority.
 */
export function getTaskPriorityTier(
  task: Pick<
    TaskItem,
    | 'status'
    | 'dueDate'
    | 'nextStep'
    | 'archivedAt'
    | 'reviewFlags'
    | 'createdAt'
    | 'updatedAt'
  >,
  referenceDate: Date = new Date(),
  precomputed?: TaskSignals
): number {
  const signals = precomputed ?? evaluateTaskSignals(task, referenceDate);

  if (signals.isOverdue) return 1;
  if (signals.isDueSoon && signals.deadline.daysDiff === 0) return 2;
  if (signals.isDueSoon) return 3;
  if (signals.isPendingApproval || signals.hasDataReviewIssue) return 4;
  if (signals.isMissingNextStep) return 5;
  if (task.status === 'Hoàn thành') return 7;
  return 6;
}

/**
 * Stable priority comparator for tasks ("Cần xử lý trước").
 * Compares priority tier, then dueDate (earliest / most overdue first), then natural code.
 */
export function compareTasksByPriority(
  a: TaskItem,
  b: TaskItem,
  referenceDate: Date = new Date(),
  signalsById?: Map<string, TaskSignals>
): number {
  const sigA = signalsById?.get(a.id) ?? evaluateTaskSignals(a, referenceDate);
  const sigB = signalsById?.get(b.id) ?? evaluateTaskSignals(b, referenceDate);

  const tierA = getTaskPriorityTier(a, referenceDate, sigA);
  const tierB = getTaskPriorityTier(b, referenceDate, sigB);
  if (tierA !== tierB) return tierA - tierB;

  // Within the same tier, compare dueDate (earlier / more overdue comes first; missing dueDate goes after dated)
  const dueA = parseIsoDateToUtcMidnightMs(a.dueDate);
  const dueB = parseIsoDateToUtcMidnightMs(b.dueDate);
  if (dueA !== null && dueB !== null && dueA !== dueB) {
    return dueA - dueB;
  }
  if (dueA !== null && dueB === null) return -1;
  if (dueA === null && dueB !== null) return 1;

  return compareTasksByNaturalCode(a, b);
}

/**
 * Stable recency comparator ("Cập nhật gần nhất"): descending effective activity timestamp,
 * tasks without a valid non-future timestamp go last, tie-broken by natural code.
 */
export function compareTasksByRecency(
  a: TaskItem,
  b: TaskItem,
  referenceDate: Date = new Date()
): number {
  const actA = getTaskActivityTimestamp(a, referenceDate)?.ms ?? -1;
  const actB = getTaskActivityTimestamp(b, referenceDate)?.ms ?? -1;
  if (actA !== actB) return actB - actA;
  return compareTasksByNaturalCode(a, b);
}

/**
 * Builds the "Cập nhật mới nhất" list (default top 3, or full list when limit is undefined).
 * - Deduplicates by task.id
 * - Excludes invalid/future timestamps and tasks outside 48h
 * - Sorts strictly by activity timestamp DESC (never displayCode)
 * - Resolves parent context via actual parentId (never displayCode)
 */
export function getRecentActivityTasks(
  tasks: TaskItem[],
  referenceDate: Date = new Date(),
  options?: {
    limit?: number;
    signalsById?: Map<string, TaskSignals>;
    /** Optional broader pool (e.g. activeTasks) used strictly to resolve parent titles via parentId */
    parentPool?: TaskItem[];
  }
): RecentActivityItem[] {
  const byId = new Map<string, TaskItem>();
  for (const t of tasks) {
    if (!byId.has(t.id)) byId.set(t.id, t);
  }

  const parentLookup = new Map<string, TaskItem>(byId);
  if (options?.parentPool) {
    for (const p of options.parentPool) {
      if (!parentLookup.has(p.id)) parentLookup.set(p.id, p);
    }
  }

  const items: RecentActivityItem[] = [];
  for (const task of byId.values()) {
    const activity = getTaskActivityTimestamp(task, referenceDate);
    if (!activity) continue;
    const elapsedMs = referenceDate.getTime() - activity.ms;
    if (elapsedMs < 0 || elapsedMs > RECENT_WINDOW_MS) continue;

    const signals =
      options?.signalsById?.get(task.id) ??
      evaluateTaskSignals(task, referenceDate);
    const parent = task.parentId ? parentLookup.get(task.parentId) ?? null : null;
    const isOrphanChild = Boolean(task.parentId) && parent === null;
    const freshnessLabel: 'Mới' | 'Vừa cập nhật' = signals.isNew
      ? 'Mới'
      : 'Vừa cập nhật';
    const relativeTimeLabel =
      formatRelativeRecentTimeVi(activity.iso, referenceDate) ?? 'vừa xong';

    items.push({
      task,
      parent,
      isOrphanChild,
      activityTimestampMs: activity.ms,
      activityIso: activity.iso,
      freshnessLabel,
      relativeTimeLabel,
      signals,
    });
  }

  items.sort((a, b) => {
    if (a.activityTimestampMs !== b.activityTimestampMs) {
      return b.activityTimestampMs - a.activityTimestampMs;
    }
    return compareTasksByNaturalCode(a.task, b.task);
  });

  if (typeof options?.limit === 'number' && options.limit >= 0) {
    return items.slice(0, options.limit);
  }
  return items;
}

/**
 * Extracts strictly matched tasks from filtered groups for Flat List view
 * (never includes context-only parent headers, never duplicates tasks),
 * and sorts according to sortMode.
 */
export function buildSortedFlatTaskList(params: {
  groups: FilteredTaskGroup[];
  sortMode: TaskSortMode;
  referenceDate?: Date;
  signalsById?: Map<string, TaskSignals>;
}): TaskItem[] {
  const {
    groups,
    sortMode,
    referenceDate = new Date(),
    signalsById,
  } = params;

  const seen = new Set<string>();
  const flat: TaskItem[] = [];

  for (const group of groups) {
    if (group.parentMatches && !group.isContextOnlyParent && !seen.has(group.parent.id)) {
      seen.add(group.parent.id);
      flat.push(group.parent);
    }
    for (const child of group.children) {
      if (!seen.has(child.id)) {
        seen.add(child.id);
        flat.push(child);
      }
    }
  }

  if (sortMode === 'recent') {
    return flat.sort((a, b) => compareTasksByRecency(a, b, referenceDate));
  }
  if (sortMode === 'priority') {
    return flat.sort((a, b) =>
      compareTasksByPriority(a, b, referenceDate, signalsById)
    );
  }
  return flat.sort(compareTasksByNaturalCode);
}

/**
 * Returns the tasks within a group that genuinely belong to the active result set
 * (strictly excludes context-only parents so contextual parents NEVER distort
 * group recency or group priority).
 */
function getMatchedTasksInGroup(group: FilteredTaskGroup): TaskItem[] {
  const matched: TaskItem[] = [];
  if (group.parentMatches && !group.isContextOnlyParent) {
    matched.push(group.parent);
  }
  for (const child of group.children) {
    matched.push(child);
  }
  return matched;
}

/**
 * Sorts filtered task groups (and their children within each group) according to sortMode:
 * - 'code': natural displayCode order (stable — never jumps when updatedAt changes)
 * - 'recent': group recency = max valid activity timestamp among genuinely matched tasks in group
 * - 'priority': group priority = highest priority matched task in group
 * Contextual parent headers NEVER distort group recency or priority.
 */
export function sortFilteredTaskGroups<T extends FilteredTaskGroup>(params: {
  groups: T[];
  sortMode: TaskSortMode;
  referenceDate?: Date;
  signalsById?: Map<string, TaskSignals>;
}): T[] {
  const {
    groups,
    sortMode,
    referenceDate = new Date(),
    signalsById,
  } = params;

  const withSortedChildren = groups.map((group) => {
    const sortedChildren = [...group.children];
    if (sortMode === 'recent') {
      sortedChildren.sort((a, b) => compareTasksByRecency(a, b, referenceDate));
    } else if (sortMode === 'priority') {
      sortedChildren.sort((a, b) =>
        compareTasksByPriority(a, b, referenceDate, signalsById)
      );
    } else {
      sortedChildren.sort(compareTasksByNaturalCode);
    }
    return {
      ...group,
      children: sortedChildren,
    };
  });

  if (sortMode === 'recent') {
    const groupRecency = new Map<string, number>();
    for (const group of withSortedChildren) {
      const matched = getMatchedTasksInGroup(group);
      let maxMs = -1;
      for (const task of matched) {
        const ts = getTaskActivityTimestamp(task, referenceDate)?.ms ?? -1;
        if (ts > maxMs) maxMs = ts;
      }
      groupRecency.set(group.parent.id, maxMs);
    }

    return withSortedChildren.sort((a, b) => {
      const recA = groupRecency.get(a.parent.id) ?? -1;
      const recB = groupRecency.get(b.parent.id) ?? -1;
      if (recA !== recB) return recB - recA;
      return compareTasksByNaturalCode(a.parent, b.parent);
    });
  }

  if (sortMode === 'priority') {
    const bestTaskByGroup = new Map<string, TaskItem>();
    for (const group of withSortedChildren) {
      const matched = getMatchedTasksInGroup(group);
      if (matched.length === 0) {
        bestTaskByGroup.set(group.parent.id, group.parent);
        continue;
      }
      const sortedMatched = [...matched].sort((a, b) =>
        compareTasksByPriority(a, b, referenceDate, signalsById)
      );
      bestTaskByGroup.set(group.parent.id, sortedMatched[0]);
    }

    return withSortedChildren.sort((a, b) => {
      const bestA = bestTaskByGroup.get(a.parent.id) ?? a.parent;
      const bestB = bestTaskByGroup.get(b.parent.id) ?? b.parent;
      const cmp = compareTasksByPriority(bestA, bestB, referenceDate, signalsById);
      if (cmp !== 0) return cmp;
      return compareTasksByNaturalCode(a.parent, b.parent);
    });
  }

  return withSortedChildren.sort((a, b) =>
    compareTasksByNaturalCode(a.parent, b.parent)
  );
}
