import React, { useEffect, useRef, useState } from "react";
import {
  ArrowDownAZ,
  ArrowUpAZ,
  BarChart3,
  Check,
  Columns2,
  Filter,
  Plus,
  RefreshCw,
  Sparkles,
  Split,
  Trash2,
  Type,
  X,
} from "lucide-react";
import { api } from "../../api/tauri";
import { SwissSelect } from "../../shell";
import {
  formatError,
  type CastPreviewResponse,
  type ColumnMeta,
  type ColumnTransformKind,
  type ColumnType,
  type FilterKind,
  type FilterSpec,
  type SheetMeta,
  type TopValueItem,
} from "../../types/grid";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { applyColumnSort, clearSheetView, replaceColumnFilter } from "../workspace/viewActions";
import { extractActiveViewAction } from "../workspace/workspaceActions";

interface ColumnHeaderMenuProps {
  sheet: SheetMeta;
  column: ColumnMeta;
  colIndex: number;
  x: number;
  y: number;
  onOpenProfile?: () => void;
  onClose: () => void;
}

const COLUMN_TYPES: { value: ColumnType; label: string }[] = [
  { value: "VARCHAR", label: "文本 (VARCHAR)" },
  { value: "BIGINT", label: "整数 (BIGINT)" },
  { value: "DOUBLE", label: "小数 (DOUBLE)" },
  { value: "DATE", label: "日期 (DATE)" },
  { value: "TIMESTAMP", label: "日期时间 (TIMESTAMP)" },
  { value: "BOOLEAN", label: "布尔 (BOOLEAN)" },
];

export const ColumnHeaderMenu: React.FC<ColumnHeaderMenuProps> = ({
  sheet,
  column,
  colIndex,
  x,
  y,
  onOpenProfile,
  onClose,
}) => {
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const setHeavyOpPrompt = useWorkspaceStore((s) => s.setHeavyOpPrompt);
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const viewBusy = useWorkspaceStore((s) => Boolean(s.viewBusySheetIds[sheet.sheetId]));
  const [tab, setTab] = useState<"filter" | "type" | "clean" | "manage">("filter");
  const [fillVal, setFillVal] = useState("");
  const [fillIncludeEmpty, setFillIncludeEmpty] = useState(true);
  const castSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Filter state
  const [search, setSearch] = useState("");
  const [topValues, setTopValues] = useState<TopValueItem[]>([]);
  const [loadingVals, setLoadingVals] = useState(false);
  const [selectedVals, setSelectedVals] = useState<Set<string>>(() => {
    const existing = sheet.filterSpecs.find(
      (f) => f.colId === column.colId && f.kind === "values_in"
    );
    return new Set(existing?.values ?? []);
  });
  const [includeNull, setIncludeNull] = useState<boolean>(() => {
    const existing = sheet.filterSpecs.find(
      (f) => f.colId === column.colId && f.kind === "values_in"
    );
    return Boolean(existing?.includeNull);
  });
  const [condKind, setCondKind] = useState<FilterKind>("contains");
  const [condVal, setCondVal] = useState("");
  const [condVal2, setCondVal2] = useState("");

  // Cast type state
  const [targetType, setTargetType] = useState<ColumnType>(column.dataType);
  const [castPreview, setCastPreview] = useState<CastPreviewResponse | null>(null);
  const [nullifyInvalid, setNullifyInvalid] = useState(false);
  const [loadingCast, setLoadingCast] = useState(false);

  // Manage state
  const [renameVal, setRenameVal] = useState(column.name);
  const [newColName, setNewColName] = useState("");

  useEffect(() => {
    if (tab !== "filter") return;
    let alive = true;
    const delayMs = search ? 250 : 0;
    const timer = window.setTimeout(() => {
      setLoadingVals(true);
      api
        .getColumnTopValues(sheet.sheetId, column.colId, search || undefined, 80)
        .then((list) => {
          if (alive) setTopValues(list);
        })
        .catch((e) => {
          if (alive) pushToast("error", formatError(e).message);
        })
        .finally(() => {
          if (alive) setLoadingVals(false);
        });
    }, delayMs);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [tab, sheet.sheetId, column.colId, search, pushToast]);

  const handleSort = async (dir: "ASC" | "DESC", append = false) => {
    const ok = await applyColumnSort(sheet.sheetId, column.colId, dir, append);
    if (ok) onClose();
  };

  const applyFilter = async (mode: "values" | "condition" | "clear") => {
    let nextFilter: FilterSpec | null = null;
    if (mode === "values" && (selectedVals.size > 0 || includeNull)) {
      nextFilter = {
        colId: column.colId,
        kind: "values_in",
        values: Array.from(selectedVals),
        includeNull,
      };
    } else if (mode === "condition") {
      nextFilter = {
        colId: column.colId,
        kind: condKind,
        values: [],
        value: condVal || null,
        value2: condVal2 || null,
      };
    }
    const ok = await replaceColumnFilter(sheet.sheetId, column.colId, nextFilter);
    if (ok) onClose();
  };

  const handlePreviewCast = async (ty: ColumnType) => {
    const seq = ++castSeqRef.current;
    setTargetType(ty);
    setCastPreview(null);
    if (ty === column.dataType) {
      setLoadingCast(false);
      return;
    }
    setLoadingCast(true);
    try {
      const res = await api.castColumnPreview(sheet.sheetId, column.colId, ty);
      if (mountedRef.current && seq === castSeqRef.current) {
        setCastPreview(res);
      }
    } catch (e) {
      if (mountedRef.current && seq === castSeqRef.current) {
        pushToast("error", formatError(e).message);
      }
    } finally {
      if (mountedRef.current && seq === castSeqRef.current) {
        setLoadingCast(false);
      }
    }
  };

  const handleApplyCast = () => {
    if (targetType === column.dataType) return;
    onClose();
    setHeavyOpPrompt({
      title: `转换列「${column.name}」为 ${targetType}`,
      description:
        castPreview && castPreview.invalidCount > 0
          ? `检测到 ${castPreview.invalidCount.toLocaleString()} 行无法解析的值将${
              nullifyInvalid ? "被置为空(NULL)" : "阻止转换"
            }。列类型转换执行后不可撤销`
          : "列类型转换执行后不可撤销",
      onConfirm: async () => {
        try {
          const updated = await api.castColumnApply(
            sheet.sheetId,
            column.colId,
            targetType,
            nullifyInvalid
          );
          upsertSheet(updated);
          pushToast("success", `已将「${column.name}」转换为 ${targetType}`);
        } catch (e) {
          pushToast("error", formatError(e).message);
        }
      },
    });
  };

  const handleRename = async () => {
    try {
      const updated = await api.renameColumn(sheet.sheetId, column.colId, renameVal);
      upsertSheet(updated);
      pushToast("success", "列名已更新");
      onClose();
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  const handleAddRight = async () => {
    try {
      const updated = await api.addColumn(
        sheet.sheetId,
        newColName || String(sheet.columns.length + 1),
        colIndex + 1
      );
      upsertSheet(updated);
      pushToast("success", "已在右侧插入新列");
      onClose();
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  const isVarchar = column.dataType === "VARCHAR";

  const guardActiveViewForClean = (actionTitle: string, proceed: () => void) => {
    if (!sheet.hasActiveView) {
      proceed();
      return;
    }
    onClose();
    setHeavyOpPrompt({
      title: `当前处于筛选或排序视图`,
      description: `「${actionTitle}」将作用于完整物理表，请先清除筛选/排序视图，或将当前视图提取为新表后再执行。`,
      confirmLabel: "清除视图",
      isActiveViewBlock: true,
      onConfirm: async () => {
        const ok = await clearSheetView(sheet.sheetId);
        if (ok) pushToast("info", "已清除视图，请重新执行清洗操作");
      },
      onExtractNewSheet: () => extractActiveViewAction(sheet.sheetId),
    });
  };

  const requestQuickTransform = (
    kind: ColumnTransformKind,
    title: string,
    options?: { fillValue?: string; includeEmptyStrings?: boolean }
  ) => {
    guardActiveViewForClean(title, () => {
      onClose();
      setHeavyOpPrompt({
        title: `${title} · 「${column.name}」`,
        description: "向量化清洗将直接改写物理表整列，执行后不可撤销并清空当前表撤销记录。",
        confirmLabel: "确认执行",
        onConfirm: async () => {
          try {
            const res = await api.applyColumnTransform({
              operationId: `tx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              sheetId: sheet.sheetId,
              colId: column.colId,
              kind,
              fillValue: options?.fillValue ?? null,
              includeEmptyStrings: options?.includeEmptyStrings ?? true,
            });
            if (res.skippedNoChange) {
              pushToast("info", `「${column.name}」无需要修改的单元格，已保持原状`);
              return;
            }
            upsertSheet(res.sheet);
            pushToast(
              "success",
              `${title}完成：更新 ${res.affectedRows.toLocaleString()} 行（${res.elapsedMs.toFixed(0)} ms）`
            );
          } catch (e) {
            pushToast("error", formatError(e).message);
          }
        },
      });
    });
  };

  const handleOpenSplitModal = () => {
    guardActiveViewForClean("拆分列", () => {
      onClose();
      setActiveModal("splitColumn", sheet.sheetId, column.colId);
    });
  };

  const handleOpenConcatModal = () => {
    guardActiveViewForClean("拼接多列", () => {
      onClose();
      setActiveModal("concatColumns", sheet.sheetId, column.colId);
    });
  };

  const handleDropCol = () => {
    onClose();
    setHeavyOpPrompt({
      title: `删除列「${column.name}」`,
      description: "删除列属于不可撤销的结构重操作，是否确认永久移除该列？",
      onConfirm: async () => {
        try {
          const updated = await api.dropColumn(sheet.sheetId, column.colId);
          upsertSheet(updated);
          pushToast("success", `已删除列「${column.name}」`);
        } catch (e) {
          pushToast("error", formatError(e).message);
        }
      },
    });
  };

  const clampedX = Math.min(x, window.innerWidth - 336);
  const clampedY = Math.min(y, window.innerHeight - 430);

  return (
    <div
      className="fixed inset-0 z-40"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        }
      }}
      onContextMenu={(e) => e.preventDefault()}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="swiss-popover fixed z-50 w-84 rounded-[6px] overflow-hidden flex flex-col text-[12.5px]"
        style={{
          left: Math.max(8, clampedX),
          top: Math.max(8, clampedY),
          color: "var(--swiss-ink)",
        }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-3 py-2.5 border-b"
          style={{ borderColor: "var(--swiss-rule)" }}
        >
          <div className="truncate font-semibold text-[13px]">
            {column.name}{" "}
            <span
              className="ml-1 px-1.5 py-0.5 rounded text-[11px] font-mono"
              style={{
                backgroundColor: "var(--swiss-surface-alt)",
                color: "var(--swiss-ink)",
              }}
            >
              {column.dataType}
            </span>
          </div>
          <div className="shrink-0 flex items-center gap-0.5">
            {onOpenProfile && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenProfile();
                }}
                data-tooltip="列数据剖析（空值 / 分布 / Top 频次）"
                className="h-6 px-1.5 rounded-[4px] flex items-center gap-1 text-[11px] font-medium text-[var(--swiss-accent)] hover:bg-[var(--swiss-accent-soft)] transition-colors cursor-pointer"
              >
                <BarChart3 className="w-3.5 h-3.5" />
                <span>剖析</span>
              </button>
            )}
            <button
              onClick={onClose}
              className="w-6 h-6 rounded-[4px] flex items-center justify-center hover:bg-[var(--swiss-active)] transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Quick Sort Bar */}
        <div
          className="px-3 py-2 border-b space-y-1.5"
          style={{ borderColor: "var(--swiss-rule)" }}
        >
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              disabled={viewBusy}
              onClick={(e) => void handleSort("ASC", e.shiftKey)}
              data-tooltip="点击设为主排序，按住 Shift 追加次排序"
              className="swiss-btn-secondary flex items-center justify-center gap-1.5 py-1.5 rounded-[4px] text-xs font-medium cursor-pointer disabled:opacity-40"
            >
              <ArrowUpAZ className="w-3.5 h-3.5" /> 升序排列
            </button>
            <button
              type="button"
              disabled={viewBusy}
              onClick={(e) => void handleSort("DESC", e.shiftKey)}
              data-tooltip="点击设为主排序，按住 Shift 追加次排序"
              className="swiss-btn-secondary flex items-center justify-center gap-1.5 py-1.5 rounded-[4px] text-xs font-medium cursor-pointer disabled:opacity-40"
            >
              <ArrowDownAZ className="w-3.5 h-3.5" /> 降序排列
            </button>
          </div>
          {sheet.sortSpecs.length > 0 && (
            <div className="flex items-center justify-between text-[11px] text-[var(--swiss-ink-muted)] pt-0.5">
              <span>多列次排序</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={viewBusy}
                  onClick={() => void handleSort("ASC", true)}
                  className="px-1.5 py-0.5 rounded-[3px] hover:bg-[var(--swiss-active)] hover:text-[var(--swiss-ink)] transition-colors cursor-pointer disabled:opacity-40"
                >
                  + 升序
                </button>
                <button
                  type="button"
                  disabled={viewBusy}
                  onClick={() => void handleSort("DESC", true)}
                  className="px-1.5 py-0.5 rounded-[3px] hover:bg-[var(--swiss-active)] hover:text-[var(--swiss-ink)] transition-colors cursor-pointer disabled:opacity-40"
                >
                  + 降序
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Sub-tabs */}
        <div
          className="grid grid-cols-4 text-[12.5px] border-b"
          style={{ borderColor: "var(--swiss-rule)" }}
        >
          {[
            { id: "filter", label: "筛选", icon: Filter },
            { id: "type", label: "类型", icon: Type },
            { id: "clean", label: "清洗", icon: Sparkles },
            { id: "manage", label: "管理", icon: Plus },
          ].map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id as typeof tab)}
                className="flex items-center justify-center gap-1 py-2 cursor-pointer font-medium"
                style={{
                  borderBottom: active ? "2px solid var(--swiss-accent)" : "2px solid transparent",
                  color: active ? "var(--swiss-accent)" : "var(--swiss-ink-secondary)",
                }}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

        {/* Tab Body */}
        <div className="p-3 space-y-2.5 max-h-80 overflow-y-auto text-[13px]">
          {tab === "filter" && (
            <>
              <div className="space-y-1.5">
                <div className="text-[11px] opacity-75">条件筛选</div>
                <div className="flex gap-1.5">
                  <SwissSelect
                    ariaLabel="条件筛选运算符"
                    size="sm"
                    value={condKind}
                    onChange={setCondKind}
                    options={[
                      { value: "contains" as const, label: "包含" },
                      { value: "not_contains" as const, label: "不包含" },
                      { value: "equals" as const, label: "等于" },
                      { value: "not_equals" as const, label: "不等于" },
                      { value: "starts_with" as const, label: "开头是" },
                      { value: "ends_with" as const, label: "结尾是" },
                      { value: "gt" as const, label: "大于 (>)" },
                      { value: "gte" as const, label: "大于等于 (>=)" },
                      { value: "lt" as const, label: "小于 (<)" },
                      { value: "lte" as const, label: "小于等于 (<=)" },
                      { value: "between" as const, label: "介于" },
                      { value: "is_null" as const, label: "为空" },
                      { value: "is_not_null" as const, label: "非空" },
                    ]}
                    className={
                      condKind === "is_null" || condKind === "is_not_null"
                        ? "w-full"
                        : "w-28"
                    }
                  />
                  {condKind !== "is_null" && condKind !== "is_not_null" && (
                    <input
                      value={condVal}
                      onChange={(e) => setCondVal(e.target.value)}
                      placeholder="条件值"
                      className="swiss-field flex-1 min-w-0 h-7 rounded-[3px] px-2 text-xs"
                    />
                  )}
                </div>
                {condKind === "between" && (
                  <input
                    value={condVal2}
                    onChange={(e) => setCondVal2(e.target.value)}
                    placeholder="上限值"
                    className="swiss-field w-full rounded-[4px] px-2 py-1 text-xs"
                  />
                )}
                <button
                  onClick={() => applyFilter("condition")}
                  className="w-full py-1.5 rounded-[4px] border font-medium text-xs cursor-pointer transition-colors hover:brightness-95"
                  style={{
                    backgroundColor: "var(--swiss-accent-soft)",
                    borderColor: "color-mix(in srgb, var(--swiss-accent) 30%, transparent)",
                    color: "var(--grid-accent-ink)",
                  }}
                >
                  应用条件筛选
                </button>
              </div>

              <div
                className="pt-2 border-t space-y-1.5"
                style={{ borderColor: "var(--swiss-rule)" }}
              >
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索 Top 值勾选..."
                  className="swiss-field w-full rounded-[4px] px-2 py-1 text-xs"
                />
                <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
                  {loadingVals ? (
                    <div className="py-3 text-center opacity-60">正在聚合 Top 值...</div>
                  ) : (
                    topValues.map((item) => {
                      const isNullItem = item.value === null;
                      const itemKey = isNullItem ? "__NULL__" : `v:${item.value}`;
                      const checked = isNullItem
                        ? includeNull
                        : selectedVals.has(item.value as string);
                      return (
                        <label
                          key={itemKey}
                          className="flex items-center justify-between gap-2 px-1.5 py-1 rounded hover:opacity-90 cursor-pointer"
                          style={{
                            backgroundColor: checked
                              ? "var(--swiss-accent-soft)"
                              : "transparent",
                          }}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                if (isNullItem) {
                                  setIncludeNull((prev) => !prev);
                                } else {
                                  const val = item.value as string;
                                  const next = new Set(selectedVals);
                                  if (checked) next.delete(val);
                                  else next.add(val);
                                  setSelectedVals(next);
                                }
                              }}
                            />
                            <span className="truncate">
                              {isNullItem ? "(空值 NULL)" : item.value}
                            </span>
                          </div>
                          <span className="text-[10px] opacity-60 shrink-0">
                            {item.count.toLocaleString()}
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
                <div className="flex gap-1.5 pt-1">
                  <button
                    onClick={() => applyFilter("values")}
                    disabled={selectedVals.size === 0 && !includeNull}
                    className="swiss-btn-primary flex-1 py-1.5 rounded-[4px] text-xs font-medium cursor-pointer disabled:opacity-40"
                  >
                    按勾选筛选 ({selectedVals.size + (includeNull ? 1 : 0)})
                  </button>
                  <button
                    onClick={() => applyFilter("clear")}
                    className="swiss-btn-secondary px-2.5 py-1.5 rounded-[4px] text-xs cursor-pointer"
                  >
                    清除此列
                  </button>
                </div>
              </div>
            </>
          )}

          {tab === "type" && (
            <div className="space-y-2.5">
              <div className="text-[11px] opacity-75">
                严格显式模式：需转为整数/小数后方支持求和、均值与算术运算。
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {COLUMN_TYPES.map((t) => {
                  const active = targetType === t.value;
                  return (
                    <button
                      key={t.value}
                      onClick={() => handlePreviewCast(t.value)}
                      className="flex items-center justify-between px-2 py-1.5 rounded-[4px] border text-left text-xs cursor-pointer"
                      style={{
                        borderColor: active
                          ? "var(--swiss-accent)"
                          : "var(--swiss-rule)",
                        backgroundColor: active
                          ? "var(--swiss-accent-soft)"
                          : "var(--swiss-bg)",
                      }}
                    >
                      <span className="truncate">{t.label}</span>
                      {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                    </button>
                  );
                })}
              </div>

              {loadingCast && (
                <div className="flex items-center gap-1.5 opacity-70">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" /> 正在扫描全列脏值...
                </div>
              )}

              {castPreview && (
                <div
                  className="p-2 rounded-[4px] border space-y-1 text-[11px]"
                  style={{
                    backgroundColor:
                      castPreview.invalidCount > 0
                        ? "var(--swiss-danger-soft)"
                        : "var(--grid-num-soft)",
                    borderColor: "var(--swiss-rule)",
                  }}
                >
                  <div>
                    非空行：{castPreview.totalNonNull.toLocaleString()}，无法解析脏值：
                    <strong>{castPreview.invalidCount.toLocaleString()}</strong>
                  </div>
                  {castPreview.invalidSamples.length > 0 && (
                    <div className="truncate select-text">
                      样本：{castPreview.invalidSamples.join(" / ")}
                    </div>
                  )}
                  {castPreview.invalidCount > 0 && (
                    <label className="flex items-center gap-1.5 pt-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={nullifyInvalid}
                        onChange={(e) => setNullifyInvalid(e.target.checked)}
                      />
                      <span>将无法转换的脏值置为空 (NULL)</span>
                    </label>
                  )}
                </div>
              )}

              <button
                onClick={handleApplyCast}
                disabled={targetType === column.dataType || loadingCast}
                className="swiss-btn-primary w-full py-1.5 rounded-[4px] text-xs font-medium cursor-pointer disabled:opacity-40"
              >
                执行列类型转换
              </button>
            </div>
          )}

          {tab === "clean" && (
            <div className="space-y-3 text-[12px]">
              {/* 文本处理 */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-[var(--swiss-ink-muted)]">
                  <span>文本处理</span>
                  {!isVarchar && <span className="font-mono text-[10px]">仅 VARCHAR</span>}
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    disabled={!isVarchar}
                    onClick={() => requestQuickTransform("trim", "去首尾空白")}
                    className="swiss-btn-secondary py-1.5 px-2 rounded-[4px] text-xs font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    去首尾空白
                  </button>
                  <button
                    type="button"
                    disabled={!isVarchar}
                    onClick={() => requestQuickTransform("strip_controls", "规范空白与控制符")}
                    data-tooltip="去除换行/Tab/不可见控制符，压缩连续空白并去首尾空格"
                    className="swiss-btn-secondary py-1.5 px-2 rounded-[4px] text-xs font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    规范空白与控制符
                  </button>
                  <button
                    type="button"
                    disabled={!isVarchar}
                    onClick={() => requestQuickTransform("upper", "统一大写")}
                    className="swiss-btn-secondary py-1.5 px-2 rounded-[4px] text-xs font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    统一大写
                  </button>
                  <button
                    type="button"
                    disabled={!isVarchar}
                    onClick={() => requestQuickTransform("lower", "统一小写")}
                    className="swiss-btn-secondary py-1.5 px-2 rounded-[4px] text-xs font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    统一小写
                  </button>
                </div>
              </div>

              {/* 空值处理 */}
              <div
                className="space-y-1.5 pt-2 border-t"
                style={{ borderColor: "var(--swiss-rule)" }}
              >
                <div className="text-[11px] text-[var(--swiss-ink-muted)]">空值处理</div>
                <button
                  type="button"
                  onClick={() =>
                    requestQuickTransform("forward_fill", "向下填充", {
                      includeEmptyStrings: fillIncludeEmpty,
                    })
                  }
                  data-tooltip="用上方最近的非空值向下补齐空行（适合合并单元格导出表）"
                  className="swiss-btn-secondary w-full py-1.5 px-2 rounded-[4px] text-xs font-medium cursor-pointer"
                >
                  向下填充（Forward Fill）
                </button>
                <div className="flex gap-1.5">
                  <input
                    value={fillVal}
                    onChange={(e) => setFillVal(e.target.value)}
                    placeholder={`填充默认值 (${column.dataType})`}
                    className="swiss-field flex-1 rounded-[4px] px-2 py-1 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      requestQuickTransform("fill_null", "空值填充固定值", {
                        fillValue: fillVal,
                        includeEmptyStrings: fillIncludeEmpty,
                      })
                    }
                    className="swiss-btn-primary px-2.5 py-1 rounded-[4px] text-xs font-medium cursor-pointer"
                  >
                    填充
                  </button>
                </div>
                {isVarchar && (
                  <label className="flex items-center gap-1.5 text-[11px] text-[var(--swiss-ink-secondary)] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={fillIncludeEmpty}
                      onChange={(e) => setFillIncludeEmpty(e.target.checked)}
                      className="rounded cursor-pointer"
                    />
                    <span>同时将空字符串 (&quot;&quot;) 视为空位</span>
                  </label>
                )}
              </div>

              {/* 结构变换 */}
              <div
                className="space-y-1.5 pt-2 border-t"
                style={{ borderColor: "var(--swiss-rule)" }}
              >
                <div className="text-[11px] text-[var(--swiss-ink-muted)]">结构变换</div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    disabled={!isVarchar}
                    onClick={handleOpenSplitModal}
                    className="swiss-btn-secondary flex items-center justify-center gap-1 py-1.5 px-2 rounded-[4px] text-xs font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Split className="w-3.5 h-3.5" /> 拆分此列…
                  </button>
                  <button
                    type="button"
                    disabled={sheet.columns.length < 2}
                    onClick={handleOpenConcatModal}
                    className="swiss-btn-secondary flex items-center justify-center gap-1 py-1.5 px-2 rounded-[4px] text-xs font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Columns2 className="w-3.5 h-3.5" /> 拼接多列…
                  </button>
                </div>
              </div>
            </div>
          )}

          {tab === "manage" && (
            <div className="space-y-3">
              <div className="space-y-1">
                <div className="text-[11px] opacity-75">重命名当前列</div>
                <div className="flex gap-1.5">
                  <input
                    value={renameVal}
                    onChange={(e) => setRenameVal(e.target.value)}
                    className="swiss-field flex-1 rounded-[4px] px-2 py-1 text-xs"
                  />
                  <button
                    onClick={handleRename}
                    className="swiss-btn-primary px-3 py-1 rounded-[4px] text-xs font-medium cursor-pointer"
                  >
                    确定
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                <div className="text-[11px] opacity-75">在右侧插入新列 (VARCHAR)</div>
                <div className="flex gap-1.5">
                  <input
                    value={newColName}
                    onChange={(e) => setNewColName(e.target.value)}
                    placeholder={String(sheet.columns.length + 1)}
                    className="swiss-field flex-1 rounded-[4px] px-2 py-1 text-xs"
                  />
                  <button
                    onClick={handleAddRight}
                    className="swiss-btn-secondary px-3 py-1 rounded-[4px] text-xs font-medium cursor-pointer"
                  >
                    插入
                  </button>
                </div>
              </div>

              <div
                className="pt-2 border-t"
                style={{ borderColor: "var(--swiss-rule)" }}
              >
                <button
                  onClick={handleDropCol}
                  className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded-[4px] border text-xs font-medium cursor-pointer"
                  style={{
                    backgroundColor: "var(--swiss-danger-soft)",
                    borderColor: "color-mix(in srgb, var(--swiss-danger) 30%, transparent)",
                    color: "var(--swiss-danger-ink)",
                  }}
                >
                  <Trash2 className="w-3.5 h-3.5" /> 删除此列
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
