import React from "react";
import { Plus, X } from "lucide-react";

export interface ModalRuleListProps {
  title: string;
  onAdd: () => void;
  addTooltip?: string;
  addDisabled?: boolean;
  emptyText?: string;
  children: React.ReactNode;
  rowCount: number;
}

/**
 * 统一的多行规则列表容器（用于关联键、聚合指标、列操作筛选条件）
 */
export const ModalRuleList: React.FC<ModalRuleListProps> = ({
  title,
  onAdd,
  addTooltip = "添加行",
  addDisabled = false,
  emptyText,
  children,
  rowCount,
}) => {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-[12.5px] text-[var(--swiss-ink-secondary)]">
          {title}
        </span>
        <button
          type="button"
          onClick={onAdd}
          disabled={addDisabled}
          aria-label={addTooltip}
          data-tooltip={addTooltip}
          data-tooltip-side="left"
          className="w-6 h-6 rounded-[3px] border border-[var(--swiss-rule)] bg-[var(--swiss-surface)] hover:bg-[var(--swiss-hover)] text-[var(--swiss-ink)] inline-flex items-center justify-center cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      {rowCount === 0 && emptyText ? (
        <div className="px-3 py-2.5 rounded-[4px] border border-dashed border-[var(--swiss-rule)] text-xs text-[var(--swiss-ink-muted)] text-center">
          {emptyText}
        </div>
      ) : (
        <div className="space-y-1.5">{children}</div>
      )}
    </div>
  );
};

export interface ModalRuleRowProps {
  children: React.ReactNode;
  onRemove?: () => void;
  removeDisabled?: boolean;
  removeLabel?: string;
}

export const ModalRuleRow: React.FC<ModalRuleRowProps> = ({
  children,
  onRemove,
  removeDisabled = false,
  removeLabel = "移除该行",
}) => {
  return (
    <div className="flex items-center gap-1.5 p-1.5 rounded-[4px] border border-[var(--swiss-rule)] bg-[var(--swiss-surface-alt)]">
      <div className="flex-1 min-w-0 flex items-center gap-1.5">{children}</div>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          disabled={removeDisabled}
          aria-label={removeLabel}
          data-tooltip={removeLabel}
          data-tooltip-side="left"
          className="w-6 h-6 rounded-[3px] inline-flex items-center justify-center text-[var(--swiss-ink-muted)] hover:text-[var(--swiss-danger)] hover:bg-[var(--swiss-danger-soft)] transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );
};
