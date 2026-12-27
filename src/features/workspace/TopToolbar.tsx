import React from "react";
import {
  CopyMinus,
  Download,
  FileOutput,
  FilterX,
  FolderOpen,
  GitCompareArrows,
  GitMerge,
  Layers,
  PanelRight,
  Plus,
  Redo2,
  RefreshCw,
  Search,
  Settings,
  Sigma,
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
  const toggleSidebar = useWorkspaceStore((s) => s.toggleSidebar);
  const settingsOpen = useWorkspaceStore((s) => s.settingsOpen);
  const toggleSettings = useWorkspaceStore((s) => s.toggleSettings);
  const aboutOpen = useWorkspaceStore((s) => s.aboutOpen);
  const toggleAbout = useWorkspaceStore((s) => s.toggleAbout);
  const subpageOpen = settingsOpen || aboutOpen;
  const sqlDrawerOpen = useWorkspaceStore((s) => s.sqlDrawerOpen);
  const setSqlDrawerOpen = useWorkspaceStore((s) => s.setSqlDrawerOpen);
  const themeMode = useWorkspaceStore((s) => s.themeMode);
  const resolvedTheme = useWorkspaceStore((s) => s.resolvedTheme);
  const setThemeMode = useWorkspaceStore((s) => s.setThemeMode);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const hasNativeTrafficLights = useNativeTrafficLights();
  const handleTitlebarMouseDown = useWindowDrag();

  const activeSheet = sheets.find((s) => s.sheetId === activeSheetId) ?? null;
  const ready = useWorkspaceStore((s) => activeSheetId !== null && s.committedViewportSheetId === activeSheetId);
  const hasRevision = useWorkspaceStore((s) => s.viewportRevision !== null);
  const canReload = Boolean(activeSheet?.importSpec);

  const handleUndo = async () => {
    if (!activeSheet || !ready) return;
    try {
      const updated = await api.undo(activeSheet.sheetId);
      upsertSheet(updated);
      if (updated.hasActiveView) useWorkspaceStore.getState().markViewStale(updated.sheetId);
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  const handleRedo = async () => {
    if (!activeSheet || !ready) return;
    try {
      const updated = await api.redo(activeSheet.sheetId);
      upsertSheet(updated);
      if (updated.hasActiveView) useWorkspaceStore.getState().markViewStale(updated.sheetId);
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  const groupDivider =
    "flex items-center h-full border-r border-[var(--swiss-rule)] shrink-0";

  const iconCellBtn =
    "h-full w-9 inline-flex items-center justify-center text-[var(--swiss-ink-secondary)] hover:bg-[var(--swiss-hover)] hover:text-[var(--swiss-ink)] transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-[var(--swiss-ink-secondary)] shrink-0";

  const actionCellBtn =
    "h-full px-2.5 inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--swiss-ink)] hover:bg-[var(--swiss-hover)] transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:bg-transparent shrink-0";

  const softAccentCellBtn =
    "h-full px-2.5 inline-flex items-center gap-1.5 text-[12px] font-medium bg-[var(--swiss-accent-soft)] text-[var(--grid-accent-ink)] hover:bg-[color-mix(in_srgb,var(--swiss-accent)_16%,transparent)] transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed shrink-0";

  const softDangerCellBtn =
    "h-full px-2.5 inline-flex items-center gap-1.5 text-[12px] font-medium bg-[var(--swiss-danger-soft)] text-[var(--swiss-danger-ink)] hover:bg-[color-mix(in_srgb,var(--swiss-danger)_20%,transparent)] transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed shrink-0";

  const rightToggleBase =
    "swiss-toggle-btn rounded-none h-full w-9 border-l border-[var(--swiss-rule)] flex items-center justify-center cursor-pointer shrink-0";

  return (
    <header
      onMouseDown={handleTitlebarMouseDown}
      className="shrink-0 h-9 border-b border-[var(--swiss-rule)] bg-[var(--swiss-surface)] flex items-center justify-between select-none"
    >
      {/* 左区：统一 NAME / XX 满高锁标 + 按功能组贯通分隔的满高业务工具栏（设置页自动隐藏） */}
      <div
        className="flex items-center h-full min-w-0"
        style={{ paddingLeft: hasNativeTrafficLights ? "70px" : "0px" }}
      >
        <BrandLockup
          onClick={toggleAbout}
          active={aboutOpen}
          ariaLabel="关于 Grid21"
          tooltip={aboutOpen ? "返回工作区" : "关于 Grid21"}
          className="border-r border-[var(--swiss-rule)] shrink-0"
        />

        {!subpageOpen && (
          <div className="flex items-center h-full min-w-0 overflow-x-auto no-scrollbar">
            {/* 文件组：打开 / 重载 / 新建 */}
            <div className={groupDivider}>
              <button
                type="button"
                onClick={() => void openLocalFilesDialog(activeSheetId)}
                data-tooltip="打开本地文件"
                data-tooltip-side="bottom"
                className={`${softAccentCellBtn} px-3`}
              >
                <FolderOpen className="w-3.5 h-3.5 stroke-[1.75]" />
                <span>打开</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveModal("reload")}
                disabled={!ready || !canReload}
                aria-label="重新加载"
                data-tooltip="调整编码/分隔符重新加载"
                data-tooltip-side="bottom"
                className={iconCellBtn}
              >
                <RefreshCw className="w-3.5 h-3.5 stroke-[1.75]" />
              </button>

              <button
                type="button"
                onClick={() => void createBlankSheetAction()}
                aria-label="新建空白表"
                data-tooltip="新建空白表"
                data-tooltip-side="bottom"
                className={iconCellBtn}
              >
                <Plus className="w-3.5 h-3.5 stroke-[1.75]" />
              </button>
            </div>

            {activeSheet && (
              <>
                {/* 数据操作组：关联 / 合并 / 去重 / SQL / 导出 */}
                <div className={groupDivider}>
                  <button
                    type="button"
                    onClick={() => guardHeavyModalAction(activeSheet, "vlookup")}
                    disabled={!ready || sheets.length < 1}
                    data-tooltip="多表关联 (VLOOKUP / JOIN)"
                    data-tooltip-side="bottom"
                    className={actionCellBtn}
                  >
                    <GitMerge className="w-3.5 h-3.5 stroke-[1.75]" />
                    <span>关联</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveModal("merge")}
                    disabled={!ready || sheets.length < 2}
                    data-tooltip="多表纵向合并 (UNION ALL)"
                    data-tooltip-side="bottom"
                    className={actionCellBtn}
                  >
                    <Layers className="w-3.5 h-3.5 stroke-[1.75]" />
                    <span>合并</span>
                  </button>

                  <button
                    type="button"
                    disabled={!ready}
                    onClick={() => guardHeavyModalAction(activeSheet, "dedup")}
                    data-tooltip="按列批量去重"
                    data-tooltip-side="bottom"
                    className={actionCellBtn}
                  >
                    <CopyMinus className="w-3.5 h-3.5 stroke-[1.75]" />
                    <span>去重</span>
                  </button>

                  <button
                    type="button"
                    disabled={!ready}
                    onClick={() => setActiveModal("groupBy", activeSheet.sheetId)}
                    data-tooltip="无代码分组汇总 (GROUP BY)"
                    data-tooltip-side="bottom"
                    className={actionCellBtn}
                  >
                    <Sigma className="w-3.5 h-3.5 stroke-[1.75]" />
                    <span>汇总</span>
                  </button>

                  <button
                    type="button"
                    disabled={!ready || sheets.length < 2}
                    onClick={() => setActiveModal("sheetDiff")}
                    data-tooltip="双表主键对账 / 差异对比 (Sheet Diff)"
                    data-tooltip-side="bottom"
                    className={actionCellBtn}
                  >
                    <GitCompareArrows className="w-3.5 h-3.5 stroke-[1.75]" />
                    <span>对账</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSqlDrawerOpen(!sqlDrawerOpen)}
                    aria-pressed={sqlDrawerOpen}
                    data-tooltip={sqlDrawerOpen ? "收起 SQL 工作台" : "打开 SQL 工作台"}
                    data-tooltip-side="bottom"
                    className="swiss-toggle-btn rounded-none h-full px-2.5 inline-flex items-center gap-1.5 text-[12px] font-medium cursor-pointer shrink-0"
                  >
                    <Terminal className="w-3.5 h-3.5 stroke-[1.75]" />
                    <span>SQL</span>
                  </button>

                  <button
                    type="button"
                    disabled={!ready}
                    onClick={() => setActiveModal("export")}
                    data-tooltip="导出当前表 (CSV / XLSX / Parquet)"
                    data-tooltip-side="bottom"
                    className={actionCellBtn}
                  >
                    <Download className="w-3.5 h-3.5 stroke-[1.75]" />
                    <span>导出</span>
                  </button>
                </div>

                {/* 编辑组：查找替换 / 删除选中行 */}
                <div className={groupDivider}>
                  <button
                    type="button"
                    disabled={!ready}
                    onClick={() => setActiveModal("findReplace")}
                    aria-label="查找与替换"
                    data-tooltip="查找与替换"
                    data-tooltip-kbd="Ctrl+F"
                    data-tooltip-side="bottom"
                    className={iconCellBtn}
                  >
                    <Search className="w-3.5 h-3.5 stroke-[1.75]" />
                  </button>

                  <button
                    type="button"
                    onClick={() => requestDeleteSelectedRows(activeSheet)}
                    disabled={!ready || !hasRevision || activeSheet.visibleRows === 0}
                    aria-label="删除选中行"
                    data-tooltip="删除选中行"
                    data-tooltip-side="bottom"
                    className={`${iconCellBtn} hover:text-[var(--swiss-danger)] disabled:hover:text-[var(--swiss-ink-secondary)]`}
                  >
                    <Trash2 className="w-3.5 h-3.5 stroke-[1.75]" />
                  </button>
                </div>

                {/* 历史组：撤销 / 重做 */}
                <div className={groupDivider}>
                  <button
                    type="button"
                    onClick={() => void handleUndo()}
                    disabled={!ready || !activeSheet.canUndo}
                    aria-label="撤销"
                    data-tooltip="撤销"
                    data-tooltip-kbd="Ctrl+Z"
                    data-tooltip-side="bottom"
                    className={iconCellBtn}
                  >
                    <Undo2 className="w-3.5 h-3.5 stroke-[1.75]" />
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleRedo()}
                    disabled={!ready || !activeSheet.canRedo}
                    aria-label="重做"
                    data-tooltip="重做"
                    data-tooltip-kbd="Ctrl+Y"
                    data-tooltip-side="bottom"
                    className={iconCellBtn}
                  >
                    <Redo2 className="w-3.5 h-3.5 stroke-[1.75]" />
                  </button>
                </div>

                {/* 筛选态动态组：提取 / 清除 */}
                {activeSheet.hasActiveView && (
                  <div className={groupDivider}>
                    <button
                      type="button"
                      disabled={!ready}
                      onClick={() => void extractActiveViewAction(activeSheet.sheetId)}
                      data-tooltip="提取筛选结果为新表"
                      data-tooltip-side="bottom"
                      className={softAccentCellBtn}
                    >
                      <FileOutput className="w-3.5 h-3.5 stroke-[1.75]" />
                      <span>提取</span>
                    </button>

                    <button
                      type="button"
                      disabled={!ready}
                      onClick={() => void clearActiveViewAction(activeSheet.sheetId)}
                      data-tooltip="清除当前排序与筛选"
                      data-tooltip-side="bottom"
                      className={softDangerCellBtn}
                    >
                      <FilterX className="w-3.5 h-3.5 stroke-[1.75]" />
                      <span>清除</span>
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* 中间拖拽留白区 */}
      <div className="flex-1 h-full min-w-[24px]" />

      {/* 右区：大纲栏（非独立子页） -> 三态主题 -> 设置 -> 满高贴边窗口三键 */}
      <div className="flex items-center h-full shrink-0">
        {!subpageOpen && sheets.length > 0 && (
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label="右侧大纲栏"
            aria-pressed={sidebarOpen}
            data-tooltip={sidebarOpen ? "收起右侧大纲栏" : "展开右侧大纲栏"}
            data-tooltip-kbd="Ctrl+B"
            data-tooltip-side="bottom"
            className={rightToggleBase}
          >
            <PanelRight className="w-3.5 h-3.5 stroke-[1.75]" />
          </button>
        )}

        <ThemeToggleButton
          mode={themeMode}
          resolved={resolvedTheme}
          onChange={setThemeMode}
        />

        <button
          type="button"
          onClick={toggleSettings}
          aria-label="设置"
          aria-pressed={settingsOpen}
          data-tooltip={settingsOpen ? "返回工作区" : "设置"}
          data-tooltip-side="bottom"
          className={rightToggleBase}
        >
          <Settings className="w-3.5 h-3.5 stroke-[1.75]" />
        </button>

        <WindowControls closeTooltip="关闭" />
      </div>
    </header>
  );
};
