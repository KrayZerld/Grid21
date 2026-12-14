import React from "react";
import {
  CopyMinus,
  Download,
  FileOutput,
  FilterX,
  FolderOpen,
  GitMerge,
  Layers,
  PanelRight,
  Plus,
  Redo2,
  RefreshCw,
  Search,
  Settings,
  Terminal,
  Trash2,
  Undo2,
} from "lucide-react";
import { api } from "../../api/tauri";
import {
  BrandLockup,
  ThemeToggleButton,
  WindowControls,
  useNativeTrafficLights,
  useWindowDrag,
} from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError } from "../../types/grid";
import {
  clearActiveViewAction,
  createBlankSheetAction,
  extractActiveViewAction,
  guardHeavyModalAction,
  openLocalFilesDialog,
  requestDeleteSelectedRows,
} from "./workspaceActions";

export const TopToolbar: React.FC = () => {
  const sheets = useWorkspaceStore((s) => s.sheets);
  const activeSheetId = useWorkspaceStore((s) => s.activeSheetId);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const sidebarOpen = useWorkspaceStore((s) => s.sidebarOpen);
  const setSidebarOpen = useWorkspaceStore((s) => s.setSidebarOpen);
  const toggleSidebar = useWorkspaceStore((s) => s.toggleSidebar);
  const settingsOpen = useWorkspaceStore((s) => s.settingsOpen);
  const setSettingsOpen = useWorkspaceStore((s) => s.setSettingsOpen);
  const toggleSettings = useWorkspaceStore((s) => s.toggleSettings);
  const sqlDrawerOpen = useWorkspaceStore((s) => s.sqlDrawerOpen);
  const setSqlDrawerOpen = useWorkspaceStore((s) => s.setSqlDrawerOpen);
  const themeMode = useWorkspaceStore((s) => s.themeMode);
  const resolvedTheme = useWorkspaceStore((s) => s.resolvedTheme);
  const setThemeMode = useWorkspaceStore((s) => s.setThemeMode);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const hasNativeTrafficLights = useNativeTrafficLights();
  const handleTitlebarMouseDown = useWindowDrag();

  const activeSheet = sheets.find((s) => s.sheetId === activeSheetId) ?? null;
  const canReload = Boolean(activeSheet?.importSpec);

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

  const iconGhostBtn =
    "inline-flex items-center justify-center w-7 h-7 rounded-[3px] transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed hover:bg-[var(--swiss-active)] active:scale-[0.96] shrink-0";

  const actionGhostBtn =
    "inline-flex items-center gap-1.5 px-2 h-7 rounded-[3px] text-[12px] font-medium transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed hover:bg-[var(--swiss-active)] active:scale-[0.97] shrink-0";

  return (
    <header
      onMouseDown={handleTitlebarMouseDown}
      className={`h-10 ${hasNativeTrafficLights ? "pl-[76px]" : "pl-2.5"} pr-0 flex items-center justify-between gap-2 border-b shrink-0 select-none`}
      style={{
        backgroundColor: "var(--swiss-surface)",
        borderColor: "var(--grid-header-line)",
      }}
    >
      {/* 左区：品牌标 -> 打开/重载/新建 -> 关联/合并/去重/SQL/导出 -> 编辑与撤销 */}
      <div className="flex items-center gap-1 min-w-0 overflow-x-auto no-scrollbar">
        <BrandLockup
          onClick={() => setActiveModal("about")}
          className="h-7 px-2 mr-0.5 rounded-[3px] shrink-0"
        />

        <div
          className="w-px h-4 mx-1 opacity-75 shrink-0"
          style={{ backgroundColor: "var(--swiss-rule)" }}
        />

        <button
          type="button"
          onClick={() => void openLocalFilesDialog(activeSheetId)}
          disabled={settingsOpen}
          data-tooltip="打开本地文件"
          data-tooltip-side="bottom"
          className="swiss-btn-primary inline-flex items-center gap-1.5 px-2.5 h-7 rounded-[3px] text-[12px] font-medium cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed shrink-0"
        >
          <FolderOpen className="w-3.5 h-3.5" />
          <span>打开</span>
        </button>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => setActiveModal("reload")}
            disabled={settingsOpen || !canReload}
            data-tooltip="调整编码/分隔符重新加载"
            data-tooltip-side="bottom"
            className={iconGhostBtn}
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => void createBlankSheetAction()}
            disabled={settingsOpen}
            data-tooltip="新建空白表"
            data-tooltip-side="bottom"
            className={iconGhostBtn}
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        {activeSheet && (
          <>
            <div
              className="w-px h-4 mx-1 opacity-75 shrink-0"
              style={{ backgroundColor: "var(--swiss-rule)" }}
            />

            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={() => guardHeavyModalAction(activeSheet, "vlookup")}
                disabled={settingsOpen || sheets.length < 1}
                data-tooltip="多表关联 (VLOOKUP / JOIN)"
                data-tooltip-side="bottom"
                className={actionGhostBtn}
              >
                <GitMerge className="w-3.5 h-3.5" />
                <span>关联</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveModal("merge")}
                disabled={settingsOpen || sheets.length < 2}
                data-tooltip="多表纵向合并 (UNION ALL)"
                data-tooltip-side="bottom"
                className={actionGhostBtn}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>合并</span>
              </button>

              <button
                type="button"
                onClick={() => guardHeavyModalAction(activeSheet, "dedup")}
                disabled={settingsOpen}
                data-tooltip="按列批量去重"
                data-tooltip-side="bottom"
                className={actionGhostBtn}
              >
                <CopyMinus className="w-3.5 h-3.5" />
                <span>去重</span>
              </button>

              <button
                type="button"
                onClick={() => setSqlDrawerOpen(!sqlDrawerOpen)}
                disabled={settingsOpen}
                data-tooltip={sqlDrawerOpen ? "收起 SQL 工作台" : "打开 SQL 工作台"}
                data-tooltip-side="bottom"
                className={actionGhostBtn}
                style={
                  sqlDrawerOpen
                    ? {
                        backgroundColor: "var(--swiss-accent-soft)",
                        color: "var(--grid-accent-ink)",
                      }
                    : undefined
                }
              >
                <Terminal className="w-3.5 h-3.5" />
                <span>SQL</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveModal("export")}
                disabled={settingsOpen}
                data-tooltip="导出当前表 (CSV / XLSX / Parquet)"
                data-tooltip-side="bottom"
                className={actionGhostBtn}
              >
                <Download className="w-3.5 h-3.5" />
                <span>导出</span>
              </button>
            </div>

            <div
              className="w-px h-4 mx-1 opacity-75 shrink-0"
              style={{ backgroundColor: "var(--swiss-rule)" }}
            />

            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={() => setActiveModal("findReplace")}
                disabled={settingsOpen}
                data-tooltip="查找与替换"
                data-tooltip-kbd="Ctrl+F"
                data-tooltip-side="bottom"
                className={iconGhostBtn}
              >
                <Search className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                onClick={() => requestDeleteSelectedRows(activeSheet)}
                disabled={settingsOpen || activeSheet.visibleRows === 0}
                data-tooltip="删除选中行"
                data-tooltip-side="bottom"
                className={`${iconGhostBtn} hover:text-[var(--swiss-danger)]`}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>

            <div
              className="w-px h-4 mx-1 opacity-75 shrink-0"
              style={{ backgroundColor: "var(--swiss-rule)" }}
            />

            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={() => void handleUndo()}
                disabled={settingsOpen || !activeSheet.canUndo}
                data-tooltip="撤销"
                data-tooltip-kbd="Ctrl+Z"
                data-tooltip-side="bottom"
                className={iconGhostBtn}
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                onClick={() => void handleRedo()}
                disabled={settingsOpen || !activeSheet.canRedo}
                data-tooltip="重做"
                data-tooltip-kbd="Ctrl+Y"
                data-tooltip-side="bottom"
                className={iconGhostBtn}
              >
                <Redo2 className="w-3.5 h-3.5" />
              </button>
            </div>

            {activeSheet.hasActiveView && (
              <>
                <div
                  className="w-px h-4 mx-1 opacity-75 shrink-0"
                  style={{ backgroundColor: "var(--swiss-rule)" }}
                />
                <button
                  type="button"
                  onClick={() => void extractActiveViewAction(activeSheet.sheetId)}
                  disabled={settingsOpen}
                  data-tooltip="提取筛选结果为新表"
                  data-tooltip-side="bottom"
                  className="inline-flex items-center gap-1 px-2 h-6 rounded-[3px] border text-[12px] font-medium cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed shrink-0 transition-colors hover:brightness-95"
                  style={{
                    backgroundColor: "var(--swiss-accent-soft)",
                    borderColor: "color-mix(in srgb, var(--swiss-accent) 35%, transparent)",
                    color: "var(--grid-accent-ink)",
                  }}
                >
                  <FileOutput className="w-3.5 h-3.5" />
                  <span>提取</span>
                </button>
                <button
                  type="button"
                  onClick={() => void clearActiveViewAction(activeSheet.sheetId)}
                  disabled={settingsOpen}
                  data-tooltip="清除当前排序与筛选"
                  data-tooltip-side="bottom"
                  className="inline-flex items-center gap-1 px-2 h-6 rounded-[3px] border text-[12px] font-medium cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed shrink-0 transition-colors hover:brightness-95"
                  style={{
                    backgroundColor: "var(--swiss-danger-soft)",
                    borderColor: "color-mix(in srgb, var(--swiss-danger) 32%, transparent)",
                    color: "var(--swiss-danger-ink)",
                  }}
                >
                  <FilterX className="w-3.5 h-3.5" />
                  <span>清除</span>
                </button>
              </>
            )}
          </>
        )}
      </div>

      {/* 中间拖拽留白区 */}
      <div className="flex-1 h-full min-w-6" />

      {/* 右区：右侧栏抽屉 -> 主题 -> 设置 -> Win11 三键 */}
      <div className="flex items-center h-full shrink-0">
        <div className="flex items-center gap-1 pr-1.5">
          {sheets.length > 0 && (
            <button
              type="button"
              onClick={() => {
                if (settingsOpen) {
                  setSettingsOpen(false);
                  setSidebarOpen(true);
                } else {
                  toggleSidebar();
                }
              }}
              data-tooltip={sidebarOpen && !settingsOpen ? "收起右侧大纲栏" : "展开右侧大纲栏"}
              data-tooltip-kbd="Ctrl+B"
              data-tooltip-side="bottom"
              className={iconGhostBtn}
              style={
                sidebarOpen && !settingsOpen
                  ? {
                      color: "var(--swiss-ink)",
                      backgroundColor: "var(--swiss-hover)",
                    }
                  : { color: "var(--swiss-ink-secondary)" }
              }
            >
              <PanelRight className="w-3.5 h-3.5" />
            </button>
          )}

          <ThemeToggleButton
            mode={themeMode}
            resolved={resolvedTheme}
            onChange={setThemeMode}
            className="w-7 h-7 rounded-[3px]"
          />

          <button
            type="button"
            onClick={toggleSettings}
            aria-label="设置"
            aria-pressed={settingsOpen}
            data-tooltip={settingsOpen ? "返回工作区" : "设置"}
            data-tooltip-side="bottom"
            className={iconGhostBtn}
            style={
              settingsOpen
                ? {
                    backgroundColor: "var(--swiss-accent-soft)",
                    color: "var(--swiss-accent)",
                  }
                : { color: "var(--swiss-ink-secondary)" }
            }
          >
            <Settings className="w-3.5 h-3.5" />
          </button>
        </div>

        <WindowControls closeTooltip="关闭" />
      </div>
    </header>
  );
};
