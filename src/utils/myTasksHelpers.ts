import type { ProjectMember, TaskItem } from '../types/project.js';
import {
  evaluateTaskSignals,
  summarizeChildGroupSignals,
  type ChildGroupSignalsSummary,
  type FilteredTaskGroup,
  type TaskSignals,
} from './taskSignals.js';
import {
  buildSortedFlatTaskList,
  compareTasksByNaturalCode,
  compareTasksByPriority,
  sortFilteredTaskGroups,
  type TaskSortMode,
} from './taskActivity.js';
import { canUserApproveTask } from './taskHelpers.js';

export type PriorityReasonTone = 'overdue' | 'due_soon' | 'warning';

export interface MyPrioritySummaryItem {
  task: TaskItem;
  parent: TaskItem | null;
  isOrphanChild: boolean;
  primaryReasonLabel: string;
  secondaryReasonLabel: string | null;
  reasonTone: PriorityReasonTone;
  pendingApprovalAction: boolean;
  signals: TaskSignals;
}

export interface MyPrioritySummaryResult {
  items: MyPrioritySummaryItem[];
  totalAttentionCount: number;
}

export interface MyTasksGroup extends FilteredTaskGroup {
  /** True when the parent task itself is directly assigned to currentUser */
  parentIsAssigned: boolean;
  /** Total direct children assigned to currentUser in this group (before active filter) */
  totalMyChildrenCount: number;
  /** Completed direct children assigned to currentUser in this group (among displayed personal children) */
  completedMyChildrenCount: number;
  /** Total active children across the whole team for this parent (for Case C / Case A group context) */
  totalGroupChildrenCount: number;
  /** Completed active children across the whole team for this parent */
  totalGroupCompletedChildrenCount: number;
  /** Summary signals computed strictly over the current user's personal children in this group */
  myChildSignals: ChildGroupSignalsSummary;
}

export interface MyTasksTreeResult {
  groups: MyTasksGroup[];
  /** Sorted flat list of genuinely matching personal tasks (zero duplicates, zero contextual parents) */
  flatTasks: TaskItem[];
  /** Count of genuinely matching personal tasks (NEVER counts context-only parent headers) */
  matchedTaskCount: number;
  /** Count of personal child rows displayed under groups */
  visibleChildCount: number;
}

/**
 * Resolves the concise, truthful primary reason why a personal task appears in
 * "Cần xử lý trước", aligned with the 7-tier priority model of UI.3.
 */
export function resolvePrimaryPriorityReason(
  task: TaskItem,
  signals: TaskSignals,
  currentUser: ProjectMember
): {
  primaryReasonLabel: string;
  secondaryReasonLabel: string | null;
  reasonTone: PriorityReasonTone;
  pendingApprovalAction: boolean;
} {
  const pendingApprovalAction =
    signals.isPendingApproval && canUserApproveTask(currentUser, task);

  const orderedReasons: Array<{ label: string; tone: PriorityReasonTone }> = [];

  if (signals.isOverdue && signals.deadline.label) {
    orderedReasons.push({ label: signals.deadline.label, tone: 'overdue' });
  } else if (signals.isDueSoon && signals.deadline.label) {
    orderedReasons.push({ label: signals.deadline.label, tone: 'due_soon' });
  }

  if (signals.isPendingApproval) {
    orderedReasons.push({
      label: pendingApprovalAction ? 'Cần bạn duyệt' : 'Chờ duyệt',
      tone: 'warning',
    });
  }

  if (signals.hasDataReviewIssue) {
    orderedReasons.push({
      label:
        task.status === null ? 'Thiếu trạng thái' : 'Cần rà soát dữ liệu',
      tone: 'warning',
    });
  }

  if (signals.isMissingNextStep) {
    orderedReasons.push({
      label: 'Thiếu bước tiếp theo',
      tone: 'warning',
    });
  }

  const primary = orderedReasons[0] ?? {
    label: 'Cần chú ý',
    tone: 'warning' as PriorityReasonTone,
  };
  const secondary = orderedReasons[1]?.label ?? null;

  return {
    primaryReasonLabel: primary.label,
    secondaryReasonLabel: secondary,
    reasonTone: primary.tone,
    pendingApprovalAction,
  };
}

/**
 * Selects up to `limit` (default 3) highest-priority personal tasks for "Cần xử lý trước".
 * - Strictly scoped to `directTasks` (personal tasks only).
 * - Only includes tasks with `signals.needsAttention === true`.
 * - Completed tasks without review issues and purely "Mới"/"Vừa cập nhật" tasks NEVER enter.
 * - Sorted via UI.3 `compareTasksByPriority` so old overdue tasks remain prioritized
 *   regardless of how stale `updatedAt` is.
 * - Parent context is resolved strictly via `task.parentId` against `activeTasks`.
 */
export function getMyPrioritySummaryTasks(params: {
  directTasks: TaskItem[];
  activeTasks: TaskItem[];
  currentUser: ProjectMember;
  referenceDate?: Date;
  signalsById?: Map<string, TaskSignals>;
  limit?: number;
}): MyPrioritySummaryResult {
  const {
    directTasks,
    activeTasks,
    currentUser,
    referenceDate = new Date(),
    signalsById,
    limit = 3,
  } = params;

  const activeById = new Map<string, TaskItem>();
  for (const t of activeTasks) {
    if (!activeById.has(t.id)) activeById.set(t.id, t);
  }

  const seen = new Set<string>();
  const candidates: Array<{ task: TaskItem; signals: TaskSignals }> = [];

  for (const task of directTasks) {
    if (seen.has(task.id)) continue;
    seen.add(task.id);

    const signals =
      signalsById?.get(task.id) ?? evaluateTaskSignals(task, referenceDate);
    if (!signals.needsAttention) continue;

    candidates.push({ task, signals });
  }

  candidates.sort((a, b) =>
    compareTasksByPriority(a.task, b.task, referenceDate, signalsById)
  );

  const sliced =
    typeof limit === 'number' && limit >= 0
      ? candidates.slice(0, limit)
      : candidates;

  const items: MyPrioritySummaryItem[] = sliced.map(({ task, signals }) => {
    const parent = task.parentId ? activeById.get(task.parentId) ?? null : null;
    const isOrphanChild = Boolean(task.parentId) && parent === null;
    const reason = resolvePrimaryPriorityReason(task, signals, currentUser);

    return {
      task,
      parent,
      isOrphanChild,
      primaryReasonLabel: reason.primaryReasonLabel,
      secondaryReasonLabel: reason.secondaryReasonLabel,
      reasonTone: reason.reasonTone,
      pendingApprovalAction: reason.pendingApprovalAction,
      signals,
    };
  });

  return {
    items,
    totalAttentionCount: candidates.length,
  };
}

/**
 * Builds the UI.4 grouped parent-child tree and deduplicated flat list for "Việc của tôi".
 *
 * Handles all 5 real-world assignment cases using actual `parentId` (never `displayCode`):
 * - Case A (Assigned both parent & child): parent is a real personal task, assigned children nested underneath.
 * - Case B (Assigned child(ren) only): parent looked up from `activeTasks` as contextual header ONLY
 *   (`parentIsAssigned: false, isContextOnlyParent: true`), NEVER counted in personal totals or priority/recency.
 * - Case C (Assigned parent only): parent rendered as real personal task; other members' children are NEVER
 *   injected into `children`. Total team progress (`totalGroupChildrenCount`) is exposed separately from
 *   personal child count (`totalMyChildrenCount: 0`).
 * - Case D (Standalone personal task): rendered cleanly as a single personal group with `children: []`.
 * - Case E (Orphan personal child whose parent is missing/unreadable/archived): preserved safely with
 *   `isOrphanChildGroup: true` so no personal task is ever dropped.
 */
export function buildMyTasksGroupedTree(params: {
  activeTasks: TaskItem[];
  directTasks: TaskItem[];
  hasActiveFilter: boolean;
  matchesTask: (task: TaskItem) => boolean;
  sortMode: TaskSortMode;
  referenceDate?: Date;
  signalsById?: Map<string, TaskSignals>;
}): MyTasksTreeResult {
  const {
    activeTasks,
    directTasks,
    hasActiveFilter,
    matchesTask,
    sortMode,
    referenceDate = new Date(),
    signalsById,
  } = params;

  const activeById = new Map<string, TaskItem>();
  const totalChildrenStatsByParent = new Map<
    string,
    { total: number; completed: number }
  >();

  for (const task of activeTasks) {
    if (!activeById.has(task.id)) {
      activeById.set(task.id, task);
    }
  }

  for (const task of activeById.values()) {
    if (task.parentId && activeById.has(task.parentId)) {
      const curr = totalChildrenStatsByParent.get(task.parentId) ?? {
        total: 0,
        completed: 0,
      };
      curr.total += 1;
      if (task.status === 'Hoàn thành') {
        curr.completed += 1;
      }
      totalChildrenStatsByParent.set(task.parentId, curr);
    }
  }

  // Deduplicate directTasks while separating top-level direct tasks, personal children, and orphan personal children
  const directById = new Map<string, TaskItem>();
  for (const task of directTasks) {
    if (!directById.has(task.id)) {
      directById.set(task.id, task);
    }
  }

  const directRootParents: TaskItem[] = [];
  const myChildrenByParentId = new Map<string, TaskItem[]>();
  const orphanPersonalChildren: TaskItem[] = [];

  for (const task of directById.values()) {
    if (task.parentId === null) {
      directRootParents.push(task);
      continue;
    }

    const parentTask = activeById.get(task.parentId);
    // Attach under root parent when parent exists in activeTasks and is not a self-reference/nested child
    if (parentTask && parentTask.id !== task.id && parentTask.parentId === null) {
      const list = myChildrenByParentId.get(parentTask.id) ?? [];
      list.push(task);
      myChildrenByParentId.set(parentTask.id, list);
    } else {
      orphanPersonalChildren.push(task);
    }
  }

  // Collect all candidate parent groups: assigned root parents + contextual parents of assigned children
  const candidateParentMap = new Map<string, TaskItem>();
  for (const parent of directRootParents) {
    candidateParentMap.set(parent.id, parent);
  }
  for (const parentId of myChildrenByParentId.keys()) {
    if (!candidateParentMap.has(parentId)) {
      const contextParent = activeById.get(parentId);
      if (contextParent) {
        candidateParentMap.set(parentId, contextParent);
      }
    }
  }

  const candidateParents = Array.from(candidateParentMap.values()).sort(
    compareTasksByNaturalCode
  );

  const rawGroups: MyTasksGroup[] = [];
  let matchedTaskCount = 0;
  let visibleChildCount = 0;

  for (const parent of candidateParents) {
    const parentIsAssigned = directById.has(parent.id);
    const allMyChildren = [...(myChildrenByParentId.get(parent.id) ?? [])].sort(
      compareTasksByNaturalCode
    );
    const teamStats = totalChildrenStatsByParent.get(parent.id) ?? {
      total: 0,
      completed: 0,
    };

    if (!hasActiveFilter) {
      if (parentIsAssigned) {
        const myChildSignals = summarizeChildGroupSignals(
          allMyChildren,
          referenceDate,
          signalsById
        );
        const completedMyChildrenCount = allMyChildren.filter(
          (c) => c.status === 'Hoàn thành'
        ).length;

        rawGroups.push({
          parent,
          children: allMyChildren,
          parentMatches: true,
          parentIsAssigned: true,
          isContextOnlyParent: false,
          autoExpand: allMyChildren.length > 0,
          totalMyChildrenCount: allMyChildren.length,
          completedMyChildrenCount,
          totalGroupChildrenCount: teamStats.total,
          totalGroupCompletedChildrenCount: teamStats.completed,
          myChildSignals,
        });
        matchedTaskCount += 1 + allMyChildren.length;
        visibleChildCount += allMyChildren.length;
      } else if (allMyChildren.length > 0) {
        // Case B: Assigned child(ren) only -> parent is contextual header ONLY
        const myChildSignals = summarizeChildGroupSignals(
          allMyChildren,
          referenceDate,
          signalsById
        );
        const completedMyChildrenCount = allMyChildren.filter(
          (c) => c.status === 'Hoàn thành'
        ).length;

        rawGroups.push({
          parent,
          children: allMyChildren,
          parentMatches: false,
          parentIsAssigned: false,
          isContextOnlyParent: true,
          autoExpand: true,
          totalMyChildrenCount: allMyChildren.length,
          completedMyChildrenCount,
          totalGroupChildrenCount: teamStats.total,
          totalGroupCompletedChildrenCount: teamStats.completed,
          myChildSignals,
        });
        matchedTaskCount += allMyChildren.length;
        visibleChildCount += allMyChildren.length;
      }
      continue;
    }

    // Active filter applied
    const parentMatches = parentIsAssigned && matchesTask(parent);
    const matchingMyChildren = allMyChildren.filter(matchesTask);

    if (matchingMyChildren.length > 0) {
      const isContextOnlyParent = !parentMatches;
      const myChildSignals = summarizeChildGroupSignals(
        matchingMyChildren,
        referenceDate,
        signalsById
      );
      const completedMyChildrenCount = matchingMyChildren.filter(
        (c) => c.status === 'Hoàn thành'
      ).length;

      rawGroups.push({
        parent,
        children: matchingMyChildren,
        parentMatches,
        parentIsAssigned,
        isContextOnlyParent,
        autoExpand: true,
        totalMyChildrenCount: allMyChildren.length,
        completedMyChildrenCount,
        totalGroupChildrenCount: teamStats.total,
        totalGroupCompletedChildrenCount: teamStats.completed,
        myChildSignals,
      });
      matchedTaskCount += (parentMatches ? 1 : 0) + matchingMyChildren.length;
      visibleChildCount += matchingMyChildren.length;
      continue;
    }

    if (parentMatches) {
      const emptySignals = summarizeChildGroupSignals(
        [],
        referenceDate,
        signalsById
      );
      rawGroups.push({
        parent,
        children: [],
        parentMatches: true,
        parentIsAssigned: true,
        isContextOnlyParent: false,
        autoExpand: false,
        totalMyChildrenCount: allMyChildren.length,
        completedMyChildrenCount: 0,
        totalGroupChildrenCount: teamStats.total,
        totalGroupCompletedChildrenCount: teamStats.completed,
        myChildSignals: emptySignals,
      });
      matchedTaskCount += 1;
    }
  }

  // Case E: Orphan personal children (parent missing/unreadable/archived)
  const sortedOrphans = [...orphanPersonalChildren].sort(
    compareTasksByNaturalCode
  );
  const emptySignals = summarizeChildGroupSignals([], referenceDate, signalsById);
  for (const orphan of sortedOrphans) {
    if (!hasActiveFilter || matchesTask(orphan)) {
      rawGroups.push({
        parent: orphan,
        children: [],
        parentMatches: true,
        parentIsAssigned: true,
        isContextOnlyParent: false,
        isOrphanChildGroup: true,
        autoExpand: false,
        totalMyChildrenCount: 0,
        completedMyChildrenCount: 0,
        totalGroupChildrenCount: 0,
        totalGroupCompletedChildrenCount: 0,
        myChildSignals: emptySignals,
      });
      matchedTaskCount += 1;
    }
  }

  const sortedGroups = sortFilteredTaskGroups({
    groups: rawGroups,
    sortMode,
    referenceDate,
    signalsById,
  });

  const flatTasks = buildSortedFlatTaskList({
    groups: sortedGroups,
    sortMode,
    referenceDate,
    signalsById,
  });

  return {
    groups: sortedGroups,
    flatTasks,
    matchedTaskCount,
    visibleChildCount,
  };
}
