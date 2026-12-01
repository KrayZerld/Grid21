import React, { useEffect, useRef } from "react";

interface FloatingEditorProps {
  x: number;
  y: number;
  width: number;
  height: number;
  value: string;
  onChange: (val: string) => void;
  onCommit: (moveDir: "down" | "right" | "none") => void;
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
      onBlur={() => onCommit("none")}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          onCommit("down");
        } else if (e.key === "Tab") {
          e.preventDefault();
          onCommit("right");
        } else if (e.key === "Escape") {
          e.preventDefault();
          onCancel();
        }
      }}
      className="absolute z-30 px-2 text-[13.5px] outline-none shadow-md"
      style={{
        left: x,
        top: y,
        width: Math.max(width, 120),
        height,
        backgroundColor: "var(--md-surface-container-lowest)",
        color: "var(--md-on-surface)",
        border: "2px solid var(--md-primary)",
        borderRadius: 4,
      }}
    />
  );
};
