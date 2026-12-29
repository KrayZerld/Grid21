import React, { useMemo, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { api } from "../../api/tauri";
import { ModalShell } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type ColumnType, type SheetMeta } from "../../types/grid";
import { ModalFieldPicker } from "./ModalFieldPicker";
import { ModalOutputSection } from "./ModalOutputSection";

interface IntersectCol {
  name: string;
  resolvedType: ColumnType;
  typeUnifiedToVarchar: boolean;
}

export const MergeSheetsModal: React.FC = () => {
  const sheets = useWorkspaceStore((s) => s.sheets);
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const instance = useWorkspaceStore((s) => s.modalInstance);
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
  const includeSourceColumn = useWorkspaceStore((s) => s.mergeIncludeSourceColumn);
  const [outputName, setOutputName] = useState("");
  const [running, setRunning] = useState(false);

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

  const selectedOutputSet = useMemo(() => new Set(selectedOutputCols), [selectedOutputCols]);

  const commonFieldItems = useMemo(
    () =>
      commonColumns.map((c) => ({
        id: c.name,
        name: c.name,
        dataType: c.resolvedType,
        typeSuffix: c.typeUnifiedToVarchar ? "*" : "",
        typeTitle: c.typeUnifiedToVarchar
          ? "VARCHAR（各表类型不一致，将自动统一为文本）"
          : c.resolvedType,
      })),
    [commonColumns]
  );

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
      upsertSheet(res.sheet, useWorkspaceStore.getState().modalInstance === instance);
      pushToast(
        "success",
        `已合并 ${res.sourceSheetsCount} 张表，共 ${res.totalRows.toLocaleString()} 行（${res.elapsedMs.toFixed(
          0
        )} ms）`
      );
      useWorkspaceStore.getState().closeModalIfCurrent(instance);
    } catch (e) {
      pushToast("error", formatError(e).message);
    } finally {
      setRunning(false);
    }
  };

  const firstSelectedAlias = selectedSheets[0]?.alias ?? "sheet";
  const totalEstimatedRows = selectedSheets.reduce((acc, s) => acc + (s?.totalRows ?? 0), 0);

  return (
    <ModalShell
      open
      onClose={() => {
        if (!running) setActiveModal(null);
      }}
      eyebrow="MERGE · UNION ALL"
      maxWidthClassName="max-w-4xl"
    >
      <div className="flex flex-col max-h-[calc(100vh-5rem)]">
        <div className="grid grid-cols-1 lg:grid-cols-12 overflow-y-auto text-[12.5px]">
          {/* 左栏：01 · SHEETS */}
          <div className="lg:col-span-6 px-5 py-4 lg:pr-6 lg:border-r lg:border-[var(--swiss-rule)] space-y-2.5">
            <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
              <span>01 · SHEETS</span>
              <span className="tracking-[0.12em] tabular-nums">
                {selectedSheets.length}/{orderedSheets.length} · {totalEstimatedRows.toLocaleString()} ROWS
              </span>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--swiss-ink-secondary)]">
                待合并表与顺序
              </span>
              <div className="flex items-center gap-3 font-mono text-[10.5px] tracking-[0.12em] uppercase">
                <button
                  type="button"
                  disabled={running}
                  onClick={() => setSelectedIds(new Set(orderedSheetIds))}
                  className="text-[var(--swiss-accent)] hover:underline underline-offset-4 cursor-pointer disabled:opacity-40"
                >
                  全选
                </button>
                <button
                  type="button"
                  disabled={running}
                  onClick={() => setSelectedIds(new Set())}
                  className="text-[var(--swiss-ink-muted)] hover:text-[var(--swiss-ink)] hover:underline underline-offset-4 cursor-pointer disabled:opacity-40"
                >
                  清空
                </button>
              </div>
            </div>

            <div
              className="max-h-72 overflow-y-auto rounded-[4px] border divide-y"
              style={{
                backgroundColor: "var(--swiss-bg)",
                borderColor: "var(--swiss-rule)",
              }}
            >
              {orderedSheets.map((s, idx) => {
                if (!s) return null;
                const checked = selectedIds.has(s.sheetId);
                return (
                  <div
                    key={s.sheetId}
                    className="flex items-center justify-between gap-2 px-3 py-2 hover:bg-[var(--swiss-accent-soft)] transition-colors"
                    style={{ borderColor: "var(--grid-line)" }}
                  >
                    <label className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={running}
                        onChange={() => toggleSheet(s.sheetId)}
                      />
                      <span className="truncate font-medium text-[var(--swiss-ink)]">
                        {s.alias}
                      </span>
                      <span className="text-[11px] font-mono tabular-nums text-[var(--swiss-ink-muted)] shrink-0">
                        {s.totalRows.toLocaleString()} 行 · {s.columns.length} 列
                      </span>
                    </label>
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => moveSheet(idx, -1)}
                        disabled={running || idx === 0}
                        aria-label="上移合并顺序"
                        className="p-1 rounded-[3px] hover:bg-[var(--swiss-hover)] disabled:opacity-25 cursor-pointer"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveSheet(idx, 1)}
                        disabled={running || idx === orderedSheets.length - 1}
                        aria-label="下移合并顺序"
                        className="p-1 rounded-[3px] hover:bg-[var(--swiss-hover)] disabled:opacity-25 cursor-pointer"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 右栏：02 · COMMON FIELDS / 03 · OUTPUT */}
          <div className="lg:col-span-6 px-5 py-4 lg:pl-6 border-t lg:border-t-0 border-[var(--swiss-rule)] flex flex-col justify-between gap-4">
            <section className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
                <span>02 · COMMON FIELDS</span>
                <span className="tracking-[0.12em] tabular-nums">
                  {selectedOutputCols.length} / {commonColumns.length}
                </span>
              </div>

              <ModalFieldPicker
                label="输出字段"
                items={commonFieldItems}
                selectedIds={selectedOutputSet}
                search={colSearch}
                onSearchChange={setColSearch}
                onToggle={toggleCol}
                onSelectAll={selectAllCols}
                onClearAll={clearAllCols}
                disabled={running}
                emptyContent={
                  selectedSheets.length < 2 ? (
                    <div
                      className="p-4 rounded-[4px] border text-center text-xs text-[var(--swiss-ink-muted)]"
                      style={{
                        backgroundColor: "var(--swiss-surface-alt)",
                        borderColor: "var(--swiss-rule)",
                      }}
                    >
                      请至少勾选 2 张表以计算公共字段
                    </div>
                  ) : commonColumns.length === 0 ? (
                    <div
                      className="p-4 rounded-[4px] border text-center text-xs"
                      style={{
                        backgroundColor: "var(--swiss-danger-soft)",
                        borderColor: "var(--swiss-rule)",
                        color: "var(--swiss-danger-ink)",
                      }}
                    >
                      选中表之间没有共同列名，无法合并
                    </div>
                  ) : undefined
                }
                footer={
                  commonColumns.some((c) => c.typeUnifiedToVarchar) ? (
                    <div className="text-[11px] text-[var(--swiss-ink-muted)]">
                      * 类型不一致字段合并后统一为 VARCHAR
                    </div>
                  ) : undefined
                }
              />
            </section>

            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
                <span>03 · OUTPUT</span>
                <span className="tracking-[0.12em]">
                  {includeSourceColumn ? "WITH _SOURCE" : "NEW SHEET"}
                </span>
              </div>

              <ModalOutputSection
                showNewSheetName
                outputName={outputName}
                onOutputNameChange={setOutputName}
                outputNamePlaceholder={`${firstSelectedAlias}_merged`}
                disabled={running}
              />
            </section>
          </div>
        </div>

        {/* 底栏 */}
        <div
          className="px-5 py-3 border-t flex items-center justify-end gap-2"
          style={{ borderColor: "var(--swiss-rule)" }}
        >
          <button
            type="button"
            onClick={() => setActiveModal(null)}
            disabled={running}
            className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void handleRun()}
            disabled={running || selectedSheets.length < 2 || selectedOutputCols.length === 0}
            className="swiss-btn-primary px-4 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer disabled:opacity-50"
          >
            {running ? "处理中..." : "确认"}
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
