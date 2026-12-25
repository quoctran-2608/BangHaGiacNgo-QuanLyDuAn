import React from 'react';
import { Folder } from 'lucide-react';
import { getCategoryVisualTheme } from '../utils/taskHelpers';

interface CategoryChipProps {
  categoryId?: string | null;
  categoryName?: string | null;
  color?: string;
  className?: string;
}

export const CategoryChip: React.FC<CategoryChipProps> = ({
  categoryId,
  categoryName,
  color,
  className = '',
}) => {
  const trimmedName = (categoryName ?? '').trim();
  if (!trimmedName) {
    return (
      <span
        title="Hạng mục: Chưa phân hạng mục"
        className={`inline-flex items-center text-[11.5px] font-normal text-task-muted leading-snug ${className}`}
      >
        Chưa phân hạng mục
      </span>
    );
  }

  const theme = getCategoryVisualTheme(categoryId, trimmedName, color);

  return (
    <span
      style={{
        backgroundColor: theme.softBg,
        color: theme.text,
        borderColor: theme.softBorder,
      }}
      title={`Hạng mục: ${trimmedName}`}
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11.5px] font-semibold leading-snug max-w-[230px] sm:max-w-[280px] ${className}`}
    >
      <Folder
        className="w-3 h-3 shrink-0"
        style={{ color: theme.accent }}
        aria-hidden="true"
      />
      <span className="truncate">{trimmedName}</span>
    </span>
  );
};
