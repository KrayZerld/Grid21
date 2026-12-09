import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

interface TooltipProps {
  label: string;
  side?: "top" | "bottom";
  delayMs?: number;
  children: React.ReactElement;
}

/**
 * 轻量极简主题 Tooltip（Portal 渲染防父级 overflow 裁切，150ms 瞬时浮现）
 */
export const Tooltip: React.FC<TooltipProps> = ({
  label,
  side = "bottom",
  delayMs = 150,
  children,
}) => {
  const wrapRef = useRef<HTMLSpanElement>(null);
  const timerRef = useRef<number | null>(null);
  const [pos, setPos] = useState<{ x: number; y: number; actualSide: "top" | "bottom" } | null>(
    null
  );

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const hide = () => {
    clearTimer();
    setPos(null);
  };

  const show = () => {
    if (!label) return;
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      const el = wrapRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      let actualSide = side;
      if (side === "bottom" && rect.bottom + 36 > window.innerHeight) {
        actualSide = "top";
      } else if (side === "top" && rect.top - 36 < 0) {
        actualSide = "bottom";
      }
      const centerX = rect.left + rect.width / 2;
      const clampedX = Math.max(44, Math.min(window.innerWidth - 44, centerX));
      const y = actualSide === "bottom" ? rect.bottom + 6 : rect.top - 6;
      setPos({ x: clampedX, y, actualSide });
    }, delayMs);
  };

  useEffect(() => clearTimer, []);

  return (
    <span
      ref={wrapRef}
      onMouseEnter={show}
      onMouseLeave={hide}
      onMouseDown={hide}
      className="inline-flex items-center"
    >
      {children}
      {pos &&
        createPortal(
          <div
            role="tooltip"
            className="fixed z-[9999] pointer-events-none px-2 py-1 rounded-[4px] border text-[11px] font-medium whitespace-nowrap"
            style={{
              left: pos.x,
              top: pos.y,
              transform:
                pos.actualSide === "bottom"
                  ? "translate(-50%, 0)"
                  : "translate(-50%, -100%)",
              backgroundColor: "var(--md-surface-container-lowest)",
              borderColor: "var(--md-outline-variant)",
              color: "var(--md-on-surface)",
              boxShadow: "var(--g21-shadow-popover)",
            }}
          >
            {label}
          </div>,
          document.body
        )}
    </span>
  );
};
