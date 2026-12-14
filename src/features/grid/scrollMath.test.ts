import { describe, expect, it } from "vitest";
import {
  buildColOffsets,
  computeRowHeaderWidth,
  computeThumbMetrics,
  findColAtX,
  ratioToTopRow,
  topRowToRatio,
} from "./scrollMath";

describe("scrollMath (5M rows virtual scrollbar)", () => {
  it("maps ratio 0..1 accurately to 5,000,000 rows without drift", () => {
    const total = 5_000_000;
    const capacity = 30;
    expect(ratioToTopRow(0, total, capacity)).toBe(0);
    expect(ratioToTopRow(1, total, capacity)).toBe(4_999_970);
    expect(ratioToTopRow(0.5, total, capacity)).toBe(2_499_985);
    expect(topRowToRatio(4_999_970, total, capacity)).toBe(1);
    expect(topRowToRatio(0, total, capacity)).toBe(0);
  });

  it("clamps thumb size to minThumbPx at 5M rows", () => {
    const m = computeThumbMetrics(700, 5_000_000, 30, 4_999_970, 32);
    expect(m.scrollable).toBe(true);
    expect(m.thumbSize).toBe(32);
    expect(m.thumbTop).toBe(700 - 32);
  });

  it("handles small sheets without scrolling", () => {
    const m = computeThumbMetrics(700, 12, 30, 0);
    expect(m.scrollable).toBe(false);
    expect(ratioToTopRow(0.8, 12, 30)).toBe(0);
  });

  it("binary-searches column offsets accurately", () => {
    const offsets = buildColOffsets([100, 150, 80]);
    expect(offsets).toEqual([0, 100, 250, 330]);
    expect(findColAtX(offsets, 0)).toBe(0);
    expect(findColAtX(offsets, 99)).toBe(0);
    expect(findColAtX(offsets, 100)).toBe(1);
    expect(findColAtX(offsets, 249)).toBe(1);
    expect(findColAtX(offsets, 250)).toBe(2);
    expect(findColAtX(offsets, 330)).toBe(-1);
  });

  it("expands row header width for 7-digit row numbers", () => {
    expect(computeRowHeaderWidth(100)).toBe(48);
    expect(computeRowHeaderWidth(5_000_000)).toBeGreaterThanOrEqual(76);
  });
});
