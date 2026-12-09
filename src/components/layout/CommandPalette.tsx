import React, { useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { useCommandItems, type CommandItem } from "./useCommandItems";

const CommandPaletteBody: React.FC = () => {
  const setOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);
  const allItems = useCommandItems();

  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      // 未输入关键字时优先展示高频操作、视图与表切换（避免上百列把操作挤到底部）
      return allItems.filter((item) => item.group !== "定位列");
    }
    return allItems.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        (item.sublabel?.toLowerCase().includes(q) ?? false) ||
        item.group.toLowerCase().includes(q)
    );
  }, [allItems, query]);

  useEffect(() => {
    setCursor(0);
  }, [query]);

  useEffect(() => {
    itemRefs.current[cursor]?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  const executeItem = (item: CommandItem | undefined) => {
    if (!item) return;
    setOpen(false);
    void item.run();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/35 flex items-start justify-center pt-[12vh] px-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        className="g21-modal w-[clamp(420px,46vw,780px)] max-w-[calc(100vw-2rem)] rounded-[6px] overflow-hidden flex flex-col"
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") {
            e.preventDefault();
            setOpen(false);
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            setCursor((c) => (filtered.length === 0 ? 0 : (c + 1) % filtered.length));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setCursor((c) =>
              filtered.length === 0 ? 0 : (c - 1 + filtered.length) % filtered.length
            );
          } else if (e.key === "Enter") {
            e.preventDefault();
            executeItem(filtered[cursor]);
          }
        }}
      >
        <div
          className="h-11 px-3.5 border-b flex items-center gap-2.5"
          style={{
            backgroundColor: "var(--md-surface-container-lowest)",
            borderColor: "var(--md-outline-variant)",
          }}
        >
          <Search className="w-4 h-4 shrink-0" style={{ color: "var(--md-primary)" }} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="输入命令、工作表名或列名快速跳转..."
            className="flex-1 min-w-0 bg-transparent outline-none text-[13.5px]"
            style={{ color: "var(--md-on-surface)" }}
          />
          <kbd className="g21-kbd">ESC</kbd>
        </div>

        <div className="max-h-[min(56vh,480px)] overflow-y-auto p-1.5 space-y-0.5">
          {filtered.length === 0 ? (
            <div
              className="py-8 text-center text-xs"
              style={{ color: "var(--md-on-surface-variant)" }}
            >
              未找到匹配「{query}」的命令、表或列
            </div>
          ) : (
            filtered.map((item, idx) => {
              const active = idx === cursor;
              const prevGroup = idx > 0 ? filtered[idx - 1].group : null;
              const showGroupHeader = item.group !== prevGroup;
              return (
                <React.Fragment key={item.id}>
                  {showGroupHeader && (
                    <div className="px-2 pt-2 pb-1 first:pt-1 g21-section-label">
                      {item.group}
                    </div>
                  )}
                  <button
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    type="button"
                    onMouseEnter={() => setCursor(idx)}
                    onClick={() => executeItem(item)}
                    className="w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-[4px] text-left cursor-pointer transition-colors"
                    style={
                      active
                        ? {
                            backgroundColor: "var(--md-primary-container)",
                            color: "var(--md-on-primary-container)",
                          }
                        : { color: "var(--md-on-surface)" }
                    }
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="shrink-0"
                        style={{
                          color: active
                            ? "var(--md-primary)"
                            : "var(--md-on-surface-variant)",
                        }}
                      >
                        {item.icon}
                      </span>
                      <span className="truncate text-[13px] font-medium">{item.label}</span>
                      {item.sublabel && (
                        <span className="truncate text-[11.5px] font-mono opacity-65">
                          {item.sublabel}
                        </span>
                      )}
                    </div>
                    {item.shortcut && <kbd className="g21-kbd shrink-0">{item.shortcut}</kbd>}
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div
          className="h-7 px-3 border-t flex items-center justify-between text-[11px]"
          style={{
            backgroundColor: "var(--md-surface-container)",
            borderColor: "var(--md-outline-variant)",
            color: "var(--md-on-surface-variant)",
          }}
        >
          <span>输入列名可直接横向滚动定位</span>
          <div className="flex items-center gap-2 font-mono">
            <span>↑↓ 选择</span>
            <span>↵ 执行</span>
          </div>
        </div>
      </div>
    </div>
  );
};

// 薄外壳隔离：面板关闭时零订阅、零重渲染
export const CommandPalette: React.FC = () => {
  const isOpen = useWorkspaceStore((s) => s.commandPaletteOpen);
  if (!isOpen) return null;
  return <CommandPaletteBody />;
};
