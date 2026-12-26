import { describe, expect, it } from "vitest";
import { templateFocusIndex } from "./FormulaAssistPopover";
import type { ColumnMeta } from "../../types/grid";
import {
  analyzeFormulaCursor,
  applyFormulaSuggestion,
  getFormulaSuggestions,
  nextSuggestionIndex,
} from "./formulaCatalog";

const COLS: ColumnMeta[] = [
  { colId: "c1", name: "单价", dataType: "DOUBLE", width: 120 },
  { colId: "c2", name: "数量", dataType: "BIGINT", width: 120 },
  { colId: "c3", name: "order_date", dataType: "DATE", width: 140 },
];

describe("formulaCatalog", () => {
  it.each(["cost[net", "cost]net"])("blocks unsupported references to %s", (name) => {
    const context = analyzeFormulaCursor("=[", 2)!;
    const [item] = getFormulaSuggestions(context, [{ ...COLS[0], name }]);
    expect(item).toMatchObject({ kind: "column", disabled: true });
    expect(applyFormulaSuggestion("=[", context, item).nextValue).toBe("=[");
  });

  it("skips unsupported names in both directions without trapping Tab", () => {
    const items = getFormulaSuggestions(analyzeFormulaCursor("=[", 2)!, [
      COLS[0], { ...COLS[1], name: "[数量]" }, COLS[2],
    ]);
    expect(nextSuggestionIndex(items, 0, 1)).toBe(2);
    expect(nextSuggestionIndex(items, 2, -1)).toBe(0);
    expect(nextSuggestionIndex([items[1]], 0, 1)).toBe(-1);
  });

  it("wraps template focus and leaves activation to the native button", () => {
    expect(templateFocusIndex("ArrowDown", 3, 4)).toBe(0);
    expect(templateFocusIndex("ArrowUp", 0, 4)).toBe(3);
    expect(templateFocusIndex("Home", 2, 4)).toBe(0);
    expect(templateFocusIndex("End", 2, 4)).toBe(3);
    expect(templateFocusIndex("Enter", 2, 4)).toBeNull();
  });

  it("triggers suggestions immediately after = and operators", () => {
    const ctx1 = analyzeFormulaCursor("=", 1);
    expect(ctx1).toEqual({ mode: "trigger", query: "", replaceStart: 1, replaceEnd: 1 });
    const list1 = getFormulaSuggestions(ctx1!, COLS);
    // Columns come first
    expect(list1[0]).toMatchObject({ kind: "column", name: "单价" });
    expect(list1.some((item) => item.kind === "function" && item.spec.name === "ROUND")).toBe(true);

    const ctx2 = analyzeFormulaCursor("=[单价] * ", 8);
    expect(ctx2).toEqual({ mode: "trigger", query: "", replaceStart: 8, replaceEnd: 8 });
  });

  it("completes column reference inside [ ... ] and avoids duplicate closing bracket", () => {
    const ctx = analyzeFormulaCursor("=[数]", 3);
    expect(ctx).toEqual({ mode: "column", query: "数", replaceStart: 1, replaceEnd: 4 });
    const list = getFormulaSuggestions(ctx!, COLS);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: "column", name: "数量" });

    const applied = applyFormulaSuggestion("=[数]", ctx!, list[0]);
    expect(applied).toEqual({ nextValue: "=[数量]", nextCursor: 5 });
  });

  it("completes function name and places caret inside parentheses", () => {
    const ctx = analyzeFormulaCursor("=rou", 4);
    expect(ctx).toEqual({ mode: "ident", query: "rou", replaceStart: 1, replaceEnd: 4 });
    const list = getFormulaSuggestions(ctx!, COLS);
    const round = list.find((s) => s.kind === "function" && s.spec.name === "ROUND");
    expect(round).toBeDefined();

    const applied = applyFormulaSuggestion("=rou", ctx!, round!);
    expect(applied).toEqual({ nextValue: "=ROUND()", nextCursor: 7 });
  });

  it("suppresses autocomplete inside single-quoted string literals", () => {
    expect(analyzeFormulaCursor("=CONCAT([单价], 'rou", 19)).toBeNull();
    expect(analyzeFormulaCursor("plain text", 5)).toBeNull();
  });
});
