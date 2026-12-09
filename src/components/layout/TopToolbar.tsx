import React from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  CopyMinus,
  Download,
  FileOutput,
  FilterX,
  FolderOpen,
  GitMerge,
  Layers,
  Moon,
  PanelLeft,
  Redo2,
  RefreshCw,
  Search,
  Sun,
  Terminal,
  Trash2,
  Undo2,
} from "lucide-react";
import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError } from "../../types/grid";
import {
  clearActiveViewAction,
  extractActiveViewAction,
  guardHeavyModalAction,
  openLocalFilesDialog,
} from "../../utils/workspaceActions";
import { Tooltip } from "../common/Tooltip";
import { ViewOptionsPopover } from "./ViewOptionsPopover";
import { WindowControls } from "./WindowControls";

export const TopToolbar: React.FC = () => {
  const sheets = useWorkspaceStore((s) => s.sheets);
  const activeSheetId = useWorkspaceStore((s) => s.activeSheetId);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const sidebarOpen = useWorkspaceStore((s) => s.sidebarOpen);
  const toggleSidebar = useWorkspaceStore((s) => s.toggleSidebar);
  const sqlDrawerOpen = useWorkspaceStore((s) => s.sqlDrawerOpen);
  const setSqlDrawerOpen = useWorkspaceStore((s) => s.setSqlDrawerOpen);
  const resolvedTheme = useWorkspaceStore((s) => s.resolvedTheme);
  const setThemeMode = useWorkspaceStore((s) => s.setThemeMode);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const setHeavyOpPrompt = useWorkspaceStore((s) => s.setHeavyOpPrompt);

  const activeSheet = sheets.find((s) => s.sheetId === activeSheetId) ?? null;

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
        onExtractNewSheet: () => extractActiveViewAction(activeSheet.sheetId),
      });
      return;
    }

    setHeavyOpPrompt({
      title: `删除选中的 ${count.toLocaleString()} 行`,
      description: `即将删除第 ${r0 + 1} ~ ${r1 + 1} 行并重建连续行号，此重操作不可撤销，是否继续？`,
      onConfirm: doDelete,
    });
  };

  const handleTitlebarMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, input, select, textarea, a, label, [data-no-drag='true']")) {
      return;
    }
    e.preventDefault();
    if (e.detail === 2) {
      void getCurrentWindow().toggleMaximize();
    } else {
      void getCurrentWindow().startDragging();
    }
  };

  const iconGhostBtn =
    "inline-flex items-center justify-center w-7 h-7 rounded-[4px] transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed hover:bg-[var(--md-surface-container-highest)] active:scale-[0.96] shrink-0";

  const segmentBtn =
    "inline-flex items-center gap-1 px-2 h-6 rounded-[3px] text-[12px] font-medium transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed hover:bg-[var(--md-surface-container-highest)] active:scale-[0.97] shrink-0";

  return (
    <header
      onMouseDown={handleTitlebarMouseDown}
      className="h-10 pl-2.5 pr-0 flex items-center justify-between gap-2 border-b shrink-0 select-none"
      style={{
        backgroundColor: "var(--md-surface-container-low)",
        borderColor: "var(--grid-header-line)",
      }}
    >
      {/* 左区：侧栏开关 -> 品牌标 -> 打开/重载 -> 高频数据加工分段组 -> 编辑与撤销 */}
      <div className="flex items-center gap-1 min-w-0 overflow-x-auto no-scrollbar">
        {sheets.length > 0 && (
          <Tooltip label={sidebarOpen ? "收起大纲栏 (Ctrl+B)" : "展开大纲栏 (Ctrl+B)"}>
            <button
              type="button"
              onClick={toggleSidebar}
              className={iconGhostBtn}
              style={
                sidebarOpen
                  ? {
                      color: "var(--md-on-surface)",
                      backgroundColor: "var(--md-surface-container-high)",
                    }
                  : { color: "var(--md-on-surface-variant)" }
              }
            >
              <PanelLeft className="w-3.5 h-3.5" />
            </button>
          </Tooltip>
        )}

        <Tooltip label="关于 Grid21">
          <button
            type="button"
            onClick={() => setActiveModal("about")}
            className="flex items-center px-2 py-1 mr-0.5 rounded-[4px] hover:bg-[var(--md-surface-container-highest)] active:scale-[0.98] transition-all cursor-pointer shrink-0"
          >
            <span
              className="font-semibold tracking-tight text-[13.5px]"
              style={{ color: "var(--md-on-surface)" }}
            >
              Grid21
            </span>
          </button>
        </Tooltip>

        {activeSheet && (
          <>
            <span
              className="text-xs opacity-30 shrink-0"
              style={{ color: "var(--md-on-surface)" }}
            >
              /
            </span>
            <span
              className="max-w-36 truncate text-[12.5px] font-medium px-1 shrink-0"
              style={{ color: "var(--md-on-surface-variant)" }}
              title={activeSheet.alias}
            >
              {activeSheet.alias}
            </span>
          </>
        )}

        <div
          className="w-px h-4 mx-1 opacity-75 shrink-0"
          style={{ backgroundColor: "var(--md-outline-variant)" }}
        />

        <Tooltip label="打开本地文件">
          <button
            type="button"
            onClick={() => void openLocalFilesDialog(activeSheetId)}
            className="g21-btn-primary inline-flex items-center gap-1.5 px-2.5 h-7 rounded-[4px] text-[12px] font-medium cursor-pointer shrink-0"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>打开</span>
          </button>
        </Tooltip>

        {activeSheet?.importSpec && (
          <Tooltip label="调整编码/分隔符重新加载">
            <button
              type="button"
              onClick={() => setActiveModal("reload")}
              className={iconGhostBtn}
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </Tooltip>
        )}

        {activeSheet && (
          <>
            <div
              className="w-px h-4 mx-1 opacity-75 shrink-0"
              style={{ backgroundColor: "var(--md-outline-variant)" }}
            />

            <div
              className="inline-flex items-center p-[2px] rounded-[5px] border shrink-0"
              style={{
                backgroundColor: "var(--md-surface-container)",
                borderColor: "var(--md-outline-variant)",
              }}
            >
              <Tooltip label="多表关联 (VLOOKUP / JOIN)">
                <button
                  type="button"
                  onClick={() => guardHeavyModalAction(activeSheet, "vlookup")}
                  disabled={sheets.length < 1}
                  className={segmentBtn}
                >
                  <GitMerge className="w-3.5 h-3.5" />
                  <span>关联</span>
                </button>
              </Tooltip>

              <span
                className="w-px h-3.5 mx-0.5 opacity-60"
                style={{ backgroundColor: "var(--md-outline-variant)" }}
              />

              <Tooltip label="多表纵向合并 (UNION ALL)">
                <button
                  type="button"
                  onClick={() => setActiveModal("merge")}
                  disabled={sheets.length < 2}
                  className={segmentBtn}
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>合并</span>
                </button>
              </Tooltip>

              <span
                className="w-px h-3.5 mx-0.5 opacity-60"
                style={{ backgroundColor: "var(--md-outline-variant)" }}
              />

              <Tooltip label="按列批量去重">
                <button
                  type="button"
                  onClick={() => guardHeavyModalAction(activeSheet, "dedup")}
                  className={segmentBtn}
                >
                  <CopyMinus className="w-3.5 h-3.5" />
                  <span>去重</span>
                </button>
              </Tooltip>
            </div>

            <div
              className="w-px h-4 mx-1 opacity-75 shrink-0"
              style={{ backgroundColor: "var(--md-outline-variant)" }}
            />

            <div className="flex items-center gap-0.5 shrink-0">
              <Tooltip label="查找与替换 (Ctrl+F)">
                <button
                  type="button"
                  onClick={() => setActiveModal("findReplace")}
                  className={iconGhostBtn}
                >
                  <Search className="w-3.5 h-3.5" />
                </button>
              </Tooltip>

              <Tooltip label="删除选中行">
                <button
                  type="button"
                  onClick={handleDeleteSelectedRows}
                  disabled={activeSheet.visibleRows === 0}
                  className={`${iconGhostBtn} hover:text-[var(--md-error)]`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </Tooltip>
            </div>

            <div
              className="w-px h-4 mx-1 opacity-75 shrink-0"
              style={{ backgroundColor: "var(--md-outline-variant)" }}
            />

            <div className="flex items-center gap-0.5 shrink-0">
              <Tooltip label="撤销 (Ctrl+Z)">
                <button
                  type="button"
                  onClick={() => void handleUndo()}
                  disabled={!activeSheet.canUndo}
                  className={iconGhostBtn}
                >
                  <Undo2 className="w-3.5 h-3.5" />
                </button>
              </Tooltip>

              <Tooltip label="重做 (Ctrl+Y)">
                <button
                  type="button"
                  onClick={() => void handleRedo()}
                  disabled={!activeSheet.canRedo}
                  className={iconGhostBtn}
                >
                  <Redo2 className="w-3.5 h-3.5" />
                </button>
              </Tooltip>
            </div>

            {activeSheet.hasActiveView && (
              <>
                <div
                  className="w-px h-4 mx-1 opacity-75 shrink-0"
                  style={{ backgroundColor: "var(--md-outline-variant)" }}
                />
                <Tooltip label="提取筛选结果为新表">
                  <button
                    type="button"
                    onClick={() => void extractActiveViewAction(activeSheet.sheetId)}
                    className="inline-flex items-center gap-1 px-2 h-6 rounded-[4px] border text-[12px] font-medium cursor-pointer shrink-0 transition-colors hover:brightness-95"
                    style={{
                      backgroundColor: "var(--md-primary-container)",
                      borderColor: "color-mix(in srgb, var(--md-primary) 35%, transparent)",
                      color: "var(--md-on-primary-container)",
                    }}
                  >
                    <FileOutput className="w-3.5 h-3.5" />
                    <span>提取</span>
                  </button>
                </Tooltip>
                <Tooltip label="清除当前排序与筛选">
                  <button
                    type="button"
                    onClick={() => void clearActiveViewAction(activeSheet.sheetId)}
                    className="inline-flex items-center gap-1 px-2 h-6 rounded-[4px] border text-[12px] font-medium cursor-pointer shrink-0 transition-colors hover:brightness-95"
                    style={{
                      backgroundColor: "var(--md-error-container)",
                      borderColor: "color-mix(in srgb, var(--md-error) 32%, transparent)",
                      color: "var(--md-on-error-container)",
                    }}
                  >
                    <FilterX className="w-3.5 h-3.5" />
                    <span>清除</span>
                  </button>
                </Tooltip>
              </>
            )}
          </>
        )}
      </div>

      {/* 中间拖拽留白区 */}
      <div className="flex-1 h-full min-w-6" />

      {/* 右区：SQL + 导出 -> 视图/主题 -> Win11 三键 */}
      <div className="flex items-center h-full shrink-0">
        <div className="flex items-center gap-1.5 pr-1.5">
          <Tooltip label={sqlDrawerOpen ? "收起 SQL 工作台" : "打开 SQL 工作台"}>
            <button
              type="button"
              onClick={() => setSqlDrawerOpen(!sqlDrawerOpen)}
              disabled={!activeSheet}
              className="inline-flex items-center gap-1.5 px-2.5 h-7 rounded-[4px] border text-[12px] font-medium transition-all cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed active:scale-[0.97] shrink-0"
              style={
                activeSheet && sqlDrawerOpen
                  ? {
                      backgroundColor: "var(--md-primary-container)",
                      borderColor: "color-mix(in srgb, var(--md-primary) 42%, transparent)",
                      color: "var(--md-on-primary-container)",
                    }
                  : {
                      backgroundColor: "var(--md-surface-container-lowest)",
                      borderColor: "var(--md-outline-variant)",
                      color: "var(--md-on-surface)",
                    }
              }
            >
              <Terminal className="w-3.5 h-3.5" />
              <span>SQL</span>
            </button>
          </Tooltip>

          <Tooltip label="导出当前表 (CSV / XLSX / Parquet)">
            <button
              type="button"
              onClick={() => setActiveModal("export")}
              disabled={!activeSheet}
              className="g21-btn-secondary inline-flex items-center gap-1.5 px-2.5 h-7 rounded-[4px] text-[12px] font-medium cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>导出</span>
            </button>
          </Tooltip>

          <div
            className="w-px h-4 mx-0.5 opacity-75 shrink-0"
            style={{ backgroundColor: "var(--md-outline-variant)" }}
          />

          <ViewOptionsPopover buttonClassName={iconGhostBtn} />

          <Tooltip
            label={resolvedTheme === "dark" ? "切换至象牙纸白浅色模式" : "切换至暖炭深色模式"}
          >
            <button
              type="button"
              onClick={() => setThemeMode(resolvedTheme === "dark" ? "light" : "dark")}
              className={iconGhostBtn}
            >
              {resolvedTheme === "dark" ? (
                <Moon className="w-3.5 h-3.5" />
              ) : (
                <Sun className="w-3.5 h-3.5" />
              )}
            </button>
          </Tooltip>
        </div>

        <div
          className="w-px h-4 opacity-50"
          style={{ backgroundColor: "var(--md-outline-variant)" }}
        />

        <WindowControls />
      </div>
    </header>
  );
};
