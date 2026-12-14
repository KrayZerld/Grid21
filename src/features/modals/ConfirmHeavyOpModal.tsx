import React, { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { ModalShell } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError } from "../../types/grid";

export const ConfirmHeavyOpModal: React.FC = () => {
  const heavyOpPrompt = useWorkspaceStore((s) => s.heavyOpPrompt);
  const setHeavyOpPrompt = useWorkspaceStore((s) => s.setHeavyOpPrompt);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const [busy, setBusy] = useState(false);

  if (!heavyOpPrompt) return null;

  const extractHandler = heavyOpPrompt.onExtractNewSheet;

  const runAction = async (fn: () => Promise<void> | void) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      pushToast("error", formatError(err).message);
    } finally {
      setBusy(false);
      if (useWorkspaceStore.getState().heavyOpPrompt === heavyOpPrompt) {
        setHeavyOpPrompt(null);
      }
    }
  };

  return (
    <ModalShell
      open={Boolean(heavyOpPrompt)}
      onClose={() => {
        if (!busy) setHeavyOpPrompt(null);
      }}
      eyebrow="CONFIRM OPERATION"
      maxWidthClassName="max-w-md"
    >
      <div className="max-h-[calc(100vh-5rem)] overflow-y-auto p-5 space-y-4 text-[13px]">
        <div className="flex items-start gap-3">
          <div
            className="w-8 h-8 rounded-[5px] border flex items-center justify-center shrink-0"
            style={{
              backgroundColor: "var(--swiss-danger-soft)",
              borderColor: "color-mix(in srgb, var(--swiss-danger) 30%, transparent)",
              color: "var(--swiss-danger-ink)",
            }}
          >
            <AlertTriangle className="w-4 h-4" />
          </div>
          <div role="alert" className="min-w-0 space-y-1 break-words">
            <h3 className="break-words text-[14.5px] font-semibold">{heavyOpPrompt.title}</h3>
            <p className="text-[12.5px] leading-relaxed opacity-80">
              {heavyOpPrompt.description}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button
            autoFocus
            onClick={() => setHeavyOpPrompt(null)}
            disabled={busy}
            className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer"
          >
            取消
          </button>

          {heavyOpPrompt.onExport && (
            <button
              onClick={() => {
                setHeavyOpPrompt(null);
                heavyOpPrompt.onExport?.();
              }}
              disabled={busy}
              className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer"
            >
              先去导出
            </button>
          )}

          {heavyOpPrompt.isActiveViewBlock && extractHandler && (
            <button
              onClick={() => void runAction(extractHandler)}
              disabled={busy}
              className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer"
            >
              提取筛选结果
            </button>
          )}

          <button
            onClick={() => runAction(heavyOpPrompt.onConfirm)}
            disabled={busy}
            className="swiss-btn-primary px-4 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer disabled:opacity-50"
          >
            {busy
              ? "执行中..."
              : heavyOpPrompt.confirmLabel ??
                (heavyOpPrompt.isActiveViewBlock ? "清除筛选并继续" : "确认")}
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
