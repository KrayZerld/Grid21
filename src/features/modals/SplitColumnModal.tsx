import React, { useRef, useState } from "react";
import { api } from "../../api/tauri";
import { ModalShell, SwissSelect } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError } from "../../types/grid";

const PRESET_DELIMITERS = [
  { value: ",", label: "逗号 (,)" },
  { value: "-", label: "连字符 (-)" },
  { value: "/", label: "斜杠 (/)" },
  { value: " ", label: "空格" },
  { value: "_", label: "下划线 (_)" },
  { value: "|", label: "竖线 (|)" },
  { value: "__custom__", label: "自定义分隔符…" },
] as const;

export const SplitColumnModal: React.FC = () => {
  const sheet = useWorkspaceStore((s) =>
    s.sheets.find((item) => item.sheetId === s.modalSheetId)
  );
  const colId = useWorkspaceStore((s) => s.modalColId);
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const instance = useWorkspaceStore((s) => s.modalInstance);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const pushToast = useWorkspaceStore((s) => s.pushToast);

  const column = sheet?.columns.find((c) => c.colId === colId) ?? sheet?.columns[0] ?? null;

  const [delimPreset, setDelimPreset] = useState<string>(",");
  const [customDelim, setCustomDelim] = useState("");
  const [maxPartsInput, setMaxPartsInput] = useState("2");
  const [overflowMode, setOverflowMode] = useState<"merge_last" | "drop">("merge_last");
  const [busy, setBusy] = useState(false);
  const opIdRef = useRef<string | null>(null);

  if (!sheet || !column) return null;

  const effectiveDelimiter = delimPreset === "__custom__" ? customDelim : delimPreset;
  const parsedParts = Number(maxPartsInput.trim());
  const isValidParts =
    maxPartsInput.trim() !== "" &&
    Number.isInteger(parsedParts) &&
    parsedParts >= 2 &&
    parsedParts <= 20;

  const handleCancelOp = () => {
    if (opIdRef.current) {
      void api.cancelOperation(opIdRef.current).catch(() => {});
    }
  };

  const handleRun = async () => {
    if (!effectiveDelimiter) {
      pushToast("warning", "分隔符不能为空");
      return;
    }
    if (!isValidParts) {
      pushToast("warning", "拆分列数必须为 2 ~ 20 之间的整数");
      return;
    }
    const operationId = `split-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    opIdRef.current = operationId;
    setBusy(true);
    try {
      const res = await api.splitColumn({
        operationId,
        sheetId: sheet.sheetId,
        colId: column.colId,
        delimiter: effectiveDelimiter,
        maxParts: parsedParts,
        overflowMode,
      });
      upsertSheet(res.sheet, false);
      pushToast(
        "success",
        `已将「${column.name}」拆分为 ${res.newColIds.length} 列（耗时 ${res.elapsedMs.toFixed(0)} ms）`
      );
      useWorkspaceStore.getState().closeModalIfCurrent(instance);
    } catch (e) {
      const parsed = formatError(e);
      if (parsed.code === "QUERY_INTERRUPTED") {
        pushToast("info", "已取消拆列操作");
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
      eyebrow="SPLIT COLUMN"
      maxWidthClassName="max-w-md"
    >
      <div className="p-5 space-y-4 text-[13px]">
        <div className="space-y-1">
          <div className="font-medium truncate">
            拆分列 · 「{column.name}」
          </div>
          <p className="text-[12px] text-[var(--swiss-ink-muted)]">
            将在原列右侧插入新列（{column.name}_1 …），此重操作不可撤销并会清空当前表撤销记录。
          </p>
        </div>

        <div className="space-y-1.5">
          <div className="text-[12px] font-medium opacity-85">字面分隔符</div>
          <SwissSelect
            ariaLabel="字面分隔符"
            value={delimPreset}
            onChange={setDelimPreset}
            options={PRESET_DELIMITERS.map((d) => ({ value: d.value, label: d.label }))}
            disabled={busy}
            className="w-full"
          />
          {delimPreset === "__custom__" && (
            <input
              value={customDelim}
              onChange={(e) => setCustomDelim(e.target.value)}
              disabled={busy}
              placeholder="输入自定义分隔符（支持多字符与空格）"
              className="swiss-input w-full h-8 px-2.5 text-[12.5px] font-mono rounded-[4px]"
            />
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <div className="text-[12px] font-medium opacity-85">拆分为几列 (2~20)</div>
            <input
              type="number"
              min={2}
              max={20}
              step={1}
              value={maxPartsInput}
              onChange={(e) => setMaxPartsInput(e.target.value)}
              disabled={busy}
              className="swiss-input w-full h-8 px-2.5 text-[12.5px] font-mono tabular-nums rounded-[4px]"
            />
            {!isValidParts && (
              <div className="text-[11px] text-[var(--swiss-danger-ink)]">
                请输入 2 ~ 20 的整数
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="text-[12px] font-medium opacity-85">超出片段处理</div>
            <SwissSelect
              ariaLabel="超出片段处理"
              value={overflowMode}
              onChange={setOverflowMode}
              options={[
                { value: "merge_last" as const, label: "合并至末列" },
                { value: "drop" as const, label: "丢弃超出部分" },
              ]}
              disabled={busy}
              className="w-full"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--swiss-rule)]">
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
            disabled={busy || !effectiveDelimiter || !isValidParts}
            onClick={() => void handleRun()}
            className="swiss-btn-primary px-4 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer disabled:opacity-40"
          >
            {busy ? "拆分中…" : "确认拆分"}
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
