import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import {
  formatError,
  type FilterSpec,
  type SheetMeta,
  type SortSpec,
} from "../../types/grid";

const inFlightSheets = new Set<string>();

export function buildNextSortSpecs(
  current: readonly SortSpec[],
  colId: string,
  direction: "ASC" | "DESC",
  append: boolean
): SortSpec[] {
  if (!append) {
    return [{ colId, direction }];
  }
  const existingIdx = current.findIndex((s) => s.colId === colId);
  if (existingIdx >= 0) {
    return current.map((s, idx) =>
      idx === existingIdx ? { ...s, direction } : s
    );
  }
  return [...current, { colId, direction }];
}

export function toggleSortSpecDirection(
  current: readonly SortSpec[],
  colId: string
): SortSpec[] {
  return current.map((s) =>
    s.colId === colId
      ? { ...s, direction: s.direction === "ASC" ? "DESC" : "ASC" }
      : s
  );
}

export function removeSortSpec(
  current: readonly SortSpec[],
  colId: string
): SortSpec[] {
  return current.filter((s) => s.colId !== colId);
}

export function removeFilterSpecAt(
  current: readonly FilterSpec[],
  index: number
): FilterSpec[] {
  if (index < 0 || index >= current.length) return [...current];
  return current.filter((_, i) => i !== index);
}

export function replaceColumnFilterSpecs(
  current: readonly FilterSpec[],
  colId: string,
  nextFilter: FilterSpec | FilterSpec[] | null
): FilterSpec[] {
  const others = current.filter((f) => f.colId !== colId);
  if (!nextFilter) return others;
  return Array.isArray(nextFilter) ? [...others, ...nextFilter] : [...others, nextFilter];
}

export function formatFilterChipSummary(filter: FilterSpec): string {
  switch (filter.kind) {
    case "values_in": {
      const count = filter.values.length + (filter.includeNull ? 1 : 0);
      if (count === 1) {
        if (filter.includeNull && filter.values.length === 0) return "为空";
        return `= ${filter.values[0]}`;
      }
      return `选中 ${count} 项`;
    }
    case "contains":
      return `包含 "${filter.value ?? ""}"`;
    case "not_contains":
      return `不含 "${filter.value ?? ""}"`;
    case "equals":
      return `= ${filter.value ?? ""}`;
    case "not_equals":
      return `≠ ${filter.value ?? ""}`;
    case "starts_with":
      return `开头 "${filter.value ?? ""}"`;
    case "ends_with":
      return `结尾 "${filter.value ?? ""}"`;
    case "gt":
      return `> ${filter.value ?? ""}`;
    case "gte":
      return `≥ ${filter.value ?? ""}`;
    case "lt":
      return `< ${filter.value ?? ""}`;
    case "lte":
      return `≤ ${filter.value ?? ""}`;
    case "between":
      return `${filter.value ?? ""} ~ ${filter.value2 ?? ""}`;
    case "is_null":
      return "为空";
    case "is_not_null":
      return "非空";
    default:
      return filter.kind;
  }
}

interface NextViewSpecs {
  sortSpecs: SortSpec[];
  filterSpecs: FilterSpec[];
}

export async function submitSheetViewUpdate(
  sheetId: string,
  computeNext: (sheet: SheetMeta) => NextViewSpecs | null
): Promise<boolean> {
  if (inFlightSheets.has(sheetId)) {
    return false;
  }

  const initial = useWorkspaceStore.getState();
  const sheet = initial.sheets.find((s) => s.sheetId === sheetId);
  if (!sheet) return false;

  const next = computeNext(sheet);
  if (!next) return false;

  const initialEpoch = initial.sheetEpochs[sheetId];
  inFlightSheets.add(sheetId);
  initial.setSheetViewBusy(sheetId, true);

  try {
    const updated =
      next.sortSpecs.length === 0 && next.filterSpecs.length === 0
        ? await api.clearView(sheetId)
        : await api.applySortFilter(sheetId, next.sortSpecs, next.filterSpecs);

    const latest = useWorkspaceStore.getState();
    // 防止表已关闭后迟到响应复活已关闭表
    if (!latest.sheets.some((s) => s.sheetId === sheetId)) {
      return false;
    }
    if (latest.sheetEpochs[sheetId] !== initialEpoch) {
      // 期间其他操作（如导入新表触发 setSheets）更新了 epoch，重新拉取目标表最新元数据防前后端脱节
      const syncEpoch = latest.sheetEpochs[sheetId];
      try {
        const freshSheets = await api.listSheets();
        const afterSync = useWorkspaceStore.getState();
        if (!afterSync.sheets.some((s) => s.sheetId === sheetId)) {
          return false;
        }
        if (afterSync.sheetEpochs[sheetId] === syncEpoch) {
          const freshTarget = freshSheets.find((s) => s.sheetId === sheetId);
          if (freshTarget) {
            afterSync.upsertSheet(freshTarget);
            afterSync.clearViewStale(sheetId);
            return true;
          }
        }
      } catch {
        // ignore secondary sync failure
      }
      useWorkspaceStore.getState().bumpGridVersion();
      return false;
    }

    latest.upsertSheet(updated);
    latest.clearViewStale(sheetId);
    return true;
  } catch (err) {
    const parsed = formatError(err);
    const latest = useWorkspaceStore.getState();
    if (parsed.code === "CONFLICT" || parsed.code === "REVISION_CONFLICT") {
      try {
        const freshSheets = await api.listSheets();
        const afterSync = useWorkspaceStore.getState();
        afterSync.setSheets(freshSheets, afterSync.activeSheetId);
      } catch {
        // ignore secondary sync failure
      }
      latest.pushToast("info", "表格数据刚发生变化，已同步最新状态，请重试");
    } else {
      latest.pushToast("error", parsed.message);
    }
    return false;
  } finally {
    inFlightSheets.delete(sheetId);
    useWorkspaceStore.getState().setSheetViewBusy(sheetId, false);
  }
}

export function applyColumnSort(
  sheetId: string,
  colId: string,
  direction: "ASC" | "DESC",
  append = false
): Promise<boolean> {
  return submitSheetViewUpdate(sheetId, (sheet) => ({
    sortSpecs: buildNextSortSpecs(sheet.sortSpecs, colId, direction, append),
    filterSpecs: sheet.filterSpecs,
  }));
}

export function toggleColumnSortDirection(
  sheetId: string,
  colId: string
): Promise<boolean> {
  return submitSheetViewUpdate(sheetId, (sheet) => ({
    sortSpecs: toggleSortSpecDirection(sheet.sortSpecs, colId),
    filterSpecs: sheet.filterSpecs,
  }));
}

export function removeColumnSort(
  sheetId: string,
  colId: string
): Promise<boolean> {
  return submitSheetViewUpdate(sheetId, (sheet) => ({
    sortSpecs: removeSortSpec(sheet.sortSpecs, colId),
    filterSpecs: sheet.filterSpecs,
  }));
}

export function replaceColumnFilter(
  sheetId: string,
  colId: string,
  nextFilter: FilterSpec | FilterSpec[] | null
): Promise<boolean> {
  return submitSheetViewUpdate(sheetId, (sheet) => ({
    sortSpecs: sheet.sortSpecs,
    filterSpecs: replaceColumnFilterSpecs(sheet.filterSpecs, colId, nextFilter),
  }));
}

export function removeFilterAt(
  sheetId: string,
  index: number
): Promise<boolean> {
  return submitSheetViewUpdate(sheetId, (sheet) => ({
    sortSpecs: sheet.sortSpecs,
    filterSpecs: removeFilterSpecAt(sheet.filterSpecs, index),
  }));
}

export function reapplyActiveView(sheetId: string): Promise<boolean> {
  return submitSheetViewUpdate(sheetId, (sheet) => {
    if (sheet.sortSpecs.length === 0 && sheet.filterSpecs.length === 0) {
      return null;
    }
    return {
      sortSpecs: [...sheet.sortSpecs],
      filterSpecs: [...sheet.filterSpecs],
    };
  });
}

export function clearSheetView(sheetId: string): Promise<boolean> {
  return submitSheetViewUpdate(sheetId, () => ({
    sortSpecs: [],
    filterSpecs: [],
  }));
}
