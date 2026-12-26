import React, { useMemo, useState } from "react";
import { api } from "../../api/tauri";
import { ModalShell, SwissSelect } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError } from "../../types/grid";
import { ModalFieldPicker } from "./ModalFieldPicker";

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
  const [busy, setBusy] = useState(false);

  const fieldItems = useMemo(
    () =>
      (sheet?.columns ?? []).map((c) => ({
        id: c.colId,
        name: c.name,
        dataType: c.dataType,
      })),
    [sheet]
  );

  const selectedSet = useMemo(() => new Set(selectedCols), [selectedCols]);

  if (!sheet) return null;

  const toggleCol = (colId: string) => {
    setSelectedCols((prev) =>
      prev.includes(colId) ? prev.filter((id) => id !== colId) : [...prev, colId]
    );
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
          <p className="truncate font-medium">表 · {sheet.alias}</p>
          <ModalFieldPicker
            label="判定字段"
            items={fieldItems}
            selectedIds={selectedSet}
            search={colSearch}
            onSearchChange={setColSearch}
            onToggle={toggleCol}
            onSelectAll={() => {
              setSelectedCols(sheet.columns.map((c) => c.colId));
            }}
            onClearAll={() => {
              setSelectedCols([]);
            }}
            disabled={busy}
          />

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="font-medium opacity-85">保留策略</div>
              <SwissSelect
                ariaLabel="保留策略"
                value={keepStrategy}
                onChange={setKeepStrategy}
                options={[
                  { value: "first" as const, label: "保留首行" },
                  { value: "last" as const, label: "保留末行" },
                ]}
                disabled={busy}
                className="w-full"
              />
            </div>

            <div className="space-y-1.5">
              <div className="font-medium opacity-85">输出方式</div>
              <SwissSelect
                ariaLabel="输出方式"
                value={outputMode}
                onChange={setOutputMode}
                options={[
                  { value: "new_sheet" as const, label: "生成新建表" },
                  { value: "replace_current" as const, label: "覆盖当前表" },
                ]}
                disabled={busy}
                className="w-full"
              />
            </div>
          </div>

          <label className="inline-flex items-center gap-2 cursor-pointer text-xs">
            <input
              type="checkbox"
              checked={exportDuplicatesSheet}
              onChange={(e) => setExportDuplicatesSheet(e.target.checked)}
            />
            <span>输出删除行</span>
          </label>
        </div>

        <div
          className="px-5 py-3 border-t flex items-center justify-end gap-2"
          style={{ borderColor: "var(--swiss-rule)" }}
        >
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
    </ModalShell>
  );
};
