import React, { useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { api } from "../../api/tauri";
import { ModalShell, SwissSelect, SwissSwitch } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError } from "../../types/grid";
import { ModalFieldPicker } from "./ModalFieldPicker";

const CONCAT_DELIMITERS = [
  { value: "-", label: "连字符 (-)" },
  { value: "_", label: "下划线 (_)" },
  { value: " ", label: "空格" },
  { value: "", label: "无分隔符（直接拼接）" },
  { value: "/", label: "斜杠 (/)" },
  { value: ",", label: "逗号 (,)" },
  { value: "__custom__", label: "自定义分隔符…" },
] as const;

export const ConcatColumnsModal: React.FC = () => {
  const sheet = useWorkspaceStore((s) =>
    s.sheets.find((item) => item.sheetId === s.modalSheetId)
  );
  const initialColId = useWorkspaceStore((s) => s.modalColId);
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const instance = useWorkspaceStore((s) => s.modalInstance);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const pushToast = useWorkspaceStore((s) => s.pushToast);

  const [selectedCols, setSelectedCols] = useState<string[]>(() => {
    if (!sheet) return [];
    const initial: string[] = [];
    if (initialColId && sheet.columns.some((c) => c.colId === initialColId)) {
      initial.push(initialColId);
    }
    for (const c of sheet.columns) {
      if (initial.length >= 2) break;
      if (!initial.includes(c.colId)) initial.push(c.colId);
    }
    return initial;
  });
  const [colSearch, setColSearch] = useState("");
  const [delimPreset, setDelimPreset] = useState<string>("-");
  const [customDelim, setCustomDelim] = useState("");
  const [skipEmpty, setSkipEmpty] = useState(true);
  const [outputName, setOutputName] = useState("合并列");
  const [busy, setBusy] = useState(false);
  const opIdRef = useRef<string | null>(null);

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
  const colNameMap = useMemo(
    () => new Map((sheet?.columns ?? []).map((c) => [c.colId, c.name])),
    [sheet]
  );

  if (!sheet) return null;

  const effectiveDelimiter = delimPreset === "__custom__" ? customDelim : delimPreset;

  const toggleCol = (colId: string) => {
    setSelectedCols((prev) => {
      if (prev.includes(colId)) return prev.filter((id) => id !== colId);
      if (prev.length >= 20) {
        pushToast("warning", "最多同时拼接 20 列");
        return prev;
      }
      return [...prev, colId];
    });
  };

  const moveCol = (index: number, delta: -1 | 1) => {
    setSelectedCols((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const handleCancelOp = () => {
    if (opIdRef.current) {
      void api.cancelOperation(opIdRef.current).catch(() => {});
    }
  };

  const handleRun = async () => {
    if (selectedCols.length < 2) {
      pushToast("warning", "请至少选择 2 列进行拼接");
      return;
    }
    if (!outputName.trim()) {
      pushToast("warning", "请输入新列名称");
      return;
    }
    const operationId = `concat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    opIdRef.current = operationId;
    setBusy(true);
    try {
      const res = await api.concatColumns({
        operationId,
        sheetId: sheet.sheetId,
        colIds: selectedCols,
        delimiter: effectiveDelimiter,
        skipEmpty,
        outputName: outputName.trim(),
      });
      upsertSheet(res.sheet, false);
      pushToast(
        "success",
        `已拼接 ${selectedCols.length} 列生成新列（耗时 ${res.elapsedMs.toFixed(0)} ms）`
      );
      useWorkspaceStore.getState().closeModalIfCurrent(instance);
    } catch (e) {
      const parsed = formatError(e);
      if (parsed.code === "QUERY_INTERRUPTED") {
        pushToast("info", "已取消拼列操作");
      } else {
        pushToast("error", parsed.message);
      }
    } finally {
      opIdRef.current = null;
      setBusy(false);
    }
  };

  return (
    <ModalShell
      open
      onClose={() => {
        if (!busy) setActiveModal(null);
      }}
      eyebrow="CONCAT COLUMNS"
      maxWidthClassName="max-w-2xl"
    >
      <div className="flex flex-col max-h-[calc(100vh-5rem)]">
        <div className="p-5 space-y-4 overflow-y-auto text-[13px]">
          <div className="space-y-1">
            <p className="truncate font-medium">多列拼接 · {sheet.alias}</p>
            <p className="text-[12px] text-[var(--swiss-ink-muted)]">
              按选定顺序将 2~20 列拼接为一个新文本列（追加至末列），执行后将清空当前表撤销记录。
            </p>
          </div>

          <ModalFieldPicker
            label="选择拼接列 (2~20)"
            items={fieldItems}
            selectedIds={selectedSet}
            search={colSearch}
            onSearchChange={setColSearch}
            onToggle={toggleCol}
            onSelectAll={() => {
              setSelectedCols((prev) => {
                const next = [...prev];
                for (const col of sheet.columns) {
                  if (next.length >= 20) break;
                  if (!next.includes(col.colId)) next.push(col.colId);
                }
                return next;
              });
              if (sheet.columns.length > 20) {
                pushToast("info", "已保留已选列顺序，并补齐至最多 20 列上限");
              }
            }}
            onClearAll={() => setSelectedCols([])}
            disabled={busy}
          />

          {selectedCols.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[12px] font-medium opacity-85">拼接顺序</div>
              <div className="flex flex-wrap gap-1.5 p-2 rounded-[4px] border border-[var(--swiss-rule)] bg-[var(--swiss-surface-alt)]">
                {selectedCols.map((id, idx) => (
                  <span
                    key={id}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[3px] border border-[var(--swiss-rule-strong)] bg-[var(--swiss-surface)] text-[11.5px]"
                  >
                    <span className="font-mono text-[10px] text-[var(--swiss-ink-muted)]">
                      {idx + 1}.
                    </span>
                    <span className="max-w-[120px] truncate">{colNameMap.get(id) ?? id}</span>
                    <button
                      type="button"
                      disabled={busy || idx === 0}
                      onClick={() => moveCol(idx, -1)}
                      aria-label="前移"
                      className="p-0.5 hover:text-[var(--swiss-accent)] disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowUp className="w-2.5 h-2.5 -rotate-90" />
                    </button>
                    <button
                      type="button"
                      disabled={busy || idx === selectedCols.length - 1}
                      onClick={() => moveCol(idx, 1)}
                      aria-label="后移"
                      className="p-0.5 hover:text-[var(--swiss-accent)] disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowDown className="w-2.5 h-2.5 -rotate-90" />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="text-[12px] font-medium opacity-85">分隔符</div>
              <SwissSelect
                ariaLabel="拼接分隔符"
                value={delimPreset}
                onChange={setDelimPreset}
                options={CONCAT_DELIMITERS.map((d) => ({ value: d.value, label: d.label }))}
                disabled={busy}
                className="w-full"
              />
              {delimPreset === "__custom__" && (
                <input
                  value={customDelim}
                  onChange={(e) => setCustomDelim(e.target.value)}
                  disabled={busy}
                  placeholder="输入自定义分隔符"
                  className="swiss-input w-full h-8 px-2.5 text-[12.5px] font-mono rounded-[4px]"
                />
              )}
            </div>

            <div className="space-y-1.5">
              <div className="text-[12px] font-medium opacity-85">输出列名</div>
              <input
                value={outputName}
                onChange={(e) => setOutputName(e.target.value)}
                disabled={busy}
                placeholder="合并列"
                className="swiss-input w-full h-8 px-2.5 text-[12.5px] rounded-[4px]"
              />
            </div>
          </div>

          <div className="flex items-center justify-between pt-1">
            <div>
              <div className="text-[12.5px] font-medium">跳过空值与空串</div>
              <div className="text-[11.5px] text-[var(--swiss-ink-muted)]">
                关闭时保留分隔符位置（如 A--C）
              </div>
            </div>
            <SwissSwitch
              checked={skipEmpty}
              onToggle={() => setSkipEmpty((prev) => !prev)}
              disabled={busy}
              ariaLabel="跳过空值与空串"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-[var(--swiss-rule)]">
          {busy ? (
            <button
              type="button"
              onClick={handleCancelOp}
              className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer"
            >
              取消任务
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setActiveModal(null)}
              className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer"
            >
              取消
            </button>
          )}
          <button
            type="button"
            disabled={busy || selectedCols.length < 2 || !outputName.trim()}
            onClick={() => void handleRun()}
            className="swiss-btn-primary px-4 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer disabled:opacity-40"
          >
            {busy ? "拼接中…" : "确认拼接"}
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
