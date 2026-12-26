import React, { useEffect, useMemo, useRef, useState } from "react";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type GridSelection } from "../../types/grid";
import {
  beginCellDraft,
  commitCellDraft,
  isFormulaInput,
  type CellDraft,
} from "../grid/cellEditing";
import {
  FormulaCompletionPopover,
  FormulaTemplatePopover,
} from "./FormulaAssistPopover";
import {
  analyzeFormulaCursor,
  applyFormulaSuggestion,
  getFormulaSuggestions,
  nextSuggestionIndex,
  type FormulaSuggestion,
  type FormulaTemplateSpec,
} from "./formulaCatalog";

type EditingTarget = { draft: CellDraft; selection: GridSelection };

export async function submitFormulaBarDraft(
  editing: React.RefObject<EditingTarget | null>,
  input: React.RefObject<HTMLInputElement | null>,
  value: string,
  explicitSubmit: boolean
) {
  const target = editing.current;
  editing.current = null;
  if (explicitSubmit) input.current?.blur();
  if (target) await commitCellDraft({ ...target.draft, value }, target.selection, "none", { explicitSubmit });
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
  const revision = useWorkspaceStore((s) => s.activeCellRevision);
  const loaded = revision !== null;
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const pushToast = useWorkspaceStore((s) => s.pushToast);

  const [draft, setDraft] = useState(activeCellValue);
  const [focused, setFocused] = useState(false);
  const [caretPos, setCaretPos] = useState(0);
  const [assistDismissed, setAssistDismissed] = useState(false);
  const [activeSuggestionIdx, setActiveSuggestionIdx] = useState(0);
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false);

  const sessionRef = useRef(0);
  const templateButtonRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const editingTargetRef = useRef<EditingTarget | null>(null);

  useEffect(() => {
    if (!focused) {
      setDraft(activeCellValue);
    }
  }, [activeCellValue, selection.focusRow, selection.focusCol, activeSheetId, focused]);

  const cursorContext = useMemo(() => {
    if (!focused || assistDismissed) return null;
    return analyzeFormulaCursor(draft, caretPos);
  }, [focused, assistDismissed, draft, caretPos]);

  const suggestions = useMemo(() => {
    if (!cursorContext || !activeSheet) return [];
    return getFormulaSuggestions(cursorContext, activeSheet.columns);
  }, [cursorContext, activeSheet]);

  const assistOpen = focused && !templateMenuOpen && suggestions.length > 0;
  const clampedSuggestionIdx =
    suggestions.length > 0 ? Math.min(activeSuggestionIdx, suggestions.length - 1) : 0;
  const highlighted = suggestions[clampedSuggestionIdx];
  const activeIndex = highlighted?.kind === "column" && highlighted.disabled
    ? nextSuggestionIndex(suggestions, clampedSuggestionIdx, 1)
    : clampedSuggestionIdx;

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

  const isTypingFormula = focused && isFormulaInput(draft);

  const ensureDraftStarted = (): boolean => {
    if (editingTargetRef.current) return true;
    if (!col) return false;
    const cell = beginCellDraft(
      activeSheet.sheetId,
      selection.focusRow,
      selection.focusCol,
      col.colId,
      { loaded, revision, value: activeCellIsNull ? null : activeCellValue }
    );
    if (!cell) return false;
    sessionRef.current += 1;
    editingTargetRef.current = { draft: cell, selection };
    return true;
  };

  const restoreOriginal = () => {
    const orig = editingTargetRef.current?.draft.value ?? activeCellValue;
    editingTargetRef.current = null;
    setDraft(orig);
    setFocused(false);
    setAssistDismissed(false);
    setTemplateMenuOpen(false);
  };

  const commitDraft = async (value: string, explicitSubmit: boolean) => {
    const session = sessionRef.current;
    try {
      await submitFormulaBarDraft(editingTargetRef, inputRef, value, explicitSubmit);
    } catch (e) {
      if (sessionRef.current === session) pushToast("error", formatError(e).message);
    }
  };

  const syncCaretFromInput = (el?: HTMLInputElement | null) => {
    const target = el ?? inputRef.current;
    if (!target) return;
    setCaretPos(target.selectionStart ?? target.value.length);
  };

  const applySuggestion = (item: FormulaSuggestion) => {
    if (!cursorContext || (item.kind === "column" && item.disabled)) return;
    const { nextValue, nextCursor } = applyFormulaSuggestion(draft, cursorContext, item);
    setDraft(nextValue);
    setCaretPos(nextCursor);
    setActiveSuggestionIdx(0);
    setAssistDismissed(false);
    const session = sessionRef.current;
    requestAnimationFrame(() => {
      if (session !== sessionRef.current || !editingTargetRef.current) return;
      const el = inputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const closeTemplates = () => {
    setTemplateMenuOpen(false);
    if (editingTargetRef.current) inputRef.current?.focus();
    else templateButtonRef.current?.focus();
  };

  const applyTemplate = (tpl: FormulaTemplateSpec) => {
    setTemplateMenuOpen(false);
    if (!ensureDraftStarted()) return;
    setFocused(true);
    setDraft(tpl.insertText);
    setCaretPos(tpl.cursorOffset);
    setActiveSuggestionIdx(0);
    setAssistDismissed(false);
    const session = sessionRef.current;
    requestAnimationFrame(() => {
      if (session !== sessionRef.current || !editingTargetRef.current) return;
      const el = inputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(tpl.cursorOffset, tpl.cursorOffset);
      }
    });
  };

  return (
    <div
      className="h-8 px-2.5 flex items-center gap-2 border-b text-[12.5px] shrink-0"
      style={{
        backgroundColor: "var(--swiss-bg)",
        borderColor: "var(--grid-header-line)",
      }}
    >
      <button
        type="button"
        onClick={() => setActiveModal("gotoCoord")}
        className="px-2 h-5 rounded-[3px] border border-[var(--swiss-rule)] font-mono tabular-nums text-[11px] text-[var(--swiss-ink)] shrink-0 flex items-center gap-1 cursor-pointer transition-colors bg-[var(--swiss-surface)] hover:bg-[var(--swiss-hover)]"
        data-tooltip={`${coordTooltip}（点击快速定位）`}
        data-tooltip-kbd="Ctrl+G"
        data-tooltip-side="bottom"
        aria-label="快速定位坐标"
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
      </button>

      {col && (
        <span
          className="hidden sm:inline-block max-w-32 truncate text-[11.5px] font-medium px-1.5 py-0.5 rounded-[3px] bg-[var(--swiss-surface-alt)] text-[var(--swiss-ink-secondary)] shrink-0"
          data-tooltip={`${col.name} (${col.dataType})`}
          data-tooltip-side="bottom"
        >
          {col.name}
        </span>
      )}

      <span
        className="w-px h-3.5 opacity-60 shrink-0"
        style={{ backgroundColor: "var(--swiss-rule)" }}
      />

      {/* 可点击 fx 按钮：弹出常用列公式模板 */}
      <div className="relative shrink-0">
        <button
          type="button"
          disabled={!loaded || !col}
          onMouseDown={(e) => e.preventDefault()}
          ref={templateButtonRef}
          aria-haspopup="menu"
          aria-controls={templateMenuOpen ? "formula-templates" : undefined}
          onClick={() => templateMenuOpen ? closeTemplates() : setTemplateMenuOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setTemplateMenuOpen(true);
            }
          }}
          aria-expanded={templateMenuOpen}
          aria-label="插入常用列公式模板"
          data-tooltip="常用列公式模板（支持 38+ 函数与列名补全）"
          data-tooltip-side="bottom"
          className={`px-1.5 h-5 rounded-[3px] font-mono font-semibold text-[11px] tracking-tight select-none transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
            templateMenuOpen || isTypingFormula
              ? "bg-[var(--swiss-accent-soft)] text-[var(--grid-accent-ink)]"
              : "text-[var(--swiss-ink-muted)] hover:bg-[var(--swiss-hover)] hover:text-[var(--swiss-ink)]"
          }`}
        >
          fx
        </button>

        {templateMenuOpen && (
          <FormulaTemplatePopover
            onSelect={applyTemplate}
            onClose={closeTemplates}
          />
        )}
      </div>

      {/* 输入框 + 智能补全浮层 */}
      <div className="relative flex-1 min-w-0 h-full flex items-center">
        <input
          ref={inputRef}
          role="combobox"
          aria-label="编辑单元格或列公式"
          aria-autocomplete="list"
          aria-expanded={assistOpen}
          aria-controls={assistOpen ? "formula-suggestions" : undefined}
          aria-activedescendant={assistOpen && activeIndex >= 0 ? `formula-option-${activeIndex}` : undefined}
          value={draft}
          disabled={!focused && (!loaded || !col)}
          onFocus={() => {
            if (!col) return;
            if (!editingTargetRef.current) {
              const cell = beginCellDraft(
                activeSheet.sheetId,
                selection.focusRow,
                selection.focusCol,
                col.colId,
                { loaded, revision, value: activeCellIsNull ? null : activeCellValue }
              );
              if (!cell) return;
              setDraft(cell.value);
              sessionRef.current += 1;
              editingTargetRef.current = { draft: cell, selection };
            }
            setFocused(true);
            setAssistDismissed(false);
            requestAnimationFrame(() => syncCaretFromInput());
          }}
          onBlur={(e) => {
            if (e.relatedTarget instanceof Element && e.relatedTarget.closest("#formula-templates")) return;
            if (!editingTargetRef.current) return;
            const currentDraft = draft;
            setFocused(false);
            setAssistDismissed(false);
            if (isFormulaInput(currentDraft)) {
              // 以 '=' 开头的公式仅按 Enter 显式提交，失焦恢复原值防止误覆写整列
              restoreOriginal();
              return;
            }
            void commitDraft(currentDraft, false);
          }}
          onChange={(e) => {
            setDraft(e.target.value);
            setCaretPos(e.target.selectionStart ?? e.target.value.length);
            setActiveSuggestionIdx(0);
            setAssistDismissed(false);
            setTemplateMenuOpen(false);
          }}
          onClick={() => syncCaretFromInput()}
          onKeyUp={(e) => {
            if (
              e.key === "ArrowLeft" ||
              e.key === "ArrowRight" ||
              e.key === "Home" ||
              e.key === "End"
            ) {
              syncCaretFromInput();
            }
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;

            if (assistOpen) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const next = nextSuggestionIndex(suggestions, activeIndex, e.key === "ArrowDown" ? 1 : -1);
                if (next >= 0) setActiveSuggestionIdx(next);
                return;
              }
              if (e.key === "Tab" || e.key === "Enter") {
                if (activeIndex < 0 && e.key === "Tab") return;
                e.preventDefault();
                const picked = suggestions[activeIndex];
                if (picked) applySuggestion(picked);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setAssistDismissed(true);
                return;
              }
            }

            if (e.key === "Enter") {
              e.preventDefault();
              const currentDraft = draft;
              setFocused(false);
              setAssistDismissed(false);
              setTemplateMenuOpen(false);
              void commitDraft(currentDraft, true);
            } else if (e.key === "Escape") {
              e.preventDefault();
              restoreOriginal();
              inputRef.current?.blur();
            }
          }}
          placeholder="输入值，或键入 = 编写列公式（回车自动填充整列）"
          className="flex-1 min-w-0 h-full bg-transparent outline-none font-mono text-[12.5px] select-text placeholder:text-[var(--swiss-ink-muted)] placeholder:opacity-55"
          style={{ color: "var(--swiss-ink)" }}
        />

        {assistOpen && (
          <FormulaCompletionPopover
            suggestions={suggestions}
            activeIndex={activeIndex}
            onHoverIndex={setActiveSuggestionIdx}
            onSelect={applySuggestion}
          />
        )}
      </div>

      {isTypingFormula ? (
        <span className="hidden md:inline-flex items-center gap-1 shrink-0 text-[10.5px] font-mono text-[var(--swiss-ink-muted)]">
          <span className="swiss-kbd">Enter</span>
          <span>填整列</span>
        </span>
      ) : (
        isFormulaActive && (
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
        )
      )}
    </div>
  );
};
