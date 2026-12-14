import React, { useState } from "react";
import { ChevronDown, ChevronRight, Pin, Search, X } from "lucide-react";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import type { ColumnType, SheetMeta } from "../../types/grid";

function shortTypeTag(t: ColumnType): { label: string; colorVar: string; bgVar: string } {
  switch (t) {
    case "BIGINT":
      return {
        label: "123",
        colorVar: "var(--grid-badge-num-fg)",
        bgVar: "var(--grid-badge-num-bg)",
      };
    case "DOUBLE":
      return {
        label: "1.2",
        colorVar: "var(--grid-badge-num-fg)",
        bgVar: "var(--grid-badge-num-bg)",
      };
    case "DATE":
      return {
        label: "DATE",
        colorVar: "var(--grid-badge-date-fg)",
        bgVar: "var(--grid-badge-date-bg)",
      };
    case "TIMESTAMP":
      return {
        label: "TIME",
        colorVar: "var(--grid-badge-date-fg)",
        bgVar: "var(--grid-badge-date-bg)",
      };
    case "BOOLEAN":
      return {
        label: "T/F",
        colorVar: "var(--grid-badge-bool-fg)",
        bgVar: "var(--grid-badge-bool-bg)",
      };
    default:
      return {
        label: "Aa",
        colorVar: "var(--grid-badge-text-fg)",
        bgVar: "var(--grid-badge-text-bg)",
      };
  }
}

export const SidebarSchemaTree: React.FC = () => {
  const sheets = useWorkspaceStore((s) => s.sheets);
  const activeSheetId = useWorkspaceStore((s) => s.activeSheetId);
  const pinnedSheetIds = useWorkspaceStore((s) => s.pinnedSheetIds);
  const setActiveSheetId = useWorkspaceStore((s) => s.setActiveSheetId);
  const togglePinSheet = useWorkspaceStore((s) => s.togglePinSheet);
  // 细粒度订阅 focusCol，避免表格方向键上下换行触发整棵字段树重渲染
  const focusCol = useWorkspaceStore((s) => s.selection.focusCol);
  const requestScrollTo = useWorkspaceStore((s) => s.requestScrollTo);
  const sqlDrawerOpen = useWorkspaceStore((s) => s.sqlDrawerOpen);
  const requestSqlInsert = useWorkspaceStore((s) => s.requestSqlInsert);

  const [colFilter, setColFilter] = useState("");
  const [expandedSheets, setExpandedSheets] = useState<Record<string, boolean>>({});

  const normalizedFilter = colFilter.trim().toLowerCase();

  const renderColumnsForSheet = (sheet: SheetMeta, isActiveSheet: boolean) => {
    const filtered = normalizedFilter
      ? sheet.columns
          .map((col, idx) => ({ col, idx }))
          .filter(
            ({ col }) =>
              col.name.toLowerCase().includes(normalizedFilter) ||
              col.dataType.toLowerCase().includes(normalizedFilter)
          )
      : sheet.columns.map((col, idx) => ({ col, idx }));

    if (filtered.length === 0) {
      return (
        <div
          className="px-2.5 py-2.5 text-[11.5px] text-center"
          style={{ color: "var(--swiss-ink-secondary)" }}
        >
          无匹配字段
        </div>
      );
    }

    return filtered.map(({ col, idx }) => {
      const tag = shortTypeTag(col.dataType);
      const isFocusedCol = isActiveSheet && focusCol === idx;
      return (
        <div
          key={col.colId}
          onClick={() => {
            if (isActiveSheet) {
              requestScrollTo(useWorkspaceStore.getState().selection.focusRow, idx);
            } else {
              setActiveSheetId(sheet.sheetId);
              requestScrollTo(0, idx);
            }
          }}
          className="group flex items-center gap-1.5 px-2 py-1 rounded-[4px] cursor-pointer transition-colors hover:bg-[var(--swiss-hover)]"
          style={
            isFocusedCol
              ? {
                  backgroundColor: "var(--swiss-accent-soft)",
                  color: "var(--grid-accent-ink)",
                }
              : { color: "var(--swiss-ink)" }
          }
          title={`${col.name} (${col.dataType}) — 点击定位到该列`}
        >
          <span className="w-5 text-[10px] font-mono tabular-nums text-right shrink-0 opacity-50">
            {String(idx + 1).padStart(2, "0")}
          </span>
          <span className="flex-1 min-w-0 truncate text-[12px] font-medium">{col.name}</span>
          {sqlDrawerOpen ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                requestSqlInsert(col.name);
              }}
              title={`插入列名 "${col.name}" 到 SQL`}
              className="opacity-0 group-hover:opacity-100 px-1 py-0.5 rounded-[3px] text-[10px] font-mono transition-opacity cursor-pointer shrink-0 hover:brightness-95"
              style={{
                backgroundColor: "var(--swiss-accent-fill)",
                color: "var(--swiss-accent-ink)",
              }}
            >
              +SQL
            </button>
          ) : null}
          <span
            className="px-1.5 py-[1px] rounded-[3px] text-[10px] font-mono font-medium shrink-0"
            style={{
              backgroundColor: tag.bgVar,
              color: tag.colorVar,
            }}
          >
            {tag.label}
          </span>
        </div>
      );
    });
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div
        className="h-8 px-2.5 flex items-center justify-between gap-1 border-b shrink-0"
        style={{ borderColor: "var(--swiss-rule)" }}
      >
        <span className="swiss-mono-label">字段结构</span>
        <span
          className="px-1.5 py-[1px] rounded-[3px] font-mono text-[10px] tabular-nums shrink-0"
          style={{
            backgroundColor: "var(--swiss-hover)",
            color: "var(--swiss-ink-secondary)",
          }}
        >
          {sheets.length} 表
        </span>
      </div>

      {/* 字段快速筛选框 */}
      <div className="px-2 pt-2 pb-1 shrink-0">
        <div className="relative flex items-center">
          <Search
            className="w-3 h-3 absolute left-2 pointer-events-none"
            style={{ color: "var(--swiss-ink-muted)" }}
          />
          <input
            value={colFilter}
            onChange={(e) => setColFilter(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Escape") setColFilter("");
            }}
            placeholder={
              sqlDrawerOpen ? "筛选字段 · 悬停插入 SQL..." : "筛选字段名或类型..."
            }
            className="swiss-field w-full h-7 pl-6.5 pr-6 rounded-[4px] text-[11.5px]"
          />
          {colFilter && (
            <button
              type="button"
              onClick={() => setColFilter("")}
              className="absolute right-1.5 w-4 h-4 flex items-center justify-center opacity-60 hover:opacity-100 cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* 统一展示全部工作表且默认折叠 */}
      <div className="flex-1 min-h-0 overflow-y-auto px-1.5 pb-2 space-y-1">
        {sheets.map((s) => {
          const isAct = s.sheetId === activeSheetId;
          const isPinned = pinnedSheetIds.includes(s.sheetId);
          const hasFilterMatch =
            normalizedFilter.length > 0 &&
            s.columns.some(
              (col) =>
                col.name.toLowerCase().includes(normalizedFilter) ||
                col.dataType.toLowerCase().includes(normalizedFilter)
            );
          const expanded =
            expandedSheets[s.sheetId] !== undefined
              ? expandedSheets[s.sheetId]
              : hasFilterMatch;

          return (
            <div key={s.sheetId} className="space-y-0.5">
              <div
                className="group flex items-center gap-1 px-1.5 py-1 rounded-[4px] cursor-pointer hover:bg-[var(--swiss-hover)] transition-colors"
                style={{
                  backgroundColor: isAct
                    ? "var(--swiss-bg)"
                    : "var(--swiss-surface-alt)",
                  color: "var(--swiss-ink)",
                  boxShadow: isAct
                    ? "inset 0 0 0 1px var(--swiss-rule)"
                    : undefined,
                }}
                onClick={() =>
                  setExpandedSheets((prev) => ({
                    ...prev,
                    [s.sheetId]: !expanded,
                  }))
                }
              >
                {expanded ? (
                  <ChevronDown className="w-3 h-3 opacity-65 shrink-0" />
                ) : (
                  <ChevronRight className="w-3 h-3 opacity-65 shrink-0" />
                )}
                {isAct && (
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: "var(--swiss-accent)" }}
                    title="当前活动表"
                  />
                )}
                <span className="flex-1 min-w-0 truncate text-[11.5px] font-semibold">
                  {s.alias}
                </span>
                {sqlDrawerOpen && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      requestSqlInsert(s.alias);
                    }}
                    title={`插入表名 "${s.alias}" 到 SQL`}
                    className="opacity-0 group-hover:opacity-100 px-1 py-[1px] rounded-[3px] text-[10px] font-mono cursor-pointer shrink-0"
                    style={{
                      backgroundColor: "var(--swiss-accent-fill)",
                      color: "var(--swiss-accent-ink)",
                    }}
                  >
                    +SQL
                  </button>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    togglePinSheet(s.sheetId);
                  }}
                  aria-label={isPinned ? `取消置顶 ${s.alias}` : `置顶 ${s.alias}`}
                  title={isPinned ? "取消置顶" : "置顶到第一行"}
                  className={`w-4.5 h-4.5 rounded-[3px] flex items-center justify-center hover:bg-[var(--swiss-active)] transition-opacity cursor-pointer shrink-0 ${
                    isPinned
                      ? "opacity-100"
                      : "opacity-0 group-hover:opacity-75 hover:opacity-100!"
                  }`}
                  style={isPinned ? { color: "var(--swiss-accent)" } : undefined}
                >
                  <Pin className={`w-3 h-3 ${isPinned ? "fill-current" : ""}`} />
                </button>
                <span className="text-[10px] font-mono tabular-nums opacity-55 shrink-0">
                  {s.columns.length}
                </span>
              </div>
              {expanded && (
                <div className="pl-1 space-y-0.5">{renderColumnsForSheet(s, isAct)}</div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
