import { describe, expect, it } from "vitest";
import {
  AUTO_FIT_MAX_WIDTH,
  AUTO_FIT_MIN_WIDTH,
  measureAutoFitColumnWidth,
} from "./columnAutoFit";
import { FONT_NUM, FONT_TEXT } from "./gridRenderer";

// 模拟 CJK 宽字符与 ASCII 窄字符差异
function mockMeasure(text: string, font: string): number {
  let width = 0;
  const scale = font === FONT_NUM ? 7.6 : 7.2;
  for (const ch of text) {
    width += ch.charCodeAt(0) > 127 ? 13 : scale;
  }
  return width;
}

describe("measureAutoFitColumnWidth", () => {
  it("clamps very short columns to AUTO_FIT_MIN_WIDTH", () => {
    const w = measureAutoFitColumnWidth({
      column: { name: "A", dataType: "VARCHAR" },
      sampleValues: ["1", null, ""],
      measureText: mockMeasure,
    });
    expect(w).toBeGreaterThanOrEqual(AUTO_FIT_MIN_WIDTH);
    expect(w).toBeLessThan(110);
  });

  it("accounts for CJK width and sort/filter indicator chrome", () => {
    const plain = measureAutoFitColumnWidth({
      column: { name: "客户名称", dataType: "VARCHAR" },
      sampleValues: ["上海星霓科技有限公司"],
      measureText: mockMeasure,
    });
    const withIndicators = measureAutoFitColumnWidth({
      column: { name: "客户名称", dataType: "VARCHAR" },
      hasSort: true,
      hasFilter: true,
      sampleValues: ["短"],
      measureText: mockMeasure,
    });
    const withoutIndicators = measureAutoFitColumnWidth({
      column: { name: "客户名称", dataType: "VARCHAR" },
      sampleValues: ["短"],
      measureText: mockMeasure,
    });
    expect(plain).toBeGreaterThan(140);
    expect(withIndicators - withoutIndicators).toBe(30);
  });

  it("uses monospace font for numeric columns and clamps long text to max width", () => {
    const seenFonts = new Set<string>();
    const w = measureAutoFitColumnWidth({
      column: { name: "amount", dataType: "DOUBLE" },
      sampleValues: ["1234567890.123456"],
      measureText: (text, font) => {
        seenFonts.add(font);
        return mockMeasure(text, font);
      },
    });
    expect(seenFonts.has(FONT_NUM)).toBe(true);
    expect(seenFonts.has(FONT_TEXT)).toBe(false);
    expect(w).toBeGreaterThan(140);

    const clamped = measureAutoFitColumnWidth({
      column: { name: "note", dataType: "VARCHAR" },
      sampleValues: ["这是一段非常非常长的备注文本".repeat(10)],
      measureText: mockMeasure,
    });
    expect(clamped).toBe(AUTO_FIT_MAX_WIDTH);
  });
});
