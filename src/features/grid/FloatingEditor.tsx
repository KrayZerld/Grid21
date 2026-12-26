import React, { useEffect, useRef } from "react";
import { isFormulaInput } from "./cellEditing";

interface FloatingEditorProps {
  x: number;
  y: number;
  width: number;
  height: number;
  value: string;
  onChange: (val: string) => void;
  onCommit: (moveDir: "down" | "right" | "none", explicitSubmit?: boolean) => void;
  onCancel: () => void;
}

export const FloatingEditor: React.FC<FloatingEditorProps> = ({
  x,
  y,
  width,
  height,
  value,
  onChange,
  onCommit,
  onCancel,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = inputRef.current;
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, []);

  return (
    <input
      ref={inputRef}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={() => {
        if (isFormulaInput(value)) {
          onCancel();
        } else {
          onCommit("none", false);
        }
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === "Enter") {
          e.preventDefault();
          onCommit("down", true);
        } else if (e.key === "Tab") {
          e.preventDefault();
          if (isFormulaInput(value)) {
            onCancel();
          } else {
            onCommit("right", false);
          }
        } else if (e.key === "Escape") {
          e.preventDefault();
          onCancel();
        }
      }}
      className="absolute z-30 px-2 text-[13px] outline-none"
      style={{
        left: x,
        top: y,
        width: Math.max(width, 120),
        height,
        backgroundColor: "var(--swiss-bg)",
        color: "var(--swiss-ink)",
        border: "1.5px solid var(--swiss-accent)",
        boxShadow: "0 0 0 2px var(--swiss-focus-ring), 0 6px 16px -6px rgba(28,26,23,0.22)",
        borderRadius: 3,
      }}
    />
  );
};
