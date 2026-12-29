import React, { useMemo, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { api } from "../../api/tauri";
import { ModalShell, SwissRadioGroup, SwissSelect, SwissSwitch } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError } from "../../types/grid";
import { ModalFieldPicker } from "./ModalFieldPicker";

type TabMode = "split" | "concat";

const MAX_CONCAT_COLUMNS = 20;

const DELIMITER_PRESETS = [
  { label: "逗号 (,)", value: "," },
  { label: "短横 (-)", value: "-" },
  { label: "下划线 (_)", value: "_" },
  { label: "空格", value: " " },
  { label: "竖线 (|)", value: "|" },
  { label: "斜杠 (/)", value: "/" },
];

export const ColumnSplitConcatModal: React.FC = () => {
  const sheet = useWorkspaceStore((s) =>
    s.sheets.find((item) => item.sheetId === s.modalSheetId)
  );
  const modalColId = useWorkspaceStore((s) => s.modalColId);
  const focusCol = useWorkspaceStore((s) => s.selection.focusCol);
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const instance = useWorkspaceStore((s) => s.modalInstance);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const pushToast = useWorkspaceStore((s) => s.pushToast);

  const [tab, setTab] = useState<TabMode>("split");
  const [busy, setBusy] = useState(false);

  // 拆分列状态
  const [splitColId, setSplitColId] = useState<string>(
    () =>
      modalColId ??
      sheet?.columns[focusCol]?.colId ??
      sheet?.columns[0]?.colId ??
      ""
  );
  const [splitDelimiter, setSplitDelimiter] = useState(",");
  const [maxParts, setMaxParts] = useState(2);
  const [overflowMode, setOverflowMode] = useState<"merge_last" | "drop">("merge_last");

  // 合并列状态
  const [selectedColIds, setSelectedColIds] = useState<string[]>(() => {
    if (!sheet) return [];
    const cols = sheet.columns;
    const first = cols[focusCol]?.colId ?? cols[0]?.colId;
    const second = cols.find((c) => c.colId !== first)?.colId;
    return [first, second].filter((id): id is string => Boolean(id));
  });
  const [colSearch, setColSearch] = useState("");
  const [concatDelimiter, setConcatDelimiter] = useState("-");
  const [skipEmpty, setSkipEmpty] = useState(true);
  const [outputName, setOutputName] = useState("合并列");

  const fieldItems = useMemo(
    () =>
      (sheet?.columns ?? []).map((c) => ({
        id: c.colId,
        name: c.name,
        dataType: c.dataType,
      })),
    [sheet]
  );

  const selectedSet = useMemo(() => new Set(selectedColIds), [selectedColIds]);

  if (!sheet) return null;

  const colMap = new Map(sheet.columns.map((c) => [c.colId, c]));

  const toggleConcatCol = (colId: string) => {
    if (!selectedSet.has(colId) && selectedColIds.length >= MAX_CONCAT_COLUMNS) {
      pushToast("warning", `最多同时合并 ${MAX_CONCAT_COLUMNS} 列`);
      return;
    }
    setSelectedColIds((prev) =>
      prev.includes(colId) ? prev.filter((id) => id !== colId) : [...prev, colId]
    );
  };

  const selectAllConcatCols = () => {
    const next = [...selectedColIds];
    for (const { colId } of sheet.columns) {
      if (selectedSet.has(colId)) continue;
      if (next.length >= MAX_CONCAT_COLUMNS) {
        pushToast("warning", `最多同时合并 ${MAX_CONCAT_COLUMNS} 列`);
        break;
      }
      next.push(colId);
    }
    setSelectedColIds(next);
  };

  const moveConcatCol = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= selectedColIds.length) return;
    setSelectedColIds((prev) => {
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(nextIdx, 0, item);
      return next;
    });
  };

  const handleConfirm = async () => {
    if (busy) return;
    if (tab === "split") {
      if (!splitColId) {
        pushToast("warning", "请选择要拆分的列");
        return;
      }
      if (!splitDelimiter) {
        pushToast("warning", "分隔符不能为空");
        return;
      }
      const parts = Math.max(2, Math.min(20, Math.floor(maxParts || 2)));
      setBusy(true);
      try {
        const res = await api.splitColumn({
          sheetId: sheet.sheetId,
          colId: splitColId,
          delimiter: splitDelimiter,
          maxParts: parts,
          overflowMode,
        });
        upsertSheet(res.sheet);
        pushToast(
          "success",
          `拆分完成：新增 ${res.newColIds.length} 列（${res.elapsedMs.toFixed(0)} ms）`
        );
        useWorkspaceStore.getState().closeModalIfCurrent(instance);
      } catch (e) {
        pushToast("error", formatError(e).message);
      } finally {
        setBusy(false);
      }
      return;
    }

    if (selectedColIds.length < 2) {
      pushToast("warning", "请至少选择 2 列进行合并");
      return;
    }
    const targetName = outputName.trim();
    if (!targetName) {
      pushToast("warning", "请输入新列名");
      return;
    }
    setBusy(true);
    try {
      const res = await api.concatColumns({
        sheetId: sheet.sheetId,
        colIds: selectedColIds,
        delimiter: concatDelimiter,
        skipEmpty,
        outputName: targetName,
      });
      upsertSheet(res.sheet);
      pushToast("success", `合并完成：新增列「${targetName}」（${res.elapsedMs.toFixed(0)} ms）`);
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
      eyebrow={`SPLIT / CONCAT · ${sheet.alias}`}
      maxWidthClassName="max-w-2xl"
    >
      <div className="flex flex-col max-h-[calc(100vh-5rem)]">
        <div className="px-5 py-4 divide-y divide-[var(--swiss-rule)] overflow-y-auto text-[12.5px]">
          <section className="pb-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
              <span>01 · MODE</span>
              <span className="tracking-[0.12em]">
                {tab === "split" ? "SPLIT COLUMN" : "CONCAT COLUMNS"}
              </span>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium text-[var(--swiss-ink-secondary)]">
                操作模式
              </span>
              <SwissRadioGroup
                value={tab}
                onChange={setTab}
                ariaLabel="拆合模式"
                options={[
                  { value: "split", label: "拆分列" },
                  { value: "concat", label: "合并多列" },
                ]}
              />
            </div>
          </section>

          <section className="pt-4 space-y-3.5">
            <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
              <span>02 · CONFIG</span>
              <span className="tracking-[0.12em] tabular-nums">
                {tab === "split" ? `MAX ${maxParts} PARTS` : `${selectedColIds.length} SELECTED`}
              </span>
            </div>

            {tab === "split" ? (
              <div className="space-y-3.5">
                <div className="space-y-1.5">
                  <div className="font-medium text-xs text-[var(--swiss-ink-secondary)]">目标列</div>
                  <SwissSelect
                    ariaLabel="拆分目标列"
                    size="sm"
                    value={splitColId}
                    onChange={setSplitColId}
                    options={sheet.columns.map((c) => ({
                      value: c.colId,
                      label: `${c.name} (${c.dataType})`,
                    }))}
                    disabled={busy}
                    className="w-full"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="font-medium text-xs text-[var(--swiss-ink-secondary)]">分隔符</div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {DELIMITER_PRESETS.map((p) => (
                      <button
                        key={p.value}
                        type="button"
                        disabled={busy}
                        onClick={() => setSplitDelimiter(p.value)}
                        className={`px-2 h-7 rounded-[3px] border text-xs cursor-pointer transition-colors ${
                          splitDelimiter === p.value
                            ? "border-[var(--swiss-accent)] bg-[var(--swiss-accent-soft)] text-[var(--grid-accent-ink)] font-medium"
                            : "border-[var(--swiss-rule)] bg-[var(--swiss-surface)] hover:bg-[var(--swiss-hover)]"
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                    <input
                      value={splitDelimiter}
                      onChange={(e) => setSplitDelimiter(e.target.value)}
                      placeholder="自定义"
                      disabled={busy}
                      className="swiss-field w-24 h-7 rounded-[3px] px-2 font-mono text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <label className="space-y-1.5">
                    <div className="font-medium text-xs text-[var(--swiss-ink-secondary)]">
                      拆分列数 (2~20)
                    </div>
                    <input
                      type="number"
                      min={2}
                      max={20}
                      value={maxParts}
                      onChange={(e) => setMaxParts(Number(e.target.value) || 2)}
                      disabled={busy}
                      className="swiss-field w-full h-7 rounded-[3px] px-2.5 font-mono text-xs tabular-nums"
                    />
                  </label>

                  <div className="space-y-1.5">
                    <div className="font-medium text-xs text-[var(--swiss-ink-secondary)]">
                      超出段处理
                    </div>
                    <SwissSelect
                      ariaLabel="超出段处理"
                      size="sm"
                      value={overflowMode}
                      onChange={setOverflowMode}
                      options={[
                        { value: "merge_last", label: "合并至最后一列" },
                        { value: "drop", label: "丢弃超出部分" },
                      ]}
                      disabled={busy}
                      className="w-full"
                    />
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-3.5">
                <ModalFieldPicker
                  label="选择要合并的列 (至少 2 列)"
                  items={fieldItems}
                  selectedIds={selectedSet}
                  search={colSearch}
                  onSearchChange={setColSearch}
                  onToggle={toggleConcatCol}
                  onSelectAll={selectAllConcatCols}
                  onClearAll={() => setSelectedColIds([])}
                  disabled={busy}
                />

                {selectedColIds.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-xs font-medium text-[var(--swiss-ink-secondary)]">
                      合并顺序 ({selectedColIds.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5 p-2 rounded-[4px] border border-[var(--swiss-rule)] bg-[var(--swiss-surface-alt)]">
                      {selectedColIds.map((id, idx) => (
                        <span
                          key={id}
                          className="inline-flex items-center gap-1 pl-2 pr-1 h-6 rounded-[3px] border border-[var(--swiss-rule)] bg-[var(--swiss-bg)] text-xs"
                        >
                          <span className="truncate max-w-28">{colMap.get(id)?.name ?? id}</span>
                          <button
                            type="button"
                            disabled={busy || idx === 0}
                            onClick={() => moveConcatCol(idx, -1)}
                            className="w-4 h-4 inline-flex items-center justify-center rounded-[2px] hover:bg-[var(--swiss-hover)] disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowUp className="w-2.5 h-2.5" />
                          </button>
                          <button
                            type="button"
                            disabled={busy || idx === selectedColIds.length - 1}
                            onClick={() => moveConcatCol(idx, 1)}
                            className="w-4 h-4 inline-flex items-center justify-center rounded-[2px] hover:bg-[var(--swiss-hover)] disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowDown className="w-2.5 h-2.5" />
                          </button>
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <label className="space-y-1.5">
                    <div className="font-medium text-xs text-[var(--swiss-ink-secondary)]">连接符</div>
                    <input
                      value={concatDelimiter}
                      onChange={(e) => setConcatDelimiter(e.target.value)}
                      placeholder="如 - 或空格"
                      disabled={busy}
                      className="swiss-field w-full h-8 rounded-[3px] px-2.5 font-mono text-xs"
                    />
                  </label>

                  <label className="space-y-1.5">
                    <div className="font-medium text-xs text-[var(--swiss-ink-secondary)]">新列名</div>
                    <input
                      value={outputName}
                      onChange={(e) => setOutputName(e.target.value)}
                      placeholder="合并列"
                      disabled={busy}
                      className="swiss-field w-full h-8 rounded-[3px] px-2.5 text-xs"
                    />
                  </label>
                </div>

                <div className="flex items-center justify-between py-1">
                  <span className="text-xs font-medium text-[var(--swiss-ink-secondary)]">
                    跳过空值与空文本
                  </span>
                  <SwissSwitch
                    checked={skipEmpty}
                    onToggle={() => setSkipEmpty((v) => !v)}
                    ariaLabel="跳过空值与空文本"
                  />
                </div>
              </div>
            )}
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
            disabled={
              busy ||
              (tab === "split" ? !splitColId || !splitDelimiter : selectedColIds.length < 2 || !outputName.trim())
            }
            onClick={() => void handleConfirm()}
            className="swiss-btn-primary px-4 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer disabled:opacity-50"
          >
            {busy ? "处理中..." : "确认"}
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
