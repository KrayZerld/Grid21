import React, { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ArrowUpRight, FolderOpen, Plus } from "lucide-react";
import { api } from "./api/tauri";
import { APP_META } from "./app.meta";
import {
  ColophonModal,
  CommandPalette,
  ModalShell,
  ToastViewport,
  TooltipLayer,
  getOverlayCount,
  isTauriRuntime,
  useThemeSync,
} from "./shell";
import { pasteClipboard } from "./features/grid/cellEditing";
import { CanvasGrid } from "./features/grid/CanvasGrid";
import { BottomBar } from "./features/workspace/BottomBar";
import { FormulaPreviewBar } from "./features/workspace/FormulaPreviewBar";
import { SettingsPage } from "./features/workspace/SettingsPage";
import { TopToolbar } from "./features/workspace/TopToolbar";
import { useCommandItems } from "./features/workspace/useCommandItems";
import { WorkspaceSidebar } from "./features/workspace/WorkspaceSidebar";
import { ConfirmHeavyOpModal } from "./features/modals/ConfirmHeavyOpModal";
import { DedupModal } from "./features/modals/DedupModal";
import { ExportModal } from "./features/modals/ExportModal";
import { FindReplaceModal } from "./features/modals/FindReplaceModal";
import { MergeSheetsModal } from "./features/modals/MergeSheetsModal";
import { ReloadImportModal } from "./features/modals/ReloadImportModal";
import { VlookupModal } from "./features/modals/VlookupModal";
import { SqlConsoleDrawer } from "./features/sql/SqlConsoleDrawer";
import { useWorkspaceStore } from "./store/useWorkspaceStore";
import { formatError, type ProgressPayload } from "./types/grid";
import { importFilesWithFeedback } from "./features/workspace/importFiles";
import { createBlankSheetAction, openLocalFilesDialog } from "./features/workspace/workspaceActions";

const ProgressBanner: React.FC = () => {
  const progress = useWorkspaceStore((s) => s.progress);
  if (!progress) return null;
  const pct =
    progress.percent !== null ? Math.max(0, Math.min(100, progress.percent)) : 60;
  return (
    <div className="swiss-popover absolute bottom-3 left-1/2 -translate-x-1/2 z-40 w-96 rounded-[5px] px-3.5 py-2.5 space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium truncate">{progress.detail}</span>
        {progress.percent !== null && (
          <span className="font-mono tabular-nums text-[11px] opacity-75">
            {pct.toFixed(0)}%
          </span>
        )}
      </div>
      <div
        className="h-1 w-full rounded-[2px] overflow-hidden"
        style={{ backgroundColor: "var(--swiss-active)" }}
      >
        <div
          className="h-full transition-all duration-200"
          style={{
            width: `${pct}%`,
            backgroundColor: "var(--swiss-accent)",
          }}
        />
      </div>
    </div>
  );
};

export const App: React.FC = () => {
  const activeSheet = useWorkspaceStore(
    (s) => s.sheets.find((item) => item.sheetId === s.activeSheetId) ?? null
  );
  const activeModal = useWorkspaceStore((s) => s.activeModal);
  const modalInstance = useWorkspaceStore((s) => s.modalInstance);
  const settingsOpen = useWorkspaceStore((s) => s.settingsOpen);
  const setSettingsOpen = useWorkspaceStore((s) => s.setSettingsOpen);
  const themeMode = useWorkspaceStore((s) => s.themeMode);
  const commandPaletteOpen = useWorkspaceStore((s) => s.commandPaletteOpen);
  const bootstrapConfig = useWorkspaceStore((s) => s.bootstrapConfig);
  const setSheets = useWorkspaceStore((s) => s.setSheets);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const setCommandPaletteOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);
  const toggleSidebar = useWorkspaceStore((s) => s.toggleSidebar);
  const setResolvedTheme = useWorkspaceStore((s) => s.setResolvedTheme);
  const handleProgressEvent = useWorkspaceStore((s) => s.handleProgressEvent);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const commandItems = useCommandItems();

  useThemeSync(themeMode, setResolvedTheme);

  useEffect(() => {
    void bootstrapConfig();
  }, [bootstrapConfig]);

  // 全局拦截 WebView2 原生右键菜单（仅在可编辑输入框与 SQL 编辑器内放行）
  useEffect(() => {
    const suppressContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const allowNative = Boolean(
        target &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable ||
            target.closest(".monaco-editor"))
      );
      if (!allowNative) {
        e.preventDefault();
      }
    };
    window.addEventListener("contextmenu", suppressContextMenu, true);
    return () => window.removeEventListener("contextmenu", suppressContextMenu, true);
  }, []);

  // 启动拉取工作区 Sheet 列表、监听进度事件、拖放导入与未导出关闭拦截
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;

    api
      .listSheets()
      .then((list) => {
        if (!disposed) setSheets(list);
      })
      .catch((e) => {
        if (!disposed) pushToast("error", formatError(e).message);
      });

    let unlistenProgress: (() => void) | null = null;
    let unlistenDrop: (() => void) | null = null;
    let unlistenClose: (() => void) | null = null;

    listen<ProgressPayload>("grid21://progress", (ev) => {
      if (!disposed) {
        handleProgressEvent(ev.payload);
      }
    })
      .then((fn) => {
        if (disposed) fn();
        else unlistenProgress = fn;
      })
      .catch(() => {});

    const win = getCurrentWindow();

    win
      .onDragDropEvent(async (ev) => {
        if (disposed) return;
        if (ev.payload.type === "drop" && ev.payload.paths.length > 0) {
          const state = useWorkspaceStore.getState();
          if (getOverlayCount() > 0 || state.activeModal || state.heavyOpPrompt || state.commandPaletteOpen) {
            pushToast("info", "请先关闭当前对话框，再拖入文件");
            return;
          }
          await importFilesWithFeedback(ev.payload.paths);
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlistenDrop = fn;
      })
      .catch(() => {});

    win
      .onCloseRequested(async (ev) => {
        if (disposed) return;
        let dirty = true;
        try {
          dirty = await api.hasUnsavedChanges();
        } catch {
          dirty = true;
        }
        if (dirty) {
          ev.preventDefault();
          setActiveModal("closeConfirm");
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlistenClose = fn;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlistenProgress?.();
      unlistenDrop?.();
      unlistenClose?.();
    };
  }, [setSheets, handleProgressEvent, pushToast, setActiveModal]);

  // 全局快捷键：Ctrl+K / Ctrl+B / Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y / Ctrl+C / Ctrl+V / Ctrl+F
  useEffect(() => {
    const onKeyDown = async (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      const state = useWorkspaceStore.getState();
      if (state.activeModal || state.heavyOpPrompt) return;
      const overlayCount = getOverlayCount();
      if (overlayCount > 0 && !state.commandPaletteOpen) return;
      const keyLower = e.key.toLowerCase();
      const target = e.target as HTMLElement | null;
      const inMonaco = Boolean(target?.closest(".monaco-editor"));

      // Ctrl+K 全局命令面板（除 Monaco 内部与已打开业务弹窗外任意时刻可唤起）
      if ((e.ctrlKey || e.metaKey) && keyLower === "k" && !inMonaco) {
        if (overlayCount > 1) return;
        e.preventDefault();
        setCommandPaletteOpen(!state.commandPaletteOpen);
        return;
      }

      const inInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable ||
          inMonaco);
      if (inInput || overlayCount > 0 || state.commandPaletteOpen) return;

      // 设置页下按 Esc 返回工作区，并跳过网格编辑快捷键
      if (state.settingsOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          setSettingsOpen(false);
        }
        return;
      }

      // Ctrl+B 折叠/展开右侧全局大纲栏
      if ((e.ctrlKey || e.metaKey) && keyLower === "b") {
        if (state.sheets.length > 0) {
          e.preventDefault();
          toggleSidebar();
        }
        return;
      }

      const curSheet =
        state.sheets.find((s) => s.sheetId === state.activeSheetId) ?? null;
      if (!curSheet) return;

      if ((e.ctrlKey || e.metaKey) && keyLower === "z" && !e.shiftKey) {
        e.preventDefault();
        try {
          upsertSheet(await api.undo(curSheet.sheetId));
        } catch (err) {
          pushToast("error", formatError(err).message);
        }
      } else if (
        (e.ctrlKey || e.metaKey) &&
        (keyLower === "y" || (keyLower === "z" && e.shiftKey))
      ) {
        e.preventDefault();
        try {
          upsertSheet(await api.redo(curSheet.sheetId));
        } catch (err) {
          pushToast("error", formatError(err).message);
        }
      } else if ((e.ctrlKey || e.metaKey) && keyLower === "f") {
        e.preventDefault();
        setActiveModal("findReplace");
      } else if ((e.ctrlKey || e.metaKey) && keyLower === "c") {
        const selectedDomText = window.getSelection()?.toString() ?? "";
        if (selectedDomText.length > 0) return;
        e.preventDefault();
        try {
          const tsv = await api.copySelectionTsv(
            curSheet.sheetId,
            state.selection.anchorRow,
            state.selection.focusRow,
            state.selection.anchorCol,
            state.selection.focusCol
          );
          await navigator.clipboard.writeText(tsv);
          pushToast("info", "已复制选区为 TSV（可直接粘贴到 Excel）");
        } catch (err) {
          pushToast("error", formatError(err).message);
        }
      } else if ((e.ctrlKey || e.metaKey) && keyLower === "v") {
        e.preventDefault();
        try {
          if (!(await pasteClipboard(curSheet))) return;
          pushToast("success", "已粘贴剪贴板区域");
        } catch (err) {
          pushToast("error", formatError(err).message);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [upsertSheet, setActiveModal, setCommandPaletteOpen, setSettingsOpen, toggleSidebar, pushToast]);

  const handleOpenPicker = () => void openLocalFilesDialog();
  const handleCreateBlank = () => void createBlankSheetAction();

  return (
    <div
      className="w-screen h-screen flex flex-col overflow-hidden"
      style={{ backgroundColor: "var(--swiss-bg)", color: "var(--swiss-ink)" }}
    >
      <TopToolbar />

      {/* 核心工作区：独立设置页覆盖显示，保持主编辑流与 SQL 控制台挂载不丢草稿 */}
      {settingsOpen && <SettingsPage />}
      <div
        className={
          settingsOpen
            ? "hidden"
            : "flex-1 flex min-h-0 overflow-hidden"
        }
        aria-hidden={settingsOpen}
      >
        <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
            <FormulaPreviewBar />

            <main className="relative flex-1 flex flex-col min-h-0 overflow-hidden">
              {activeSheet ? (
                <CanvasGrid sheet={activeSheet} />
              ) : (
                /* 瑞士排版极简扉页式空态欢迎页 */
                <div
                  className="flex-1 flex items-center justify-center p-10 overflow-y-auto"
                  style={{ backgroundColor: "var(--swiss-bg)" }}
                >
                  <div
                    className="w-[clamp(640px,56vw,840px)] max-w-full border rounded-[4px] overflow-hidden"
                    style={{
                      backgroundColor: "var(--swiss-bg)",
                      borderColor: "var(--swiss-rule)",
                    }}
                  >
                    {/* 扉页顶部索引栏 */}
                    <div
                      className="px-8 py-3.5 border-b flex items-center justify-between text-[11.5px] font-mono"
                      style={{
                        backgroundColor: "var(--swiss-surface)",
                        borderColor: "var(--swiss-rule)",
                        color: "var(--swiss-ink-secondary)",
                      }}
                    >
                      <div className="flex items-center gap-2.5">
                        <span
                          className="inline-block w-2 h-2 rounded-full"
                          style={{ backgroundColor: "var(--brand-signal)" }}
                        />
                        <span className="tracking-widest uppercase">
                          GRID / 21 · LOCAL DATA WORKBENCH
                        </span>
                      </div>
                      <span className="tabular-nums opacity-75">v{APP_META.version}</span>
                    </div>

                    {/* 主视觉标题区：舒展极简标题 + 操作按钮 */}
                    <div
                      className="px-12 py-12 border-b space-y-8"
                      style={{ borderColor: "var(--swiss-rule)" }}
                    >
                      <h1 className="text-[48px] font-semibold tracking-tight leading-none">
                        Grid21
                      </h1>

                      <div className="flex flex-wrap items-center gap-3">
                        <button
                          type="button"
                          onClick={handleOpenPicker}
                          className="swiss-btn-primary inline-flex items-center gap-2.5 h-11 px-5 rounded-[3px] text-[14px] font-medium cursor-pointer"
                        >
                          <FolderOpen className="w-[18px] h-[18px]" />
                          <span>打开本地文件</span>
                          <ArrowUpRight className="w-4 h-4 opacity-80" />
                        </button>
                        <button
                          type="button"
                          onClick={handleCreateBlank}
                          className="swiss-btn-secondary inline-flex items-center gap-2.5 h-11 px-5 rounded-[3px] text-[14px] font-medium cursor-pointer"
                        >
                          <Plus className="w-[18px] h-[18px]" />
                          <span>新建空白表</span>
                        </button>
                      </div>
                    </div>

                    {/* 底部单行格式横条 */}
                    <div
                      className="px-8 py-4 flex flex-wrap items-center justify-between gap-3 text-xs"
                      style={{
                        backgroundColor: "var(--swiss-surface)",
                      }}
                    >
                      <span className="swiss-mono-label shrink-0">支持格式</span>
                      <div className="flex flex-wrap items-center gap-2">
                        {["CSV", "TSV", "TXT", "XLSX", "XLS", "PARQUET"].map((ext) => (
                          <span
                            key={ext}
                            className="px-2.5 py-1 rounded-[3px] border font-mono text-[12px]"
                            style={{
                              backgroundColor: "var(--swiss-bg)",
                              borderColor: "var(--swiss-rule)",
                              color: "var(--swiss-ink)",
                            }}
                          >
                            .{ext.toLowerCase()}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              <ProgressBanner />
            </main>

            <SqlConsoleDrawer />
          </div>

        <WorkspaceSidebar />
      </div>

      <BottomBar />

      {/* 全局命令面板 */}
      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        items={commandItems}
        placeholder="搜索命令、切换表或定位列…"
      />

      {/* 业务弹窗 */}
      {activeModal === "vlookup" && <VlookupModal key={modalInstance} />}
      {activeModal === "merge" && <MergeSheetsModal key={modalInstance} />}
      {activeModal === "dedup" && <DedupModal key={modalInstance} />}
      {activeModal === "export" && <ExportModal key={modalInstance} />}
      {activeModal === "reload" && <ReloadImportModal key={modalInstance} />}
      {activeModal === "findReplace" && <FindReplaceModal key={modalInstance} />}
      <ColophonModal open={activeModal === "about"} onClose={() => setActiveModal(null)} />
      <ModalShell
        open={activeModal === "closeConfirm"}
        onClose={() => setActiveModal(null)}
        eyebrow="UNSAVED CHANGES"
        maxWidthClassName="max-w-md"
      >
        <div className="max-h-[calc(100vh-5rem)] overflow-y-auto p-5 space-y-4 text-[13px]">
          <div className="space-y-1.5">
            <h3 className="text-[15px] font-semibold">存在未导出的临时数据变更</h3>
            <p
              className="text-[13px] leading-relaxed"
              style={{ color: "var(--swiss-ink-secondary)" }}
            >
              Grid21 为纯会话式清洗工作台，退出后将自动清理临时工作库。确认放弃未导出的变更并退出吗？
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <button
              onClick={() => setActiveModal(null)}
              className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer"
            >
              返回编辑
            </button>
            <button
              onClick={() => setActiveModal("export")}
              className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer"
            >
              先去导出
            </button>
            <button
              onClick={() => void getCurrentWindow().destroy()}
              className="px-4 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer hover:brightness-110 transition-all"
              style={{
                backgroundColor: "var(--swiss-danger)",
                color: "var(--grid-danger-ink-on)",
              }}
            >
              确认退出
            </button>
          </div>
        </div>
      </ModalShell>

      <ConfirmHeavyOpModal />

      <ToastViewport bottomClassName="bottom-10" />
      <TooltipLayer />
    </div>
  );
};
