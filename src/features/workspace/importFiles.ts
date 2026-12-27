import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError } from "../../types/grid";

/**
 * 统一文件导入流程：同步工作区列表、展示总行数与全部容错告警，
 * 并在多文件部分失败时同步后端工作区，杜绝幽灵表残留。
 */
export async function importFilesWithFeedback(
  paths: string[],
  options?: { fallbackActiveId?: string | null; showSummaryToast?: boolean }
): Promise<void> {
  if (paths.length === 0) return;
  const { setSheets, pushToast } = useWorkspaceStore.getState();
  const showSummary = options?.showSummaryToast ?? true;
  try {
    const imported = await api.importFiles(paths);
    const all = await api.listSheets();
    const targetActive = imported[0]?.sheetId ?? options?.fallbackActiveId ?? null;
    setSheets(all, targetActive);
    if (showSummary && imported.length > 0) {
      pushToast(
        "success",
        `已极速导入 ${imported.length} 张表（共 ${imported
          .reduce((acc, s) => acc + s.totalRows, 0)
          .toLocaleString()} 行）`
      );
    }
    for (const s of imported) {
      for (const w of s.importWarnings ?? []) {
        pushToast("warning", `「${s.alias}」${w}`);
      }
    }
  } catch (e) {
    pushToast("error", formatError(e).message);
    try {
      const all = await api.listSheets();
      setSheets(all);
    } catch {
      // ignore secondary sync failure
    }
  }
}
