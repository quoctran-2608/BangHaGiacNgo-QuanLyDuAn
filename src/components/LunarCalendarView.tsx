import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BellOff,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock3,
  ExternalLink,
  HelpCircle,
  Info,
  Loader2,
  Moon,
  RefreshCw,
} from 'lucide-react';
import {
  buildSolarMonthGrid,
  DEFAULT_REMINDER_HOUR_VN,
  DEFAULT_REMINDER_MINUTE_VN,
  formatLunarFull,
  formatLunarShort,
  formatSolarDisplayVN,
  formatSolarIso,
  getCalendarDayInfo,
  getLunarLeapMonthVN,
  getUpcomingLunarReminders,
  getVietnamToday,
  LunarCalendarDayInfo,
  SolarDate,
  SUPPORTED_MAX_YEAR,
  SUPPORTED_MIN_YEAR,
  VIETNAM_TIMEZONE,
  WEEKDAY_SHORT_VI,
} from '../../shared/lunarCalendar';
import { CategoryItem, ProjectMember, TaskItem } from '../types/project';
import {
  fetchLunarReminderStatus,
  getExpectedPreviewTimeVN,
  LunarStatusInput,
  resolveLunarReminderUiModel,
} from '../utils/lunarReminderStatus';
import {
  getEffectiveCategory,
  isTaskOverdue,
  resolveTaskAssignees,
} from '../utils/taskHelpers';
import { StatusBadge } from './StatusBadge';

interface LunarCalendarViewProps {
  /** Tasks already scoped by the active user's RBAC view in App.tsx */
  tasks: TaskItem[];
  categories?: CategoryItem[];
  members?: ProjectMember[];
  currentUser: ProjectMember;
  onSelectTask: (taskId: string) => void;
  /** Optional reference date override (used for deterministic testing) */
  referenceDate?: Date;
  /** Optional initial status override (used for deterministic SSR/unit tests) */
  initialReminderStatus?: LunarStatusInput;
  /** Optional auth token provider override (defaults to active Firebase Auth session in browser) */
  getAuthToken?: () => Promise<string | null>;
  /** Optional flag to skip automatic fetch on mount (used in tests) */
  disableStatusAutoFetch?: boolean;
}

const MONTH_OPTIONS = Array.from({ length: 12 }, (_, idx) => idx + 1);
const YEAR_OPTIONS = Array.from(
  { length: SUPPORTED_MAX_YEAR - SUPPORTED_MIN_YEAR + 1 },
  (_, idx) => SUPPORTED_MIN_YEAR + idx
);

const WEEKDAY_DESKTOP_LABELS = [
  'Thứ 2',
  'Thứ 3',
  'Thứ 4',
  'Thứ 5',
  'Thứ 6',
  'Thứ 7',
  'Chủ nhật',
] as const;

export const LunarCalendarView: React.FC<LunarCalendarViewProps> = ({
  tasks,
  categories = [],
  members = [],
  onSelectTask,
  referenceDate,
  initialReminderStatus,
  getAuthToken,
  disableStatusAutoFetch = false,
}) => {
  const todayVN: SolarDate = useMemo(
    () => getVietnamToday(referenceDate),
    [referenceDate]
  );
  const todayIso = useMemo(() => formatSolarIso(todayVN), [todayVN]);

  const [viewYear, setViewYear] = useState<number>(todayVN.year);
  const [viewMonth, setViewMonth] = useState<number>(todayVN.month);
  const [reminderStatusInput, setReminderStatusInput] = useState<LunarStatusInput>(
    initialReminderStatus ?? { kind: 'loading' }
  );
  const [isRefreshingStatus, setIsRefreshingStatus] = useState<boolean>(false);
  const statusAbortRef = useRef<AbortController | null>(null);

  const resolveAuthToken = useCallback(async (): Promise<string | null> => {
    if (getAuthToken) {
      return getAuthToken();
    }
    if (typeof window === 'undefined') {
      return null;
    }
    try {
      const { auth } = await import('../firebase');
      return auth.currentUser ? await auth.currentUser.getIdToken() : null;
    } catch {
      return null;
    }
  }, [getAuthToken]);

  const loadReminderStatus = useCallback(async () => {
    if (typeof window === 'undefined') return;

    statusAbortRef.current?.abort();
    const controller = new AbortController();
    statusAbortRef.current = controller;

    setIsRefreshingStatus(true);
    try {
      const nextStatus = await fetchLunarReminderStatus({
        getAuthToken: resolveAuthToken,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setReminderStatusInput(nextStatus);
      }
    } finally {
      if (!controller.signal.aborted) {
        setIsRefreshingStatus(false);
      }
    }
  }, [resolveAuthToken]);

  useEffect(() => {
    if (disableStatusAutoFetch || initialReminderStatus) {
      return;
    }
    void loadReminderStatus();
    return () => {
      statusAbortRef.current?.abort();
    };
  }, [disableStatusAutoFetch, initialReminderStatus, loadReminderStatus]);

  const expectedPreviewTimeVN = useMemo(() => getExpectedPreviewTimeVN(), []);
  const reminderStatusModel = useMemo(
    () => resolveLunarReminderUiModel(reminderStatusInput, expectedPreviewTimeVN),
    [reminderStatusInput, expectedPreviewTimeVN]
  );
  const [selectedIso, setSelectedIso] = useState<string>(todayIso);
  const [taskScopeFilter, setTaskScopeFilter] = useState<'all' | 'overdue'>('all');

  // Filter strictly within the already-authorized `tasks` prop (no extra Firestore query)
  const visibleDueTasks = useMemo(() => {
    return tasks
      .filter((t) => !t.archivedAt && !t.isTestRecord && Boolean(t.dueDate))
      .sort((a, b) => {
        const dA = a.dueDate ?? '';
        const dB = b.dueDate ?? '';
        if (dA !== dB) return dA.localeCompare(dB);
        return a.sortOrder - b.sortOrder;
      });
  }, [tasks]);

  const tasksByDateIso = useMemo(() => {
    const map = new Map<string, TaskItem[]>();
    for (const task of visibleDueTasks) {
      if (!task.dueDate) continue;
      const list = map.get(task.dueDate);
      if (list) {
        list.push(task);
      } else {
        map.set(task.dueDate, [task]);
      }
    }
    return map;
  }, [visibleDueTasks]);

  const gridCells = useMemo(
    () => buildSolarMonthGrid(viewYear, viewMonth),
    [viewYear, viewMonth]
  );

  const selectedDayInfo: LunarCalendarDayInfo = useMemo(() => {
    const matched = gridCells.find((c) => c.solarIso === selectedIso);
    if (matched) return matched;
    const [y, m, d] = selectedIso.split('-').map(Number);
    if (y && m && d) {
      return getCalendarDayInfo({ year: y, month: m, day: d });
    }
    return getCalendarDayInfo(todayVN);
  }, [gridCells, selectedIso, todayVN]);

  const selectedDayTasks = useMemo(
    () => tasksByDateIso.get(selectedDayInfo.solarIso) ?? [],
    [tasksByDateIso, selectedDayInfo.solarIso]
  );

  // Upcoming 6 reminders on lunar days 14 & 28 (including leap months by default)
  const upcomingReminders = useMemo(
    () =>
      getUpcomingLunarReminders(todayVN, {
        count: 6,
        includeLeapMonths: true,
        hourVN: DEFAULT_REMINDER_HOUR_VN,
        minuteVN: DEFAULT_REMINDER_MINUTE_VN,
      }),
    [todayVN]
  );

  // Determine lunar months spanned by the currently viewed solar month
  const lunarMonthSpanLabel = useMemo(() => {
    const inMonth = gridCells.filter((c) => c.inCurrentMonth);
    if (inMonth.length === 0) return '';
    const first = inMonth[0].lunar;
    const last = inMonth[inMonth.length - 1].lunar;
    const fmt = (l: typeof first) =>
      `Tháng ${l.month}${l.isLeapMonth ? ' (Nhuận)' : ''}`;
    if (
      first.year === last.year &&
      first.month === last.month &&
      first.isLeapMonth === last.isLeapMonth
    ) {
      return `${fmt(first)} · Năm ${first.year}`;
    }
    if (first.year === last.year) {
      return `${fmt(first)} – ${fmt(last)} · Năm ${first.year}`;
    }
    return `${fmt(first)}/${first.year} – ${fmt(last)}/${last.year}`;
  }, [gridCells]);

  const viewLunarLeapMonth = useMemo(() => {
    const inMonth = gridCells.filter((c) => c.inCurrentMonth);
    const hasLeapInCurrentView = inMonth.some((c) => c.lunar.isLeapMonth);
    const sampleLunarYear = inMonth[Math.floor(inMonth.length / 2)]?.lunar.year ?? viewYear;
    const leapMonthOfYear =
      sampleLunarYear >= SUPPORTED_MIN_YEAR && sampleLunarYear <= SUPPORTED_MAX_YEAR
        ? getLunarLeapMonthVN(sampleLunarYear)
        : null;
    return { hasLeapInCurrentView, sampleLunarYear, leapMonthOfYear };
  }, [gridCells, viewYear]);

  const monthPrefix = `${String(viewYear).padStart(4, '0')}-${String(viewMonth).padStart(2, '0')}-`;
  const tasksInCurrentMonth = useMemo(() => {
    const list = visibleDueTasks.filter((t) => t.dueDate?.startsWith(monthPrefix));
    if (taskScopeFilter === 'overdue') {
      return list.filter((t) => isTaskOverdue(t, referenceDate));
    }
    return list;
  }, [visibleDueTasks, monthPrefix, taskScopeFilter, referenceDate]);

  const canGoPrev =
    viewYear > SUPPORTED_MIN_YEAR || (viewYear === SUPPORTED_MIN_YEAR && viewMonth > 1);
  const canGoNext =
    viewYear < SUPPORTED_MAX_YEAR || (viewYear === SUPPORTED_MAX_YEAR && viewMonth < 12);

  const handlePrevMonth = () => {
    if (!canGoPrev) return;
    if (viewMonth === 1) {
      setViewYear((y) => y - 1);
      setViewMonth(12);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const handleNextMonth = () => {
    if (!canGoNext) return;
    if (viewMonth === 12) {
      setViewYear((y) => y + 1);
      setViewMonth(1);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const handleJumpToToday = () => {
    setViewYear(todayVN.year);
    setViewMonth(todayVN.month);
    setSelectedIso(todayIso);
  };

  const handleSelectDate = (cell: LunarCalendarDayInfo & { inCurrentMonth: boolean }) => {
    setSelectedIso(cell.solarIso);
    if (!cell.inCurrentMonth) {
      setViewYear(cell.solar.year);
      setViewMonth(cell.solar.month);
    }
  };

  const handleJumpToSolarDate = (solar: SolarDate) => {
    setViewYear(solar.year);
    setViewMonth(solar.month);
    setSelectedIso(formatSolarIso(solar));
  };

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1 min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold text-huyen-lam tracking-tight text-balance">
            Lịch Âm – Dương
          </h1>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted">
            <span>Múi giờ Việt Nam ({VIETNAM_TIMEZONE}, UTC+7)</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              Hôm nay: {formatSolarDisplayVN(todayVN)}
            </span>
            <span aria-hidden="true">·</span>
            <span>{formatLunarFull(getCalendarDayInfo(todayVN).lunar)}</span>
          </div>
        </div>

        {/* Navigation & Month/Year Controls */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleJumpToToday}
            className="px-3.5 py-2 min-h-[40px] rounded-lg border border-minh-kim-border bg-minh-kim-soft text-minh-kim-ink hover:bg-[#F5EBD0] text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
          >
            Hôm nay
          </button>

          <div className="inline-flex items-center rounded-lg border border-nga-xam bg-white overflow-hidden">
            <button
              type="button"
              onClick={handlePrevMonth}
              disabled={!canGoPrev}
              aria-label="Tháng trước"
              title="Tháng trước"
              className="p-2 min-h-[40px] min-w-[40px] flex items-center justify-center text-huyen-lam hover:bg-nga-thien disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <div className="flex items-center border-x border-nga-xam">
              <label htmlFor="lunar-cal-month" className="sr-only">
                Chọn tháng dương lịch
              </label>
              <select
                id="lunar-cal-month"
                value={viewMonth}
                onChange={(e) => setViewMonth(Number(e.target.value))}
                className="min-h-[40px] bg-transparent pl-2.5 pr-1.5 py-1.5 text-xs sm:text-sm font-semibold text-huyen-lam tabular-nums cursor-pointer focus:outline-none"
              >
                {MONTH_OPTIONS.map((m) => (
                  <option key={m} value={m}>
                    Tháng {m}
                  </option>
                ))}
              </select>

              <label htmlFor="lunar-cal-year" className="sr-only">
                Chọn năm dương lịch
              </label>
              <select
                id="lunar-cal-year"
                value={viewYear}
                onChange={(e) => setViewYear(Number(e.target.value))}
                className="min-h-[40px] bg-transparent pl-1 pr-2.5 py-1.5 text-xs sm:text-sm font-semibold text-huyen-lam tabular-nums cursor-pointer focus:outline-none"
              >
                {YEAR_OPTIONS.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={handleNextMonth}
              disabled={!canGoNext}
              aria-label="Tháng sau"
              title="Tháng sau"
              className="p-2 min-h-[40px] min-w-[40px] flex items-center justify-center text-huyen-lam hover:bg-nga-thien disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Main Responsive Split Layout: Calendar Grid (Left) + Side Detail & Reminders (Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left: Monthly Lunar-Solar Grid */}
        <section
          aria-label="Lưới lịch tháng Âm – Dương"
          className="xl:col-span-8 bg-white border border-nga-xam rounded-xl overflow-hidden"
        >
          {/* Month Sub-header */}
          <div className="px-4 py-3 border-b border-nga-xam bg-trang-nga flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <h2 className="text-base font-bold text-huyen-lam tabular-nums">
                Tháng {viewMonth}/{viewYear}
              </h2>
              <span aria-hidden="true" className="text-nga-xam">
                |
              </span>
              <span className="text-xs font-medium text-ink-muted">
                Âm lịch: {lunarMonthSpanLabel}
              </span>
              {viewLunarLeapMonth.hasLeapInCurrentView && (
                <span className="text-xs font-semibold text-chu-sa">
                  · Có ngày thuộc tháng nhuận
                </span>
              )}
            </div>

            {/* Concise Legend (accessible text + symbol, never color-only) */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-muted">
              <span className="inline-flex items-center gap-1">
                <span
                  aria-hidden="true"
                  className="inline-block w-2.5 h-2.5 rounded-sm bg-minh-kim-soft border border-minh-kim"
                />
                Nhắc 14 / 28 ÂL
              </span>
              <span className="inline-flex items-center gap-1">
                <span
                  aria-hidden="true"
                  className="inline-block w-2.5 h-2.5 rounded-sm bg-chu-sa-soft border border-chu-sa-border"
                />
                Mùng 1 / Rằm / Tết
              </span>
              <span className="inline-flex items-center gap-1">
                <span
                  aria-hidden="true"
                  className="inline-block w-2.5 h-2.5 rounded-sm bg-huyen-lam"
                />
                Hạn công việc
              </span>
            </div>
          </div>

          {/* Weekday Header Row (Monday -> Sunday) */}
          <div className="grid grid-cols-7 border-b border-nga-xam bg-nga-thien/70">
            {WEEKDAY_DESKTOP_LABELS.map((label, idx) => (
              <div
                key={label}
                className={`py-2 px-1 text-center text-[11px] sm:text-xs font-semibold ${
                  idx === 6 ? 'text-chu-sa' : 'text-huyen-lam/80'
                }`}
              >
                <span className="hidden sm:inline">{label}</span>
                <span className="sm:hidden">{WEEKDAY_SHORT_VI[idx]}</span>
              </div>
            ))}
          </div>

          {/* 7-Column Calendar Cells */}
          <div className="grid grid-cols-7 divide-x divide-y divide-nga-xam/75">
            {gridCells.map((cell) => {
              const isToday = cell.solarIso === todayIso;
              const isSelected = cell.solarIso === selectedDayInfo.solarIso;
              const dayTasks = tasksByDateIso.get(cell.solarIso) ?? [];
              const hasOverdue = dayTasks.some((t) =>
                isTaskOverdue(t, referenceDate)
              );
              const { lunar } = cell;
              const isTetOrEve = lunar.isTetDay1 || lunar.isLunarNewYearEve;
              const isMung1OrRam = lunar.isMung1 || lunar.isRam;
              const isReminder = lunar.isReminderDay;

              const cellBgClass = !cell.inCurrentMonth
                ? 'bg-nga-thien/55 text-ink-muted/65'
                : isTetOrEve
                ? 'bg-chu-sa-soft/85 hover:bg-chu-sa-soft'
                : isReminder
                ? 'bg-minh-kim-soft/75 hover:bg-minh-kim-soft'
                : 'bg-white hover:bg-nga-thien/70';

              const selectionRingClass = isSelected
                ? 'ring-2 ring-inset ring-huyen-lam z-10'
                : isToday
                ? 'ring-2 ring-inset ring-minh-kim z-10'
                : '';

              return (
                <button
                  key={cell.solarIso}
                  type="button"
                  onClick={() => handleSelectDate(cell)}
                  aria-label={`Ngày ${cell.solar.day} tháng ${cell.solar.month} năm ${cell.solar.year}, âm lịch ${lunar.day}/${lunar.month}${lunar.isLeapMonth ? ' nhuận' : ''}${isReminder ? `, ngày nhắc ${lunar.day} âm lịch` : ''}${dayTasks.length > 0 ? `, ${dayTasks.length} công việc đến hạn` : ''}`}
                  aria-pressed={isSelected}
                  className={`relative min-h-[76px] sm:min-h-[104px] p-1.5 sm:p-2 text-left flex flex-col justify-between transition-colors focus-visible:z-20 ${cellBgClass} ${selectionRingClass}`}
                >
                  {/* Top Row: Solar Day (Primary) + Marker */}
                  <div className="flex items-start justify-between gap-1 w-full">
                    <span
                      className={`inline-flex items-center justify-center tabular-nums leading-none text-sm sm:text-base font-bold ${
                        isToday
                          ? 'w-6 h-6 sm:w-7 sm:h-7 rounded-md bg-huyen-lam text-kim-quang'
                          : !cell.inCurrentMonth
                          ? 'text-ink-muted/60'
                          : cell.weekdayIndex === 6
                          ? 'text-chu-sa'
                          : 'text-huyen-lam'
                      }`}
                    >
                      {cell.solar.day}
                    </span>

                    {/* Compact semantic indicator on top-right */}
                    {isReminder && cell.inCurrentMonth && (
                      <span className="text-[10px] font-semibold text-minh-kim-ink leading-tight text-right">
                        <span className="hidden sm:inline">Nhắc {lunar.day}</span>
                        <span className="sm:hidden">{lunar.day}ÂL</span>
                      </span>
                    )}
                    {!isReminder && isTetOrEve && cell.inCurrentMonth && (
                      <span className="text-[10px] font-bold text-chu-sa leading-tight text-right">
                        {lunar.isTetDay1 ? 'Tết' : 'G.Thừa'}
                      </span>
                    )}
                    {!isReminder && !isTetOrEve && isMung1OrRam && cell.inCurrentMonth && (
                      <span className="text-[10px] font-semibold text-chu-sa leading-tight text-right">
                        {lunar.isMung1 ? 'M1' : 'Rằm'}
                      </span>
                    )}
                  </div>

                  {/* Middle: Task due indicators */}
                  {dayTasks.length > 0 && (
                    <div className="my-1 w-full space-y-0.5">
                      {/* Desktop: show up to 2 task titles */}
                      <div className="hidden sm:block space-y-0.5">
                        {dayTasks.slice(0, 2).map((task) => {
                          const overdue = isTaskOverdue(task, referenceDate);
                          return (
                            <div
                              key={task.id}
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelectTask(task.id);
                              }}
                              title={`${task.displayCode} · ${task.title}`}
                              className={`text-[10px] leading-snug px-1.5 py-0.5 rounded truncate font-medium cursor-pointer transition-colors ${
                                overdue
                                  ? 'bg-chu-sa text-white hover:bg-chu-sa/90'
                                  : 'bg-huyen-lam/10 text-huyen-lam hover:bg-huyen-lam/20'
                              }`}
                            >
                              <span className="font-mono-tabular mr-1">
                                {task.displayCode}
                              </span>
                              {task.title}
                            </div>
                          );
                        })}
                        {dayTasks.length > 2 && (
                          <div className="text-[10px] font-semibold text-ink-muted pl-1 tabular-nums">
                            +{dayTasks.length - 2} việc khác
                          </div>
                        )}
                      </div>

                      {/* Mobile: compact due count */}
                      <div className="sm:hidden">
                        <span
                          className={`inline-block text-[10px] font-semibold px-1 py-0.5 rounded tabular-nums ${
                            hasOverdue
                              ? 'bg-chu-sa text-white'
                              : 'bg-huyen-lam text-white'
                          }`}
                        >
                          {dayTasks.length} việc
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Bottom Row: Lunar Date (Secondary) + Leap Month Label */}
                  <div className="w-full flex items-baseline justify-between gap-1 pt-0.5">
                    <span
                      className={`text-[11px] sm:text-xs tabular-nums leading-tight truncate ${
                        !cell.inCurrentMonth
                          ? 'text-ink-muted/55'
                          : isTetOrEve || isMung1OrRam
                          ? 'font-semibold text-chu-sa'
                          : isReminder
                          ? 'font-semibold text-minh-kim-ink'
                          : 'text-ink-muted'
                      }`}
                    >
                      {formatLunarShort(lunar, lunar.day === 1 || lunar.isLeapMonth)}
                    </span>

                    {lunar.isLeapMonth && cell.inCurrentMonth && (
                      <span className="hidden sm:inline text-[10px] font-semibold text-chu-sa shrink-0">
                        Nhuận
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Month Footer Info */}
          {viewLunarLeapMonth.leapMonthOfYear && (
            <div className="px-4 py-2.5 border-t border-nga-xam bg-nga-thien/60 text-xs text-ink-muted flex items-center gap-2">
              <Info className="w-3.5 h-3.5 text-minh-kim-ink shrink-0" />
              <span>
                Năm âm lịch {viewLunarLeapMonth.sampleLunarYear} có{' '}
                <strong className="font-semibold text-huyen-lam">
                  tháng {viewLunarLeapMonth.leapMonthOfYear} nhuận
                </strong>
                .
              </span>
            </div>
          )}
        </section>

        {/* Right Column: Selected Day Inspector + Upcoming 14/28 Reminders Preview */}
        <aside className="xl:col-span-4 space-y-5">
          {/* Selected Day Details */}
          <section
            aria-label="Chi tiết ngày đang chọn"
            className="bg-white border border-nga-xam rounded-xl p-4 space-y-3.5"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-0.5 min-w-0">
                <div className="text-xs font-medium text-ink-muted">
                  {selectedDayInfo.weekdayName}
                  {selectedDayInfo.solarIso === todayIso ? ' · Hôm nay' : ''}
                </div>
                <h3 className="text-lg font-bold text-huyen-lam tabular-nums">
                  {formatSolarDisplayVN(selectedDayInfo.solar)}
                </h3>
              </div>

              <div className="text-right shrink-0">
                <div className="text-xs font-semibold text-minh-kim-ink tabular-nums">
                  ÂL {selectedDayInfo.lunar.day}/{selectedDayInfo.lunar.month}
                  {selectedDayInfo.lunar.isLeapMonth ? ' (Nhuận)' : ''}
                </div>
                <div className="text-[11px] text-ink-muted">
                  Tháng {selectedDayInfo.lunar.isFullMonth ? 'đủ (30 ngày)' : 'thiếu (29 ngày)'}
                </div>
              </div>
            </div>

            <div className="pt-2.5 border-t border-nga-xam/80 space-y-1.5 text-xs">
              <div className="text-huyen-lam font-medium">
                {formatLunarFull(selectedDayInfo.lunar)}
              </div>
              <div className="text-ink-muted flex flex-wrap gap-x-2 gap-y-0.5">
                <span>Ngày {selectedDayInfo.canChi.day}</span>
                <span aria-hidden="true">·</span>
                <span>Tháng {selectedDayInfo.canChi.month}</span>
                <span aria-hidden="true">·</span>
                <span>Năm {selectedDayInfo.canChi.year}</span>
              </div>

              {(selectedDayInfo.specialLabel || selectedDayInfo.lunar.isReminderDay) && (
                <div className="pt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                  {selectedDayInfo.specialLabel && (
                    <span className="font-semibold text-chu-sa">
                      {selectedDayInfo.specialLabel}
                    </span>
                  )}
                  {selectedDayInfo.specialLabel && selectedDayInfo.lunar.isReminderDay && (
                    <span aria-hidden="true" className="text-ink-muted">
                      ·
                    </span>
                  )}
                  {selectedDayInfo.lunar.isReminderDay && (
                    <span className="font-semibold text-minh-kim-ink">
                      Ngày nhắc định kỳ {selectedDayInfo.lunar.day} âm lịch
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* Tasks Due on Selected Day */}
            <div className="pt-3 border-t border-nga-xam/80 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-huyen-lam">
                  Công việc đến hạn ngày này
                </span>
                <span className="text-ink-muted tabular-nums">
                  {selectedDayTasks.length} việc
                </span>
              </div>

              {selectedDayTasks.length === 0 ? (
                <p className="text-xs text-ink-muted py-1">
                  Không có công việc nào đến hạn trong ngày này.
                </p>
              ) : (
                <div className="divide-y divide-nga-xam/70 border border-nga-xam/80 rounded-lg overflow-hidden">
                  {selectedDayTasks.map((task) => {
                    const overdue = isTaskOverdue(task, referenceDate);
                    const effCat = getEffectiveCategory(task, tasks, categories);
                    const assignees = resolveTaskAssignees(task, members);
                    const assigneeNames = assignees.assignedMembers
                      .map((m) => m.displayName)
                      .join(', ');

                    return (
                      <button
                        key={task.id}
                        type="button"
                        onClick={() => onSelectTask(task.id)}
                        className="w-full p-2.5 text-left bg-white hover:bg-nga-thien transition-colors flex flex-col gap-1.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <span className="font-mono-tabular text-[11px] font-semibold text-ink-muted mr-1.5">
                              {task.displayCode}
                            </span>
                            <span className="text-xs font-semibold text-huyen-lam break-words">
                              {task.title}
                            </span>
                          </div>
                          <ExternalLink className="w-3.5 h-3.5 text-ink-muted shrink-0 mt-0.5" />
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-ink-muted">
                          <StatusBadge status={task.status} compact />
                          {overdue && (
                            <span className="font-semibold text-chu-sa">Quá hạn</span>
                          )}
                          <span>{effCat.category}</span>
                          {assigneeNames && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="truncate max-w-[160px]">{assigneeNames}</span>
                            </>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          {/* Upcoming 14th & 28th Lunar Reminders with Live Runtime Status */}
          <section
            aria-label="Lịch nhắc ngày 14 và 28 âm lịch"
            className="bg-white border border-nga-xam rounded-xl p-4 space-y-3"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-0.5">
                <h3 className="text-sm font-bold text-huyen-lam flex items-center gap-1.5">
                  <Moon className="w-4 h-4 text-minh-kim shrink-0" />
                  <span>Lịch nhắc 14 &amp; 28 Âm lịch sắp tới</span>
                </h3>
                <p className="text-xs text-ink-muted">
                  Lịch xem trước: {String(DEFAULT_REMINDER_HOUR_VN).padStart(2, '0')}:{String(DEFAULT_REMINDER_MINUTE_VN).padStart(2, '0')} ({VIETNAM_TIMEZONE}) · Gồm cả tháng nhuận
                </p>
              </div>

              {!disableStatusAutoFetch && (
                <button
                  type="button"
                  onClick={() => void loadReminderStatus()}
                  disabled={isRefreshingStatus}
                  title="Kiểm tra lại trạng thái dịch vụ nhắc lịch"
                  aria-label="Kiểm tra lại trạng thái dịch vụ nhắc lịch"
                  className="p-1.5 rounded-lg border border-nga-xam text-ink-muted hover:text-huyen-lam hover:bg-nga-thien transition-colors disabled:opacity-50 shrink-0"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${isRefreshingStatus ? 'animate-spin' : ''}`}
                  />
                </button>
              )}
            </div>

            {/* Live Lunar Reminder Status Banner (6 honest runtime states) */}
            <div
              role="status"
              data-lunar-status={reminderStatusModel.state}
              data-lunar-stale={reminderStatusModel.isStale ? 'true' : 'false'}
              className={`rounded-lg border px-3 py-2.5 flex items-start gap-2.5 text-xs ${
                reminderStatusModel.state === 'active'
                  ? reminderStatusModel.isStale || reminderStatusModel.scheduleMismatchNotice
                    ? 'border-minh-kim-border bg-minh-kim-soft/80 text-huyen-lam'
                    : 'border-emerald-200 bg-emerald-50/80 text-huyen-lam'
                  : reminderStatusModel.state === 'not_configured'
                    ? 'border-chu-sa/30 bg-chu-sa-soft/70 text-huyen-lam'
                    : reminderStatusModel.state === 'unknown'
                      ? 'border-nga-xam bg-nga-thien/90 text-huyen-lam'
                      : reminderStatusModel.state === 'loading'
                        ? 'border-nga-xam bg-trang-nga text-huyen-lam'
                        : 'border-minh-kim-border bg-minh-kim-soft/80 text-huyen-lam'
              }`}
            >
              {reminderStatusModel.state === 'active' ? (
                <Bell
                  className={`w-4 h-4 shrink-0 mt-0.5 ${
                    reminderStatusModel.isStale || reminderStatusModel.scheduleMismatchNotice
                      ? 'text-minh-kim-ink'
                      : 'text-emerald-700'
                  }`}
                />
              ) : reminderStatusModel.state === 'loading' ? (
                <Loader2 className="w-4 h-4 text-huyen-lam/70 shrink-0 mt-0.5 animate-spin" />
              ) : reminderStatusModel.state === 'not_configured' ? (
                <AlertTriangle className="w-4 h-4 text-chu-sa shrink-0 mt-0.5" />
              ) : reminderStatusModel.state === 'unknown' ? (
                <HelpCircle className="w-4 h-4 text-ink-muted shrink-0 mt-0.5" />
              ) : (
                <BellOff className="w-4 h-4 text-minh-kim-ink shrink-0 mt-0.5" />
              )}

              <div className="space-y-1 leading-relaxed min-w-0">
                <div
                  className={`font-semibold ${
                    reminderStatusModel.state === 'active' &&
                    !reminderStatusModel.isStale &&
                    !reminderStatusModel.scheduleMismatchNotice
                      ? 'text-emerald-900'
                      : reminderStatusModel.state === 'not_configured'
                        ? 'text-chu-sa'
                        : reminderStatusModel.state === 'disabled'
                          ? 'text-minh-kim-ink'
                          : 'text-huyen-lam'
                  }`}
                >
                  {reminderStatusModel.headline}
                </div>

                <p className="text-[11px] text-huyen-lam/85">
                  {reminderStatusModel.detail}
                </p>

                {reminderStatusModel.secondaryNote && (
                  <p className="text-[11px] text-ink-muted">
                    {reminderStatusModel.secondaryNote}
                  </p>
                )}

                {reminderStatusModel.scheduleMismatchNotice && (
                  <p className="text-[11px] font-semibold text-chu-sa pt-0.5">
                    {reminderStatusModel.scheduleMismatchNotice}
                  </p>
                )}

                {reminderStatusModel.staleNotice && (
                  <p className="text-[11px] font-medium text-minh-kim-ink pt-0.5">
                    {reminderStatusModel.staleNotice}
                  </p>
                )}

                {reminderStatusModel.state !== 'loading' &&
                  reminderStatusModel.state !== 'unknown' &&
                  !reminderStatusModel.isStale &&
                  reminderStatusModel.verifiedAtVN && (
                    <p className="text-[10px] text-ink-muted tabular-nums">
                      Xác minh lúc {reminderStatusModel.verifiedAtVN} ({VIETNAM_TIMEZONE})
                    </p>
                  )}
              </div>
            </div>

            <div className="divide-y divide-nga-xam/75 border-t border-nga-xam/75">
              {upcomingReminders.map((item) => (
                <button
                  key={item.eventKey}
                  type="button"
                  onClick={() => handleJumpToSolarDate(item.solar)}
                  className="w-full py-2.5 px-1 text-left hover:bg-nga-thien/70 transition-colors flex items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-xs font-semibold text-huyen-lam flex flex-wrap items-center gap-x-1.5">
                      <span>{item.label}</span>
                      {item.lunar.isLeapMonth && (
                        <span className="text-[11px] font-semibold text-chu-sa">
                          · Tháng nhuận
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-ink-muted tabular-nums">
                      {item.weekdayName}, {formatSolarDisplayVN(item.solar)} · {item.scheduledTimeVN}
                    </div>
                  </div>

                  <span className="text-[11px] font-medium text-minh-kim-ink whitespace-nowrap shrink-0 tabular-nums">
                    {item.daysUntil === 0
                      ? 'Hôm nay'
                      : `Còn ${item.daysUntil} ngày`}
                  </span>
                </button>
              ))}
            </div>
          </section>
        </aside>
      </div>

      {/* Bottom Section: All Authorized Tasks Due in Currently Viewed Month */}
      <section
        aria-label="Hạn công việc trong tháng đang xem"
        className="bg-white border border-nga-xam rounded-xl overflow-hidden"
      >
        <div className="px-4 py-3 border-b border-nga-xam bg-trang-nga flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <CalendarDays className="w-4 h-4 text-huyen-lam shrink-0" />
            <h2 className="text-sm font-bold text-huyen-lam tabular-nums">
              Hạn công việc trong tháng {viewMonth}/{viewYear}
            </h2>
            <span className="text-xs text-ink-muted tabular-nums">
              ({tasksInCurrentMonth.length} việc)
            </span>
          </div>

          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-nga-thien border border-nga-xam/80 self-start sm:self-auto">
            <button
              type="button"
              onClick={() => setTaskScopeFilter('all')}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                taskScopeFilter === 'all'
                  ? 'bg-white text-huyen-lam shadow-xs font-semibold'
                  : 'text-ink-muted hover:text-huyen-lam'
              }`}
            >
              Tất cả trong tháng
            </button>
            <button
              type="button"
              onClick={() => setTaskScopeFilter('overdue')}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                taskScopeFilter === 'overdue'
                  ? 'bg-white text-chu-sa shadow-xs font-semibold'
                  : 'text-ink-muted hover:text-huyen-lam'
              }`}
            >
              Đang quá hạn
            </button>
          </div>
        </div>

        {tasksInCurrentMonth.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-ink-muted">
            {taskScopeFilter === 'overdue'
              ? `Không có công việc quá hạn nào có hạn chót trong tháng ${viewMonth}/${viewYear}.`
              : `Không có công việc nào trong phạm vi hiển thị có hạn chót vào tháng ${viewMonth}/${viewYear}.`}
          </div>
        ) : (
          <div className="divide-y divide-nga-xam/75">
            {tasksInCurrentMonth.map((task) => {
              let dueSolar: LunarCalendarDayInfo | null = null;
              if (task.dueDate) {
                try {
                  const [y, m, d] = task.dueDate.split('-').map(Number);
                  if (Number.isInteger(y) && Number.isInteger(m) && Number.isInteger(d)) {
                    dueSolar = getCalendarDayInfo({ year: y, month: m, day: d });
                  }
                } catch {
                  dueSolar = null;
                }
              }
              const overdue = isTaskOverdue(task, referenceDate);
              const effCat = getEffectiveCategory(task, tasks, categories);

              return (
                <button
                  key={task.id}
                  type="button"
                  onClick={() => onSelectTask(task.id)}
                  className="w-full px-4 py-3 text-left hover:bg-nga-thien/70 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono-tabular text-xs font-semibold text-ink-muted shrink-0">
                        {task.displayCode}
                      </span>
                      <span className="text-sm font-semibold text-huyen-lam truncate">
                        {task.title}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted">
                      <span>{effCat.category}</span>
                      {dueSolar && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">
                            Hạn: {formatSolarDisplayVN(dueSolar.solar)} (ÂL{' '}
                            {dueSolar.lunar.day}/{dueSolar.lunar.month}
                            {dueSolar.lunar.isLeapMonth ? ' Nhuận' : ''})
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5 shrink-0">
                    {overdue && (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-chu-sa whitespace-nowrap">
                        <Clock3 className="w-3.5 h-3.5" />
                        Quá hạn
                      </span>
                    )}
                    <StatusBadge status={task.status} compact />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
