import React, { useEffect, useRef, useState } from "react";
import { ChevronUp, Plus, Search, Table2, X } from "lucide-react";
import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError } from "../../types/grid";

export const BottomBar: React.FC = () => {
  const sheets = useWorkspaceStore((s) => s.sheets);
  const activeSheetId = useWorkspaceStore((s) => s.activeSheetId);
  const setActiveSheetId = useWorkspaceStore((s) => s.setActiveSheetId);
  const setSheets = useWorkspaceStore((s) => s.setSheets);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const selectionStats = useWorkspaceStore((s) => s.selectionStats);
  const pushToast = useWorkspaceStore((s) => s.pushToast);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerSearch, setPickerSearch] = useState("");
  const pickerRef = useRef<HTMLDivElement>(null);

  const activeSheet = sheets.find((s) => s.sheetId === activeSheetId) ?? null;

  useEffect(() => {
    if (!pickerOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setPickerOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPickerOpen(false);
    };
    window.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [pickerOpen]);

  const handleClose = async (e: React.MouseEvent, sheetId: string) => {
    e.stopPropagation();
    try {
      const remaining = await api.closeSheet(sheetId);
      setSheets(remaining);
    } catch (err) {
      pushToast("error", formatError(err).message);
    }
  };

  const handleNewBlank = async () => {
    try {
      const sheet = await api.createBlankSheet(undefined, 100, 8);
      upsertSheet(sheet, true);
      setPickerOpen(false);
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
      className="h-7 px-2.5 flex items-center justify-between gap-3 border-t text-[11.5px] shrink-0 select-none"
      style={{
        backgroundColor: "var(--md-surface-container-low)",
        borderColor: "var(--grid-header-line)",
        color: "var(--md-on-surface-variant)",
      }}
    >
      {/* 左侧：当前表快切胶囊 + 行列/筛选状态 */}
      <div className="flex items-center gap-2.5 min-w-0">
        {activeSheet ? (
          <>
            <div ref={pickerRef} className="relative flex items-center shrink-0">
              <button
                type="button"
                onClick={() => {
                  setPickerOpen((v) => !v);
                  setPickerSearch("");
                }}
                className="inline-flex items-center gap-1.5 px-2 h-5 rounded-[4px] border transition-colors cursor-pointer hover:bg-[var(--md-surface-container-high)]"
                style={{
                  backgroundColor: pickerOpen
                    ? "var(--md-surface-container-high)"
                    : "var(--md-surface-container-lowest)",
                  borderColor: "var(--md-outline-variant)",
                  color: "var(--md-on-surface)",
                }}
                title="点击快速切换工作表"
              >
                <Table2 className="w-3 h-3 shrink-0" style={{ color: "var(--md-primary)" }} />
                <span className="max-w-44 truncate font-medium">
                  {activeSheet.alias}
                </span>
                {activeSheet.isDirty && (
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: "var(--md-primary)" }}
                  />
                )}
                {sheets.length > 1 && (
                  <span className="font-mono text-[10px] tabular-nums opacity-60">
                    ({sheets.length})
                  </span>
                )}
                <ChevronUp className="w-3 h-3 opacity-55 shrink-0" />
              </button>

              {pickerOpen && (
                <div
                  className="g21-popover absolute bottom-7 left-0 z-50 w-64 rounded-[6px] overflow-hidden flex flex-col"
                  style={{ color: "var(--md-on-surface)" }}
                >
                  <div
                    className="px-2.5 py-2 border-b flex items-center gap-2"
                    style={{
                      backgroundColor: "var(--md-surface-container-lowest)",
                      borderColor: "var(--md-outline-variant)",
                    }}
                  >
                    <Search className="w-3.5 h-3.5 opacity-55 shrink-0" />
                    <input
                      autoFocus
                      value={pickerSearch}
                      onChange={(e) => setPickerSearch(e.target.value)}
                      onKeyDown={(e) => e.stopPropagation()}
                      placeholder={`切换工作表 (${sheets.length})...`}
                      className="flex-1 min-w-0 bg-transparent outline-none text-[12px]"
                    />
                  </div>
                  <div className="max-h-64 overflow-y-auto p-1 space-y-0.5">
                    {filteredSheets.length === 0 ? (
                      <div className="py-4 text-center text-xs opacity-55">无匹配工作表</div>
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
                            className="group flex items-center justify-between gap-2 px-2 py-1.5 rounded-[4px] cursor-pointer transition-colors hover:bg-[var(--md-surface-container-high)]"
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
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[12px]">
                                {s.alias}
                                {s.isDirty ? " •" : ""}
                              </div>
                              <div className="text-[10px] font-mono tabular-nums opacity-65">
                                {s.totalRows.toLocaleString()} 行 · {s.columns.length} 列
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={(e) => handleClose(e, s.sheetId)}
                              className="w-5 h-5 rounded-[3px] flex items-center justify-center opacity-0 group-hover:opacity-80 hover:opacity-100! hover:bg-[var(--md-surface-container-highest)] cursor-pointer shrink-0"
                              title="关闭"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        );
                      })
                    )}
                  </div>
                  <div
                    className="p-1 border-t"
                    style={{ borderColor: "var(--md-outline-variant)" }}
                  >
                    <button
                      type="button"
                      onClick={handleNewBlank}
                      className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded-[4px] text-xs font-medium cursor-pointer hover:bg-[var(--md-surface-container-high)] transition-colors"
                      style={{ color: "var(--md-primary)" }}
                    >
                      <Plus className="w-3.5 h-3.5" /> 新建空白表
                    </button>
                  </div>
                </div>
              )}
            </div>

            <span
              className="w-px h-3 opacity-60 shrink-0"
              style={{ backgroundColor: "var(--md-outline-variant)" }}
            />

            <div className="flex items-center gap-2 font-mono tabular-nums truncate">
              {activeSheet.hasActiveView ? (
                <span style={{ color: "var(--md-primary)" }} className="font-medium">
                  筛选 {activeSheet.visibleRows.toLocaleString()} /{" "}
                  {activeSheet.totalRows.toLocaleString()} 行
                </span>
              ) : (
                <span>{activeSheet.totalRows.toLocaleString()} 行</span>
              )}
              <span className="opacity-40">×</span>
              <span>{activeSheet.columns.length} 列</span>
            </div>
          </>
        ) : (
          <div className="flex items-center gap-2 font-mono text-[11px]">
            <span
              className="w-1.5 h-1.5 rounded-full"
              style={{ backgroundColor: "var(--md-primary)" }}
            />
            <span>READY</span>
          </div>
        )}
      </div>

      {/* 右侧：选区实时统计 */}
      <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums">
        {selectionStats && selectionStats.count > 0 && (
          <div className="flex items-center gap-3">
            <span>
              <span className="text-[10px] tracking-wider uppercase opacity-55 mr-1">COUNT</span>
              <span className="font-medium" style={{ color: "var(--md-on-surface)" }}>
                {selectionStats.count.toLocaleString()}
              </span>
            </span>
            {selectionStats.numericEligible && selectionStats.sum !== null && (
              <>
                <span>
                  <span className="text-[10px] tracking-wider uppercase opacity-55 mr-1">SUM</span>
                  <span className="font-medium" style={{ color: "var(--md-on-surface)" }}>
                    {selectionStats.sum.toLocaleString(undefined, {
                      maximumFractionDigits: 4,
                    })}
                  </span>
                </span>
                <span>
                  <span className="text-[10px] tracking-wider uppercase opacity-55 mr-1">AVG</span>
                  <span className="font-medium" style={{ color: "var(--md-on-surface)" }}>
                    {selectionStats.avg?.toLocaleString(undefined, {
                      maximumFractionDigits: 4,
                    })}
                  </span>
                </span>
              </>
            )}
          </div>
        )}
      </div>
    </footer>
  );
};
