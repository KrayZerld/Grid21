import React, { useState } from "react";
import { Code2, FolderOpen, Plus, Table2, X } from "lucide-react";
import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError } from "../../types/grid";
import { createBlankSheetAction, openLocalFilesDialog } from "../../utils/workspaceActions";
import { Tooltip } from "../common/Tooltip";

export const SidebarSheetList: React.FC = () => {
  const sheets = useWorkspaceStore((s) => s.sheets);
  const activeSheetId = useWorkspaceStore((s) => s.activeSheetId);
  const setActiveSheetId = useWorkspaceStore((s) => s.setActiveSheetId);
  const setSheets = useWorkspaceStore((s) => s.setSheets);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const sqlDrawerOpen = useWorkspaceStore((s) => s.sqlDrawerOpen);
  const requestSqlInsert = useWorkspaceStore((s) => s.requestSqlInsert);
  const pushToast = useWorkspaceStore((s) => s.pushToast);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");

  const handleCloseSheet = async (e: React.MouseEvent, sheetId: string) => {
    e.stopPropagation();
    try {
      const remaining = await api.closeSheet(sheetId);
      setSheets(remaining);
    } catch (err) {
      pushToast("error", formatError(err).message);
    }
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

  return (
    <div
      className="flex flex-col border-b min-h-0"
      style={{
        maxHeight: "46%",
        borderColor: "var(--grid-header-line)",
      }}
    >
      <div
        className="h-8 px-2.5 flex items-center justify-between gap-1 border-b shrink-0"
        style={{ borderColor: "var(--md-outline-variant)" }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="g21-section-label">工作表</span>
          <span
            className="px-1.5 py-[1px] rounded-[3px] font-mono text-[10px] tabular-nums"
            style={{
              backgroundColor: "var(--md-surface-container-high)",
              color: "var(--md-on-surface-variant)",
            }}
          >
            {sheets.length}
          </span>
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          <Tooltip label="打开文件">
            <button
              type="button"
              onClick={() => void openLocalFilesDialog(activeSheetId)}
              className="w-6 h-6 rounded-[4px] flex items-center justify-center hover:bg-[var(--md-surface-container-highest)] transition-colors cursor-pointer"
              style={{ color: "var(--md-on-surface-variant)" }}
            >
              <FolderOpen className="w-3.5 h-3.5" />
            </button>
          </Tooltip>
          <Tooltip label="新建空白表">
            <button
              type="button"
              onClick={() => void createBlankSheetAction()}
              className="w-6 h-6 rounded-[4px] flex items-center justify-center hover:bg-[var(--md-surface-container-highest)] transition-colors cursor-pointer"
              style={{ color: "var(--md-on-surface-variant)" }}
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </Tooltip>
        </div>
      </div>

      <div className="overflow-y-auto p-1.5 space-y-0.5">
        {sheets.map((s) => {
          const active = s.sheetId === activeSheetId;
          return (
            <div
              key={s.sheetId}
              onClick={() => setActiveSheetId(s.sheetId)}
              onDoubleClick={() => {
                setRenamingId(s.sheetId);
                setRenameText(s.alias);
              }}
              className="group relative flex items-center gap-1.5 pl-2.5 pr-1.5 py-1.5 rounded-[4px] cursor-pointer transition-colors hover:bg-[var(--md-surface-container-high)]"
              style={
                active
                  ? {
                      backgroundColor: "var(--md-surface-container-lowest)",
                      color: "var(--md-on-surface)",
                      boxShadow: "inset 0 0 0 1px var(--md-outline-variant)",
                    }
                  : { color: "var(--md-on-surface-variant)" }
              }
            >
              {active && (
                <span
                  className="absolute left-0 top-1 bottom-1 w-[2.5px] rounded-r-[2px]"
                  style={{ backgroundColor: "var(--md-primary)" }}
                />
              )}
              <Table2
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: active ? "var(--md-primary)" : "var(--md-outline)" }}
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
                    if (e.key === "Enter") void commitRename();
                    if (e.key === "Escape") setRenamingId(null);
                  }}
                  className="g21-field flex-1 min-w-0 h-6 px-1.5 rounded-[3px] text-[12px]"
                />
              ) : (
                <div className="flex-1 min-w-0 flex flex-col">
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
                        className="w-1.5 h-1.5 rounded-full shrink-0"
                        style={{ backgroundColor: "var(--md-primary)" }}
                        title="有未导出的会话变更"
                      />
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 text-[10.5px] font-mono tabular-nums opacity-60 leading-tight mt-0.5">
                    <span>{s.totalRows.toLocaleString()} 行</span>
                    <span>·</span>
                    <span>{s.columns.length} 列</span>
                    {s.hasActiveView && (
                      <span style={{ color: "var(--md-primary)", opacity: 1 }}>· 筛选中</span>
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
                  title={`插入表名 "${s.alias}" 到 SQL`}
                  className="opacity-0 group-hover:opacity-100 w-5 h-5 rounded-[3px] flex items-center justify-center hover:bg-[var(--md-primary-container)] transition-opacity cursor-pointer shrink-0"
                  style={{ color: "var(--md-primary)" }}
                >
                  <Code2 className="w-3 h-3" />
                </button>
              )}

              {renamingId !== s.sheetId && (
                <button
                  type="button"
                  onClick={(e) => void handleCloseSheet(e, s.sheetId)}
                  aria-label={`关闭 ${s.alias}`}
                  title="关闭此表"
                  className="opacity-0 group-hover:opacity-75 hover:opacity-100! w-5 h-5 rounded-[3px] flex items-center justify-center hover:bg-[var(--md-surface-container-highest)] transition-opacity cursor-pointer shrink-0"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
