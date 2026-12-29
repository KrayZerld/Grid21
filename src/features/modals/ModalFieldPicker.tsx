import React, { useMemo } from "react";
import { Search, X } from "lucide-react";
import type { ColumnType } from "../../types/grid";
import { ColumnTypeBadge } from "../grid/ColumnTypeBadge";

export interface ModalFieldOption {
  id: string;
  name: string;
  dataType: ColumnType;
  typeSuffix?: string;
  typeTitle?: string;
}

interface ModalFieldPickerProps {
  label: string;
  items: ModalFieldOption[];
  selectedIds: ReadonlySet<string>;
  search: string;
  onSearchChange: (value: string) => void;
  onToggle: (id: string) => void;
  onSelectAll: () => void;
  onClearAll: () => void;
  searchPlaceholder?: string;
  disabled?: boolean;
  emptyContent?: React.ReactNode;
  footer?: React.ReactNode;
}

export const ModalFieldPicker: React.FC<ModalFieldPickerProps> = ({
  label,
  items,
  selectedIds,
  search,
  onSearchChange,
  onToggle,
  onSelectAll,
  onClearAll,
  searchPlaceholder = "搜索字段...",
  disabled = false,
  emptyContent,
  footer,
}) => {
  const normalized = search.trim().toLowerCase();

  const filteredItems = useMemo(() => {
    if (!normalized) return items;
    return items.filter(
      (item) =>
        item.name.toLowerCase().includes(normalized) ||
        item.dataType.toLowerCase().includes(normalized)
    );
  }, [items, normalized]);

  const selectedCount = useMemo(() => {
    let count = 0;
    for (const item of items) {
      if (selectedIds.has(item.id)) count += 1;
    }
    return count;
  }, [items, selectedIds]);

  const controlsDisabled = disabled || items.length === 0;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium opacity-85 shrink-0">
          {label}
          <span className="ml-1.5 text-xs font-mono opacity-55">
            ({selectedCount}/{items.length})
          </span>
        </span>
        <div className="flex items-center gap-2">
          <div className="relative flex items-center">
            <Search className="w-3.5 h-3.5 opacity-50 absolute left-2 pointer-events-none" />
            <input
              data-escape-clear="true"
              value={search}
              disabled={controlsDisabled}
              onChange={(e) => onSearchChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Escape" && search) {
                  e.preventDefault();
                  e.stopPropagation();
                  onSearchChange("");
                }
              }}
              placeholder={searchPlaceholder}
              className="swiss-field h-7 w-40 rounded-[3px] pl-7 pr-6 text-xs disabled:opacity-40"
            />
            {search && !controlsDisabled && (
              <button
                type="button"
                onClick={() => onSearchChange("")}
                aria-label="清空搜索"
                className="absolute right-1.5 w-4 h-4 flex items-center justify-center opacity-55 hover:opacity-100 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
          <button
            type="button"
            disabled={controlsDisabled}
            onClick={onSelectAll}
            className="text-[11px] font-medium text-[var(--swiss-accent)] hover:underline underline-offset-4 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed disabled:no-underline"
          >
            全选
          </button>
          <button
            type="button"
            disabled={controlsDisabled}
            onClick={onClearAll}
            className="text-[11px] text-[var(--swiss-ink-muted)] hover:text-[var(--swiss-ink)] hover:underline underline-offset-4 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed disabled:no-underline"
          >
            清空
          </button>
        </div>
      </div>

      {emptyContent ? (
        emptyContent
      ) : (
        <div
          className="max-h-48 overflow-y-auto rounded-[4px] border p-2 grid grid-cols-2 gap-1"
          style={{
            backgroundColor: "var(--swiss-bg)",
            borderColor: "var(--swiss-rule)",
          }}
        >
          {filteredItems.length === 0 ? (
            <div className="col-span-2 py-4 text-center text-xs opacity-55">无匹配字段</div>
          ) : (
            filteredItems.map((item) => {
              const checked = selectedIds.has(item.id);
              return (
                <label
                  key={item.id}
                  className={`flex items-center gap-2 px-2 py-1 rounded-[3px] cursor-pointer transition-colors hover:bg-[color-mix(in_srgb,var(--swiss-accent)_12%,transparent)] ${
                    checked ? "bg-[var(--swiss-accent-soft)] text-[var(--grid-accent-ink)]" : ""
                  }`}
                  data-tooltip={`${item.name} (${item.typeTitle ?? item.dataType})`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    onChange={() => onToggle(item.id)}
                    className="shrink-0"
                  />
                  <span className="flex-1 min-w-0 truncate">{item.name}</span>
                  <ColumnTypeBadge
                    dataType={item.dataType}
                    suffix={item.typeSuffix}
                    title={item.typeTitle}
                  />
                </label>
              );
            })
          )}
        </div>
      )}

      {footer}
    </div>
  );
};
