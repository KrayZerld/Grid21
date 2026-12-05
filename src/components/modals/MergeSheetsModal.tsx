import React, { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Search, X } from "lucide-react";
import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type ColumnType, type SheetMeta } from "../../types/grid";

interface IntersectCol {
  name: string;
  resolvedType: ColumnType;
  typeUnifiedToVarchar: boolean;
}

export const MergeSheetsModal: React.FC = () => {
  const sheets = useWorkspaceStore((s) => s.sheets);
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const pushToast = useWorkspaceStore((s) => s.pushToast);

  // 默认勾选全部表（保持当前工作区表顺序，支持调整合并先后顺序）
  const [orderedSheetIds, setOrderedSheetIds] = useState<string[]>(() =>
    sheets.map((s) => s.sheetId)
  );
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set(sheets.map((s) => s.sheetId))
  );
  const [colSearch, setColSearch] = useState("");
  const [excludedCols, setExcludedCols] = useState<Set<string>>(() => new Set());
  const [includeSourceColumn, setIncludeSourceColumn] = useState(false);
  const [outputName, setOutputName] = useState("");
  const [running, setRunning] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !running) {
        setActiveModal(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [running, setActiveModal]);

  const sheetMap = useMemo(() => {
    const map = new Map(sheets.map((s) => [s.sheetId, s]));
    return map;
  }, [sheets]);

  const orderedSheets = useMemo(
    () =>
      orderedSheetIds
        .map((id) => sheetMap.get(id))
        .filter((s): s is SheetMeta => s !== undefined),
    [orderedSheetIds, sheetMap]
  );

  const selectedSheets = useMemo(
    () => orderedSheets.filter((s) => selectedIds.has(s.sheetId)),
    [orderedSheets, selectedIds]
  );

  // 计算所选表的列名交集（按第一张选中表的列顺序）与目标类型推导
  const commonColumns = useMemo<IntersectCol[]>(() => {
    if (selectedSheets.length < 2) return [];
    const first = selectedSheets[0];
    if (!first) return [];

    const restMaps = selectedSheets.slice(1).map((s) => {
      const m = new Map<string, ColumnType>();
      for (const c of s.columns) {
        m.set(c.name, c.dataType);
      }
      return m;
    });

    const out: IntersectCol[] = [];
    for (const c of first.columns) {
      let inAll = true;
      let resolvedType: ColumnType = c.dataType;
      let conflicted = false;

      for (const rm of restMaps) {
        const dt = rm.get(c.name);
        if (!dt) {
          inAll = false;
          break;
        }
        if (dt !== resolvedType) {
          conflicted = true;
          resolvedType = "VARCHAR";
        }
      }

      if (inAll) {
        out.push({
          name: c.name,
          resolvedType,
          typeUnifiedToVarchar: conflicted,
        });
      }
    }
    return out;
  }, [selectedSheets]);

  const selectedOutputCols = useMemo(
    () => commonColumns.filter((c) => !excludedCols.has(c.name)).map((c) => c.name),
    [commonColumns, excludedCols]
  );

  const filteredCommonCols = useMemo(() => {
    const q = colSearch.trim().toLowerCase();
    if (!q) return commonColumns;
    return commonColumns.filter((c) => c.name.toLowerCase().includes(q));
  }, [commonColumns, colSearch]);

  const toggleSheet = (sheetId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(sheetId)) next.delete(sheetId);
      else next.add(sheetId);
      return next;
    });
  };

  const moveSheet = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= orderedSheetIds.length) return;
    setOrderedSheetIds((prev) => {
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const toggleCol = (name: string) => {
    setExcludedCols((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const selectAllCols = () => setExcludedCols(new Set());
  const clearAllCols = () => setExcludedCols(new Set(commonColumns.map((c) => c.name)));

  const handleRun = async () => {
    if (selectedSheets.length < 2) {
      pushToast("warning", "请至少选择 2 张表进行合并");
      return;
    }
    if (selectedOutputCols.length === 0) {
      pushToast("warning", "请至少勾选 1 个输出字段");
      return;
    }

    setRunning(true);
    try {
      const res = await api.runMergeSheets({
        sheetIds: selectedSheets.map((s) => s.sheetId),
        outputColumns: selectedOutputCols,
        includeSourceColumn,
        outputSheetName: outputName.trim() || null,
      });
      upsertSheet(res.sheet, true);
      pushToast(
        "success",
        `已合并 ${res.sourceSheetsCount} 张表，共 ${res.totalRows.toLocaleString()} 行（${res.elapsedMs.toFixed(
          0
        )} ms）`
      );
      setActiveModal(null);
    } catch (e) {
      pushToast("error", formatError(e).message);
    } finally {
      setRunning(false);
    }
  };

  const firstSelectedAlias = selectedSheets[0]?.alias ?? "sheet";
  const totalEstimatedRows = selectedSheets.reduce((acc, s) => acc + (s?.totalRows ?? 0), 0);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !running) setActiveModal(null);
      }}
    >
      <div
        className="w-full max-w-2xl rounded-2xl border shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
        style={{
          backgroundColor: "var(--md-surface-container-low)",
          borderColor: "var(--grid-line)",
        }}
      >
        {/* 顶栏 */}
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between gap-3"
          style={{ borderColor: "var(--grid-line)" }}
        >
          <h2 className="text-[15px] font-semibold">多表合并</h2>
          <button
            type="button"
            onClick={() => setActiveModal(null)}
            disabled={running}
            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-[var(--md-surface-container-highest)] transition-colors cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 主体内容 */}
        <div className="p-5 space-y-4 overflow-y-auto text-[13px]">
          {/* 1. 合并表选择 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="font-medium opacity-85">
                合并表选择（已选 {selectedSheets.length} / {orderedSheets.length} 张，预计{" "}
                {totalEstimatedRows.toLocaleString()} 行）
              </div>
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set(orderedSheetIds))}
                  className="hover:underline cursor-pointer"
                  style={{ color: "var(--md-primary)" }}
                >
                  全选
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="opacity-70 hover:opacity-100 cursor-pointer"
                >
                  清空
                </button>
              </div>
            </div>

            <div
              className="max-h-40 overflow-y-auto rounded-xl border divide-y"
              style={{
                backgroundColor: "var(--md-surface-container-lowest)",
                borderColor: "var(--grid-line)",
              }}
            >
              {orderedSheets.map((s, idx) => {
                if (!s) return null;
                const checked = selectedIds.has(s.sheetId);
                return (
                  <div
                    key={s.sheetId}
                    className="flex items-center justify-between gap-2 px-3 py-2"
                    style={{ borderColor: "var(--grid-line)" }}
                  >
                    <label className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSheet(s.sheetId)}
                      />
                      <span className="truncate font-medium">{s.alias}</span>
                      <span className="text-[11px] font-mono opacity-60 shrink-0">
                        {s.totalRows.toLocaleString()} 行 · {s.columns.length} 列
                      </span>
                    </label>
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => moveSheet(idx, -1)}
                        disabled={idx === 0}
                        aria-label="上移合并顺序"
                        className="p-1 rounded hover:bg-[var(--md-surface-container-high)] disabled:opacity-25 cursor-pointer"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveSheet(idx, 1)}
                        disabled={idx === orderedSheets.length - 1}
                        aria-label="下移合并顺序"
                        className="p-1 rounded hover:bg-[var(--md-surface-container-high)] disabled:opacity-25 cursor-pointer"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 2. 输出字段选择（交集列） */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="font-medium opacity-85">
                输出字段（列名交集：{selectedOutputCols.length} / {commonColumns.length}）
              </div>
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={selectAllCols}
                  disabled={commonColumns.length === 0}
                  className="hover:underline cursor-pointer disabled:opacity-40"
                  style={{ color: "var(--md-primary)" }}
                >
                  全选
                </button>
                <button
                  type="button"
                  onClick={clearAllCols}
                  disabled={commonColumns.length === 0}
                  className="opacity-70 hover:opacity-100 cursor-pointer disabled:opacity-40"
                >
                  清空
                </button>
              </div>
            </div>

            {selectedSheets.length < 2 ? (
              <div
                className="p-4 rounded-xl border text-center text-xs opacity-70"
                style={{
                  backgroundColor: "var(--md-surface-container)",
                  borderColor: "var(--grid-line)",
                }}
              >
                请至少勾选 2 张表以计算可合并的公共字段
              </div>
            ) : commonColumns.length === 0 ? (
              <div
                className="p-4 rounded-xl border text-center text-xs"
                style={{
                  backgroundColor: "var(--md-error-container)",
                  borderColor: "var(--grid-line)",
                  color: "var(--md-on-error-container)",
                }}
              >
                当前选中的表之间没有共同列名，无法按列名交集合并
              </div>
            ) : (
              <>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 opacity-55 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    value={colSearch}
                    onChange={(e) => setColSearch(e.target.value)}
                    placeholder="搜索公共字段..."
                    className="g21-field w-full h-8 rounded-lg pl-8 pr-2.5 text-xs"
                  />
                </div>
                <div
                  className="max-h-48 overflow-y-auto rounded-xl border p-2.5 grid grid-cols-2 gap-1.5"
                  style={{
                    backgroundColor: "var(--md-surface-container-lowest)",
                    borderColor: "var(--grid-line)",
                  }}
                >
                  {filteredCommonCols.length === 0 ? (
                    <div className="col-span-2 py-4 text-center text-xs opacity-55">
                      无匹配字段
                    </div>
                  ) : (
                    filteredCommonCols.map((c) => {
                      const checked = !excludedCols.has(c.name);
                      return (
                        <label
                          key={c.name}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border cursor-pointer transition-colors"
                          style={{
                            borderColor: checked
                              ? "var(--md-primary)"
                              : "var(--grid-line)",
                            backgroundColor: checked
                              ? "var(--md-primary-container)"
                              : "transparent",
                            color: checked
                              ? "var(--md-on-primary-container)"
                              : "var(--md-on-surface)",
                          }}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleCol(c.name)}
                            />
                            <span className="truncate text-xs font-medium">{c.name}</span>
                          </div>
                          <span className="text-[10px] font-mono opacity-70 shrink-0">
                            {c.typeUnifiedToVarchar ? "VARCHAR*" : c.resolvedType}
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
                {commonColumns.some((c) => c.typeUnifiedToVarchar) && (
                  <div className="text-[11px] opacity-65">
                    * 标注字段在各表类型不一致，合并后将自动统一为文本 (VARCHAR)
                  </div>
                )}
              </>
            )}
          </div>

          {/* 3. 输出配置 */}
          <div className="grid grid-cols-2 gap-3 items-end">
            <label className="space-y-1.5">
              <div className="font-medium opacity-85">新表名称</div>
              <input
                value={outputName}
                onChange={(e) => setOutputName(e.target.value)}
                placeholder={`${firstSelectedAlias}_merged`}
                className="g21-field w-full h-9 rounded-lg px-2.5 text-[13px]"
              />
            </label>
            <label className="flex items-center gap-2 h-9 cursor-pointer text-xs">
              <input
                type="checkbox"
                checked={includeSourceColumn}
                onChange={(e) => setIncludeSourceColumn(e.target.checked)}
              />
              <span>附加来源表名列 (_source)</span>
            </label>
          </div>
        </div>

        {/* 底栏 */}
        <div
          className="px-5 py-3 border-t flex items-center justify-end gap-2"
          style={{ borderColor: "var(--grid-line)" }}
        >
          <button
            type="button"
            onClick={() => setActiveModal(null)}
            disabled={running}
            className="px-4 h-9 rounded-full text-[13px] font-medium cursor-pointer hover:bg-[var(--md-surface-container-highest)] transition-colors disabled:opacity-50"
            style={{ backgroundColor: "var(--md-surface-container-high)" }}
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void handleRun()}
            disabled={running || selectedSheets.length < 2 || selectedOutputCols.length === 0}
            className="px-5 h-9 rounded-full text-[13px] font-semibold cursor-pointer disabled:opacity-50 hover:brightness-105 transition-all"
            style={{
              backgroundColor: "var(--md-primary)",
              color: "var(--md-on-primary)",
            }}
          >
            {running ? "合并中..." : "确认"}
          </button>
        </div>
      </div>
    </div>
  );
};
