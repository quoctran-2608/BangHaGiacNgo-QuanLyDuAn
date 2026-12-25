import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Calendar,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Clock3,
  ExternalLink,
  FileCheck2,
  FilePlus2,
  Flag,
  FolderTree,
  History,
  Info,
  Layers,
  List,
  Lock,
  Pencil,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react';
import {
  CategoryItem,
  ProjectMember,
  TaskItem,
  TaskStatus,
} from '../types/project';
import {
  ALL_STATUSES,
  canUserApproveTask,
  canUserEditTask,
  formatShortDate,
  getDocumentDisplayLabel,
  getDocumentSourceLabel,
  getEffectiveCategory,
  getMyWorkCoAssigneesInfo,
  getOfficialMemberDisplayName,
  getStatusMeta,
  partitionMyWorkTasks,
  resolveTaskAssignees,
} from '../utils/taskHelpers';
import {
  computeAttentionBreakdown,
  computeTaskQuickFilterCounts,
  evaluateTaskSignals,
  hasAnyValidDueDate,
  matchesTaskQuickFilter,
  type TaskQuickFilterKey,
  type TaskSignals,
} from '../utils/taskSignals';
import {
  compareTasksByNaturalCode,
  getRecentActivityTasks,
  hasAnyValidCreatedAt,
  isTaskInRecentActivity,
  normalizeVietnameseSearchText,
  type TaskSortMode,
  type TaskViewMode,
} from '../utils/taskActivity';
import {
  buildMyTasksGroupedTree,
  getMyPrioritySummaryTasks,
  type MyTasksGroup,
} from '../utils/myTasksHelpers';
import { CategoryChip } from './CategoryChip';
import { PriorityTasksPanel } from './PriorityTasksPanel';
import { RecentUpdatesPanel } from './RecentUpdatesPanel';
import { ReviewBadge } from './ReviewBadge';
import { StatusBadge } from './StatusBadge';

export interface MyTasksViewProps {
  tasks: TaskItem[];
  categories: CategoryItem[];
  members?: ProjectMember[];
  currentUser: ProjectMember;
  directoryUnavailable?: boolean;
  onSelectTask: (taskId: string) => void;
  onNavigateToTasks?: () => void;
  onQuickUpdate: (
    taskId: string,
    patch: Partial<Pick<TaskItem, 'status' | 'nextStep'>>,
    expectedVersion: number
  ) => Promise<{ ok: boolean; error?: string }>;
  /** Optional deterministic clock override for automated tests */
  referenceDate?: Date;
  /** Optional initial view/filter overrides for deterministic SSR testing */
  initialViewMode?: TaskViewMode;
  initialSortMode?: TaskSortMode;
  initialQuickFilter?: TaskQuickFilterKey;
  initialRecentActivityOnly?: boolean;
  initialStatusFilter?: StatusFilterValue;
  initialCollapsedGroups?: boolean;
  initialShowGroupTasks?: boolean;
}

type StatusFilterValue = 'all' | TaskStatus | '__unset__';
type MyQuickFilterCardKey = TaskQuickFilterKey | 'pending_approval';

function formatUnboxedTaskCode(displayCode: string, isChild: boolean): string {
  if (isChild || displayCode.includes('.')) {
    return displayCode;
  }
  return `${displayCode}.`;
}

interface CardFeedback {
  taskId: string;
  type: 'success' | 'error';
  message: string;
}

const QUICK_FILTER_CHIP_LABELS: Record<
  Exclude<TaskQuickFilterKey, 'all'>,
  { label: string; toneClass: string }
> = {
  overdue: {
    label: 'Quá hạn',
    toneClass: 'bg-[#FEF2F2] border-[#F3C6C6] text-[#B9382C]',
  },
  due_soon: {
    label: 'Sắp đến hạn',
    toneClass: 'bg-[#FDF6EA] border-[#E7D0A4] text-[#9A5B13]',
  },
  new: {
    label: 'Mới trong 48 giờ',
    toneClass: 'bg-[#EDF4FB] border-[#C6DCF2] text-[#1D5B9B]',
  },
  updated: {
    label: 'Vừa cập nhật',
    toneClass: 'bg-[#EDF4FB] border-[#C6DCF2] text-[#1D5B9B]',
  },
  attention: {
    label: 'Cần chú ý',
    toneClass: 'bg-[#FDF6EA] border-[#E7D0A4] text-[#9A5B13]',
  },
};

export const MyTasksView: React.FC<MyTasksViewProps> = ({
  tasks,
  categories,
  members = [],
  currentUser,
  directoryUnavailable = false,
  onSelectTask,
  onNavigateToTasks,
  onQuickUpdate,
  referenceDate,
  initialViewMode = 'grouped',
  initialSortMode = 'priority',
  initialQuickFilter = 'all',
  initialRecentActivityOnly = false,
  initialStatusFilter = 'all',
  initialCollapsedGroups = false,
  initialShowGroupTasks = false,
}) => {
  // Periodic client-only clock refresh so overdue & 48h freshness stay accurate across midnight/idle
  const [clockTick, setClockTick] = useState<number>(() =>
    referenceDate ? referenceDate.getTime() : Date.now()
  );

  useEffect(() => {
    if (referenceDate) return;
    const syncClock = () => setClockTick(Date.now());
    const intervalId = window.setInterval(syncClock, 60_000);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') syncClock();
    };
    window.addEventListener('focus', syncClock);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', syncClock);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [referenceDate]);

  const effectiveNow = useMemo(
    () => referenceDate ?? new Date(clockTick),
    [referenceDate, clockTick]
  );

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] =
    useState<StatusFilterValue>(initialStatusFilter);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [quickFilter, setQuickFilter] =
    useState<TaskQuickFilterKey>(initialQuickFilter);
  const [recentActivityOnly, setRecentActivityOnly] = useState<boolean>(
    initialRecentActivityOnly
  );
  const [viewMode, setViewMode] = useState<TaskViewMode>(initialViewMode);
  const [sortMode, setSortMode] = useState<TaskSortMode>(initialSortMode);
  const [showGroupTasks, setShowGroupTasks] = useState<boolean>(
    initialShowGroupTasks
  );

  // Persisted expand/collapse states (stable across realtime tasks updates)
  const [expandedParents, setExpandedParents] = useState<
    Record<string, boolean>
  >({});
  const [filterExpansionOverrides, setFilterExpansionOverrides] = useState<
    Record<string, boolean>
  >({});

  // Inline quick action state (preserved across realtime updates and save errors)
  const [editingNextStepId, setEditingNextStepId] = useState<string | null>(
    null
  );
  const [nextStepDraft, setNextStepDraft] = useState('');
  const [savingNextStepId, setSavingNextStepId] = useState<string | null>(null);

  const [editingStatusTaskId, setEditingStatusTaskId] = useState<string | null>(
    null
  );
  const [statusDraft, setStatusDraft] = useState<TaskStatus | null>(null);
  const [savingStatusId, setSavingStatusId] = useState<string | null>(null);

  const [quickFeedback, setQuickFeedback] = useState<CardFeedback | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);

  const [openLinkMenu, setOpenLinkMenu] = useState<{
    taskId: string;
    group: 'reference' | 'result';
  } | null>(null);

  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);
  const [attentionDetailsExpanded, setAttentionDetailsExpanded] =
    useState(false);
  const mobileFilterBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!mobileFilterOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileFilterOpen(false);
        mobileFilterBtnRef.current?.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [mobileFilterOpen]);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!openLinkMenu) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && target.closest('[data-link-popover-root]')) {
        return;
      }
      setOpenLinkMenu(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenLinkMenu(null);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openLinkMenu]);

  const showCardFeedback = (
    taskId: string,
    type: 'success' | 'error',
    message: string
  ) => {
    if (feedbackTimerRef.current) {
      window.clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = null;
    }
    setQuickFeedback({ taskId, type, message });
    if (type === 'success') {
      feedbackTimerRef.current = window.setTimeout(() => {
        setQuickFeedback((curr) =>
          curr?.taskId === taskId && curr.type === 'success' ? null : curr
        );
      }, 3600);
    }
  };

  const officialDisplayName = getOfficialMemberDisplayName(currentUser);

  // Strict assignment semantics — untouched partitionMyWorkTasks
  const { activeTasks, directTasks, collectiveOnlyTasks } = useMemo(
    () => partitionMyWorkTasks(tasks, currentUser.uid),
    [tasks, currentUser.uid]
  );

  const activeById = useMemo(() => {
    const map = new Map<string, TaskItem>();
    for (const t of activeTasks) {
      map.set(t.id, t);
    }
    return map;
  }, [activeTasks]);

  // Shared UI.2 task signals computed once for activeTasks
  const signalsById = useMemo(() => {
    const map = new Map<string, TaskSignals>();
    for (const t of activeTasks) {
      map.set(t.id, evaluateTaskSignals(t, effectiveNow));
    }
    return map;
  }, [activeTasks, effectiveNow]);

  // Show "Mới" quick filter ONLY when at least one personal task has a valid non-future createdAt
  const hasValidCreatedAt = useMemo(
    () => hasAnyValidCreatedAt(directTasks, effectiveNow),
    [directTasks, effectiveNow]
  );

  const effectiveQuickFilter: TaskQuickFilterKey =
    quickFilter === 'new' && !hasValidCreatedAt ? 'all' : quickFilter;

  // Quick filter counts strictly derived from directTasks (never contextual parents or collective tasks)
  const quickFilterCounts = useMemo(
    () => computeTaskQuickFilterCounts(directTasks, effectiveNow, signalsById),
    [directTasks, effectiveNow, signalsById]
  );

  const attentionBreakdown = useMemo(
    () => computeAttentionBreakdown(directTasks, effectiveNow, signalsById),
    [directTasks, effectiveNow, signalsById]
  );

  const hasActiveDueDates = useMemo(
    () => hasAnyValidDueDate(directTasks),
    [directTasks]
  );

  const attentionBreakdownItems = useMemo(() => {
    const items: Array<{ key: string; label: string; count: number }> = [];
    if (attentionBreakdown.overdue > 0) {
      items.push({ key: 'overdue', label: 'Quá hạn', count: attentionBreakdown.overdue });
    }
    if (attentionBreakdown.dueSoon > 0) {
      items.push({ key: 'dueSoon', label: 'Sắp đến hạn', count: attentionBreakdown.dueSoon });
    }
    if (attentionBreakdown.pendingApproval > 0) {
      items.push({
        key: 'pendingApproval',
        label: 'Chờ duyệt',
        count: attentionBreakdown.pendingApproval,
      });
    }
    if (attentionBreakdown.missingNextStep > 0) {
      items.push({
        key: 'missingNextStep',
        label: 'Thiếu bước tiếp theo',
        count: attentionBreakdown.missingNextStep,
      });
    }
    if (attentionBreakdown.dataReview > 0) {
      items.push({
        key: 'dataReview',
        label: 'Cần rà soát',
        count: attentionBreakdown.dataReview,
      });
    }
    return items;
  }, [attentionBreakdown]);

  const hasUnsetStatus = useMemo(
    () => directTasks.some((t) => t.status === null),
    [directTasks]
  );

  const sortedCategories = useMemo(
    () =>
      [...categories].sort((a, b) =>
        a.sortOrder !== b.sortOrder
          ? a.sortOrder - b.sortOrder
          : a.name.localeCompare(b.name, 'vi')
      ),
    [categories]
  );

  // Action-first panel 1: "Cần xử lý trước" (max 3 personal tasks with needsAttention === true)
  const prioritySummary = useMemo(
    () =>
      getMyPrioritySummaryTasks({
        directTasks,
        activeTasks,
        currentUser,
        referenceDate: effectiveNow,
        signalsById,
        limit: 3,
      }),
    [directTasks, activeTasks, currentUser, effectiveNow, signalsById]
  );

  // Action-first panel 2: "Cập nhật liên quan đến tôi" (max 3 personal tasks in last 48h)
  const allPersonalRecentActivity = useMemo(
    () =>
      getRecentActivityTasks(directTasks, effectiveNow, {
        signalsById,
        parentPool: activeTasks,
      }),
    [directTasks, effectiveNow, signalsById, activeTasks]
  );

  const topPersonalRecentActivity = useMemo(
    () => allPersonalRecentActivity.slice(0, 3),
    [allPersonalRecentActivity]
  );

  const normalizedSearch = useMemo(
    () => normalizeVietnameseSearchText(searchQuery),
    [searchQuery]
  );

  const hasActiveFilter =
    normalizedSearch !== '' ||
    statusFilter !== 'all' ||
    categoryFilter !== 'all' ||
    effectiveQuickFilter !== 'all' ||
    recentActivityOnly;

  const filterSignature = `${normalizedSearch}|${statusFilter}|${categoryFilter}|${effectiveQuickFilter}|${recentActivityOnly}`;

  useEffect(() => {
    setFilterExpansionOverrides({});
  }, [filterSignature]);

  const matchesPersonalFilter = (task: TaskItem): boolean => {
    if (statusFilter === '__unset__') {
      if (task.status !== null) return false;
    } else if (statusFilter !== 'all') {
      if (task.status !== statusFilter) return false;
    }

    if (categoryFilter !== 'all') {
      const eff = getEffectiveCategory(task, activeTasks, categories);
      if (categoryFilter === '__uncategorized__') {
        if (eff.categoryId || eff.category) return false;
      } else if (eff.categoryId !== categoryFilter) {
        return false;
      }
    }

    if (
      recentActivityOnly &&
      !isTaskInRecentActivity(task, effectiveNow)
    ) {
      return false;
    }

    if (
      effectiveQuickFilter !== 'all' &&
      !matchesTaskQuickFilter(
        task,
        effectiveQuickFilter,
        effectiveNow,
        signalsById.get(task.id)
      )
    ) {
      return false;
    }

    if (normalizedSearch) {
      const effCat = getEffectiveCategory(task, activeTasks, categories);
      const resolvedAssignees = resolveTaskAssignees(task, members);
      const parentTask = task.parentId ? activeById.get(task.parentId) : null;
      const haystack = normalizeVietnameseSearchText(
        [
          task.displayCode,
          task.title,
          parentTask?.displayCode ?? '',
          parentTask?.title ?? '',
          effCat.category,
          resolvedAssignees.searchText,
          task.nextStep ?? '',
        ].join(' ')
      );
      if (!haystack.includes(normalizedSearch)) return false;
    }

    return true;
  };

  // Grouped tree + deduplicated flat list for personal tasks
  const personalTreeResult = useMemo(
    () =>
      buildMyTasksGroupedTree({
        activeTasks,
        directTasks,
        hasActiveFilter,
        matchesTask: matchesPersonalFilter,
        sortMode,
        referenceDate: effectiveNow,
        signalsById,
      }),
    [
      activeTasks,
      directTasks,
      hasActiveFilter,
      searchQuery,
      statusFilter,
      categoryFilter,
      effectiveQuickFilter,
      recentActivityOnly,
      sortMode,
      effectiveNow,
      signalsById,
      categories,
      members,
      activeById,
    ]
  );

  // Collective tasks (kept separate from personal counts & personal filters)
  const sortedGroupTasks = useMemo(
    () => [...collectiveOnlyTasks].sort(compareTasksByNaturalCode),
    [collectiveOnlyTasks]
  );

  const groupsWithMyChildren = useMemo(
    () => personalTreeResult.groups.filter((g) => g.children.length > 0),
    [personalTreeResult.groups]
  );

  const getIsGroupExpanded = (
    parentId: string,
    hasChildren: boolean,
    autoExpand: boolean
  ): boolean => {
    if (!hasChildren) return false;
    if (hasActiveFilter) {
      if (
        Object.prototype.hasOwnProperty.call(filterExpansionOverrides, parentId)
      ) {
        return filterExpansionOverrides[parentId];
      }
      return autoExpand;
    }
    if (Object.prototype.hasOwnProperty.call(expandedParents, parentId)) {
      return expandedParents[parentId];
    }
    return initialCollapsedGroups ? false : autoExpand;
  };

  const allExpanded =
    groupsWithMyChildren.length > 0 &&
    groupsWithMyChildren.every((g) =>
      getIsGroupExpanded(g.parent.id, g.children.length > 0, g.autoExpand)
    );

  const toggleGroupExpand = (parentId: string, currentExpanded: boolean) => {
    const nextState = !currentExpanded;
    if (hasActiveFilter) {
      setFilterExpansionOverrides((prev) => ({
        ...prev,
        [parentId]: nextState,
      }));
      return;
    }
    setExpandedParents((prev) => ({
      ...prev,
      [parentId]: nextState,
    }));
  };

  const toggleExpandAll = () => {
    const nextState = !allExpanded;
    if (hasActiveFilter) {
      const nextOverrides: Record<string, boolean> = {
        ...filterExpansionOverrides,
      };
      groupsWithMyChildren.forEach(({ parent }) => {
        nextOverrides[parent.id] = nextState;
      });
      setFilterExpansionOverrides(nextOverrides);
      return;
    }
    const nextMap: Record<string, boolean> = { ...expandedParents };
    groupsWithMyChildren.forEach(({ parent }) => {
      nextMap[parent.id] = nextState;
    });
    setExpandedParents(nextMap);
  };

  const resetFilters = () => {
    setSearchQuery('');
    setStatusFilter('all');
    setCategoryFilter('all');
    setQuickFilter('all');
    setRecentActivityOnly(false);
  };

  const handleSelectQuickFilter = (key: MyQuickFilterCardKey) => {
    setRecentActivityOnly(false);
    if (key === 'pending_approval') {
      const isAlreadyPendingOnly =
        !recentActivityOnly &&
        effectiveQuickFilter === 'all' &&
        statusFilter === 'Chờ duyệt';
      setQuickFilter('all');
      setStatusFilter(isAlreadyPendingOnly ? 'all' : 'Chờ duyệt');
      return;
    }

    if (statusFilter === 'Chờ duyệt') {
      setStatusFilter('all');
    }

    if (key === 'all') {
      setQuickFilter('all');
      return;
    }
    setQuickFilter((prev) => (prev === key ? 'all' : key));
  };

  const handleViewAllPriority = () => {
    setRecentActivityOnly(false);
    if (statusFilter === 'Chờ duyệt') {
      setStatusFilter('all');
    }
    setQuickFilter('attention');
    setSortMode('priority');
  };

  const handleExitViewAllPriority = () => {
    setQuickFilter('all');
    setSortMode('priority');
  };

  const handleViewAllRecent = () => {
    setRecentActivityOnly(true);
    setQuickFilter('all');
    setSortMode('recent');
  };

  const handleExitViewAllRecent = () => {
    setRecentActivityOnly(false);
    setSortMode('priority');
  };

  // --- Inline Quick Actions (preserved with exact RBAC + expectedVersion + draft-on-error) ---
  const startEditNextStep = (task: TaskItem) => {
    if (savingNextStepId || savingStatusId) return;
    setEditingStatusTaskId(null);
    setEditingNextStepId(task.id);
    setNextStepDraft(task.nextStep ?? '');
    if (quickFeedback?.taskId === task.id) setQuickFeedback(null);
  };

  const cancelEditNextStep = () => {
    if (savingNextStepId) return;
    setEditingNextStepId(null);
  };

  const commitNextStep = async (task: TaskItem) => {
    if (savingNextStepId) return;
    const trimmed = nextStepDraft.trim();
    if (trimmed === (task.nextStep ?? '').trim()) {
      setEditingNextStepId(null);
      return;
    }

    setSavingNextStepId(task.id);
    try {
      const res = await onQuickUpdate(
        task.id,
        { nextStep: trimmed || null },
        task.version
      );
      if (res.ok) {
        setEditingNextStepId(null);
        showCardFeedback(
          task.id,
          'success',
          trimmed
            ? 'Đã lưu bước tiếp theo.'
            : 'Đã xóa nội dung bước tiếp theo.'
        );
      } else {
        showCardFeedback(
          task.id,
          'error',
          res.error ||
            'Không thể lưu bước tiếp theo. Nội dung bạn nhập vẫn được giữ lại để thử lại.'
        );
      }
    } finally {
      setSavingNextStepId(null);
    }
  };

  const toggleStatusEditor = (task: TaskItem) => {
    if (savingStatusId) return;
    if (editingStatusTaskId === task.id) {
      setEditingStatusTaskId(null);
      return;
    }
    setEditingNextStepId(null);
    setEditingStatusTaskId(task.id);
    setStatusDraft(task.status);
    if (quickFeedback?.taskId === task.id) setQuickFeedback(null);
  };

  const cancelStatusEditor = () => {
    if (savingStatusId) return;
    setEditingStatusTaskId(null);
  };

  const commitStatusChange = async (task: TaskItem) => {
    if (savingStatusId || statusDraft === null || statusDraft === task.status) {
      return;
    }
    setSavingStatusId(task.id);
    try {
      const res = await onQuickUpdate(
        task.id,
        { status: statusDraft },
        task.version
      );
      if (res.ok) {
        setEditingStatusTaskId(null);
        showCardFeedback(
          task.id,
          'success',
          `Đã lưu trạng thái "${statusDraft}".`
        );
      } else {
        showCardFeedback(
          task.id,
          'error',
          res.error ||
            'Không thể cập nhật trạng thái. Lựa chọn của bạn vẫn được giữ lại để thử lại.'
        );
      }
    } finally {
      setSavingStatusId(null);
    }
  };

  // --- Shared link trigger renderer ---
  const renderGroupLinkTrigger = (
    taskId: string,
    links: TaskItem['referenceLinks'],
    group: 'reference' | 'result'
  ) => {
    if (links.length === 0) return null;
    const isRef = group === 'reference';
    const Icon = isRef ? BookOpen : FileCheck2;
    const colorClass = isRef
      ? 'text-[#1D5B9B] hover:text-task-navy'
      : 'text-[#1D6A5F] hover:text-task-navy';
    const text = isRef
      ? `${links.length} tham khảo`
      : `${links.length} kết quả`;
    const heading = isRef
      ? 'Tài liệu cần đọc / tham khảo'
      : 'Kết quả nghiên cứu';

    if (links.length === 1) {
      const lnk = links[0];
      const display = getDocumentDisplayLabel(lnk);
      const source = getDocumentSourceLabel(lnk.url);
      return (
        <a
          href={lnk.url ?? '#'}
          target="_blank"
          rel="noopener noreferrer"
          title={`${display.text} (${source})`}
          aria-label={`${heading}: ${display.text}`}
          className={`inline-flex items-center gap-1 text-xs font-medium hover:underline shrink-0 min-h-[34px] px-2 rounded-lg hover:bg-[#F2F5F8] transition-colors ${colorClass}`}
        >
          <Icon className="w-3.5 h-3.5 shrink-0" />
          <span className="tabular-nums whitespace-nowrap">{text}</span>
        </a>
      );
    }

    const isOpen =
      openLinkMenu?.taskId === taskId && openLinkMenu.group === group;

    return (
      <div
        className="sm:relative inline-flex items-center"
        data-link-popover-root
      >
        <button
          type="button"
          onClick={() =>
            setOpenLinkMenu((prev) =>
              prev?.taskId === taskId && prev.group === group
                ? null
                : { taskId, group }
            )
          }
          aria-expanded={isOpen}
          aria-haspopup="menu"
          className={`inline-flex items-center gap-1 text-xs font-medium rounded-lg px-2 py-1 hover:bg-[#F2F5F8] shrink-0 min-h-[34px] transition-colors ${colorClass}`}
        >
          <Icon className="w-3.5 h-3.5 shrink-0" />
          <span className="tabular-nums whitespace-nowrap">{text}</span>
          <ChevronDown
            className={`w-3 h-3 shrink-0 transition-transform ${
              isOpen ? 'rotate-180' : ''
            }`}
          />
        </button>

        {isOpen && (
          <div
            role="menu"
            aria-label={heading}
            className="absolute inset-x-0 sm:inset-x-auto sm:right-0 top-full mt-1.5 z-30 sm:w-[264px] bg-white border border-task-border rounded-xl shadow-[0_14px_32px_-8px_rgba(20,36,59,0.2)] p-1.5 space-y-0.5"
          >
            <div className="px-2.5 py-1 flex items-center gap-1.5 text-[11px] font-semibold text-task-muted border-b border-[#EEF1F5] mb-0.5">
              <Icon
                className={`w-3.5 h-3.5 shrink-0 ${
                  isRef ? 'text-[#1D5B9B]' : 'text-[#1D6A5F]'
                }`}
              />
              <span>{heading}</span>
            </div>
            {links.map((lnk) => {
              const display = getDocumentDisplayLabel(lnk);
              const source = getDocumentSourceLabel(lnk.url);
              return (
                <a
                  key={lnk.id}
                  role="menuitem"
                  href={lnk.url ?? '#'}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setOpenLinkMenu(null)}
                  className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg hover:bg-[#F5F7FA] transition-colors group"
                >
                  <div className="min-w-0 flex-1">
                    <div
                      className={`text-xs truncate ${
                        display.isPlaceholder
                          ? 'text-task-muted italic'
                          : 'font-medium text-task-ink group-hover:text-task-navy'
                      }`}
                    >
                      {display.text}
                    </div>
                    <div className="text-[11px] text-task-muted truncate">
                      {source}
                    </div>
                  </div>
                  <ExternalLink className="w-3.5 h-3.5 text-[#8A94A3] shrink-0" />
                </a>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  // --- Collapsed personal child summary (strictly personal children only) ---
  const renderCollapsedChildSummary = (group: MyTasksGroup) => {
    const { children, completedMyChildrenCount, myChildSignals } = group;
    if (children.length === 0) return null;

    return (
      <div
        className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] leading-4 text-task-muted"
        title={myChildSignals.tooltipText || undefined}
      >
        <span className="font-medium text-[#33465E] tabular-nums">
          {children.length} việc con của tôi
          {completedMyChildrenCount > 0
            ? ` · ${completedMyChildrenCount}/${children.length} hoàn thành`
            : ''}
        </span>

        {myChildSignals.overdueCount > 0 && (
          <span className="inline-flex items-center gap-1 font-semibold text-[#B9382C] tabular-nums">
            <span className="w-1.5 h-1.5 rounded-full bg-[#B9382C]" aria-hidden="true" />
            <span>{myChildSignals.overdueCount} việc con quá hạn</span>
          </span>
        )}

        {myChildSignals.attentionCount > 0 &&
          myChildSignals.attentionCount > myChildSignals.overdueCount && (
            <span className="inline-flex items-center gap-1 font-medium text-[#9A5B13] tabular-nums">
              <span className="w-1.5 h-1.5 rounded-full bg-[#C98A1A]" aria-hidden="true" />
              <span>{myChildSignals.attentionCount} việc con cần chú ý</span>
            </span>
          )}

        {myChildSignals.latestActivityRelativeTime && (
          <span className="inline-flex items-center gap-1 text-[#1D5B9B] tabular-nums">
            <History className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span>Cập nhật {myChildSignals.latestActivityRelativeTime}</span>
          </span>
        )}
      </div>
    );
  };

  // --- Contextual Parent Header (Case B or filter-context parent) ---
  // NEVER counted in personal totals; NEVER renders quick status/nextStep edit controls.
  const renderContextualParentHeader = (
    group: MyTasksGroup,
    isExpanded: boolean
  ) => {
    const { parent, children, parentIsAssigned } = group;
    const effCat = getEffectiveCategory(parent, activeTasks, categories);

    return (
      <div
        className={`bg-white px-3 py-2 sm:px-4 sm:py-3 rounded-t-xl ${
          !isExpanded ? 'rounded-b-xl' : ''
        }`}
      >
        <div className="flex items-start gap-1.5 sm:gap-2 min-w-0">
          <button
            type="button"
            onClick={() => toggleGroupExpand(parent.id, isExpanded)}
            aria-expanded={isExpanded}
            aria-label={
              isExpanded
                ? `Thu gọn nhóm ${parent.displayCode}`
                : `Mở rộng nhóm ${parent.displayCode}`
            }
            className="mt-0.5 w-6 h-6 sm:w-7 sm:h-7 rounded-lg flex items-center justify-center text-task-muted hover:text-task-ink hover:bg-[#F2F5F8] shrink-0 transition-colors"
          >
            <ChevronDown
              className={`w-4 h-4 transition-transform duration-150 ${
                isExpanded ? '' : '-rotate-90'
              }`}
              aria-hidden="true"
            />
          </button>

          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2">
              <button
                type="button"
                onClick={() => onSelectTask(parent.id)}
                className="text-left group min-w-0 flex-1 rounded focus-visible:outline-2 focus-visible:outline-lam-sang"
              >
                <div className="flex items-baseline gap-1.5 sm:gap-2 min-w-0">
                  <span className="font-mono-tabular text-[13px] font-bold text-[#9A7738] shrink-0">
                    {formatUnboxedTaskCode(parent.displayCode, false)}
                  </span>
                  <h3 className="min-w-0 flex-1 text-[13.5px] sm:text-[14.5px] font-semibold text-[#33465E] group-hover:text-task-navy group-hover:underline decoration-task-gold/75 underline-offset-4 leading-[1.35] sm:leading-[1.38] break-words">
                    {parent.title}
                  </h3>
                </div>
              </button>

              <button
                type="button"
                onClick={() => onSelectTask(parent.id)}
                aria-label={`Xem chi tiết nhóm cha ${parent.displayCode}`}
                className="inline-flex items-center gap-0.5 px-1.5 sm:px-2 py-1 text-[11.5px] font-medium text-task-muted hover:text-task-navy hover:bg-[#F2F5F8] rounded-lg shrink-0 transition-colors"
              >
                <span className="hidden sm:inline">Chi tiết nhóm</span>
                <ChevronRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-task-muted">
              {effCat.category && (
                <CategoryChip
                  categoryId={effCat.categoryId}
                  categoryName={effCat.category}
                  color={effCat.color}
                />
              )}
              <span className="text-[#5A6778]">
                {parentIsAssigned
                  ? 'Nhóm cha · ngữ cảnh lọc'
                  : 'Nhóm cha · chỉ để định vị'}
              </span>
              <span className="font-semibold text-task-ink tabular-nums">
                {children.length} việc của tôi
              </span>
            </div>

            {!isExpanded && renderCollapsedChildSummary(group)}
          </div>
        </div>
      </div>
    );
  };

  // --- Full Personal / Collective Task Row Renderer ---
  const renderActionableTaskRow = (
    task: TaskItem,
    options: {
      variant: 'parent' | 'child' | 'flat' | 'collective';
      group?: MyTasksGroup;
      isExpanded?: boolean;
      isLastChild?: boolean;
      isOrphan?: boolean;
      parentEffectiveCategory?: ReturnType<typeof getEffectiveCategory>;
    }
  ) => {
    const {
      variant,
      group,
      isExpanded = false,
      isLastChild = false,
      isOrphan = false,
      parentEffectiveCategory,
    } = options;

    const isChild = variant === 'child';
    const isCollective = variant === 'collective';
    const isFlat = variant === 'flat';
    const hasPersonalChildren =
      variant === 'parent' && Boolean(group && group.children.length > 0);

    const canEdit = canUserEditTask(currentUser, task);
    const canApproveThisTask = canUserApproveTask(currentUser, task);
    const statusLockedForNonApprover =
      task.status === 'Hoàn thành' && !canApproveThisTask;

    const effCat = getEffectiveCategory(task, activeTasks, categories);
    // In grouped view, omit repeating CategoryChip on child when same effective category as parent; ALWAYS show if different or in flat view
    const shouldShowCategoryChip =
      Boolean(effCat.category) &&
      (!isChild ||
        !parentEffectiveCategory ||
        (effCat.categoryId && parentEffectiveCategory.categoryId
          ? effCat.categoryId !== parentEffectiveCategory.categoryId
          : effCat.category.toLowerCase() !==
            parentEffectiveCategory.category.toLowerCase()));

    const statusMeta = getStatusMeta(task.status);
    const signals =
      signalsById.get(task.id) ?? evaluateTaskSignals(task, effectiveNow);
    const pendingApprovalAction =
      signals.isPendingApproval && canApproveThisTask;
    const coInfo = getMyWorkCoAssigneesInfo(task, currentUser.uid, members);

    const parentForFlat =
      (isFlat || isCollective) && task.parentId
        ? activeById.get(task.parentId) ?? null
        : null;
    const isOrphanFlat =
      (isFlat || isCollective) && Boolean(task.parentId) && !parentForFlat;

    const validRefLinks = task.referenceLinks.filter((l) => Boolean(l.url));
    const validResultLinks = task.resultLinks.filter((l) => Boolean(l.url));

    const isEditingNextStep = editingNextStepId === task.id && canEdit;
    const isSavingThisNextStep = savingNextStepId === task.id;
    const isStatusEditorOpen = editingStatusTaskId === task.id && canEdit;
    const isSavingThisStatus = savingStatusId === task.id;
    const cardFeedback =
      quickFeedback?.taskId === task.id ? quickFeedback : null;
    const hasOpenPopover = openLinkMenu?.taskId === task.id;
    const hasNonEmptyNextStep = Boolean(task.nextStep && task.nextStep.trim());

    // Subtle left signal rail only for urgent deadline states (card surface stays pure #FFFFFF)
    const leftSignalRailClass = signals.isOverdue
      ? 'before:absolute before:left-0 before:top-2 before:bottom-2 before:w-[3px] before:rounded-r before:bg-[#C94A3F]'
      : signals.isDueSoon
      ? 'before:absolute before:left-0 before:top-2 before:bottom-2 before:w-[3px] before:rounded-r before:bg-[#D4952B]'
      : '';

    const containerClasses = isChild
      ? `relative bg-white border-t border-[#EEF1F5] pl-6 pr-3 py-2 sm:pl-11 sm:pr-4 sm:py-2.5 ${
          isLastChild ? 'rounded-b-xl' : ''
        } ${leftSignalRailClass} ${hasOpenPopover ? 'z-20' : ''}`
      : variant === 'parent'
      ? `relative bg-white px-3 py-2 sm:px-4 sm:py-3 rounded-t-xl ${
          !hasPersonalChildren || !isExpanded ? 'rounded-b-xl' : ''
        } ${leftSignalRailClass} ${hasOpenPopover ? 'z-20' : ''}`
      : `relative bg-white border border-task-border rounded-xl px-3 py-2 sm:px-4 sm:py-3 shadow-[0_1px_2px_rgba(20,36,59,0.03)] hover:border-[#C5CED8] transition-colors ${leftSignalRailClass} ${
          hasOpenPopover ? 'z-20' : ''
        }`;

    const needsNextStepRow =
      isEditingNextStep || hasNonEmptyNextStep || signals.isMissingNextStep;

    const childProgressInfo = (() => {
      if (variant !== 'parent' || !group || group.totalGroupChildrenCount === 0) {
        return null;
      }
      if (group.totalMyChildrenCount === 0) {
        return {
          text: `Tiến độ nhóm: ${group.totalGroupCompletedChildrenCount}/${group.totalGroupChildrenCount} hoàn thành`,
          tooltip: `Bạn chưa được giao việc con nào; toàn nhóm đã hoàn thành ${group.totalGroupCompletedChildrenCount}/${group.totalGroupChildrenCount} việc con`,
        };
      }
      if (
        group.totalMyChildrenCount === group.totalGroupChildrenCount &&
        group.children.length === group.totalMyChildrenCount
      ) {
        return {
          text: `${group.completedMyChildrenCount}/${group.totalMyChildrenCount} việc con của tôi hoàn thành`,
          tooltip: `Toàn bộ ${group.totalMyChildrenCount} việc con của nhóm đều giao cho bạn`,
        };
      }
      return {
        text: `${group.completedMyChildrenCount}/${group.children.length} việc con của tôi · Nhóm: ${group.totalGroupCompletedChildrenCount}/${group.totalGroupChildrenCount} hoàn thành`,
        tooltip: `Bạn phụ trách ${group.totalMyChildrenCount}/${group.totalGroupChildrenCount} việc con trong nhóm này`,
      };
    })();

    const freshnessText = (() => {
      if (!signals.freshnessLabel) return null;
      if (signals.isNew) {
        return signals.freshnessRelativeTime
          ? `Mới · ${signals.freshnessRelativeTime}`
          : 'Mới';
      }
      return signals.freshnessRelativeTime
        ? `Cập nhật ${signals.freshnessRelativeTime}`
        : 'Vừa cập nhật';
    })();

    const hasMetaLineItems =
      shouldShowCategoryChip ||
      Boolean(childProgressInfo) ||
      Boolean(task.dueDate) ||
      Boolean(freshnessText) ||
      pendingApprovalAction ||
      (task.reviewFlags && task.reviewFlags.length > 0) ||
      coInfo.coAssigneeNames.length > 0 ||
      (isCollective &&
        coInfo.coAssigneeNames.length === 0 &&
        coInfo.unknownUidCount === 0) ||
      (coInfo.unknownUidCount > 0 && !directoryUnavailable);

    const metadataItemsNode = (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px] text-task-muted min-w-0">
        {shouldShowCategoryChip && (
          <CategoryChip
            categoryId={effCat.categoryId}
            categoryName={effCat.category}
            color={effCat.color}
          />
        )}

        {/* Group child progress (strictly distinguishes personal vs whole-team counts) */}
        {childProgressInfo && (
          <span
            title={childProgressInfo.tooltip}
            className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#475569] tabular-nums"
          >
            <FolderTree
              className="w-3 h-3 shrink-0 text-[#7A8798]"
              aria-hidden="true"
            />
            <span>{childProgressInfo.text}</span>
          </span>
        )}

        {/* Due Date + Deadline Warning (ONLY shown when real dueDate exists — never repeats "Chưa đặt hạn") */}
        {task.dueDate && (
          <span
            className={`inline-flex items-center gap-1 font-mono-tabular whitespace-nowrap ${
              signals.isOverdue
                ? 'text-[#963746] font-semibold'
                : signals.isDueSoon
                ? 'text-[#80601E] font-semibold'
                : 'text-task-muted'
            }`}
          >
            {signals.isOverdue ? (
              <AlertTriangle
                className="w-3.5 h-3.5 shrink-0"
                aria-hidden="true"
              />
            ) : (
              <Calendar
                className="w-3.5 h-3.5 shrink-0"
                aria-hidden="true"
              />
            )}
            <span>
              Hạn {formatShortDate(task.dueDate)}
              {signals.deadline.label ? ` · ${signals.deadline.label}` : ''}
            </span>
          </span>
        )}

        {/* Co-assignees in one consistent metadata slot */}
        {coInfo.coAssigneeNames.length > 0 && (
          <span className="inline-flex items-center gap-1 text-[11.5px] text-task-muted">
            <Users
              className="w-3.5 h-3.5 shrink-0 text-[#7A8798]"
              aria-hidden="true"
            />
            <span>Cùng làm: {coInfo.coAssigneeNames.join(', ')}</span>
          </span>
        )}

        {isCollective &&
          coInfo.coAssigneeNames.length === 0 &&
          coInfo.unknownUidCount === 0 && (
            <span className="inline-flex items-center gap-1 text-[11.5px] text-task-muted">
              <Users
                className="w-3.5 h-3.5 shrink-0 text-[#7A8798]"
                aria-hidden="true"
              />
              <span>Chưa gán thành viên riêng</span>
            </span>
          )}

        {/* Concise freshness time (never duplicates "Vừa cập nhật · Cập nhật ...") */}
        {freshnessText && (
          <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#315F86] whitespace-nowrap">
            <History className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span>{freshnessText}</span>
          </span>
        )}

        {/* Pending approval indicator specifically for approvers */}
        {pendingApprovalAction && (
          <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[#80601E] whitespace-nowrap">
            <Clock3 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Cần bạn duyệt</span>
          </span>
        )}

        <ReviewBadge task={task} />

        {coInfo.unknownUidCount > 0 && !directoryUnavailable && (
          <span className="inline-flex items-center gap-1 text-[11.5px] text-[#80601E] font-medium">
            <AlertTriangle className="w-3 h-3 shrink-0" />
            <span>
              {coInfo.unknownUidCount === 1
                ? '1 tài khoản chưa đối chiếu'
                : `${coInfo.unknownUidCount} tài khoản chưa đối chiếu`}
            </span>
          </span>
        )}
      </div>
    );

    const actionControlsNode = (
      <div className="flex flex-wrap items-center justify-end gap-1 sm:gap-1.5 shrink-0">
        {renderGroupLinkTrigger(task.id, validRefLinks, 'reference')}
        {renderGroupLinkTrigger(task.id, validResultLinks, 'result')}

        {canEdit && !isEditingNextStep && (
          <button
            type="button"
            onClick={() => startEditNextStep(task)}
            className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-task-muted hover:text-task-ink hover:bg-[#F2F5F8] rounded-lg min-h-[34px] sm:min-h-[30px] whitespace-nowrap transition-colors"
          >
            <Pencil className="w-3 h-3 shrink-0" />
            <span>{hasNonEmptyNextStep ? 'Sửa bước' : 'Thêm bước'}</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => onSelectTask(task.id)}
          className="inline-flex items-center gap-0.5 px-2 py-1 text-xs font-semibold text-[#315F86] hover:text-task-navy hover:bg-[#EAF3FA] rounded-lg min-h-[34px] sm:min-h-[30px] whitespace-nowrap transition-colors"
        >
          <span>Chi tiết</span>
          <ChevronRight className="w-3.5 h-3.5 shrink-0" />
        </button>
      </div>
    );

    return (
      <article key={task.id} id={`my-task-${task.id}`} className={containerClasses}>
        {/* Geometric tree connector for nested personal children (matching UI.1 TasksView) */}
        {isChild && (
          <>
            <span
              aria-hidden="true"
              className={`pointer-events-none absolute left-[12px] sm:left-[24px] top-0 w-px bg-[#DDE3EA] ${
                isLastChild ? 'h-[18px] sm:h-[20px]' : 'bottom-0'
              }`}
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute left-[12px] sm:left-[24px] top-[18px] sm:top-[20px] w-2.5 sm:w-4 h-px bg-[#DDE3EA]"
            />
          </>
        )}

        <div className="space-y-1 sm:space-y-1.5">
          {/* Top Row: Expand chevron (if parent with children) + Aligned Unboxed Code & Title | Status Quick Action */}
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-1.5 sm:gap-2">
            <div className="flex items-start gap-1.5 sm:gap-2 min-w-0 flex-1">
              {hasPersonalChildren && group && (
                <button
                  type="button"
                  onClick={() => toggleGroupExpand(task.id, isExpanded)}
                  aria-expanded={isExpanded}
                  aria-label={
                    isExpanded
                      ? `Thu gọn việc con của ${task.displayCode}`
                      : `Mở rộng việc con của ${task.displayCode}`
                  }
                  className="mt-0.5 w-6 h-6 rounded-md flex items-center justify-center text-task-muted hover:text-task-ink hover:bg-[#F2F5F8] shrink-0 transition-colors"
                >
                  <ChevronDown
                    className={`w-4 h-4 transition-transform duration-150 ${
                      isExpanded ? '' : '-rotate-90'
                    }`}
                    aria-hidden="true"
                  />
                </button>
              )}

              <div className="min-w-0 flex-1">
                {/* Flat / Collective parent context line */}
                {parentForFlat && (
                  <div
                    title={`Nhóm ${parentForFlat.displayCode} · ${parentForFlat.title}`}
                    className="mb-0.5 text-[11.5px] text-task-muted leading-snug line-clamp-2 sm:line-clamp-none sm:truncate"
                  >
                    Nhóm{' '}
                    <span className="font-mono-tabular font-medium text-[#475569]">
                      {parentForFlat.displayCode}
                    </span>{' '}
                    <span className="text-[#CBD3DC]" aria-hidden="true">
                      ·
                    </span>{' '}
                    <span>{parentForFlat.title}</span>
                  </div>
                )}

                {(isOrphan || isOrphanFlat) && (
                  <div className="mb-0.5 text-[11.5px] text-task-muted leading-snug">
                    Nhóm cha không khả dụng
                  </div>
                )}

                {/* Title + Clean Unboxed Display Code (strictly aligned; wrapped lines align under title) */}
                <button
                  type="button"
                  onClick={() => onSelectTask(task.id)}
                  className="text-left w-full group rounded focus-visible:outline-2 focus-visible:outline-lam-sang"
                >
                  <div className="flex items-baseline gap-1.5 sm:gap-2 min-w-0">
                    <span
                      className={`font-mono-tabular shrink-0 ${
                        isChild || Boolean(task.parentId)
                          ? 'text-[12px] font-medium text-task-muted'
                          : 'text-[13px] font-bold text-[#9A7738]'
                      }`}
                    >
                      {formatUnboxedTaskCode(
                        task.displayCode,
                        isChild || Boolean(task.parentId)
                      )}
                    </span>
                    <h3
                      className={`min-w-0 flex-1 ${
                        isChild
                          ? 'text-[13.5px] sm:text-[14px] font-medium'
                          : 'text-[14px] sm:text-[15px] font-semibold'
                      } text-task-ink group-hover:text-task-navy group-hover:underline decoration-task-gold/75 underline-offset-4 leading-[1.35] sm:leading-[1.38] break-words`}
                    >
                      {task.title}
                      {isCollective && (
                        <span className="ml-2 inline-flex align-middle text-[11px] font-semibold px-1.5 py-0.5 rounded bg-[#EAF3FA] text-[#315F86] border border-[#C4DDF2] whitespace-nowrap">
                          Việc nhóm chung
                        </span>
                      )}
                    </h3>
                  </div>
                </button>

                {/* Metadata row shown under title ONLY when a dedicated next-step footer row will follow */}
                {needsNextStepRow && hasMetaLineItems && (
                  <div className="mt-1 sm:mt-1.5">{metadataItemsNode}</div>
                )}

                {/* Smart Collapsed Group Summary when assigned parent has personal children and is collapsed */}
                {hasPersonalChildren && group && !isExpanded && (
                  renderCollapsedChildSummary(group)
                )}
              </div>
            </div>

            {/* StatusBadge + Quick Edit Trigger (RBAC & approval lock preserved) */}
            <div className="flex flex-wrap sm:flex-col items-center sm:items-end gap-1 shrink-0">
              {canEdit && !statusLockedForNonApprover ? (
                <button
                  type="button"
                  onClick={() => toggleStatusEditor(task)}
                  aria-expanded={isStatusEditorOpen}
                  aria-label={`Đổi trạng thái công việc ${task.displayCode}: ${statusMeta.label}`}
                  className={`inline-flex items-center gap-1 rounded-lg px-1.5 py-1 -my-1 transition-colors min-h-[36px] ${
                    isStatusEditorOpen
                      ? 'bg-[#EDF4FB] ring-1 ring-[#C6DCF2]'
                      : 'hover:bg-[#F2F5F8]'
                  }`}
                >
                  <StatusBadge status={task.status} soft />
                  <span className="inline-flex items-center gap-0.5 px-1 text-[11px] font-semibold text-[#1D5B9B] whitespace-nowrap">
                    <span>Đổi</span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 shrink-0 transition-transform ${
                        isStatusEditorOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </span>
                </button>
              ) : (
                <div className="flex flex-col items-start sm:items-end gap-1">
                  <StatusBadge status={task.status} soft />
                  {canEdit && statusLockedForNonApprover && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-task-muted">
                      <Lock className="w-3 h-3 shrink-0" />
                      <span>Đã duyệt · cần quyền duyệt để đổi</span>
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Inline Responsive Status Selector Strip */}
          {isStatusEditorOpen && (
            <div
              role="region"
              aria-label={`Chọn trạng thái cho ${task.title}`}
              className="rounded-xl border border-task-border bg-[#F8FAFC] p-3 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <span className="inline-flex items-center gap-1.5 text-task-muted">
                    <span>Đã lưu:</span>
                    <StatusBadge status={task.status} compact soft />
                  </span>
                  <ArrowRight
                    className="w-3.5 h-3.5 text-[#8A94A3] shrink-0"
                    aria-hidden="true"
                  />
                  <span className="inline-flex items-center gap-1.5 text-task-ink font-semibold">
                    <span>Đang chọn:</span>
                    <StatusBadge status={statusDraft} compact />
                  </span>
                </div>
                {statusDraft === task.status && (
                  <span className="text-[11px] text-task-muted">
                    Chọn một trạng thái khác để lưu
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-1.5">
                {ALL_STATUSES.map((st) => {
                  const needsApprovalLock =
                    st === 'Hoàn thành' && !canApproveThisTask;
                  const isSelected = statusDraft === st;
                  const isSaved = task.status === st;
                  const meta = getStatusMeta(st);

                  return (
                    <button
                      key={st}
                      type="button"
                      disabled={needsApprovalLock || isSavingThisStatus}
                      onClick={() => setStatusDraft(st)}
                      title={
                        needsApprovalLock
                          ? 'Chỉ Quản trị hoặc người có quyền duyệt mới được chọn Hoàn thành'
                          : `Chọn trạng thái ${st}`
                      }
                      className={`inline-flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium border transition-colors min-h-[38px] ${
                        isSelected
                          ? 'border-task-navy ring-1 ring-task-navy bg-white text-task-navy font-semibold'
                          : needsApprovalLock
                          ? 'border-[#E2E7EC] bg-[#F2F5F8] text-[#8A94A3] cursor-not-allowed'
                          : 'border-task-border bg-white hover:border-[#B8C4D0] text-task-ink'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5 min-w-0">
                        <span
                          aria-hidden="true"
                          className="w-2.5 h-2.5 rounded-sm border shrink-0"
                          style={{
                            backgroundColor: meta.bg,
                            borderColor: meta.border,
                          }}
                        />
                        <span className="truncate">{st}</span>
                      </span>
                      {needsApprovalLock ? (
                        <Lock className="w-3 h-3 shrink-0" />
                      ) : isSelected ? (
                        <Check className="w-3.5 h-3.5 shrink-0 text-task-navy" />
                      ) : isSaved ? (
                        <span className="text-[10px] text-task-muted shrink-0">
                          hiện tại
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
                <button
                  type="button"
                  disabled={isSavingThisStatus}
                  onClick={cancelStatusEditor}
                  className="px-3 py-1.5 text-xs font-medium text-task-muted border border-task-border bg-white rounded-lg hover:bg-[#F2F5F8] hover:text-task-ink min-h-[36px] disabled:opacity-50 transition-colors"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  disabled={
                    isSavingThisStatus ||
                    statusDraft === null ||
                    statusDraft === task.status
                  }
                  onClick={() => commitStatusChange(task)}
                  className="px-3.5 py-1.5 text-xs font-semibold bg-task-navy hover:bg-lam-tri-tue text-white rounded-lg inline-flex items-center gap-1.5 min-h-[36px] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  <Check className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {isSavingThisStatus ? 'Đang lưu...' : 'Lưu trạng thái'}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* Inline Save Feedback (Success / Error preserving user draft) */}
          {cardFeedback && (
            <div
              role={cardFeedback.type === 'error' ? 'alert' : 'status'}
              className={`px-3 py-2 rounded-lg border text-xs flex items-start justify-between gap-2 ${
                cardFeedback.type === 'error'
                  ? 'bg-[#FEF2F2] border-[#F3C6C6] text-[#9A2D24]'
                  : 'bg-[#EEF7F5] border-[#BEE0D8] text-[#1D5950]'
              }`}
            >
              <div className="flex items-start gap-2 min-w-0">
                {cardFeedback.type === 'error' ? (
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <span className="break-words">{cardFeedback.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setQuickFeedback(null)}
                aria-label="Đóng thông báo trên thẻ"
                className="p-0.5 opacity-70 hover:opacity-100 shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Content-Driven Bottom Row: Compact inline metadata+actions when no nextStep, or dedicated Next Step bar when present/missing/editing */}
          {needsNextStepRow ? (
            <div className="relative pt-1 sm:pt-1.5 sm:border-t sm:border-[#F1F4F8] flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 sm:gap-2">
              {isEditingNextStep ? (
                <div className="flex-1 flex flex-col sm:flex-row sm:items-center gap-2">
                  <input
                    type="text"
                    maxLength={500}
                    value={nextStepDraft}
                    disabled={isSavingThisNextStep}
                    onChange={(e) => setNextStepDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        commitNextStep(task);
                      }
                      if (e.key === 'Escape') cancelEditNextStep();
                    }}
                    placeholder="Nhập bước tiếp theo cụ thể..."
                    autoFocus
                    className="flex-1 min-w-0 px-3 py-1.5 text-[13px] bg-white border border-lam-sang rounded-lg text-task-ink focus:outline-none focus:ring-2 focus:ring-lam-sang/30 disabled:bg-[#F4F6F9] min-h-[36px]"
                  />
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={isSavingThisNextStep}
                      onClick={() => commitNextStep(task)}
                      className="flex-1 sm:flex-initial px-3 py-1.5 text-xs font-semibold bg-task-navy hover:bg-lam-tri-tue text-white rounded-lg inline-flex items-center justify-center gap-1.5 min-h-[36px] disabled:opacity-60 transition-colors whitespace-nowrap"
                    >
                      <Check className="w-3.5 h-3.5 shrink-0" />
                      <span>{isSavingThisNextStep ? 'Đang lưu...' : 'Lưu'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={isSavingThisNextStep}
                      onClick={cancelEditNextStep}
                      className="px-3 py-1.5 text-xs font-medium text-task-muted border border-task-border rounded-lg hover:bg-[#F2F5F8] hover:text-task-ink inline-flex items-center justify-center gap-1.5 min-h-[36px] disabled:opacity-50 transition-colors whitespace-nowrap"
                    >
                      <X className="w-3.5 h-3.5 shrink-0" />
                      <span>Hủy</span>
                    </button>
                  </div>
                </div>
              ) : hasNonEmptyNextStep ? (
                <div className="flex-1 min-w-0 flex items-start gap-1.5">
                  <ArrowRight
                    className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#5D7A99]"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1 text-[12.5px] leading-snug flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                    <span className="font-medium text-task-muted">
                      Bước tiếp theo:
                    </span>
                    <span className="text-task-ink font-medium break-words">
                      {task.nextStep}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="flex-1 min-w-0 inline-flex items-center gap-1.5 text-[12px] font-medium text-[#80601E]">
                  <AlertTriangle
                    className="w-3.5 h-3.5 shrink-0 text-[#B08A42]"
                    aria-hidden="true"
                  />
                  <span>Thiếu bước tiếp theo</span>
                </div>
              )}

              {actionControlsNode}
            </div>
          ) : (
            <div className="relative flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 pt-0.5">
              {hasMetaLineItems ? (
                <div className="min-w-0 flex-1">{metadataItemsNode}</div>
              ) : (
                <span className="sr-only">Thao tác công việc</span>
              )}
              <div className="ml-auto">{actionControlsNode}</div>
            </div>
          )}
        </div>
      </article>
    );
  };

  // Determine which summary panels are active
  const showPriorityPanel =
    prioritySummary.totalAttentionCount > 0 ||
    effectiveQuickFilter === 'attention';
  const showRecentPanel =
    allPersonalRecentActivity.length > 0 || recentActivityOnly;
  const showActionSummaryStrip =
    directTasks.length > 0 && (showPriorityPanel || showRecentPanel);

  // Quick filter cards config harmonized with OverviewView & TasksView UI.6 / UI.6.2
  const quickFilterCards: Array<{
    key: MyQuickFilterCardKey;
    label: string;
    mobileLabel?: string;
    ariaBase: string;
    count: number;
    bg: string;
    border: string;
    accent: string;
    text: string;
    iconColor: string;
    icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
  }> = [
    {
      key: 'all',
      label: 'Tất cả',
      ariaBase: 'Tất cả việc của tôi',
      count: quickFilterCounts.all,
      bg: '#FFFFFF',
      border: '#D9DFE5',
      accent: '#14243B',
      text: '#14243B',
      iconColor: '#14243B',
      icon: Layers,
    },
    {
      key: 'pending_approval',
      label: 'Chờ duyệt',
      ariaBase: 'Chờ duyệt',
      count: attentionBreakdown.pendingApproval,
      bg: '#FDF7E3',
      border: '#EBD594',
      accent: '#D4A23A',
      text: '#80601E',
      iconColor: '#8A631B',
      icon: Clock3,
    },
    {
      key: 'overdue',
      label: 'Quá hạn',
      ariaBase: 'Quá hạn',
      count: quickFilterCounts.overdue,
      bg: '#FDF0F2',
      border: '#F0C5CB',
      accent: '#D46B76',
      text: '#963746',
      iconColor: '#963746',
      icon: AlertCircle,
    },
    {
      key: 'due_soon',
      label: 'Sắp đến hạn',
      mobileLabel: 'Sắp hạn',
      ariaBase: 'Sắp đến hạn',
      count: quickFilterCounts.due_soon,
      bg: '#FFF8E5',
      border: '#EBD89E',
      accent: '#D7A742',
      text: '#80601E',
      iconColor: '#8F6519',
      icon: CalendarClock,
    },
    ...(hasValidCreatedAt
      ? [
          {
            key: 'new' as const,
            label: 'Mới',
            ariaBase: 'Mới',
            count: quickFilterCounts.new,
            bg: '#EEF7F5',
            border: '#C4E0D8',
            accent: '#328578',
            text: '#1F5E54',
            iconColor: '#2D7368',
            icon: FilePlus2,
          },
        ]
      : []),
    {
      key: 'updated',
      label: 'Vừa cập nhật',
      mobileLabel: 'Cập nhật',
      ariaBase: 'Vừa cập nhật',
      count: quickFilterCounts.updated,
      bg: '#EAF3FA',
      border: '#C4DDF2',
      accent: '#4B89BD',
      text: '#315F86',
      iconColor: '#315F86',
      icon: History,
    },
    {
      key: 'attention',
      label: 'Cần chú ý',
      ariaBase: 'Cần chú ý',
      count: quickFilterCounts.attention,
      bg: '#FDF6E3',
      border: '#E6D199',
      accent: '#B08A42',
      text: '#7D5B1C',
      iconColor: '#8A631B',
      icon: Flag,
    },
  ];

  const activeMobilePanelFilterCount =
    (statusFilter !== 'all' ? 1 : 0) + (categoryFilter !== 'all' ? 1 : 0);
  const activeMobileControlsCount =
    activeMobilePanelFilterCount +
    (viewMode !== 'grouped' ? 1 : 0) +
    (sortMode !== 'priority' ? 1 : 0);

  return (
    <div className="space-y-3 sm:space-y-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:pb-0">
      {/* 1. Compact Personal Header (single row on Mobile, full action bar on Desktop) */}
      <header className="flex items-start sm:items-end justify-between gap-2 sm:gap-3">
        <div className="min-w-0 space-y-0.5">
          <h1 className="text-[20px] sm:text-[26px] font-bold text-task-ink tracking-[-0.02em] leading-tight">
            Việc của tôi
          </h1>
          <p className="text-[11.5px] sm:text-[13.5px] text-task-muted leading-snug">
            <strong className="font-mono-tabular font-semibold text-task-ink">
              {directTasks.length}
            </strong>{' '}
            <span className="sm:hidden">việc · </span>
            <span className="hidden sm:inline">việc được giao cho </span>
            <span className="font-medium text-task-ink">
              {officialDisplayName}
            </span>
            <span className="mx-1 sm:mx-1.5 text-[#CBD3DC]" aria-hidden="true">
              ·
            </span>
            <span
              className={
                quickFilterCounts.attention > 0
                  ? 'font-medium text-[#80601E]'
                  : 'text-task-muted'
              }
            >
              <span className="font-mono-tabular font-semibold">
                {quickFilterCounts.attention}
              </span>{' '}
              <span className="sm:hidden">cần chú ý</span>
              <span className="hidden sm:inline">việc cần chú ý</span>
            </span>
          </p>
        </div>

        {onNavigateToTasks && (
          <button
            type="button"
            onClick={onNavigateToTasks}
            aria-label="Danh sách công việc"
            className="inline-flex items-center justify-center gap-1 sm:gap-1.5 px-2.5 sm:px-3.5 py-2 rounded-xl border border-task-border bg-white hover:bg-[#F5F7FA] hover:border-[#BFC8D3] text-task-ink text-xs sm:text-[13px] font-semibold transition-colors whitespace-nowrap shrink-0 min-h-[38px]"
          >
            <span className="sm:hidden">Công việc</span>
            <span className="hidden sm:inline">Danh sách công việc</span>
            <ArrowRight className="w-3.5 h-3.5 shrink-0 text-task-muted" />
          </button>
        )}
      </header>

      {/* 2. Pastel Quick Filter Strip + Conditional Deadline Note + Collapsible Mobile Attention Breakdown */}
      {directTasks.length > 0 && (
        <div className="space-y-2">
          <section
            aria-label="Bộ lọc nhanh việc của tôi"
            className={`grid gap-1.5 sm:gap-2.5 ${
              quickFilterCards.length <= 6
                ? 'grid-cols-3 lg:grid-cols-6'
                : 'grid-cols-2 sm:grid-cols-4'
            }`}
          >
            {quickFilterCards.map((card) => {
              const isSelected =
                card.key === 'pending_approval'
                  ? !recentActivityOnly &&
                    effectiveQuickFilter === 'all' &&
                    statusFilter === 'Chờ duyệt'
                  : card.key === 'all'
                  ? !recentActivityOnly &&
                    effectiveQuickFilter === 'all' &&
                    statusFilter !== 'Chờ duyệt'
                  : !recentActivityOnly && effectiveQuickFilter === card.key;
              const Icon = card.icon;

              return (
                <button
                  key={card.key}
                  type="button"
                  onClick={() => handleSelectQuickFilter(card.key)}
                  aria-pressed={isSelected}
                  aria-label={`${card.ariaBase}: ${card.count} công việc`}
                  style={{
                    backgroundColor: card.bg,
                    borderColor: isSelected ? '#14243B' : card.border,
                  }}
                  className={`group relative overflow-hidden rounded-xl border text-left transition-[transform,border-color,box-shadow] duration-150 hover:-translate-y-[1px] hover:shadow-[0_8px_18px_-14px_rgba(20,36,63,0.22)] focus-visible:outline-2 focus-visible:outline-lam-sang min-w-0 flex flex-col justify-between ${
                    isSelected
                      ? 'ring-1 ring-task-navy shadow-[0_4px_12px_-6px_rgba(20,36,59,0.24)]'
                      : 'shadow-[0_1px_2px_rgba(20,36,59,0.03)]'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="block h-[2.5px] w-full shrink-0"
                    style={{
                      backgroundColor: isSelected ? '#14243B' : card.accent,
                    }}
                  />
                  <div className="px-2 py-1.5 sm:px-3 sm:py-2.5 flex flex-col justify-between gap-1 sm:gap-1.5">
                    <div className="flex items-center justify-between gap-1.5 min-w-0">
                      <span
                        style={{ color: card.text }}
                        className="text-[11px] sm:text-[12px] font-semibold leading-tight sm:truncate"
                      >
                        {card.mobileLabel ? (
                          <>
                            <span className="sm:hidden">{card.mobileLabel}</span>
                            <span className="hidden sm:inline">{card.label}</span>
                          </>
                        ) : (
                          card.label
                        )}
                      </span>
                      <Icon
                        style={{ color: card.iconColor }}
                        className="hidden sm:block w-3.5 h-3.5 shrink-0 opacity-80"
                      />
                    </div>
                    <div
                      style={{ color: card.text }}
                      className={`text-[18px] sm:text-[22px] leading-none font-bold font-mono-tabular tracking-tight tabular-nums ${
                        card.key !== 'all' && card.count === 0 ? 'opacity-65' : ''
                      }`}
                    >
                      {card.count}
                    </div>
                  </div>
                </button>
              );
            })}
          </section>

          {/* Conditional Deadline Note: strictly rendered ONLY when 0 personal tasks have a valid dueDate */}
          {!hasActiveDueDates && (
            <p className="flex items-center gap-1.5 px-1 text-[11.5px] sm:text-xs text-task-muted leading-snug">
              <Info
                className="w-3.5 h-3.5 text-[#8A94A3] shrink-0"
                aria-hidden="true"
              />
              <span>Chưa đặt hạn cho các công việc</span>
            </p>
          )}

          {/* Collapsible Mobile / Inline Desktop Breakdown when "Cần chú ý" quick filter is active */}
          {!recentActivityOnly &&
            effectiveQuickFilter === 'attention' &&
            attentionBreakdownItems.length > 0 && (() => {
              const isAttentionNarrowed =
                personalTreeResult.matchedTaskCount !== attentionBreakdown.total;
              return (
                <div className="rounded-lg bg-[#FDF6E3]/75 border border-[#E6D199] text-[11.5px] text-[#7D5B1C]">
                  {/* Mobile (< sm): Compact 1-line summary + expandable reason toggle */}
                  <div className="sm:hidden">
                    <button
                      type="button"
                      onClick={() => setAttentionDetailsExpanded((v) => !v)}
                      aria-expanded={attentionDetailsExpanded}
                      className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left min-h-[34px]"
                    >
                      <span className="min-w-0 font-semibold leading-snug tabular-nums">
                        {attentionBreakdown.total} việc cần chú ý
                        {isAttentionNarrowed ? ' của tôi' : ''}
                      </span>
                      <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-[#8A631B] whitespace-nowrap shrink-0">
                        <span>Lý do</span>
                        <ChevronDown
                          className={`w-3.5 h-3.5 shrink-0 transition-transform duration-150 ${
                            attentionDetailsExpanded ? 'rotate-180' : ''
                          }`}
                          aria-hidden="true"
                        />
                      </span>
                    </button>
                    {isAttentionNarrowed && (
                      <div className="px-2.5 pb-1.5 -mt-0.5 text-[11px] text-[#8E7136] tabular-nums">
                        Đang xem {personalTreeResult.matchedTaskCount}/
                        {directTasks.length} việc theo bộ lọc
                      </div>
                    )}
                    {attentionDetailsExpanded && (
                      <div className="px-2.5 pb-2 pt-1.5 border-t border-[#E6D199]/70 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] leading-snug">
                        {attentionBreakdownItems.map((b, idx) => (
                          <React.Fragment key={b.key}>
                            {idx > 0 && (
                              <span
                                className="text-[#CBB67E]"
                                aria-hidden="true"
                              >
                                ·
                              </span>
                            )}
                            <span className="tabular-nums">
                              {b.label} ({b.count})
                            </span>
                          </React.Fragment>
                        ))}
                        <span className="text-[#9A7E44]">
                          (một việc có thể có nhiều cảnh báo)
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Desktop & Tablet (sm+): Preserved inline breakdown + scope note if narrowed */}
                  <div className="hidden sm:flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5">
                    <span className="font-semibold">
                      Gồm {attentionBreakdown.total} việc cần chú ý
                      {isAttentionNarrowed ? ' của tôi' : ''}:
                    </span>
                    {attentionBreakdownItems.map((b, idx) => (
                      <React.Fragment key={b.key}>
                        {idx > 0 && (
                          <span className="text-[#CBB67E]" aria-hidden="true">
                            ·
                          </span>
                        )}
                        <span className="tabular-nums">
                          {b.label} ({b.count})
                        </span>
                      </React.Fragment>
                    ))}
                    <span className="text-[#9A7E44]">
                      (một việc có thể có nhiều cảnh báo)
                    </span>
                    {isAttentionNarrowed && (
                      <span className="text-[#8E7136] font-medium tabular-nums">
                        · Đang xem {personalTreeResult.matchedTaskCount}/
                        {directTasks.length} việc theo bộ lọc
                      </span>
                    )}
                  </div>
                </div>
              );
            })()}
        </div>
      )}

      {/* 3. Action-First Summary Strip: Synchronized "Cần xử lý trước" & "Cập nhật liên quan đến tôi" */}
      {showActionSummaryStrip && (
        <div
          className={`grid grid-cols-1 gap-3 items-start ${
            showPriorityPanel && showRecentPanel ? 'lg:grid-cols-2' : ''
          }`}
        >
          {showPriorityPanel && (
            <PriorityTasksPanel
              items={prioritySummary.items}
              totalAttentionCount={prioritySummary.totalAttentionCount}
              isViewingAllPriority={
                !recentActivityOnly && effectiveQuickFilter === 'attention'
              }
              onViewAllPriority={handleViewAllPriority}
              onExitViewAllPriority={handleExitViewAllPriority}
              onSelectTask={onSelectTask}
            />
          )}

          {showRecentPanel && (
            <RecentUpdatesPanel
              title="Cập nhật liên quan đến tôi"
              ariaLabel="Cập nhật liên quan đến tôi trong 48 giờ"
              exitLabel="Quay lại tất cả"
              compactLayout={showPriorityPanel && showRecentPanel}
              items={topPersonalRecentActivity}
              totalRecentCount={allPersonalRecentActivity.length}
              isViewingAllRecent={recentActivityOnly}
              onViewAllRecent={handleViewAllRecent}
              onExitViewAllRecent={handleExitViewAllRecent}
              onSelectTask={onSelectTask}
            />
          )}
        </div>
      )}

      {/* Viewer Read-Only Notice */}
      {currentUser.role === 'viewer' && (
        <div className="bg-white border border-task-border rounded-xl px-4 py-3 text-xs sm:text-[13px] text-task-ink flex items-start gap-2.5">
          <Info className="w-4 h-4 text-[#1D5B9B] shrink-0 mt-0.5" />
          <span>
            Tài khoản của bạn đang ở chế độ <strong>Chỉ đọc</strong>. Bạn có thể
            theo dõi tiến độ toàn bộ đầu việc dự án tại mục{' '}
            <strong>Công việc</strong>, nhưng chưa thể chỉnh sửa dữ liệu.
          </span>
        </div>
      )}

      {/* 4. Search, Status/Category Filters, View Mode & Sort Toolbar (Clean 1-Row Mobile + Full Desktop) */}
      {directTasks.length > 0 && (
        <section
          aria-label="Tìm kiếm, lọc và sắp xếp việc của tôi"
          className="bg-white border border-task-border rounded-xl p-2 sm:px-4 sm:py-3 shadow-[0_1px_2px_rgba(20,36,59,0.03)]"
        >
          {/* Mobile (< sm) Clean 1-Row Search + Filter Trigger + Expandable Full-Width Options Panel */}
          <div className="sm:hidden">
            <div className="flex items-center gap-2">
              <div className="relative flex-1 min-w-0">
                <Search
                  className="w-4 h-4 text-task-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Tìm việc của tôi..."
                  aria-label="Tìm kiếm việc của tôi"
                  className="w-full min-w-0 pl-9 pr-8 py-2 text-sm bg-[#F7F8FA] border border-task-border rounded-lg text-task-ink placeholder:text-[#8A96A6] focus:outline-none focus:bg-white focus:border-lam-sang focus:ring-2 focus:ring-lam-sang/25 min-h-[44px]"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Xóa từ khóa tìm kiếm"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1.5 text-task-muted hover:text-task-ink"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <button
                ref={mobileFilterBtnRef}
                type="button"
                onClick={() => setMobileFilterOpen((v) => !v)}
                aria-expanded={mobileFilterOpen}
                aria-controls="mobile-my-tasks-filter-panel"
                aria-label={
                  mobileFilterOpen
                    ? 'Đóng bộ lọc việc của tôi'
                    : 'Mở bộ lọc việc của tôi'
                }
                className={`inline-flex items-center justify-center gap-1.5 px-3.5 min-h-[44px] text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                  mobileFilterOpen || activeMobileControlsCount > 0
                    ? 'bg-lam-sang-soft border-lam-sang/45 text-lam-sang-ink'
                    : 'bg-white border-task-border text-task-ink hover:bg-[#F7F8FA]'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
                <span>Lọc</span>
                {activeMobileControlsCount > 0 && (
                  <span className="font-mono-tabular text-[11px] font-bold px-1.5 py-0.5 rounded-md bg-lam-sang text-white leading-none">
                    {activeMobileControlsCount}
                  </span>
                )}
              </button>
            </div>

            {mobileFilterOpen && (
              <div
                id="mobile-my-tasks-filter-panel"
                className="mt-2.5 pt-3 border-t border-task-border-subtle space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-task-ink">
                    Bộ lọc &amp; hiển thị
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileFilterOpen(false);
                      mobileFilterBtnRef.current?.focus();
                    }}
                    aria-label="Đóng bộ lọc"
                    className="inline-flex items-center gap-1 px-2 min-h-[32px] rounded-lg text-xs font-medium text-task-muted hover:text-task-ink hover:bg-[#F2F5F8] transition-colors"
                  >
                    <span>Đóng</span>
                    <X className="w-3.5 h-3.5 shrink-0" />
                  </button>
                </div>

                <div className="space-y-2.5">
                  {/* View Mode Toggle: full-width, zero truncation */}
                  <div>
                    <span className="block text-[11px] font-medium text-task-muted mb-1">
                      Chế độ xem
                    </span>
                    <div
                      role="group"
                      aria-label="Chế độ hiển thị"
                      className="grid grid-cols-2 p-0.5 rounded-lg bg-[#F2F5F8] border border-[#E2E7EC]"
                    >
                      <button
                        type="button"
                        onClick={() => setViewMode('grouped')}
                        aria-pressed={viewMode === 'grouped'}
                        className={`px-2.5 py-2 text-xs rounded-md transition-colors min-h-[40px] whitespace-nowrap ${
                          viewMode === 'grouped'
                            ? 'bg-white text-task-ink font-semibold shadow-xs'
                            : 'text-task-muted font-medium hover:text-task-ink'
                        }`}
                      >
                        Theo nhóm
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewMode('flat')}
                        aria-pressed={viewMode === 'flat'}
                        className={`px-2.5 py-2 text-xs rounded-md transition-colors min-h-[40px] whitespace-nowrap ${
                          viewMode === 'flat'
                            ? 'bg-white text-task-ink font-semibold shadow-xs'
                            : 'text-task-muted font-medium hover:text-task-ink'
                        }`}
                      >
                        Danh sách ưu tiên
                      </button>
                    </div>
                  </div>

                  {/* Sort Select */}
                  <div>
                    <label
                      htmlFor="mobile-my-tasks-sort"
                      className="block text-[11px] font-medium text-task-muted mb-1"
                    >
                      Sắp xếp
                    </label>
                    <select
                      id="mobile-my-tasks-sort"
                      aria-label="Sắp xếp công việc"
                      value={sortMode}
                      onChange={(e) =>
                        setSortMode(e.target.value as TaskSortMode)
                      }
                      className="w-full px-3 py-2 text-[13px] font-medium rounded-lg border border-task-border bg-white text-task-ink focus:outline-none focus:ring-2 focus:ring-lam-sang/25 min-h-[44px]"
                    >
                      <option value="priority">Cần xử lý trước</option>
                      <option value="recent">Cập nhật gần nhất</option>
                      <option value="code">Theo mã công việc</option>
                    </select>
                  </div>

                  {/* Status Select */}
                  <div>
                    <label
                      htmlFor="mobile-my-tasks-status"
                      className="block text-[11px] font-medium text-task-muted mb-1"
                    >
                      Trạng thái
                    </label>
                    <select
                      id="mobile-my-tasks-status"
                      aria-label="Lọc theo trạng thái"
                      value={statusFilter}
                      onChange={(e) =>
                        setStatusFilter(e.target.value as StatusFilterValue)
                      }
                      className={`w-full px-3 py-2 text-[13px] rounded-lg border focus:outline-none focus:ring-2 focus:ring-lam-sang/25 min-h-[44px] transition-colors ${
                        statusFilter !== 'all'
                          ? 'bg-[#EDF4FB] border-[#B4D0EC] text-task-ink font-medium'
                          : 'bg-white border-task-border text-task-ink'
                      }`}
                    >
                      <option value="all">Tất cả trạng thái</option>
                      {ALL_STATUSES.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                      {hasUnsetStatus && (
                        <option value="__unset__">Thiếu trạng thái</option>
                      )}
                    </select>
                  </div>

                  {/* Category Select */}
                  <div>
                    <label
                      htmlFor="mobile-my-tasks-category"
                      className="block text-[11px] font-medium text-task-muted mb-1"
                    >
                      Hạng mục
                    </label>
                    <select
                      id="mobile-my-tasks-category"
                      aria-label="Lọc theo hạng mục"
                      value={categoryFilter}
                      onChange={(e) => setCategoryFilter(e.target.value)}
                      className={`w-full px-3 py-2 text-[13px] rounded-lg border focus:outline-none focus:ring-2 focus:ring-lam-sang/25 min-h-[44px] transition-colors ${
                        categoryFilter !== 'all'
                          ? 'bg-[#EEF7F5] border-[#B4DDD4] text-task-ink font-medium'
                          : 'bg-white border-task-border text-task-ink'
                      }`}
                    >
                      <option value="all">Tất cả hạng mục</option>
                      {sortedCategories.map((cat) => (
                        <option key={cat.id} value={cat.id}>
                          {cat.name}
                          {!cat.isActive ? ' (Ngừng dùng)' : ''}
                        </option>
                      ))}
                      <option value="__uncategorized__">
                        Chưa phân hạng mục
                      </option>
                    </select>
                  </div>

                  {/* Quick Expand/Collapse Utility inside panel */}
                  {viewMode === 'grouped' && groupsWithMyChildren.length > 0 && (
                    <button
                      type="button"
                      onClick={toggleExpandAll}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-task-ink bg-[#F8FAFC] hover:bg-[#F0F3F7] border border-task-border rounded-lg min-h-[40px] whitespace-nowrap transition-colors"
                    >
                      {allExpanded ? (
                        <>
                          <ChevronsDownUp className="w-3.5 h-3.5 shrink-0 text-task-muted" />
                          <span>Thu gọn tất cả</span>
                        </>
                      ) : (
                        <>
                          <ChevronsUpDown className="w-3.5 h-3.5 shrink-0 text-task-muted" />
                          <span>Mở rộng tất cả</span>
                        </>
                      )}
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-task-border-subtle">
                  {hasActiveFilter ? (
                    <button
                      type="button"
                      onClick={resetFilters}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#B9382C] bg-[#FEF2F2] border border-[#F3C6C6] rounded-lg min-h-[44px]"
                    >
                      <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                      <span>Xóa lọc</span>
                    </button>
                  ) : (
                    <span className="text-[11.5px] text-task-muted">
                      Đang hiện toàn bộ việc của tôi
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setMobileFilterOpen(false);
                      mobileFilterBtnRef.current?.focus();
                    }}
                    className="px-4 py-2 text-xs font-semibold bg-task-navy text-white rounded-lg min-h-[44px]"
                  >
                    Áp dụng
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Tablet & Desktop (sm+) Full Search, Filters, View Mode & Sort */}
          <div className="hidden sm:block space-y-2.5">
            {/* Row 1: Search + Compact Status & Category Selects */}
            <div className="flex flex-col lg:flex-row lg:items-center gap-2">
              <div className="relative flex-1 min-w-0">
                <Search
                  className="w-4 h-4 text-task-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Tìm mã, tên việc, tên nhóm cha, bước tiếp theo..."
                  aria-label="Tìm kiếm việc của tôi"
                  className="w-full min-w-0 pl-9 pr-8 py-2 text-[13px] bg-[#F7F8FA] border border-task-border rounded-lg text-task-ink placeholder:text-[#8A96A6] focus:outline-none focus:bg-white focus:border-lam-sang focus:ring-2 focus:ring-lam-sang/25 min-h-[38px]"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Xóa từ khóa tìm kiếm"
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-task-muted hover:text-task-ink"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 lg:flex lg:items-center gap-2 shrink-0">
                <select
                  aria-label="Lọc theo trạng thái"
                  value={statusFilter}
                  onChange={(e) =>
                    setStatusFilter(e.target.value as StatusFilterValue)
                  }
                  className={`w-full lg:w-auto px-3 py-2 text-xs sm:text-[13px] rounded-lg border focus:outline-none focus:ring-2 focus:ring-lam-sang/25 min-h-[38px] transition-colors ${
                    statusFilter !== 'all'
                      ? 'bg-[#EDF4FB] border-[#B4D0EC] text-task-ink font-medium'
                      : 'bg-white border-task-border text-task-ink hover:border-[#BFC8D3]'
                  }`}
                >
                  <option value="all">Tất cả trạng thái</option>
                  {ALL_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                  {hasUnsetStatus && (
                    <option value="__unset__">Thiếu trạng thái</option>
                  )}
                </select>

                <select
                  aria-label="Lọc theo hạng mục"
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  className={`w-full lg:w-auto px-3 py-2 text-xs sm:text-[13px] rounded-lg border focus:outline-none focus:ring-2 focus:ring-lam-sang/25 min-h-[38px] transition-colors ${
                    categoryFilter !== 'all'
                      ? 'bg-[#EEF7F5] border-[#B4DDD4] text-task-ink font-medium'
                      : 'bg-white border-task-border text-task-ink hover:border-[#BFC8D3]'
                  }`}
                >
                  <option value="all">Tất cả hạng mục</option>
                  {sortedCategories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name}
                      {!cat.isActive ? ' (Ngừng dùng)' : ''}
                    </option>
                  ))}
                  <option value="__uncategorized__">Chưa phân hạng mục</option>
                </select>
              </div>
            </div>

            {/* Row 2: View Mode Switch + Sort Select + Expand/Collapse All + Reset */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#F0F3F6]">
              {/* View Mode Toggle */}
              <div
                role="group"
                aria-label="Chế độ hiển thị"
                className="inline-flex items-center p-0.5 rounded-lg bg-[#F2F5F8] border border-[#E2E7EC]"
              >
                <button
                  type="button"
                  onClick={() => setViewMode('grouped')}
                  aria-pressed={viewMode === 'grouped'}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-semibold transition-colors min-h-[32px] whitespace-nowrap ${
                    viewMode === 'grouped'
                      ? 'bg-white text-task-ink shadow-[0_1px_2px_rgba(20,36,59,0.08)]'
                      : 'text-task-muted hover:text-task-ink'
                  }`}
                >
                  <FolderTree className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Theo nhóm công việc</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('flat')}
                  aria-pressed={viewMode === 'flat'}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-semibold transition-colors min-h-[32px] whitespace-nowrap ${
                    viewMode === 'flat'
                      ? 'bg-white text-task-ink shadow-[0_1px_2px_rgba(20,36,59,0.08)]'
                      : 'text-task-muted hover:text-task-ink'
                  }`}
                >
                  <List className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Danh sách ưu tiên</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Sắp xếp công việc"
                  value={sortMode}
                  onChange={(e) => setSortMode(e.target.value as TaskSortMode)}
                  className="px-2.5 py-1.5 text-xs font-medium bg-white border border-task-border rounded-lg text-task-ink hover:border-[#BFC8D3] focus:outline-none focus:ring-2 focus:ring-lam-sang/25 min-h-[34px]"
                >
                  <option value="priority">Cần xử lý trước</option>
                  <option value="recent">Cập nhật gần nhất</option>
                  <option value="code">Theo mã công việc</option>
                </select>

                {viewMode === 'grouped' && groupsWithMyChildren.length > 0 && (
                  <button
                    type="button"
                    onClick={toggleExpandAll}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-task-ink bg-white hover:bg-[#F5F7FA] border border-task-border rounded-lg min-h-[34px] whitespace-nowrap transition-colors"
                  >
                    {allExpanded ? (
                      <>
                        <ChevronsDownUp className="w-3.5 h-3.5 shrink-0 text-task-muted" />
                        <span>Thu gọn tất cả</span>
                      </>
                    ) : (
                      <>
                        <ChevronsUpDown className="w-3.5 h-3.5 shrink-0 text-task-muted" />
                        <span>Mở rộng tất cả</span>
                      </>
                    )}
                  </button>
                )}

                {hasActiveFilter && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-[#B9382C] bg-[#FEF2F2] hover:bg-[#FCE4E4] border border-[#F3C6C6] rounded-lg min-h-[34px] whitespace-nowrap transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                    <span>Xóa lọc</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Subtle Count & Active Filter Strip */}
      {directTasks.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-[11.5px] sm:text-xs text-task-muted">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="tabular-nums">
              Hiển thị{' '}
              <strong className="font-mono-tabular font-semibold text-task-ink">
                {personalTreeResult.matchedTaskCount}/{directTasks.length}
              </strong>{' '}
              việc của tôi
              {viewMode === 'grouped' &&
                personalTreeResult.groups.length > 0 && (
                  <> · {personalTreeResult.groups.length} nhóm</>
                )}
              {viewMode === 'flat' && (
                <span className="sm:hidden text-[#526071]">
                  {' '}
                  · Danh sách ưu tiên
                </span>
              )}
              {sortMode !== 'priority' && (
                <span className="sm:hidden text-[#526071]">
                  {' '}
                  · {sortMode === 'recent' ? 'Cập nhật gần nhất' : 'Theo mã'}
                </span>
              )}
            </span>

            {recentActivityOnly && (
              <button
                type="button"
                onClick={handleExitViewAllRecent}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#EDF4FB] border border-[#C6DCF2] text-[#1D5B9B] font-semibold text-[11.5px]"
              >
                <span>Cập nhật trong 48 giờ</span>
                <X className="w-3 h-3 shrink-0" />
              </button>
            )}

            {!recentActivityOnly && effectiveQuickFilter !== 'all' && (
              <button
                type="button"
                onClick={() => setQuickFilter('all')}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border font-semibold text-[11.5px] ${QUICK_FILTER_CHIP_LABELS[effectiveQuickFilter].toneClass}`}
              >
                <span>
                  Lọc: {QUICK_FILTER_CHIP_LABELS[effectiveQuickFilter].label}
                </span>
                <X className="w-3 h-3 shrink-0" />
              </button>
            )}
          </div>

          {hasActiveFilter && !mobileFilterOpen && (
            <button
              type="button"
              onClick={resetFilters}
              className="sm:hidden inline-flex items-center gap-1 px-2 py-1 text-[11.5px] font-semibold text-[#B9382C] bg-[#FEF2F2] border border-[#F3C6C6] rounded-lg min-h-[28px] whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3 h-3 shrink-0" />
              <span>Xóa lọc</span>
            </button>
          )}

          <div className="hidden sm:flex items-center gap-3 text-[11.5px] text-task-muted">
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-[#C94A3F]" aria-hidden="true" />
              <span>Quá hạn</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-[#D4952B]" aria-hidden="true" />
              <span>Sắp hạn / thiếu bước</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-[#1D5B9B]" aria-hidden="true" />
              <span>Mới / cập nhật</span>
            </span>
          </div>
        </div>
      )}

      {/* 5. Main Personal Task List (Grouped View or Flat Priority List) */}
      <section
        aria-label="Danh sách công việc phụ trách"
        className="space-y-2.5 sm:space-y-3"
      >
        {directTasks.length === 0 ? (
          <div className="bg-white border border-task-border rounded-xl px-4 py-8 text-center space-y-3.5 shadow-[0_1px_2px_rgba(20,36,59,0.03)]">
            <div className="space-y-1.5 max-w-md mx-auto">
              <p className="text-sm sm:text-base font-semibold text-task-ink">
                Bạn chưa được giao đầu việc riêng nào
              </p>
              <p className="text-xs sm:text-[13px] text-task-muted leading-relaxed">
                {currentUser.role === 'viewer'
                  ? 'Hiện bạn đang ở chế độ Chỉ đọc. Bạn vẫn có thể theo dõi toàn bộ dự án tại mục Tổng quan hoặc Công việc.'
                  : currentUser.role === 'admin' ||
                    currentUser.role === 'moderator'
                  ? 'Bạn có thể theo dõi và cập nhật toàn bộ đầu việc tại mục Công việc, hoặc tự phân công mình vào các công việc cần phụ trách.'
                  : 'Khi người quản trị xác nhận giao việc cho tài khoản của bạn, các đầu việc và bước tiếp theo sẽ hiện tại đây.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {onNavigateToTasks && (
                <button
                  type="button"
                  onClick={onNavigateToTasks}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-task-navy text-white rounded-lg hover:bg-lam-tri-tue transition-colors min-h-[38px]"
                >
                  <span>Xem tất cả công việc dự án</span>
                  <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                </button>
              )}
              {collectiveOnlyTasks.length > 0 && !showGroupTasks && (
                <button
                  type="button"
                  onClick={() => setShowGroupTasks(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold border border-task-border text-task-ink bg-white rounded-lg hover:bg-[#F5F7FA] transition-colors min-h-[38px]"
                >
                  <Users className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    Xem việc chung của nhóm ({collectiveOnlyTasks.length})
                  </span>
                </button>
              )}
            </div>
          </div>
        ) : personalTreeResult.matchedTaskCount === 0 ? (
          <div className="bg-white border border-task-border rounded-xl px-4 py-7 text-center space-y-3">
            <p className="text-sm font-semibold text-task-ink">
              Không tìm thấy công việc phù hợp bộ lọc hiện tại
            </p>
            <button
              type="button"
              onClick={resetFilters}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-task-navy text-white rounded-lg hover:bg-lam-tri-tue transition-colors min-h-[38px]"
            >
              <RotateCcw className="w-3.5 h-3.5 shrink-0" />
              <span>Hiển thị lại tất cả việc của tôi</span>
            </button>
          </div>
        ) : viewMode === 'grouped' ? (
          <div className="space-y-2 sm:space-y-3">
            {personalTreeResult.groups.map((group) => {
              const hasChildren = group.children.length > 0;
              const isExpanded = getIsGroupExpanded(
                group.parent.id,
                hasChildren,
                group.autoExpand
              );
              const parentEffectiveCategory = getEffectiveCategory(
                group.parent,
                activeTasks,
                categories
              );

              return (
                <div
                  key={group.parent.id}
                  className="bg-white border border-task-border rounded-xl shadow-[0_1px_2px_rgba(20,36,59,0.03)] overflow-visible"
                >
                  {group.isContextOnlyParent
                    ? renderContextualParentHeader(group, isExpanded)
                    : renderActionableTaskRow(group.parent, {
                        variant: 'parent',
                        group,
                        isExpanded,
                        isOrphan: Boolean(group.isOrphanChildGroup),
                      })}

                  {hasChildren && isExpanded && (
                    <div>
                      {group.children.map((child, idx) =>
                        renderActionableTaskRow(child, {
                          variant: 'child',
                          isLastChild: idx === group.children.length - 1,
                          parentEffectiveCategory,
                        })
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="space-y-2.5">
            {personalTreeResult.flatTasks.map((task) =>
              renderActionableTaskRow(task, { variant: 'flat' })
            )}
          </div>
        )}
      </section>

      {/* 6. Preserved Collapsible "Việc chung của nhóm" Section (Never mixed into personal counters) */}
      <section
        className="pt-3 border-t border-task-border space-y-2.5"
        aria-label="Việc chung của nhóm"
      >
        <button
          type="button"
          onClick={() => setShowGroupTasks((v) => !v)}
          aria-expanded={showGroupTasks}
          className="w-full rounded-xl border border-task-border bg-white hover:bg-[#FAFBFD] px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors min-h-[52px]"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-lg bg-[#F2F5F8] border border-[#E2E7EC] text-[#1D5B9B] flex items-center justify-center shrink-0">
              <Users className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <div className="text-xs sm:text-[13.5px] font-semibold text-task-ink flex items-center gap-1.5">
                <span>
                  Việc chung của nhóm (
                  <span className="font-mono-tabular">
                    {collectiveOnlyTasks.length}
                  </span>
                  )
                </span>
              </div>
              <p className="text-[11.5px] text-task-muted truncate">
                Việc gắn nhãn tập thể chưa gán riêng — tách biệt khỏi bộ lọc và số liệu cá nhân
              </p>
            </div>
          </div>

          <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#1D5B9B] whitespace-nowrap shrink-0">
            <span>{showGroupTasks ? 'Thu gọn' : 'Mở xem'}</span>
            <ChevronDown
              className={`w-4 h-4 transition-transform ${
                showGroupTasks ? 'rotate-180' : ''
              }`}
            />
          </span>
        </button>

        {showGroupTasks && (
          <div className="space-y-2.5">
            {sortedGroupTasks.length === 0 ? (
              <div className="bg-white border border-task-border rounded-xl px-4 py-4 text-center text-xs text-task-muted">
                Không có việc chung nào ngoài danh sách việc bạn đang trực tiếp phụ trách.
              </div>
            ) : (
              sortedGroupTasks.map((task) =>
                renderActionableTaskRow(task, { variant: 'collective' })
              )
            )}
          </div>
        )}
      </section>
    </div>
  );
};
