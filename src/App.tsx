import React, { useEffect, useLayoutEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ArrowUpRight, FolderOpen, Plus, X } from "lucide-react";
import { api } from "./api/tauri";
import { CanvasGrid } from "./components/grid/CanvasGrid";
import { BottomBar } from "./components/layout/BottomBar";
import { CommandPalette } from "./components/layout/CommandPalette";
import { FormulaPreviewBar } from "./components/layout/FormulaPreviewBar";
import { TopToolbar } from "./components/layout/TopToolbar";
import { WorkspaceSidebar } from "./components/layout/WorkspaceSidebar";
import { AboutModal } from "./components/modals/AboutModal";
import { ConfirmHeavyOpModal } from "./components/modals/ConfirmHeavyOpModal";
import { DedupModal } from "./components/modals/DedupModal";
import { ExportModal } from "./components/modals/ExportModal";
import { FindReplaceModal } from "./components/modals/FindReplaceModal";
import { MergeSheetsModal } from "./components/modals/MergeSheetsModal";
import { ReloadImportModal } from "./components/modals/ReloadImportModal";
import { VlookupModal } from "./components/modals/VlookupModal";
import { SqlConsoleDrawer } from "./components/sql/SqlConsoleDrawer";
import { useWorkspaceStore } from "./store/useWorkspaceStore";
import { formatError, type ProgressPayload } from "./types/grid";
import { importFilesWithFeedback } from "./utils/importFiles";
import { createBlankSheetAction, openLocalFilesDialog } from "./utils/workspaceActions";

const ProgressBanner: React.FC = () => {
  const progress = useWorkspaceStore((s) => s.progress);
  if (!progress) return null;
  const pct =
    progress.percent !== null ? Math.max(0, Math.min(100, progress.percent)) : 60;
  return (
    <div className="g21-popover absolute bottom-3 left-1/2 -translate-x-1/2 z-40 w-96 rounded-[5px] px-3.5 py-2.5 space-y-1.5">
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
        style={{ backgroundColor: "var(--md-surface-container-highest)" }}
      >
        <div
          className="h-full transition-all duration-200"
          style={{
            width: `${pct}%`,
            backgroundColor: "var(--md-primary)",
          }}
        />
      </div>
    </div>
  );
};

const ToastStack: React.FC = () => {
  const toasts = useWorkspaceStore((s) => s.toasts);
  const dismissToast = useWorkspaceStore((s) => s.dismissToast);
  if (toasts.length === 0) return null;
  return (
    <div className="fixed bottom-10 right-4 z-50 space-y-2 max-w-md">
      {toasts.map((t) => (
        <div
          key={t.id}
          className="flex items-start justify-between gap-2.5 px-3 py-2 rounded-[5px] border text-[12.5px]"
          style={{
            backgroundColor:
              t.kind === "error"
                ? "var(--md-error-container)"
                : "var(--md-surface-container-low)",
            color:
              t.kind === "error" ? "var(--md-on-error-container)" : "var(--md-on-surface)",
            borderColor:
              t.kind === "error"
                ? "color-mix(in srgb, var(--md-error) 38%, transparent)"
                : t.kind === "success"
                ? "color-mix(in srgb, var(--md-primary) 42%, var(--md-outline-variant))"
                : "var(--md-outline-variant)",
            boxShadow: "var(--g21-shadow-popover)",
          }}
        >
          <span
            className="w-1.5 h-1.5 rounded-full shrink-0 mt-1.5"
            style={{
              backgroundColor:
                t.kind === "error"
                  ? "var(--md-error)"
                  : t.kind === "success"
                  ? "var(--md-primary)"
                  : t.kind === "warning"
                  ? "var(--grid-delta-dot)"
                  : "var(--md-outline)",
            }}
          />
          <span className="min-w-0 flex-1 leading-relaxed break-words whitespace-pre-wrap max-h-48 overflow-y-auto select-text">
            {t.message}
          </span>
          <button
            onClick={() => dismissToast(t.id)}
            className="opacity-60 hover:opacity-100 cursor-pointer shrink-0 mt-0.5"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
};

export const App: React.FC = () => {
  const activeSheet = useWorkspaceStore(
    (s) => s.sheets.find((item) => item.sheetId === s.activeSheetId) ?? null
  );
  const activeModal = useWorkspaceStore((s) => s.activeModal);
  const themeMode = useWorkspaceStore((s) => s.themeMode);
  const setSheets = useWorkspaceStore((s) => s.setSheets);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const setCommandPaletteOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);
  const toggleSidebar = useWorkspaceStore((s) => s.toggleSidebar);
  const setResolvedTheme = useWorkspaceStore((s) => s.setResolvedTheme);
  const handleProgressEvent = useWorkspaceStore((s) => s.handleProgressEvent);
  const pushToast = useWorkspaceStore((s) => s.pushToast);

  // 深色/浅色主题同步（useLayoutEffect 确保 Canvas 重绘前同步写入 data-theme）
  useLayoutEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const resolved: "light" | "dark" =
        themeMode === "dark" || (themeMode === "system" && mq.matches)
          ? "dark"
          : "light";
      document.documentElement.setAttribute("data-theme", resolved);
      setResolvedTheme(resolved);
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [themeMode, setResolvedTheme]);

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
      const keyLower = e.key.toLowerCase();
      const target = e.target as HTMLElement | null;
      const inMonaco = Boolean(target?.closest(".monaco-editor"));

      // Ctrl+K 全局命令面板（除 Monaco 内部与已打开业务弹窗外任意时刻可唤起）
      if ((e.ctrlKey || e.metaKey) && keyLower === "k" && !inMonaco) {
        const state = useWorkspaceStore.getState();
        if (state.activeModal !== null || state.heavyOpPrompt !== null) return;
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
      if (inInput) return;

      const state = useWorkspaceStore.getState();

      // Ctrl+B 折叠/展开左侧全局大纲栏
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
        if (state.activeModal || state.commandPaletteOpen) return;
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
        if (state.activeModal || state.commandPaletteOpen) return;
        e.preventDefault();
        try {
          upsertSheet(await api.redo(curSheet.sheetId));
        } catch (err) {
          pushToast("error", formatError(err).message);
        }
      } else if ((e.ctrlKey || e.metaKey) && keyLower === "f") {
        if (
          (state.activeModal !== null && state.activeModal !== "findReplace") ||
          state.heavyOpPrompt !== null ||
          state.commandPaletteOpen
        ) {
          return;
        }
        e.preventDefault();
        setActiveModal("findReplace");
      } else if ((e.ctrlKey || e.metaKey) && keyLower === "c") {
        const selectedDomText = window.getSelection()?.toString() ?? "";
        if (
          selectedDomText.length > 0 ||
          state.activeModal !== null ||
          state.commandPaletteOpen
        ) {
          return;
        }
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
        if (state.activeModal !== null || state.commandPaletteOpen) return;
        e.preventDefault();
        try {
          const text = await navigator.clipboard.readText();
          if (!text) return;
          const r0 = Math.min(state.selection.anchorRow, state.selection.focusRow);
          const c0 = Math.min(state.selection.anchorCol, state.selection.focusCol);
          const updated = await api.pasteTsv(curSheet.sheetId, r0, c0, text);
          upsertSheet(updated);
          pushToast("success", "已粘贴剪贴板区域");
        } catch (err) {
          pushToast("error", formatError(err).message);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [upsertSheet, setActiveModal, setCommandPaletteOpen, toggleSidebar, pushToast]);

  const handleOpenPicker = () => void openLocalFilesDialog();
  const handleCreateBlank = () => void createBlankSheetAction();

  return (
    <div
      className="w-screen h-screen flex flex-col overflow-hidden"
      style={{ backgroundColor: "var(--md-surface)", color: "var(--md-on-surface)" }}
    >
      <TopToolbar />

      {/* 核心工作区：左侧可折叠大纲栏（空态自动隐藏） + 右侧主编辑流 */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <WorkspaceSidebar />

        <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
          <FormulaPreviewBar />

          <main className="relative flex-1 flex flex-col min-h-0 overflow-hidden">
            {activeSheet ? (
              <CanvasGrid sheet={activeSheet} />
            ) : (
              /* 瑞士排版极简扉页式空态欢迎页 */
              <div
                className="flex-1 flex items-center justify-center p-10 overflow-y-auto"
                style={{ backgroundColor: "var(--md-surface)" }}
              >
                <div
                  className="w-[clamp(640px,56vw,840px)] max-w-full border rounded-[6px] overflow-hidden"
                  style={{
                    backgroundColor: "var(--md-surface-container-lowest)",
                    borderColor: "var(--md-outline-variant)",
                  }}
                >
                  {/* 扉页顶部索引栏 */}
                  <div
                    className="px-8 py-3.5 border-b flex items-center justify-between text-[11.5px] font-mono"
                    style={{
                      backgroundColor: "var(--md-surface-container-low)",
                      borderColor: "var(--md-outline-variant)",
                      color: "var(--md-on-surface-variant)",
                    }}
                  >
                    <div className="flex items-center gap-2.5">
                      <span
                        className="inline-block w-2 h-2 rounded-[2px]"
                        style={{ backgroundColor: "var(--md-primary)" }}
                      />
                      <span className="tracking-widest uppercase">
                        01 / LOCAL DATA WORKBENCH
                      </span>
                    </div>
                    <span className="tabular-nums opacity-75">v{__APP_VERSION__}</span>
                  </div>

                  {/* 主视觉标题区：舒展极简标题 + 操作按钮 */}
                  <div
                    className="px-12 py-12 border-b space-y-8"
                    style={{ borderColor: "var(--md-outline-variant)" }}
                  >
                    <h1 className="text-[48px] font-semibold tracking-tight leading-none">
                      Grid21
                    </h1>

                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={handleOpenPicker}
                        className="g21-btn-primary inline-flex items-center gap-2.5 h-11 px-5 rounded-[4px] text-[14px] font-medium cursor-pointer"
                      >
                        <FolderOpen className="w-[18px] h-[18px]" />
                        <span>打开本地文件</span>
                        <ArrowUpRight className="w-4 h-4 opacity-80" />
                      </button>
                      <button
                        type="button"
                        onClick={handleCreateBlank}
                        className="g21-btn-secondary inline-flex items-center gap-2.5 h-11 px-5 rounded-[4px] text-[14px] font-medium cursor-pointer"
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
                      backgroundColor: "var(--md-surface-container-low)",
                    }}
                  >
                    <span className="g21-section-label shrink-0">支持格式</span>
                    <div className="flex flex-wrap items-center gap-2">
                      {["CSV", "TSV", "TXT", "XLSX", "XLS", "PARQUET"].map((ext) => (
                        <span
                          key={ext}
                          className="px-2.5 py-1 rounded-[3px] border font-mono text-[12px]"
                          style={{
                            backgroundColor: "var(--md-surface-container-lowest)",
                            borderColor: "var(--md-outline-variant)",
                            color: "var(--md-on-surface)",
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
      </div>

      <BottomBar />

      {/* 全局命令面板 */}
      <CommandPalette />

      {/* 业务弹窗 */}
      {activeModal === "vlookup" && <VlookupModal />}
      {activeModal === "merge" && <MergeSheetsModal />}
      {activeModal === "dedup" && <DedupModal />}
      {activeModal === "export" && <ExportModal />}
      {activeModal === "reload" && <ReloadImportModal />}
      {activeModal === "findReplace" && <FindReplaceModal />}
      {activeModal === "about" && <AboutModal />}
      {activeModal === "closeConfirm" && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="g21-modal w-full max-w-md rounded-[6px] p-5 space-y-4 text-[13px]">
            <div className="space-y-1.5">
              <h3 className="text-[15px] font-semibold">存在未导出的临时数据变更</h3>
              <p
                className="text-[13px] leading-relaxed"
                style={{ color: "var(--md-on-surface-variant)" }}
              >
                Grid21 为纯会话式清洗工作台，退出后将自动清理临时工作库。确认放弃未导出的变更并退出吗？
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setActiveModal(null)}
                className="g21-btn-secondary px-3.5 h-8 rounded-[4px] text-[12.5px] font-medium cursor-pointer"
              >
                返回编辑
              </button>
              <button
                onClick={() => setActiveModal("export")}
                className="g21-btn-secondary px-3.5 h-8 rounded-[4px] text-[12.5px] font-medium cursor-pointer"
              >
                先去导出
              </button>
              <button
                onClick={() => void getCurrentWindow().destroy()}
                className="px-4 h-8 rounded-[4px] text-[12.5px] font-medium cursor-pointer hover:brightness-110 transition-all"
                style={{
                  backgroundColor: "var(--md-error)",
                  color: "var(--md-on-error)",
                }}
              >
                确认退出
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmHeavyOpModal />

      <ToastStack />
    </div>
  );
};
