import React, { useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  RotateCcw,
} from 'lucide-react';
import type { MyPrioritySummaryItem } from '../utils/myTasksHelpers';

interface PriorityTasksPanelProps {
  items: MyPrioritySummaryItem[];
  totalAttentionCount: number;
  isViewingAllPriority: boolean;
  onViewAllPriority: () => void;
  onExitViewAllPriority: () => void;
  onSelectTask: (taskId: string) => void;
  defaultCollapsed?: boolean;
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
  const [collapsed, setCollapsed] = useState<boolean>(defaultCollapsed);

  // Do not render an empty box when there are no personal tasks needing attention
  if (totalAttentionCount === 0 && !isViewingAllPriority) {
    return null;
  }

  return (
    <section
      aria-label="Cần xử lý trước"
      className="bg-white border border-task-border rounded-xl shadow-[0_1px_2px_rgba(20,36,59,0.04)] overflow-hidden"
    >
      {/* Compact Header */}
      <div className="px-3.5 py-2.5 sm:px-5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <AlertTriangle
            className="w-4 h-4 text-[#B9382C] shrink-0"
            aria-hidden="true"
          />
          <h2 className="text-[13.5px] sm:text-[14px] font-semibold text-task-ink tracking-[-0.01em] whitespace-nowrap">
            Cần xử lý trước
          </h2>
          <span
            className="text-[#CBD3DC] select-none"
            aria-hidden="true"
          >
            ·
          </span>
          <span className="text-xs text-task-muted tabular-nums whitespace-nowrap">
            <strong className="font-mono-tabular font-semibold text-task-ink">
              {totalAttentionCount}
            </strong>{' '}
            việc cần chú ý
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isViewingAllPriority ? (
            <button
              type="button"
              onClick={onExitViewAllPriority}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 min-h-[32px] text-xs font-semibold rounded-lg bg-[#FDF6EA] border border-[#E7D0A4] text-[#9A5B13] hover:bg-[#F9EEDB] transition-colors whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Quay lại tất cả</span>
            </button>
          ) : (
            totalAttentionCount > 0 && (
              <button
                type="button"
                onClick={onViewAllPriority}
                className="inline-flex items-center gap-1 px-2.5 py-1 min-h-[32px] text-xs font-semibold rounded-lg text-[#9A5B13] hover:bg-[#FDF6EA] transition-colors whitespace-nowrap"
              >
                <span>Xem tất cả</span>
                <ChevronRight
                  className="w-3.5 h-3.5 shrink-0"
                  aria-hidden="true"
                />
              </button>
            )
          )}

          {items.length > 0 && (
            <button
              type="button"
              onClick={() => setCollapsed((v) => !v)}
              aria-expanded={!collapsed}
              aria-label={
                collapsed
                  ? 'Mở rộng khu vực cần xử lý trước'
                  : 'Thu gọn khu vực cần xử lý trước'
              }
              className="inline-flex items-center gap-1 px-2 py-1 min-h-[32px] text-xs font-medium text-task-muted hover:text-task-ink hover:bg-[#F2F5F8] rounded-lg transition-colors whitespace-nowrap"
            >
              <span>{collapsed ? 'Mở rộng' : 'Thu gọn'}</span>
              <ChevronDown
                className={`w-3.5 h-3.5 shrink-0 transition-transform duration-150 ${
                  collapsed ? '-rotate-90' : ''
                }`}
                aria-hidden="true"
              />
            </button>
          )}
        </div>
      </div>

      {/* Compact Priority Rows (max 3 items) */}
      {!collapsed && items.length > 0 && (
        <div className="border-t border-[#EEF1F5] divide-y divide-[#EEF1F5]">
          {items.map((item) => {
            const {
              task,
              parent,
              isOrphanChild,
              primaryReasonLabel,
              secondaryReasonLabel,
              reasonTone,
            } = item;

            const reasonColorClass =
              reasonTone === 'overdue'
                ? 'text-[#B9382C] font-semibold'
                : 'text-[#A56614] font-semibold';

            return (
              <button
                key={task.id}
                type="button"
                onClick={() => onSelectTask(task.id)}
                className="w-full text-left px-3.5 py-2.5 sm:px-5 sm:py-2.5 bg-white hover:bg-[#FAFBFD] transition-colors flex items-start justify-between gap-3 group focus-visible:outline-2 focus-visible:outline-lam-sang"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-start gap-2 min-w-0">
                    <span className="font-mono-tabular text-[11px] font-semibold px-1.5 py-[1px] rounded bg-[#F2F5F8] border border-[#E2E7EC] text-task-ink shrink-0 mt-[1px]">
                      [{task.displayCode}]
                    </span>
                    <span className="text-[13.5px] sm:text-[14px] font-medium text-task-ink group-hover:text-task-navy group-hover:underline decoration-task-gold/75 underline-offset-4 leading-[1.38] break-words">
                      {task.title}
                    </span>
                  </div>

                  {parent && (
                    <div className="text-[12px] text-task-muted leading-snug break-words">
                      Thuộc{' '}
                      <span className="font-mono-tabular font-medium text-[#33465E]">
                        [{parent.displayCode}]
                      </span>{' '}
                      <span>{parent.title}</span>
                    </div>
                  )}

                  {!parent && isOrphanChild && (
                    <div className="text-[12px] text-task-muted leading-snug">
                      Thuộc nhóm cha không khả dụng
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12px] leading-5 text-task-muted">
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
                        <span className="text-[#7A5416] font-medium">
                          {secondaryReasonLabel}
                        </span>
                      </>
                    )}
                    {task.status && (
                      <>
                        <span
                          className="text-[#CBD3DC] select-none"
                          aria-hidden="true"
                        >
                          ·
                        </span>
                        <span className="text-[#33465E]">{task.status}</span>
                      </>
                    )}
                  </div>
                </div>

                <ChevronRight
                  className="w-4 h-4 text-[#9AA5B4] group-hover:text-task-navy shrink-0 mt-1 transition-colors"
                  aria-hidden="true"
                />
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
};
