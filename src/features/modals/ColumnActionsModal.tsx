import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownAZ,
  ArrowDownToLine,
  ArrowUpAZ,
  CaseUpper,
  Check,
  CornerDownLeft,
  PaintBucket,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import { api } from "../../api/tauri";
import { ModalShell, SwissSelect } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import {
  formatError,
  type ColumnTransformKind,
  type ColumnType,
  type FilterKind,
  type FilterSpec,
  type SheetMeta,
  type TopValueItem,
} from "../../types/grid";
import { applyColumnSort, replaceColumnFilter } from "../workspace/viewActions";
import { ModalRuleList, ModalRuleRow } from "./ModalRuleList";

const COLUMN_TYPES: { value: ColumnType; short: string; label: string }[] = [
  { value: "VARCHAR", short: "Aa", label: "文本" },
  { value: "BIGINT", short: "123", label: "整数" },
  { value: "DOUBLE", short: "1.2", label: "小数" },
  { value: "DATE", short: "DATE", label: "日期" },
  { value: "TIMESTAMP", short: "TIME", label: "时间" },
  { value: "BOOLEAN", short: "T/F", label: "布尔" },
];

const FILTER_KIND_OPTIONS: { value: FilterKind; label: string }[] = [
  { value: "contains", label: "包含" },
  { value: "not_contains", label: "不包含" },
  { value: "equals", label: "等于" },
  { value: "not_equals", label: "不等于" },
  { value: "gt", label: "大于" },
  { value: "gte", label: "大于等于" },
  { value: "lt", label: "小于" },
  { value: "lte", label: "小于等于" },
  { value: "between", label: "介于" },
  { value: "is_null", label: "为空" },
  { value: "is_not_null", label: "非空" },
];

const TRANSFORM_LABELS = {
  strip_controls: "规范控制符与空格",
  upper: "统一大写",
  fill_null: "填充空值",
  forward_fill: "顺序填充",
} satisfies Partial<Record<ColumnTransformKind, string>>;

interface ConditionDraft {
  id: number;
  kind: FilterKind;
  value: string;
  value2: string;
}

export const ColumnActionsModal: React.FC = () => {
  const sheet = useWorkspaceStore((s) =>
    s.sheets.find((item) => item.sheetId === s.modalSheetId)
  );
  const modalColId = useWorkspaceStore((s) => s.modalColId);
  const [dataVersion, setDataVersion] = useState(0);
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const instance = useWorkspaceStore((s) => s.modalInstance);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const setLastFormulaHint = useWorkspaceStore((s) => s.setLastFormulaHint);
  const viewBusy = useWorkspaceStore((s) =>
    s.modalSheetId ? Boolean(s.viewBusySheetIds[s.modalSheetId]) : false
  );

  const colIndex = useMemo(() => {
    if (!sheet || !modalColId) return -1;
    return sheet.columns.findIndex((c) => c.colId === modalColId);
  }, [sheet, modalColId]);

  const column = colIndex >= 0 && sheet ? sheet.columns[colIndex] : null;

  const [busy, setBusy] = useState(false);
  const [colNameInput, setColNameInput] = useState(() => column?.name ?? "");
  const [formulaInput, setFormulaInput] = useState("");
  const [fillVal, setFillVal] = useState("");

  // 筛选条件行
  const condSeqRef = useRef(1);
  const [conditions, setConditions] = useState<ConditionDraft[]>(() => {
    if (!sheet || !column) return [];
    const existing = sheet.filterSpecs.filter(
      (f) => f.colId === column.colId && f.kind !== "values_in"
    );
    if (existing.length === 0) {
      return [{ id: condSeqRef.current++, kind: "contains", value: "", value2: "" }];
    }
    return existing.map((f) => ({
      id: condSeqRef.current++,
      kind: f.kind,
      value: f.value ?? "",
      value2: f.value2 ?? "",
    }));
  });

  // 去重值筛选
  const [valSearch, setValSearch] = useState("");
  const [topValues, setTopValues] = useState<TopValueItem[]>([]);
  const [loadingVals, setLoadingVals] = useState(false);
  const valueFilter = sheet?.filterSpecs.find(
    (f) => f.colId === modalColId && f.kind === "values_in"
  );
  const [selectedVals, setSelectedVals] = useState(() => new Set(valueFilter?.values ?? []));
  const [includeNull, setIncludeNull] = useState(Boolean(valueFilter?.includeNull));

  // 仅在列数据改写后恢复已提交的筛选，排序和重命名保留草稿。
  const refreshValueFilter = (updated: SheetMeta) => {
    const filter = updated.filterSpecs.find(
      (f) => f.colId === modalColId && f.kind === "values_in"
    );
    setSelectedVals(new Set(filter?.values ?? []));
    setIncludeNull(Boolean(filter?.includeNull));
    setTopValues([]);
    setDataVersion((version) => version + 1);
  };

  useEffect(() => {
    if (column) {
      setColNameInput(column.name);
    }
  }, [column?.colId, column?.name]);

  useEffect(() => {
    if (!sheet || !column) return;
    let alive = true;
    const delayMs = valSearch ? 220 : 0;
    const timer = window.setTimeout(() => {
      setLoadingVals(true);
      api
        .getColumnTopValues(sheet.sheetId, column.colId, valSearch || undefined, 100)
        .then((list) => {
          if (alive) setTopValues(list);
        })
        .catch(() => {
          if (alive) setTopValues([]);
        })
        .finally(() => {
          if (alive) setLoadingVals(false);
        });
    }, delayMs);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [sheet?.sheetId, column?.colId, valSearch, dataVersion]);

  if (!sheet || !column) return null;

  const isTextCol = column.dataType === "VARCHAR";
  const currentSort = sheet.sortSpecs.find((s) => s.colId === column.colId);
  const actionDisabled = busy || viewBusy;

  const handleSort = async (e: React.MouseEvent, direction: "ASC" | "DESC") => {
    if (actionDisabled) return;
    await applyColumnSort(sheet.sheetId, column.colId, direction, e.shiftKey);
  };

  const handleRename = async () => {
    const trimmed = colNameInput.trim();
    if (!trimmed || trimmed === column.name || actionDisabled) return;
    setBusy(true);
    try {
      const updated = await api.renameColumn(sheet.sheetId, column.colId, trimmed);
      upsertSheet(updated);
      pushToast("success", `已重命名为「${trimmed}」`);
    } catch (e) {
      pushToast("error", formatError(e).message);
    } finally {
      setBusy(false);
    }
  };

  const handleInsertCol = async () => {
    if (actionDisabled) return;
    setBusy(true);
    try {
      const candidate =
        colNameInput.trim() && colNameInput.trim() !== column.name
          ? colNameInput.trim()
          : `${column.name}_新列`;
      const updated = await api.addColumn(sheet.sheetId, candidate, colIndex + 1);
      upsertSheet(updated);
      pushToast("success", `已插入列「${candidate}」`);
    } catch (e) {
      pushToast("error", formatError(e).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDropCol = () => {
    if (actionDisabled) return;
    if (sheet.columns.length <= 1) {
      pushToast("warning", "至少保留一列");
      return;
    }
    useWorkspaceStore.getState().setHeavyOpPrompt({
      title: "确认删除列",
      description: `将永久删除列「${column.name}」并清空撤销历史。此操作无法撤销。`,
      confirmLabel: "永久删除",
      onConfirm: async () => {
        const updated = await api.dropColumn(sheet.sheetId, column.colId);
        upsertSheet(updated);
        pushToast("success", `已删除列「${column.name}」`);
        useWorkspaceStore.getState().closeModalIfCurrent(instance);
      },
    });
  };

  const handleCastType = async (targetType: ColumnType) => {
    if (actionDisabled || targetType === column.dataType) return;
    const applyCast = async () => {
      const updated = await api.castColumnApply(sheet.sheetId, column.colId, targetType, true);
      upsertSheet(updated);
      refreshValueFilter(updated);
      pushToast("success", `列「${column.name}」已转换为 ${targetType}`);
    };
    setBusy(true);
    try {
      const preview = await api.castColumnPreview(sheet.sheetId, column.colId, targetType);
      const state = useWorkspaceStore.getState();
      if (state.modalInstance !== instance) return;
      let detail = "全部值均可解析，但格式可能改变，例如前导零可能丢失，空串可能转为 NULL。";
      if (preview.invalidCount > 0) {
        const samples = preview.invalidSamples.slice(0, 3).map((v) => `「${v}」`).join("、");
        detail = `有 ${preview.invalidCount} 行将转为 NULL。` +
          (samples ? `无法转换的值包括${samples}。` : "");
      }
      state.setHeavyOpPrompt({
        title: `确认将列「${column.name}」转换为 ${targetType}`,
        description: `将转换整列并清空排序、筛选和撤销历史。${detail}`,
        confirmLabel: "确认转换",
        onConfirm: applyCast,
      });
    } catch (e) {
      pushToast("error", formatError(e).message);
    } finally {
      setBusy(false);
    }
  };

  const handleTransform = (
    kind: keyof typeof TRANSFORM_LABELS,
    fillValue?: string
  ) => {
    if (actionDisabled) return;
    useWorkspaceStore.getState().setHeavyOpPrompt({
      title: `确认${TRANSFORM_LABELS[kind]}`,
      description: `将改写整列「${column.name}」并清空撤销历史。此操作无法撤销。`,
      confirmLabel: "确认执行",
      onConfirm: async () => {
        const res = await api.applyColumnTransform({
          sheetId: sheet.sheetId,
          colId: column.colId,
          kind,
          fillValue: fillValue ?? null,
          includeEmptyStrings: true,
        });
        upsertSheet(res.sheet);
        if (res.skippedNoChange) {
          pushToast("info", "列内容无变化");
        } else {
          refreshValueFilter(res.sheet);
          pushToast("success", `已更新 ${res.affectedRows.toLocaleString()} 行`);
        }
      },
    });
  };

  const handleApplyFormula = async () => {
    const raw = formulaInput.trim();
    if (!raw || actionDisabled) return;
    const expr = raw.startsWith("=") ? raw : `=${raw}`;
    const expectedRevision = useWorkspaceStore.getState().viewportRevision ?? 0;
    setBusy(true);
    try {
      const res = await api.applyColumnFormula({
        expectedRevision,
        sheetId: sheet.sheetId,
        colId: column.colId,
        formulaExpr: expr,
      });
      upsertSheet(res.sheet);
      refreshValueFilter(res.sheet);
      setLastFormulaHint({
        sheetId: sheet.sheetId,
        row: 0,
        colId: column.colId,
        expr,
        revision: expectedRevision + 1,
      });
      setFormulaInput("");
      pushToast("success", `公式已应用至 ${res.filledRows.toLocaleString()} 行`);
    } catch (e) {
      pushToast("error", formatError(e).message);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmFilter = async () => {
    if (actionDisabled) return;
    const nextFilters: FilterSpec[] = [];

    for (const cond of conditions) {
      const value = isTextCol ? cond.value : cond.value.trim();
      const value2 = isTextCol ? cond.value2 : cond.value2.trim();
      if (cond.kind === "is_null" || cond.kind === "is_not_null") {
        nextFilters.push({ colId: column.colId, kind: cond.kind, values: [] });
      } else if (cond.kind === "between") {
        if (value !== "" || value2 !== "") {
          nextFilters.push({
            colId: column.colId,
            kind: "between",
            values: [],
            value,
            value2,
          });
        }
      } else if (value !== "") {
        nextFilters.push({
          colId: column.colId,
          kind: cond.kind,
          values: [],
          value,
        });
      }
    }

    if (selectedVals.size > 0 || includeNull) {
      nextFilters.push({
        colId: column.colId,
        kind: "values_in",
        values: Array.from(selectedVals),
        includeNull,
      });
    }

    setBusy(true);
    try {
      const ok = await replaceColumnFilter(sheet.sheetId, column.colId, nextFilters);
      if (ok) useWorkspaceStore.getState().closeModalIfCurrent(instance);
    } finally {
      setBusy(false);
    }
  };

  const toggleValue = (item: TopValueItem) => {
    if (item.value === null) {
      setIncludeNull((v) => !v);
      return;
    }
    setSelectedVals((prev) => {
      const next = new Set(prev);
      if (next.has(item.value!)) next.delete(item.value!);
      else next.add(item.value!);
      return next;
    });
  };

  const iconBtn =
    "h-8 w-8 rounded-[3px] border border-[var(--swiss-rule)] bg-[var(--swiss-bg)] hover:bg-[var(--swiss-hover)] text-[var(--swiss-ink)] inline-flex items-center justify-center transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed shrink-0";

  const selectedValCount = selectedVals.size + (includeNull ? 1 : 0);

  return (
    <ModalShell
      open
      onClose={() => {
        if (!busy) setActiveModal(null);
      }}
      eyebrow={`COLUMN · ${column.name}`}
      maxWidthClassName="max-w-3xl"
    >
      <div className="flex flex-col max-h-[calc(100vh-5rem)]">
        <div className="grid grid-cols-1 lg:grid-cols-12 overflow-y-auto text-[12.5px]">
          {/* 左栏：01 · COLUMN / 02 · TYPE / 03 · TRANSFORM */}
          <div className="lg:col-span-6 px-5 py-4 lg:pr-6 lg:border-r lg:border-[var(--swiss-rule)] divide-y divide-[var(--swiss-rule)]">
            {/* 01 · COLUMN */}
            <section className="pb-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
                <span>01 · COLUMN</span>
                <span className="tracking-[0.12em]">{column.dataType}</span>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={actionDisabled}
                  onClick={(e) => void handleSort(e, "ASC")}
                  aria-label="升序排列"
                  data-tooltip="升序排列（按住 Shift 追加多列排序）"
                  data-tooltip-side="bottom"
                  className={`${iconBtn} ${
                    currentSort?.direction === "ASC"
                      ? "border-[var(--swiss-accent)] bg-[var(--swiss-accent-soft)] text-[var(--grid-accent-ink)]"
                      : ""
                  }`}
                >
                  <ArrowUpAZ className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  disabled={actionDisabled}
                  onClick={(e) => void handleSort(e, "DESC")}
                  aria-label="降序排列"
                  data-tooltip="降序排列（按住 Shift 追加多列排序）"
                  data-tooltip-side="bottom"
                  className={`${iconBtn} ${
                    currentSort?.direction === "DESC"
                      ? "border-[var(--swiss-accent)] bg-[var(--swiss-accent-soft)] text-[var(--grid-accent-ink)]"
                      : ""
                  }`}
                >
                  <ArrowDownAZ className="w-4 h-4" />
                </button>

                <input
                  value={colNameInput}
                  onChange={(e) => setColNameInput(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === "Enter") void handleRename();
                  }}
                  placeholder="列名"
                  disabled={actionDisabled}
                  className="swiss-field flex-1 min-w-0 h-8 rounded-[3px] px-2.5 text-xs"
                />

                <button
                  type="button"
                  disabled={actionDisabled || !colNameInput.trim() || colNameInput.trim() === column.name}
                  onClick={() => void handleRename()}
                  aria-label="重命名列"
                  data-tooltip="重命名列"
                  data-tooltip-side="bottom"
                  className={iconBtn}
                >
                  <Check className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  disabled={actionDisabled}
                  onClick={() => void handleInsertCol()}
                  aria-label="在右侧插入列"
                  data-tooltip="在右侧插入新列"
                  data-tooltip-side="bottom"
                  className={iconBtn}
                >
                  <Plus className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  disabled={actionDisabled || sheet.columns.length <= 1}
                  onClick={() => void handleDropCol()}
                  aria-label="删除列"
                  data-tooltip="删除当前列"
                  data-tooltip-side="bottom"
                  className="h-8 w-8 rounded-[3px] border border-[var(--swiss-rule)] bg-[var(--swiss-bg)] hover:bg-[var(--swiss-danger-soft)] hover:border-[var(--swiss-danger)] hover:text-[var(--swiss-danger)] text-[var(--swiss-ink-secondary)] inline-flex items-center justify-center transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </section>

            {/* 02 · TYPE */}
            <section className="py-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
                <span>02 · TYPE</span>
                <span className="tracking-[0.12em]">NULL ON INVALID</span>
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                {COLUMN_TYPES.map((t) => {
                  const active = column.dataType === t.value;
                  return (
                    <button
                      key={t.value}
                      type="button"
                      disabled={actionDisabled}
                      onClick={() => void handleCastType(t.value)}
                      data-tooltip={`转换为 ${t.label} (${t.value})，无法解析值转为 NULL`}
                      data-tooltip-side="bottom"
                      className={`h-8 rounded-[3px] border px-2 flex items-center justify-center gap-1.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 ${
                        active
                          ? "border-[var(--swiss-accent)] bg-[var(--swiss-accent-soft)] text-[var(--grid-accent-ink)]"
                          : "border-[var(--swiss-rule)] bg-[var(--swiss-surface)] hover:bg-[var(--swiss-hover)] text-[var(--swiss-ink)]"
                      }`}
                    >
                      <span className="font-mono text-[10px] opacity-65">{t.short}</span>
                      <span>{t.label}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* 03 · TRANSFORM */}
            <section className="pt-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
                <span>03 · TRANSFORM</span>
                <span className="tracking-[0.12em]">IMMEDIATE</span>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={actionDisabled || !isTextCol}
                  onClick={() => void handleTransform("strip_controls")}
                  data-tooltip={isTextCol ? "清除控制符并规范首尾与连续空格" : "仅文本列可用"}
                  data-tooltip-side="bottom"
                  className="h-8 px-2.5 rounded-[3px] border border-[var(--swiss-rule)] bg-[var(--swiss-surface)] hover:bg-[var(--swiss-hover)] text-xs font-medium text-[var(--swiss-ink)] inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                >
                  <Sparkles className="w-3.5 h-3.5 text-[var(--swiss-accent)]" />
                  <span>规范控制符与空格</span>
                </button>

                <button
                  type="button"
                  disabled={actionDisabled || !isTextCol}
                  onClick={() => void handleTransform("upper")}
                  data-tooltip={isTextCol ? "统一转为大写" : "仅文本列可用"}
                  data-tooltip-side="bottom"
                  className="h-8 px-2.5 rounded-[3px] border border-[var(--swiss-rule)] bg-[var(--swiss-surface)] hover:bg-[var(--swiss-hover)] text-xs font-medium text-[var(--swiss-ink)] inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                >
                  <CaseUpper className="w-3.5 h-3.5 text-[var(--swiss-accent)]" />
                  <span>统一大写</span>
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <input
                  value={fillVal}
                  onChange={(e) => setFillVal(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === "Enter") void handleTransform("fill_null", fillVal);
                  }}
                  placeholder="填充值..."
                  disabled={actionDisabled}
                  className="swiss-field flex-1 min-w-0 h-8 rounded-[3px] px-2.5 text-xs"
                />
                <button
                  type="button"
                  disabled={actionDisabled}
                  onClick={() => void handleTransform("fill_null", fillVal)}
                  aria-label="填充空值"
                  data-tooltip="用输入值填充当前列空值"
                  data-tooltip-side="bottom"
                  className={iconBtn}
                >
                  <PaintBucket className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={actionDisabled}
                  onClick={() => void handleTransform("forward_fill")}
                  aria-label="顺序填充"
                  data-tooltip="用上方最近非空值向下顺序填充空值"
                  data-tooltip-side="bottom"
                  className={iconBtn}
                >
                  <ArrowDownToLine className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="w-8 h-8 rounded-[3px] border border-[var(--swiss-rule)] bg-[var(--swiss-surface)] font-mono text-[11px] font-semibold text-[var(--swiss-ink-muted)] inline-flex items-center justify-center shrink-0">
                  fx
                </span>
                <input
                  value={formulaInput}
                  onChange={(e) => setFormulaInput(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === "Enter") void handleApplyFormula();
                  }}
                  placeholder="列公式（如 =[数量]*[单价]）"
                  disabled={actionDisabled}
                  className="swiss-field flex-1 min-w-0 h-8 rounded-[3px] px-2.5 font-mono text-xs"
                />
                <button
                  type="button"
                  disabled={actionDisabled || !formulaInput.trim()}
                  onClick={() => void handleApplyFormula()}
                  aria-label="应用公式"
                  data-tooltip="回车应用列公式"
                  data-tooltip-side="bottom"
                  className={iconBtn}
                >
                  <CornerDownLeft className="w-3.5 h-3.5" />
                </button>
              </div>
            </section>
          </div>

          {/* 右栏：04 · FILTER */}
          <div className="lg:col-span-6 px-5 py-4 lg:pl-6 space-y-3.5 border-t lg:border-t-0 border-[var(--swiss-rule)]">
            <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
              <span>04 · FILTER</span>
              <span className="tracking-[0.12em] tabular-nums">
                {selectedValCount > 0 ? `${selectedValCount} VALUES` : "CONFIRM TO APPLY"}
              </span>
            </div>

            {/* 筛选条件行（统一样式模板） */}
            <ModalRuleList
              title="筛选条件"
              rowCount={conditions.length}
              addTooltip="添加条件行"
              addDisabled={actionDisabled}
              onAdd={() =>
                setConditions((prev) => [
                  ...prev,
                  { id: condSeqRef.current++, kind: "contains", value: "", value2: "" },
                ])
              }
            >
              {conditions.map((cond) => {
                const needVal = cond.kind !== "is_null" && cond.kind !== "is_not_null";
                const needVal2 = cond.kind === "between";
                return (
                  <ModalRuleRow
                    key={cond.id}
                    onRemove={() =>
                      setConditions((prev) => prev.filter((item) => item.id !== cond.id))
                    }
                    removeDisabled={actionDisabled}
                  >
                    <SwissSelect
                      ariaLabel="条件运算符"
                      size="sm"
                      value={cond.kind}
                      onChange={(kind) =>
                        setConditions((prev) =>
                          prev.map((item) => (item.id === cond.id ? { ...item, kind } : item))
                        )
                      }
                      options={FILTER_KIND_OPTIONS}
                      disabled={actionDisabled}
                      className="w-26 shrink-0"
                    />
                    {needVal && (
                      <input
                        value={cond.value}
                        onChange={(e) =>
                          setConditions((prev) =>
                            prev.map((item) =>
                              item.id === cond.id ? { ...item, value: e.target.value } : item
                            )
                          )
                        }
                        onKeyDown={(e) => e.stopPropagation()}
                        placeholder={needVal2 ? "起始值" : "输入条件值..."}
                        disabled={actionDisabled}
                        className="swiss-field flex-1 min-w-0 h-7 rounded-[3px] px-2 text-xs"
                      />
                    )}
                    {needVal2 && (
                      <input
                        value={cond.value2}
                        onChange={(e) =>
                          setConditions((prev) =>
                            prev.map((item) =>
                              item.id === cond.id ? { ...item, value2: e.target.value } : item
                            )
                          )
                        }
                        onKeyDown={(e) => e.stopPropagation()}
                        placeholder="结束值"
                        disabled={actionDisabled}
                        className="swiss-field flex-1 min-w-0 h-7 rounded-[3px] px-2 text-xs"
                      />
                    )}
                  </ModalRuleRow>
                );
              })}
            </ModalRuleList>

            {/* 去重值筛选复选框（含计数，默认 5 行高度 = 140px） */}
            <div className="space-y-1.5 pt-2 border-t border-[var(--swiss-rule)]">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-[12.5px] text-[var(--swiss-ink-secondary)]">
                  值筛选
                </span>
                <div className="flex items-center gap-3 font-mono text-[10.5px] tracking-[0.12em] uppercase">
                  <button
                    type="button"
                    disabled={actionDisabled || topValues.length === 0}
                    onClick={() => {
                      const vals = new Set<string>();
                      let hasNull = false;
                      for (const item of topValues) {
                        if (item.value === null) hasNull = true;
                        else vals.add(item.value);
                      }
                      setSelectedVals(vals);
                      setIncludeNull(hasNull);
                    }}
                    className="text-[var(--swiss-accent)] hover:underline underline-offset-4 cursor-pointer disabled:opacity-40"
                  >
                    全选
                  </button>
                  <button
                    type="button"
                    disabled={actionDisabled}
                    onClick={() => {
                      setSelectedVals(new Set());
                      setIncludeNull(false);
                    }}
                    className="text-[var(--swiss-ink-muted)] hover:text-[var(--swiss-ink)] hover:underline underline-offset-4 cursor-pointer disabled:opacity-40"
                  >
                    清空
                  </button>
                </div>
              </div>

              <div className="relative flex items-center">
                <Search className="w-3.5 h-3.5 absolute left-2.5 text-[var(--swiss-ink-muted)] pointer-events-none" />
                <input
                  value={valSearch}
                  onChange={(e) => setValSearch(e.target.value)}
                  onKeyDown={(e) => e.stopPropagation()}
                  placeholder="搜索去重值..."
                  disabled={actionDisabled}
                  className="swiss-field w-full h-7.5 pl-8 pr-2.5 rounded-[3px] text-xs"
                />
              </div>

              <div className="h-[140px] overflow-y-auto rounded-[4px] border border-[var(--swiss-rule)] bg-[var(--swiss-bg)] divide-y divide-[var(--swiss-rule)]/60">
                {loadingVals ? (
                  <div className="h-full flex items-center justify-center text-xs text-[var(--swiss-ink-muted)]">
                    加载中...
                  </div>
                ) : topValues.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-xs text-[var(--swiss-ink-muted)]">
                    无可选值
                  </div>
                ) : (
                  topValues.map((item, idx) => {
                    const checked =
                      item.value === null ? includeNull : selectedVals.has(item.value);
                    return (
                      <label
                        key={`${item.value ?? "__null__"}-${idx}`}
                        className="h-7 px-2.5 flex items-center justify-between gap-2 text-xs hover:bg-[var(--swiss-accent-soft)] cursor-pointer transition-colors"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleValue(item)}
                            className="shrink-0"
                          />
                          <span
                            className={`truncate ${
                              item.value === null
                                ? "font-mono italic text-[var(--swiss-ink-muted)]"
                                : "text-[var(--swiss-ink)]"
                            }`}
                          >
                            {item.value === null ? "(NULL)" : item.value === "" ? "(空文本)" : item.value}
                          </span>
                        </span>
                        <span className="font-mono text-[11px] tabular-nums text-[var(--swiss-ink-muted)] shrink-0">
                          {item.count.toLocaleString()}
                        </span>
                      </label>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </div>

        {/* 底部统一操作栏 */}
        <div
          className="px-5 py-3 border-t flex items-center justify-end gap-2"
          style={{ borderColor: "var(--swiss-rule)" }}
        >
          <button
            type="button"
            disabled={busy}
            onClick={() => setActiveModal(null)}
            className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            disabled={actionDisabled}
            onClick={() => void handleConfirmFilter()}
            className="swiss-btn-primary px-4 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer disabled:opacity-50"
          >
            {busy ? "处理中..." : "确认"}
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
