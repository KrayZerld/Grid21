import React, { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { api } from "../../api/tauri";
import { ModalShell } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type DedupPreviewResult } from "../../types/grid";

export const DedupModal: React.FC = () => {
  const sheet = useWorkspaceStore((s) =>
    s.sheets.find((item) => item.sheetId === s.modalSheetId)
  );
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const instance = useWorkspaceStore((s) => s.modalInstance);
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
      upsertSheet(res.sheet, useWorkspaceStore.getState().modalInstance === instance);
      pushToast(
        "success",
        `去重完成：原 ${res.originalRows.toLocaleString()} 行，剔除 ${res.removedRows.toLocaleString()} 行，保留 ${res.remainingRows.toLocaleString()} 行（${res.elapsedMs.toFixed(
          0
        )} ms）`
      );
      useWorkspaceStore.getState().closeModalIfCurrent(instance);
    } catch (e) {
      pushToast("error", formatError(e).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell
      open
      onClose={() => {
        if (!busy) setActiveModal(null);
      }}
      eyebrow="DEDUPLICATE"
      maxWidthClassName="max-w-2xl"
    >
      <div className="flex flex-col max-h-[calc(100vh-5rem)]">
        <div className="p-5 space-y-4 overflow-y-auto text-[13px]">
          <p className="truncate font-medium">工作表 · {sheet.alias}</p>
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
                      className="swiss-field h-7 w-36 rounded-[3px] pl-7 pr-2 text-xs"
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
              className="max-h-48 overflow-y-auto rounded-[5px] border p-2 grid grid-cols-2 gap-1"
              style={{
                backgroundColor: "var(--swiss-bg)",
                borderColor: "var(--swiss-rule)",
              }}
            >
              {filteredCols.map((c) => {
                const checked = selectedCols.includes(c.colId);
                return (
                  <label
                    key={c.colId}
                    className={`flex items-center gap-2 px-2 py-1 rounded-[4px] cursor-pointer truncate transition-colors hover:bg-[var(--swiss-hover)] ${
                      checked ? "bg-[var(--swiss-accent-soft)]" : ""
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
                className="swiss-field w-full h-8.5 rounded-[3px] px-2.5 text-[13px]"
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
                className="swiss-field w-full h-8.5 rounded-[3px] px-2.5 text-[13px]"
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
              className="p-3 rounded-[5px] border grid grid-cols-3 gap-2 text-center"
              style={{
                backgroundColor: "var(--swiss-surface-alt)",
                borderColor: "var(--swiss-rule)",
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
                  style={{ color: "var(--swiss-danger)" }}
                >
                  {preview.duplicateRows.toLocaleString()}
                </div>
              </div>
              <div>
                <div className="text-xs opacity-65">保留行</div>
                <div
                  className="text-[15px] font-mono font-semibold mt-0.5"
                  style={{ color: "var(--swiss-accent)" }}
                >
                  {preview.remainingRows.toLocaleString()}
                </div>
              </div>
            </div>
          )}
        </div>

        <div
          className="px-5 py-3 border-t flex items-center justify-between gap-2"
          style={{ borderColor: "var(--swiss-rule)" }}
        >
          <button
            onClick={handlePreview}
            disabled={busy || selectedCols.length === 0}
            className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer disabled:opacity-40"
          >
            重复计数
          </button>
          <div className="flex gap-2">
            <button
              disabled={busy}
              onClick={() => setActiveModal(null)}
              className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer"
            >
              取消
            </button>
            <button
              onClick={handleRun}
              disabled={busy || selectedCols.length === 0}
              className="swiss-btn-primary px-4 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer disabled:opacity-40"
            >
              {busy ? "处理中..." : "确认"}
            </button>
          </div>
        </div>
      </div>
    </ModalShell>
  );
};
