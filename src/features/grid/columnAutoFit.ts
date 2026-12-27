import type { ColumnMeta } from "../../types/grid";
import {
  CELL_PAD_X,
  FONT_BADGE,
  FONT_HEADER,
  FONT_NUM,
  FONT_TEXT,
  typeBadge,
} from "./gridRenderer";

export const AUTO_FIT_MIN_WIDTH = 72;
export const AUTO_FIT_MAX_WIDTH = 480;

export type TextWidthMeasurer = (text: string, font: string) => number;

export interface AutoFitColumnWidthInput {
  column: Pick<ColumnMeta, "name" | "dataType">;
  hasSort?: boolean;
  hasFilter?: boolean;
  sampleValues: Iterable<string | null>;
  measureText: TextWidthMeasurer;
}

function isMonospaceColumn(dataType: ColumnMeta["dataType"]): boolean {
  return (
    dataType === "BIGINT" ||
    dataType === "DOUBLE" ||
    dataType === "DATE" ||
    dataType === "TIMESTAMP"
  );
}

/** 与 CanvasGrid 单元格单行渲染保持一致，仅测量首个换行前的可见内容 */
function normalizeSingleLine(value: string): string {
  const nl = value.search(/[\r\n]/);
  return nl >= 0 ? value.slice(0, nl) : value;
}

export function measureAutoFitColumnWidth({
  column,
  hasSort = false,
  hasFilter = false,
  sampleValues,
  measureText,
}: AutoFitColumnWidthInput): number {
  const badgeText = typeBadge(column.dataType);
  const badgeWidth = measureText(badgeText, FONT_BADGE) + 10;
  const headerTextWidth = measureText(column.name, FONT_HEADER);
  const indicatorWidth = (hasSort ? 16 : 0) + (hasFilter ? 14 : 0);
  // 左边距 + 徽标 + 间距 + 列名 + 排序/筛选图标 + 右留白
  let maxWidth = CELL_PAD_X + badgeWidth + 6 + headerTextWidth + indicatorWidth + CELL_PAD_X + 6;

  const cellFont = isMonospaceColumn(column.dataType) ? FONT_NUM : FONT_TEXT;
  const cellChrome = CELL_PAD_X * 2 + 6;

  for (const raw of sampleValues) {
    if (raw === null || raw.length === 0) continue;
    const text = normalizeSingleLine(raw);
    if (text.length === 0) continue;
    // 过长文本快速短路，避免无谓 measureText
    if (text.length > 200) {
      maxWidth = AUTO_FIT_MAX_WIDTH;
      break;
    }
    const width = measureText(text, cellFont) + cellChrome;
    if (width > maxWidth) {
      maxWidth = width;
      if (maxWidth >= AUTO_FIT_MAX_WIDTH) {
        return AUTO_FIT_MAX_WIDTH;
      }
    }
  }

  return Math.round(
    Math.min(AUTO_FIT_MAX_WIDTH, Math.max(AUTO_FIT_MIN_WIDTH, maxWidth))
  );
}

export function createCanvasTextMeasurer(
  canvas: HTMLCanvasElement | null
): TextWidthMeasurer {
  const ctx = canvas?.getContext("2d") ?? null;
  if (!ctx) {
    return (text) => text.length * 8;
  }
  return (text, font) => {
    ctx.font = font;
    return ctx.measureText(text).width;
  };
}
