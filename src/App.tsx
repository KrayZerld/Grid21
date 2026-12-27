import React, { useCallback, useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api } from "./api/tauri";
import {
  ColophonPage,
  CommandPalette,
  ModalShell,
  ToastViewport,
  TooltipLayer,
  getOverlayCount,
  isTauriRuntime,
  subscribeOverlayEmpty,
  useThemeSync,
} from "./shell";
import { pasteClipboard } from "./features/grid/cellEditing";
import { CanvasGrid } from "./features/grid/CanvasGrid";
import { ActiveViewBar } from "./features/workspace/ActiveViewBar";
import { BottomBar } from "./features/workspace/BottomBar";
import { EmptyWorkbenchStage } from "./features/workspace/EmptyWorkbenchStage";
import { FormulaPreviewBar } from "./features/workspace/FormulaPreviewBar";
import { SettingsPage } from "./features/workspace/SettingsPage";
import { TopToolbar } from "./features/workspace/TopToolbar";
import { useCommandItems } from "./features/workspace/useCommandItems";
import { WorkspaceSidebar } from "./features/workspace/WorkspaceSidebar";
import { ConcatColumnsModal } from "./features/modals/ConcatColumnsModal";
import { ConfirmHeavyOpModal } from "./features/modals/ConfirmHeavyOpModal";
import { DedupModal } from "./features/modals/DedupModal";
import { ExportModal } from "./features/modals/ExportModal";
import { FindReplaceModal } from "./features/modals/FindReplaceModal";
import { GotoCoordModal } from "./features/modals/GotoCoordModal";
import { GroupByModal } from "./features/modals/GroupByModal";
import { MergeSheetsModal } from "./features/modals/MergeSheetsModal";
import { ReloadImportModal } from "./features/modals/ReloadImportModal";
import { SheetDiffModal } from "./features/modals/SheetDiffModal";
import { SplitColumnModal } from "./features/modals/SplitColumnModal";
import { VlookupModal } from "./features/modals/VlookupModal";
import { SqlConsoleDrawer } from "./features/sql/SqlConsoleDrawer";
import { dirtySheetsForExport, openFirstDirtyExport, useWorkspaceStore } from "./store/useWorkspaceStore";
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
  const dirtySheets = dirtySheetsForExport(useWorkspaceStore((s) => s.sheets));
  const activeModal = useWorkspaceStore((s) => s.activeModal);
  const heavyOpPrompt = useWorkspaceStore((s) => s.heavyOpPrompt);
  const modalInstance = useWorkspaceStore((s) => s.modalInstance);
  const settingsOpen = useWorkspaceStore((s) => s.settingsOpen);
  const setSettingsOpen = useWorkspaceStore((s) => s.setSettingsOpen);
  const aboutOpen = useWorkspaceStore((s) => s.aboutOpen);
  const setAboutOpen = useWorkspaceStore((s) => s.setAboutOpen);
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

  const openFilesQueueRef = useRef<string[]>([]);
  const drainingOpenFilesRef = useRef(false);
  const pendingOpenFilesSignalRef = useRef(false);
  const initialSyncedRef = useRef(false);

  const isImportBlockedByUi = useCallback(() => {
    const state = useWorkspaceStore.getState();
    return Boolean(
      getOverlayCount() > 0 ||
        state.activeModal ||
        state.heavyOpPrompt ||
        state.commandPaletteOpen
    );
  }, []);

  const drainPendingOpenFiles = useCallback(async () => {
    if (!isTauriRuntime() || !initialSyncedRef.current) {
      return;
    }
    if (drainingOpenFilesRef.current) {
      pendingOpenFilesSignalRef.current = true;
      return;
    }
    if (isImportBlockedByUi()) return;

    drainingOpenFilesRef.current = true;
    try {
      while (true) {
        if (openFilesQueueRef.current.length === 0) {
          const batch = await api.takePendingOpenFiles().catch(() => [] as string[]);
          if (batch.length === 0) break;
          openFilesQueueRef.current.push(...batch);
        }

        if (isImportBlockedByUi()) {
          pushToast("info", "有外部文件等待导入，关闭当前弹窗后将自动导入");
          break;
        }

        // 逐个文件消费，确保单个损坏文件不会吞掉队列中的后续有效文件
        const nextPath = openFilesQueueRef.current.shift();
        if (!nextPath) continue;
        const state = useWorkspaceStore.getState();
        if (state.settingsOpen) setSettingsOpen(false);
        if (state.aboutOpen) setAboutOpen(false);
        await importFilesWithFeedback([nextPath]);
      }
    } finally {
      drainingOpenFilesRef.current = false;
      if (pendingOpenFilesSignalRef.current) {
        pendingOpenFilesSignalRef.current = false;
        if (!isImportBlockedByUi()) {
          void drainPendingOpenFiles();
        }
      }
    }
  }, [isImportBlockedByUi, pushToast, setSettingsOpen, setAboutOpen]);

  // 模态框/命令面板/确认框或非 Store 管理的浮层（如列剖析、SwissSelect）关闭后，自动续跑外部文件队列
  useEffect(() => {
    if (!activeModal && !heavyOpPrompt && !commandPaletteOpen) {
      void drainPendingOpenFiles();
    }
  }, [activeModal, heavyOpPrompt, commandPaletteOpen, drainPendingOpenFiles]);

  useEffect(() => {
    return subscribeOverlayEmpty(() => {
      void drainPendingOpenFiles();
    });
  }, [drainPendingOpenFiles]);

  // 启动拉取工作区 Sheet 列表、监听进度事件、单实例文件接力、拖放导入与未导出关闭拦截
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;

    let unlistenProgress: (() => void) | null = null;
    let unlistenOpenFiles: (() => void) | null = null;
    let unlistenDrop: (() => void) | null = null;
    let unlistenClose: (() => void) | null = null;

    listen("app:open-files-pending", () => {
      if (!disposed) {
        void drainPendingOpenFiles();
      }
    })
      .then((fn) => {
        if (disposed) fn();
        else unlistenOpenFiles = fn;
      })
      .catch(() => {});

    api
      .listSheets()
      .then((list) => {
        if (disposed) return;
        setSheets(list);
        initialSyncedRef.current = true;
        void drainPendingOpenFiles();
      })
      .catch((e) => {
        if (disposed) return;
        initialSyncedRef.current = true;
        pushToast("error", formatError(e).message);
        void drainPendingOpenFiles();
      });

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
      unlistenOpenFiles?.();
      unlistenDrop?.();
      unlistenClose?.();
    };
  }, [setSheets, handleProgressEvent, pushToast, setActiveModal, drainPendingOpenFiles]);

  // 全局快捷键：Ctrl+K / Ctrl+B / Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y / Ctrl+C / Ctrl+V / Ctrl+F / Ctrl+G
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

      // 设置页 / 关于页下按 Esc 返回工作区，并跳过网格编辑快捷键
      if (state.settingsOpen || state.aboutOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          if (state.settingsOpen) setSettingsOpen(false);
          if (state.aboutOpen) setAboutOpen(false);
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
      if (!curSheet || state.committedViewportSheetId !== curSheet.sheetId) return;

      if ((e.ctrlKey || e.metaKey) && keyLower === "z" && !e.shiftKey) {
        e.preventDefault();
        try {
          const updated = await api.undo(curSheet.sheetId);
          upsertSheet(updated);
          if (updated.hasActiveView) {
            useWorkspaceStore.getState().markViewStale(updated.sheetId);
          }
        } catch (err) {
          pushToast("error", formatError(err).message);
        }
      } else if (
        (e.ctrlKey || e.metaKey) &&
        (keyLower === "y" || (keyLower === "z" && e.shiftKey))
      ) {
        e.preventDefault();
        try {
          const updated = await api.redo(curSheet.sheetId);
          upsertSheet(updated);
          if (updated.hasActiveView) {
            useWorkspaceStore.getState().markViewStale(updated.sheetId);
          }
        } catch (err) {
          pushToast("error", formatError(err).message);
        }
      } else if ((e.ctrlKey || e.metaKey) && keyLower === "f") {
        e.preventDefault();
        setActiveModal("findReplace");
      } else if ((e.ctrlKey || e.metaKey) && keyLower === "g") {
        e.preventDefault();
        setActiveModal("gotoCoord");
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
  }, [upsertSheet, setActiveModal, setCommandPaletteOpen, setSettingsOpen, setAboutOpen, toggleSidebar, pushToast]);

  const handleOpenPicker = () => void openLocalFilesDialog();
  const handleCreateBlank = () => void createBlankSheetAction();

  return (
    <div
      className="w-screen h-screen flex flex-col overflow-hidden bg-[var(--swiss-bg)] text-[var(--swiss-ink)] border border-[var(--swiss-rule)]"
    >
      <TopToolbar />

      {/* 核心工作区：独立设置页 / 关于页覆盖显示，保持主编辑流与 SQL 控制台挂载不丢草稿 */}
      {settingsOpen && <SettingsPage />}
      {aboutOpen && (
        <ColophonPage
          className="flex-1"
          maxWidthClassName="max-w-[1040px]"
          headerRight={
            <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--swiss-ink-muted)] pb-0.5">
              <span className="swiss-kbd">Esc</span>
              <span>返回工作区</span>
            </div>
          }
        />
      )}
      <div
        className={
          settingsOpen || aboutOpen
            ? "hidden"
            : "flex-1 flex min-h-0 overflow-hidden"
        }
        aria-hidden={settingsOpen || aboutOpen}
      >
        <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
            <FormulaPreviewBar />
            <ActiveViewBar />

            <main className="relative flex-1 flex flex-col min-h-0 overflow-hidden">
              {activeSheet ? (
                <CanvasGrid sheet={activeSheet} />
              ) : (
                <EmptyWorkbenchStage
                  onOpenFiles={handleOpenPicker}
                  onCreateBlank={handleCreateBlank}
                />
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
      {activeModal === "gotoCoord" && <GotoCoordModal key={modalInstance} />}
      {activeModal === "splitColumn" && <SplitColumnModal key={modalInstance} />}
      {activeModal === "concatColumns" && <ConcatColumnsModal key={modalInstance} />}
      {activeModal === "groupBy" && <GroupByModal key={modalInstance} />}
      {activeModal === "sheetDiff" && <SheetDiffModal key={modalInstance} />}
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
            <ul className="max-h-36 overflow-auto text-xs">
              {dirtySheets.map((sheet, index) => (
                <li key={sheet.sheetId} className="break-all">
                  「{sheet.alias}」{index === 0 && dirtySheets.length > 1 && "（优先导出）"}
                </li>
              ))}
            </ul>
          </div>
          <div className="flex justify-end gap-2">
            <button
              onClick={() => setActiveModal(null)}
              className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer"
            >
              返回编辑
            </button>
            <button
              disabled={!dirtySheets.length}
              onClick={openFirstDirtyExport}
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
