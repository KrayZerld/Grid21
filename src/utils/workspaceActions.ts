import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api/tauri";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
import { formatError, type SheetMeta } from "../types/grid";
import { importFilesWithFeedback } from "./importFiles";

export const SUPPORTED_FILE_FILTERS = [
  {
    name: "表格与列式数据",
    extensions: ["csv", "tsv", "txt", "xlsx", "xls", "parquet"],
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
  modal: "vlookup" | "dedup"
): void {
  if (!activeSheet) return;
  const { setActiveModal, setHeavyOpPrompt, upsertSheet } = useWorkspaceStore.getState();
  if (activeSheet.hasActiveView) {
    setHeavyOpPrompt({
      title: "当前处于筛选/排序视图",
      description: `${
        modal === "vlookup" ? "多表关联 (VLOOKUP/JOIN)" : "批量去重"
      } 面向完整物理表。您可以先清除当前筛选/排序，或一键提取当前筛选结果到新表再操作。`,
      isActiveViewBlock: true,
      onConfirm: async () => {
        upsertSheet(await api.clearView(activeSheet.sheetId));
        setActiveModal(modal);
      },
      onExtractNewSheet: async () => {
        const mat = await api.materializeView(activeSheet.sheetId);
        upsertSheet(mat, true);
        setActiveModal(modal);
      },
    });
    return;
  }
  setActiveModal(modal);
}
