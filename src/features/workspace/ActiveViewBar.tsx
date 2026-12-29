import React from "react";
import { ArrowDown, ArrowUp, FileOutput, Filter, FilterX, RefreshCw, X } from "lucide-react";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import {
  clearSheetView,
  formatFilterChipSummary,
  reapplyActiveView,
  removeColumnSort,
  removeFilterAt,
  toggleColumnSortDirection,
} from "./viewActions";
import { extractActiveViewAction } from "./workspaceActions";

export const ActiveViewBar: React.FC = () => {
  const sheets = useWorkspaceStore((s) => s.sheets);
  const activeSheetId = useWorkspaceStore((s) => s.activeSheetId);
  const viewBusySheetIds = useWorkspaceStore((s) => s.viewBusySheetIds);
  const staleViewSheetIds = useWorkspaceStore((s) => s.staleViewSheetIds);

  const sheet = sheets.find((s) => s.sheetId === activeSheetId) ?? null;
  if (!sheet) return null;

  const hasConditions = sheet.sortSpecs.length > 0 || sheet.filterSpecs.length > 0;
  if (!hasConditions) return null;

  const busy = Boolean(viewBusySheetIds[sheet.sheetId]);
  const stale = Boolean(staleViewSheetIds[sheet.sheetId]);
  const colNameMap = new Map(sheet.columns.map((c) => [c.colId, c.name]));
  const zeroMatch = sheet.visibleRows === 0 && sheet.totalRows > 0;

  return (
    <div
      role="region"
      aria-label="当前排序与筛选视图"
      className="shrink-0 min-h-[30px] px-2.5 py-1 flex items-center gap-2 border-b bg-[var(--swiss-surface)] border-[var(--swiss-rule)] text-[11.5px]"
    >
      {/* 命中行数 */}
      <div
        className={`shrink-0 font-mono tabular-nums text-[11px] flex items-center gap-1.5 pr-2 border-r border-[var(--swiss-rule)] ${
          zeroMatch ? "text-amber-600 font-medium" : "text-[var(--swiss-ink-muted)]"
        }`}
        data-tooltip="当前视图命中行数 / 物理总行数"
      >
        <Filter className="w-3 h-3 text-[var(--swiss-accent)]" />
        <span>
          {sheet.visibleRows.toLocaleString()} / {sheet.totalRows.toLocaleString()} 行
        </span>
      </div>

      {/* 排序与筛选 Chips */}
      <div className="flex-1 min-w-0 flex items-center gap-1.5 flex-wrap">
        {sheet.sortSpecs.map((sort, idx) => {
          const colName = colNameMap.get(sort.colId) ?? sort.colId;
          const isAsc = sort.direction === "ASC";
          return (
            <span
              key={`sort-${sort.colId}`}
              className="inline-flex items-center gap-1 max-w-[220px] h-[22px] pl-1.5 pr-1 rounded-[3px] border border-[var(--swiss-rule-strong)] bg-[var(--swiss-surface-alt)] text-[var(--swiss-ink)]"
            >
              {sheet.sortSpecs.length > 1 && (
                <span className="font-mono text-[10px] text-[var(--swiss-ink-muted)] tabular-nums">
                  {idx + 1}.
                </span>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void toggleColumnSortDirection(sheet.sheetId, sort.colId)}
                data-tooltip={`点击切换「${colName}」排序方向`}
                className="inline-flex items-center gap-1 min-w-0 cursor-pointer hover:text-[var(--swiss-accent)] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <span className="truncate font-medium">{colName}</span>
                {isAsc ? (
                  <ArrowUp className="w-3 h-3 shrink-0 text-[var(--swiss-accent)]" />
                ) : (
                  <ArrowDown className="w-3 h-3 shrink-0 text-[var(--swiss-accent)]" />
                )}
              </button>
              <button
                type="button"
                disabled={busy}
                aria-label={`移除列 ${colName} 的排序`}
                onClick={() => void removeColumnSort(sheet.sheetId, sort.colId)}
                className="w-4 h-4 rounded-[2px] flex items-center justify-center text-[var(--swiss-ink-muted)] hover:text-[var(--swiss-ink)] hover:bg-[var(--swiss-active)] cursor-pointer disabled:opacity-40"
              >
                <X className="w-2.5 h-2.5" />
              </button>
            </span>
          );
        })}

        {sheet.filterSpecs.map((filter, idx) => {
          const colName = colNameMap.get(filter.colId) ?? filter.colId;
          const summary = formatFilterChipSummary(filter);
          return (
            <span
              key={`filter-${idx}-${filter.colId}-${filter.kind}`}
              className="inline-flex items-center gap-1 max-w-[260px] h-[22px] pl-1.5 pr-1 rounded-[3px] border border-[var(--swiss-accent)]/35 bg-[var(--swiss-accent-soft)] text-[var(--swiss-ink)]"
            >
              <span className="truncate font-medium">{colName}</span>
              <span className="truncate text-[var(--swiss-ink-secondary)] font-mono text-[10.5px]">
                {summary}
              </span>
              <button
                type="button"
                disabled={busy}
                aria-label={`移除列 ${colName} 的筛选条件`}
                onClick={() => void removeFilterAt(sheet.sheetId, idx)}
                className="w-4 h-4 rounded-[2px] flex items-center justify-center text-[var(--swiss-ink-muted)] hover:text-[var(--swiss-ink)] hover:bg-[var(--swiss-active)] cursor-pointer disabled:opacity-40"
              >
                <X className="w-2.5 h-2.5" />
              </button>
            </span>
          );
        })}
      </div>

      {/* 右侧动作：重新应用 / 提取 / 清除 */}
      <div className="shrink-0 flex items-center gap-1.5 pl-2 border-l border-[var(--swiss-rule)]">
        {stale && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void reapplyActiveView(sheet.sheetId)}
            data-tooltip="单元格已修改，点击按当前条件重新排序筛选"
            className="inline-flex items-center gap-1 h-[22px] px-2 rounded-[3px] text-[11px] font-medium text-[var(--swiss-accent)] bg-[var(--swiss-accent-soft)] hover:brightness-95 transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <RefreshCw className={`w-3 h-3 ${busy ? "animate-spin" : ""}`} />
            <span>重新应用</span>
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => void extractActiveViewAction(sheet.sheetId)}
          data-tooltip="提取筛选结果为新表"
          className="inline-flex items-center gap-1 h-[22px] px-2 rounded-[3px] text-[11px] font-medium text-[var(--grid-accent-ink)] bg-[var(--swiss-accent-soft)] hover:bg-[color-mix(in_srgb,var(--swiss-accent)_16%,transparent)] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <FileOutput className="w-3 h-3" />
          <span>提取</span>
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void clearSheetView(sheet.sheetId)}
          data-tooltip="清除当前排序与筛选"
          className="inline-flex items-center gap-1 h-[22px] px-2 rounded-[3px] text-[11px] font-medium text-[var(--swiss-danger-ink)] bg-[var(--swiss-danger-soft)] hover:bg-[color-mix(in_srgb,var(--swiss-danger)_18%,transparent)] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <FilterX className="w-3 h-3" />
          <span>清除</span>
        </button>
      </div>
    </div>
  );
};
