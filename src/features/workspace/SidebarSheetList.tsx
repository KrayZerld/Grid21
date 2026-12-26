import React, { useMemo, useState } from "react";
import { Code2, Pin, Table2, X } from "lucide-react";
import { api } from "../../api/tauri";
import { requestCloseSheet } from "./workspaceActions";
import { selectTopSidebarSheets, useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type SheetMeta } from "../../types/grid";

export const SidebarSheetList: React.FC = () => {
  const sheets = useWorkspaceStore((s) => s.sheets);
  const activeSheetId = useWorkspaceStore((s) => s.activeSheetId);
  const pinnedSheetIds = useWorkspaceStore((s) => s.pinnedSheetIds);
  const recentTopSheetIds = useWorkspaceStore((s) => s.recentTopSheetIds);
  const setActiveSheetId = useWorkspaceStore((s) => s.setActiveSheetId);
  const togglePinSheet = useWorkspaceStore((s) => s.togglePinSheet);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const sqlDrawerOpen = useWorkspaceStore((s) => s.sqlDrawerOpen);
  const requestSqlInsert = useWorkspaceStore((s) => s.requestSqlInsert);
  const pushToast = useWorkspaceStore((s) => s.pushToast);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");

  const visibleSheets = useMemo(
    () => selectTopSidebarSheets(sheets, pinnedSheetIds, recentTopSheetIds, activeSheetId, 3),
    [sheets, pinnedSheetIds, recentTopSheetIds, activeSheetId]
  );

  const handleCloseSheet = (e: React.MouseEvent, sheetId: string) => {
    e.stopPropagation();
    void requestCloseSheet(sheetId);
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

  const renderSheetRow = (s: SheetMeta) => {
    const active = s.sheetId === activeSheetId;
    const pinned = pinnedSheetIds.includes(s.sheetId);

    return (
      <div
        key={s.sheetId}
        onClick={() => setActiveSheetId(s.sheetId)}
        onDoubleClick={() => {
          setRenamingId(s.sheetId);
          setRenameText(s.alias);
        }}
        className="group relative h-[44px] flex items-center gap-1.5 pl-2.5 pr-1.5 rounded-[4px] cursor-pointer transition-colors hover:bg-[var(--swiss-hover)]"
        style={
          active
            ? {
                backgroundColor: "var(--swiss-bg)",
                color: "var(--swiss-ink)",
                boxShadow: "inset 0 0 0 1px var(--swiss-rule)",
              }
            : { color: "var(--swiss-ink-secondary)" }
        }
      >
        {active && (
          <span
            className="absolute left-0 top-1 bottom-1 w-[2.5px] rounded-r-[2px]"
            style={{ backgroundColor: "var(--swiss-accent)" }}
          />
        )}
        <Table2
          className="w-3.5 h-3.5 shrink-0"
          style={{ color: active ? "var(--swiss-accent)" : "var(--swiss-ink-muted)" }}
        />

        {renamingId === s.sheetId ? (
          <input
            autoFocus
            value={renameText}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => setRenameText(e.target.value)}
            onBlur={() => void commitRename()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter") void commitRename();
              if (e.key === "Escape") setRenamingId(null);
            }}
            className="swiss-field flex-1 min-w-0 h-6 px-1.5 rounded-[3px] text-[12px]"
          />
        ) : (
          <div className="flex-1 min-w-0 flex flex-col justify-center">
            <div className="flex items-center gap-1 min-w-0">
              <span
                className={`truncate text-[12.5px] leading-tight ${
                  active ? "font-semibold" : "font-medium"
                }`}
              >
                {s.alias}
              </span>
              {s.isDirty && (
                <span
                  className="w-1.5 h-1.5 rounded-full bg-[var(--swiss-accent)] shrink-0"
                  data-tooltip="有未导出的会话变更"
                  data-tooltip-side="left"
                />
              )}
            </div>
            <div className="flex items-center gap-1.5 text-[10.5px] font-mono tabular-nums opacity-60 leading-tight mt-0.5">
              <span>{s.totalRows.toLocaleString()} 行</span>
              <span>·</span>
              <span>{s.columns.length} 列</span>
              {s.hasActiveView && (
                <span style={{ color: "var(--swiss-accent)", opacity: 1 }}>· 筛选中</span>
              )}
            </div>
          </div>
        )}

        {sqlDrawerOpen && renamingId !== s.sheetId && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              requestSqlInsert(s.alias);
            }}
            data-tooltip={`插入表名 "${s.alias}" 到 SQL`}
            data-tooltip-side="left"
            className="opacity-0 focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100 w-5 h-5 rounded-[3px] flex items-center justify-center text-[var(--swiss-accent)] hover:bg-[var(--swiss-accent-soft)] transition-opacity cursor-pointer shrink-0"
          >
            <Code2 className="w-3 h-3" />
          </button>
        )}

        {renamingId !== s.sheetId && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              togglePinSheet(s.sheetId);
            }}
            aria-label={pinned ? `取消置顶 ${s.alias}` : `置顶 ${s.alias}`}
            data-tooltip={pinned ? "取消置顶" : "置顶到第一行"}
            data-tooltip-side="left"
            className={`w-5 h-5 rounded-[3px] flex items-center justify-center hover:bg-[var(--swiss-active)] transition-opacity cursor-pointer shrink-0 ${
              pinned
                ? "opacity-100 text-[var(--swiss-accent)]"
                : "opacity-0 focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-75 hover:opacity-100!"
            }`}
          >
            <Pin className={`w-3 h-3 ${pinned ? "fill-current" : ""}`} />
          </button>
        )}

        {renamingId !== s.sheetId && (
          <button
            type="button"
            onClick={(e) => void handleCloseSheet(e, s.sheetId)}
            aria-label={`关闭 ${s.alias}`}
            data-tooltip="关闭此表"
            data-tooltip-side="left"
            className="opacity-0 focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-75 hover:opacity-100! w-5 h-5 rounded-[3px] flex items-center justify-center hover:bg-[var(--swiss-active)] transition-opacity cursor-pointer shrink-0"
          >
            <X className="w-3 h-3" />
          </button>
        )}
      </div>
    );
  };

  return (
    <div
      className="flex flex-col border-b shrink-0"
      style={{
        borderColor: "var(--grid-header-line)",
      }}
    >
      <div
        className="h-8 px-2.5 flex items-center justify-between gap-1 border-b shrink-0"
        style={{ borderColor: "var(--swiss-rule)" }}
      >
        <span className="swiss-mono-label">Sheets</span>
        <span
          className="px-1.5 py-[1px] rounded-[3px] font-mono text-[10px] tabular-nums bg-[var(--swiss-hover)] text-[var(--swiss-ink-secondary)] shrink-0"
          data-tooltip={`当前共打开 ${sheets.length} 张表`}
          data-tooltip-side="left"
        >
          {sheets.length}
        </span>
      </div>

      {/* 按实际数量自适应展示最多 3 行：置顶表在前 + 最新打开倒序补位 */}
      {visibleSheets.length > 0 && (
        <div className="p-1.5 space-y-1">{visibleSheets.map((s) => renderSheetRow(s))}</div>
      )}
    </div>
  );
};
