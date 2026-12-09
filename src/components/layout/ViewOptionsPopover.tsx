import React, { useEffect, useRef, useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { Tooltip } from "../common/Tooltip";

interface ViewOptionsPopoverProps {
  buttonClassName: string;
}

export const ViewOptionsPopover: React.FC<ViewOptionsPopoverProps> = ({ buttonClassName }) => {
  const showNullBadge = useWorkspaceStore((s) => s.showNullBadge);
  const setShowNullBadge = useWorkspaceStore((s) => s.setShowNullBadge);
  const rowHeight = useWorkspaceStore((s) => s.rowHeight);
  const setRowHeight = useWorkspaceStore((s) => s.setRowHeight);

  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative flex items-center" data-no-drag="true">
      <Tooltip label="视图显示选项">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className={buttonClassName}
          style={
            open || showNullBadge
              ? {
                  backgroundColor: "var(--md-surface-container-highest)",
                  color: showNullBadge ? "var(--md-primary)" : "var(--md-on-surface)",
                }
              : { color: "var(--md-on-surface-variant)" }
          }
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
        </button>
      </Tooltip>

      {open && (
        <div
          data-no-drag="true"
          onKeyDown={(e) => e.stopPropagation()}
          className="g21-popover absolute right-0 top-9 z-50 w-60 rounded-[6px] p-3 space-y-3 text-xs"
          style={{ color: "var(--md-on-surface)" }}
        >
          <div className="space-y-1.5">
            <div className="g21-section-label">表格行高密度</div>
            <div
              className="grid grid-cols-2 gap-1 p-0.5 rounded-[5px] border"
              style={{
                backgroundColor: "var(--md-surface-container)",
                borderColor: "var(--md-outline-variant)",
              }}
            >
              {[
                { value: 30 as const, label: "紧凑 30px" },
                { value: 36 as const, label: "舒适 36px" },
              ].map((opt) => {
                const active = rowHeight === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setRowHeight(opt.value)}
                    className="py-1 rounded-[3px] text-xs font-medium font-mono cursor-pointer transition-colors"
                    style={
                      active
                        ? {
                            backgroundColor: "var(--md-surface-container-lowest)",
                            color: "var(--md-primary)",
                            boxShadow: "inset 0 0 0 1px var(--md-outline-variant)",
                          }
                        : { color: "var(--md-on-surface-variant)" }
                    }
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div
            className="pt-2.5 border-t flex items-center justify-between gap-2"
            style={{ borderColor: "var(--md-outline-variant)" }}
          >
            <div className="space-y-0.5">
              <div className="font-medium">显示 NULL 徽章</div>
              <div className="text-[11px]" style={{ color: "var(--md-on-surface-variant)" }}>
                以弱化等宽标签标出空值单元格
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={showNullBadge}
              onClick={() => setShowNullBadge(!showNullBadge)}
              className="relative inline-flex items-center w-8 h-4.5 rounded-full transition-colors cursor-pointer shrink-0"
              style={{
                backgroundColor: showNullBadge
                  ? "var(--md-primary)"
                  : "var(--md-surface-container-highest)",
              }}
            >
              <span
                className="inline-block w-3 h-3 rounded-full bg-white transition-transform"
                style={{
                  transform: showNullBadge ? "translateX(17px)" : "translateX(3px)",
                }}
              />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
