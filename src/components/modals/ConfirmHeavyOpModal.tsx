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
    <div className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4">
      <div
        className="w-full max-w-md rounded-2xl border shadow-2xl p-5 space-y-4 text-[13px]"
        style={{
          backgroundColor: "var(--md-surface-container-low)",
          borderColor: "var(--grid-line)",
        }}
      >
        <div className="flex items-start gap-3">
          <div
            className="w-9 h-9 rounded-full flex items-center justify-center shrink-0"
            style={{
              backgroundColor: "var(--md-error-container)",
              color: "var(--md-on-error-container)",
            }}
          >
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <h3 className="text-[15px] font-semibold">{heavyOpPrompt.title}</h3>
            <p className="text-[13px] leading-relaxed opacity-80">{heavyOpPrompt.description}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button
            onClick={() => setHeavyOpPrompt(null)}
            disabled={busy}
            className="px-4 h-9 rounded-full text-[13px] font-medium cursor-pointer hover:bg-[var(--md-surface-container-highest)] transition-colors"
            style={{ backgroundColor: "var(--md-surface-container-high)" }}
          >
            取消
          </button>

          {heavyOpPrompt.isActiveViewBlock && extractHandler && (
            <button
              onClick={() => void runAction(extractHandler)}
              disabled={busy}
              className="px-4 h-9 rounded-full text-[13px] font-medium cursor-pointer hover:brightness-105"
              style={{
                backgroundColor: "var(--md-secondary-container)",
                color: "var(--md-on-secondary-container)",
              }}
            >
              提取筛选结果
            </button>
          )}

          <button
            onClick={() => runAction(heavyOpPrompt.onConfirm)}
            disabled={busy}
            className="px-5 h-9 rounded-full text-[13px] font-semibold cursor-pointer disabled:opacity-50 hover:brightness-105"
            style={{
              backgroundColor: "var(--md-primary)",
              color: "var(--md-on-primary)",
            }}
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
