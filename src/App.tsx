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
import { ConfirmHeavyOpModal } from "./components/modals/ConfirmHeavyOpModal";
import { DedupModal } from "./components/modals/DedupModal";
import { ExportModal } from "./components/modals/ExportModal";
import { FindReplaceModal } from "./components/modals/FindReplaceModal";
import { ReloadImportModal } from "./components/modals/ReloadImportModal";
import { VlookupModal } from "./components/modals/VlookupModal";
import { SqlConsoleDrawer } from "./components/sql/SqlConsoleDrawer";
import { useWorkspaceStore } from "./store/useWorkspaceStore";
import { formatError, type ProgressPayload } from "./types/grid";

export const App: React.FC = () => {
  const {
    sheets,
    activeSheetId,
    selection,
    setSheets,
    upsertSheet,
    activeModal,
    setActiveModal,
    themeMode,
    setResolvedTheme,
    progress,
    setProgress,
    toasts,
    dismissToast,
    pushToast,
  } = useWorkspaceStore();

  const activeSheet = sheets.find((s) => s.sheetId === activeSheetId) ?? null;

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
      if (ev.payload.done) {
        setProgress(null);
      } else {
        setProgress(ev.payload);
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlistenProgress = fn;
    });

    const win = getCurrentWindow();

    win
      .onDragDropEvent(async (ev) => {
        if (ev.payload.type === "drop" && ev.payload.paths.length > 0) {
          try {
            const imported = await api.importFiles(ev.payload.paths);
            const all = await api.listSheets();
            setSheets(all, imported[0]?.sheetId ?? null);
            pushToast(
              "success",
              `已极速导入 ${imported.length} 张表（共 ${imported
                .reduce((a, b) => a + b.totalRows, 0)
                .toLocaleString()} 行）`
            );
            for (const s of imported) {
              for (const w of s.importWarnings ?? []) {
                pushToast("warning", `「${s.alias}」${w}`);
              }
            }
          } catch (e) {
            pushToast("error", formatError(e).message);
            // 多文件部分成功时同步工作区列表，避免幽灵表残留
            api
              .listSheets()
              .then((all) => setSheets(all))
              .catch(() => {});
          }
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlistenDrop = fn;
      });

    win
      .onCloseRequested(async (ev) => {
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
      });

    return () => {
      disposed = true;
      unlistenProgress?.();
      unlistenDrop?.();
      unlistenClose?.();
    };
  }, [setSheets, setProgress, pushToast, setActiveModal]);

  // 全局快捷键：Ctrl+Z / Ctrl+Y / Ctrl+C / Ctrl+V / Ctrl+F / Ctrl+H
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
      if (!activeSheet) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        try {
          upsertSheet(await api.undo(activeSheet.sheetId));
        } catch (err) {
          pushToast("error", formatError(err).message);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        try {
          upsertSheet(await api.redo(activeSheet.sheetId));
        } catch (err) {
          pushToast("error", formatError(err).message);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setActiveModal("findReplace");
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
        e.preventDefault();
        try {
          const tsv = await api.copySelectionTsv(
            activeSheet.sheetId,
            selection.anchorRow,
            selection.focusRow,
            selection.anchorCol,
            selection.focusCol
          );
          await navigator.clipboard.writeText(tsv);
          pushToast("info", "已复制选区为 TSV（可直接粘贴到 Excel）");
        } catch (err) {
          pushToast("error", formatError(err).message);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") {
        e.preventDefault();
        try {
          const text = await navigator.clipboard.readText();
          if (!text) return;
          const r0 = Math.min(selection.anchorRow, selection.focusRow);
          const c0 = Math.min(selection.anchorCol, selection.focusCol);
          const updated = await api.pasteTsv(activeSheet.sheetId, r0, c0, text);
          upsertSheet(updated);
          pushToast("success", "已粘贴剪贴板区域");
        } catch (err) {
          pushToast("error", formatError(err).message);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeSheet, selection, upsertSheet, setActiveModal, pushToast]);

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
      const imported = await api.importFiles(paths);
      const all = await api.listSheets();
      setSheets(all, imported[0]?.sheetId ?? null);
      for (const s of imported) {
        for (const w of s.importWarnings ?? []) {
          pushToast("warning", `「${s.alias}」${w}`);
        }
      }
    } catch (e) {
      pushToast("error", formatError(e).message);
      api
        .listSheets()
        .then((all) => setSheets(all))
        .catch(() => {});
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

        {/* 底部全局进度条 */}
        {progress && (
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
                <span className="font-mono text-[11px]">{progress.percent.toFixed(0)}%</span>
              )}
            </div>
            <div
              className="h-1.5 w-full rounded-full overflow-hidden"
              style={{ backgroundColor: "var(--md-surface-container-highest)" }}
            >
              <div
                className="h-full rounded-full transition-all duration-200"
                style={{
                  width: `${progress.percent ?? 60}%`,
                  backgroundColor: "var(--md-primary)",
                }}
              />
            </div>
          </div>
        )}
      </main>

      <SqlConsoleDrawer />
      <BottomBar />

      {/* 业务弹窗 */}
      {activeModal === "vlookup" && <VlookupModal />}
      {activeModal === "dedup" && <DedupModal />}
      {activeModal === "export" && <ExportModal />}
      {activeModal === "reload" && <ReloadImportModal />}
      {activeModal === "findReplace" && <FindReplaceModal />}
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
                  color: "#ffffff",
                }}
              >
                确认退出
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmHeavyOpModal />

      {/* Toast 提示栈（支持长错误信息自动换行、滚动与选中复制） */}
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
    </div>
  );
};
