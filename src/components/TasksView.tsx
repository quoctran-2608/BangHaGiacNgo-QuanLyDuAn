import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArrowUp,
  BookOpen,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Clock3,
  ExternalLink,
  FileCheck2,
  FilePlus2,
  Flag,
  History,
  Info,
  Layers,
  Library,
  Link2Off,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { CategoryItem, ProjectMember, TaskItem } from '../types/project';
import {
  ALL_STATUSES,
  canUserCreateSubtask,
  computeParentProgress,
  formatShortDate,
  getDocumentDisplayLabel,
  getDocumentSourceLabel,
  getEffectiveCategory,
  getOfficialMemberDisplayName,
  getTaskDataReviewSummary,
  isB1TestTask,
  resolveParentExpandedState,
  resolveTaskAssignees,
} from '../utils/taskHelpers';
import {
  buildFilteredTaskTree,
  computeAttentionBreakdown,
  computeTaskQuickFilterCounts,
  evaluateTaskSignals,
  hasAnyValidDueDate,
  matchesTaskQuickFilter,
  summarizeChildGroupSignals,
  type TaskQuickFilterKey,
  type TaskSignals,
} from '../utils/taskSignals';
import {
  buildSortedFlatTaskList,
  compareTasksByNaturalCode,
  getRecentActivityTasks,
  hasAnyValidCreatedAt,
  isTaskInRecentActivity,
  normalizeVietnameseSearchText,
  sortFilteredTaskGroups,
  type TaskSortMode,
  type TaskViewMode,
} from '../utils/taskActivity';
import { isReplacedTemporaryAccountEmail } from '../utils/memberMapping';
import { CategoryChip } from './CategoryChip';
import { RecentUpdatesPanel } from './RecentUpdatesPanel';
import { ReviewBadge } from './ReviewBadge';
import { StatusBadge } from './StatusBadge';

interface TasksViewProps {
  tasks: TaskItem[];
  categories: CategoryItem[];
  currentUser: ProjectMember;
  members?: ProjectMember[];
  directoryUnavailable?: boolean;
  initialStatusFilter?: string;
  initialCategoryFilter?: string;
  initialReviewOnly?: boolean;
  initialOverdueOnly?: boolean;
  initialQuickFilter?: TaskQuickFilterKey;
  initialViewMode?: TaskViewMode;
  initialSortMode?: TaskSortMode;
  initialRecentActivityOnly?: boolean;
  initialFocusParentId?: string;
  /** Optional deterministic clock reference (primarily for tests) */
  referenceDate?: Date;
  onSelectTask: (taskId: string) => void;
  onOpenNewTask: (defaultParentId?: string | null) => void;
  onNavigateToDocuments?: () => void;
}

const DESKTOP_GRID_COLS =
  'lg:grid lg:grid-cols-[minmax(0,45fr)_minmax(116px,14fr)_minmax(110px,15fr)_minmax(130px,17fr)_minmax(76px,9fr)] lg:items-center lg:gap-3 xl:gap-4';

function formatUnboxedTaskCode(displayCode: string, isChild: boolean): string {
  if (isChild || displayCode.includes('.')) {
    return displayCode;
  }
  return `${displayCode}.`;
}

type QuickFilterCardKey = TaskQuickFilterKey | 'pending_approval';

interface QuickFilterCardMeta {
  key: QuickFilterCardKey;
  label: string;
  mobileLabel?: string;
  ariaBase: string;
  description: string;
  bg: string;
  border: string;
  accent: string;
  text: string;
  iconColor: string;
  icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
}

const QUICK_FILTER_ITEMS: QuickFilterCardMeta[] = [
  {
    key: 'all',
    label: 'Tất cả',
    ariaBase: 'Tất cả công việc',
    description: 'Hiển thị toàn bộ công việc đang theo dõi',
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
    description: 'Công việc đang ở trạng thái Chờ duyệt',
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
    description: 'Công việc chưa hoàn thành đã quá hạn xử lý (giờ Việt Nam)',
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
    description: 'Công việc đến hạn hôm nay hoặc trong 3 ngày tới',
    bg: '#FFF8E5',
    border: '#EBD89E',
    accent: '#D7A742',
    text: '#80601E',
    iconColor: '#8F6519',
    icon: CalendarClock,
  },
  {
    key: 'new',
    label: 'Mới',
    ariaBase: 'Mới',
    description: 'Công việc mới tạo trong 48 giờ gần đây',
    bg: '#EEF7F5',
    border: '#C4E0D8',
    accent: '#328578',
    text: '#1F5E54',
    iconColor: '#2D7368',
    icon: FilePlus2,
  },
  {
    key: 'updated',
    label: 'Vừa cập nhật',
    mobileLabel: 'Cập nhật',
    ariaBase: 'Vừa cập nhật',
    description: 'Công việc có cập nhật mới trong 48 giờ gần đây',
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
    description: 'Quá hạn, sắp đến hạn, thiếu bước tiếp theo, chờ duyệt hoặc cần rà soát',
    bg: '#FDF6E3',
    border: '#E6D199',
    accent: '#B08A42',
    text: '#7D5B1C',
    iconColor: '#8A631B',
    icon: Flag,
  },
];

const QUICK_FILTER_CHIP_META: Record<
  Exclude<TaskQuickFilterKey, 'all'>,
  { label: string; toneClass: string }
> = {
  overdue: {
    label: 'Quá hạn',
    toneClass:
      'bg-chu-sa-soft border-chu-sa-border text-chu-sa hover:bg-chu-sa/15',
  },
  due_soon: {
    label: 'Sắp đến hạn',
    toneClass:
      'bg-minh-kim-soft border-minh-kim-border text-minh-kim-ink hover:bg-minh-kim/15',
  },
  new: {
    label: 'Mới',
    toneClass:
      'bg-[#EDF4FB] border-[#C6DCF2] text-[#1D5B9B] hover:bg-[#DFECFA]',
  },
  updated: {
    label: 'Vừa cập nhật',
    toneClass:
      'bg-[#EDF4FB] border-[#C6DCF2] text-[#1D5B9B] hover:bg-[#DFECFA]',
  },
  attention: {
    label: 'Cần chú ý',
    toneClass:
      'bg-minh-kim-soft border-minh-kim-border text-minh-kim-ink hover:bg-minh-kim/15',
  },
};

export const TasksView: React.FC<TasksViewProps> = ({
  tasks,
  categories,
  currentUser,
  members = [],
  directoryUnavailable = false,
  initialStatusFilter = 'all',
  initialCategoryFilter = 'all',
  initialReviewOnly = false,
  initialOverdueOnly = false,
  initialQuickFilter,
  initialViewMode = 'grouped',
  initialSortMode = 'code',
  initialRecentActivityOnly = false,
  initialFocusParentId,
  referenceDate,
  onSelectTask,
  onOpenNewTask,
  onNavigateToDocuments,
}) => {
  const isManager =
    (currentUser.role === 'admin' || currentUser.role === 'moderator') &&
    currentUser.isActive;
  const canCreate = canUserCreateSubtask(currentUser);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>(initialStatusFilter);
  const [categoryFilter, setCategoryFilter] = useState<string>(
    initialCategoryFilter
  );
  const [assigneeFilter, setAssigneeFilter] = useState<string>('all');
  const [reviewOnly, setReviewOnly] = useState<boolean>(initialReviewOnly);
  const [quickFilter, setQuickFilter] = useState<TaskQuickFilterKey>(
    initialQuickFilter ?? (initialOverdueOnly ? 'overdue' : 'all')
  );
  const [recentActivityOnly, setRecentActivityOnly] = useState<boolean>(
    initialRecentActivityOnly
  );
  const [viewMode, setViewMode] = useState<TaskViewMode>(initialViewMode);
  const [sortMode, setSortMode] = useState<TaskSortMode>(
    initialRecentActivityOnly && initialSortMode === 'code'
      ? 'recent'
      : initialSortMode
  );
  const [showArchived, setShowArchived] = useState<boolean>(false);
  const [clockNow, setClockNow] = useState<Date>(
    () => referenceDate ?? new Date()
  );
  const effectiveNow = referenceDate ?? clockNow;
  const [expandedParents, setExpandedParents] = useState<Record<string, boolean>>(
    () =>
      initialFocusParentId
        ? { [initialFocusParentId]: true }
        : {
            tbhgn_3: true,
            tbhgn_4: true,
            tbhgn_5: true,
          }
  );
  const [focusedParentId, setFocusedParentId] = useState<string | null>(
    initialFocusParentId ?? null
  );
  const [filterExpansionOverrides, setFilterExpansionOverrides] = useState<
    Record<string, boolean>
  >({});

  const filterBarRef = useRef<HTMLDivElement | null>(null);
  const columnHeaderRef = useRef<HTMLDivElement | null>(null);
  const stickyPopoverRef = useRef<HTMLDivElement | null>(null);
  const mobileFilterBtnRef = useRef<HTMLButtonElement | null>(null);
  const [showStickyBar, setShowStickyBar] = useState(false);
  const [showStickyColumnHeader, setShowStickyColumnHeader] = useState(false);
  const [stickyTop, setStickyTop] = useState(0);
  const [stickyFilterOpen, setStickyFilterOpen] = useState(false);
  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);
  const [attentionDetailsExpanded, setAttentionDetailsExpanded] =
    useState(false);
  const [openLinkMenu, setOpenLinkMenu] = useState<{
    taskId: string;
    group: 'reference' | 'result';
  } | null>(null);

  const sortedCategories = useMemo(
    () => [...categories].sort((a, b) => a.sortOrder - b.sortOrder),
    [categories]
  );

  const visiblePool = useMemo(() => {
    return tasks.filter(
      (t) => !isB1TestTask(t) && (showArchived ? true : !t.archivedAt)
    );
  }, [tasks, showArchived]);

  // Client-only time refresh (visibility, focus, 1-minute tick for VN day rollover & 48h window)
  useEffect(() => {
    if (referenceDate) return;
    const refreshClock = () => setClockNow(new Date());
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshClock();
      }
    };
    const intervalId = window.setInterval(refreshClock, 60_000);
    window.addEventListener('focus', refreshClock);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', refreshClock);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [referenceDate]);

  const signalsById = useMemo(() => {
    const map = new Map<string, TaskSignals>();
    for (const task of visiblePool) {
      map.set(task.id, evaluateTaskSignals(task, effectiveNow));
    }
    return map;
  }, [visiblePool, effectiveNow]);

  const hasValidCreatedAt = useMemo(
    () => hasAnyValidCreatedAt(visiblePool, effectiveNow),
    [visiblePool, effectiveNow]
  );

  const effectiveQuickFilter: TaskQuickFilterKey =
    quickFilter === 'new' && !hasValidCreatedAt ? 'all' : quickFilter;

  const visibleQuickFilterItems = useMemo(
    () =>
      hasValidCreatedAt
        ? QUICK_FILTER_ITEMS
        : QUICK_FILTER_ITEMS.filter((item) => item.key !== 'new'),
    [hasValidCreatedAt]
  );

  const quickFilterCounts = useMemo(
    () => computeTaskQuickFilterCounts(visiblePool, effectiveNow, signalsById),
    [visiblePool, effectiveNow, signalsById]
  );

  const attentionBreakdown = useMemo(
    () => computeAttentionBreakdown(visiblePool, effectiveNow, signalsById),
    [visiblePool, effectiveNow, signalsById]
  );

  const hasActiveDueDates = useMemo(
    () => hasAnyValidDueDate(visiblePool),
    [visiblePool]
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

  const handleSelectQuickFilterCard = (key: QuickFilterCardKey) => {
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

  const allRecentActivityItems = useMemo(
    () =>
      getRecentActivityTasks(visiblePool, effectiveNow, {
        signalsById,
      }),
    [visiblePool, effectiveNow, signalsById]
  );

  const topRecentActivityItems = useMemo(
    () => allRecentActivityItems.slice(0, 3),
    [allRecentActivityItems]
  );

  const taskById = useMemo(() => {
    const map = new Map<string, TaskItem>();
    for (const t of visiblePool) {
      map.set(t.id, t);
    }
    return map;
  }, [visiblePool]);

  const assigneeOptions = useMemo(() => {
    const referencedUids = new Set<string>();
    visiblePool.forEach((t) => {
      (t.assigneeUids ?? []).forEach((uid) => {
        if (uid) referencedUids.add(uid);
      });
    });

    const eligible = members.filter(
      (m) =>
        (m.isActive &&
          m.role !== 'viewer' &&
          !isReplacedTemporaryAccountEmail(m.email)) ||
        referencedUids.has(m.uid)
    );

    const nameCounts = new Map<string, number>();
    eligible.forEach((m) => {
      const key = getOfficialMemberDisplayName(m).toLowerCase();
      nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
    });

    return eligible
      .map((m) => {
        const baseName = getOfficialMemberDisplayName(m);
        const isDup = (nameCounts.get(baseName.toLowerCase()) ?? 0) > 1;
        const emailPrefix = m.email?.split('@')[0]?.trim();
        let label = baseName;
        if (isDup && emailPrefix) {
          label = `${label} (${emailPrefix})`;
        }
        if (!m.isActive) {
          label = `${label} (Đã khóa)`;
        }
        return { uid: m.uid, label };
      })
      .sort((a, b) => a.label.localeCompare(b.label, 'vi'));
  }, [members, visiblePool]);

  const hasCollectiveGroupTasks = useMemo(
    () =>
      visiblePool.some(
        (t) => resolveTaskAssignees(t, members).isCollectiveGroup
      ),
    [visiblePool, members]
  );

  const reviewFlagCount = useMemo(
    () =>
      visiblePool.filter((t) => getTaskDataReviewSummary(t).hasAnyIssue).length,
    [visiblePool]
  );

  const unlinkedUidCount = useMemo(
    () =>
      visiblePool.filter(
        (t) => resolveTaskAssignees(t, members).isUnlinkedAccount
      ).length,
    [visiblePool, members]
  );

  const hasActiveFilter =
    searchQuery.trim() !== '' ||
    statusFilter !== 'all' ||
    categoryFilter !== 'all' ||
    assigneeFilter !== 'all' ||
    reviewOnly ||
    effectiveQuickFilter !== 'all' ||
    recentActivityOnly;

  const filterSignature = `${normalizeVietnameseSearchText(searchQuery)}|${statusFilter}|${categoryFilter}|${assigneeFilter}|${reviewOnly ? '1' : '0'}|${effectiveQuickFilter}|${recentActivityOnly ? '1' : '0'}`;

  useEffect(() => {
    setFilterExpansionOverrides({});
  }, [filterSignature]);

  useEffect(() => {
    if (!initialFocusParentId) return;
    const raf = window.requestAnimationFrame(() => {
      const target = document.getElementById(
        `task-group-${initialFocusParentId}`
      );
      if (target) {
        const prefersReduced =
          typeof window !== 'undefined' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        target.scrollIntoView({
          behavior: prefersReduced ? 'auto' : 'smooth',
          block: 'start',
        });
      }
    });
    const timer = window.setTimeout(() => {
      setFocusedParentId(null);
    }, 2200);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [initialFocusParentId]);

  const hasChildRestrictingFilter =
    statusFilter !== 'all' ||
    assigneeFilter !== 'all' ||
    reviewOnly ||
    effectiveQuickFilter !== 'all' ||
    recentActivityOnly;

  const matchesFilter = (task: TaskItem): boolean => {
    const resolved = resolveTaskAssignees(task, members);

    const normalizedQuery = normalizeVietnameseSearchText(searchQuery);
    if (normalizedQuery) {
      const effForSearch = getEffectiveCategory(task, visiblePool, categories);
      const parentTask = task.parentId ? taskById.get(task.parentId) ?? null : null;
      const hay = normalizeVietnameseSearchText(
        [
          task.displayCode,
          task.title,
          resolved.searchText,
          task.nextStep ?? '',
          task.notes ?? '',
          effForSearch.category ?? '',
          parentTask?.displayCode ?? '',
          parentTask?.title ?? '',
        ].join(' ')
      );
      if (!hay.includes(normalizedQuery)) return false;
    }

    if (statusFilter !== 'all') {
      if (statusFilter === '__unset__') {
        if (task.status !== null) return false;
      } else if (task.status !== statusFilter) {
        return false;
      }
    }

    if (categoryFilter !== 'all') {
      const eff = getEffectiveCategory(task, visiblePool, categories);
      if (categoryFilter === '__uncategorized__') {
        if (eff.categoryId || eff.category) return false;
      } else if (eff.categoryId !== categoryFilter) {
        return false;
      }
    }

    if (assigneeFilter !== 'all') {
      if (assigneeFilter === '__unassigned__') {
        if (!resolved.isUnassigned) {
          return false;
        }
      } else if (assigneeFilter === '__unlinked_uid__') {
        if (!resolved.isUnlinkedAccount) {
          return false;
        }
      } else if (assigneeFilter === '__collective__') {
        if (!resolved.isCollectiveGroup) {
          return false;
        }
      } else if (!(task.assigneeUids ?? []).includes(assigneeFilter)) {
        return false;
      }
    }

    if (reviewOnly && !getTaskDataReviewSummary(task).hasAnyIssue) {
      return false;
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

    return true;
  };

  const parentTasks = useMemo(() => {
    return visiblePool
      .filter((t) => t.parentId === null)
      .sort(compareTasksByNaturalCode);
  }, [visiblePool]);

  const { childrenByParent, orphanChildren } = useMemo(() => {
    const parentIdSet = new Set(parentTasks.map((p) => p.id));
    const map: Record<string, TaskItem[]> = {};
    const orphans: TaskItem[] = [];
    visiblePool
      .filter((t) => t.parentId !== null)
      .sort(compareTasksByNaturalCode)
      .forEach((child) => {
        if (!child.parentId) return;
        if (!parentIdSet.has(child.parentId)) {
          orphans.push(child);
          return;
        }
        if (!map[child.parentId]) map[child.parentId] = [];
        map[child.parentId].push(child);
      });
    return { childrenByParent: map, orphanChildren: orphans };
  }, [visiblePool, parentTasks]);

  const filteredTreeResult = useMemo(() => {
    return buildFilteredTaskTree({
      parentTasks,
      childrenByParent,
      orphanChildren,
      hasActiveFilter,
      hasChildRestrictingFilter,
      matchesTask: matchesFilter,
    });
  }, [
    parentTasks,
    childrenByParent,
    orphanChildren,
    hasActiveFilter,
    hasChildRestrictingFilter,
    searchQuery,
    statusFilter,
    categoryFilter,
    assigneeFilter,
    reviewOnly,
    effectiveQuickFilter,
    recentActivityOnly,
    effectiveNow,
    signalsById,
    visiblePool,
    taskById,
    categories,
    members,
  ]);

  const filteredTree = useMemo(
    () =>
      sortFilteredTaskGroups({
        groups: filteredTreeResult.groups,
        sortMode,
        referenceDate: effectiveNow,
        signalsById,
      }),
    [filteredTreeResult.groups, sortMode, effectiveNow, signalsById]
  );

  const flatTasks = useMemo(
    () =>
      buildSortedFlatTaskList({
        groups: filteredTree,
        sortMode,
        referenceDate: effectiveNow,
        signalsById,
      }),
    [filteredTree, sortMode, effectiveNow, signalsById]
  );

  const parentsWithVisibleChildren = useMemo(
    () => filteredTree.filter((item) => item.children.length > 0),
    [filteredTree]
  );

  const getIsExpanded = (
    parentId: string,
    hasVisibleChildren: boolean,
    autoExpand: boolean
  ) =>
    resolveParentExpandedState({
      parentId,
      hasVisibleChildren,
      hasActiveFilter,
      autoExpand,
      expandedParents,
      filterOverrides: filterExpansionOverrides,
    });

  const allExpanded =
    parentsWithVisibleChildren.length > 0 &&
    parentsWithVisibleChildren.every((item) =>
      getIsExpanded(item.parent.id, item.children.length > 0, item.autoExpand)
    );

  const visibleChildCount = filteredTreeResult.visibleChildCount;
  const expandedChildCount = useMemo(
    () =>
      filteredTree.reduce(
        (sum, item) =>
          sum +
          (getIsExpanded(
            item.parent.id,
            item.children.length > 0,
            item.autoExpand
          )
            ? item.children.length
            : 0),
        0
      ),
    [filteredTree, hasActiveFilter, expandedParents, filterExpansionOverrides]
  );
  // Strictly counts genuinely matching tasks — NEVER counts context-only parent headers
  const visibleTotalCount = filteredTreeResult.matchedTaskCount;

  const toggleParent = (parentId: string, currentExpanded: boolean) => {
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
      parentsWithVisibleChildren.forEach(({ parent }) => {
        nextOverrides[parent.id] = nextState;
      });
      setFilterExpansionOverrides(nextOverrides);
      return;
    }
    const nextMap: Record<string, boolean> = { ...expandedParents };
    parentsWithVisibleChildren.forEach(({ parent }) => {
      nextMap[parent.id] = nextState;
    });
    setExpandedParents(nextMap);
  };

  const resetFilters = () => {
    setSearchQuery('');
    setStatusFilter('all');
    setCategoryFilter('all');
    setAssigneeFilter('all');
    setReviewOnly(false);
    setQuickFilter('all');
    setRecentActivityOnly(false);
  };

  const handleViewAllRecent = () => {
    setRecentActivityOnly(true);
    setQuickFilter('all');
    setSortMode('recent');
  };

  const handleExitViewAllRecent = () => {
    setRecentActivityOnly(false);
    setSortMode('code');
    setViewMode('grouped');
  };

  useEffect(() => {
    let rafId = 0;

    const evaluateStickyState = () => {
      rafId = 0;
      const filterEl = filterBarRef.current;
      const appHeader = document.querySelector('header');
      const appHeaderBottom = appHeader
        ? appHeader.getBoundingClientRect().bottom
        : 0;
      const nextStickyTop =
        appHeaderBottom > 1 ? Math.max(0, Math.floor(appHeaderBottom) - 1) : 0;

      setStickyTop((prev) => (prev === nextStickyTop ? prev : nextStickyTop));

      if (!filterEl || window.scrollY < 40) {
        setShowStickyBar(false);
        setShowStickyColumnHeader(false);
        return;
      }

      const filterBottom = filterEl.getBoundingClientRect().bottom;
      const showThreshold = nextStickyTop + 12;
      const hideThreshold = nextStickyTop + 24;
      setShowStickyBar((prev) => {
        if (!prev && filterBottom <= showThreshold) return true;
        if (prev && filterBottom > hideThreshold) return false;
        return prev;
      });

      const isDesktop = window.innerWidth >= 1024;
      const headerEl = columnHeaderRef.current;
      if (!isDesktop || !headerEl) {
        setShowStickyColumnHeader(false);
        return;
      }
      const headerTop = headerEl.getBoundingClientRect().top;
      const colStickyThreshold = nextStickyTop + 44;
      setShowStickyColumnHeader((prev) => {
        if (filterBottom > hideThreshold) return false;
        if (!prev && headerTop <= colStickyThreshold) return true;
        if (prev && headerTop > colStickyThreshold + 10) return false;
        return prev;
      });
    };

    const handleScrollOrResize = () => {
      if (!rafId) {
        rafId = window.requestAnimationFrame(evaluateStickyState);
      }
    };

    evaluateStickyState();
    window.addEventListener('scroll', handleScrollOrResize, { passive: true });
    window.addEventListener('resize', handleScrollOrResize, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', handleScrollOrResize);
      window.removeEventListener('resize', handleScrollOrResize);
    };
  }, [filteredTree.length, mobileFilterOpen]);

  useEffect(() => {
    if (!showStickyBar) {
      setStickyFilterOpen(false);
    } else {
      setMobileFilterOpen(false);
    }
  }, [showStickyBar]);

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
    if (!stickyFilterOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (
        stickyPopoverRef.current &&
        !stickyPopoverRef.current.contains(e.target as Node)
      ) {
        setStickyFilterOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setStickyFilterOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [stickyFilterOpen]);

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

  const scrollToTop = () => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: prefersReduced ? 'auto' : 'smooth' });
  };

  const activeFilterChips = useMemo(() => {
    const chips: Array<{
      key: string;
      label: string;
      toneClass: string;
      onRemove: () => void;
    }> = [];

    if (statusFilter !== 'all') {
      chips.push({
        key: 'status',
        label:
          statusFilter === '__unset__'
            ? 'TT: Thiếu trạng thái'
            : `TT: ${statusFilter}`,
        toneClass:
          'bg-lam-sang-soft border-lam-sang/40 text-lam-sang-ink hover:bg-lam-sang/15',
        onRemove: () => setStatusFilter('all'),
      });
    }

    if (categoryFilter !== 'all') {
      const catLabel =
        categoryFilter === '__uncategorized__'
          ? 'Chưa phân hạng mục'
          : categories.find((c) => c.id === categoryFilter)?.name ??
            categoryFilter;
      chips.push({
        key: 'category',
        label: `HM: ${catLabel}`,
        toneClass:
          'bg-thanh-ngoc-soft border-thanh-ngoc/40 text-thanh-ngoc-ink hover:bg-thanh-ngoc/15',
        onRemove: () => setCategoryFilter('all'),
      });
    }

    if (assigneeFilter !== 'all') {
      const matchedOpt = assigneeOptions.find((o) => o.uid === assigneeFilter);
      const matchedMember = members.find((m) => m.uid === assigneeFilter);
      const assigneeLabel =
        assigneeFilter === '__unassigned__'
          ? 'Chưa phân công'
          : assigneeFilter === '__unlinked_uid__'
          ? 'Chưa liên kết TK'
          : assigneeFilter === '__collective__'
          ? 'Việc nhóm'
          : matchedOpt?.label ??
            (matchedMember
              ? `${getOfficialMemberDisplayName(matchedMember)}${
                  !matchedMember.isActive ? ' (Đã khóa)' : ''
                }`
              : 'Tài khoản không xác định');
      chips.push({
        key: 'assignee',
        label: `PT: ${assigneeLabel}`,
        toneClass:
          'bg-minh-kim-soft border-minh-kim-border text-minh-kim-ink hover:bg-minh-kim/15',
        onRemove: () => setAssigneeFilter('all'),
      });
    }

    if (recentActivityOnly) {
      chips.push({
        key: 'recent_48h',
        label: 'Cập nhật trong 48 giờ',
        toneClass:
          'bg-[#EDF4FB] border-[#C6DCF2] text-[#1D5B9B] hover:bg-[#DFECFA]',
        onRemove: () => {
          setRecentActivityOnly(false);
          setSortMode('code');
        },
      });
    }

    if (effectiveQuickFilter !== 'all') {
      const meta = QUICK_FILTER_CHIP_META[effectiveQuickFilter];
      chips.push({
        key: `quick_${effectiveQuickFilter}`,
        label: meta.label,
        toneClass: meta.toneClass,
        onRemove: () => setQuickFilter('all'),
      });
    }

    return chips;
  }, [
    statusFilter,
    categoryFilter,
    assigneeFilter,
    effectiveQuickFilter,
    recentActivityOnly,
    categories,
    assigneeOptions,
    members,
  ]);

  const activeDropdownFilterCount = activeFilterChips.length;
  const activePanelFilterCount =
    activeDropdownFilterCount + (reviewOnly ? 1 : 0);
  const activeMobileControlsCount =
    activePanelFilterCount +
    (viewMode !== 'grouped' ? 1 : 0) +
    (sortMode !== 'code' ? 1 : 0);

  const renderAssigneeCell = (task: TaskItem) => {
    const resolved = resolveTaskAssignees(task, members);

    if (resolved.isUnassigned) {
      return (
        <span className="text-[12.5px] text-task-muted">
          Chưa phân công
        </span>
      );
    }

    const visibleMembers = resolved.assignedMembers.slice(0, 2);
    const overflowCount = Math.max(0, resolved.assignedMembers.length - 2);
    const fullAssignedNamesTooltip = resolved.assignedMembers
      .map((am) => (am.isActive ? am.displayName : `${am.displayName} (Đã khóa)`))
      .join(', ');

    return (
      <div className="min-w-0 inline-flex items-center gap-1.5 flex-wrap">
        {visibleMembers.length > 0 && (
          <span
            title={overflowCount > 0 ? fullAssignedNamesTooltip : undefined}
            className="text-[13px] font-medium leading-snug break-words inline-flex items-center gap-1 flex-wrap"
          >
            <span>
              {visibleMembers.map((am, idx) => (
                <React.Fragment key={am.uid}>
                  {idx > 0 && <span className="text-task-muted">, </span>}
                  <span
                    className={
                      am.isActive ? 'text-task-ink' : 'text-task-muted'
                    }
                  >
                    {am.displayName}
                    {!am.isActive ? ' (Đã khóa)' : ''}
                  </span>
                </React.Fragment>
              ))}
            </span>
            {overflowCount > 0 && (
              <span
                title={fullAssignedNamesTooltip}
                className="inline-flex items-center px-1.5 py-0.5 rounded bg-[#F1F4F8] border border-task-border text-task-ink text-[11px] font-semibold font-mono-tabular whitespace-nowrap"
              >
                +{overflowCount}
              </span>
            )}
          </span>
        )}
        {resolved.unknownUidCount > 0 &&
          (directoryUnavailable ? (
            <span
              title="Chưa tải được danh bạ thành viên"
              className="text-[12.5px] text-task-muted"
            >
              {visibleMembers.length > 0
                ? `+${resolved.unknownUidCount}`
                : '—'}
            </span>
          ) : (
            <span className="text-[12.5px] font-medium text-task-muted">
              {resolved.unknownUidCount === 1
                ? 'Tài khoản không xác định'
                : `Tài khoản không xác định (${resolved.unknownUidCount})`}
            </span>
          ))}
        {resolved.isUnlinkedAccount && (
          <span
            title="Chưa liên kết tài khoản Google (UID)"
            className="inline-flex items-center gap-1 text-[12px] font-medium text-minh-kim-ink"
          >
            <Link2Off className="w-3.5 h-3.5 shrink-0" />
            <span>Chưa liên kết tài khoản</span>
          </span>
        )}
        {resolved.isCollectiveGroup && (
          <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-[#F2F5F8] border border-task-border text-[#33465E] text-[11px] font-medium whitespace-nowrap">
            Việc nhóm
          </span>
        )}
      </div>
    );
  };

  const renderDueDateCell = (
    task: TaskItem,
    alignRight: boolean,
    signals: TaskSignals
  ) => {
    if (!task.dueDate) {
      return (
        <span
          className={`text-[13px] font-mono-tabular text-[#C5CDD8] select-none ${
            alignRight ? 'block text-right' : ''
          }`}
        >
          —
        </span>
      );
    }
    const { deadline } = signals;
    const isOverdue = deadline.kind === 'overdue';
    const isDueSoon = deadline.kind === 'due_soon';

    if (alignRight) {
      return (
        <div
          className="text-right leading-tight"
          title={deadline.label ?? undefined}
        >
          <span
            className={`block text-[12.5px] font-mono-tabular whitespace-nowrap ${
              isOverdue
                ? 'text-chu-sa font-semibold'
                : isDueSoon
                ? 'text-[#8F6012] font-semibold'
                : 'text-[#33465E] font-medium'
            }`}
          >
            {formatShortDate(task.dueDate)}
          </span>
          {deadline.label && (
            <span
              className={`block mt-0.5 text-[11px] font-semibold whitespace-nowrap ${
                isOverdue ? 'text-chu-sa' : 'text-[#9A6B16]'
              }`}
            >
              {deadline.label}
            </span>
          )}
        </div>
      );
    }

    return (
      <span className="inline-flex items-center gap-1.5 flex-wrap">
        <span
          className={`text-[12.5px] font-mono-tabular whitespace-nowrap ${
            isOverdue
              ? 'text-chu-sa font-semibold'
              : isDueSoon
              ? 'text-[#8F6012] font-semibold'
              : 'text-[#33465E] font-medium'
          }`}
        >
          {formatShortDate(task.dueDate)}
        </span>
        {deadline.label && (
          <span
            className={`text-[11px] font-semibold whitespace-nowrap ${
              isOverdue ? 'text-chu-sa' : 'text-[#9A6B16]'
            }`}
          >
            {deadline.label}
          </span>
        )}
      </span>
    );
  };

  const renderFreshnessSignal = (signals: TaskSignals) => {
    if (!signals.freshnessLabel) return null;
    if (signals.isNew) {
      const titleText = signals.freshnessRelativeTime
        ? `Công việc mới tạo (${signals.freshnessRelativeTime})`
        : 'Công việc mới tạo trong 48 giờ';
      return (
        <span
          title={titleText}
          className="inline-flex items-center px-1.5 py-[1px] rounded bg-[#EDF4FB] border border-[#C6DCF2] text-[#1D5B9B] text-[11px] font-semibold leading-[1.35] whitespace-nowrap"
        >
          Mới
        </span>
      );
    }
    const titleText = signals.freshnessRelativeTime
      ? `Vừa cập nhật (${signals.freshnessRelativeTime})`
      : 'Vừa cập nhật trong 48 giờ';
    return (
      <span
        title={titleText}
        className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#1D5B9B] whitespace-nowrap"
      >
        <History className="w-3 h-3 shrink-0" aria-hidden="true" />
        <span>Vừa cập nhật</span>
      </span>
    );
  };

  const renderNextStepDesktopCell = (task: TaskItem, signals: TaskSignals) => {
    if (task.nextStep && task.nextStep.trim()) {
      return (
        <span className="line-clamp-2 break-words text-[#475569]">
          {task.nextStep}
        </span>
      );
    }
    if (signals.isMissingNextStep) {
      return (
        <span
          title="Công việc đang làm nhưng chưa có bước tiếp theo"
          className="inline-flex items-center gap-1 text-[12px] font-medium text-[#9A6B16]"
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Thiếu bước tiếp theo</span>
        </span>
      );
    }
    return <span className="text-[#C5CDD8] select-none">—</span>;
  };

  const renderSingleGroupLinkTrigger = (
    task: TaskItem,
    group: 'reference' | 'result'
  ) => {
    const rawLinks =
      group === 'reference' ? task.referenceLinks : task.resultLinks;
    const validLinks = rawLinks.filter((l) => Boolean(l.url));
    if (validLinks.length === 0) return null;

    const isReference = group === 'reference';
    const Icon = isReference ? BookOpen : FileCheck2;
    const labelText = isReference
      ? `${validLinks.length} tham khảo`
      : `${validLinks.length} kết quả`;
    const colorClass = isReference
      ? 'text-[#526071] hover:text-task-ink decoration-task-border'
      : 'text-[#526071] hover:text-task-ink decoration-task-border';
    const menuHeading = isReference
      ? 'Tài liệu cần đọc / tham khảo'
      : 'Kết quả nghiên cứu';

    if (validLinks.length === 1) {
      const primary = validLinks[0];
      const primaryDisplay = getDocumentDisplayLabel(primary);
      const sourceLabel = getDocumentSourceLabel(primary.url);
      return (
        <a
          key={`${task.id}_${group}`}
          href={primary.url ?? '#'}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          title={`${primaryDisplay.text} (${sourceLabel})`}
          aria-label={`${menuHeading}: ${primaryDisplay.text}`}
          className={`inline-flex items-center gap-1 text-[12px] font-normal hover:underline underline-offset-2 whitespace-nowrap shrink-0 transition-colors ${colorClass}`}
        >
          <Icon className="w-3 h-3 shrink-0 opacity-75" />
          <span className="tabular-nums">{labelText}</span>
        </a>
      );
    }

    const isOpen =
      openLinkMenu?.taskId === task.id && openLinkMenu.group === group;

    return (
      <div
        key={`${task.id}_${group}`}
        className="relative inline-flex items-center"
        data-link-popover-root
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setOpenLinkMenu((prev) =>
              prev?.taskId === task.id && prev.group === group
                ? null
                : { taskId: task.id, group }
            );
          }}
          aria-expanded={isOpen}
          aria-haspopup="menu"
          aria-label={`Mở danh sách ${validLinks.length} ${
            isReference ? 'tài liệu tham khảo' : 'kết quả nghiên cứu'
          }`}
          className={`inline-flex items-center gap-1 text-[12px] font-normal rounded px-1 -mx-1 py-0.5 hover:bg-[#F2F5F8] whitespace-nowrap shrink-0 transition-colors ${colorClass}`}
        >
          <Icon className="w-3 h-3 shrink-0 opacity-75" />
          <span className="tabular-nums">{labelText}</span>
          <ChevronDown
            className={`w-3 h-3 shrink-0 transition-transform duration-150 ${
              isOpen ? 'rotate-180' : ''
            }`}
          />
        </button>

        {isOpen && (
          <div
            role="menu"
            aria-label={menuHeading}
            onClick={(e) => e.stopPropagation()}
            className="absolute left-0 top-full mt-1.5 z-40 w-[264px] sm:w-[296px] max-w-[calc(100vw-2.5rem)] bg-white border border-task-border rounded-xl shadow-[0_14px_32px_-8px_rgba(20,36,59,0.2)] p-1.5 space-y-0.5"
          >
            <div className="px-2.5 py-1 flex items-center gap-1.5 text-[11px] font-semibold text-task-muted border-b border-task-border-subtle mb-0.5">
              <Icon
                className={`w-3.5 h-3.5 shrink-0 ${
                  isReference ? 'text-lam-sang-ink' : 'text-thanh-ngoc-ink'
                }`}
              />
              <span>{menuHeading}</span>
            </div>
            {validLinks.map((lnk) => {
              const display = getDocumentDisplayLabel(lnk);
              const source = getDocumentSourceLabel(lnk.url);
              return (
                <a
                  key={lnk.id}
                  role="menuitem"
                  href={lnk.url ?? '#'}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenLinkMenu(null);
                  }}
                  className="flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-lg hover:bg-[#F6F8FA] transition-colors group"
                >
                  <div className="min-w-0 flex-1">
                    <div
                      className={`text-xs truncate ${
                        display.isPlaceholder
                          ? 'text-task-muted italic group-hover:text-lam-tri-tue'
                          : 'font-medium text-task-ink group-hover:text-lam-tri-tue'
                      }`}
                    >
                      {display.text}
                    </div>
                    <div className="text-[11px] text-task-muted truncate">
                      {source}
                    </div>
                  </div>
                  <ExternalLink
                    className="w-3.5 h-3.5 text-[#8A94A3] group-hover:text-lam-tri-tue shrink-0"
                    aria-hidden="true"
                  />
                </a>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const renderTaskLinkActions = (task: TaskItem) => {
    const refTrigger = renderSingleGroupLinkTrigger(task, 'reference');
    const resTrigger = renderSingleGroupLinkTrigger(task, 'result');
    if (!refTrigger && !resTrigger) return null;

    return (
      <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
        {refTrigger}
        {refTrigger && resTrigger && (
          <span className="text-[#CBD3DC] select-none" aria-hidden="true">
            ·
          </span>
        )}
        {resTrigger}
      </span>
    );
  };

  return (
    <>
      {/* Sticky Compact Toolbar + Desktop Sticky Column Header (flush at top when scrolled) */}
      <div
        aria-hidden={!showStickyBar}
        style={{ top: `${stickyTop}px` }}
        className={`fixed left-0 lg:left-60 right-0 z-20 transition-[opacity,transform] duration-150 ease-out ${
          showStickyBar
            ? 'opacity-100 translate-y-0 pointer-events-auto visible'
            : 'opacity-0 -translate-y-1.5 pointer-events-none invisible'
        }`}
      >
        <div
          ref={stickyPopoverRef}
          className="bg-white/95 backdrop-blur-md border-b border-task-border shadow-[0_2px_8px_-3px_rgba(20,36,59,0.06)]"
        >
          <div className="max-w-6xl mx-auto px-3 sm:px-6 relative">
            {/* Slim Compact Toolbar Row: 42px mobile / 44px desktop */}
            <div className="h-[42px] lg:h-[44px] flex items-center gap-1 sm:gap-1.5">
              {/* 1. Compact Search */}
              <div className="relative flex-1 min-w-0 lg:flex-initial lg:w-56 xl:w-64">
                <Search className="w-3.5 h-3.5 text-task-muted absolute left-2 sm:left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  tabIndex={showStickyBar ? 0 : -1}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Tìm mã, tên, phụ trách..."
                  aria-label="Tìm kiếm nhanh công việc"
                  className="w-full h-[34px] lg:h-[36px] pl-7 pr-6 sm:pl-8 sm:pr-7 text-xs sm:text-[13px] bg-[#F7F8FA] border border-task-border rounded-lg text-task-ink placeholder:text-[#8A96A6] focus:outline-none focus:ring-2 focus:ring-lam-sang/25 focus:border-lam-sang focus:bg-white transition-colors"
                />
                {searchQuery && (
                  <button
                    type="button"
                    tabIndex={showStickyBar ? 0 : -1}
                    onClick={() => setSearchQuery('')}
                    aria-label="Xóa từ khóa tìm kiếm"
                    className="absolute right-0.5 top-1/2 -translate-y-1/2 w-6 h-6 sm:w-7 sm:h-7 flex items-center justify-center rounded text-task-muted hover:text-task-ink"
                  >
                    <X className="w-3.5 h-3.5 shrink-0" />
                  </button>
                )}
              </div>

              {/* 2. Open Filter Popover Button */}
              <button
                type="button"
                tabIndex={showStickyBar ? 0 : -1}
                onClick={() => setStickyFilterOpen((v) => !v)}
                aria-expanded={stickyFilterOpen}
                aria-label="Mở bộ lọc nhanh"
                className={`inline-flex items-center justify-center gap-1 sm:gap-1.5 h-[34px] lg:h-[36px] min-w-[34px] sm:min-w-[38px] px-2 sm:px-2.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                  stickyFilterOpen || activeDropdownFilterCount > 0
                    ? 'bg-lam-sang-soft border-lam-sang/45 text-lam-sang-ink font-semibold'
                    : 'bg-white border-task-border text-task-ink hover:bg-[#F6F8FA]'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
                <span>Lọc</span>
                {activeDropdownFilterCount > 0 && (
                  <span className="font-mono-tabular text-[11px] font-bold px-1.5 py-0.5 rounded bg-lam-sang text-white leading-none">
                    {activeDropdownFilterCount}
                  </span>
                )}
              </button>

              {/* 3. Active Filter Chips (Desktop inline) */}
              {activeFilterChips.length > 0 && (
                <div className="hidden lg:flex flex-1 min-w-0 items-center gap-1.5 overflow-x-auto">
                  {activeFilterChips.map((chip) => (
                    <button
                      key={chip.key}
                      type="button"
                      tabIndex={showStickyBar ? 0 : -1}
                      onClick={chip.onRemove}
                      title={`Bỏ lọc: ${chip.label}`}
                      className={`inline-flex items-center gap-1 h-[28px] px-2 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 max-w-[170px] ${chip.toneClass}`}
                    >
                      <span className="truncate">{chip.label}</span>
                      <X className="w-3 h-3 shrink-0" />
                    </button>
                  ))}
                  {hasActiveFilter && (
                    <button
                      type="button"
                      tabIndex={showStickyBar ? 0 : -1}
                      onClick={resetFilters}
                      className="inline-flex items-center gap-1 h-[28px] px-2 text-[11px] font-semibold text-chu-sa hover:bg-chu-sa-soft rounded-md transition-colors whitespace-nowrap shrink-0"
                    >
                      <RotateCcw className="w-3 h-3 shrink-0" />
                      <span>Xóa lọc</span>
                    </button>
                  )}
                </div>
              )}

              {/* Spacer on desktop when no chips */}
              {activeFilterChips.length === 0 && (
                <div className="hidden lg:block flex-1" />
              )}

              {/* 4. Cần rà soát toggle */}
              <button
                type="button"
                tabIndex={showStickyBar ? 0 : -1}
                onClick={() => setReviewOnly((v) => !v)}
                aria-pressed={reviewOnly}
                aria-label="Lọc việc cần rà soát"
                title={`Cần rà soát${reviewFlagCount > 0 ? ` (${reviewFlagCount})` : ''}`}
                className={`inline-flex items-center justify-center gap-1.5 h-[34px] lg:h-[36px] w-[34px] sm:w-auto sm:min-w-[38px] px-0 sm:px-2.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                  reviewOnly
                    ? 'bg-task-navy border-task-navy text-kim-quang font-semibold'
                    : 'bg-white border-task-border text-task-ink hover:bg-[#F6F8FA]'
                }`}
              >
                <AlertCircle
                  className={`w-3.5 h-3.5 shrink-0 ${
                    reviewOnly ? 'text-kim-quang' : 'text-task-gold'
                  }`}
                />
                <span className="hidden sm:inline">Cần rà soát</span>
              </button>

              {/* 5. Expand / Collapse All */}
              {viewMode === 'grouped' && parentsWithVisibleChildren.length > 0 && (
                <button
                  type="button"
                  tabIndex={showStickyBar ? 0 : -1}
                  onClick={toggleExpandAll}
                  aria-label={
                    allExpanded ? 'Thu gọn việc con' : 'Mở tất cả việc con'
                  }
                  title={
                    allExpanded ? 'Thu gọn việc con' : 'Mở tất cả việc con'
                  }
                  className="inline-flex items-center justify-center gap-1.5 h-[34px] lg:h-[36px] w-[34px] sm:w-auto sm:min-w-[38px] px-0 sm:px-2.5 text-xs font-medium rounded-lg border border-task-border bg-white text-task-ink hover:bg-[#F6F8FA] transition-colors whitespace-nowrap shrink-0"
                >
                  {allExpanded ? (
                    <>
                      <ChevronsDownUp className="w-3.5 h-3.5 shrink-0 text-task-muted" />
                      <span className="hidden md:inline">Thu gọn</span>
                    </>
                  ) : (
                    <>
                      <ChevronsUpDown className="w-3.5 h-3.5 shrink-0 text-task-muted" />
                      <span className="hidden md:inline">Mở con</span>
                    </>
                  )}
                </button>
              )}

              {/* 6. Visible Count */}
              <div
                className="font-mono-tabular text-[11px] sm:text-xs font-semibold text-task-ink px-0.5 sm:px-1.5 whitespace-nowrap shrink-0 tabular-nums"
                title={`Đang xem ${visibleTotalCount} trên ${visiblePool.length} công việc`}
              >
                <span className={hasActiveFilter ? 'text-lam-sang-ink' : ''}>
                  {visibleTotalCount}/{visiblePool.length}
                </span>
                <span className="hidden xl:inline text-task-muted font-normal">
                  {' '}
                  việc
                </span>
              </div>

              {/* 7. Scroll to Top */}
              <button
                type="button"
                tabIndex={showStickyBar ? 0 : -1}
                onClick={scrollToTop}
                aria-label="Lên đầu trang"
                title="Lên đầu trang"
                className="inline-flex items-center justify-center gap-1 h-[34px] lg:h-[36px] w-[34px] sm:w-auto sm:min-w-[38px] px-0 sm:px-2.5 text-xs font-medium rounded-lg bg-task-navy text-white hover:bg-lam-tri-tue transition-colors whitespace-nowrap shrink-0"
              >
                <ArrowUp className="w-3.5 h-3.5 shrink-0 text-kim-quang" />
                <span className="hidden xl:inline">Đầu trang</span>
              </button>
            </div>

            {/* Mobile/Tablet Active Filter Chips Strip (only rendered when dropdown filters active) */}
            {(activeFilterChips.length > 0 || (hasActiveFilter && searchQuery.trim() !== '')) && (
              <div className="lg:hidden flex items-center gap-1.5 pb-1.5 overflow-x-auto">
                {activeFilterChips.map((chip) => (
                  <button
                    key={chip.key}
                    type="button"
                    tabIndex={showStickyBar ? 0 : -1}
                    onClick={chip.onRemove}
                    className={`inline-flex items-center gap-1 h-[26px] px-2 text-[11px] font-medium rounded-md border whitespace-nowrap shrink-0 ${chip.toneClass}`}
                  >
                    <span>{chip.label}</span>
                    <X className="w-3 h-3 shrink-0" />
                  </button>
                ))}
                {hasActiveFilter && (
                  <button
                    type="button"
                    tabIndex={showStickyBar ? 0 : -1}
                    onClick={resetFilters}
                    className="inline-flex items-center gap-1 h-[26px] px-2 text-[11px] font-semibold text-chu-sa bg-chu-sa-soft border border-chu-sa-border rounded-md whitespace-nowrap shrink-0"
                  >
                    <RotateCcw className="w-3 h-3 shrink-0" />
                    <span>Xóa lọc</span>
                  </button>
                )}
              </div>
            )}

            {/* Quick Filter Popover anchored to sticky bar */}
            {stickyFilterOpen && (
              <div className="absolute left-3 right-3 sm:left-6 sm:right-auto sm:w-[460px] top-full mt-1.5 max-h-[calc(100dvh-148px)] overflow-y-auto bg-white border border-task-border rounded-xl shadow-[0_14px_34px_-10px_rgba(20,36,59,0.18)] p-4 space-y-3 z-30">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-task-ink">
                    Lọc nhanh danh sách
                  </span>
                  <button
                    type="button"
                    onClick={() => setStickyFilterOpen(false)}
                    aria-label="Đóng bộ lọc nhanh"
                    className="w-7 h-7 flex items-center justify-center rounded-md text-task-muted hover:text-task-ink hover:bg-[#F2F5F8]"
                  >
                    <X className="w-4 h-4 shrink-0" />
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[11px] font-medium text-task-muted mb-1">
                      Trạng thái
                    </label>
                    <select
                      aria-label="Lọc nhanh theo trạng thái"
                      value={statusFilter}
                      onChange={(e) => setStatusFilter(e.target.value)}
                      className="w-full px-2.5 py-2 text-xs rounded-lg border border-task-border bg-white text-task-ink focus:outline-none focus:ring-2 focus:ring-lam-sang/30 min-h-[38px]"
                    >
                      <option value="all">Tất cả</option>
                      {ALL_STATUSES.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                      <option value="__unset__">Thiếu trạng thái</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-task-muted mb-1">
                      Hạng mục
                    </label>
                    <select
                      aria-label="Lọc nhanh theo hạng mục"
                      value={categoryFilter}
                      onChange={(e) => setCategoryFilter(e.target.value)}
                      className="w-full px-2.5 py-2 text-xs rounded-lg border border-task-border bg-white text-task-ink focus:outline-none focus:ring-2 focus:ring-lam-sang/30 min-h-[38px]"
                    >
                      <option value="all">Tất cả</option>
                      {sortedCategories.map((cat) => (
                        <option key={cat.id} value={cat.id}>
                          {cat.name}
                        </option>
                      ))}
                      <option value="__uncategorized__">Chưa phân</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-task-muted mb-1">
                      Phụ trách
                    </label>
                    <select
                      aria-label="Lọc nhanh theo người phụ trách"
                      value={assigneeFilter}
                      onChange={(e) => setAssigneeFilter(e.target.value)}
                      className="w-full px-2.5 py-2 text-xs rounded-lg border border-task-border bg-white text-task-ink focus:outline-none focus:ring-2 focus:ring-lam-sang/30 min-h-[38px]"
                    >
                      <option value="all">Tất cả</option>
                      <option value="__unassigned__">Chưa phân công</option>
                      {hasCollectiveGroupTasks && (
                        <option value="__collective__">Việc nhóm</option>
                      )}
                      {isManager && (
                        <option value="__unlinked_uid__">
                          Chưa liên kết TK ({unlinkedUidCount})
                        </option>
                      )}
                      {assigneeOptions.map((opt) => (
                        <option key={opt.uid} value={opt.uid}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-task-border-subtle">
                  {hasActiveFilter ? (
                    <button
                      type="button"
                      onClick={resetFilters}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-chu-sa hover:underline"
                    >
                      <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                      <span>Xóa toàn bộ lọc</span>
                    </button>
                  ) : (
                    <span className="text-[11px] text-task-muted">
                      Đang hiển thị toàn bộ danh sách
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => setStickyFilterOpen(false)}
                    className="px-3.5 py-1.5 text-xs font-semibold bg-task-navy text-white rounded-lg hover:bg-lam-tri-tue min-h-[34px]"
                  >
                    Xong
                  </button>
                </div>
              </div>
            )}

            {/* Desktop Sticky Column Header (only on lg+ after scrolling past table header) */}
            {showStickyColumnHeader &&
              (viewMode === 'grouped'
                ? filteredTree.length > 0
                : flatTasks.length > 0) && (
              <div className="hidden lg:block pb-1.5">
                <div
                  className={`${DESKTOP_GRID_COLS} px-5 py-1.5 bg-[#F5F4EF]/95 border border-task-border/80 rounded-lg text-[11.5px] font-semibold tracking-[0.015em] text-task-muted`}
                >
                  <div
                    className={`${
                      viewMode === 'grouped' ? 'pl-[38px]' : ''
                    } text-task-ink`}
                  >
                    Công việc &amp; Hạng mục
                  </div>
                  <div className="text-task-ink">Trạng thái</div>
                  <div>Phụ trách</div>
                  <div>Bước tiếp theo</div>
                  <div className="text-right">Hạn xử lý</div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="space-y-3 sm:space-y-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:pb-0">
      {/* Screen Header (Compact single row on Mobile, full action bar on Desktop) */}
      <div className="flex items-start sm:items-end justify-between gap-2 sm:gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <h1 className="text-[20px] sm:text-[26px] font-bold text-task-ink tracking-[-0.02em] leading-tight">
              Danh sách công việc
            </h1>
            <span
              className="hidden sm:inline-block h-[2px] w-6 bg-task-gold/80 rounded-full"
              aria-hidden="true"
            />
          </div>
          <p className="text-[11.5px] sm:text-[13px] text-task-muted mt-0.5 sm:mt-1 tabular-nums leading-snug">
            <span className="font-semibold text-task-ink">
              {parentTasks.length}
            </span>{' '}
            <span className="sm:hidden">nhóm</span>
            <span className="hidden sm:inline">đầu việc cha</span>{' '}
            <span className="text-[#C5CDD8] mx-1" aria-hidden="true">
              ·
            </span>{' '}
            <span className="font-semibold text-task-ink">
              {visiblePool.length}
            </span>{' '}
            công việc
            <span className="hidden sm:inline"> đang hoạt động</span>
            {showArchived ? ' (gồm lưu trữ)' : ''}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onNavigateToDocuments && (
            <button
              type="button"
              onClick={onNavigateToDocuments}
              className="hidden sm:inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-task-border bg-white text-task-ink text-[13px] font-medium hover:bg-[#F7F8FA] hover:border-[#BFC8D3] transition-colors whitespace-nowrap min-h-[40px]"
            >
              <Library className="w-4 h-4 shrink-0 text-task-muted" />
              <span>Tài liệu dự án</span>
            </button>
          )}

          {viewMode === 'grouped' && parentsWithVisibleChildren.length > 0 && (
            <button
              type="button"
              onClick={toggleExpandAll}
              className="hidden sm:inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl border border-task-border bg-white text-task-ink text-[13px] font-medium hover:bg-[#F7F8FA] hover:border-[#BFC8D3] transition-colors whitespace-nowrap min-h-[40px]"
            >
              {allExpanded ? (
                <>
                  <ChevronsDownUp className="w-4 h-4 shrink-0 text-task-muted" />
                  <span>Thu gọn việc con</span>
                </>
              ) : (
                <>
                  <ChevronsUpDown className="w-4 h-4 shrink-0 text-task-muted" />
                  <span>Mở tất cả việc con</span>
                </>
              )}
            </button>
          )}

          {canCreate && (
            <button
              type="button"
              onClick={() => onOpenNewTask(null)}
              className="inline-flex items-center justify-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2 rounded-xl bg-task-navy text-white text-xs sm:text-sm font-semibold hover:bg-lam-tri-tue shadow-[0_1px_2px_rgba(20,36,59,0.16)] transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
            >
              <Plus className="w-4 h-4 shrink-0 text-kim-quang" />
              <span className="sm:hidden">
                {isManager ? 'Thêm việc' : 'Việc con'}
              </span>
              <span className="hidden sm:inline">
                {isManager ? 'Thêm đầu việc' : 'Thêm việc con'}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* UI.6 / UI.6.2 Pastel Quick Filter Strip + Conditional Deadline Note + Collapsible Mobile Attention Breakdown */}
      <div className="space-y-2">
        <div
          role="region"
          aria-label="Bộ lọc nhanh công việc"
          className={`grid gap-1.5 sm:gap-2.5 ${
            visibleQuickFilterItems.length <= 6
              ? 'grid-cols-3 lg:grid-cols-6'
              : 'grid-cols-2 sm:grid-cols-4'
          }`}
        >
          {visibleQuickFilterItems.map((item) => {
            const count =
              item.key === 'pending_approval'
                ? attentionBreakdown.pendingApproval
                : quickFilterCounts[item.key];
            const isActive =
              item.key === 'pending_approval'
                ? !recentActivityOnly &&
                  effectiveQuickFilter === 'all' &&
                  statusFilter === 'Chờ duyệt'
                : item.key === 'all'
                ? !recentActivityOnly &&
                  effectiveQuickFilter === 'all' &&
                  statusFilter !== 'Chờ duyệt'
                : !recentActivityOnly && effectiveQuickFilter === item.key;
            const Icon = item.icon;

            return (
              <button
                key={item.key}
                type="button"
                onClick={() => handleSelectQuickFilterCard(item.key)}
                aria-pressed={isActive}
                aria-label={`${item.ariaBase}: ${count} công việc`}
                title={item.description}
                style={{
                  backgroundColor: item.bg,
                  borderColor: isActive ? '#14243B' : item.border,
                }}
                className={`group relative overflow-hidden text-left rounded-xl border transition-[transform,border-color,box-shadow] duration-150 hover:-translate-y-[1px] hover:shadow-[0_8px_18px_-14px_rgba(20,36,63,0.22)] focus-visible:outline-2 focus-visible:outline-lam-sang min-w-0 flex flex-col justify-between ${
                  isActive
                    ? 'ring-1 ring-task-navy shadow-[0_4px_12px_-6px_rgba(20,36,59,0.24)]'
                    : 'shadow-[0_1px_2px_rgba(20,36,59,0.03)]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className="block h-[2.5px] w-full shrink-0"
                  style={{
                    backgroundColor: isActive ? '#14243B' : item.accent,
                  }}
                />
                <div className="px-2 py-1.5 sm:px-3 sm:py-2.5 flex flex-col justify-between gap-1 sm:gap-1.5">
                  <div className="flex items-center justify-between gap-1.5 min-w-0">
                    <span
                      style={{ color: item.text }}
                      className="text-[11px] sm:text-[12px] font-semibold leading-tight sm:truncate"
                    >
                      {item.mobileLabel ? (
                        <>
                          <span className="sm:hidden">{item.mobileLabel}</span>
                          <span className="hidden sm:inline">{item.label}</span>
                        </>
                      ) : (
                        item.label
                      )}
                    </span>
                    <Icon
                      style={{ color: item.iconColor }}
                      className="hidden sm:block w-3.5 h-3.5 shrink-0 opacity-80"
                    />
                  </div>
                  <div
                    style={{ color: item.text }}
                    className={`font-mono-tabular text-[18px] sm:text-[22px] font-bold leading-none tracking-tight tabular-nums ${
                      item.key !== 'all' && count === 0 ? 'opacity-65' : ''
                    }`}
                  >
                    {count}
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {/* Conditional Deadline Note: strictly rendered ONLY when 0 active tasks have a valid dueDate */}
        {visiblePool.length > 0 && !hasActiveDueDates && (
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
              visibleTotalCount !== attentionBreakdown.total;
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
                      {isAttentionNarrowed ? ' toàn dự án' : ''}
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
                      Đang xem {visibleTotalCount}/{visiblePool.length} việc
                      theo bộ lọc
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
                    {isAttentionNarrowed ? ' toàn dự án' : ''}:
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
                      · Đang xem {visibleTotalCount}/{visiblePool.length} việc
                      theo bộ lọc
                    </span>
                  )}
                </div>
              </div>
            );
          })()}
      </div>

      {/* UI.3 / UI.6 Activity-First Summary: Recent Updates in the last 48 hours */}
      <RecentUpdatesPanel
        items={topRecentActivityItems}
        totalRecentCount={allRecentActivityItems.length}
        isViewingAllRecent={recentActivityOnly}
        onViewAllRecent={handleViewAllRecent}
        onExitViewAllRecent={handleExitViewAllRecent}
        onSelectTask={onSelectTask}
      />

      {/* Unified White Search & Filter Bar (Clean 1-Row Mobile + Full Desktop) */}
      <div
        ref={filterBarRef}
        className="bg-white border border-task-border rounded-xl p-2 sm:p-3.5 shadow-[0_1px_2px_rgba(20,36,59,0.04)]"
      >
        {/* Mobile (< sm) Clean 1-Row Search + Filter Trigger + Expandable Full-Width Panel */}
        <div className="sm:hidden">
          <div className="flex items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-task-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm công việc..."
                aria-label="Tìm kiếm công việc"
                className="w-full pl-9 pr-9 py-2 text-sm bg-[#F7F8FA] border border-task-border rounded-lg text-task-ink placeholder:text-[#8A96A6] focus:outline-none focus:ring-2 focus:ring-lam-sang/30 focus:border-lam-sang focus:bg-white min-h-[44px] transition-colors"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Xóa từ khóa tìm kiếm"
                  className="absolute right-1 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-lg text-task-muted hover:text-task-ink hover:bg-[#EEF2F6] transition-colors"
                >
                  <X className="w-4 h-4 shrink-0" />
                </button>
              )}
            </div>

            <button
              ref={mobileFilterBtnRef}
              type="button"
              onClick={() => setMobileFilterOpen((v) => !v)}
              aria-expanded={mobileFilterOpen}
              aria-controls="mobile-tasks-filter-panel"
              aria-label={
                mobileFilterOpen ? 'Đóng bộ lọc danh sách' : 'Mở bộ lọc danh sách'
              }
              className={`inline-flex items-center justify-center gap-1.5 px-3.5 min-h-[44px] text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-lam-sang ${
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

          {/* Slim Status Strip: Count + Active View/Sort Hint + Reset */}
          <div className="mt-1.5 flex items-center justify-between gap-2 px-0.5">
            <div className="text-[11.5px] text-task-muted tabular-nums min-w-0 truncate">
              Đang xem{' '}
              <span
                className={`font-mono-tabular font-semibold ${
                  hasActiveFilter ? 'text-lam-sang-ink' : 'text-task-ink'
                }`}
              >
                {visibleTotalCount}/{visiblePool.length}
              </span>{' '}
              việc
              {viewMode === 'flat' && (
                <span className="text-[#526071]"> · Danh sách ưu tiên</span>
              )}
              {sortMode !== 'code' && (
                <span className="text-[#526071]">
                  {' '}
                  ·{' '}
                  {sortMode === 'recent'
                    ? 'Cập nhật gần nhất'
                    : 'Cần xử lý trước'}
                </span>
              )}
            </div>

            {hasActiveFilter && !mobileFilterOpen && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1 px-2 min-h-[28px] text-[11.5px] font-semibold rounded-lg bg-chu-sa-soft border border-chu-sa-border text-chu-sa hover:bg-chu-sa hover:text-white transition-colors whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3 h-3 shrink-0" />
                <span>Xóa lọc</span>
              </button>
            )}
          </div>

          {/* Compact Active Filter Summary Chips (when panel closed) */}
          {!mobileFilterOpen && (activeFilterChips.length > 0 || reviewOnly) && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {activeFilterChips.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  onClick={chip.onRemove}
                  title={`Bỏ lọc: ${chip.label}`}
                  className={`inline-flex items-center gap-1 min-h-[28px] px-2 text-[11px] font-medium rounded-md border transition-colors max-w-full ${chip.toneClass}`}
                >
                  <span className="truncate">{chip.label}</span>
                  <X className="w-3 h-3 shrink-0" />
                </button>
              ))}
              {reviewOnly && (
                <button
                  type="button"
                  onClick={() => setReviewOnly(false)}
                  title="Bỏ lọc: Cần rà soát"
                  className="inline-flex items-center gap-1 min-h-[28px] px-2 text-[11px] font-semibold rounded-md border bg-task-navy border-task-navy text-kim-quang transition-colors"
                >
                  <span>Cần rà soát</span>
                  <X className="w-3 h-3 shrink-0" />
                </button>
              )}
            </div>
          )}

          {/* Expandable Mobile Filter & View Options Panel (full-width controls, zero truncation) */}
          {mobileFilterOpen && (
            <div
              id="mobile-tasks-filter-panel"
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
                {/* View Mode Toggle: full-width, no truncate */}
                <div>
                  <span className="block text-[11px] font-medium text-task-muted mb-1">
                    Chế độ xem
                  </span>
                  <div
                    role="group"
                    aria-label="Chế độ xem danh sách"
                    className="grid grid-cols-2 p-0.5 rounded-lg bg-[#F2F4F7] border border-task-border-subtle"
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
                    htmlFor="mobile-tasks-sort"
                    className="block text-[11px] font-medium text-task-muted mb-1"
                  >
                    Sắp xếp
                  </label>
                  <select
                    id="mobile-tasks-sort"
                    aria-label="Sắp xếp công việc"
                    value={sortMode}
                    onChange={(e) =>
                      setSortMode(e.target.value as TaskSortMode)
                    }
                    className="w-full px-3 py-2 text-[13px] font-medium rounded-lg border border-task-border bg-white text-task-ink focus:outline-none focus:ring-2 focus:ring-lam-sang/30 min-h-[44px]"
                  >
                    <option value="code">Theo mã công việc</option>
                    <option value="recent">Cập nhật gần nhất</option>
                    <option value="priority">Cần xử lý trước</option>
                  </select>
                </div>

                {/* Status Select */}
                <div>
                  <label
                    htmlFor="mobile-filter-status"
                    className="block text-[11px] font-medium text-task-muted mb-1"
                  >
                    Trạng thái
                  </label>
                  <select
                    id="mobile-filter-status"
                    aria-label="Lọc theo trạng thái"
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className={`w-full px-3 py-2 text-[13px] rounded-lg border focus:outline-none focus:ring-2 focus:ring-lam-sang/30 min-h-[44px] transition-colors ${
                      statusFilter !== 'all'
                        ? 'bg-lam-sang-soft border-lam-sang/40 text-task-ink font-medium'
                        : 'bg-white border-task-border text-task-ink'
                    }`}
                  >
                    <option value="all">Tất cả trạng thái</option>
                    {ALL_STATUSES.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                    <option value="__unset__">
                      Thiếu trạng thái (chưa chọn)
                    </option>
                  </select>
                </div>

                {/* Category Select */}
                <div>
                  <label
                    htmlFor="mobile-filter-category"
                    className="block text-[11px] font-medium text-task-muted mb-1"
                  >
                    Hạng mục
                  </label>
                  <select
                    id="mobile-filter-category"
                    aria-label="Lọc theo hạng mục"
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value)}
                    className={`w-full px-3 py-2 text-[13px] rounded-lg border focus:outline-none focus:ring-2 focus:ring-lam-sang/30 min-h-[44px] transition-colors ${
                      categoryFilter !== 'all'
                        ? 'bg-thanh-ngoc-soft border-thanh-ngoc/40 text-task-ink font-medium'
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
                    <option value="__uncategorized__">Chưa phân hạng mục</option>
                  </select>
                </div>

                {/* Assignee Select */}
                <div>
                  <label
                    htmlFor="mobile-filter-assignee"
                    className="block text-[11px] font-medium text-task-muted mb-1"
                  >
                    Người phụ trách
                  </label>
                  <select
                    id="mobile-filter-assignee"
                    aria-label="Lọc theo người phụ trách"
                    value={assigneeFilter}
                    onChange={(e) => setAssigneeFilter(e.target.value)}
                    className={`w-full px-3 py-2 text-[13px] rounded-lg border focus:outline-none focus:ring-2 focus:ring-lam-sang/30 min-h-[44px] transition-colors ${
                      assigneeFilter !== 'all'
                        ? 'bg-minh-kim-soft border-minh-kim-border text-task-ink font-medium'
                        : 'bg-white border-task-border text-task-ink'
                    }`}
                  >
                    <option value="all">Tất cả người phụ trách</option>
                    <option value="__unassigned__">Chưa phân công</option>
                    {hasCollectiveGroupTasks && (
                      <option value="__collective__">Việc nhóm</option>
                    )}
                    {isManager && (
                      <option value="__unlinked_uid__">
                        Chưa liên kết tài khoản ({unlinkedUidCount})
                      </option>
                    )}
                    {assigneeOptions.map((opt) => (
                      <option key={opt.uid} value={opt.uid}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Review Filter Toggle */}
                <button
                  type="button"
                  onClick={() => setReviewOnly((v) => !v)}
                  aria-pressed={reviewOnly}
                  className={`w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-[13px] font-medium rounded-lg border transition-colors min-h-[44px] whitespace-nowrap ${
                    reviewOnly
                      ? 'bg-task-navy border-task-navy text-kim-quang font-semibold'
                      : 'bg-white border-task-border text-task-ink hover:bg-[#F7F8FA]'
                  }`}
                >
                  <AlertCircle
                    className={`w-4 h-4 shrink-0 ${
                      reviewOnly ? 'text-kim-quang' : 'text-task-gold'
                    }`}
                  />
                  <span>
                    Chỉ hiện việc cần rà soát
                    {reviewFlagCount > 0 ? ` (${reviewFlagCount})` : ''}
                  </span>
                </button>

                {/* Secondary Mobile Utilities moved from Header to reduce clutter */}
                {((viewMode === 'grouped' &&
                  parentsWithVisibleChildren.length > 0) ||
                  onNavigateToDocuments) && (
                  <div className="pt-1 flex flex-wrap items-center gap-2">
                    {viewMode === 'grouped' &&
                      parentsWithVisibleChildren.length > 0 && (
                        <button
                          type="button"
                          onClick={toggleExpandAll}
                          className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-task-border bg-[#F8FAFC] text-task-ink text-xs font-medium hover:bg-[#F0F3F7] transition-colors whitespace-nowrap min-h-[40px]"
                        >
                          {allExpanded ? (
                            <>
                              <ChevronsDownUp className="w-3.5 h-3.5 shrink-0 text-task-muted" />
                              <span>Thu gọn việc con</span>
                            </>
                          ) : (
                            <>
                              <ChevronsUpDown className="w-3.5 h-3.5 shrink-0 text-task-muted" />
                              <span>Mở tất cả việc con</span>
                            </>
                          )}
                        </button>
                      )}

                    {onNavigateToDocuments && (
                      <button
                        type="button"
                        onClick={() => {
                          setMobileFilterOpen(false);
                          onNavigateToDocuments();
                        }}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-task-border bg-[#F8FAFC] text-task-ink text-xs font-medium hover:bg-[#F0F3F7] transition-colors whitespace-nowrap min-h-[40px]"
                      >
                        <Library className="w-3.5 h-3.5 shrink-0 text-task-muted" />
                        <span>Tài liệu dự án</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div className="pt-2.5 border-t border-task-border-subtle flex items-center justify-between gap-2">
                {hasActiveFilter ? (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="inline-flex items-center gap-1.5 px-3 min-h-[44px] text-xs font-semibold text-chu-sa hover:bg-chu-sa-soft rounded-lg transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                    <span>Xóa lọc</span>
                  </button>
                ) : (
                  <span className="text-[11.5px] text-task-muted">
                    Đang hiện toàn bộ danh sách
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setMobileFilterOpen(false);
                    mobileFilterBtnRef.current?.focus();
                  }}
                  className="px-4 min-h-[44px] text-xs font-semibold bg-task-navy text-white rounded-lg hover:bg-lam-tri-tue transition-colors"
                >
                  Áp dụng
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Desktop & Tablet (sm+) Full Search & Filter Bar */}
        <div className="hidden sm:block space-y-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-task-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm theo mã, tên việc, người phụ trách, bước tiếp theo..."
                aria-label="Tìm kiếm công việc"
                className="w-full pl-10 pr-10 py-2 text-sm bg-[#F7F8FA] border border-task-border rounded-lg text-task-ink placeholder:text-[#8A96A6] focus:outline-none focus:ring-2 focus:ring-lam-sang/30 focus:border-lam-sang focus:bg-white min-h-[40px] transition-colors"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Xóa từ khóa tìm kiếm"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-lg text-task-muted hover:text-task-ink hover:bg-[#EEF2F6] transition-colors"
                >
                  <X className="w-4 h-4 shrink-0" />
                </button>
              )}
            </div>

            <div className="flex items-center justify-between sm:justify-end gap-2.5 shrink-0">
              <div className="text-xs sm:text-[13px] text-task-muted tabular-nums whitespace-nowrap px-1">
                Đang xem{' '}
                <span
                  className={`font-mono-tabular font-semibold ${
                    hasActiveFilter ? 'text-lam-sang-ink' : 'text-task-ink'
                  }`}
                >
                  {visibleTotalCount}/{visiblePool.length}
                </span>{' '}
                việc
              </div>

              {recentActivityOnly && (
                <button
                  type="button"
                  onClick={handleExitViewAllRecent}
                  title="Quay lại danh sách mặc định"
                  className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-semibold rounded-lg border bg-[#EDF4FB] border-[#C6DCF2] text-[#1D5B9B] hover:bg-[#DFECFA] transition-colors whitespace-nowrap min-h-[40px]"
                >
                  <span>Cập nhật trong 48 giờ</span>
                  <X className="w-3.5 h-3.5 shrink-0" />
                </button>
              )}

              {!recentActivityOnly && effectiveQuickFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => setQuickFilter('all')}
                  title={`Bỏ lọc nhanh: ${QUICK_FILTER_CHIP_META[effectiveQuickFilter].label}`}
                  className={`inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap min-h-[40px] ${QUICK_FILTER_CHIP_META[effectiveQuickFilter].toneClass}`}
                >
                  <span>
                    Đang lọc: {QUICK_FILTER_CHIP_META[effectiveQuickFilter].label}
                  </span>
                  <X className="w-3.5 h-3.5 shrink-0" />
                </button>
              )}

              {hasActiveFilter && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-chu-sa-soft border border-chu-sa-border text-chu-sa hover:bg-chu-sa hover:text-white transition-colors whitespace-nowrap min-h-[40px]"
                >
                  <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                  <span>Xóa lọc</span>
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            <select
              aria-label="Lọc theo trạng thái"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className={`w-full px-3 py-2 text-[13px] rounded-lg border focus:outline-none focus:ring-2 focus:ring-lam-sang/30 min-h-[40px] transition-colors ${
                statusFilter !== 'all'
                  ? 'bg-lam-sang-soft border-lam-sang/40 text-task-ink font-medium'
                  : 'bg-white border-task-border text-task-ink hover:border-[#BFC8D3]'
              }`}
            >
              <option value="all">Tất cả trạng thái</option>
              {ALL_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
              <option value="__unset__">Thiếu trạng thái (chưa chọn)</option>
            </select>

            <select
              aria-label="Lọc theo hạng mục"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className={`w-full px-3 py-2 text-[13px] rounded-lg border focus:outline-none focus:ring-2 focus:ring-lam-sang/30 min-h-[40px] transition-colors ${
                categoryFilter !== 'all'
                  ? 'bg-thanh-ngoc-soft border-thanh-ngoc/40 text-task-ink font-medium'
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

            <select
              aria-label="Lọc theo người phụ trách"
              value={assigneeFilter}
              onChange={(e) => setAssigneeFilter(e.target.value)}
              className={`w-full px-3 py-2 text-[13px] rounded-lg border focus:outline-none focus:ring-2 focus:ring-lam-sang/30 min-h-[40px] transition-colors ${
                assigneeFilter !== 'all'
                  ? 'bg-minh-kim-soft border-minh-kim-border text-task-ink font-medium'
                  : 'bg-white border-task-border text-task-ink hover:border-[#BFC8D3]'
              }`}
            >
              <option value="all">Tất cả người phụ trách</option>
              <option value="__unassigned__">Chưa phân công</option>
              {hasCollectiveGroupTasks && (
                <option value="__collective__">Việc nhóm</option>
              )}
              {isManager && (
                <option value="__unlinked_uid__">
                  Chưa liên kết tài khoản ({unlinkedUidCount})
                </option>
              )}
              {assigneeOptions.map((opt) => (
                <option key={opt.uid} value={opt.uid}>
                  {opt.label}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => setReviewOnly((v) => !v)}
              aria-pressed={reviewOnly}
              className={`w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-[13px] font-medium rounded-lg border transition-colors min-h-[40px] whitespace-nowrap ${
                reviewOnly
                  ? 'bg-task-navy border-task-navy text-kim-quang font-semibold'
                  : 'bg-white border-task-border text-task-ink hover:bg-[#F7F8FA] hover:border-[#BFC8D3]'
              }`}
            >
              <AlertCircle
                className={`w-4 h-4 shrink-0 ${
                  reviewOnly ? 'text-kim-quang' : 'text-task-gold'
                }`}
              />
              <span>
                Cần rà soát
                {reviewFlagCount > 0 ? ` (${reviewFlagCount})` : ''}
              </span>
            </button>
          </div>

          {/* Desktop View Mode Toggle + Sort Selector Row */}
          <div className="pt-2 border-t border-task-border-subtle flex flex-wrap items-center justify-between gap-2.5">
            <div
              role="group"
              aria-label="Chế độ xem danh sách công việc"
              className="inline-flex items-center p-0.5 rounded-lg bg-[#F2F4F7] border border-task-border-subtle"
            >
              <button
                type="button"
                onClick={() => setViewMode('grouped')}
                aria-pressed={viewMode === 'grouped'}
                className={`px-3 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap ${
                  viewMode === 'grouped'
                    ? 'bg-white text-task-ink font-semibold shadow-xs'
                    : 'text-task-muted font-medium hover:text-task-ink'
                }`}
              >
                Theo nhóm công việc
              </button>
              <button
                type="button"
                onClick={() => setViewMode('flat')}
                aria-pressed={viewMode === 'flat'}
                className={`px-3 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap ${
                  viewMode === 'flat'
                    ? 'bg-white text-task-ink font-semibold shadow-xs'
                    : 'text-task-muted font-medium hover:text-task-ink'
                }`}
              >
                Danh sách ưu tiên
              </button>
            </div>

            <div className="flex items-center gap-2">
              <label
                htmlFor="desktop-tasks-sort"
                className="text-xs text-task-muted whitespace-nowrap"
              >
                Sắp xếp:
              </label>
              <select
                id="desktop-tasks-sort"
                aria-label="Sắp xếp công việc"
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as TaskSortMode)}
                className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-task-border bg-white text-task-ink hover:border-[#BFC8D3] focus:outline-none focus:ring-2 focus:ring-lam-sang/30 min-h-[34px] transition-colors"
              >
                <option value="code">Theo mã công việc</option>
                <option value="recent">Cập nhật gần nhất</option>
                <option value="priority">Cần xử lý trước</option>
              </select>
            </div>
          </div>
        </div>
      </div>

      {/* Unified Task List Workspace */}
      <div className="space-y-2.5">
        {/* Desktop Column Header (clean unboxed strip aligned directly with task cards) */}
        {(viewMode === 'grouped' ? filteredTree.length > 0 : flatTasks.length > 0) && (
          <div
            ref={columnHeaderRef}
            className={`hidden ${DESKTOP_GRID_COLS} px-5 pt-1 pb-0.5 text-[11.5px] font-semibold tracking-[0.015em] text-task-muted transition-opacity duration-150 ${
              showStickyColumnHeader ? 'lg:opacity-0' : 'lg:opacity-100'
            }`}
          >
            <div
              className={`${
                viewMode === 'grouped' ? 'pl-[38px]' : ''
              } text-task-ink/85`}
            >
              Công việc &amp; Hạng mục
            </div>
            <div className="text-task-ink/85">Trạng thái</div>
            <div>Phụ trách</div>
            <div>Bước tiếp theo</div>
            <div className="text-right">Hạn xử lý</div>
          </div>
        )}

        {/* Group Cards or Flat Priority List */}
        {(viewMode === 'grouped'
          ? filteredTree.length === 0
          : flatTasks.length === 0) ? (
          <div className="bg-white border border-task-border rounded-xl px-4 py-14 text-center space-y-3 shadow-[0_1px_2px_rgba(20,36,59,0.04)]">
            <p className="text-sm text-task-muted">
              {tasks.filter((t) => !isB1TestTask(t)).length === 0
                ? 'Chưa có công việc nào trên hệ thống.'
                : 'Không tìm thấy công việc nào khớp với điều kiện lọc hiện tại.'}
            </p>
            {hasActiveFilter && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold bg-task-navy text-white rounded-xl hover:bg-lam-tri-tue transition-colors min-h-[40px]"
              >
                <RotateCcw className="w-4 h-4 shrink-0 text-kim-quang" />
                <span>Đặt lại toàn bộ bộ lọc</span>
              </button>
            )}
          </div>
        ) : viewMode === 'flat' ? (
          <div
            aria-label="Danh sách công việc dạng phẳng"
            className="bg-white border border-task-border rounded-xl divide-y divide-[#EEF1F5] shadow-[0_1px_2px_rgba(20,36,59,0.04)]"
          >
            {flatTasks.map((task) => {
              const taskSignals =
                signalsById.get(task.id) ??
                evaluateTaskSignals(task, effectiveNow);
              const parentContext = task.parentId
                ? taskById.get(task.parentId) ?? null
                : null;
              const isOrphan = Boolean(task.parentId) && !parentContext;
              const effCat = getEffectiveCategory(
                task,
                visiblePool,
                categories
              );
              const linksNode = renderTaskLinkActions(task);
              const freshnessNode = renderFreshnessSignal(taskSignals);
              const hasOpenPopover = openLinkMenu?.taskId === task.id;

              return (
                <div
                  key={task.id}
                  id={`task-flat-${task.id}`}
                  onClick={() => onSelectTask(task.id)}
                  className={`relative px-3 py-2.5 sm:px-5 sm:py-3 bg-white hover:bg-[#FAFBFD] transition-colors cursor-pointer first:rounded-t-xl last:rounded-b-xl ${
                    hasOpenPopover ? 'z-20' : ''
                  }`}
                >
                  <div className={DESKTOP_GRID_COLS}>
                    {/* Column 1: Parent Context (if child) + Unboxed Code + Title + Metadata */}
                    <div className="min-w-0">
                      {parentContext && (
                        <div
                          title={`Nhóm ${parentContext.displayCode} · ${parentContext.title}`}
                          className="mb-0.5 sm:mb-1 text-[11.5px] text-task-muted leading-snug line-clamp-2 sm:line-clamp-none sm:truncate"
                        >
                          Nhóm{' '}
                          <span className="font-mono-tabular font-medium text-[#475569]">
                            {parentContext.displayCode}
                          </span>{' '}
                          <span className="text-[#CBD3DC]" aria-hidden="true">
                            ·
                          </span>{' '}
                          <span>{parentContext.title}</span>
                        </div>
                      )}
                      {isOrphan && (
                        <div className="mb-0.5 sm:mb-1 text-[11.5px] text-task-muted leading-snug">
                          Nhóm cha không khả dụng
                        </div>
                      )}

                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectTask(task.id);
                            }}
                            aria-label={`Mở chi tiết công việc ${task.displayCode}: ${task.title}`}
                            className="text-left w-full group focus-visible:outline-2 focus-visible:outline-lam-sang rounded-sm"
                          >
                            <div className="flex items-baseline gap-1.5 sm:gap-2 min-w-0">
                              <span
                                className={`font-mono-tabular shrink-0 ${
                                  task.parentId
                                    ? 'text-[12px] font-medium text-task-muted'
                                    : 'text-[13px] font-bold text-[#9A7738]'
                                }`}
                              >
                                {formatUnboxedTaskCode(
                                  task.displayCode,
                                  Boolean(task.parentId)
                                )}
                              </span>
                              <span className="min-w-0 flex-1 text-[14px] sm:text-[14.5px] font-semibold tracking-[-0.01em] text-task-ink group-hover:text-task-navy group-hover:underline decoration-task-gold/80 underline-offset-4 leading-[1.36] sm:leading-[1.38] break-words transition-colors">
                                {task.title}
                              </span>
                            </div>
                          </button>

                          <div className="mt-1 sm:mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] sm:text-[12px] leading-5 text-task-muted">
                            <CategoryChip
                              categoryId={effCat.categoryId}
                              categoryName={effCat.category}
                              color={effCat.color}
                            />
                            {linksNode && (
                              <>
                                <span
                                  className="text-[#CBD3DC] select-none"
                                  aria-hidden="true"
                                >
                                  ·
                                </span>
                                {linksNode}
                              </>
                            )}
                            {freshnessNode && (
                              <>
                                <span
                                  className="text-[#CBD3DC] select-none"
                                  aria-hidden="true"
                                >
                                  ·
                                </span>
                                {freshnessNode}
                              </>
                            )}
                            <ReviewBadge task={task} />
                            {task.archivedAt && (
                              <>
                                <span
                                  className="text-[#CBD3DC] select-none"
                                  aria-hidden="true"
                                >
                                  ·
                                </span>
                                <span className="inline-flex items-center gap-1 text-task-muted">
                                  <Archive className="w-3 h-3 shrink-0" />
                                  <span>Đã lưu trữ</span>
                                </span>
                              </>
                            )}
                          </div>
                        </div>

                        {/* Tablet (sm..md) StatusBadge — hidden on Mobile so Title uses 100% width */}
                        <div className="hidden sm:block lg:hidden shrink-0">
                          <StatusBadge status={task.status} compact soft />
                        </div>
                      </div>
                    </div>

                    {/* Desktop Column 2: Status */}
                    <div className="hidden lg:flex items-center">
                      <StatusBadge
                        status={task.status}
                        compact
                        soft
                        className="min-w-[108px]"
                      />
                    </div>

                    {/* Desktop Column 3: Assignees */}
                    <div className="hidden lg:block min-w-0">
                      {renderAssigneeCell(task)}
                    </div>

                    {/* Desktop Column 4: Next Step */}
                    <div
                      className="hidden lg:block min-w-0 text-[13px] leading-[1.42]"
                      title={
                        task.nextStep ||
                        (taskSignals.isMissingNextStep
                          ? 'Thiếu bước tiếp theo'
                          : '')
                      }
                    >
                      {renderNextStepDesktopCell(task, taskSignals)}
                    </div>

                    {/* Desktop Column 5: Due Date */}
                    <div className="hidden lg:block">
                      {renderDueDateCell(task, true, taskSignals)}
                    </div>
                  </div>

                  {/* Mobile & Tablet (< lg) Flat Row Meta — compact inline status + assignees + due date without Mobile divider */}
                  <div className="lg:hidden mt-1.5 sm:mt-2 sm:pt-2 sm:border-t sm:border-[#EEF1F5] space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      <div className="sm:hidden shrink-0">
                        <StatusBadge status={task.status} compact soft />
                      </div>
                      <div className="min-w-0 flex-1">
                        {renderAssigneeCell(task)}
                      </div>
                      {task.dueDate && (
                        <div className="shrink-0 text-xs text-task-muted flex items-center gap-1">
                          <span>Hạn:</span>
                          {renderDueDateCell(task, false, taskSignals)}
                        </div>
                      )}
                    </div>
                    {task.nextStep && task.nextStep.trim() ? (
                      <div className="text-[12.5px] sm:text-[13px] text-[#475569] leading-[1.4] break-words">
                        <span className="text-task-muted font-medium">
                          Bước tiếp:{' '}
                        </span>
                        {task.nextStep}
                      </div>
                    ) : (
                      taskSignals.isMissingNextStep && (
                        <div className="inline-flex items-center gap-1 text-[11.5px] sm:text-[12px] font-medium text-[#9A6B16]">
                          <AlertTriangle
                            className="w-3.5 h-3.5 shrink-0"
                            aria-hidden="true"
                          />
                          <span>Thiếu bước tiếp theo</span>
                        </div>
                      )
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="space-y-2 sm:space-y-2.5">
            {filteredTree.map(
              ({
                parent,
                children,
                autoExpand,
                isContextOnlyParent,
                isOrphanChildGroup,
              }) => {
              const allChildrenInParent = childrenByParent[parent.id] || [];
              const totalChildrenInParent = allChildrenInParent.length;
              const hasChildren = children.length > 0;
              const isExpanded = getIsExpanded(
                parent.id,
                hasChildren,
                autoExpand
              );
              const childrenRegionId = `task-children-${parent.id}`;
              const progress = computeParentProgress(parent.id, visiblePool);
              const parentSignals =
                signalsById.get(parent.id) ??
                evaluateTaskSignals(parent, effectiveNow);
              const childAttention = hasChildren
                ? summarizeChildGroupSignals(
                    hasActiveFilter ? children : allChildrenInParent,
                    effectiveNow,
                    signalsById
                  )
                : null;
              const isFilteredChildSubset =
                hasActiveFilter &&
                hasChildren &&
                children.length < totalChildrenInParent;
              const subtaskCountLabel = isFilteredChildSubset
                ? `${children.length}/${totalChildrenInParent} việc con phù hợp`
                : `${totalChildrenInParent} việc con`;
              const effCat = getEffectiveCategory(
                parent,
                visiblePool,
                categories
              );
              const parentLinksNode = renderTaskLinkActions(parent);
              const parentFreshnessNode = renderFreshnessSignal(parentSignals);
              const isParentDone =
                progress.total > 0 && progress.completed === progress.total;
              const hasOpenPopoverInGroup =
                openLinkMenu?.taskId === parent.id ||
                children.some((c) => c.id === openLinkMenu?.taskId);

              const handleParentPrimaryAction = () => {
                if (hasChildren) {
                  toggleParent(parent.id, isExpanded);
                } else {
                  onSelectTask(parent.id);
                }
              };

              return (
                <section
                  key={parent.id}
                  id={`task-group-${parent.id}`}
                  aria-label={`Nhóm công việc ${parent.displayCode}: ${parent.title}`}
                  className={`relative bg-white border rounded-xl scroll-mt-24 shadow-[0_1px_2px_rgba(20,36,59,0.04)] transition-[border-color,box-shadow] duration-150 ${
                    focusedParentId === parent.id
                      ? 'border-task-gold ring-2 ring-task-gold/30'
                      : isExpanded
                      ? 'border-[#CFD7DF]'
                      : 'border-task-border hover:border-[#BFC8D3]'
                  } ${hasOpenPopoverInGroup ? 'z-20' : ''}`}
                >
                  {/* Parent Row — unified pure white surface regardless of children/expanded state */}
                  <div
                    onClick={handleParentPrimaryAction}
                    className={`px-3 py-2.5 sm:px-5 sm:py-3.5 bg-white hover:bg-[#FAFBFD] transition-colors cursor-pointer ${
                      isExpanded ? 'rounded-t-xl' : 'rounded-xl'
                    }`}
                  >
                    <div className={DESKTOP_GRID_COLS}>
                      {/* Column 1: Chevron (sm+) + Neutral Code + Dominant Title + Independent Chi tiết + Quiet Metadata */}
                      <div className="flex items-start sm:gap-2.5 min-w-0">
                        <div
                          className={`shrink-0 pt-0.5 ${
                            hasChildren
                              ? 'hidden sm:flex sm:w-7 sm:items-center sm:justify-center'
                              : 'hidden lg:block lg:w-7'
                          }`}
                        >
                          {hasChildren && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleParent(parent.id, isExpanded);
                              }}
                              aria-expanded={isExpanded}
                              aria-controls={childrenRegionId}
                              aria-label={
                                isExpanded
                                  ? `Thu gọn ${subtaskCountLabel} của ${parent.displayCode}`
                                  : `Mở rộng ${subtaskCountLabel} của ${parent.displayCode}`
                              }
                              className={`relative w-7 h-7 flex items-center justify-center rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-lam-sang before:content-[''] before:absolute before:-inset-1.5 ${
                                isExpanded
                                  ? 'text-task-ink bg-[#EEF2F6] hover:bg-[#E4EAF1]'
                                  : 'text-task-muted hover:bg-[#F2F5F8] hover:text-task-ink'
                              }`}
                            >
                              <ChevronRight
                                className={`w-4 h-4 shrink-0 transition-transform duration-150 ${
                                  isExpanded ? 'rotate-90' : ''
                                }`}
                              />
                            </button>
                          )}
                        </div>

                        <div className="flex-1 min-w-0">
                          {/* Mobile (< sm) Full-Width Top Header: Chevron + Aligned Unboxed Code & Title (Status moves to Line 2) */}
                          <div className="flex sm:hidden items-start gap-1.5 min-w-0">
                            {hasChildren && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleParent(parent.id, isExpanded);
                                }}
                                aria-expanded={isExpanded}
                                aria-controls={childrenRegionId}
                                aria-label={
                                  isExpanded
                                    ? `Thu gọn ${subtaskCountLabel} của ${parent.displayCode}`
                                    : `Mở rộng ${subtaskCountLabel} của ${parent.displayCode}`
                                }
                                className={`relative -ml-1 mt-0.5 w-6 h-6 inline-flex items-center justify-center rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-lam-sang before:content-[''] before:absolute before:-inset-2 shrink-0 ${
                                  isExpanded
                                    ? 'text-task-ink bg-[#EEF2F6]'
                                    : 'text-task-muted hover:bg-[#F2F5F8] hover:text-task-ink'
                                }`}
                              >
                                <ChevronRight
                                  className={`w-4 h-4 shrink-0 transition-transform duration-150 ${
                                    isExpanded ? 'rotate-90' : ''
                                  }`}
                                  aria-hidden="true"
                                />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelectTask(parent.id);
                              }}
                              aria-label={`Mở chi tiết công việc ${parent.displayCode}: ${parent.title}`}
                              className="text-left min-w-0 flex-1 group focus-visible:outline-2 focus-visible:outline-lam-sang rounded-sm"
                            >
                              <div className="flex items-baseline gap-1.5 min-w-0">
                                <span className="font-mono-tabular text-[13px] font-bold text-[#9A7738] shrink-0">
                                  {formatUnboxedTaskCode(
                                    parent.displayCode,
                                    Boolean(isOrphanChildGroup)
                                  )}
                                </span>
                                <span className="min-w-0 flex-1 text-[14.5px] font-semibold tracking-[-0.01em] text-task-ink group-hover:text-task-navy group-hover:underline decoration-task-gold/80 underline-offset-4 leading-[1.35] break-words">
                                  {parent.title}
                                </span>
                              </div>
                            </button>
                          </div>

                          {/* Desktop/Tablet (sm+) Unboxed Code + Wide Dominant Title (title opens drawer, chevron toggles children) */}
                          <div className="min-w-0">
                            <div className="hidden sm:flex items-start justify-between gap-2">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onSelectTask(parent.id);
                                }}
                                aria-label={`Mở chi tiết công việc ${parent.displayCode}: ${parent.title}`}
                                className="text-left flex-1 min-w-0 group focus-visible:outline-2 focus-visible:outline-lam-sang rounded-sm"
                              >
                                <span className="font-mono-tabular text-[13.5px] font-bold text-[#9A7738] mr-1.5">
                                  {formatUnboxedTaskCode(
                                    parent.displayCode,
                                    Boolean(isOrphanChildGroup)
                                  )}
                                </span>
                                <span className="text-[15px] font-semibold tracking-[-0.01em] text-task-ink group-hover:text-task-navy group-hover:underline decoration-task-gold/80 underline-offset-4 leading-[1.38] break-words transition-colors">
                                  {parent.title}
                                </span>
                              </button>

                              {/* Tablet (sm..md) StatusBadge */}
                              <div className="lg:hidden shrink-0">
                                <StatusBadge
                                  status={parent.status}
                                  compact
                                  soft
                                />
                              </div>
                            </div>

                            {/* Secondary Metadata Line: Pastel CategoryChip · Subtask Progress · Links · Semantic Warnings */}
                            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] leading-5 text-task-muted">
                              <CategoryChip
                                categoryId={effCat.categoryId}
                                categoryName={effCat.category}
                                color={effCat.color}
                              />

                                {hasChildren && (
                                  <>
                                    <span
                                      className="text-[#CBD3DC] select-none"
                                      aria-hidden="true"
                                    >
                                      ·
                                    </span>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        toggleParent(parent.id, isExpanded);
                                      }}
                                      aria-expanded={isExpanded}
                                      aria-controls={childrenRegionId}
                                      aria-label={
                                        isExpanded
                                          ? `Thu gọn ${subtaskCountLabel} của nhóm ${parent.displayCode}`
                                          : `Xem ${subtaskCountLabel} của nhóm ${parent.displayCode}`
                                      }
                                      className="inline-flex items-center gap-1.5 text-[12px] text-task-muted hover:text-task-ink transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-lam-sang rounded-sm"
                                    >
                                      {isFilteredChildSubset ? (
                                        <span className="tabular-nums">
                                          <strong className="font-mono-tabular font-semibold text-task-ink">
                                            {children.length}/
                                            {totalChildrenInParent}
                                          </strong>{' '}
                                          việc con phù hợp (
                                          <span className="font-mono-tabular">
                                            {progress.completed}/{progress.total}
                                          </span>{' '}
                                          xong)
                                        </span>
                                      ) : (
                                        <span className="tabular-nums">
                                          <strong
                                            className={`font-mono-tabular font-semibold ${
                                              isParentDone
                                                ? 'text-thanh-ngoc-ink'
                                                : 'text-task-ink'
                                            }`}
                                          >
                                            {progress.completed}/{progress.total}
                                          </strong>{' '}
                                          việc con xong
                                        </span>
                                      )}
                                      <span
                                        aria-hidden="true"
                                        className="w-11 h-[4px] rounded-full bg-[#E6EBF0] overflow-hidden inline-block shrink-0"
                                      >
                                        <span
                                          className="block h-full rounded-full transition-all"
                                          style={{
                                            width: `${progress.percentage}%`,
                                            backgroundColor: isParentDone
                                              ? '#2E7D6B'
                                              : '#476582',
                                          }}
                                        />
                                      </span>
                                    </button>
                                  </>
                                )}

                                {!hasChildren && totalChildrenInParent > 0 && (
                                  <>
                                    <span
                                      className="text-[#CBD3DC] select-none"
                                      aria-hidden="true"
                                    >
                                      ·
                                    </span>
                                    <span className="inline-flex items-center gap-1 text-[12px] text-task-muted whitespace-nowrap tabular-nums">
                                      <strong className="font-mono-tabular font-semibold text-task-ink">
                                        {progress.completed}/{progress.total}
                                      </strong>
                                      <span>việc con xong</span>
                                    </span>
                                  </>
                                )}

                                {parentLinksNode && (
                                  <>
                                    <span
                                      className="text-[#CBD3DC] select-none"
                                      aria-hidden="true"
                                    >
                                      ·
                                    </span>
                                    {parentLinksNode}
                                  </>
                                )}

                                {parentFreshnessNode && (
                                  <>
                                    <span
                                      className="text-[#CBD3DC] select-none"
                                      aria-hidden="true"
                                    >
                                      ·
                                    </span>
                                    {parentFreshnessNode}
                                  </>
                                )}

                                {isContextOnlyParent && (
                                  <>
                                    <span
                                      className="text-[#CBD3DC] select-none"
                                      aria-hidden="true"
                                    >
                                      ·
                                    </span>
                                    <span
                                      title="Hiển thị nhóm cha để giữ ngữ cảnh cho việc con phù hợp bộ lọc"
                                      className="inline-flex items-center px-1.5 py-[1px] rounded bg-[#F2F4F7] border border-task-border-subtle text-[#526071] text-[11px] font-medium whitespace-nowrap"
                                    >
                                      Nhóm cha · ngữ cảnh
                                    </span>
                                  </>
                                )}

                                {isOrphanChildGroup && (
                                  <>
                                    <span
                                      className="text-[#CBD3DC] select-none"
                                      aria-hidden="true"
                                    >
                                      ·
                                    </span>
                                    <span className="text-[11.5px] text-task-muted">
                                      Nhóm cha không khả dụng
                                    </span>
                                  </>
                                )}

                                <ReviewBadge task={parent} />

                                {!isExpanded &&
                                  hasChildren &&
                                  childAttention &&
                                  (childAttention.overdueCount > 0 ||
                                    childAttention.newCount > 0 ||
                                    childAttention.attentionCount > 0 ||
                                    Boolean(
                                      childAttention.latestActivityRelativeTime
                                    )) && (
                                    <span
                                      className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] tabular-nums"
                                      title={
                                        childAttention.tooltipText ||
                                        undefined
                                      }
                                    >
                                      {childAttention.overdueCount > 0 && (
                                        <>
                                          <span
                                            className="text-[#CBD3DC] select-none"
                                            aria-hidden="true"
                                          >
                                            ·
                                          </span>
                                          <span className="inline-flex items-center gap-1 font-semibold text-chu-sa whitespace-nowrap">
                                            <Clock3
                                              className="w-3 h-3 shrink-0"
                                              aria-hidden="true"
                                            />
                                            <span>
                                              {childAttention.overdueCount} việc
                                              con quá hạn
                                            </span>
                                          </span>
                                        </>
                                      )}

                                      {childAttention.newCount > 0 && (
                                        <>
                                          <span
                                            className="text-[#CBD3DC] select-none"
                                            aria-hidden="true"
                                          >
                                            ·
                                          </span>
                                          <span className="font-semibold text-[#1D5B9B] whitespace-nowrap">
                                            {childAttention.newCount} việc con mới
                                          </span>
                                        </>
                                      )}

                                      {childAttention.attentionCount > 0 &&
                                        (childAttention.overdueCount === 0 ||
                                          childAttention.attentionCount >
                                            childAttention.overdueCount) && (
                                          <>
                                            <span
                                              className="text-[#CBD3DC] select-none"
                                              aria-hidden="true"
                                            >
                                              ·
                                            </span>
                                            <span className="inline-flex items-center gap-1 font-medium text-[#9A6B16] whitespace-nowrap">
                                              <AlertTriangle
                                                className="w-3 h-3 shrink-0"
                                                aria-hidden="true"
                                              />
                                              <span>
                                                {childAttention.attentionCount}{' '}
                                                việc con cần chú ý
                                              </span>
                                            </span>
                                          </>
                                        )}

                                      {childAttention.latestActivityRelativeTime && (
                                        <>
                                          <span
                                            className="text-[#CBD3DC] select-none"
                                            aria-hidden="true"
                                          >
                                            ·
                                          </span>
                                          <span className="text-[#1D5B9B] font-medium whitespace-nowrap">
                                            Cập nhật{' '}
                                            {
                                              childAttention.latestActivityRelativeTime
                                            }
                                          </span>
                                        </>
                                      )}
                                    </span>
                                  )}

                                {parent.archivedAt && (
                                  <>
                                    <span
                                      className="text-[#CBD3DC] select-none"
                                      aria-hidden="true"
                                    >
                                      ·
                                    </span>
                                    <span className="inline-flex items-center gap-1 text-task-muted">
                                      <Archive className="w-3 h-3 shrink-0" />
                                      <span>Đã lưu trữ</span>
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                        </div>
                      </div>

                      {/* Desktop Column 2: Status */}
                      <div className="hidden lg:flex items-center">
                        <StatusBadge
                          status={parent.status}
                          compact
                          soft
                          className="min-w-[108px]"
                        />
                      </div>

                      {/* Desktop Column 3: Assignees */}
                      <div className="hidden lg:block min-w-0">
                        {renderAssigneeCell(parent)}
                      </div>

                      {/* Desktop Column 4: Next Step */}
                      <div
                        className="hidden lg:block min-w-0 text-[13px] leading-[1.42]"
                        title={
                          parent.nextStep ||
                          (parentSignals.isMissingNextStep
                            ? 'Thiếu bước tiếp theo'
                            : '')
                        }
                      >
                        {renderNextStepDesktopCell(parent, parentSignals)}
                      </div>

                      {/* Desktop Column 5: Due Date */}
                      <div className="hidden lg:block">
                        {renderDueDateCell(parent, true, parentSignals)}
                      </div>
                    </div>

                    {/* Mobile & Tablet (< lg) Parent Meta — compact status + assignees + due date without Mobile divider */}
                    <div
                      className={`lg:hidden mt-1.5 sm:mt-2.5 sm:pt-2 sm:border-t sm:border-[#EEF1F5] space-y-1 sm:space-y-1.5 ${
                        hasChildren ? 'sm:pl-[38px]' : ''
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        <div className="sm:hidden shrink-0">
                          <StatusBadge status={parent.status} compact soft />
                        </div>
                        <div className="min-w-0 flex-1">
                          {renderAssigneeCell(parent)}
                        </div>
                        {parent.dueDate && (
                          <div className="shrink-0 text-xs text-task-muted flex items-center gap-1">
                            <span>Hạn:</span>
                            {renderDueDateCell(parent, false, parentSignals)}
                          </div>
                        )}
                      </div>
                      {parent.nextStep && parent.nextStep.trim() ? (
                        <div className="text-[12.5px] sm:text-[13px] text-[#475569] leading-[1.4] break-words">
                          <span className="text-task-muted font-medium">
                            Bước tiếp:{' '}
                          </span>
                          {parent.nextStep}
                        </div>
                      ) : (
                        parentSignals.isMissingNextStep && (
                          <div className="inline-flex items-center gap-1 text-[11.5px] sm:text-[12px] font-medium text-[#9A6B16]">
                            <AlertTriangle
                              className="w-3.5 h-3.5 shrink-0"
                              aria-hidden="true"
                            />
                            <span>Thiếu bước tiếp theo</span>
                          </div>
                        )
                      )}
                    </div>
                  </div>

                  {/* Nested Child Rows — same pure white surface, crisp dividers & neutral tree connectors */}
                  {isExpanded && (
                    <div
                      id={childrenRegionId}
                      className="relative border-t border-task-border-subtle bg-white divide-y divide-[#EEF1F5] rounded-b-xl"
                    >
                      {children.map((child, childIdx) => {
                        const isLastChild = childIdx === children.length - 1;
                        const childLinksNode = renderTaskLinkActions(child);
                        const childSignals =
                          signalsById.get(child.id) ??
                          evaluateTaskSignals(child, effectiveNow);
                        const childFreshnessNode =
                          renderFreshnessSignal(childSignals);
                        const effChildCat = getEffectiveCategory(
                          child,
                          visiblePool,
                          categories
                        );
                        const hasDistinctChildCategory =
                          !effChildCat.inherited &&
                          Boolean(effChildCat.category) &&
                          (effChildCat.categoryId
                            ? effChildCat.categoryId !== effCat.categoryId
                            : effChildCat.category.toLowerCase() !==
                              effCat.category.toLowerCase());
                        const childReviewSummary =
                          getTaskDataReviewSummary(child);
                        const hasChildDataReview =
                          childReviewSummary.dataFlags.length > 0;
                        const hasChildMetaRow =
                          hasDistinctChildCategory ||
                          hasChildDataReview ||
                          Boolean(childLinksNode) ||
                          Boolean(childFreshnessNode) ||
                          Boolean(child.archivedAt);

                        return (
                          <div
                            key={child.id}
                            onClick={() => onSelectTask(child.id)}
                            className="relative pl-6 pr-3 py-2 sm:px-5 sm:py-2.5 bg-white hover:bg-[#FAFBFD] transition-colors cursor-pointer last:rounded-b-xl"
                          >
                            {/* Mobile (< sm) subtle neutral tree connector */}
                            <span
                              aria-hidden="true"
                              className={`sm:hidden absolute left-[12px] top-0 w-px bg-task-border pointer-events-none ${
                                isLastChild ? 'h-[18px]' : 'bottom-0'
                              }`}
                            />
                            <span
                              aria-hidden="true"
                              className="sm:hidden absolute left-[12px] top-[18px] w-[9px] h-px bg-task-border pointer-events-none"
                            />

                            {/* Tablet & Desktop (sm+) subtle neutral tree connector aligned under parent chevron */}
                            <span
                              aria-hidden="true"
                              className={`hidden sm:block absolute left-[33px] top-0 w-px bg-task-border pointer-events-none ${
                                isLastChild ? 'h-[21px]' : 'bottom-0'
                              }`}
                            />
                            <span
                              aria-hidden="true"
                              className="hidden sm:block absolute left-[33px] top-[21px] w-[22px] h-px bg-task-border pointer-events-none"
                            />

                            <div className={DESKTOP_GRID_COLS}>
                              {/* Column 1: Indented Unboxed Child Code + Subordinate Title + De-duplicated Metadata */}
                              <div className="sm:pl-[44px] min-w-0">
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0 flex-1">
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onSelectTask(child.id);
                                      }}
                                      aria-label={`Mở chi tiết công việc ${child.displayCode}: ${child.title}`}
                                      className="text-left w-full group focus-visible:outline-2 focus-visible:outline-lam-sang rounded-sm"
                                    >
                                      <div className="flex items-baseline gap-1.5 min-w-0">
                                        <span className="font-mono-tabular text-[12px] font-medium text-task-muted shrink-0">
                                          {child.displayCode}
                                        </span>
                                        <span className="min-w-0 flex-1 text-[13.5px] sm:text-[14px] font-medium text-[#24364E] group-hover:text-task-navy group-hover:underline decoration-task-gold/75 underline-offset-4 leading-[1.38] sm:leading-[1.4] break-words transition-colors">
                                          {child.title}
                                        </span>
                                      </div>
                                    </button>

                                    {hasChildMetaRow && (
                                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] leading-5 text-task-muted">
                                        {hasDistinctChildCategory && (
                                          <CategoryChip
                                            categoryId={effChildCat.categoryId}
                                            categoryName={effChildCat.category}
                                            color={effChildCat.color}
                                          />
                                        )}
                                        {hasDistinctChildCategory &&
                                          childLinksNode && (
                                            <span
                                              className="text-[#CBD3DC] select-none"
                                              aria-hidden="true"
                                            >
                                              ·
                                            </span>
                                          )}
                                        {childLinksNode}
                                        {childFreshnessNode && (
                                          <>
                                            {(hasDistinctChildCategory ||
                                              childLinksNode) && (
                                              <span
                                                className="text-[#CBD3DC] select-none"
                                                aria-hidden="true"
                                              >
                                                ·
                                              </span>
                                            )}
                                            {childFreshnessNode}
                                          </>
                                        )}
                                        <ReviewBadge task={child} />
                                        {child.archivedAt && (
                                          <>
                                            {(hasDistinctChildCategory ||
                                              childLinksNode ||
                                              childFreshnessNode) && (
                                              <span
                                                className="text-[#CBD3DC] select-none"
                                                aria-hidden="true"
                                              >
                                                ·
                                              </span>
                                            )}
                                            <span className="inline-flex items-center gap-1 text-task-muted">
                                              <Archive className="w-3 h-3 shrink-0" />
                                              <span>Đã lưu trữ</span>
                                            </span>
                                          </>
                                        )}
                                      </div>
                                    )}
                                  </div>

                                  {/* Tablet (sm..md) StatusBadge — hidden on Mobile so Child Title uses 100% width */}
                                  <div className="hidden sm:block lg:hidden shrink-0">
                                    <StatusBadge
                                      status={child.status}
                                      compact
                                      soft
                                    />
                                  </div>
                                </div>
                              </div>

                              {/* Desktop Column 2: Child Status */}
                              <div className="hidden lg:flex items-center">
                                <StatusBadge
                                  status={child.status}
                                  compact
                                  soft
                                  className="min-w-[108px]"
                                />
                              </div>

                              {/* Desktop Column 3: Child Assignees */}
                              <div className="hidden lg:block min-w-0">
                                {renderAssigneeCell(child)}
                              </div>

                              {/* Desktop Column 4: Child Next Step */}
                              <div
                                className="hidden lg:block min-w-0 text-[13px] leading-[1.42]"
                                title={
                                  child.nextStep ||
                                  (childSignals.isMissingNextStep
                                    ? 'Thiếu bước tiếp theo'
                                    : '')
                                }
                              >
                                {renderNextStepDesktopCell(child, childSignals)}
                              </div>

                              {/* Desktop Column 5: Child Due Date */}
                              <div className="hidden lg:block">
                                {renderDueDateCell(child, true, childSignals)}
                              </div>
                            </div>

                            {/* Mobile & Tablet (< lg) Child Meta — compact inline status + assignees + due date */}
                            <div className="lg:hidden pl-0 sm:pl-[44px] mt-1 sm:mt-1.5 space-y-1">
                              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                                <div className="sm:hidden shrink-0">
                                  <StatusBadge
                                    status={child.status}
                                    compact
                                    soft
                                  />
                                </div>
                                <div className="min-w-0 flex-1">
                                  {renderAssigneeCell(child)}
                                </div>
                                {child.dueDate && (
                                  <div className="shrink-0 text-xs text-task-muted flex items-center gap-1">
                                    <span>Hạn:</span>
                                    {renderDueDateCell(
                                      child,
                                      false,
                                      childSignals
                                    )}
                                  </div>
                                )}
                              </div>
                              {child.nextStep && child.nextStep.trim() ? (
                                <div className="text-[12.5px] sm:text-[13px] text-[#475569] leading-[1.4] break-words">
                                  <span className="text-task-muted font-medium">
                                    Bước tiếp:{' '}
                                  </span>
                                  {child.nextStep}
                                </div>
                              ) : (
                                childSignals.isMissingNextStep && (
                                  <div className="inline-flex items-center gap-1 text-[11.5px] sm:text-[12px] font-medium text-[#9A6B16]">
                                    <AlertTriangle
                                      className="w-3.5 h-3.5 shrink-0"
                                      aria-hidden="true"
                                    />
                                    <span>Thiếu bước tiếp theo</span>
                                  </div>
                                )
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>

      {/* Footer Summary & Archive Toggle */}
      <div className="pt-1 flex flex-wrap items-center justify-between gap-2 text-xs sm:text-[13px] text-task-muted">
        <span className="tabular-nums">
          {viewMode === 'flat' ? (
            <>
              Hiển thị{' '}
              <strong className="font-semibold text-task-ink">
                {flatTasks.length}
              </strong>{' '}
              công việc trong danh sách ưu tiên
            </>
          ) : (
            <>
              Hiển thị{' '}
              <strong className="font-semibold text-task-ink">
                {filteredTree.length}
              </strong>{' '}
              nhóm việc cha
              {visibleChildCount > 0
                ? ` và ${visibleChildCount} việc con${
                    expandedChildCount < visibleChildCount
                      ? ` (${expandedChildCount} đang mở)`
                      : ''
                  }`
                : ''}
            </>
          )}
        </span>
        <button
          type="button"
          onClick={() => setShowArchived((v) => !v)}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium text-task-muted hover:text-task-ink hover:bg-[#EAE7DF] transition-colors min-h-[40px]"
        >
          <Archive className="w-3.5 h-3.5 shrink-0" />
          <span>
            {showArchived ? 'Ẩn việc đã lưu trữ' : 'Xem việc đã lưu trữ'}
          </span>
        </button>
      </div>
      </div>
    </>
  );
};
