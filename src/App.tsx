import React, { useEffect, useLayoutEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { FileSpreadsheet, FolderOpen, Sparkles, X } from "lucide-react";
import { api } from "./api/tauri";
import { CanvasGrid } from "./components/grid/CanvasGrid";
import { BottomBar } from "./components/layout/BottomBar";
import { FormulaPreviewBar } from "./components/layout/FormulaPreviewBar";
import { TopToolbar } from "./components/layout/TopToolbar";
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

const ProgressBanner: React.FC = () => {
  const progress = useWorkspaceStore((s) => s.progress);
  if (!progress) return null;
  const pct =
    progress.percent !== null ? Math.max(0, Math.min(100, progress.percent)) : 60;
  return (
    <div
      className="absolute bottom-3 left-1/2 -translate-x-1/2 z-40 w-96 rounded-2xl border shadow-xl px-4 py-2.5 space-y-1.5"
      style={{
        backgroundColor: "var(--md-surface-container-low)",
        borderColor: "var(--md-outline-variant)",
      }}
    >
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium truncate">{progress.detail}</span>
        {progress.percent !== null && (
          <span className="font-mono text-[11px]">{pct.toFixed(0)}%</span>
        )}
      </div>
      <div
        className="h-1.5 w-full rounded-full overflow-hidden"
        style={{ backgroundColor: "var(--md-surface-container-highest)" }}
      >
        <div
          className="h-full rounded-full transition-all duration-200"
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
    <div className="fixed bottom-12 right-4 z-50 space-y-2 max-w-lg">
      {toasts.map((t) => (
        <div
          key={t.id}
          className="flex items-start justify-between gap-3 px-4 py-2.5 rounded-2xl border shadow-lg text-[13px]"
          style={{
            backgroundColor:
              t.kind === "error"
                ? "var(--md-error-container)"
                : t.kind === "success"
                ? "var(--md-tertiary-container)"
                : "var(--md-surface-container-highest)",
            color:
              t.kind === "error" ? "var(--md-on-error-container)" : "var(--md-on-surface)",
            borderColor: "var(--md-outline-variant)",
          }}
        >
          <span className="min-w-0 flex-1 leading-relaxed break-words whitespace-pre-wrap max-h-48 overflow-y-auto select-text">
            {t.message}
          </span>
          <button
            onClick={() => dismissToast(t.id)}
            className="opacity-70 hover:opacity-100 cursor-pointer shrink-0 mt-0.5"
          >
            <X className="w-4 h-4" />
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
  const setResolvedTheme = useWorkspaceStore((s) => s.setResolvedTheme);
  const handleProgressEvent = useWorkspaceStore((s) => s.handleProgressEvent);
  const pushToast = useWorkspaceStore((s) => s.pushToast);

  // 深色/浅色主题同步（useLayoutEffect 确保在任何子组件 Canvas 重绘前同步写入 data-theme）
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
            target.closest(".cm-editor"))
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
          // 无法确认状态时保守拦截，避免未保存数据意外丢失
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

  // 全局快捷键：Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y / Ctrl+C / Ctrl+V / Ctrl+F
  useEffect(() => {
    const onKeyDown = async (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable ||
          target.closest(".cm-editor"));
      if (inInput) return;

      const state = useWorkspaceStore.getState();
      const curSheet =
        state.sheets.find((s) => s.sheetId === state.activeSheetId) ?? null;
      if (!curSheet) return;

      const keyLower = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && keyLower === "z" && !e.shiftKey) {
        if (state.activeModal) return;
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
        if (state.activeModal) return;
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
        // 若用户正在复制 Toast/状态栏/弹窗中的选中文本，或有业务弹窗开启，放行原生复制
        const selectedDomText = window.getSelection()?.toString() ?? "";
        if (selectedDomText.length > 0 || state.activeModal !== null) {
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
        if (state.activeModal !== null) return;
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
  }, [upsertSheet, setActiveModal, pushToast]);

  const handleOpenPicker = async () => {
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
      await importFilesWithFeedback(paths);
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  const handleCreateBlank = async () => {
    try {
      const sheet = await api.createBlankSheet(undefined, 100, 8);
      upsertSheet(sheet, true);
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  return (
    <div
      className="w-screen h-screen flex flex-col overflow-hidden"
      style={{ backgroundColor: "var(--md-surface)", color: "var(--md-on-surface)" }}
    >
      <TopToolbar />
      <FormulaPreviewBar />

      {/* 主画布区域或空态欢迎引导 */}
      <main className="relative flex-1 flex flex-col min-h-0 overflow-hidden">
        {activeSheet ? (
          <CanvasGrid sheet={activeSheet} />
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center p-8 gap-6">
            <div
              className="w-16 h-16 rounded-2xl flex items-center justify-center shadow-lg"
              style={{
                background: "linear-gradient(135deg, #146c43 0%, #259b65 100%)",
                color: "#ffffff",
              }}
              title="拖入 CSV / XLSX / Parquet 文件即可极速打开"
            >
              <FileSpreadsheet className="w-8 h-8" />
            </div>
            <div className="flex items-center justify-center gap-3">
              <button
                onClick={handleOpenPicker}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full text-[13px] font-semibold cursor-pointer hover:brightness-105 transition-all"
                style={{
                  backgroundColor: "var(--md-primary)",
                  color: "var(--md-on-primary)",
                }}
              >
                <FolderOpen className="w-4 h-4" /> 打开文件
              </button>
              <button
                onClick={handleCreateBlank}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full text-[13px] font-medium cursor-pointer hover:bg-[var(--md-surface-container-highest)] transition-colors"
                style={{
                  backgroundColor: "var(--md-surface-container-high)",
                  color: "var(--md-on-surface)",
                }}
              >
                <Sparkles className="w-4 h-4" /> 新建空白表
              </button>
            </div>
          </div>
        )}

        {/* 底部全局进度条（独立订阅避免驱动 App 整树重渲染） */}
        <ProgressBanner />
      </main>

      <SqlConsoleDrawer />
      <BottomBar />

      {/* 业务弹窗 */}
      {activeModal === "vlookup" && <VlookupModal />}
      {activeModal === "merge" && <MergeSheetsModal />}
      {activeModal === "dedup" && <DedupModal />}
      {activeModal === "export" && <ExportModal />}
      {activeModal === "reload" && <ReloadImportModal />}
      {activeModal === "findReplace" && <FindReplaceModal />}
      {activeModal === "about" && <AboutModal />}
      {activeModal === "closeConfirm" && (
        <div className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div
            className="w-full max-w-md rounded-2xl border shadow-2xl p-5 space-y-4 text-[13px]"
            style={{
              backgroundColor: "var(--md-surface-container-low)",
              borderColor: "var(--grid-line)",
            }}
          >
            <div className="space-y-1.5">
              <h3 className="text-[15px] font-semibold">存在未导出的临时数据变更</h3>
              <p className="text-[13px] opacity-80 leading-relaxed">
                Grid21 为纯会话式清洗工作台，退出后将自动清理临时工作库。确认放弃未导出的变更并退出吗？
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setActiveModal(null)}
                className="px-4 h-9 rounded-full text-[13px] font-medium cursor-pointer hover:bg-[var(--md-surface-container-highest)]"
                style={{ backgroundColor: "var(--md-surface-container-high)" }}
              >
                返回编辑
              </button>
              <button
                onClick={() => setActiveModal("export")}
                className="px-4 h-9 rounded-full text-[13px] font-medium cursor-pointer hover:brightness-105"
                style={{
                  backgroundColor: "var(--md-secondary-container)",
                  color: "var(--md-on-secondary-container)",
                }}
              >
                先去导出
              </button>
              <button
                onClick={() => void getCurrentWindow().destroy()}
                className="px-5 h-9 rounded-full text-[13px] font-semibold cursor-pointer hover:brightness-105"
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

      {/* Toast 提示栈（独立订阅 + 支持长错误信息自动换行、滚动与选中复制） */}
      <ToastStack />
    </div>
  );
};
