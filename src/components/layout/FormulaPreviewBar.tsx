import React, { useEffect, useRef, useState } from "react";
import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError } from "../../types/grid";

interface EditingTarget {
  sheetId: string;
  row: number;
  colId: string;
  originalValue: string;
  originalIsNull: boolean;
  dirty: boolean;
}

export const FormulaPreviewBar: React.FC = () => {
  const activeSheet = useWorkspaceStore((s) =>
    s.sheets.find((item) => item.sheetId === s.activeSheetId)
  );
  const activeSheetId = useWorkspaceStore((s) => s.activeSheetId);
  const selection = useWorkspaceStore((s) => s.selection);
  const activeCellValue = useWorkspaceStore((s) => s.activeCellValue);
  const activeCellIsNull = useWorkspaceStore((s) => s.activeCellIsNull);
  const lastFormulaHint = useWorkspaceStore((s) => s.lastFormulaHint);
  const setLastFormulaHint = useWorkspaceStore((s) => s.setLastFormulaHint);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const [draft, setDraft] = useState(activeCellValue);
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // 锁定聚焦瞬间对应的目标单元格快照，彻底杜绝点击其他单元格时 onBlur 误写到新格
  const editingTargetRef = useRef<EditingTarget | null>(null);

  useEffect(() => {
    if (!focused) {
      setDraft(activeCellValue);
    }
  }, [activeCellValue, selection.focusRow, selection.focusCol, activeSheetId, focused]);

  if (!activeSheet) return null;

  const col = activeSheet.columns[selection.focusCol];
  const curCol = selection.focusCol + 1;
  const totalCols = activeSheet.columns.length;
  const curRow = activeSheet.visibleRows > 0 ? selection.focusRow + 1 : 0;
  const totalRows = activeSheet.visibleRows;
  const coordTooltip = col
    ? `第 ${curCol}/${totalCols} 列「${col.name}」(${col.dataType})，第 ${curRow.toLocaleString()}/${totalRows.toLocaleString()} 行${
        activeSheet.hasActiveView
          ? `（全表共 ${activeSheet.totalRows.toLocaleString()} 行）`
          : ""
      }`
    : `${curCol}/${totalCols} : ${curRow}/${totalRows}`;

  const isFormulaActive =
    lastFormulaHint &&
    lastFormulaHint.sheetId === activeSheet.sheetId &&
    lastFormulaHint.row === selection.focusRow &&
    lastFormulaHint.colId === col?.colId;

  const commitDraft = async (valueToCommit: string) => {
    const target = editingTargetRef.current;
    editingTargetRef.current = null;
    if (!target || !target.dirty) return;

    const unchanged =
      (target.originalIsNull && valueToCommit === "") ||
      (!target.originalIsNull && valueToCommit === target.originalValue);
    if (unchanged) return;

    try {
      const res = await api.editCells(target.sheetId, [
        {
          viewRow: target.row,
          colId: target.colId,
          value: valueToCommit === "" ? null : valueToCommit,
        },
      ]);
      upsertSheet(res.sheet);
      if (res.formulaHint) {
        setLastFormulaHint({
          sheetId: target.sheetId,
          row: target.row,
          colId: target.colId,
          expr: res.formulaHint,
        });
        pushToast("info", "列级公式已计算单格，双击填充柄可向量化铺满整列");
      } else {
        setLastFormulaHint(null);
      }
    } catch (e) {
      pushToast("error", formatError(e).message);
      setDraft(target.originalValue);
    }
  };

  return (
    <div
      className="h-8 px-2.5 flex items-center gap-2.5 border-b text-[13px] shrink-0"
      style={{
        backgroundColor: "var(--md-surface-container-lowest)",
        borderColor: "var(--grid-line)",
      }}
    >
      <div
        className="px-2 py-0.5 rounded font-mono text-xs shrink-0 text-center flex items-center gap-1"
        style={{
          backgroundColor: "var(--md-surface-container-high)",
          color: "var(--md-on-surface)",
        }}
        title={coordTooltip}
      >
        <span>
          {curCol}
          <span className="opacity-45">/{totalCols}</span>
        </span>
        <span className="opacity-40">:</span>
        <span>
          {curRow.toLocaleString()}
          <span className="opacity-45">/{totalRows.toLocaleString()}</span>
        </span>
      </div>

      <span className="font-serif italic text-[13px] opacity-55 shrink-0 select-none">fx</span>

      <input
        ref={inputRef}
        value={draft}
        onFocus={() => {
          setFocused(true);
          if (col && activeSheet.visibleRows > 0) {
            editingTargetRef.current = {
              sheetId: activeSheet.sheetId,
              row: selection.focusRow,
              colId: col.colId,
              originalValue: activeCellValue,
              originalIsNull: activeCellIsNull,
              dirty: false,
            };
          } else {
            editingTargetRef.current = null;
          }
        }}
        onBlur={() => {
          const currentDraft = draft;
          setFocused(false);
          void commitDraft(currentDraft);
        }}
        onChange={(e) => {
          setDraft(e.target.value);
          if (editingTargetRef.current) {
            editingTargetRef.current.dirty = true;
          }
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            inputRef.current?.blur();
          } else if (e.key === "Escape") {
            e.preventDefault();
            const orig = editingTargetRef.current?.originalValue ?? activeCellValue;
            editingTargetRef.current = null;
            setDraft(orig);
            setFocused(false);
            inputRef.current?.blur();
          }
        }}
        placeholder=""
        className="flex-1 min-w-0 h-full bg-transparent outline-none font-mono text-[13px] select-text"
        style={{ color: "var(--md-on-surface)" }}
      />

      {isFormulaActive && (
        <span
          className="px-2 py-0.5 rounded-full text-xs shrink-0"
          style={{
            backgroundColor: "var(--md-tertiary-container)",
            color: "var(--md-on-surface)",
          }}
        >
          {lastFormulaHint.expr}
        </span>
      )}
    </div>
  );
};
