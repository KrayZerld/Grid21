import React, { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, List, Plus, Search, X } from "lucide-react";
import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError } from "../../types/grid";
import { Tooltip } from "../common/Tooltip";

export const BottomBar: React.FC = () => {
  const sheets = useWorkspaceStore((s) => s.sheets);
  const activeSheetId = useWorkspaceStore((s) => s.activeSheetId);
  const setActiveSheetId = useWorkspaceStore((s) => s.setActiveSheetId);
  const setSheets = useWorkspaceStore((s) => s.setSheets);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const selectionStats = useWorkspaceStore((s) => s.selectionStats);
  const pushToast = useWorkspaceStore((s) => s.pushToast);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerSearch, setPickerSearch] = useState("");

  const tabsScrollRef = useRef<HTMLDivElement>(null);
  const tabElMapRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const pickerRef = useRef<HTMLDivElement>(null);
  const scrollTimerRef = useRef<number | null>(null);

  const [overflowState, setOverflowState] = useState({
    hasOverflow: false,
    canLeft: false,
    canRight: false,
  });

  const updateOverflow = useCallback(() => {
    const el = tabsScrollRef.current;
    if (!el) return;
    const hasOverflow = el.scrollWidth - el.clientWidth > 2;
    const canLeft = el.scrollLeft > 2;
    const canRight = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setOverflowState((prev) =>
      prev.hasOverflow === hasOverflow &&
      prev.canLeft === canLeft &&
      prev.canRight === canRight
        ? prev
        : { hasOverflow, canLeft, canRight }
    );
  }, []);

  useEffect(() => {
    updateOverflow();
    const el = tabsScrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(updateOverflow);
    ro.observe(el);
    return () => ro.disconnect();
  }, [sheets, updateOverflow]);

  // 当前激活 Sheet 变化时自动滚入可视区
  useEffect(() => {
    if (!activeSheetId) return;
    const tabEl = tabElMapRef.current.get(activeSheetId);
    if (tabEl) {
      tabEl.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "smooth" });
      if (scrollTimerRef.current !== null) window.clearTimeout(scrollTimerRef.current);
      scrollTimerRef.current = window.setTimeout(updateOverflow, 180);
    }
    return () => {
      if (scrollTimerRef.current !== null) {
        window.clearTimeout(scrollTimerRef.current);
        scrollTimerRef.current = null;
      }
    };
  }, [activeSheetId, sheets.length, updateOverflow]);

  // 原生 non-passive wheel 监听：避免 React 被动 onWheel 导致 preventDefault() 静默失效
  useEffect(() => {
    const el = tabsScrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (delta !== 0) {
        e.preventDefault();
        el.scrollLeft += delta;
        updateOverflow();
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [updateOverflow]);

  // 点击外部关闭工作表清单浮层
  useEffect(() => {
    if (!pickerOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setPickerOpen(false);
      }
    };
    window.addEventListener("mousedown", onDocDown);
    return () => window.removeEventListener("mousedown", onDocDown);
  }, [pickerOpen]);

  const scrollTabsBy = (delta: number) => {
    const el = tabsScrollRef.current;
    if (!el) return;
    el.scrollBy({ left: delta, behavior: "smooth" });
    if (scrollTimerRef.current !== null) window.clearTimeout(scrollTimerRef.current);
    scrollTimerRef.current = window.setTimeout(updateOverflow, 220);
  };

  const handleClose = async (e: React.MouseEvent, sheetId: string) => {
    e.stopPropagation();
    try {
      const remaining = await api.closeSheet(sheetId);
      setSheets(remaining);
    } catch (err) {
      pushToast("error", formatError(err).message);
    }
  };

  const commitRename = async () => {
    if (!renamingId) return;
    const id = renamingId;
    const text = renameText.trim();
    setRenamingId(null);
    if (!text) return;
    try {
      const updated = await api.renameSheet(id, text);
      upsertSheet(updated);
    } catch (err) {
      pushToast("error", formatError(err).message);
    }
  };

  const handleNewBlank = async () => {
    try {
      const sheet = await api.createBlankSheet(undefined, 100, 8);
      upsertSheet(sheet, true);
    } catch (err) {
      pushToast("error", formatError(err).message);
    }
  };

  const filteredSheets = pickerSearch.trim()
    ? sheets.filter((s) =>
        s.alias.toLowerCase().includes(pickerSearch.trim().toLowerCase())
      )
    : sheets;

  return (
    <footer
      className="h-9 px-2 flex items-center justify-between gap-2 border-t text-[13px] shrink-0 select-none"
      style={{
        backgroundColor: "var(--md-surface-container-low)",
        borderColor: "var(--grid-line)",
      }}
    >
      {/* 左侧多 Sheet 导航组 + 隐藏滚动条的可横滑标签轨道 + 固定新增按钮 */}
      <div className="flex items-center gap-1 h-full min-w-0 flex-1">
        {/* 表列表弹出器（多表时秒切） */}
        {sheets.length > 0 && (
          <div ref={pickerRef} className="relative flex items-center shrink-0">
            <Tooltip label={`所有表 (${sheets.length})`} side="top">
              <button
                onClick={() => {
                  setPickerOpen((v) => !v);
                  setPickerSearch("");
                }}
                className="inline-flex items-center gap-1 px-1.5 h-7 rounded-lg hover:bg-[var(--md-surface-container-highest)] transition-colors cursor-pointer"
                style={{
                  backgroundColor: pickerOpen
                    ? "var(--md-surface-container-highest)"
                    : "transparent",
                  color: "var(--md-on-surface-variant)",
                }}
              >
                <List className="w-3.5 h-3.5" />
                {sheets.length > 1 && (
                  <span className="text-[11px] font-mono opacity-80">{sheets.length}</span>
                )}
              </button>
            </Tooltip>

            {pickerOpen && (
              <div
                className="absolute bottom-10 left-0 z-50 w-64 rounded-2xl border shadow-2xl overflow-hidden flex flex-col"
                style={{
                  backgroundColor: "var(--md-surface-container-low)",
                  borderColor: "var(--grid-line)",
                  color: "var(--md-on-surface)",
                }}
              >
                <div
                  className="px-3 py-2 border-b flex items-center gap-2"
                  style={{ borderColor: "var(--grid-line)" }}
                >
                  <Search className="w-3.5 h-3.5 opacity-60 shrink-0" />
                  <input
                    autoFocus
                    value={pickerSearch}
                    onChange={(e) => setPickerSearch(e.target.value)}
                    placeholder={`搜索 ${sheets.length} 张表...`}
                    className="flex-1 min-w-0 bg-transparent outline-none text-[13px]"
                  />
                </div>
                <div className="max-h-72 overflow-y-auto p-1.5 space-y-0.5">
                  {filteredSheets.length === 0 ? (
                    <div className="py-4 text-center text-xs opacity-55">无匹配表</div>
                  ) : (
                    filteredSheets.map((s) => {
                      const active = s.sheetId === activeSheetId;
                      return (
                        <div
                          key={s.sheetId}
                          onClick={() => {
                            setActiveSheetId(s.sheetId);
                            setPickerOpen(false);
                          }}
                          className="group flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl cursor-pointer transition-colors hover:bg-[var(--md-surface-container-highest)]"
                          style={
                            active
                              ? {
                                  backgroundColor: "var(--md-primary-container)",
                                  color: "var(--md-on-primary-container)",
                                  fontWeight: 600,
                                }
                              : undefined
                          }
                        >
                          <span className="truncate flex-1 min-w-0">
                            {s.alias}
                            {s.isDirty ? " •" : ""}
                          </span>
                          <button
                            onClick={(e) => handleClose(e, s.sheetId)}
                            className="w-5 h-5 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-80 hover:opacity-100! hover:bg-black/15 dark:hover:bg-white/15 cursor-pointer shrink-0"
                            title="关闭"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 溢出时显现的左右滚屏微调按钮 */}
        {overflowState.hasOverflow && (
          <div className="flex items-center shrink-0">
            <button
              onClick={() => scrollTabsBy(-220)}
              disabled={!overflowState.canLeft}
              className="w-6 h-7 rounded-md flex items-center justify-center hover:bg-[var(--md-surface-container-highest)] disabled:opacity-25 disabled:cursor-default cursor-pointer transition-colors"
              title="向左滚动表标签"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              onClick={() => scrollTabsBy(220)}
              disabled={!overflowState.canRight}
              className="w-6 h-7 rounded-md flex items-center justify-center hover:bg-[var(--md-surface-container-highest)] disabled:opacity-25 disabled:cursor-default cursor-pointer transition-colors"
              title="向右滚动表标签"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Tab 横滑轨道（滚轮直滑 + 隐藏丑陋原生滚动条 + 边缘溢出渐隐提示） */}
        <div className="relative flex items-center h-full min-w-0 max-w-full overflow-hidden">
          {overflowState.canLeft && (
            <div
              className="pointer-events-none absolute left-0 top-0 bottom-0 w-5 z-10"
              style={{
                background:
                  "linear-gradient(to right, var(--md-surface-container-low), transparent)",
              }}
            />
          )}

          <div
            ref={tabsScrollRef}
            onScroll={updateOverflow}
            className="flex items-center gap-1 h-full overflow-x-auto no-scrollbar"
          >
            {sheets.map((s) => {
              const active = s.sheetId === activeSheetId;
              return (
                <div
                  key={s.sheetId}
                  ref={(node) => {
                    if (node) tabElMapRef.current.set(s.sheetId, node);
                    else tabElMapRef.current.delete(s.sheetId);
                  }}
                  onClick={() => setActiveSheetId(s.sheetId)}
                  onDoubleClick={() => {
                    setRenamingId(s.sheetId);
                    setRenameText(s.alias);
                  }}
                  className="group relative flex items-center gap-1.5 px-2.5 h-full cursor-pointer shrink-0 transition-colors rounded-b-md"
                  style={{
                    backgroundColor: active
                      ? "var(--md-surface-container-high)"
                      : "transparent",
                    color: active
                      ? "var(--md-on-surface)"
                      : "var(--md-on-surface-variant)",
                    fontWeight: active ? 600 : 400,
                  }}
                >
                  {active && (
                    <span
                      className="absolute top-0 left-1 right-1 h-[2px] rounded-full"
                      style={{ backgroundColor: "var(--md-primary)" }}
                    />
                  )}
                  {renamingId === s.sheetId ? (
                    <input
                      autoFocus
                      value={renameText}
                      onChange={(e) => setRenameText(e.target.value)}
                      onBlur={commitRename}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void commitRename();
                        if (e.key === "Escape") setRenamingId(null);
                      }}
                      className="w-28 px-1.5 py-0.5 rounded text-[13px] outline-none"
                      style={{
                        backgroundColor: "var(--md-surface-container-lowest)",
                        color: "var(--md-on-surface)",
                      }}
                    />
                  ) : (
                    <span className="max-w-44 truncate">
                      {s.alias}
                      {s.isDirty ? " •" : ""}
                    </span>
                  )}
                  <button
                    onClick={(e) => handleClose(e, s.sheetId)}
                    aria-label={`关闭 ${s.alias}`}
                    className="w-4 h-4 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-80 hover:opacity-100! hover:bg-black/15 dark:hover:bg-white/15 transition-opacity cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              );
            })}
          </div>

          {overflowState.canRight && (
            <div
              className="pointer-events-none absolute right-0 top-0 bottom-0 w-5 z-10"
              style={{
                background:
                  "linear-gradient(to left, var(--md-surface-container-low), transparent)",
              }}
            />
          )}
        </div>

        {/* 固定在轨道右侧的新建按钮（多表溢出时永远可见） */}
        <Tooltip label="新建空白表" side="top">
          <button
            onClick={handleNewBlank}
            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-[var(--md-surface-container-highest)] transition-colors cursor-pointer shrink-0 opacity-75 hover:opacity-100"
          >
            <Plus className="w-4 h-4" />
          </button>
        </Tooltip>
      </div>

      {/* 右侧极简状态统计（固定不挤压） */}
      <div
        className="flex items-center gap-3 shrink-0 pl-2 border-l text-xs font-mono opacity-85"
        style={{ borderColor: "var(--grid-line)" }}
      >
        {selectionStats && selectionStats.count > 0 && (
          <>
            <span>Count: {selectionStats.count.toLocaleString()}</span>
            {selectionStats.numericEligible && selectionStats.sum !== null && (
              <>
                <span>
                  Sum:{" "}
                  {selectionStats.sum.toLocaleString(undefined, {
                    maximumFractionDigits: 4,
                  })}
                </span>
                <span>
                  Avg:{" "}
                  {selectionStats.avg?.toLocaleString(undefined, {
                    maximumFractionDigits: 4,
                  })}
                </span>
              </>
            )}
          </>
        )}
      </div>
    </footer>
  );
};
