import React, { useEffect, useRef, useState } from "react";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type GridSelection } from "../../types/grid";
import { beginCellDraft, commitCellDraft, type CellDraft } from "../grid/cellEditing";

export const FormulaPreviewBar: React.FC = () => {
  const activeSheet = useWorkspaceStore((s) =>
    s.sheets.find((item) => item.sheetId === s.activeSheetId)
  );
  const activeSheetId = useWorkspaceStore((s) => s.activeSheetId);
  const selection = useWorkspaceStore((s) => s.selection);
  const activeCellValue = useWorkspaceStore((s) => s.activeCellValue);
  const activeCellIsNull = useWorkspaceStore((s) => s.activeCellIsNull);
  const lastFormulaHint = useWorkspaceStore((s) => s.lastFormulaHint);
  const revision = useWorkspaceStore((s) => s.activeCellRevision);
  const loaded = revision !== null;
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const [draft, setDraft] = useState(activeCellValue);
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const editingTargetRef = useRef<{ draft: CellDraft; selection: GridSelection } | null>(null);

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

  const commitDraft = async (value: string) => {
    const target = editingTargetRef.current;
    editingTargetRef.current = null;
    if (!target) return;
    try {
      await commitCellDraft({ ...target.draft, value }, target.selection, "none");
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  return (
    <div
      className="h-8 px-2.5 flex items-center gap-2 border-b text-[12.5px] shrink-0"
      style={{
        backgroundColor: "var(--swiss-bg)",
        borderColor: "var(--grid-header-line)",
      }}
    >
      <div
        className="px-2 h-5 rounded-[4px] border font-mono tabular-nums text-[11px] shrink-0 flex items-center gap-1"
        style={{
          backgroundColor: "var(--swiss-surface)",
          borderColor: "var(--swiss-rule)",
          color: "var(--swiss-ink)",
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
            backgroundColor: "var(--swiss-surface-alt)",
            color: "var(--swiss-ink-secondary)",
          }}
          title={`${col.name} (${col.dataType})`}
        >
          {col.name}
        </span>
      )}

      <span
        className="w-px h-3.5 opacity-60 shrink-0"
        style={{ backgroundColor: "var(--swiss-rule)" }}
      />

      <span
        className="font-mono font-semibold text-[11px] tracking-tight shrink-0 select-none"
        style={{ color: focused ? "var(--swiss-accent)" : "var(--swiss-ink-muted)" }}
      >
        fx
      </span>

      <input
        ref={inputRef}
        value={draft}
        disabled={!focused && (!loaded || !col)}
        onFocus={() => {
          if (!col) return;
          const cell = beginCellDraft(activeSheet.sheetId, selection.focusRow, selection.focusCol,
            col.colId, { loaded, revision, value: activeCellIsNull ? null : activeCellValue });
          if (!cell) return;
          setDraft(cell.value);
          setFocused(true);
          editingTargetRef.current = { draft: cell, selection };
        }}
        onBlur={() => {
          const currentDraft = draft;
          setFocused(false);
          void commitDraft(currentDraft);
        }}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter") {
            e.preventDefault();
            inputRef.current?.blur();
          } else if (e.key === "Escape") {
            e.preventDefault();
            const orig = editingTargetRef.current?.draft.value ?? activeCellValue;
            editingTargetRef.current = null;
            setDraft(orig);
            setFocused(false);
            inputRef.current?.blur();
          }
        }}
        placeholder=""
        className="flex-1 min-w-0 h-full bg-transparent outline-none font-mono text-[12.5px] select-text"
        style={{ color: "var(--swiss-ink)" }}
      />

      {isFormulaActive && (
        <span
          className="px-2 py-0.5 rounded-[4px] border font-mono text-[11px] shrink-0"
          style={{
            backgroundColor: "var(--swiss-accent-soft)",
            borderColor: "color-mix(in srgb, var(--swiss-accent) 30%, transparent)",
            color: "var(--grid-accent-ink)",
          }}
        >
          {lastFormulaHint.expr}
        </span>
      )}
    </div>
  );
};
