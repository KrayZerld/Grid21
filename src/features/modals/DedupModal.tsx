import React, { useMemo, useState } from "react";
import { api } from "../../api/tauri";
import { ModalShell } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError } from "../../types/grid";
import { ModalFieldPicker } from "./ModalFieldPicker";
import { ModalOutputSection } from "./ModalOutputSection";

export const DedupModal: React.FC = () => {
  const sheet = useWorkspaceStore((s) =>
    s.sheets.find((item) => item.sheetId === s.modalSheetId)
  );
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const instance = useWorkspaceStore((s) => s.modalInstance);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const pushToast = useWorkspaceStore((s) => s.pushToast);

  // 保留策略与输出删除行统一从持久化设置读取
  const keepStrategy = useWorkspaceStore((s) => s.dedupKeepStrategy);
  const exportDuplicatesSheet = useWorkspaceStore((s) => s.dedupExportDuplicates);

  const [selectedCols, setSelectedCols] = useState<string[]>(() =>
    sheet?.columns[0] ? [sheet.columns[0].colId] : []
  );
  const [colSearch, setColSearch] = useState("");
  const [outputMode, setOutputMode] = useState<"new_sheet" | "replace_current">("new_sheet");
  const [outputName, setOutputName] = useState("");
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
        outputSheetName: outputMode === "new_sheet" ? outputName.trim() || null : null,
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
      eyebrow={`DEDUPLICATE · ${sheet.alias}`}
      maxWidthClassName="max-w-2xl"
    >
      <div className="flex flex-col max-h-[calc(100vh-5rem)]">
        <div className="px-5 py-4 divide-y divide-[var(--swiss-rule)] overflow-y-auto text-[12.5px]">
          <section className="pb-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
              <span>01 · DEDUP KEYS</span>
              <span className="tracking-[0.12em] tabular-nums">
                {selectedCols.length} / {sheet.columns.length}
              </span>
            </div>

            <ModalFieldPicker
              label="判定字段"
              items={fieldItems}
              selectedIds={selectedSet}
              search={colSearch}
              onSearchChange={setColSearch}
              onToggle={toggleCol}
              onSelectAll={() => setSelectedCols(sheet.columns.map((c) => c.colId))}
              onClearAll={() => setSelectedCols([])}
              disabled={busy}
            />
          </section>

          <section className="pt-4 space-y-2">
            <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
              <span>02 · OUTPUT</span>
              <span className="tracking-[0.12em]">
                KEEP {keepStrategy.toUpperCase()}
                {exportDuplicatesSheet ? " · +DUPLICATES" : ""}
              </span>
            </div>

            <ModalOutputSection
              mode={outputMode}
              modeOptions={[
                { value: "new_sheet", label: "输出为新表" },
                { value: "replace_current", label: "覆盖当前表" },
              ]}
              onModeChange={setOutputMode}
              showNewSheetName={outputMode === "new_sheet"}
              outputName={outputName}
              onOutputNameChange={setOutputName}
              outputNamePlaceholder={`${sheet.alias}_dedup`}
              disabled={busy}
            />
          </section>
        </div>

        <div
          className="px-5 py-3 border-t flex items-center justify-end gap-2"
          style={{ borderColor: "var(--swiss-rule)" }}
        >
          <button
            type="button"
            disabled={busy}
            onClick={() => setActiveModal(null)}
            className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void handleRun()}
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
