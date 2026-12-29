import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type SheetMeta } from "../../types/grid";
import { importFilesWithFeedback } from "./importFiles";

export async function requestCloseSheet(sheetId: string): Promise<void> {
  const { setHeavyOpPrompt, setActiveModal, pushToast } = useWorkspaceStore.getState();
  const removeClosedSheet = () => {
    const { sheets, setSheets } = useWorkspaceStore.getState();
    setSheets(sheets.filter((sheet) => sheet.sheetId !== sheetId));
  };
  try {
    const result = await api.closeSheet(sheetId);
    if (result.status === "closed") {
      removeClosedSheet();
      return;
    }
    setHeavyOpPrompt({
      title: `关闭「${result.alias}」？`,
      description: "关闭会丢弃这张表的修改和撤销记录。请先导出需要保留的数据。",
      confirmLabel: "放弃修改并关闭",
      onExport: () => setActiveModal("export", sheetId),
      onConfirm: async () => {
        const confirmed = await api.closeSheet(sheetId, result.revision);
        if (confirmed.status === "closed") removeClosedSheet();
      },
    });
  } catch (err) {
    pushToast("error", formatError(err).message);
  }
}

export function requestDeleteSelectedRows(activeSheet: SheetMeta) {
  const initial = useWorkspaceStore.getState();
  const { selection, upsertSheet, pushToast, setHeavyOpPrompt, viewportRevision } = initial;
  const { sheetId } = activeSheet;
  if (initial.activeSheetId !== sheetId || initial.committedViewportSheetId !== sheetId ||
      viewportRevision === null || !initial.sheets.includes(activeSheet) || !activeSheet.visibleRows) return;
  const r0 = Math.min(selection.anchorRow, selection.focusRow);
  const r1 = Math.max(selection.anchorRow, selection.focusRow);
  const count = r1 - r0 + 1;

  if (r0 < 0 || r1 >= activeSheet.visibleRows) return;
  const stillCurrent = () => {
    const current = useWorkspaceStore.getState();
    return current.activeSheetId === sheetId && current.committedViewportSheetId === sheetId &&
      current.selection === selection && current.viewportRevision === viewportRevision &&
      current.sheetEpochs[sheetId] === initial.sheetEpochs[sheetId];
  };
  const doDelete = async () => {
    if (!stillCurrent()) {
      pushToast("info", "工作表或选区已变化，请重新选择要删除的行");
      return;
    }
    try {
      const result = await api.deleteRows(sheetId, r0, r1, viewportRevision);
      const latest = useWorkspaceStore.getState();
      if (latest.sheetEpochs[sheetId] === initial.sheetEpochs[sheetId]) upsertSheet(result);
      else latest.bumpGridVersion();
      pushToast("success", `已删除 ${count.toLocaleString()} 行`);
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  if (activeSheet.hasActiveView) {
    setHeavyOpPrompt({
      title: "当前处于筛选/排序视图",
      description: "删除行操作始终面向完整物理表，请先清除筛选或将筛选结果提取为新表。",
      isActiveViewBlock: true,
      onConfirm: async () => {
        if (!stillCurrent()) return;
        upsertSheet(await api.clearView(activeSheet.sheetId));
        pushToast("info", "已清除筛选，请重新选择需要删除的行");
      },
      onExtractNewSheet: () => extractActiveViewAction(activeSheet.sheetId),
    });
    return;
  }

  setHeavyOpPrompt({
    title: `删除选中的 ${count.toLocaleString()} 行`,
    description: `即将删除「${activeSheet.alias}」第 ${r0 + 1} ~ ${r1 + 1} 行并重建连续行号，此重操作不可撤销，是否继续？`,
    onConfirm: doDelete,
  });
}

export const SUPPORTED_FILE_FILTERS = [
  {
    name: "表格与列式数据",
    extensions: ["csv", "tsv", "txt", "xlsx", "xls", "xlsm", "parquet"],
  },
];

export async function openLocalFilesDialog(fallbackActiveId?: string | null): Promise<void> {
  const { pushToast } = useWorkspaceStore.getState();
  try {
    const selected = await open({
      multiple: true,
      filters: SUPPORTED_FILE_FILTERS,
    });
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    await importFilesWithFeedback(paths, { fallbackActiveId });
  } catch (e) {
    pushToast("error", formatError(e).message);
  }
}

export async function createBlankSheetAction(rowCount = 100, colCount = 8): Promise<boolean> {
  const { upsertSheet, pushToast } = useWorkspaceStore.getState();
  try {
    const sheet = await api.createBlankSheet(undefined, rowCount, colCount);
    upsertSheet(sheet, true);
    return true;
  } catch (e) {
    pushToast("error", formatError(e).message);
    return false;
  }
}

export async function clearActiveViewAction(sheetId: string): Promise<void> {
  const { upsertSheet, pushToast } = useWorkspaceStore.getState();
  try {
    upsertSheet(await api.clearView(sheetId));
    pushToast("info", "已清除排序与筛选视图");
  } catch (e) {
    pushToast("error", formatError(e).message);
  }
}

export async function extractActiveViewAction(sheetId: string): Promise<void> {
  const { upsertSheet, pushToast } = useWorkspaceStore.getState();
  try {
    const mat = await api.materializeView(sheetId);
    upsertSheet(mat, true);
    pushToast("success", `已提取 ${mat.totalRows.toLocaleString()} 行至新表「${mat.alias}」`);
  } catch (e) {
    pushToast("error", formatError(e).message);
  }
}

export function guardHeavyModalAction(
  activeSheet: SheetMeta | null,
  modal: "vlookup" | "dedup" | "columnSplitConcat"
): void {
  if (!activeSheet) return;
  const { setActiveModal, setHeavyOpPrompt, upsertSheet } = useWorkspaceStore.getState();
  const label =
    modal === "vlookup"
      ? "多表关联 (VLOOKUP/JOIN)"
      : modal === "dedup"
        ? "批量去重"
        : "拆分 / 合并列";
  if (activeSheet.hasActiveView) {
    setHeavyOpPrompt({
      title: "当前处于筛选/排序视图",
      description: `${label} 面向完整物理表。您可以先清除当前筛选/排序，或一键提取当前筛选结果到新表再操作。`,
      isActiveViewBlock: true,
      onConfirm: async () => {
        upsertSheet(await api.clearView(activeSheet.sheetId));
        setActiveModal(modal, activeSheet.sheetId);
      },
      onExtractNewSheet: async () => {
        const mat = await api.materializeView(activeSheet.sheetId);
        upsertSheet(mat, true);
        setActiveModal(modal, mat.sheetId);
      },
    });
    return;
  }
  setActiveModal(modal, activeSheet.sheetId);
}
