import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Flag,
  RotateCcw,
} from 'lucide-react';
import type { MyPrioritySummaryItem } from '../utils/myTasksHelpers';
import { StatusBadge } from './StatusBadge';

interface PriorityTasksPanelProps {
  items: MyPrioritySummaryItem[];
  totalAttentionCount: number;
  isViewingAllPriority: boolean;
  onViewAllPriority: () => void;
  onExitViewAllPriority: () => void;
  onSelectTask: (taskId: string) => void;
  defaultCollapsed?: boolean;
}

function formatUnboxedCode(displayCode: string, isChild: boolean): string {
  if (isChild || displayCode.includes('.')) {
    return displayCode;
  }
  return `${displayCode}.`;
}

export const PriorityTasksPanel: React.FC<PriorityTasksPanelProps> = ({
  items,
  totalAttentionCount,
  isViewingAllPriority,
  onViewAllPriority,
  onExitViewAllPriority,
  onSelectTask,
  defaultCollapsed = false,
}) => {
  const [desktopCollapsed, setDesktopCollapsed] =
    useState<boolean>(defaultCollapsed);
  const [mobileExpanded, setMobileExpanded] = useState<boolean>(false);

  // Do not render an empty box when there are no personal tasks needing attention
  if (totalAttentionCount === 0 && !isViewingAllPriority) {
    return null;
  }

  return (
    <section
      aria-label="Cần xử lý trước"
      className="bg-white border border-[#EAD9A7] rounded-xl shadow-[0_1px_2px_rgba(20,36,59,0.03)] overflow-hidden"
    >
      {/* Warm Pastel Yellow Header synchronized with OverviewView & RecentUpdatesPanel */}
      <div className="px-3 py-2 sm:px-4 sm:py-2.5 bg-[#FFF8E5] flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <Flag
            className="w-3.5 h-3.5 text-[#8A631B] shrink-0"
            aria-hidden="true"
          />
          <h2 className="text-[13px] sm:text-[13.5px] font-bold text-[#6E4D12] tracking-[-0.01em] whitespace-nowrap">
            Cần xử lý trước
          </h2>
          <span className="text-[11.5px] sm:text-xs text-[#80601E] tabular-nums whitespace-nowrap">
            <strong className="font-mono-tabular font-semibold text-[#6E4D12]">
              {totalAttentionCount}
            </strong>{' '}
            việc cần chú ý
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isViewingAllPriority ? (
            <button
              type="button"
              onClick={onExitViewAllPriority}
              className="inline-flex items-center gap-1 px-2.5 py-1 min-h-[30px] text-xs font-semibold rounded-lg bg-white border border-[#E5CF95] text-[#80601E] hover:bg-[#FFFDF5] transition-colors whitespace-nowrap"
            >
              <RotateCcw className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span>Quay lại tất cả</span>
            </button>
          ) : (
            totalAttentionCount > 0 && (
              <button
                type="button"
                onClick={onViewAllPriority}
                className="inline-flex items-center gap-0.5 px-2 py-1 min-h-[30px] text-xs font-semibold rounded-lg text-[#80601E] hover:bg-[#F7ECCB] transition-colors whitespace-nowrap"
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
                  ? 'Thu gọn khu vực cần xử lý trước về 1 mục'
                  : `Mở rộng ${items.length} mục cần xử lý trước`
              }
              className="sm:hidden inline-flex items-center gap-0.5 px-2 py-1 min-h-[30px] text-xs font-medium text-[#80601E] hover:bg-[#F7ECCB] rounded-lg transition-colors whitespace-nowrap"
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
                  ? 'Mở rộng khu vực cần xử lý trước'
                  : 'Thu gọn khu vực cần xử lý trước'
              }
              className="hidden sm:inline-flex items-center gap-0.5 px-2 py-1 min-h-[30px] text-xs font-medium text-[#80601E] hover:bg-[#F7ECCB] rounded-lg transition-colors whitespace-nowrap"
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

      {/* Compact Priority Rows: 1 item default on mobile (< sm), up to 3 items on sm+ or when expanded */}
      {items.length > 0 && (
        <div
          className={`border-t border-[#EFE1B8] divide-y divide-[#EEF2F6] ${
            desktopCollapsed ? 'sm:hidden' : ''
          }`}
        >
          {items.map((item, idx) => {
            const {
              task,
              parent,
              isOrphanChild,
              primaryReasonLabel,
              secondaryReasonLabel,
              reasonTone,
            } = item;
            const isChildTask = Boolean(task.parentId);
            const codeText = formatUnboxedCode(task.displayCode, isChildTask);
            const mobileVisibilityClass =
              idx >= 1 && !mobileExpanded ? 'hidden sm:flex' : 'flex';

            const reasonColorClass =
              reasonTone === 'overdue'
                ? 'text-[#963746] font-semibold'
                : 'text-[#80601E] font-medium';

            // Omit redundant StatusBadge when the displayed reason already makes the status clear
            const reasonImpliesStatus =
              (task.status === 'Đang làm' &&
                (primaryReasonLabel === 'Thiếu bước tiếp theo' ||
                  secondaryReasonLabel === 'Thiếu bước tiếp theo')) ||
              (task.status === 'Chờ duyệt' &&
                (primaryReasonLabel === 'Chờ duyệt' ||
                  primaryReasonLabel === 'Cần bạn duyệt' ||
                  secondaryReasonLabel === 'Chờ duyệt' ||
                  secondaryReasonLabel === 'Cần bạn duyệt'));

            return (
              <button
                key={task.id}
                type="button"
                onClick={() => onSelectTask(task.id)}
                data-summary-row="priority"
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

                  <div className="flex items-center justify-between gap-2 pt-0.5 sm:pt-0">
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] leading-4 text-task-muted min-w-0">
                      <span className={reasonColorClass}>
                        {primaryReasonLabel}
                      </span>
                      {secondaryReasonLabel && (
                        <>
                          <span
                            className="text-[#CBD3DC] select-none"
                            aria-hidden="true"
                          >
                            ·
                          </span>
                          <span className="text-[#80601E]">
                            {secondaryReasonLabel}
                          </span>
                        </>
                      )}
                    </div>

                    {/* Mobile (< sm): optional StatusBadge + chevron on Line 3 so title gets full width */}
                    <div className="flex sm:hidden items-center gap-1.5 shrink-0">
                      {!reasonImpliesStatus && (
                        <StatusBadge status={task.status} compact soft />
                      )}
                      <ChevronRight
                        className="w-3.5 h-3.5 text-[#9AA5B4] group-hover:text-task-navy shrink-0 transition-colors"
                        aria-hidden="true"
                      />
                    </div>
                  </div>
                </div>

                {/* Desktop & Tablet (sm+): right-aligned StatusBadge (only when not implied) + quiet chevron */}
                <div className="hidden sm:flex items-center gap-2 shrink-0">
                  {!reasonImpliesStatus && (
                    <StatusBadge status={task.status} compact soft />
                  )}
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
