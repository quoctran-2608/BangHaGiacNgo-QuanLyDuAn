import React, { useState } from 'react';
import { ChevronDown, ChevronRight, History, RotateCcw } from 'lucide-react';
import type { RecentActivityItem } from '../utils/taskActivity';
import { StatusBadge } from './StatusBadge';

interface RecentUpdatesPanelProps {
  items: RecentActivityItem[];
  totalRecentCount: number;
  isViewingAllRecent: boolean;
  onViewAllRecent: () => void;
  onExitViewAllRecent: () => void;
  onSelectTask: (taskId: string) => void;
  defaultCollapsed?: boolean;
  compactLayout?: boolean;
  title?: string;
  ariaLabel?: string;
  exitLabel?: string;
}

function formatUnboxedCode(displayCode: string, isChild: boolean): string {
  if (isChild || displayCode.includes('.')) {
    return displayCode;
  }
  return `${displayCode}.`;
}

export const RecentUpdatesPanel: React.FC<RecentUpdatesPanelProps> = ({
  items,
  totalRecentCount,
  isViewingAllRecent,
  onViewAllRecent,
  onExitViewAllRecent,
  onSelectTask,
  defaultCollapsed = false,
  compactLayout = false,
  title = 'Cập nhật mới nhất',
  ariaLabel = 'Cập nhật mới nhất trong 48 giờ',
  exitLabel = 'Quay lại danh sách mặc định',
}) => {
  const [desktopCollapsed, setDesktopCollapsed] =
    useState<boolean>(defaultCollapsed);
  const [mobileExpanded, setMobileExpanded] = useState<boolean>(false);

  // Do not render an empty box when there are no updates in the last 48 hours
  if (totalRecentCount === 0 && !isViewingAllRecent) {
    return null;
  }

  return (
    <section
      aria-label={ariaLabel}
      className="bg-white border border-[#C9DFEE] rounded-xl shadow-[0_1px_2px_rgba(20,36,59,0.03)] overflow-hidden"
    >
      {/* Pastel Blue Header synchronized with OverviewView & PriorityTasksPanel */}
      <div className="px-3 py-2 sm:px-4 sm:py-2.5 bg-[#EAF3FA] flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <History
            className="w-3.5 h-3.5 text-[#315F86] shrink-0"
            aria-hidden="true"
          />
          <h2 className="text-[13px] sm:text-[13.5px] font-bold text-[#1E3F5E] tracking-[-0.01em] whitespace-nowrap">
            {title}
          </h2>
          <span className="text-[11.5px] sm:text-xs text-[#466A89] tabular-nums whitespace-nowrap">
            <strong className="font-mono-tabular font-semibold text-[#1E3F5E]">
              {totalRecentCount}
            </strong>{' '}
            việc trong 48 giờ
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isViewingAllRecent ? (
            <button
              type="button"
              onClick={onExitViewAllRecent}
              className="inline-flex items-center gap-1 px-2.5 py-1 min-h-[30px] text-xs font-semibold rounded-lg bg-white border border-[#BBD6EC] text-[#285780] hover:bg-[#F5FAFE] transition-colors whitespace-nowrap"
            >
              <RotateCcw className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span>{exitLabel}</span>
            </button>
          ) : (
            totalRecentCount > 0 && (
              <button
                type="button"
                onClick={onViewAllRecent}
                className="inline-flex items-center gap-0.5 px-2 py-1 min-h-[30px] text-xs font-semibold rounded-lg text-[#2B5C87] hover:bg-[#DCECF8] transition-colors whitespace-nowrap"
              >
                <span>Xem tất cả</span>
                <ChevronRight
                  className="w-3.5 h-3.5 shrink-0"
                  aria-hidden="true"
                />
              </button>
            )
          )}

          {/* Mobile (< sm): default 1-item preview, expand up to 3 items */}
          {items.length > 1 && (
            <button
              type="button"
              onClick={() => setMobileExpanded((v) => !v)}
              aria-expanded={mobileExpanded}
              aria-label={
                mobileExpanded
                  ? `Thu gọn danh sách ${title.toLowerCase()} về 1 mục`
                  : `Mở rộng ${items.length} mục ${title.toLowerCase()}`
              }
              className="sm:hidden inline-flex items-center gap-0.5 px-2 py-1 min-h-[30px] text-xs font-medium text-[#315F86] hover:bg-[#DCECF8] rounded-lg transition-colors whitespace-nowrap"
            >
              <span>{mobileExpanded ? 'Thu gọn' : 'Mở rộng'}</span>
              <ChevronDown
                className={`w-3.5 h-3.5 shrink-0 transition-transform duration-150 ${
                  mobileExpanded ? 'rotate-180' : ''
                }`}
                aria-hidden="true"
              />
            </button>
          )}

          {/* Desktop & Tablet (sm+): default up to 3 items, toggle collapse/expand */}
          {items.length > 0 && (
            <button
              type="button"
              onClick={() => setDesktopCollapsed((v) => !v)}
              aria-expanded={!desktopCollapsed}
              aria-label={
                desktopCollapsed
                  ? `Mở rộng khu vực ${title.toLowerCase()}`
                  : `Thu gọn khu vực ${title.toLowerCase()}`
              }
              className="hidden sm:inline-flex items-center gap-0.5 px-2 py-1 min-h-[30px] text-xs font-medium text-[#315F86] hover:bg-[#DCECF8] rounded-lg transition-colors whitespace-nowrap"
            >
              <span>{desktopCollapsed ? 'Mở rộng' : 'Thu gọn'}</span>
              <ChevronDown
                className={`w-3.5 h-3.5 shrink-0 transition-transform duration-150 ${
                  desktopCollapsed ? '' : 'rotate-180'
                }`}
                aria-hidden="true"
              />
            </button>
          )}
        </div>
      </div>

      {/* Compact Summary Rows: 1 item default on mobile (< sm), up to 3 items on sm+ or when expanded */}
      {items.length > 0 && (
        <div
          className={`border-t border-[#D8E7F3] divide-y divide-[#EEF2F6] ${
            desktopCollapsed ? 'sm:hidden' : ''
          }`}
        >
          {items.map((item, idx) => {
            const {
              task,
              parent,
              isOrphanChild,
              signals,
              relativeTimeLabel,
            } = item;
            const isChildTask = Boolean(task.parentId);
            const codeText = formatUnboxedCode(task.displayCode, isChildTask);
            const mobileVisibilityClass =
              idx >= 1 && !mobileExpanded ? 'hidden sm:flex' : 'flex';

            return (
              <button
                key={task.id}
                type="button"
                onClick={() => onSelectTask(task.id)}
                data-summary-row="recent"
                className={`w-full text-left px-3 py-2.5 sm:px-4 sm:py-2.5 bg-white hover:bg-[#FAFBFD] transition-colors ${mobileVisibilityClass} flex-col items-stretch gap-1.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3 group focus-visible:outline-2 focus-visible:outline-lam-sang`}
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-baseline gap-2 min-w-0">
                    <span
                      className={`font-mono-tabular shrink-0 ${
                        isChildTask
                          ? 'text-[11.5px] font-medium text-task-muted'
                          : 'text-[12.5px] font-bold text-[#9A7738]'
                      }`}
                    >
                      {codeText}
                    </span>
                    <span className="min-w-0 flex-1 text-[13.5px] font-semibold text-task-ink group-hover:text-task-navy group-hover:underline decoration-task-gold/75 underline-offset-4 leading-[1.38] break-words">
                      {task.title}
                      {/* Show "Mới" ONLY when confirmed by valid createdAt; omit redundant "Vừa cập nhật" inside this panel */}
                      {signals.freshnessKind === 'new' && (
                        <span className="ml-1.5 inline-flex items-center align-middle px-1.5 py-[1px] rounded bg-[#EAF3FA] border border-[#C4DDF2] text-[#285780] text-[10.5px] font-semibold leading-[1.35] whitespace-nowrap">
                          Mới
                        </span>
                      )}
                    </span>
                  </div>

                  {parent && (
                    <div
                      title={`Nhóm ${parent.displayCode} · ${parent.title}`}
                      className="text-[11.5px] text-task-muted leading-snug line-clamp-2 sm:line-clamp-none sm:truncate"
                    >
                      Nhóm{' '}
                      <span className="font-mono-tabular font-medium text-[#475569]">
                        {parent.displayCode}
                      </span>{' '}
                      <span className="text-[#CBD3DC]" aria-hidden="true">
                        ·
                      </span>{' '}
                      <span>{parent.title}</span>
                    </div>
                  )}

                  {!parent && isOrphanChild && (
                    <div className="text-[11.5px] text-task-muted leading-snug">
                      Nhóm cha không khả dụng
                    </div>
                  )}
                </div>

                {/* Mobile (< sm): StatusBadge + relative time on Line 3 with right chevron; sm+: right column */}
                <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0 pt-0.5 sm:pt-0">
                  <div
                    className={`flex items-center gap-2 ${
                      compactLayout
                        ? 'sm:flex-col sm:items-end sm:gap-0.5'
                        : 'sm:flex-col sm:items-end sm:gap-0.5 md:flex-row md:items-center md:gap-2.5'
                    }`}
                  >
                    <StatusBadge status={task.status} compact soft />
                    <span className="text-[11.5px] text-task-muted tabular-nums whitespace-nowrap">
                      {relativeTimeLabel}
                    </span>
                  </div>
                  <ChevronRight
                    className="w-3.5 h-3.5 text-[#9AA5B4] group-hover:text-task-navy shrink-0 transition-colors"
                    aria-hidden="true"
                  />
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
};
