import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/tauri";
import { useToastStore } from "../shell";
import { requestCloseSheet } from "../features/workspace/workspaceActions";
import { requestAutofill } from "../features/grid/autofill";
import { currentPreview, loadReloadPreview, scheduleReloadPreview } from "../features/modals/reloadPreview";
import { beginCellDraft, commitCellDraft, pasteClipboard } from "../features/grid/cellEditing";
import { mapTemplateFields } from "../features/modals/exportTemplate";
import { selectTopSidebarSheets, useWorkspaceStore } from "./useWorkspaceStore";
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

describe("export template matching", () => {
  const columns = makeSheet("a", "a").columns;
  const saved = {
    colId: "c0", outputName: "id", included: true, forceText: true,
    dateFormat: null, decimalPlaces: null,
  };

  it("restores order and aliases by source name after the input columns change places", () => {
    const switched = [{ ...columns[1], colId: "c0" }, { ...columns[0], colId: "c1" }];
    const { fields, unmatched } = mapTemplateFields(switched, [
      { ...saved, sourceName: "id", outputName: "Order ID" },
      { ...saved, sourceName: "name", colId: "c1", outputName: "customer", included: false },
    ]);
    expect(unmatched).toBe(0);
    expect(fields.map((f) => [f.colId, f.outputName, f.included])).toEqual([
      ["c1", "Order ID", true], ["c0", "customer", false],
    ]);
  });

  it("uses only unambiguous names for legacy fields and excludes unrelated columns", () => {
    const result = mapTemplateFields(columns, [
      { ...saved, colId: "c1" }, { ...saved, outputName: "amount" },
    ]);
    expect(result).toMatchObject({ unmatched: 1, excluded: 1, legacy: true });
    expect(result.fields.filter((f) => f.included).map((f) => f.colId)).toEqual(["c0"]);
  });

  it("does not guess when either side has duplicate source names", () => {
    const repeated = mapTemplateFields(columns, [saved, { ...saved, colId: "c1" }]);
    expect(repeated.fields.some((f) => f.included)).toBe(false);
    const ambiguous = mapTemplateFields(columns.map((c) => ({ ...c, name: "id" })), [saved]);
    expect(ambiguous.fields.some((f) => f.included)).toBe(false);
    expect(ambiguous.unmatched).toBe(1);
  });
});

describe("useWorkspaceStore", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    useWorkspaceStore.setState({
      activeModal: null,
      modalSheetId: null,
      heavyOpPrompt: null,
      scrollRequest: null,
      sheets: [],
      activeSheetId: null,
      previousSheetId: null,
      selection: { anchorRow: 0, anchorCol: 0, focusRow: 0, focusCol: 0 },
      activeCellValue: "",
      activeCellIsNull: false,
      activeCellRevision: null,
      viewportRevision: null,
      sheetEpochs: {},
      lastFormulaHint: null,
      selectionStats: null,
      gridVersion: 0,
      settingsOpen: false,
      pinnedSheetIds: [],
      progress: null,
      progressTasks: {},
    });
    useToastStore.getState().clearToasts();
  });

  it.each([4, null])("clears the view without reusing fill coordinates (end %s)", async (end) => {
    vi.stubGlobal("window", { setTimeout: vi.fn() });
    const sheet = { ...makeSheet("a", "a"), hasActiveView: true, totalRows: 10000 };
    const store = useWorkspaceStore.getState();
    store.setSheets([sheet]);
    store.setSelection({ anchorRow: 2, focusRow: 2, anchorCol: 1, focusCol: 1 });
    vi.spyOn(api, "clearView").mockResolvedValue({ ...sheet, hasActiveView: false, visibleRows: 10000 });
    const fill = vi.spyOn(api, "runAutofill");
    await requestAutofill(sheet, 1, 2, 2, end, false, 1);
    const prompt = useWorkspaceStore.getState().heavyOpPrompt;
    expect(prompt?.isActiveViewBlock).toBe(true);
    await prompt?.onConfirm();
    const state = useWorkspaceStore.getState();
    expect(state.selection).toMatchObject({ focusRow: 0, focusCol: 0 });
    expect(state.sheets[0].hasActiveView).toBe(false);
    expect(fill).not.toHaveBeenCalled();
    store.setHeavyOpPrompt(null);
    await requestAutofill(state.sheets[0], 1, 0, 0, null, false, 1);
    expect(useWorkspaceStore.getState().heavyOpPrompt?.title).toContain("批量填充");
    expect(fill).not.toHaveBeenCalled();
  });

  it.each(["undo", "reload"])("drops the old formula before autofill after %s", async (action) => {
    vi.stubGlobal("window", { setTimeout: vi.fn() });
    const sheet = makeSheet("a", "a");
    const store = useWorkspaceStore.getState();
    store.setSheets([sheet]);
    store.setLastFormulaHint({ revision: 1, sheetId: "a", row: 0, colId: "c0", expr: "=1+1" });
    store.updateColumnWidthLocal("a", "c0", 240);
    store.upsertSheet(makeSheet("b", "b"));
    expect(useWorkspaceStore.getState().lastFormulaHint?.expr).toBe("=1+1");
    if (action === "undo") store.upsertSheet({ ...sheet, canRedo: true });
    else store.setSheets([{ ...sheet }]);
    const current = useWorkspaceStore.getState();
    expect(current.lastFormulaHint).toBeNull();
    const fill = vi.spyOn(api, "runAutofill").mockResolvedValue({
      sheet, filledRows: 2, patternDesc: "copy", usedVectorizedSql: false, elapsedMs: 1,
    });
    await requestAutofill(current.sheets[0], 0, 0, 0, 2, false, 1);
    expect(fill).toHaveBeenCalledWith(expect.objectContaining({ formulaExpr: null }));
  });

  it("cancels pending bulk autofill if the source changes before confirmation", async () => {
    vi.stubGlobal("window", { setTimeout: vi.fn() });
    const sheet = { ...makeSheet("a", "a"), totalRows: 10000, visibleRows: 10000 };
    const store = useWorkspaceStore.getState();
    store.setSheets([sheet]);
    const fill = vi.spyOn(api, "runAutofill");
    await requestAutofill(sheet, 0, 0, 0, null, false, 1);
    const prompt = useWorkspaceStore.getState().heavyOpPrompt;
    expect(prompt).not.toBeNull();
    store.upsertSheet({ ...sheet, canRedo: true });
    await prompt?.onConfirm();
    expect(fill).not.toHaveBeenCalled();
  });

  it("requires confirmation even for one formula row and rejects a stale formula", async () => {
    vi.stubGlobal("window", { setTimeout: vi.fn() });
    const sheet = makeSheet("a", "a");
    const store = useWorkspaceStore.getState();
    store.setSheets([sheet]);
    store.setLastFormulaHint({ sheetId: "a", revision: 3, row: 0, colId: "c0", expr: "=1+1" });
    const fill = vi.spyOn(api, "runAutofill").mockResolvedValue({
      sheet, filledRows: 1, patternDesc: "formula", usedVectorizedSql: true, elapsedMs: 1,
    });
    await requestAutofill(sheet, 0, 0, 0, 1, false, 4);
    expect(useWorkspaceStore.getState().heavyOpPrompt).toBeNull();
    await requestAutofill(sheet, 0, 0, 0, 1, false, 3);
    const prompt = useWorkspaceStore.getState().heavyOpPrompt;
    expect(prompt?.description).toContain("撤销和重做");
    expect(fill).not.toHaveBeenCalled();
    await prompt?.onConfirm();
    expect(fill).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 3, formulaExpr: "=1+1" }));
  });

  it.each(["selection", "sort", "unchanged"])("guards delayed paste after %s", async (action) => {
    vi.stubGlobal("window", { setTimeout: vi.fn() });
    vi.stubGlobal("navigator", { clipboard: { readText: async () => "42" } });
    const sheet = makeSheet("a", "a");
    const store = useWorkspaceStore.getState();
    store.setSheets([sheet]);
    store.setActiveCellValue("", false, 7);
    const paste = vi.spyOn(api, "pasteTsv").mockResolvedValue(sheet);
    const pending = pasteClipboard(sheet);
    if (action === "selection") store.setSelection({ anchorRow: 1, focusRow: 1, anchorCol: 0, focusCol: 0 });
    if (action === "sort") store.upsertSheet({ ...sheet, hasActiveView: true });
    store.setActiveCellValue("", false, 8);
    await pending;
    if (action === "unchanged") expect(paste).toHaveBeenCalledWith("a", 0, 0, "42", 7);
    else expect(paste).not.toHaveBeenCalled();
  });

  it("allows pasting into an empty sheet with the backend revision", async () => {
    vi.stubGlobal("navigator", { clipboard: { readText: async () => "42" } });
    const sheet = { ...makeSheet("a", "a"), totalRows: 0, visibleRows: 0 };
    useWorkspaceStore.getState().setSheets([sheet]);
    useWorkspaceStore.getState().setSelection({ anchorRow: 9, focusRow: 9, anchorCol: 0, focusCol: 0 });
    vi.spyOn(api, "getViewport").mockResolvedValue({
      sheetId: "a", startRow: 0, startCol: 0, totalVisibleRows: 0, revision: 5,
      rowIds: [], cells: [], deltaFlags: [], elapsedMs: 0,
    });
    const paste = vi.spyOn(api, "pasteTsv").mockResolvedValue(sheet);
    expect(await pasteClipboard(sheet)).toBe(true);
    expect(paste).toHaveBeenCalledWith("a", 0, 0, "42", 5);
  });

  it.each(["setSheets", "upsertSheet"])("resets out-of-range selections on %s", (method) => {
    const store = useWorkspaceStore.getState();
    const sheet = makeSheet("a", "a");
    store.setSheets([sheet]);
    store.setSelection({ anchorRow: 9, focusRow: 1, anchorCol: 0, focusCol: 1 });
    store.setActiveCellValue("old", false, 3);
    if (method === "setSheets") store.setSheets([{ ...sheet, visibleRows: 2 }]);
    else store.upsertSheet({ ...sheet, columns: sheet.columns.slice(0, 1) });
    expect(useWorkspaceStore.getState()).toMatchObject({
      selection: { anchorRow: 0, focusRow: 0, anchorCol: 0, focusCol: 0 },
      viewportRevision: null, activeCellValue: "",
    });
  });

  it.each(["confirm", "changed", "cancel"])("guards large paste on %s", async (action) => {
    const sheet = makeSheet("a", "a");
    const store = useWorkspaceStore.getState();
    store.setSheets([sheet]);
    store.setActiveCellValue("", false, 7);
    vi.stubGlobal("window", { setTimeout: vi.fn() });
    const readText = vi.fn().mockResolvedValue("original");
    vi.stubGlobal("navigator", { clipboard: { readText } });
    const paste = vi.spyOn(api, "pasteTsv").mockRejectedValueOnce({
      code: "PASTE_CONFIRMATION_REQUIRED", message: "5001 cells",
    }).mockResolvedValueOnce(sheet);
    expect(await pasteClipboard(sheet)).toBe(false);
    const prompt = useWorkspaceStore.getState().heavyOpPrompt;
    expect(prompt?.description).toBe("5001 cells");
    if (action === "changed") store.setSelection({ anchorRow: 2, focusRow: 2, anchorCol: 0, focusCol: 0 });
    if (action === "cancel") store.setHeavyOpPrompt(null);
    else await prompt?.onConfirm();
    expect(paste).toHaveBeenCalledTimes(action === "confirm" ? 2 : 1);
    if (action === "confirm") expect(paste).toHaveBeenLastCalledWith("a", 0, 0, "original", 7, true);
    expect(readText).toHaveBeenCalledTimes(1);
  });

  it("debounces previews and runs only the latest waiting request", async () => {
    vi.useFakeTimers();
    const spec = { sourcePath: "a.csv", format: "csv", encoding: "utf8", delimiter: ",",
      hasHeader: true, skipRows: 0, ignoreErrors: false, sheetName: null };
    const data = { headers: ["a"], rows: [], detectedEncoding: "utf8", detectedDelimiter: ",", availableSheets: [] };
    let finish!: () => void;
    const preview = vi.spyOn(api, "previewReload")
      .mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(data); }))
      .mockResolvedValue(data);
    const publish = vi.fn();
    const cancel = scheduleReloadPreview(spec, publish);
    await vi.advanceTimersByTimeAsync(299);
    expect(preview).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    cancel();
    const drop = scheduleReloadPreview({ ...spec, skipRows: 1 }, publish);
    await vi.advanceTimersByTimeAsync(300);
    drop();
    const latest = { ...spec, skipRows: 2 };
    const cleanup = scheduleReloadPreview(latest, publish);
    await vi.advanceTimersByTimeAsync(300);
    expect(preview).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(preview).toHaveBeenCalledTimes(2);
    expect(preview).toHaveBeenLastCalledWith(latest);
    expect(publish).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("only allows a successful preview for the current reload parameters", async () => {
    const spec = {
      sourcePath: "a.csv", format: "csv", encoding: "utf8", delimiter: ",",
      hasHeader: true, skipRows: 0, ignoreErrors: false, sheetName: null,
    };
    const data = { headers: ["a"], rows: [["1"]], detectedEncoding: "utf8",
      detectedDelimiter: ",", availableSheets: [] };
    vi.spyOn(api, "previewReload").mockResolvedValueOnce(data)
      .mockRejectedValueOnce(new Error("preview failed")).mockResolvedValueOnce(data);
    const old = await loadReloadPreview(spec);
    const changed = { ...spec, skipRows: 1 };
    expect(currentPreview(changed, old)).toBeNull();
    const failed = await loadReloadPreview(changed);
    expect(currentPreview(changed, failed)).toMatchObject({ data: null, error: "preview failed" });
    const retry = { ...changed };
    expect(currentPreview(retry, failed)).toBeNull();
    expect(currentPreview(retry, await loadReloadPreview(retry))?.data).toBe(data);
    vi.mocked(api.previewReload).mockResolvedValueOnce({ ...data, headers: [], rows: [] })
      .mockResolvedValueOnce({ ...data, rows: [] });
    expect((await loadReloadPreview(spec)).data).toBeNull();
    expect((await loadReloadPreview(spec)).data?.headers).toEqual(["a"]);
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

  it("preserves valid selections on refresh and resets them on switch", () => {
    const a = makeSheet("a", "a");
    const b = makeSheet("b", "b");
    const store = useWorkspaceStore.getState();
    const selection = { anchorRow: 9, focusRow: 9, anchorCol: 1, focusCol: 1 };
    const origin = { anchorRow: 0, focusRow: 0, anchorCol: 0, focusCol: 0 };
    store.setSheets([a]);
    store.setSelection(selection);
    store.upsertSheet(a);
    store.setSheets([a]);
    expect(useWorkspaceStore.getState().selection).toEqual(selection);
    store.upsertSheet(b, true);
    expect(useWorkspaceStore.getState().selection).toEqual(origin);
    store.setSelection(selection);
    store.setActiveCellValue("stale", true, 4);
    useWorkspaceStore.setState({ scrollRequest: { row: 499, col: 2, seq: 1 } });
    store.setSheets([a]);
    expect(useWorkspaceStore.getState()).toMatchObject({
      activeSheetId: "a", selection: origin, activeCellValue: "",
      activeCellIsNull: false, scrollRequest: null,
    });
  });

  it.each(["reload", "export", "dedup", "vlookup"] as const)("pins %s to its original sheet", (modal) => {
    const store = useWorkspaceStore.getState();
    const b = makeSheet("b", "b");
    store.setSheets([makeSheet("a", "a")]);
    store.setActiveModal(modal);
    store.upsertSheet(b, true);
    expect(useWorkspaceStore.getState().modalSheetId).toBe("a");
    store.setSheets([b]);
    expect(useWorkspaceStore.getState().activeModal).toBeNull();
  });

  it("keeps the dirty background sheet on cancel and targets it for export", async () => {
    const store = useWorkspaceStore.getState();
    store.setSheets([makeSheet("a", "a"), makeSheet("b", "b")], "a");
    const close = vi.spyOn(api, "closeSheet").mockResolvedValue({
      status: "needsConfirmation", alias: "b", revision: 3,
    });
    await requestCloseSheet("b");
    store.setHeavyOpPrompt(null);
    expect(close).toHaveBeenCalledTimes(1);
    expect(useWorkspaceStore.getState().sheets).toHaveLength(2);
    await requestCloseSheet("b");
    useWorkspaceStore.getState().heavyOpPrompt?.onExport?.();
    expect(useWorkspaceStore.getState()).toMatchObject({
      activeSheetId: "a", activeModal: "export", modalSheetId: "b",
    });
  });

  it("discards only the confirmed revision and preserves sheets added meanwhile", async () => {
    const store = useWorkspaceStore.getState();
    store.setSheets([makeSheet("a", "a")]);
    const close = vi.spyOn(api, "closeSheet")
      .mockResolvedValueOnce({ status: "needsConfirmation", alias: "a", revision: 0 })
      .mockResolvedValueOnce({ status: "closed" });
    await requestCloseSheet("a");
    store.upsertSheet(makeSheet("b", "b"), true);
    await useWorkspaceStore.getState().heavyOpPrompt?.onConfirm();
    expect(close).toHaveBeenLastCalledWith("a", 0);
    expect(useWorkspaceStore.getState().sheets.map((s) => s.sheetId)).toEqual(["b"]);
  });

  it("keeps the sheet when the backend rejects a stale confirmation", async () => {
    const store = useWorkspaceStore.getState();
    store.setSheets([makeSheet("a", "a")]);
    vi.spyOn(api, "closeSheet")
      .mockResolvedValueOnce({ status: "needsConfirmation", alias: "a", revision: 2 })
      .mockRejectedValueOnce(new Error("revision changed"));
    await requestCloseSheet("a");
    await expect(useWorkspaceStore.getState().heavyOpPrompt?.onConfirm()).rejects.toThrow(
      "revision changed"
    );
    expect(useWorkspaceStore.getState().activeSheetId).toBe("a");
    expect(useWorkspaceStore.getState().sheets).toHaveLength(1);
  });

  it("never turns an unloaded cell into a blank edit, including direct typing", () => {
    const missing = { value: null, loaded: false, revision: null };
    expect(beginCellDraft("a", 0, 0, "c0", missing)).toBeNull();
    expect(beginCellDraft("a", 0, 0, "c0", missing, "x")).toBeNull();
  });

  it.each([null, "", "=1+1", "existing"])("leaves an unchanged cell %j untouched", async (value) => {
    const store = useWorkspaceStore.getState();
    store.setSheets([makeSheet("a", "a")]);
    const edit = vi.spyOn(api, "editCells");
    const draft = beginCellDraft("a", 0, 1, "c1", { loaded: true, revision: 7, value });
    if (!draft) throw new Error("expected a loaded cell");
    await commitCellDraft(draft, useWorkspaceStore.getState().selection, "down");
    expect(edit).not.toHaveBeenCalled();
    expect(useWorkspaceStore.getState().selection.focusRow).toBe(1);
  });

  it("allows an intentional clear and moves only after the edit succeeds", async () => {
    const sheet = makeSheet("a", "a");
    useWorkspaceStore.getState().setSheets([sheet]);
    const edit = vi.spyOn(api, "editCells").mockResolvedValue({
      sheet, revision: 1, resolvedValues: [null], formulaHint: null,
    });
    const draft = beginCellDraft("a", 0, 0, "c0", { loaded: true, revision: 7, value: "42" });
    if (!draft) throw new Error("expected a loaded cell");
    await commitCellDraft({ ...draft, value: "" }, useWorkspaceStore.getState().selection, "right");
    expect(edit).toHaveBeenCalledWith("a", [{ viewRow: 0, colId: "c0", value: null }], 7);
    expect(useWorkspaceStore.getState().selection.focusCol).toBe(1);
  });

  it.each(["switch", "reselect", "close", "return"])("ignores stale edit navigation after %s", async (action) => {
    const a = makeSheet("a", "a");
    const b = makeSheet("b", "b");
    const store = useWorkspaceStore.getState();
    store.setSheets([a, b], "a");
    store.setSelection({ anchorRow: 4, anchorCol: 0, focusRow: 4, focusCol: 0 });
    const draft = beginCellDraft("a", 4, 0, "c0", { loaded: true, revision: 7, value: "1" }, "=1+1");
    if (!draft) throw new Error("expected a loaded cell");
    vi.spyOn(api, "editCells").mockResolvedValue({
      sheet: { ...a, isDirty: true }, revision: 1, resolvedValues: ["2"], formulaHint: "=1+1",
    });
    const pending = commitCellDraft(draft, useWorkspaceStore.getState().selection, "down");
    if (action === "close") store.setSheets([b]);
    else if (action === "reselect") {
      store.setSelection({ anchorRow: 7, anchorCol: 0, focusRow: 7, focusCol: 0 });
    } else {
      store.setActiveSheetId("b");
      if (action === "return") store.setActiveSheetId("a");
    }
    const selected = useWorkspaceStore.getState().selection;
    await pending;
    const state = useWorkspaceStore.getState();
    expect(state.selection).toBe(selected);
    expect(state.lastFormulaHint).toBeNull();
    expect(state.sheets.find((s) => s.sheetId === "a")?.isDirty).toBe(
      action === "close" ? undefined : true
    );
  });

  it("keeps widths, undo state and formula hints when resized during an edit", async () => {
    vi.stubGlobal("window", { setTimeout: vi.fn() });
    const sheet = makeSheet("a", "a");
    const store = useWorkspaceStore.getState();
    store.setSheets([sheet]);
    const draft = beginCellDraft("a", 0, 0, "c0", { loaded: true, revision: 0, value: "1" }, "=1+1");
    if (!draft) throw new Error("expected a loaded cell");
    const edit = vi.spyOn(api, "editCells").mockResolvedValue({
      sheet: { ...sheet, isDirty: true, canUndo: true }, revision: 1, resolvedValues: ["2"], formulaHint: "=1+1",
    });
    const pending = commitCellDraft(draft, useWorkspaceStore.getState().selection, "none");
    store.updateColumnWidthLocal("a", "c0", 260);
    await pending;
    const state = useWorkspaceStore.getState();
    expect(edit).toHaveBeenCalledWith("a", [{ viewRow: 0, colId: "c0", value: "=1+1" }], 0);
    expect(state.sheets[0]).toMatchObject({ isDirty: true, canUndo: true });
    expect(state.sheets[0].columns[0].width).toBe(260);
    expect(state.lastFormulaHint?.expr).toBe("=1+1");
    expect(useToastStore.getState().toasts.at(-1)?.kind).toBe("info");
  });

  it("does not move the selection or update metadata on a stale edit", async () => {
    const sheet = makeSheet("a", "a");
    useWorkspaceStore.getState().setSheets([sheet]);
    const draft = beginCellDraft("a", 0, 0, "c0", { loaded: true, revision: 3, value: "1" }, "2");
    if (!draft) throw new Error("expected a loaded cell");
    const edit = vi.spyOn(api, "editCells").mockRejectedValue(new Error("revision changed"));
    const { selection } = useWorkspaceStore.getState();
    await expect(commitCellDraft(draft, selection, "down")).rejects.toThrow("revision changed");
    expect(edit).toHaveBeenCalledWith("a", [{ viewRow: 0, colId: "c0", value: "2" }], 3);
    expect(useWorkspaceStore.getState().selection).toBe(selection);
    expect(useWorkspaceStore.getState().sheets[0]).toBe(sheet);
  });

  it("keeps the latest metadata when an earlier edit finishes last", async () => {
    const sheet = makeSheet("a", "a");
    const store = useWorkspaceStore.getState();
    store.setSheets([sheet]);
    const draft = beginCellDraft("a", 0, 0, "c0", { loaded: true, revision: 7, value: "1" }, "2");
    if (!draft) throw new Error("expected a loaded cell");
    const selection = useWorkspaceStore.getState().selection;
    let finish = () => {};
    vi.spyOn(api, "editCells")
      .mockImplementationOnce(() => new Promise((resolve) => {
        finish = () => resolve({ sheet, revision: 1, resolvedValues: ["2"], formulaHint: "=1+1" });
      }))
      .mockResolvedValueOnce({
        sheet: { ...sheet, isDirty: true }, revision: 1, resolvedValues: ["3"], formulaHint: null,
      });
    const slow = commitCellDraft(draft, selection, "down");
    await commitCellDraft({ ...draft, value: "3" }, selection, "none");
    finish();
    await slow;
    expect(useWorkspaceStore.getState().sheets[0].isDirty).toBe(true);
    expect(useWorkspaceStore.getState().selection).toBe(selection);
    expect(useWorkspaceStore.getState().lastFormulaHint).toBeNull();
  });

  it("does not close a newer modal, even if it has the same kind and target", () => {
    const store = useWorkspaceStore.getState();
    store.setSheets([makeSheet("a", "a")]);
    store.setActiveModal("export");
    const old = useWorkspaceStore.getState().modalInstance;
    store.setActiveModal("reload");
    store.closeModalIfCurrent(old);
    expect(useWorkspaceStore.getState().activeModal).toBe("reload");
    store.setActiveModal("export");
    store.closeModalIfCurrent(old);
    expect(useWorkspaceStore.getState().activeModal).toBe("export");
    store.closeModalIfCurrent(useWorkspaceStore.getState().modalInstance);
    expect(useWorkspaceStore.getState().modalSheetId).toBeNull();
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
    expect(next.previousSheetId).toBe("s_1");
    expect(next.selection).toEqual({ anchorRow: 0, anchorCol: 0, focusRow: 0, focusCol: 0 });
    expect(next.selectionStats).toBeNull();
  });

  it("tracks single previousSheetId across switches, creations, and sheet closures", () => {
    const store = useWorkspaceStore.getState();

    // 空态同时导入两张表：尚未切走过，previousSheetId 保持 null
    store.setSheets([makeSheet("s_1", "a"), makeSheet("s_2", "b")], "s_1");
    expect(useWorkspaceStore.getState().activeSheetId).toBe("s_1");
    expect(useWorkspaceStore.getState().previousSheetId).toBeNull();

    // 切到 s_2：s_1 成为上一活动表；重复点击当前表 s_2 不应覆盖 previousSheetId
    useWorkspaceStore.getState().setActiveSheetId("s_2");
    expect(useWorkspaceStore.getState().previousSheetId).toBe("s_1");
    useWorkspaceStore.getState().setActiveSheetId("s_2");
    expect(useWorkspaceStore.getState().previousSheetId).toBe("s_1");

    // 在 s_2 上新建并激活 s_3：s_2 成为上一活动表
    useWorkspaceStore.getState().upsertSheet(makeSheet("s_3", "c"), true);
    expect(useWorkspaceStore.getState().activeSheetId).toBe("s_3");
    expect(useWorkspaceStore.getState().previousSheetId).toBe("s_2");

    // 原地更新当前表 s_3（如编辑/排序）：previousSheetId 维持 s_2
    useWorkspaceStore.getState().upsertSheet({ ...makeSheet("s_3", "c"), isDirty: true });
    expect(useWorkspaceStore.getState().previousSheetId).toBe("s_2");

    // 关闭上一活动表 s_2：previousSheetId 清空回 null（不自动回退 s_1）
    useWorkspaceStore.getState().setSheets([makeSheet("s_1", "a"), makeSheet("s_3", "c")]);
    expect(useWorkspaceStore.getState().activeSheetId).toBe("s_3");
    expect(useWorkspaceStore.getState().previousSheetId).toBeNull();

    // 再切到 s_1 后关闭当前表 s_1：优先切回 previousSheetId(s_3)，且 previousSheetId 置空
    useWorkspaceStore.getState().setActiveSheetId("s_1");
    expect(useWorkspaceStore.getState().previousSheetId).toBe("s_3");
    useWorkspaceStore.getState().setSheets([makeSheet("s_3", "c")]);
    expect(useWorkspaceStore.getState().activeSheetId).toBe("s_3");
    expect(useWorkspaceStore.getState().previousSheetId).toBeNull();
  });

  it("orders top sidebar sheets by pinned (most recently pinned first) then latest opened without hoisting active sheet", () => {
    const store = useWorkspaceStore.getState();
    const s1 = makeSheet("s_1", "one");
    const s2 = makeSheet("s_2", "two");
    const s3 = makeSheet("s_3", "three");
    const s4 = makeSheet("s_4", "four");

    // 少于 3 张表时按实际数量倒序返回
    store.setSheets([s1, s2], "s_1");
    expect(
      selectTopSidebarSheets(
        useWorkspaceStore.getState().sheets,
        useWorkspaceStore.getState().pinnedSheetIds
      ).map((s) => s.sheetId)
    ).toEqual(["s_2", "s_1"]);

    // 打开到 4 张表，默认展示最新打开的 3 张 [s_4, s_3, s_2]
    store.setSheets([s1, s2, s3, s4], "s_4");
    expect(
      selectTopSidebarSheets(
        useWorkspaceStore.getState().sheets,
        useWorkspaceStore.getState().pinnedSheetIds
      ).map((s) => s.sheetId)
    ).toEqual(["s_4", "s_3", "s_2"]);

    // 激活最早的表 s_1，不应将其置顶
    useWorkspaceStore.getState().setActiveSheetId("s_1");
    expect(
      selectTopSidebarSheets(
        useWorkspaceStore.getState().sheets,
        useWorkspaceStore.getState().pinnedSheetIds
      ).map((s) => s.sheetId)
    ).toEqual(["s_4", "s_3", "s_2"]);

    // 置顶 s_1 插入顶部第 1 行；再置顶 s_2 插入第 1 行，s_1 顺延到第 2 行
    useWorkspaceStore.getState().togglePinSheet("s_1");
    expect(
      selectTopSidebarSheets(
        useWorkspaceStore.getState().sheets,
        useWorkspaceStore.getState().pinnedSheetIds
      ).map((s) => s.sheetId)
    ).toEqual(["s_1", "s_4", "s_3"]);

    useWorkspaceStore.getState().togglePinSheet("s_2");
    expect(
      selectTopSidebarSheets(
        useWorkspaceStore.getState().sheets,
        useWorkspaceStore.getState().pinnedSheetIds
      ).map((s) => s.sheetId)
    ).toEqual(["s_2", "s_1", "s_4"]);

    // 取消置顶 s_2 后恢复为 [s_1, s_4, s_3]
    useWorkspaceStore.getState().togglePinSheet("s_2");
    expect(
      selectTopSidebarSheets(
        useWorkspaceStore.getState().sheets,
        useWorkspaceStore.getState().pinnedSheetIds
      ).map((s) => s.sheetId)
    ).toEqual(["s_1", "s_4", "s_3"]);

    // 关闭已置顶表 s_1 时自动清理 pinnedSheetIds
    useWorkspaceStore.getState().setSheets([s2, s3, s4]);
    expect(useWorkspaceStore.getState().pinnedSheetIds).toEqual([]);
    expect(
      selectTopSidebarSheets(
        useWorkspaceStore.getState().sheets,
        useWorkspaceStore.getState().pinnedSheetIds
      ).map((s) => s.sheetId)
    ).toEqual(["s_4", "s_3", "s_2"]);
  });

  it("activates a SQL result without interrupting settings when requested", () => {
    const store = useWorkspaceStore.getState();
    store.setSheets([makeSheet("a", "source")]);
    store.setSettingsOpen(true);
    store.upsertSheet(makeSheet("b", "result"), true, { closeSettings: false });
    expect(useWorkspaceStore.getState()).toMatchObject({ activeSheetId: "b", settingsOpen: true });
    store.upsertSheet(makeSheet("c", "new"), true);
    expect(useWorkspaceStore.getState().settingsOpen).toBe(false);
  });

  it("serializes rapid row height writes and continues after a failed write", async () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {}, setTimeout: vi.fn() });
    let failFirst!: (err: Error) => void;
    const write = vi.spyOn(api, "updateAppPreferences")
      .mockImplementationOnce(() => new Promise((_, reject) => { failFirst = reject; }))
      .mockResolvedValue({ theme: "light", windowGeometry: null, rowHeight: 30, showNullBadge: true });
    const store = useWorkspaceStore.getState();
    store.setRowHeight(36);
    store.setRowHeight(30);
    expect(useWorkspaceStore.getState().rowHeight).toBe(30);
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write).toHaveBeenNthCalledWith(1, { rowHeight: 36 });
    failFirst(new Error("write failed"));
    await vi.waitFor(() => expect(write).toHaveBeenNthCalledWith(2, { rowHeight: 30 }));
    expect(useToastStore.getState().toasts).toHaveLength(1);
  });

  it("toggles settings page, exits on sheet activation, and syncs preferences with Rust config.json", async () => {
    vi.stubGlobal("window", {
      __TAURI_INTERNALS__: {},
      setTimeout: vi.fn(),
    });
    const getCfg = vi.spyOn(api, "getAppConfig").mockResolvedValue({
      theme: "dark",
      windowGeometry: null,
      rowHeight: 36,
      showNullBadge: false,
    });
    const setTheme = vi.spyOn(api, "setTheme").mockResolvedValue({
      theme: "light",
      windowGeometry: null,
      rowHeight: 36,
      showNullBadge: false,
    });
    const updatePrefs = vi.spyOn(api, "updateAppPreferences").mockResolvedValue({
      theme: "light",
      windowGeometry: null,
      rowHeight: 30,
      showNullBadge: true,
    });

    const store = useWorkspaceStore.getState();
    store.setSheets([makeSheet("s_1", "a"), makeSheet("s_2", "b")], "s_1");

    await store.bootstrapConfig();
    expect(getCfg).toHaveBeenCalledTimes(1);
    expect(useWorkspaceStore.getState()).toMatchObject({
      themeMode: "dark",
      rowHeight: 36,
      showNullBadge: false,
    });

    store.toggleSettings();
    expect(useWorkspaceStore.getState().settingsOpen).toBe(true);

    store.setThemeMode("light");
    store.setRowHeight(30);
    store.setShowNullBadge(true);
    await vi.waitFor(() => expect(updatePrefs).toHaveBeenCalledTimes(2));
    expect(setTheme).toHaveBeenCalledWith("light");
    expect(updatePrefs).toHaveBeenCalledWith({ rowHeight: 30 });
    expect(updatePrefs).toHaveBeenCalledWith({ showNullBadge: true });

    // 切换激活表自动退出设置页
    useWorkspaceStore.getState().setActiveSheetId("s_2");
    expect(useWorkspaceStore.getState().settingsOpen).toBe(false);
  });
});
