import React, { useMemo, useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { api } from "../../api/tauri";
import { ModalShell, SwissSelect, SwissSwitch } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import {
  formatError,
  type ColumnMeta,
  type GroupByAggFunc,
} from "../../types/grid";
import { ModalFieldPicker } from "./ModalFieldPicker";

interface AggDraftRow {
  id: number;
  func: GroupByAggFunc;
  colId: string;
  outputName: string;
}

const AGG_FUNC_OPTIONS: Array<{ value: GroupByAggFunc; label: string }> = [
  { value: "count_all", label: "总行数 COUNT(*)" },
  { value: "count_non_null", label: "非空计数 COUNT" },
  { value: "count_distinct", label: "去重计数 DISTINCT" },
  { value: "sum", label: "求和 SUM" },
  { value: "avg", label: "均值 AVG" },
  { value: "min", label: "最小值 MIN" },
  { value: "max", label: "最大值 MAX" },
];

function isNumericCol(col: ColumnMeta): boolean {
  return col.dataType === "BIGINT" || col.dataType === "DOUBLE";
}

export const GroupByModal: React.FC = () => {
  const sheets = useWorkspaceStore((s) => s.sheets);
  const initialSheetId = useWorkspaceStore((s) => s.modalSheetId ?? s.activeSheetId);
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const setModalSheetId = useWorkspaceStore((s) => s.setModalSheetId);
  const instance = useWorkspaceStore((s) => s.modalInstance);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const pushToast = useWorkspaceStore((s) => s.pushToast);

  const [sheetId, setSheetId] = useState<string>(initialSheetId ?? sheets[0]?.sheetId ?? "");
  const sheet = useMemo(
    () => sheets.find((s) => s.sheetId === sheetId) ?? null,
    [sheets, sheetId]
  );

  const [useActiveView, setUseActiveView] = useState<boolean>(() =>
    Boolean(sheet?.hasActiveView)
  );
  const [groupCols, setGroupCols] = useState<string[]>(() =>
    sheet?.columns[0] ? [sheet.columns[0].colId] : []
  );
  const [colSearch, setColSearch] = useState("");
  const nextRowIdRef = useRef(2);
  const [aggs, setAggs] = useState<AggDraftRow[]>([
    { id: 1, func: "count_all", colId: "", outputName: "" },
  ]);
  const [sortMode, setSortMode] = useState<"group_asc" | "first_agg_desc">("group_asc");
  const [outputName, setOutputName] = useState("");
  const [busy, setBusy] = useState(false);
  const opIdRef = useRef<string | null>(null);

  const fieldItems = useMemo(
    () =>
      (sheet?.columns ?? []).map((c) => ({
        id: c.colId,
        name: c.name,
        dataType: c.dataType,
      })),
    [sheet]
  );

  const selectedGroupSet = useMemo(() => new Set(groupCols), [groupCols]);

  const numericCols = useMemo(
    () => (sheet?.columns ?? []).filter(isNumericCol),
    [sheet]
  );

  if (!sheet) return null;

  const handleChangeSheet = (nextId: string) => {
    setSheetId(nextId);
    setModalSheetId(nextId);
    const nextSheet = sheets.find((s) => s.sheetId === nextId);
    setUseActiveView(Boolean(nextSheet?.hasActiveView));
    setGroupCols(nextSheet?.columns[0] ? [nextSheet.columns[0].colId] : []);
    setAggs([{ id: nextRowIdRef.current++, func: "count_all", colId: "", outputName: "" }]);
  };

  const toggleGroupCol = (colId: string) => {
    if (groupCols.includes(colId)) {
      setGroupCols((prev) => prev.filter((id) => id !== colId));
      return;
    }
    if (groupCols.length >= 10) {
      pushToast("warning", "最多选择 10 个分组列");
      return;
    }
    setGroupCols((prev) => (prev.includes(colId) || prev.length >= 10 ? prev : [...prev, colId]));
  };

  const addAggRow = () => {
    if (aggs.length >= 20) {
      pushToast("warning", "最多添加 20 项聚合指标");
      return;
    }
    const defaultNum = numericCols[0]?.colId ?? "";
    const defaultCol = sheet.columns[0]?.colId ?? "";
    setAggs((prev) => [
      ...prev,
      {
        id: nextRowIdRef.current++,
        func: defaultNum ? "sum" : "count_non_null",
        colId: defaultNum || defaultCol,
        outputName: "",
      },
    ]);
  };

  const updateAggRow = (id: number, patch: Partial<AggDraftRow>) => {
    setAggs((prev) =>
      prev.map((row) => {
        if (row.id !== id) return row;
        const next = { ...row, ...patch };
        if (patch.func) {
          if (patch.func === "count_all") {
            next.colId = "";
          } else if (patch.func === "sum" || patch.func === "avg") {
            if (!numericCols.some((c) => c.colId === next.colId)) {
              next.colId = numericCols[0]?.colId ?? "";
            }
          } else if (!sheet.columns.some((c) => c.colId === next.colId)) {
            next.colId = sheet.columns[0]?.colId ?? "";
          }
        }
        return next;
      })
    );
  };

  const removeAggRow = (id: number) => {
    if (aggs.length <= 1) return;
    setAggs((prev) => prev.filter((r) => r.id !== id));
  };

  const handleCancelOp = () => {
    if (opIdRef.current) {
      void api.cancelOperation(opIdRef.current).catch(() => {});
    }
  };

  const canRun =
    !busy &&
    aggs.length >= 1 &&
    aggs.every((a) => {
      if (a.func === "count_all") return true;
      if (!a.colId) return false;
      if (a.func === "sum" || a.func === "avg") {
        return numericCols.some((c) => c.colId === a.colId);
      }
      return sheet.columns.some((c) => c.colId === a.colId);
    });

  const handleRun = async () => {
    if (!canRun) {
      pushToast("warning", "请检查聚合指标的目标列是否已正确选择");
      return;
    }
    const operationId = `groupby-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    opIdRef.current = operationId;
    setBusy(true);
    try {
      const res = await api.runGroupBy({
        operationId,
        sheetId: sheet.sheetId,
        useActiveView: sheet.hasActiveView ? useActiveView : false,
        groupByColIds: groupCols,
        aggregations: aggs.map((a) => ({
          func: a.func,
          colId: a.func === "count_all" ? null : a.colId,
          outputName: a.outputName.trim() || null,
        })),
        sortMode,
        outputSheetName: outputName.trim() || null,
      });
      upsertSheet(res.sheet, useWorkspaceStore.getState().modalInstance === instance);
      pushToast(
        "success",
        `分组汇总完成：${res.sourceRows.toLocaleString()} 行 → ${res.outputRows.toLocaleString()} 组（${res.elapsedMs.toFixed(
          0
        )} ms）`
      );
      if (res.precisionFallbackCols.length > 0) {
        pushToast(
          "warning",
          `整数求和超出 64 位范围，列「${res.precisionFallbackCols.join("、")}」已自动转为文本保留完整精度`
        );
      }
      useWorkspaceStore.getState().closeModalIfCurrent(instance);
    } catch (e) {
      const parsed = formatError(e);
      if (parsed.code === "QUERY_INTERRUPTED") {
        pushToast("info", "已取消分组汇总任务");
      } else {
        pushToast("error", parsed.message);
      }
    } finally {
      opIdRef.current = null;
      setBusy(false);
    }
  };

  return (
    <ModalShell
      open
      onClose={() => {
        if (!busy) setActiveModal(null);
      }}
      eyebrow="GROUP BY · AGGREGATE"
      maxWidthClassName="max-w-3xl"
    >
      <div className="flex flex-col max-h-[calc(100vh-5rem)]">
        <div className="p-5 space-y-4 overflow-y-auto text-[13px]">
          {/* 数据源与视图范围 */}
          <div className="grid grid-cols-2 gap-3 items-end">
            <div className="space-y-1.5">
              <div className="text-[12px] font-medium opacity-85">数据源表</div>
              <SwissSelect
                ariaLabel="数据源表"
                value={sheet.sheetId}
                onChange={handleChangeSheet}
                options={sheets.map((s) => ({
                  value: s.sheetId,
                  label: `${s.alias} (${s.totalRows.toLocaleString()} 行)`,
                }))}
                disabled={busy}
                className="w-full"
              />
            </div>

            <div className="flex items-center justify-between h-8 px-2.5 rounded-[4px] border border-[var(--swiss-rule)] bg-[var(--swiss-surface-alt)]">
              <span className="text-[12px] text-[var(--swiss-ink-secondary)]">
                仅统计当前筛选视图
                {!sheet.hasActiveView && (
                  <span className="ml-1 text-[11px] text-[var(--swiss-ink-muted)]">（当前未筛选）</span>
                )}
              </span>
              <SwissSwitch
                checked={sheet.hasActiveView && useActiveView}
                onToggle={() => setUseActiveView((v) => !v)}
                disabled={busy || !sheet.hasActiveView}
                ariaLabel="仅统计当前筛选视图"
              />
            </div>
          </div>

          {/* 分组列（0~10） */}
          <div className="space-y-1">
            <ModalFieldPicker
              label="分组字段 (0~10 列，不选则输出全表总计)"
              items={fieldItems}
              selectedIds={selectedGroupSet}
              search={colSearch}
              onSearchChange={setColSearch}
              onToggle={toggleGroupCol}
              onSelectAll={() => {
                setGroupCols((prev) => {
                  const next = [...prev];
                  for (const c of sheet.columns) {
                    if (next.length >= 10) break;
                    if (!next.includes(c.colId)) next.push(c.colId);
                  }
                  return next;
                });
                if (sheet.columns.length > 10) {
                  pushToast("info", "已保留已选分组列并补齐至 10 列上限");
                }
              }}
              onClearAll={() => setGroupCols([])}
              disabled={busy}
            />
            <p className="text-[11px] text-[var(--swiss-ink-muted)]">
              注：NULL 与空字符串 (&quot;&quot;) 按 DuckDB 原生语义各自独立成组；结果始终输出为新表，不修改原表。
            </p>
          </div>

          {/* 聚合指标列表 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div className="text-[12px] font-medium opacity-85">
                聚合指标 ({aggs.length} / 20)
              </div>
              <button
                type="button"
                disabled={busy || aggs.length >= 20}
                onClick={addAggRow}
                className="swiss-btn-secondary inline-flex items-center gap-1 px-2.5 h-7 rounded-[3px] text-[11.5px] font-medium cursor-pointer disabled:opacity-40"
              >
                <Plus className="w-3.5 h-3.5" /> 添加指标
              </button>
            </div>

            <div className="space-y-1.5">
              {aggs.map((row) => {
                const needsCol = row.func !== "count_all";
                const needNumeric = row.func === "sum" || row.func === "avg";
                const candidates = needNumeric ? numericCols : sheet.columns;
                return (
                  <div
                    key={row.id}
                    className="grid grid-cols-[160px_1fr_150px_28px] gap-2 items-center"
                  >
                    <SwissSelect
                      ariaLabel="聚合函数"
                      size="sm"
                      value={row.func}
                      onChange={(fn) => updateAggRow(row.id, { func: fn })}
                      options={AGG_FUNC_OPTIONS}
                      disabled={busy}
                      className="w-full"
                    />

                    {needsCol ? (
                      <SwissSelect
                        ariaLabel="目标列"
                        size="sm"
                        value={row.colId}
                        onChange={(cid) => updateAggRow(row.id, { colId: cid })}
                        options={
                          candidates.length > 0
                            ? candidates.map((c) => ({
                                value: c.colId,
                                label: `${c.name} (${c.dataType})`,
                              }))
                            : [{ value: "", label: "无可用数值列", disabled: true }]
                        }
                        disabled={busy || candidates.length === 0}
                        className="w-full"
                      />
                    ) : (
                      <div className="h-7 px-2.5 flex items-center rounded-[4px] border border-[var(--swiss-rule)] bg-[var(--swiss-surface-alt)] font-mono text-[11.5px] text-[var(--swiss-ink-muted)]">
                        * (全部行)
                      </div>
                    )}

                    <input
                      value={row.outputName}
                      onChange={(e) => updateAggRow(row.id, { outputName: e.target.value })}
                      disabled={busy}
                      placeholder="自动命名"
                      className="swiss-input h-7 px-2 text-[12px] rounded-[4px]"
                    />

                    <button
                      type="button"
                      disabled={busy || aggs.length <= 1}
                      onClick={() => removeAggRow(row.id)}
                      aria-label="删除此聚合指标"
                      className="w-7 h-7 rounded-[4px] flex items-center justify-center text-[var(--swiss-ink-muted)] hover:text-[var(--swiss-danger-ink)] hover:bg-[var(--swiss-active)] cursor-pointer disabled:opacity-30"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 排序与输出表名 */}
          <div className="grid grid-cols-2 gap-3 pt-1">
            <div className="space-y-1.5">
              <div className="text-[12px] font-medium opacity-85">结果排序</div>
              <SwissSelect
                ariaLabel="结果排序"
                value={sortMode}
                onChange={setSortMode}
                options={[
                  { value: "group_asc" as const, label: "按分组列升序" },
                  { value: "first_agg_desc" as const, label: "按首个聚合指标降序 (Top 排行)" },
                ]}
                disabled={busy}
                className="w-full"
              />
            </div>

            <div className="space-y-1.5">
              <div className="text-[12px] font-medium opacity-85">新表名称（可选）</div>
              <input
                value={outputName}
                onChange={(e) => setOutputName(e.target.value)}
                disabled={busy}
                placeholder={`${sheet.alias}_group`}
                className="swiss-input w-full h-8 px-2.5 text-[12.5px] rounded-[4px]"
              />
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-[var(--swiss-rule)]">
          {busy ? (
            <button
              type="button"
              onClick={handleCancelOp}
              className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer"
            >
              取消任务
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setActiveModal(null)}
              className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer"
            >
              取消
            </button>
          )}
          <button
            type="button"
            disabled={!canRun}
            onClick={() => void handleRun()}
            className="swiss-btn-primary px-4 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer disabled:opacity-40"
          >
            {busy ? "汇总计算中…" : "生成汇总表"}
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
