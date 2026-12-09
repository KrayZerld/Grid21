import React, { useState } from "react";
import { AlertTriangle } from "lucide-react";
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
      setHeavyOpPrompt(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
      <div className="g21-modal w-full max-w-md rounded-[6px] p-5 space-y-4 text-[13px]">
        <div className="flex items-start gap-3">
          <div
            className="w-8 h-8 rounded-[5px] border flex items-center justify-center shrink-0"
            style={{
              backgroundColor: "var(--md-error-container)",
              borderColor: "color-mix(in srgb, var(--md-error) 30%, transparent)",
              color: "var(--md-on-error-container)",
            }}
          >
            <AlertTriangle className="w-4 h-4" />
          </div>
          <div className="space-y-1">
            <h3 className="text-[14.5px] font-semibold">{heavyOpPrompt.title}</h3>
            <p className="text-[12.5px] leading-relaxed opacity-80">{heavyOpPrompt.description}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button
            onClick={() => setHeavyOpPrompt(null)}
            disabled={busy}
            className="g21-btn-secondary px-3.5 h-8 rounded-[4px] text-[12.5px] font-medium cursor-pointer"
          >
            取消
          </button>

          {heavyOpPrompt.isActiveViewBlock && extractHandler && (
            <button
              onClick={() => void runAction(extractHandler)}
              disabled={busy}
              className="g21-btn-secondary px-3.5 h-8 rounded-[4px] text-[12.5px] font-medium cursor-pointer"
            >
              提取筛选结果
            </button>
          )}

          <button
            onClick={() => runAction(heavyOpPrompt.onConfirm)}
            disabled={busy}
            className="g21-btn-primary px-4 h-8 rounded-[4px] text-[12.5px] font-medium cursor-pointer disabled:opacity-50"
          >
            {busy
              ? "执行中..."
              : heavyOpPrompt.isActiveViewBlock
              ? "清除筛选并继续"
              : "确认"}
          </button>
        </div>
      </div>
    </div>
  );
};
