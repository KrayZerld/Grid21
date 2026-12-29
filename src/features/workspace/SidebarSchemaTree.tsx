import React, { useState } from "react";
import { ChevronDown, ChevronRight, Pin, Search, X } from "lucide-react";
import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type SheetMeta } from "../../types/grid";
import { ColumnTypeBadge } from "../grid/ColumnTypeBadge";
import { requestCloseSheet } from "./workspaceActions";

export const SidebarSchemaTree: React.FC = () => {
  const sheets = useWorkspaceStore((s) => s.sheets);
  const activeSheetId = useWorkspaceStore((s) => s.activeSheetId);
  const pinnedSheetIds = useWorkspaceStore((s) => s.pinnedSheetIds);
  const setActiveSheetId = useWorkspaceStore((s) => s.setActiveSheetId);
  const togglePinSheet = useWorkspaceStore((s) => s.togglePinSheet);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  // 细粒度订阅 focusCol，避免表格方向键上下换行触发整棵字段树重渲染
  const focusCol = useWorkspaceStore((s) => s.selection.focusCol);
  const requestScrollTo = useWorkspaceStore((s) => s.requestScrollTo);
  const sqlDrawerOpen = useWorkspaceStore((s) => s.sqlDrawerOpen);
  const requestSqlInsert = useWorkspaceStore((s) => s.requestSqlInsert);
  const pushToast = useWorkspaceStore((s) => s.pushToast);

  const [colFilter, setColFilter] = useState("");
  const [expandedSheets, setExpandedSheets] = useState<Record<string, boolean>>({});
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");

  const toggleExpandNow = (sheetId: string, currentExpanded: boolean) => {
    setExpandedSheets((prev) => ({
      ...prev,
      [sheetId]: !currentExpanded,
    }));
  };

  const beginRename = (sheet: SheetMeta) => {
    setRenamingId(sheet.sheetId);
    setRenameText(sheet.alias);
  };

  const commitRename = async () => {
    if (!renamingId) return;
    const id = renamingId;
    const text = renameText.trim();
    setRenamingId(null);
    if (!text) return;
    try {
      const updated = await api.renameSheet(id, text);
      upsertSheet(updated);
    } catch (err) {
      pushToast("error", formatError(err).message);
    }
  };

  const normalizedFilter = colFilter.trim().toLowerCase();

  const renderColumnsForSheet = (
    sheet: SheetMeta,
    isActiveSheet: boolean,
    sheetAliasMatched: boolean
  ) => {
    const filtered =
      normalizedFilter && !sheetAliasMatched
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
          className={`group flex items-center gap-1.5 px-2 py-1 rounded-[3px] cursor-pointer transition-colors hover:bg-[var(--swiss-hover)] ${
            isFocusedCol
              ? "bg-[var(--swiss-accent-soft)] text-[var(--grid-accent-ink)]"
              : "text-[var(--swiss-ink)]"
          }`}
          data-tooltip={`${col.name} (${col.dataType}) — 点击定位到该列`}
          data-tooltip-side="left"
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
              data-tooltip={`插入列名 "${col.name}" 到 SQL`}
              data-tooltip-side="left"
              className="opacity-0 focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100 px-1 py-0.5 rounded-[3px] text-[10px] font-mono transition-opacity cursor-pointer shrink-0 hover:brightness-95 bg-[var(--swiss-accent-fill)] text-[var(--swiss-accent-ink)]"
            >
              +SQL
            </button>
          ) : null}
          <ColumnTypeBadge dataType={col.dataType} />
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
        <span className="swiss-mono-label">SHEETS</span>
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
              sqlDrawerOpen ? "筛选表名、字段 · 悬停插入 SQL..." : "筛选表名、字段或类型..."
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

      {/* 统一展示全部表且默认折叠 */}
      <div className="flex-1 min-h-0 overflow-y-auto px-1.5 pb-2 space-y-1">
        {sheets
          .filter((s) => {
            if (!normalizedFilter) return true;
            if (s.alias.toLowerCase().includes(normalizedFilter)) return true;
            return s.columns.some(
              (col) =>
                col.name.toLowerCase().includes(normalizedFilter) ||
                col.dataType.toLowerCase().includes(normalizedFilter)
            );
          })
          .map((s) => {
          const isAct = s.sheetId === activeSheetId;
          const isPinned = pinnedSheetIds.includes(s.sheetId);
          const aliasMatched =
            normalizedFilter.length > 0 &&
            s.alias.toLowerCase().includes(normalizedFilter);
          const hasColMatch =
            normalizedFilter.length > 0 &&
            s.columns.some(
              (col) =>
                col.name.toLowerCase().includes(normalizedFilter) ||
                col.dataType.toLowerCase().includes(normalizedFilter)
            );
          const expanded =
            expandedSheets[s.sheetId] !== undefined
              ? expandedSheets[s.sheetId]
              : hasColMatch;

          return (
            <div key={s.sheetId} className="space-y-0.5">
              <div
                className="group flex items-center gap-1 px-1.5 py-1 rounded-[4px] hover:bg-[var(--swiss-hover)] transition-colors"
                style={{
                  backgroundColor: isAct
                    ? "var(--swiss-bg)"
                    : "var(--swiss-surface-alt)",
                  color: "var(--swiss-ink)",
                  boxShadow: isAct
                    ? "inset 0 0 0 1px var(--swiss-rule)"
                    : undefined,
                }}
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleExpandNow(s.sheetId, expanded);
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                  aria-expanded={expanded}
                  aria-label={expanded ? `折叠 ${s.alias} 字段` : `展开 ${s.alias} 字段`}
                  className="w-4 h-4 flex items-center justify-center rounded-[2px] hover:bg-[var(--swiss-active)] cursor-pointer shrink-0"
                >
                  {expanded ? (
                    <ChevronDown className="w-3 h-3 opacity-65 shrink-0" />
                  ) : (
                    <ChevronRight className="w-3 h-3 opacity-65 shrink-0" />
                  )}
                </button>
                {isAct && (
                  <span
                    className="w-1.5 h-1.5 rounded-full bg-[var(--swiss-accent)] shrink-0"
                    data-tooltip="当前活动表"
                    data-tooltip-side="left"
                  />
                )}
                {renamingId === s.sheetId ? (
                  <input
                    autoFocus
                    value={renameText}
                    onClick={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onChange={(e) => setRenameText(e.target.value)}
                    onBlur={() => void commitRename()}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === "Enter") void commitRename();
                      if (e.key === "Escape") setRenamingId(null);
                    }}
                    className="swiss-field flex-1 min-w-0 h-5 px-1.5 rounded-[3px] text-[11.5px]"
                  />
                ) : (
                  <button
                    type="button"
                    className="flex-1 min-w-0 truncate text-left text-[11.5px] font-semibold cursor-pointer focus-visible:outline-1"
                    onClick={() => setActiveSheetId(s.sheetId)}
                    onDoubleClick={() => beginRename(s)}
                    onKeyDown={(e) => {
                      if (e.key !== "F2" || e.nativeEvent.isComposing) return;
                      e.preventDefault();
                      beginRename(s);
                    }}
                    data-tooltip={`${s.alias} — 单击切换，双击重命名`}
                    data-tooltip-side="left"
                  >
                    {s.alias}
                  </button>
                )}
                {sqlDrawerOpen && renamingId !== s.sheetId && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      requestSqlInsert(s.alias);
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                    data-tooltip={`插入表名 "${s.alias}" 到 SQL`}
                    data-tooltip-side="left"
                    className="opacity-0 focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100 px-1 py-[1px] rounded-[3px] text-[10px] font-mono cursor-pointer shrink-0 bg-[var(--swiss-accent-fill)] text-[var(--swiss-accent-ink)]"
                  >
                    +SQL
                  </button>
                )}
                {renamingId !== s.sheetId && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      togglePinSheet(s.sheetId);
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                    aria-label={isPinned ? `取消置顶 ${s.alias}` : `置顶 ${s.alias}`}
                    data-tooltip={isPinned ? "取消置顶" : "置顶到第一行"}
                    data-tooltip-side="left"
                    className={`w-4.5 h-4.5 rounded-[3px] flex items-center justify-center hover:bg-[var(--swiss-active)] transition-opacity cursor-pointer shrink-0 ${
                      isPinned
                        ? "opacity-100 text-[var(--swiss-accent)]"
                        : "opacity-0 focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-75 hover:opacity-100!"
                    }`}
                  >
                    <Pin className={`w-3 h-3 ${isPinned ? "fill-current" : ""}`} />
                  </button>
                )}
                {renamingId !== s.sheetId && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void requestCloseSheet(s.sheetId);
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                    aria-label={`关闭 ${s.alias}`}
                    data-tooltip="关闭此表"
                    data-tooltip-side="left"
                    className="opacity-0 focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-75 hover:opacity-100! w-4.5 h-4.5 rounded-[3px] flex items-center justify-center hover:bg-[var(--swiss-active)] transition-opacity cursor-pointer shrink-0"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
                {renamingId !== s.sheetId && (
                  <span className="text-[10px] font-mono tabular-nums opacity-55 shrink-0">
                    {s.columns.length}
                  </span>
                )}
              </div>
              {expanded && (
                <div className="pl-1 space-y-0.5">
                  {renderColumnsForSheet(s, isAct, aliasMatched && !hasColMatch)}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
