import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type GridSelection, type SheetMeta } from "../../types/grid";
import { extractActiveViewAction } from "../workspace/workspaceActions";

export function isFormulaInput(value: string): boolean {
  return value.trim().startsWith("=");
}

export async function pasteClipboard(sheet: SheetMeta): Promise<boolean> {
  const initial = useWorkspaceStore.getState();
  const { sheetId } = sheet;
  const { selection } = initial;
  const row = sheet.visibleRows === 0 ? 0 : Math.min(selection.anchorRow, selection.focusRow);
  const col = Math.min(selection.anchorCol, selection.focusCol);
  // 空表没有视口缓存，仍允许从第一行开始粘贴。
  let revision = initial.viewportRevision;
  if (sheet.visibleRows === 0) {
    if (sheet.hasActiveView) {
      initial.pushToast("info", "当前视图没有可粘贴的行，请先清除筛选");
      return false;
    }
    const empty = await api.getViewport(sheetId, 0, 0, 0, 0);
    if (empty.totalVisibleRows !== 0) {
      initial.pushToast("info", "表已变化，请重新粘贴");
      return false;
    }
    revision = empty.revision;
  }
  if (revision === null) {
    initial.pushToast("info", "数据正在加载，请稍后再粘贴");
    return false;
  }
  const text = await navigator.clipboard.readText();
  if (!text) return false;
  const expectedRevision = revision;
  const validTarget = () => {
    const current = useWorkspaceStore.getState();
    if (current.activeSheetId === sheetId && current.selection === selection &&
        current.sheetEpochs[sheetId] === initial.sheetEpochs[sheetId]) return true;
    current.pushToast("info", "表或选区已变化，请重新粘贴");
    return false;
  };
  const apply = (updated: SheetMeta) => {
    const latest = useWorkspaceStore.getState();
    if (latest.sheetEpochs[sheetId] === initial.sheetEpochs[sheetId]) {
      latest.upsertSheet(updated);
      if (updated.hasActiveView) latest.markViewStale(sheetId);
    } else latest.bumpGridVersion();
  };
  if (!validTarget()) return false;
  try {
    apply(await api.pasteTsv(sheetId, row, col, text, expectedRevision));
    return true;
  } catch (err) {
    const { code, message } = formatError(err);
    if (code !== "PASTE_CONFIRMATION_REQUIRED") throw err;
    const current = useWorkspaceStore.getState();
    if (!validTarget() || current.heavyOpPrompt || current.activeModal) return false;
    current.setHeavyOpPrompt({
      title: "确认批量粘贴",
      description: message,
      confirmLabel: "确认粘贴",
      onConfirm: async () => {
        if (!validTarget()) return;
        apply(await api.pasteTsv(sheetId, row, col, text, expectedRevision, true));
        current.pushToast("success", "已粘贴剪贴板区域");
      },
    });
    return false;
  }
}

export interface CellDraft {
  sheetId: string;
  row: number;
  col: number;
  colId: string;
  revision: number;
  original: string | null;
  value: string;
}

export function beginCellDraft(
  sheetId: string,
  row: number,
  col: number,
  colId: string,
  cell: { revision: number | null; loaded: boolean; value: string | null },
  typed?: string
): CellDraft | null {
  if (!cell.loaded || cell.revision === null) return null;
  return { sheetId, row, col, colId, revision: cell.revision, original: cell.value, value: typed ?? cell.value ?? "" };
}

export async function commitCellDraft(
  draft: CellDraft,
  selection: GridSelection,
  move: "down" | "right" | "none",
  options?: { explicitSubmit?: boolean }
) {
  const { sheetId, row, col, colId, value, original } = draft;
  const initial = useWorkspaceStore.getState();
  const sheet = initial.sheets.find((s) => s.sheetId === sheetId);
  const colMeta = sheet?.columns[col];
  if (!sheet || !colMeta || colMeta.colId !== colId || initial.activeSheetId !== sheetId) return;

  if (value !== (original ?? "")) {
    if (isFormulaInput(value)) {
      // 以 '=' 开头的列公式仅在显式按 Enter 时提交，避免失焦误触整列覆写
      if (!options?.explicitSubmit) return;
      const trimmed = value.trim();
      if (trimmed.length <= 1) return;

      if (sheet.hasActiveView) {
        initial.setHeavyOpPrompt({
          title: "当前处于筛选或排序视图",
          description:
            "列级公式整列计算会改写物理表所有行，请先清除筛选/排序视图，或将当前视图提取为新表后再执行。",
          confirmLabel: "清除视图并重试",
          isActiveViewBlock: true,
          onConfirm: async () => {
            const updated = await api.clearView(sheetId);
            const current = useWorkspaceStore.getState();
            if (!current.sheets.some((s) => s.sheetId === sheetId)) return;
            current.upsertSheet(updated);
            if (current.activeSheetId === sheetId) {
              current.setSelection({ anchorRow: 0, anchorCol: col, focusRow: 0, focusCol: col });
              current.pushToast("info", "已清除筛选和排序，请重新输入公式");
            }
          },
          onExtractNewSheet: () => extractActiveViewAction(sheetId),
        });
        return;
      }

      const res = await api.applyColumnFormula({
        sheetId,
        expectedRevision: draft.revision,
        colId,
        formulaExpr: trimmed,
      });
      const state = useWorkspaceStore.getState();
      const current = state.sheets.find((s) => s.sheetId === sheetId);
      if (!current) return;
      if (state.sheetEpochs[sheetId] !== initial.sheetEpochs[sheetId]) {
        state.bumpGridVersion();
        return;
      }
      state.upsertSheet(res.sheet);
      state.setLastFormulaHint(null);
      state.pushToast(
        "success",
        `已对列「${colMeta.name}」计算 ${res.filledRows.toLocaleString()} 行（耗时 ${res.elapsedMs.toFixed(1)} ms）`
      );
      return;
    }

    const res = await api.editCells(sheetId, [
      { viewRow: row, colId, value: value === "" ? null : value },
    ], draft.revision);
    const state = useWorkspaceStore.getState();
    const current = state.sheets.find((s) => s.sheetId === sheetId);
    if (!current) return;
    if (state.sheetEpochs[sheetId] !== initial.sheetEpochs[sheetId]) {
      // 重载、排序或其他操作已经替换元数据，不能再用旧快照覆盖。
      state.bumpGridVersion();
      return;
    }
    state.upsertSheet(res.sheet);
    if (res.sheet.hasActiveView) state.markViewStale(sheetId);
    if (state.activeSheetId !== sheetId || state.selection !== selection) return;
    state.setLastFormulaHint(res.formulaHint ? { sheetId, row, colId, revision: res.revision, expr: res.formulaHint } : null);
    if (res.formulaHint) state.pushToast("info", "列级公式已计算单格，双击填充柄可向量化铺满整列");
  }
  const state = useWorkspaceStore.getState();
  if (state.activeSheetId !== sheetId || state.selection !== selection || move === "none") return;
  const r = row + Number(move === "down");
  const c = col + Number(move === "right");
  if (r < sheet.visibleRows && c < sheet.columns.length) {
    state.setSelection({ anchorRow: r, anchorCol: c, focusRow: r, focusCol: c });
  }
}
