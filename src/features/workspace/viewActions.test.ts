import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FilterSpec, SheetMeta, SortSpec } from "../../types/grid";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import {
  applyColumnSort,
  buildNextSortSpecs,
  clearSheetView,
  formatFilterChipSummary,
  removeFilterSpecAt,
  removeSortSpec,
  toggleSortSpecDirection,
} from "./viewActions";
import { api } from "../../api/tauri";

vi.mock("../../api/tauri", () => ({
  api: {
    applySortFilter: vi.fn(),
    clearView: vi.fn(),
    listSheets: vi.fn(),
  },
}));

function makeSheet(
  id: string,
  overrides: Partial<SheetMeta> = {}
): SheetMeta {
  return {
    sheetId: id,
    alias: `sheet_${id}`,
    columns: [
      { colId: "c1", name: "姓名", dataType: "VARCHAR", width: 140 },
      { colId: "c2", name: "金额", dataType: "DOUBLE", width: 120 },
    ],
    totalRows: 100,
    visibleRows: 100,
    isDirty: false,
    hasActiveView: false,
    sortSpecs: [],
    filterSpecs: [],
    importSpec: null,
    canUndo: false,
    canRedo: false,
    ...overrides,
  };
}

describe("viewActions pure helpers", () => {
  it("replaces primary sort or appends secondary sort without duplicates", () => {
    const base: SortSpec[] = [{ colId: "c1", direction: "ASC" }];
    expect(buildNextSortSpecs(base, "c2", "DESC", false)).toEqual([
      { colId: "c2", direction: "DESC" },
    ]);
    expect(buildNextSortSpecs(base, "c2", "DESC", true)).toEqual([
      { colId: "c1", direction: "ASC" },
      { colId: "c2", direction: "DESC" },
    ]);
    // 已存在列追加时只更新方向、保留优先级
    expect(
      buildNextSortSpecs(
        [
          { colId: "c1", direction: "ASC" },
          { colId: "c2", direction: "DESC" },
        ],
        "c1",
        "DESC",
        true
      )
    ).toEqual([
      { colId: "c1", direction: "DESC" },
      { colId: "c2", direction: "DESC" },
    ]);
  });

  it("toggles and removes sort specs and removes filter by index", () => {
    const sorts: SortSpec[] = [
      { colId: "c1", direction: "ASC" },
      { colId: "c2", direction: "DESC" },
    ];
    expect(toggleSortSpecDirection(sorts, "c1")).toEqual([
      { colId: "c1", direction: "DESC" },
      { colId: "c2", direction: "DESC" },
    ]);
    expect(removeSortSpec(sorts, "c1")).toEqual([
      { colId: "c2", direction: "DESC" },
    ]);

    const filters: FilterSpec[] = [
      { colId: "c2", kind: "gte", values: [], value: "10" },
      { colId: "c2", kind: "lte", values: [], value: "100" },
    ];
    expect(removeFilterSpecAt(filters, 0)).toEqual([filters[1]]);
  });

  it("formats filter summaries concisely", () => {
    expect(
      formatFilterChipSummary({
        colId: "c1",
        kind: "values_in",
        values: ["A", "B"],
        includeNull: true,
      })
    ).toBe("选中 3 项");
    expect(
      formatFilterChipSummary({
        colId: "c1",
        kind: "between",
        values: [],
        value: "1",
        value2: "9",
      })
    ).toBe("1 ~ 9");
  });
});

describe("viewActions concurrency & closed-sheet safety", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useWorkspaceStore.setState({
      sheets: [],
      sheetEpochs: {},
      activeSheetId: null,
      viewBusySheetIds: {},
      staleViewSheetIds: {},
      gridVersion: 0,
    });
  });

  it("serializes in-flight requests per sheet and clears stale flag on success", async () => {
    const s1 = makeSheet("s1", {
      hasActiveView: true,
      sortSpecs: [{ colId: "c1", direction: "ASC" }],
    });
    useWorkspaceStore.getState().setSheets([s1], "s1");
    useWorkspaceStore.getState().markViewStale("s1");

    let resolveApi!: (val: SheetMeta) => void;
    vi.mocked(api.applySortFilter).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveApi = resolve;
        })
    );

    const p1 = applyColumnSort("s1", "c2", "DESC", true);
    // 并发第二次点击同表应被忽略
    const p2 = applyColumnSort("s1", "c1", "DESC", false);
    expect(await p2).toBe(false);
    expect(useWorkspaceStore.getState().viewBusySheetIds.s1).toBe(true);

    resolveApi(
      makeSheet("s1", {
        hasActiveView: true,
        sortSpecs: [
          { colId: "c1", direction: "ASC" },
          { colId: "c2", direction: "DESC" },
        ],
      })
    );
    expect(await p1).toBe(true);
    expect(useWorkspaceStore.getState().viewBusySheetIds.s1).toBeUndefined();
    expect(useWorkspaceStore.getState().staleViewSheetIds.s1).toBeUndefined();
    expect(useWorkspaceStore.getState().sheets[0].sortSpecs).toHaveLength(2);
  });

  it("drops late response when sheet was closed during request", async () => {
    const s1 = makeSheet("s1", {
      hasActiveView: true,
      sortSpecs: [{ colId: "c1", direction: "ASC" }],
    });
    useWorkspaceStore.getState().setSheets([s1], "s1");

    let resolveApi!: (val: SheetMeta) => void;
    vi.mocked(api.clearView).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveApi = resolve;
        })
    );

    const pending = clearSheetView("s1");
    // 请求在途时关闭表
    useWorkspaceStore.getState().setSheets([], null);
    resolveApi(makeSheet("s1"));

    expect(await pending).toBe(false);
    expect(useWorkspaceStore.getState().sheets).toHaveLength(0);
  });

  it("resyncs latest sheet metadata when epoch changes during in-flight sort", async () => {
    const s1 = makeSheet("s1");
    useWorkspaceStore.getState().setSheets([s1], "s1");

    let resolveSort!: (val: SheetMeta) => void;
    vi.mocked(api.applySortFilter).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSort = resolve;
        })
    );

    const sortedS1 = makeSheet("s1", {
      hasActiveView: true,
      sortSpecs: [{ colId: "c1", direction: "ASC" }],
    });
    const s2 = makeSheet("s2");
    vi.mocked(api.listSheets).mockResolvedValueOnce([sortedS1, s2]);

    const pending = applyColumnSort("s1", "c1", "ASC", false);
    // 排序在途期间导入新表导致 s1 epoch 刷新
    useWorkspaceStore.getState().setSheets([makeSheet("s1"), s2], "s2");
    resolveSort(sortedS1);

    expect(await pending).toBe(true);
    const updatedS1 = useWorkspaceStore.getState().sheets.find((s) => s.sheetId === "s1");
    expect(updatedS1?.hasActiveView).toBe(true);
    expect(updatedS1?.sortSpecs).toEqual([{ colId: "c1", direction: "ASC" }]);
  });
});
