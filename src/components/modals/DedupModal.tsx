import React, { useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type DedupPreviewResult } from "../../types/grid";

export const DedupModal: React.FC = () => {
  const sheet = useWorkspaceStore((s) =>
    s.sheets.find((item) => item.sheetId === s.activeSheetId)
  );
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const pushToast = useWorkspaceStore((s) => s.pushToast);

  const [selectedCols, setSelectedCols] = useState<string[]>(() =>
    sheet?.columns[0] ? [sheet.columns[0].colId] : []
  );
  const [colSearch, setColSearch] = useState("");
  const [keepStrategy, setKeepStrategy] = useState<"first" | "last">("first");
  const [outputMode, setOutputMode] = useState<"new_sheet" | "replace_current">("new_sheet");
  const [exportDuplicatesSheet, setExportDuplicatesSheet] = useState(false);
  const [preview, setPreview] = useState<DedupPreviewResult | null>(null);
  const [busy, setBusy] = useState(false);

  const filteredCols = useMemo(() => {
    if (!sheet) return [];
    const q = colSearch.trim().toLowerCase();
    if (!q) return sheet.columns;
    return sheet.columns.filter((c) => c.name.toLowerCase().includes(q));
  }, [sheet, colSearch]);

  if (!sheet) return null;

  const toggleCol = (colId: string) => {
    setPreview(null);
    setSelectedCols((prev) =>
      prev.includes(colId) ? prev.filter((id) => id !== colId) : [...prev, colId]
    );
  };

  const handlePreview = async () => {
    if (selectedCols.length === 0) {
      pushToast("warning", "请至少勾选一列判定重复");
      return;
    }
    setBusy(true);
    try {
      const res = await api.previewDedup(sheet.sheetId, selectedCols);
      setPreview(res);
    } catch (e) {
      pushToast("error", formatError(e).message);
    } finally {
      setBusy(false);
    }
  };

  const handleRun = async () => {
    if (selectedCols.length === 0) {
      pushToast("warning", "请至少勾选一列判定重复");
      return;
    }
    setBusy(true);
    try {
      const res = await api.runDedup({
        sheetId: sheet.sheetId,
        keyColIds: selectedCols,
        keepStrategy,
        outputMode,
        exportDuplicatesSheet,
      });
      if (res.duplicatesSheet) {
        upsertSheet(res.duplicatesSheet, false);
      }
      upsertSheet(res.sheet, true);
      pushToast(
        "success",
        `去重完成：原 ${res.originalRows.toLocaleString()} 行，剔除 ${res.removedRows.toLocaleString()} 行，保留 ${res.remainingRows.toLocaleString()} 行（${res.elapsedMs.toFixed(
          0
        )} ms）`
      );
      setActiveModal(null);
    } catch (e) {
      pushToast("error", formatError(e).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4">
      <div
        className="w-full max-w-xl rounded-2xl border shadow-2xl overflow-hidden flex flex-col max-h-[85vh]"
        style={{
          backgroundColor: "var(--md-surface-container-low)",
          borderColor: "var(--grid-line)",
        }}
      >
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between gap-3"
          style={{ borderColor: "var(--grid-line)" }}
        >
          <h2 className="text-[15px] font-semibold truncate">去重 {sheet.alias}</h2>
          <button
            onClick={() => setActiveModal(null)}
            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-[var(--md-surface-container-highest)] transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto text-[13px]">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium opacity-85">
                判定列
                <span className="ml-1.5 text-xs font-mono opacity-55">
                  ({selectedCols.length}/{sheet.columns.length})
                </span>
              </span>
              <div className="flex items-center gap-2">
                {sheet.columns.length > 8 && (
                  <div className="relative flex items-center">
                    <Search className="w-3.5 h-3.5 opacity-50 absolute left-2 pointer-events-none" />
                    <input
                      value={colSearch}
                      onChange={(e) => setColSearch(e.target.value)}
                      placeholder="筛选列..."
                      className="g21-field h-7 w-36 rounded-lg pl-7 pr-2 text-xs"
                    />
                  </div>
                )}
                <button
                  onClick={() => {
                    setPreview(null);
                    setSelectedCols(sheet.columns.map((c) => c.colId));
                  }}
                  className="text-xs opacity-75 hover:opacity-100 hover:underline cursor-pointer"
                >
                  全选
                </button>
                <button
                  onClick={() => {
                    setPreview(null);
                    setSelectedCols([]);
                  }}
                  className="text-xs opacity-75 hover:opacity-100 hover:underline cursor-pointer"
                >
                  清空
                </button>
              </div>
            </div>
            <div
              className="max-h-48 overflow-y-auto rounded-xl border p-2.5 grid grid-cols-2 gap-1.5"
              style={{
                backgroundColor: "var(--md-surface-container-lowest)",
                borderColor: "var(--grid-line)",
              }}
            >
              {filteredCols.map((c) => {
                const checked = selectedCols.includes(c.colId);
                return (
                  <label
                    key={c.colId}
                    className={`flex items-center gap-2 px-2 py-1 rounded-lg cursor-pointer truncate transition-colors hover:bg-[var(--md-surface-container-high)] ${
                      checked ? "bg-[var(--md-primary-container)]/35" : ""
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleCol(c.colId)}
                    />
                    <span className="truncate">{c.name}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1.5">
              <div className="font-medium opacity-85">保留策略</div>
              <select
                value={keepStrategy}
                onChange={(e) => setKeepStrategy(e.target.value as "first" | "last")}
                className="g21-field w-full h-9 rounded-lg px-2.5 text-[13px]"
              >
                <option value="first">保留首行</option>
                <option value="last">保留末行</option>
              </select>
            </label>

            <label className="space-y-1.5">
              <div className="font-medium opacity-85">输出方式</div>
              <select
                value={outputMode}
                onChange={(e) =>
                  setOutputMode(e.target.value as "new_sheet" | "replace_current")
                }
                className="g21-field w-full h-9 rounded-lg px-2.5 text-[13px]"
              >
                <option value="new_sheet">生成新建表</option>
                <option value="replace_current">覆盖当前表</option>
              </select>
            </label>
          </div>

          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={exportDuplicatesSheet}
              onChange={(e) => setExportDuplicatesSheet(e.target.checked)}
            />
            <span>输出删除行</span>
          </label>

          {preview && (
            <div
              className="p-3 rounded-xl border grid grid-cols-3 gap-2 text-center"
              style={{
                backgroundColor: "var(--md-surface-container)",
                borderColor: "var(--grid-line)",
              }}
            >
              <div>
                <div className="text-xs opacity-65">总行数</div>
                <div className="text-[15px] font-mono font-semibold mt-0.5">
                  {preview.totalRows.toLocaleString()}
                </div>
              </div>
              <div>
                <div className="text-xs opacity-65">重复行</div>
                <div
                  className="text-[15px] font-mono font-semibold mt-0.5"
                  style={{ color: "var(--md-error)" }}
                >
                  {preview.duplicateRows.toLocaleString()}
                </div>
              </div>
              <div>
                <div className="text-xs opacity-65">保留行</div>
                <div
                  className="text-[15px] font-mono font-semibold mt-0.5"
                  style={{ color: "var(--md-primary)" }}
                >
                  {preview.remainingRows.toLocaleString()}
                </div>
              </div>
            </div>
          )}
        </div>

        <div
          className="px-5 py-3 border-t flex items-center justify-between gap-2"
          style={{ borderColor: "var(--grid-line)" }}
        >
          <button
            onClick={handlePreview}
            disabled={busy || selectedCols.length === 0}
            className="px-4 h-9 rounded-full text-[13px] font-medium cursor-pointer disabled:opacity-40 hover:brightness-105 transition-all"
            style={{
              backgroundColor: "var(--md-secondary-container)",
              color: "var(--md-on-secondary-container)",
            }}
          >
            重复计数
          </button>
          <div className="flex gap-2">
            <button
              onClick={() => setActiveModal(null)}
              className="px-4 h-9 rounded-full text-[13px] font-medium cursor-pointer hover:bg-[var(--md-surface-container-highest)] transition-colors"
              style={{ backgroundColor: "var(--md-surface-container-high)" }}
            >
              取消
            </button>
            <button
              onClick={handleRun}
              disabled={busy || selectedCols.length === 0}
              className="px-5 h-9 rounded-full text-[13px] font-semibold cursor-pointer disabled:opacity-40 hover:brightness-105 transition-all"
              style={{
                backgroundColor: "var(--md-primary)",
                color: "var(--md-on-primary)",
              }}
            >
              {busy ? "处理中..." : "确认"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
