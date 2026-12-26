import React, { useEffect, useRef } from "react";
import { ColumnTypeBadge } from "../grid/ColumnTypeBadge";
import {
  FORMULA_TEMPLATES,
  type FormulaSuggestion,
  type FormulaTemplateSpec,
} from "./formulaCatalog";

interface FormulaCompletionPopoverProps {
  suggestions: FormulaSuggestion[];
  activeIndex: number;
  onHoverIndex: (index: number) => void;
  onSelect: (item: FormulaSuggestion) => void;
}

export const FormulaCompletionPopover: React.FC<FormulaCompletionPopoverProps> = ({
  suggestions,
  activeIndex,
  onHoverIndex,
  onSelect,
}) => {
  const activeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  if (suggestions.length === 0) return null;

  const colCount = suggestions.filter((s) => s.kind === "column").length;
  const fnCount = suggestions.length - colCount;

  return (
    <div
      className="swiss-popover absolute left-0 top-[calc(100%+4px)] z-50 w-[min(460px,calc(100vw-3rem))] rounded-[6px] overflow-hidden flex flex-col"
      id="formula-suggestions"
      role="listbox"
      aria-label="列公式补全建议"
      onMouseDown={(e) => e.preventDefault()}
    >
      <div
        className="px-2.5 py-1.5 border-b flex items-center justify-between text-[10.5px] font-mono"
        style={{
          backgroundColor: "var(--swiss-surface)",
          borderColor: "var(--swiss-rule)",
          color: "var(--swiss-ink-muted)",
        }}
      >
        <span>
          {colCount > 0 && fnCount > 0
            ? `列引用 (${colCount}) · 函数 (${fnCount})`
            : colCount > 0
              ? `列引用 (${colCount})`
              : `函数 (${fnCount})`}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="swiss-kbd">↑↓</span>
          <span className="swiss-kbd">Tab</span>
          <span>采纳</span>
          <span className="swiss-kbd">Esc</span>
          <span>关闭</span>
        </span>
      </div>

      <div className="max-h-60 overflow-y-auto p-1 space-y-0.5">
        {suggestions.map((item, idx) => {
          const active = idx === activeIndex;
          return (
            <button
              key={item.key}
              ref={active ? activeRef : undefined}
              type="button"
              id={`formula-option-${idx}`}
              tabIndex={-1}
              disabled={item.kind === "column" && item.disabled}
              role="option"
              aria-selected={active}
              onMouseEnter={() => { if (item.kind !== "column" || !item.disabled) onHoverIndex(idx); }}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect(item);
              }}
              className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-[3px] text-left cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 transition-colors ${
                active
                  ? "bg-[var(--swiss-accent-soft)] text-[var(--grid-accent-ink)]"
                  : "text-[var(--swiss-ink)] hover:bg-[var(--swiss-hover)]"
              }`}
            >
              {item.kind === "column" ? (
                <>
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className="font-mono text-[10px] px-1 py-0.5 rounded-[3px] shrink-0"
                      style={{
                        backgroundColor: "var(--swiss-surface-alt)",
                        color: "var(--swiss-ink-secondary)",
                      }}
                    >
                      COL
                    </span>
                    <span className="font-mono text-[12px] font-medium truncate">
                      [{item.name}]
                    </span>
                  </div>
                  {item.disabled ? (
                    <span className="text-[11px] shrink-0">列名含方括号，请先重命名</span>
                  ) : <ColumnTypeBadge dataType={item.dataType} />}
                </>
              ) : (
                <>
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className="font-mono text-[10px] px-1 py-0.5 rounded-[3px] shrink-0"
                      style={{
                        backgroundColor: "var(--swiss-surface-alt)",
                        color: "var(--swiss-accent)",
                      }}
                    >
                      fn
                    </span>
                    <span className="font-mono text-[12px] font-medium truncate">
                      {item.spec.signature}
                    </span>
                  </div>
                  <span
                    className="text-[11px] truncate max-w-[180px] shrink-0"
                    style={{ color: "var(--swiss-ink-secondary)" }}
                  >
                    {item.spec.description}
                  </span>
                </>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};

export function templateFocusIndex(key: string, index: number, count: number) {
  switch (key) {
    case "ArrowDown": return (index + 1) % count;
    case "ArrowUp": return (index + count - 1) % count;
    case "Home": return 0;
    case "End": return count - 1;
    default: return null;
  }
}

interface FormulaTemplatePopoverProps {
  onSelect: (tpl: FormulaTemplateSpec) => void;
  onClose: () => void;
}

export const FormulaTemplatePopover: React.FC<FormulaTemplatePopoverProps> = ({
  onSelect,
  onClose,
}) => {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
  }, []);

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (!ref.current?.parentElement?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("mousedown", onDocDown);
    return () => window.removeEventListener("mousedown", onDocDown);
  }, [onClose]);

  return (
    <div
      ref={ref}
      className="swiss-popover absolute left-0 top-[calc(100%+4px)] z-50 w-84 rounded-[6px] overflow-hidden flex flex-col"
      id="formula-templates"
      role="menu"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === "Escape" || e.key === "Tab") {
          if (e.key === "Escape") e.preventDefault();
          onClose();
          return;
        }
        const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
        const next = templateFocusIndex(e.key, items.indexOf(e.target as HTMLButtonElement), items.length);
        if (next !== null) {
          e.preventDefault();
          items[next]?.focus();
        }
      }}
      aria-label="常用列公式模板"
      onMouseDown={(e) => e.preventDefault()}
    >
      <div
        className="px-2.5 py-1.5 border-b flex items-center justify-between text-[10.5px] font-mono"
        style={{
          backgroundColor: "var(--swiss-surface)",
          borderColor: "var(--swiss-rule)",
          color: "var(--swiss-ink-muted)",
        }}
      >
        <span>常用列公式模板</span>
        <span>插入后回车即填整列</span>
      </div>

      <div className="max-h-72 overflow-y-auto p-1 space-y-0.5">
        {FORMULA_TEMPLATES.map((tpl) => (
          <button
            key={tpl.id}
            type="button"
            role="menuitem"
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onSelect(tpl)}
            className="w-full px-2 py-1.5 rounded-[3px] text-left focus-visible:bg-[var(--swiss-hover)] hover:bg-[var(--swiss-hover)] transition-colors cursor-pointer space-y-0.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-medium text-[var(--swiss-ink)]">
                {tpl.label}
              </span>
              <span
                className="text-[10.5px] truncate"
                style={{ color: "var(--swiss-ink-muted)" }}
              >
                {tpl.description}
              </span>
            </div>
            <div
              className="font-mono text-[11px] truncate"
              style={{ color: "var(--grid-accent-ink)" }}
            >
              {tpl.preview}
            </div>
          </button>
        ))}
      </div>
    </div>
  );
};
