import React, { useEffect, useRef, useState } from "react";
import {
  ArrowDownAZ,
  ArrowUpAZ,
  Check,
  Filter,
  Plus,
  RefreshCw,
  Trash2,
  Type,
  X,
} from "lucide-react";
import { api } from "../../api/tauri";
import {
  formatError,
  type CastPreviewResponse,
  type ColumnMeta,
  type ColumnType,
  type FilterKind,
  type FilterSpec,
  type SheetMeta,
  type TopValueItem,
} from "../../types/grid";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";

interface ColumnHeaderMenuProps {
  sheet: SheetMeta;
  column: ColumnMeta;
  colIndex: number;
  x: number;
  y: number;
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
  onClose,
}) => {
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const setHeavyOpPrompt = useWorkspaceStore((s) => s.setHeavyOpPrompt);
  const [tab, setTab] = useState<"filter" | "type" | "manage">("filter");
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

  const handleSort = async (dir: "ASC" | "DESC") => {
    try {
      const updated = await api.applySortFilter(
        sheet.sheetId,
        [{ colId: column.colId, direction: dir }],
        sheet.filterSpecs
      );
      upsertSheet(updated);
      onClose();
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  const applyFilter = async (mode: "values" | "condition" | "clear") => {
    try {
      const others = sheet.filterSpecs.filter((f) => f.colId !== column.colId);
      let nextFilters: FilterSpec[] = others;
      if (mode === "values" && (selectedVals.size > 0 || includeNull)) {
        nextFilters = [
          ...others,
          {
            colId: column.colId,
            kind: "values_in",
            values: Array.from(selectedVals),
            includeNull,
          },
        ];
      } else if (mode === "condition") {
        nextFilters = [
          ...others,
          {
            colId: column.colId,
            kind: condKind,
            values: [],
            value: condVal || null,
            value2: condVal2 || null,
          },
        ];
      }
      const updated = await api.applySortFilter(
        sheet.sheetId,
        sheet.sortSpecs,
        nextFilters
      );
      upsertSheet(updated);
      onClose();
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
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
      onContextMenu={(e) => e.preventDefault()}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="fixed z-50 w-84 rounded-2xl border shadow-xl overflow-hidden flex flex-col text-[13px]"
        style={{
          left: Math.max(8, clampedX),
          top: Math.max(8, clampedY),
          backgroundColor: "var(--md-surface-container-low)",
          borderColor: "var(--md-outline-variant)",
          color: "var(--md-on-surface)",
        }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-3 py-2.5 border-b"
          style={{ borderColor: "var(--md-outline-variant)" }}
        >
          <div className="truncate font-semibold text-[13px]">
            {column.name}{" "}
            <span
              className="ml-1 px-1.5 py-0.5 rounded text-[11px] font-mono"
              style={{
                backgroundColor: "var(--md-secondary-container)",
                color: "var(--md-on-secondary-container)",
              }}
            >
              {column.dataType}
            </span>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-full hover:opacity-80 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Quick Sort Bar */}
        <div
          className="grid grid-cols-2 gap-1.5 px-3 py-2 border-b"
          style={{ borderColor: "var(--md-outline-variant)" }}
        >
          <button
            onClick={() => handleSort("ASC")}
            className="flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-[13px] font-medium cursor-pointer"
            style={{ backgroundColor: "var(--md-surface-container-high)" }}
          >
            <ArrowUpAZ className="w-4 h-4" /> 升序排列
          </button>
          <button
            onClick={() => handleSort("DESC")}
            className="flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-[13px] font-medium cursor-pointer"
            style={{ backgroundColor: "var(--md-surface-container-high)" }}
          >
            <ArrowDownAZ className="w-4 h-4" /> 降序排列
          </button>
        </div>

        {/* Sub-tabs */}
        <div
          className="grid grid-cols-3 text-[13px] border-b"
          style={{ borderColor: "var(--md-outline-variant)" }}
        >
          {[
            { id: "filter", label: "筛选", icon: Filter },
            { id: "type", label: "列类型", icon: Type },
            { id: "manage", label: "列管理", icon: Plus },
          ].map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id as typeof tab)}
                className="flex items-center justify-center gap-1 py-2 cursor-pointer font-medium"
                style={{
                  borderBottom: active ? "2px solid var(--md-primary)" : "2px solid transparent",
                  color: active ? "var(--md-primary)" : "var(--md-on-surface-variant)",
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
                  <select
                    value={condKind}
                    onChange={(e) => setCondKind(e.target.value as FilterKind)}
                    className="rounded-lg border px-2 py-1 text-xs"
                    style={{
                      backgroundColor: "var(--md-surface-container-lowest)",
                      borderColor: "var(--md-outline-variant)",
                    }}
                  >
                    <option value="contains">包含</option>
                    <option value="not_contains">不包含</option>
                    <option value="equals">等于</option>
                    <option value="not_equals">不等于</option>
                    <option value="starts_with">开头是</option>
                    <option value="ends_with">结尾是</option>
                    <option value="gt">大于 (&gt;)</option>
                    <option value="gte">大于等于 (&gt;=)</option>
                    <option value="lt">小于 (&lt;)</option>
                    <option value="lte">小于等于 (&lt;=)</option>
                    <option value="between">介于</option>
                    <option value="is_null">为空</option>
                    <option value="is_not_null">非空</option>
                  </select>
                  {condKind !== "is_null" && condKind !== "is_not_null" && (
                    <input
                      value={condVal}
                      onChange={(e) => setCondVal(e.target.value)}
                      placeholder="条件值"
                      className="flex-1 min-w-0 rounded-lg border px-2 py-1 text-xs"
                      style={{
                        backgroundColor: "var(--md-surface-container-lowest)",
                        borderColor: "var(--md-outline-variant)",
                      }}
                    />
                  )}
                </div>
                {condKind === "between" && (
                  <input
                    value={condVal2}
                    onChange={(e) => setCondVal2(e.target.value)}
                    placeholder="上限值"
                    className="w-full rounded-lg border px-2 py-1 text-xs"
                    style={{
                      backgroundColor: "var(--md-surface-container-lowest)",
                      borderColor: "var(--md-outline-variant)",
                    }}
                  />
                )}
                <button
                  onClick={() => applyFilter("condition")}
                  className="w-full py-1.5 rounded-lg font-medium cursor-pointer"
                  style={{
                    backgroundColor: "var(--md-primary-container)",
                    color: "var(--md-on-primary-container)",
                  }}
                >
                  应用条件筛选
                </button>
              </div>

              <div
                className="pt-2 border-t space-y-1.5"
                style={{ borderColor: "var(--md-outline-variant)" }}
              >
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索 Top 值勾选..."
                  className="w-full rounded-lg border px-2 py-1 text-xs"
                  style={{
                    backgroundColor: "var(--md-surface-container-lowest)",
                    borderColor: "var(--md-outline-variant)",
                  }}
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
                              ? "var(--md-primary-container)"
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
                    className="flex-1 py-1.5 rounded-lg font-medium cursor-pointer disabled:opacity-40"
                    style={{
                      backgroundColor: "var(--md-primary)",
                      color: "var(--md-on-primary)",
                    }}
                  >
                    按勾选筛选 ({selectedVals.size + (includeNull ? 1 : 0)})
                  </button>
                  <button
                    onClick={() => applyFilter("clear")}
                    className="px-2.5 py-1.5 rounded-lg cursor-pointer"
                    style={{ backgroundColor: "var(--md-surface-container-high)" }}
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
                      className="flex items-center justify-between px-2 py-1.5 rounded-lg border text-left cursor-pointer"
                      style={{
                        borderColor: active
                          ? "var(--md-primary)"
                          : "var(--md-outline-variant)",
                        backgroundColor: active
                          ? "var(--md-primary-container)"
                          : "var(--md-surface-container-lowest)",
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
                  className="p-2 rounded-lg space-y-1 text-[11px]"
                  style={{
                    backgroundColor:
                      castPreview.invalidCount > 0
                        ? "var(--md-error-container)"
                        : "var(--md-tertiary-container)",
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
                className="w-full py-1.5 rounded-lg font-medium cursor-pointer disabled:opacity-40"
                style={{
                  backgroundColor: "var(--md-primary)",
                  color: "var(--md-on-primary)",
                }}
              >
                执行列类型转换
              </button>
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
                    className="flex-1 rounded-lg border px-2 py-1"
                    style={{
                      backgroundColor: "var(--md-surface-container-lowest)",
                      borderColor: "var(--md-outline-variant)",
                    }}
                  />
                  <button
                    onClick={handleRename}
                    className="px-3 py-1 rounded-lg font-medium cursor-pointer"
                    style={{
                      backgroundColor: "var(--md-primary)",
                      color: "var(--md-on-primary)",
                    }}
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
                    className="flex-1 rounded-lg border px-2 py-1"
                    style={{
                      backgroundColor: "var(--md-surface-container-lowest)",
                      borderColor: "var(--md-outline-variant)",
                    }}
                  />
                  <button
                    onClick={handleAddRight}
                    className="px-3 py-1 rounded-lg font-medium cursor-pointer"
                    style={{
                      backgroundColor: "var(--md-secondary-container)",
                      color: "var(--md-on-secondary-container)",
                    }}
                  >
                    插入
                  </button>
                </div>
              </div>

              <div
                className="pt-2 border-t"
                style={{ borderColor: "var(--md-outline-variant)" }}
              >
                <button
                  onClick={handleDropCol}
                  className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded-lg font-medium cursor-pointer"
                  style={{
                    backgroundColor: "var(--md-error-container)",
                    color: "var(--md-on-error-container)",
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
