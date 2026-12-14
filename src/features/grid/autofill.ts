import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type SheetMeta } from "../../types/grid";
import { extractActiveViewAction } from "../workspace/workspaceActions";

export function requestAutofill(
  sheet: SheetMeta,
  colIndex: number,
  srcStart: number,
  srcEnd: number,
  targetEnd: number | null,
  forceIncrement: boolean,
  expectedRevision: number | null
) {
  const { sheetId } = sheet;
  const col = sheet.columns[colIndex];
  const state = useWorkspaceStore.getState();
  const { setHeavyOpPrompt, pushToast, upsertSheet } = state;
  if (!col || state.activeSheetId !== sheetId || !state.sheets.includes(sheet)) return;

  if (sheet.hasActiveView) {
    setHeavyOpPrompt({
      title: "当前处于筛选或排序视图",
      description: "清除视图会改变行的位置。请在清除后重新选择填充范围，或提取当前结果到新表再填充。",
      confirmLabel: "清除视图并重新选择",
      isActiveViewBlock: true,
      onConfirm: async () => {
        const updated = await api.clearView(sheetId);
        const current = useWorkspaceStore.getState();
        if (!current.sheets.some((s) => s.sheetId === sheetId)) return;
        upsertSheet(updated);
        if (current.activeSheetId === sheetId) {
          current.setSelection({ anchorRow: 0, anchorCol: 0, focusRow: 0, focusCol: 0 });
          pushToast("info", "已清除筛选和排序，请重新选择填充范围");
        }
      },
      onExtractNewSheet: () => extractActiveViewAction(sheetId),
    });
    return;
  }

  if (expectedRevision === null) {
    pushToast("info", "正在加载数据，请稍后重新选择填充范围");
    return;
  }
  const hint = state.lastFormulaHint;
  const source = hint && hint.sheetId === sheetId && hint.colId === col.colId &&
    hint.row >= srcStart && hint.row <= srcEnd ? hint : null;
  if (source && source.revision !== expectedRevision) {
    pushToast("info", "工作表已变化，请重新输入公式");
    return;
  }
  const formulaExpr = source?.expr ?? null;
  const run = async () => {
    const current = useWorkspaceStore.getState();
    if (current.activeSheetId !== sheetId || current.sheetEpochs[sheetId] !== state.sheetEpochs[sheetId] ||
        (source && current.lastFormulaHint !== source)) {
      pushToast("info", "工作表已变化，请重新选择填充范围");
      return;
    }
    try {
      const res = await api.runAutofill({
        sheetId, expectedRevision, colId: col.colId, sourceStartRow: srcStart, sourceEndRow: srcEnd,
        targetEndRow: targetEnd, forceIncrement, formulaExpr,
      });
      const latest = useWorkspaceStore.getState();
      if (latest.sheetEpochs[sheetId] === state.sheetEpochs[sheetId]) upsertSheet(res.sheet);
      else latest.bumpGridVersion();
      pushToast("success", `已填充 ${res.filledRows.toLocaleString()} 行（${res.patternDesc}，耗时 ${res.elapsedMs.toFixed(1)} ms）`);
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  const count = (targetEnd ?? sheet.totalRows - 1) - srcEnd;
  if (count <= 0) return;
  if (count > 5000 || formulaExpr !== null) {
    setHeavyOpPrompt({
      title: `向量化批量填充 ${count.toLocaleString()} 行`,
      description: `即将对列「${col.name}」执行${formulaExpr ? "公式" : "批量"}填充。此操作不可撤销，并会清空本表的撤销和重做记录。是否继续？`,
      onConfirm: run,
    });
  } else {
    return run();
  }
}
