import { beforeEach, describe, expect, it } from "vitest";
import { useWorkspaceStore } from "./useWorkspaceStore";
import type { SheetMeta } from "../types/grid";

function makeSheet(sheetId: string, alias: string, colWidth = 140): SheetMeta {
  return {
    sheetId,
    alias,
    columns: [
      { colId: "c0", name: "id", dataType: "BIGINT", width: colWidth },
      { colId: "c1", name: "name", dataType: "VARCHAR", width: colWidth },
    ],
    totalRows: 10,
    visibleRows: 10,
    isDirty: false,
    hasActiveView: false,
    sortSpecs: [],
    filterSpecs: [],
    importSpec: null,
    canUndo: false,
    canRedo: false,
  };
}

describe("useWorkspaceStore", () => {
  beforeEach(() => {
    useWorkspaceStore.setState({
      sheets: [],
      activeSheetId: null,
      selection: { anchorRow: 0, anchorCol: 0, focusRow: 0, focusCol: 0 },
      activeCellValue: "",
      activeCellIsNull: false,
      lastFormulaHint: null,
      selectionStats: null,
      gridVersion: 0,
      progress: null,
      progressTasks: {},
      toasts: [],
    });
  });

  it("preserves user-resized column widths across upsertSheet and setSheets", () => {
    const store = useWorkspaceStore.getState();
    store.setSheets([makeSheet("s_1", "orders", 140)], "s_1");
    store.updateColumnWidthLocal("s_1", "c0", 280);

    // 后端在编辑/排序后返回默认列宽 140，前端必须保留用户拖好的 280
    useWorkspaceStore.getState().upsertSheet({
      ...makeSheet("s_1", "orders", 140),
      isDirty: true,
    });
    expect(useWorkspaceStore.getState().sheets[0].columns[0].width).toBe(280);
    expect(useWorkspaceStore.getState().sheets[0].columns[1].width).toBe(140);

    // setSheets 全量刷新同样必须保留已调列宽
    useWorkspaceStore.getState().setSheets([makeSheet("s_1", "orders", 140)]);
    expect(useWorkspaceStore.getState().sheets[0].columns[0].width).toBe(280);
  });

  it("isolates concurrent progress tasks by taskId without clearing active tasks", () => {
    const { handleProgressEvent } = useWorkspaceStore.getState();

    handleProgressEvent({
      taskId: "task_export",
      stage: "export",
      percent: 40,
      detail: "正在导出...",
      done: false,
    });
    handleProgressEvent({
      taskId: "task_fill",
      stage: "autofill",
      percent: 50,
      detail: "正在填充...",
      done: false,
    });

    // 任务 B 完成不应清空仍在运行中的任务 A 进度条
    handleProgressEvent({
      taskId: "task_fill",
      stage: "done",
      percent: 100,
      detail: "填充完成",
      done: true,
    });
    expect(useWorkspaceStore.getState().progress?.taskId).toBe("task_export");
    expect(useWorkspaceStore.getState().progress?.percent).toBe(40);

    // 任务 A 完成后进度条才归零
    handleProgressEvent({
      taskId: "task_export",
      stage: "done",
      percent: 100,
      detail: "导出完成",
      done: true,
    });
    expect(useWorkspaceStore.getState().progress).toBeNull();
  });

  it("resets selection and stats when switching active sheet", () => {
    const store = useWorkspaceStore.getState();
    store.setSheets([makeSheet("s_1", "a"), makeSheet("s_2", "b")], "s_1");
    store.setSelection({ anchorRow: 5, anchorCol: 1, focusRow: 8, focusCol: 1 });
    store.setSelectionStats({
      count: 4,
      nonEmpty: 4,
      numericEligible: true,
      sum: 100,
      avg: 25,
    });

    useWorkspaceStore.getState().setActiveSheetId("s_2");
    const next = useWorkspaceStore.getState();
    expect(next.activeSheetId).toBe("s_2");
    expect(next.selection).toEqual({ anchorRow: 0, anchorCol: 0, focusRow: 0, focusCol: 0 });
    expect(next.selectionStats).toBeNull();
  });
});
