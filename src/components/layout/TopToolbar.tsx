import React, { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import {
  CircleSlash,
  CopyMinus,
  Download,
  FileOutput,
  FileSpreadsheet,
  FilterX,
  FolderOpen,
  GitMerge,
  Layers,
  Maximize2,
  Minimize2,
  Minus,
  Moon,
  Plus,
  Redo2,
  RefreshCw,
  Rows2,
  Rows3,
  Search,
  Sun,
  Terminal,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError } from "../../types/grid";
import { importFilesWithFeedback } from "../../utils/importFiles";
import { Tooltip } from "../common/Tooltip";

export const TopToolbar: React.FC = () => {
  const sheets = useWorkspaceStore((s) => s.sheets);
  const activeSheetId = useWorkspaceStore((s) => s.activeSheetId);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const sqlDrawerOpen = useWorkspaceStore((s) => s.sqlDrawerOpen);
  const setSqlDrawerOpen = useWorkspaceStore((s) => s.setSqlDrawerOpen);
  const resolvedTheme = useWorkspaceStore((s) => s.resolvedTheme);
  const setThemeMode = useWorkspaceStore((s) => s.setThemeMode);
  const showNullBadge = useWorkspaceStore((s) => s.showNullBadge);
  const setShowNullBadge = useWorkspaceStore((s) => s.setShowNullBadge);
  const rowHeight = useWorkspaceStore((s) => s.rowHeight);
  const setRowHeight = useWorkspaceStore((s) => s.setRowHeight);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const setHeavyOpPrompt = useWorkspaceStore((s) => s.setHeavyOpPrompt);

  const [isMaximized, setIsMaximized] = useState(false);
  const activeSheet = sheets.find((s) => s.sheetId === activeSheetId) ?? null;

  useEffect(() => {
    let disposed = false;
    const win = getCurrentWindow();
    win
      .isMaximized()
      .then((val) => {
        if (!disposed) setIsMaximized(val);
      })
      .catch(() => {});
    let unlisten: (() => void) | null = null;
    win
      .onResized(() => {
        if (disposed) return;
        win
          .isMaximized()
          .then((val) => {
            if (!disposed) setIsMaximized(val);
          })
          .catch(() => {});
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const handleOpenFiles = async () => {
    try {
      const selected = await open({
        multiple: true,
        filters: [
          {
            name: "表格与列式数据",
            extensions: ["csv", "tsv", "txt", "xlsx", "xls", "parquet"],
          },
        ],
      });
      if (!selected) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      await importFilesWithFeedback(paths, { fallbackActiveId: activeSheetId });
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  const handleUndo = async () => {
    if (!activeSheet) return;
    try {
      upsertSheet(await api.undo(activeSheet.sheetId));
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  const handleRedo = async () => {
    if (!activeSheet) return;
    try {
      upsertSheet(await api.redo(activeSheet.sheetId));
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  const handleClearView = async () => {
    if (!activeSheet) return;
    try {
      upsertSheet(await api.clearView(activeSheet.sheetId));
      pushToast("info", "已清除排序与筛选视图");
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  const handleExtractView = async () => {
    if (!activeSheet) return;
    try {
      const mat = await api.materializeView(activeSheet.sheetId);
      upsertSheet(mat, true);
      pushToast("success", `已提取 ${mat.totalRows.toLocaleString()} 行至新表「${mat.alias}」`);
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  const handleAddCol = async () => {
    if (!activeSheet) return;
    try {
      upsertSheet(
        await api.addColumn(activeSheet.sheetId, String(activeSheet.columns.length + 1))
      );
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  const handleDeleteSelectedRows = () => {
    if (!activeSheet || activeSheet.visibleRows === 0) return;
    const selection = useWorkspaceStore.getState().selection;
    const r0 = Math.min(selection.anchorRow, selection.focusRow);
    const r1 = Math.max(selection.anchorRow, selection.focusRow);
    const count = r1 - r0 + 1;

    const doDelete = async () => {
      try {
        upsertSheet(await api.deleteRows(activeSheet.sheetId, r0, r1));
        pushToast("success", `已删除 ${count.toLocaleString()} 行`);
      } catch (e) {
        pushToast("error", formatError(e).message);
      }
    };

    if (activeSheet.hasActiveView) {
      setHeavyOpPrompt({
        title: "当前处于筛选/排序视图",
        description: "删除行操作始终面向完整物理表，请先清除筛选或将筛选结果提取为新表。",
        isActiveViewBlock: true,
        onConfirm: async () => {
          upsertSheet(await api.clearView(activeSheet.sheetId));
          pushToast("info", "已清除筛选，请重新选择需要删除的行");
        },
        onExtractNewSheet: handleExtractView,
      });
      return;
    }

    setHeavyOpPrompt({
      title: `删除选中的 ${count.toLocaleString()} 行`,
      description: `即将删除第 ${r0 + 1} ~ ${r1 + 1} 行并重建连续行号，此重操作不可撤销，是否继续？`,
      onConfirm: doDelete,
    });
  };

  const guardHeavyModal = (modal: "vlookup" | "dedup") => {
    if (!activeSheet) return;
    if (activeSheet.hasActiveView) {
      setHeavyOpPrompt({
        title: "当前处于筛选/排序视图",
        description: `${
          modal === "vlookup" ? "多表关联 (VLOOKUP/JOIN)" : "批量去重"
        } 面向完整物理表。您可以先清除当前筛选/排序，或一键提取当前筛选结果到新表再操作。`,
        isActiveViewBlock: true,
        onConfirm: async () => {
          upsertSheet(await api.clearView(activeSheet.sheetId));
          setActiveModal(modal);
        },
        onExtractNewSheet: async () => {
          const mat = await api.materializeView(activeSheet.sheetId);
          upsertSheet(mat, true);
          setActiveModal(modal);
        },
      });
      return;
    }
    setActiveModal(modal);
  };

  const cycleTheme = () => {
    setThemeMode(resolvedTheme === "dark" ? "light" : "dark");
  };

  // 统一交由 App.tsx 的 onCloseRequested 守门，避免重复查脏或吞错放行
  const handleCloseWindow = async () => {
    try {
      await getCurrentWindow().close();
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  // 显式接管自定义标题栏拖动与双击最大化（避免 data-tauri-drag-region 与 React onDoubleClick 双重触发抵消）
  const handleTitlebarMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, input, select, textarea, a")) return;
    e.preventDefault();
    if (e.detail === 2) {
      void getCurrentWindow().toggleMaximize();
    } else {
      void getCurrentWindow().startDragging();
    }
  };

  // 轻盈幽灵纯图标按钮：无默认实心背景，悬停浮现柔和 MD3 圆角高光
  const iconGhostBtn =
    "inline-flex items-center justify-center w-8 h-8 rounded-lg transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed hover:bg-[var(--md-surface-container-highest)] active:scale-[0.97] shrink-0";

  return (
    <header
      onMouseDown={handleTitlebarMouseDown}
      className="h-11 pl-3 pr-0 flex items-center justify-between gap-2 border-b shrink-0 select-none"
      style={{
        backgroundColor: "var(--md-surface-container-low)",
        borderColor: "var(--grid-line)",
      }}
    >
      {/* 左侧品牌图标 + 极简纯图标工具栏 */}
      <div className="flex items-center gap-0.5 min-w-0 overflow-x-auto no-scrollbar">
        <Tooltip label="关于 Grid21">
          <button
            type="button"
            onClick={() => setActiveModal("about")}
            className="flex items-center gap-2 px-2 py-1 -ml-1 mr-1.5 rounded-lg hover:bg-[var(--md-surface-container-highest)] active:scale-[0.98] transition-all cursor-pointer shrink-0"
          >
            <div
              className="w-6 h-6 rounded-md flex items-center justify-center shadow-xs"
              style={{
                background: "linear-gradient(135deg, #146c43 0%, #259b65 100%)",
                color: "#ffffff",
              }}
            >
              <FileSpreadsheet className="w-3.5 h-3.5 pointer-events-none" />
            </div>
            <span
              className="font-semibold tracking-tight text-[15px]"
              style={{ color: "var(--md-on-surface)" }}
            >
              Grid21
            </span>
          </button>
        </Tooltip>

        {/* 主操作：唯一实心柔和胶囊 */}
        <Tooltip label="打开文件">
          <button
            onClick={handleOpenFiles}
            className="inline-flex items-center gap-1.5 px-3 h-8 rounded-full text-[13px] font-medium transition-all cursor-pointer hover:brightness-105 active:scale-[0.98] mr-1 shrink-0"
            style={{
              backgroundColor: "var(--md-primary)",
              color: "var(--md-on-primary)",
            }}
          >
            <FolderOpen className="w-4 h-4" />
            <span>打开</span>
          </button>
        </Tooltip>

        {activeSheet?.importSpec && (
          <Tooltip label="重新加载">
            <button onClick={() => setActiveModal("reload")} className={iconGhostBtn}>
              <RefreshCw className="w-4 h-4" />
            </button>
          </Tooltip>
        )}

        <div
          className="w-px h-4 mx-1.5 opacity-60 shrink-0"
          style={{ backgroundColor: "var(--md-outline-variant)" }}
        />

        <Tooltip label="多表关联">
          <button
            onClick={() => guardHeavyModal("vlookup")}
            disabled={sheets.length < 1}
            className={iconGhostBtn}
          >
            <GitMerge className="w-4 h-4" />
          </button>
        </Tooltip>

        <Tooltip label="多表合并">
          <button
            onClick={() => setActiveModal("merge")}
            disabled={sheets.length < 2}
            className={iconGhostBtn}
          >
            <Layers className="w-4 h-4" />
          </button>
        </Tooltip>

        <Tooltip label="去重">
          <button
            onClick={() => guardHeavyModal("dedup")}
            disabled={!activeSheet}
            className={iconGhostBtn}
          >
            <CopyMinus className="w-4 h-4" />
          </button>
        </Tooltip>

        <Tooltip label="导出">
          <button
            onClick={() => setActiveModal("export")}
            disabled={!activeSheet}
            className={iconGhostBtn}
          >
            <Download className="w-4 h-4" />
          </button>
        </Tooltip>

        <div
          className="w-px h-4 mx-1.5 opacity-60 shrink-0"
          style={{ backgroundColor: "var(--md-outline-variant)" }}
        />

        <Tooltip label="查找与替换 (Ctrl+F)">
          <button
            onClick={() => setActiveModal("findReplace")}
            disabled={!activeSheet}
            className={iconGhostBtn}
          >
            <Search className="w-4 h-4" />
          </button>
        </Tooltip>

        <Tooltip label="新增列">
          <button
            onClick={handleAddCol}
            disabled={!activeSheet}
            className={iconGhostBtn}
          >
            <Plus className="w-4 h-4" />
          </button>
        </Tooltip>

        <Tooltip label="删除选中行">
          <button
            onClick={handleDeleteSelectedRows}
            disabled={!activeSheet || activeSheet.visibleRows === 0}
            className={iconGhostBtn}
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </Tooltip>

        <Tooltip label="撤销 (Ctrl+Z)">
          <button
            onClick={handleUndo}
            disabled={!activeSheet?.canUndo}
            className={iconGhostBtn}
          >
            <Undo2 className="w-4 h-4" />
          </button>
        </Tooltip>

        <Tooltip label="重做 (Ctrl+Y)">
          <button
            onClick={handleRedo}
            disabled={!activeSheet?.canRedo}
            className={iconGhostBtn}
          >
            <Redo2 className="w-4 h-4" />
          </button>
        </Tooltip>

        {activeSheet?.hasActiveView && (
          <>
            <div
              className="w-px h-4 mx-1.5 opacity-60 shrink-0"
              style={{ backgroundColor: "var(--md-outline-variant)" }}
            />
            <Tooltip label="提取筛选结果为新表">
              <button
                onClick={handleExtractView}
                className="inline-flex items-center gap-1 px-2.5 h-7 rounded-full text-xs font-medium cursor-pointer shrink-0"
                style={{
                  backgroundColor: "var(--md-tertiary-container)",
                  color: "var(--md-on-surface)",
                }}
              >
                <FileOutput className="w-3.5 h-3.5" />
                <span>提取筛选</span>
              </button>
            </Tooltip>
            <Tooltip label="清除当前排序与筛选">
              <button
                onClick={handleClearView}
                className="inline-flex items-center gap-1 px-2.5 h-7 rounded-full text-xs font-medium cursor-pointer ml-1 shrink-0"
                style={{
                  backgroundColor: "var(--md-error-container)",
                  color: "var(--md-on-error-container)",
                }}
              >
                <FilterX className="w-3.5 h-3.5" />
                <span>清除筛选</span>
              </button>
            </Tooltip>
          </>
        )}
      </div>

      {/* 中间可拖拽留白区 */}
      <div className="flex-1 h-full min-w-6" />

      {/* 右侧极简纯图标开关 + Win11 窗口控制三键 */}
      <div className="flex items-center h-full shrink-0">
        <div className="flex items-center gap-0.5 pr-1.5">
          <Tooltip label={showNullBadge ? "NULL 标记：开" : "NULL 标记：关"}>
            <button
              onClick={() => setShowNullBadge(!showNullBadge)}
              disabled={!activeSheet}
              className={iconGhostBtn}
              style={
                activeSheet && showNullBadge
                  ? {
                      backgroundColor: "var(--md-primary-container)",
                      color: "var(--md-on-primary-container)",
                    }
                  : { color: "var(--md-on-surface-variant)" }
              }
            >
              <CircleSlash className="w-4 h-4" />
            </button>
          </Tooltip>

          <Tooltip label="SQL 控制台">
            <button
              onClick={() => setSqlDrawerOpen(!sqlDrawerOpen)}
              disabled={!activeSheet}
              className={iconGhostBtn}
              style={
                activeSheet && sqlDrawerOpen
                  ? {
                      backgroundColor: "var(--md-primary-container)",
                      color: "var(--md-on-primary-container)",
                    }
                  : undefined
              }
            >
              <Terminal className="w-4 h-4" />
            </button>
          </Tooltip>

          <Tooltip label={rowHeight === 30 ? "行高：紧凑" : "行高：舒适"}>
            <button
              onClick={() => setRowHeight(rowHeight === 30 ? 36 : 30)}
              disabled={!activeSheet}
              className={iconGhostBtn}
            >
              {rowHeight === 30 ? (
                <Rows3 className="w-4 h-4" />
              ) : (
                <Rows2 className="w-4 h-4" />
              )}
            </button>
          </Tooltip>

          <Tooltip label={resolvedTheme === "dark" ? "切换浅色" : "切换深色"}>
            <button onClick={cycleTheme} className={iconGhostBtn}>
              {resolvedTheme === "dark" ? (
                <Moon className="w-4 h-4" />
              ) : (
                <Sun className="w-4 h-4" />
              )}
            </button>
          </Tooltip>
        </div>

        <div className="w-px h-4 opacity-50" style={{ backgroundColor: "var(--md-outline-variant)" }} />

        <div className="flex items-center h-full">
          <button
            onClick={() => void getCurrentWindow().minimize()}
            className="w-11 h-full flex items-center justify-center hover:bg-black/10 dark:hover:bg-white/10 transition-colors cursor-pointer"
            title="最小化"
          >
            <Minus className="w-4 h-4" />
          </button>
          <button
            onClick={() => void getCurrentWindow().toggleMaximize()}
            className="w-11 h-full flex items-center justify-center hover:bg-black/10 dark:hover:bg-white/10 transition-colors cursor-pointer"
            title={isMaximized ? "向下还原" : "最大化"}
          >
            {isMaximized ? (
              <Minimize2 className="w-4 h-4" />
            ) : (
              <Maximize2 className="w-4 h-4" />
            )}
          </button>
          <button
            onClick={() => void handleCloseWindow()}
            className="w-11 h-full flex items-center justify-center hover:bg-[#c42b1c] hover:text-white transition-colors cursor-pointer"
            title="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    </header>
  );
};
