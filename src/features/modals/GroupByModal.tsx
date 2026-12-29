import React, { useMemo, useRef, useState } from "react";
import { api } from "../../api/tauri";
import { ModalShell, SwissSelect, SwissSwitch } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import {
  formatError,
  type ColumnMeta,
  type GroupByAggFunc,
} from "../../types/grid";
import { ModalFieldPicker } from "./ModalFieldPicker";
import { ModalOutputSection } from "./ModalOutputSection";
import { ModalRuleList, ModalRuleRow } from "./ModalRuleList";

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
      maxWidthClassName="max-w-4xl"
    >
      <div className="flex flex-col max-h-[calc(100vh-5rem)]">
        <div className="grid grid-cols-1 lg:grid-cols-12 overflow-y-auto text-[12.5px]">
          {/* 左栏：01 · SOURCE / 02 · GROUP BY */}
          <div className="lg:col-span-6 px-5 py-4 lg:pr-6 lg:border-r lg:border-[var(--swiss-rule)] divide-y divide-[var(--swiss-rule)]">
            <section className="pb-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
                <span>01 · SOURCE</span>
                <span className="tracking-[0.12em] tabular-nums">
                  {sheet.totalRows.toLocaleString()} ROWS
                </span>
              </div>

              <div className="space-y-2.5">
                <SwissSelect
                  ariaLabel="数据源表"
                  size="sm"
                  value={sheet.sheetId}
                  onChange={handleChangeSheet}
                  options={sheets.map((s) => ({
                    value: s.sheetId,
                    label: `${s.alias} (${s.totalRows.toLocaleString()} 行)`,
                  }))}
                  disabled={busy}
                  className="w-full"
                />

                <div className="flex items-center justify-between h-8 px-2.5 rounded-[3px] border border-[var(--swiss-rule)] bg-[var(--swiss-surface)]">
                  <span className="text-xs text-[var(--swiss-ink-secondary)]">
                    仅统计当前筛选视图
                  </span>
                  <SwissSwitch
                    checked={sheet.hasActiveView && useActiveView}
                    onToggle={() => setUseActiveView((v) => !v)}
                    disabled={busy || !sheet.hasActiveView}
                    ariaLabel="仅统计当前筛选视图"
                  />
                </div>
              </div>
            </section>

            <section className="pt-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
                <span>02 · GROUP BY</span>
                <span className="tracking-[0.12em] tabular-nums">
                  {groupCols.length} / 10
                </span>
              </div>

              <ModalFieldPicker
                label="分组字段（不选则全表总计）"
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
            </section>
          </div>

          {/* 右栏：03 · AGGREGATIONS / 04 · SORT & OUTPUT */}
          <div className="lg:col-span-6 px-5 py-4 lg:pl-6 border-t lg:border-t-0 border-[var(--swiss-rule)] flex flex-col justify-between gap-4">
            <section className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
                <span>03 · AGGREGATIONS</span>
                <span className="tracking-[0.12em] tabular-nums">{aggs.length} / 20</span>
              </div>

              <ModalRuleList
                title="聚合指标"
                rowCount={aggs.length}
                addTooltip="添加聚合指标"
                addDisabled={busy || aggs.length >= 20}
                onAdd={addAggRow}
              >
                {aggs.map((row) => {
                  const needsCol = row.func !== "count_all";
                  const needNumeric = row.func === "sum" || row.func === "avg";
                  const candidates = needNumeric ? numericCols : sheet.columns;
                  return (
                    <ModalRuleRow
                      key={row.id}
                      onRemove={aggs.length > 1 ? () => removeAggRow(row.id) : undefined}
                      removeDisabled={busy}
                      removeLabel="删除聚合指标"
                    >
                      <SwissSelect
                        ariaLabel="聚合函数"
                        size="sm"
                        value={row.func}
                        onChange={(fn) => updateAggRow(row.id, { func: fn })}
                        options={AGG_FUNC_OPTIONS}
                        disabled={busy}
                        className="w-36 shrink-0"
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
                          className="flex-1 min-w-0"
                        />
                      ) : (
                        <div className="flex-1 min-w-0 h-7 px-2.5 flex items-center rounded-[3px] border border-[var(--swiss-rule)] bg-[var(--swiss-bg)] font-mono text-[11.5px] text-[var(--swiss-ink-muted)]">
                          * (全部行)
                        </div>
                      )}

                      <input
                        value={row.outputName}
                        onChange={(e) => updateAggRow(row.id, { outputName: e.target.value })}
                        disabled={busy}
                        placeholder="自动命名"
                        className="swiss-field w-28 shrink-0 h-7 px-2 text-xs rounded-[3px]"
                      />
                    </ModalRuleRow>
                  );
                })}
              </ModalRuleList>
            </section>

            <section className="space-y-3 pt-3 border-t border-[var(--swiss-rule)]">
              <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
                <span>04 · SORT &amp; OUTPUT</span>
                <span className="tracking-[0.12em]">NEW SHEET</span>
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-medium text-[var(--swiss-ink-secondary)]">
                  结果排序
                </span>
                <SwissSelect
                  ariaLabel="结果排序"
                  size="sm"
                  value={sortMode}
                  onChange={setSortMode}
                  options={[
                    { value: "group_asc" as const, label: "按分组列升序" },
                    { value: "first_agg_desc" as const, label: "按首个聚合指标降序" },
                  ]}
                  disabled={busy}
                  className="w-56"
                />
              </div>

              <ModalOutputSection
                showNewSheetName
                outputName={outputName}
                onOutputNameChange={setOutputName}
                outputNamePlaceholder={`${sheet.alias}_group`}
                disabled={busy}
              />
            </section>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-[var(--swiss-rule)]">
          <button
            type="button"
            onClick={() => (busy ? void handleCancelOp() : setActiveModal(null))}
            className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!canRun}
            onClick={() => void handleRun()}
            className="swiss-btn-primary px-4 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer disabled:opacity-40"
          >
            {busy ? "处理中..." : "确认"}
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
