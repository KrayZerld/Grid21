import React, { useCallback, useEffect, useRef, useState } from "react";
import { BarChart3, RefreshCw, X } from "lucide-react";
import { api } from "../../api/tauri";
import { isTopOverlay, popOverlay, pushOverlay } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import {
  formatError,
  type ColumnMeta,
  type ColumnProfileResponse,
  type SheetMeta,
} from "../../types/grid";
import { replaceColumnFilter } from "../workspace/viewActions";

interface ColumnProfilePopoverProps {
  sheet: SheetMeta;
  column: ColumnMeta;
  x: number;
  y: number;
  onClose: () => void;
}

function formatFloat(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return "—";
  if (Math.abs(val) >= 1_000_000 || (Math.abs(val) > 0 && Math.abs(val) < 0.001)) {
    return val.toExponential(3);
  }
  return Number(val.toFixed(4)).toLocaleString();
}

export const ColumnProfilePopover: React.FC<ColumnProfilePopoverProps> = ({
  sheet,
  column,
  x,
  y,
  onClose,
}) => {
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const viewBusy = useWorkspaceStore((s) => Boolean(s.viewBusySheetIds[sheet.sheetId]));
  const [profile, setProfile] = useState<ColumnProfileResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [staleConflict, setStaleConflict] = useState(false);
  const reqSeqRef = useRef(0);
  const dialogRef = useRef<HTMLDivElement>(null);

  const handleClose = useCallback(() => {
    void api.cancelColumnProfile().catch(() => {});
    onClose();
  }, [onClose]);

  useEffect(() => {
    const layerId = Symbol("column-profile");
    pushOverlay(layerId, () => dialogRef.current);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isTopOverlay(layerId)) {
        e.preventDefault();
        e.stopPropagation();
        handleClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      popOverlay(layerId, dialogRef.current);
    };
  }, [handleClose]);

  const loadProfile = useCallback(() => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setErrorMsg(null);
    setStaleConflict(false);

    api
      .getColumnProfile(sheet.sheetId, column.colId)
      .then((res) => {
        if (seq !== reqSeqRef.current) return;
        setProfile(res);
      })
      .catch((err) => {
        if (seq !== reqSeqRef.current) return;
        const parsed = formatError(err);
        if (parsed.code === "QUERY_INTERRUPTED") return;
        if (parsed.code === "CONFLICT") {
          setStaleConflict(true);
          setErrorMsg("数据刚发生变化，请刷新重新剖析");
          return;
        }
        setErrorMsg(parsed.message);
      })
      .finally(() => {
        if (seq === reqSeqRef.current) setLoading(false);
      });
  }, [sheet.sheetId, column.colId]);

  useEffect(() => {
    loadProfile();
    return () => {
      reqSeqRef.current += 1;
      void api.cancelColumnProfile().catch(() => {});
    };
  }, [loadProfile]);

  const handleQuickFilter = async (value: string | null) => {
    if (viewBusy) return;
    const ok = await replaceColumnFilter(
      sheet.sheetId,
      column.colId,
      value === null
        ? { colId: column.colId, kind: "is_null", values: [] }
        : { colId: column.colId, kind: "values_in", values: [value], includeNull: false }
    );
    if (ok) {
      pushToast(
        "info",
        value === null
          ? `已筛选「${column.name}」为空值`
          : `已筛选「${column.name}」= ${value}`
      );
      onClose();
    }
  };

  const width = 368;
  const maxHeight = Math.min(540, window.innerHeight - 24);
  const clampedX = Math.max(8, Math.min(x, window.innerWidth - width - 8));
  const clampedY = Math.max(8, Math.min(y, window.innerHeight - maxHeight - 8));

  const emptyTotal = profile ? profile.nullCount + profile.emptyStringCount : 0;
  const nonEmptyRate =
    profile && profile.totalRows > 0
      ? `${((profile.nonEmptyCount / profile.totalRows) * 100).toFixed(1)}%`
      : "—";
  const maxTopCount =
    profile && profile.topValues.length > 0
      ? Math.max(...profile.topValues.map((t) => t.count), 1)
      : 1;

  const isNumeric = column.dataType === "BIGINT" || column.dataType === "DOUBLE";
  const isTemporal = column.dataType === "DATE" || column.dataType === "TIMESTAMP";
  const isText = column.dataType === "VARCHAR";

  return (
    <div
      className="fixed inset-0 z-40"
      onKeyDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-label={`列剖析：${column.name}`}
        className="swiss-popover fixed z-50 rounded-[6px] overflow-hidden flex flex-col text-[12px]"
        style={{
          left: clampedX,
          top: clampedY,
          width,
          maxHeight,
          color: "var(--swiss-ink)",
        }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b"
          style={{ borderColor: "var(--swiss-rule)" }}
        >
          <div className="min-w-0 flex items-center gap-1.5">
            <BarChart3 className="w-3.5 h-3.5 shrink-0 text-[var(--swiss-accent)]" />
            <span className="truncate font-semibold text-[13px]">{column.name}</span>
            <span className="shrink-0 px-1.5 py-0.5 rounded-[3px] font-mono text-[10px] bg-[var(--swiss-surface-alt)] text-[var(--swiss-ink-secondary)]">
              {column.dataType}
            </span>
          </div>
          <div className="shrink-0 flex items-center gap-1">
            {profile && (
              <span className="font-mono text-[10px] text-[var(--swiss-ink-muted)] tabular-nums pr-1">
                {profile.isActiveView ? "视图" : "全表"} · {profile.elapsedMs.toFixed(0)}ms
              </span>
            )}
            <button
              type="button"
              disabled={loading}
              onClick={loadProfile}
              data-tooltip="重新剖析"
              className="w-6 h-6 rounded-[4px] flex items-center justify-center text-[var(--swiss-ink-muted)] hover:text-[var(--swiss-ink)] hover:bg-[var(--swiss-active)] transition-colors cursor-pointer disabled:opacity-40"
            >
              <RefreshCw className={`w-3 h-3 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={handleClose}
              aria-label="关闭列剖析"
              className="w-6 h-6 rounded-[4px] flex items-center justify-center text-[var(--swiss-ink-muted)] hover:text-[var(--swiss-ink)] hover:bg-[var(--swiss-active)] transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3">
          {loading && !profile && (
            <div className="space-y-2.5 py-4">
              <div className="skeleton-block h-12 rounded-[4px]" />
              <div className="skeleton-block h-10 rounded-[4px]" />
              <div className="skeleton-block h-28 rounded-[4px]" />
            </div>
          )}

          {errorMsg && (
            <div className="px-3 py-2.5 rounded-[4px] border border-[var(--swiss-rule)] bg-[var(--swiss-surface-alt)] flex items-center justify-between gap-2">
              <span className="text-[11.5px] text-[var(--swiss-ink-secondary)]">{errorMsg}</span>
              {staleConflict && (
                <button
                  type="button"
                  onClick={loadProfile}
                  className="shrink-0 px-2 py-1 rounded-[3px] text-[11px] font-medium bg-[var(--swiss-accent-soft)] text-[var(--swiss-accent)] cursor-pointer"
                >
                  重试
                </button>
              )}
            </div>
          )}

          {profile && (
            <>
              {/* 1. 核心指标矩阵 */}
              <div
                className="grid grid-cols-2 border-t border-b divide-x divide-[var(--swiss-rule)]"
                style={{ borderColor: "var(--swiss-rule)" }}
              >
                <div className="py-2 pr-3 space-y-2">
                  <div>
                    <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--swiss-ink-muted)]">
                      总行数 / 非空率
                    </div>
                    <div className="font-mono text-[13px] font-semibold tabular-nums mt-0.5">
                      {profile.totalRows.toLocaleString()}{" "}
                      <span className="text-[11px] font-normal text-[var(--swiss-accent)]">
                        {nonEmptyRate}
                      </span>
                    </div>
                  </div>
                  <div>
                    <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--swiss-ink-muted)]">
                      唯一值（估算）
                    </div>
                    <div className="font-mono text-[13px] font-semibold tabular-nums mt-0.5">
                      ≈ {profile.distinctApprox.toLocaleString()}
                    </div>
                  </div>
                </div>

                <div className="py-2 pl-3 space-y-2">
                  <div>
                    <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--swiss-ink-muted)]">
                      非空计数
                    </div>
                    <div className="font-mono text-[13px] font-semibold tabular-nums mt-0.5">
                      {profile.nonEmptyCount.toLocaleString()}
                    </div>
                  </div>
                  <div>
                    <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--swiss-ink-muted)]">
                      空值计数
                    </div>
                    <div className="font-mono text-[13px] font-semibold tabular-nums mt-0.5">
                      {emptyTotal.toLocaleString()}
                      {isText && profile.emptyStringCount > 0 && (
                        <span className="ml-1 text-[10px] font-normal text-[var(--swiss-ink-muted)]">
                          (NULL {profile.nullCount.toLocaleString()} / 空串{" "}
                          {profile.emptyStringCount.toLocaleString()})
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* 2. 类型特征统计 */}
              {(isNumeric || isTemporal || isText) && (
                <div className="space-y-1.5">
                  <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--swiss-ink-muted)]">
                    {isNumeric ? "数值分布" : isTemporal ? "时间范围" : "文本长度"}
                  </div>

                  {isNumeric && (
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 font-mono text-[11.5px] tabular-nums">
                      <div className="flex justify-between gap-2">
                        <span className="text-[var(--swiss-ink-muted)]">MIN</span>
                        <span className="truncate font-medium" data-tooltip={profile.minValue ?? undefined}>
                          {profile.minValue ?? "—"}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-[var(--swiss-ink-muted)]">MAX</span>
                        <span className="truncate font-medium" data-tooltip={profile.maxValue ?? undefined}>
                          {profile.maxValue ?? "—"}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-[var(--swiss-ink-muted)]">AVG</span>
                        <span className="truncate font-medium">{formatFloat(profile.avgValue)}</span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-[var(--swiss-ink-muted)]">P50 ≈</span>
                        <span className="truncate font-medium">{formatFloat(profile.p50Approx)}</span>
                      </div>
                    </div>
                  )}

                  {isTemporal && (
                    <div className="space-y-1 font-mono text-[11.5px] tabular-nums">
                      <div className="flex justify-between gap-2">
                        <span className="text-[var(--swiss-ink-muted)]">最早</span>
                        <span className="truncate font-medium">{profile.minValue ?? "—"}</span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-[var(--swiss-ink-muted)]">最晚</span>
                        <span className="truncate font-medium">{profile.maxValue ?? "—"}</span>
                      </div>
                    </div>
                  )}

                  {isText && (
                    <div className="grid grid-cols-2 gap-x-3 font-mono text-[11.5px] tabular-nums">
                      <div className="flex justify-between gap-2">
                        <span className="text-[var(--swiss-ink-muted)]">最短</span>
                        <span className="font-medium">
                          {profile.minLength !== null ? `${profile.minLength} 字符` : "—"}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-[var(--swiss-ink-muted)]">最长</span>
                        <span className="font-medium">
                          {profile.maxLength !== null ? `${profile.maxLength} 字符` : "—"}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* 3. Top-10 频次分布条 */}
              <div className="space-y-1.5 pt-1 border-t" style={{ borderColor: "var(--swiss-rule)" }}>
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--swiss-ink-muted)]">
                    TOP 频次分布（点击筛选）
                  </span>
                  <span className="font-mono text-[10px] text-[var(--swiss-ink-muted)]">
                    前 {profile.topValues.length} 项
                  </span>
                </div>

                {profile.topValues.length === 0 ? (
                  <div className="py-3 text-center text-[11.5px] text-[var(--swiss-ink-muted)]">
                    当前范围无数据行
                  </div>
                ) : (
                  <div className="space-y-1">
                    {profile.topValues.map((item, idx) => {
                      const pct =
                        profile.totalRows > 0
                          ? ((item.count / profile.totalRows) * 100).toFixed(1)
                          : "0.0";
                      const barPct = Math.max(2, Math.round((item.count / maxTopCount) * 100));
                      const isEmptyBucket = item.value === null;
                      return (
                        <button
                          key={`${idx}-${item.value ?? "__null__"}`}
                          type="button"
                          disabled={viewBusy}
                          onClick={() => void handleQuickFilter(item.value)}
                          className="w-full text-left px-2 py-1 rounded-[3px] hover:bg-[var(--swiss-active)] transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <div className="flex items-center justify-between gap-2 text-[11.5px]">
                            <span
                              className={`truncate ${
                                isEmptyBucket
                                  ? "font-mono italic text-[var(--swiss-ink-muted)]"
                                  : "text-[var(--swiss-ink)]"
                              }`}
                              data-tooltip={isEmptyBucket ? "空值（NULL 或空串）" : item.value ?? undefined}
                            >
                              {isEmptyBucket ? "(空值 / NULL)" : item.value}
                            </span>
                            <span className="shrink-0 font-mono text-[10.5px] text-[var(--swiss-ink-muted)] tabular-nums">
                              {item.count.toLocaleString()} ({pct}%)
                            </span>
                          </div>
                          <div className="mt-1 h-[2px] w-full bg-[var(--swiss-rule)] overflow-hidden">
                            <div
                              className="h-full bg-[var(--swiss-accent)]"
                              style={{ width: `${barPct}%` }}
                            />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
