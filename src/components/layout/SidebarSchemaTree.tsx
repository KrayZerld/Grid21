import React, { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Search, X } from "lucide-react";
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
  const setActiveSheetId = useWorkspaceStore((s) => s.setActiveSheetId);
  // 细粒度订阅 focusCol，避免表格方向键上下换行触发整棵字段树重渲染
  const focusCol = useWorkspaceStore((s) => s.selection.focusCol);
  const requestScrollTo = useWorkspaceStore((s) => s.requestScrollTo);
  const sqlDrawerOpen = useWorkspaceStore((s) => s.sqlDrawerOpen);
  const requestSqlInsert = useWorkspaceStore((s) => s.requestSqlInsert);

  const [schemaScope, setSchemaScope] = useState<"active" | "all">("active");
  const [colFilter, setColFilter] = useState("");
  const [expandedAllSheets, setExpandedAllSheets] = useState<Record<string, boolean>>({});

  const activeSheet = useMemo(
    () => sheets.find((s) => s.sheetId === activeSheetId) ?? null,
    [sheets, activeSheetId]
  );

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
          className="px-2.5 py-3 text-[11.5px] text-center"
          style={{ color: "var(--md-on-surface-variant)" }}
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
          className="group flex items-center gap-1.5 px-2 py-1 rounded-[4px] cursor-pointer transition-colors hover:bg-[var(--md-surface-container-high)]"
          style={
            isFocusedCol
              ? {
                  backgroundColor: "var(--md-primary-container)",
                  color: "var(--md-on-primary-container)",
                }
              : { color: "var(--md-on-surface)" }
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
                backgroundColor: "var(--md-primary)",
                color: "var(--md-on-primary)",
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
        style={{ borderColor: "var(--md-outline-variant)" }}
      >
        <span className="g21-section-label">字段结构</span>
        {sheets.length > 1 && (
          <div
            className="inline-flex items-center p-[2px] rounded-[4px] border text-[10.5px]"
            style={{
              backgroundColor: "var(--md-surface-container)",
              borderColor: "var(--md-outline-variant)",
            }}
          >
            {(
              [
                { id: "active", label: "当前" },
                { id: "all", label: "全部" },
              ] as const
            ).map((opt) => {
              const isSelected = schemaScope === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSchemaScope(opt.id)}
                  className="px-1.5 py-[1px] rounded-[3px] font-medium cursor-pointer transition-colors"
                  style={
                    isSelected
                      ? {
                          backgroundColor: "var(--md-surface-container-lowest)",
                          color: "var(--md-on-surface)",
                        }
                      : { color: "var(--md-on-surface-variant)" }
                  }
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* 字段快速筛选框 */}
      <div className="px-2 pt-2 pb-1 shrink-0">
        <div className="relative flex items-center">
          <Search
            className="w-3 h-3 absolute left-2 pointer-events-none"
            style={{ color: "var(--md-outline)" }}
          />
          <input
            value={colFilter}
            onChange={(e) => setColFilter(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") setColFilter("");
            }}
            placeholder={
              sqlDrawerOpen ? "筛选字段 · 悬停插入 SQL..." : "筛选字段名或类型..."
            }
            className="g21-field w-full h-7 pl-6.5 pr-6 rounded-[4px] text-[11.5px]"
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

      {/* 字段列表内容 */}
      <div className="flex-1 min-h-0 overflow-y-auto px-1.5 pb-2 space-y-1">
        {schemaScope === "active" || sheets.length <= 1 ? (
          activeSheet ? (
            <div className="space-y-0.5">{renderColumnsForSheet(activeSheet, true)}</div>
          ) : null
        ) : (
          sheets.map((s) => {
            const isAct = s.sheetId === activeSheetId;
            const expanded =
              expandedAllSheets[s.sheetId] !== undefined
                ? expandedAllSheets[s.sheetId]
                : isAct || normalizedFilter.length > 0;
            return (
              <div key={s.sheetId} className="space-y-0.5">
                <div
                  className="group flex items-center gap-1 px-1.5 py-1 rounded-[4px] cursor-pointer hover:bg-[var(--md-surface-container-high)]"
                  style={{
                    backgroundColor: "var(--md-surface-container)",
                    color: "var(--md-on-surface)",
                  }}
                  onClick={() =>
                    setExpandedAllSheets((prev) => ({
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
                        backgroundColor: "var(--md-primary)",
                        color: "var(--md-on-primary)",
                      }}
                    >
                      +SQL
                    </button>
                  )}
                  <span className="text-[10px] font-mono tabular-nums opacity-55 shrink-0">
                    {s.columns.length}
                  </span>
                </div>
                {expanded && (
                  <div className="pl-1 space-y-0.5">{renderColumnsForSheet(s, isAct)}</div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
