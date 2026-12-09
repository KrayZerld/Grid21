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
      className="h-8 px-2.5 flex items-center gap-2 border-b text-[12.5px] shrink-0"
      style={{
        backgroundColor: "var(--md-surface-container-lowest)",
        borderColor: "var(--grid-header-line)",
      }}
    >
      <div
        className="px-2 h-5 rounded-[4px] border font-mono tabular-nums text-[11px] shrink-0 flex items-center gap-1"
        style={{
          backgroundColor: "var(--md-surface-container-low)",
          borderColor: "var(--md-outline-variant)",
          color: "var(--md-on-surface)",
        }}
        title={coordTooltip}
      >
        <span>
          C{curCol}
          <span className="opacity-45">/{totalCols}</span>
        </span>
        <span className="opacity-35">·</span>
        <span>
          R{curRow.toLocaleString()}
          <span className="opacity-45">/{totalRows.toLocaleString()}</span>
        </span>
      </div>

      {col && (
        <span
          className="hidden sm:inline-block max-w-32 truncate text-[11.5px] font-medium px-1.5 py-0.5 rounded-[3px] shrink-0"
          style={{
            backgroundColor: "var(--md-surface-container)",
            color: "var(--md-on-surface-variant)",
          }}
          title={`${col.name} (${col.dataType})`}
        >
          {col.name}
        </span>
      )}

      <span
        className="w-px h-3.5 opacity-60 shrink-0"
        style={{ backgroundColor: "var(--md-outline-variant)" }}
      />

      <span
        className="font-mono font-semibold text-[11px] tracking-tight shrink-0 select-none"
        style={{ color: focused ? "var(--md-primary)" : "var(--md-outline)" }}
      >
        fx
      </span>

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
        className="flex-1 min-w-0 h-full bg-transparent outline-none font-mono text-[12.5px] select-text"
        style={{ color: "var(--md-on-surface)" }}
      />

      {isFormulaActive && (
        <span
          className="px-2 py-0.5 rounded-[4px] border font-mono text-[11px] shrink-0"
          style={{
            backgroundColor: "var(--md-primary-container)",
            borderColor: "color-mix(in srgb, var(--md-primary) 30%, transparent)",
            color: "var(--md-on-primary-container)",
          }}
        >
          {lastFormulaHint.expr}
        </span>
      )}
    </div>
  );
};
