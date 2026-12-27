import type { ColumnType, GridSelection, SheetMeta } from "../../types/grid";
import { findColAtX } from "./scrollMath";

export const HEADER_HEIGHT = 34;
export const ADD_COL_WIDTH = 36;
export const FILL_HANDLE_SIZE = 6;
export const CELL_PAD_X = 9;

export const FONT_TEXT = '13px "Inter Variable", "Inter", "Noto Sans SC", "PingFang SC", "Microsoft YaHei UI", sans-serif';
export const FONT_NUM = '12.5px "JetBrains Mono Variable", "JetBrains Mono", "Cascadia Mono", Consolas, "Microsoft YaHei UI", monospace';
export const FONT_HEADER = '600 12px "Inter Variable", "Inter", "Noto Sans SC", "PingFang SC", "Microsoft YaHei UI", sans-serif';
export const FONT_BADGE = '500 10px "JetBrains Mono Variable", "JetBrains Mono", "Cascadia Mono", Consolas, "Microsoft YaHei UI", monospace';
const FONT_ROWNUM = '11px "JetBrains Mono Variable", "JetBrains Mono", "Cascadia Mono", Consolas, "Microsoft YaHei UI", monospace';
const FONT_NULL = '500 10.5px "JetBrains Mono Variable", "JetBrains Mono", "Cascadia Mono", Consolas, "Microsoft YaHei UI", monospace';

function fillRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, w, h, r);
  } else {
    ctx.rect(x, y, w, h);
  }
  ctx.fill();
}

function strokeRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, w, h, r);
  } else {
    ctx.rect(x, y, w, h);
  }
  ctx.stroke();
}

export function typeBadge(t: ColumnType): string {
  switch (t) {
    case "BIGINT":
      return "123";
    case "DOUBLE":
      return "1.2";
    case "DATE":
      return "DATE";
    case "TIMESTAMP":
      return "TIME";
    case "BOOLEAN":
      return "T/F";
    default:
      return "Aa";
  }
}

/** 高性能智能省略号截断（二分法避免逐字 measureText 卡顿，彻底杜绝半个汉字毛刺） */
export function truncateText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  if (maxWidth <= 8) return "";
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = "…";
  const ellipsisW = ctx.measureText(ellipsis).width;
  const limit = maxWidth - ellipsisW;
  if (limit <= 0) return ellipsis;

  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid)).width <= limit) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return text.slice(0, lo) + ellipsis;
}

export interface GridRenderParams {
  canvas: HTMLCanvasElement;
  size: { width: number; height: number };
  sheet: SheetMeta;
  topRow: number;
  scrollLeft: number;
  rowHeight: number;
  rowHeaderWidth: number;
  colOffsets: number[];
  totalColsWidth: number;
  dataViewportWidth: number;
  visibleRowCapacity: number;
  selection: GridSelection;
  getCellDisplay: (
    row: number,
    col: number
  ) => { value: string | null; isDelta: boolean; loaded: boolean };
  fillDragTargetRow: number | null;
  draggingColIdx: number | null;
  dropColIdx: number | null;
  resolvedTheme: string;
  showNullBadge: boolean;
  hoverRow: number | null;
  hoverHeaderCol: number | null;
  hoverAddCol: boolean;
}

interface GridPalette {
  cCanvasVoid: string;
  cBg: string;
  cZebra: string;
  cHeaderBg: string;
  cHeaderHover: string;
  cHeaderActive: string;
  cLine: string;
  cLineV: string;
  cHeaderLine: string;
  cHeaderRule: string;
  cText: string;
  cMuted: string;
  cNull: string;
  cSelFill: string;
  cSelBorder: string;
  cDelta: string;
  cHoverRow: string;
  cPrimary: string;
  cBadgeTextBg: string;
  cBadgeTextFg: string;
  cBadgeNumBg: string;
  cBadgeNumFg: string;
  cBadgeDateBg: string;
  cBadgeDateFg: string;
  cBadgeBoolBg: string;
  cBadgeBoolFg: string;
}

let cachedThemeKey: string | null = null;
let cachedPalette: GridPalette | null = null;

function getGridPalette(themeKey: string): GridPalette {
  if (cachedThemeKey === themeKey && cachedPalette) {
    return cachedPalette;
  }
  const cs = getComputedStyle(document.documentElement);
  const palette: GridPalette = {
    cCanvasVoid: cs.getPropertyValue("--swiss-bg").trim() || "#f7f7f5",
    cBg: cs.getPropertyValue("--grid-bg").trim() || "#fcfcfb",
    cZebra: cs.getPropertyValue("--grid-zebra").trim() || "#f7f7f5",
    cHeaderBg: cs.getPropertyValue("--grid-header-bg").trim() || "#f3f3f1",
    cHeaderHover: cs.getPropertyValue("--grid-header-hover").trim() || "#eaeae6",
    cHeaderActive: cs.getPropertyValue("--grid-header-active-bg").trim() || "rgba(31,138,112,0.085)",
    cLine: cs.getPropertyValue("--grid-line").trim() || "#e7e7e3",
    cLineV: cs.getPropertyValue("--grid-line-v").trim() || "rgba(124,126,130,0.16)",
    cHeaderLine: cs.getPropertyValue("--grid-header-line").trim() || "#dadad5",
    cHeaderRule: cs.getPropertyValue("--grid-header-rule").trim() || "#2c2e33",
    cText: cs.getPropertyValue("--grid-text").trim() || "#18191b",
    cMuted: cs.getPropertyValue("--grid-muted").trim() || "#7c7e82",
    cNull: cs.getPropertyValue("--grid-null-text").trim() || "#a4a6aa",
    cSelFill: cs.getPropertyValue("--grid-selection-fill").trim() || "rgba(31,138,112,0.09)",
    cSelBorder: cs.getPropertyValue("--grid-selection-border").trim() || "#1f8a70",
    cDelta: cs.getPropertyValue("--grid-delta-dot").trim() || "#d97706",
    cHoverRow: cs.getPropertyValue("--grid-row-hover").trim() || "rgba(24,25,27,0.026)",
    cPrimary: cs.getPropertyValue("--grid-selection-border").trim() || "#1f8a70",
    cBadgeTextBg: cs.getPropertyValue("--grid-badge-text-bg").trim() || "rgba(76,78,82,0.08)",
    cBadgeTextFg: cs.getPropertyValue("--grid-badge-text-fg").trim() || "#4c4e52",
    cBadgeNumBg: cs.getPropertyValue("--grid-badge-num-bg").trim() || "rgba(43,91,132,0.10)",
    cBadgeNumFg: cs.getPropertyValue("--grid-badge-num-fg").trim() || "#2b5b84",
    cBadgeDateBg: cs.getPropertyValue("--grid-badge-date-bg").trim() || "rgba(107,78,113,0.10)",
    cBadgeDateFg: cs.getPropertyValue("--grid-badge-date-fg").trim() || "#6b4e71",
    cBadgeBoolBg: cs.getPropertyValue("--grid-badge-bool-bg").trim() || "rgba(154,96,22,0.10)",
    cBadgeBoolFg: cs.getPropertyValue("--grid-badge-bool-fg").trim() || "#9a6016",
  };
  cachedThemeKey = themeKey;
  cachedPalette = palette;
  return palette;
}

function getBadgeStyle(
  t: ColumnType,
  palette: GridPalette
): { bg: string; fg: string } {
  switch (t) {
    case "BIGINT":
    case "DOUBLE":
      return { bg: palette.cBadgeNumBg, fg: palette.cBadgeNumFg };
    case "DATE":
    case "TIMESTAMP":
      return { bg: palette.cBadgeDateBg, fg: palette.cBadgeDateFg };
    case "BOOLEAN":
      return { bg: palette.cBadgeBoolBg, fg: palette.cBadgeBoolFg };
    default:
      return { bg: palette.cBadgeTextBg, fg: palette.cBadgeTextFg };
  }
}

/** 核心 Canvas 2D 高 DPI 分层绘制 */
export function renderCanvasGrid(params: GridRenderParams): void {
  const {
    canvas,
    size,
    sheet,
    topRow,
    scrollLeft,
    rowHeight,
    rowHeaderWidth,
    colOffsets,
    totalColsWidth,
    dataViewportWidth,
    visibleRowCapacity,
    selection,
    getCellDisplay,
    fillDragTargetRow,
    draggingColIdx,
    dropColIdx,
    resolvedTheme,
    showNullBadge,
    hoverRow,
    hoverHeaderCol,
    hoverAddCol,
  } = params;

  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const targetW = Math.floor(size.width * dpr);
  const targetH = Math.floor(size.height * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const palette = getGridPalette(resolvedTheme);
  const {
    cCanvasVoid,
    cBg,
    cZebra,
    cHeaderBg,
    cHeaderHover,
    cHeaderActive,
    cLine,
    cLineV,
    cHeaderLine,
    cHeaderRule,
    cText,
    cMuted,
    cNull,
    cSelFill,
    cSelBorder,
    cDelta,
    cHoverRow,
    cPrimary,
  } = palette;

  ctx.fillStyle = cCanvasVoid;
  ctx.fillRect(0, 0, size.width, size.height);

  const selR0 = Math.min(selection.anchorRow, selection.focusRow);
  const selR1 = Math.max(selection.anchorRow, selection.focusRow);
  const selC0 = Math.min(selection.anchorCol, selection.focusCol);
  const selC1 = Math.max(selection.anchorCol, selection.focusCol);

  const firstVisCol = Math.max(0, findColAtX(colOffsets, scrollLeft));
  let lastVisCol = firstVisCol;
  while (
    lastVisCol + 1 < sheet.columns.length &&
    colOffsets[lastVisCol + 1] - scrollLeft < dataViewportWidth
  ) {
    lastVisCol++;
  }

  const drawRows = Math.min(visibleRowCapacity + 1, Math.max(0, sheet.visibleRows - topRow));
  const tableRightX = Math.min(size.width, rowHeaderWidth + totalColsWidth - scrollLeft);
  const tableBottomY = Math.min(size.height, HEADER_HEIGHT + drawRows * rowHeight);

  // LAYER 1: 数据区
  ctx.save();
  ctx.beginPath();
  ctx.rect(rowHeaderWidth, HEADER_HEIGHT, size.width - rowHeaderWidth, size.height - HEADER_HEIGHT);
  ctx.clip();

  if (tableRightX > rowHeaderWidth && tableBottomY > HEADER_HEIGHT) {
    ctx.fillStyle = cBg;
    ctx.fillRect(
      rowHeaderWidth,
      HEADER_HEIGHT,
      tableRightX - rowHeaderWidth,
      tableBottomY - HEADER_HEIGHT
    );
  }

  ctx.textBaseline = "middle";

  for (let i = 0; i < drawRows; i++) {
    const r = topRow + i;
    const y = HEADER_HEIGHT + i * rowHeight;

    if (r % 2 === 1 && tableRightX > rowHeaderWidth) {
      ctx.fillStyle = cZebra;
      ctx.fillRect(rowHeaderWidth, y, tableRightX - rowHeaderWidth, rowHeight);
    }

    if (hoverRow === r && tableRightX > rowHeaderWidth) {
      ctx.fillStyle = cHoverRow;
      ctx.fillRect(rowHeaderWidth, y, tableRightX - rowHeaderWidth, rowHeight);
    }

    for (let c = firstVisCol; c <= lastVisCol && c < sheet.columns.length; c++) {
      const colMeta = sheet.columns[c];
      const x = rowHeaderWidth + colOffsets[c] - scrollLeft;
      const w = colMeta.width;
      const isSelected = r >= selR0 && r <= selR1 && c >= selC0 && c <= selC1;

      if (isSelected) {
        ctx.fillStyle = cSelFill;
        ctx.fillRect(x, y, w, rowHeight);
      }

      const { value, isDelta, loaded } = getCellDisplay(r, c);
      const isNum = colMeta.dataType === "BIGINT" || colMeta.dataType === "DOUBLE";
      const availW = Math.max(0, w - CELL_PAD_X * 2);

      if (!loaded) {
        // 缓存加载中：不误画 NULL 徽章，避免滚轮滚动瞬间闪灰
      } else if (value === null) {
        if (showNullBadge && availW > 20) {
          ctx.fillStyle = cNull;
          ctx.font = FONT_NULL;
          ctx.textAlign = isNum ? "right" : "left";
          ctx.fillText("NULL", isNum ? x + w - CELL_PAD_X : x + CELL_PAD_X, y + rowHeight / 2);
        }
      } else if (availW > 4) {
        ctx.fillStyle = cText;
        ctx.font = isNum ? FONT_NUM : FONT_TEXT;
        ctx.textAlign = isNum ? "right" : "left";
        const display = truncateText(ctx, value, availW);
        ctx.fillText(display, isNum ? x + w - CELL_PAD_X : x + CELL_PAD_X, y + rowHeight / 2);
      }

      if (isDelta) {
        ctx.fillStyle = cDelta;
        ctx.beginPath();
        ctx.moveTo(x + w - 6, y);
        ctx.lineTo(x + w, y);
        ctx.lineTo(x + w, y + 6);
        ctx.closePath();
        ctx.fill();
      }
    }

    ctx.strokeStyle = cLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(rowHeaderWidth, y + rowHeight - 0.5);
    ctx.lineTo(tableRightX, y + rowHeight - 0.5);
    ctx.stroke();
  }

  // 数据区竖线改为极淡瑞士报表辅助线，凸显横向阅读节奏
  ctx.strokeStyle = cLineV;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let c = firstVisCol; c <= lastVisCol && c < sheet.columns.length; c++) {
    const rightX = rowHeaderWidth + colOffsets[c + 1] - scrollLeft - 0.5;
    ctx.moveTo(rightX, HEADER_HEIGHT);
    ctx.lineTo(rightX, tableBottomY);
  }
  ctx.stroke();

  if (tableRightX > rowHeaderWidth && tableRightX < size.width) {
    ctx.strokeStyle = cHeaderLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(tableRightX - 0.5, HEADER_HEIGHT);
    ctx.lineTo(tableRightX - 0.5, tableBottomY);
    ctx.stroke();
  }

  // 选区外边框与填充柄
  if (sheet.visibleRows > 0 && sheet.columns.length > 0) {
    const bx0 = rowHeaderWidth + (colOffsets[selC0] ?? 0) - scrollLeft;
    const bx1 = rowHeaderWidth + (colOffsets[selC1 + 1] ?? 0) - scrollLeft;
    const by0 = HEADER_HEIGHT + (selR0 - topRow) * rowHeight;
    const by1 = HEADER_HEIGHT + (selR1 - topRow + 1) * rowHeight;

    if (by1 > HEADER_HEIGHT && by0 < size.height && bx1 > rowHeaderWidth && bx0 < size.width) {
      ctx.strokeStyle = cSelBorder;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(
        bx0 + 0.75,
        by0 + 0.75,
        Math.max(0, bx1 - bx0 - 1.5),
        Math.max(0, by1 - by0 - 1.5)
      );

      if (selC0 === selC1) {
        const hx = bx1 - FILL_HANDLE_SIZE / 2 - 1.5;
        const hy = by1 - FILL_HANDLE_SIZE / 2 - 1.5;
        ctx.fillStyle = cSelBorder;
        fillRoundedRect(ctx, hx, hy, FILL_HANDLE_SIZE, FILL_HANDLE_SIZE, 1.5);
        ctx.strokeStyle = cBg;
        ctx.lineWidth = 1.25;
        strokeRoundedRect(ctx, hx - 0.5, hy - 0.5, FILL_HANDLE_SIZE + 1, FILL_HANDLE_SIZE + 1, 1.5);
      }
    }

    if (fillDragTargetRow !== null && fillDragTargetRow > selR1 && selC0 === selC1) {
      const fy0 = HEADER_HEIGHT + (selR1 + 1 - topRow) * rowHeight;
      const fy1 = HEADER_HEIGHT + (fillDragTargetRow - topRow + 1) * rowHeight;
      if (fy1 > fy0) {
        ctx.save();
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = cPrimary;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(bx0 + 0.75, fy0, Math.max(0, bx1 - bx0 - 1.5), fy1 - fy0);
        ctx.restore();
      }
    }
  }
  ctx.restore();

  // LAYER 2: 冻结左侧行号列
  ctx.fillStyle = cHeaderBg;
  ctx.fillRect(0, HEADER_HEIGHT, rowHeaderWidth, size.height - HEADER_HEIGHT);
  ctx.textBaseline = "middle";
  ctx.font = FONT_ROWNUM;
  ctx.textAlign = "right";

  for (let i = 0; i < drawRows; i++) {
    const r = topRow + i;
    const y = HEADER_HEIGHT + i * rowHeight;
    const rowSelected = r >= selR0 && r <= selR1;

    if (rowSelected) {
      ctx.fillStyle = cHeaderActive;
      ctx.fillRect(0, y, rowHeaderWidth - 1, rowHeight - 1);
      ctx.fillStyle = cPrimary;
      ctx.fillRect(0, y, 2, rowHeight - 1);
    } else if (hoverRow === r) {
      ctx.fillStyle = cHeaderHover;
      ctx.fillRect(0, y, rowHeaderWidth - 1, rowHeight - 1);
    }

    ctx.fillStyle = rowSelected ? cPrimary : cMuted;
    ctx.fillText(String(r + 1), rowHeaderWidth - 8, y + rowHeight / 2);

    ctx.strokeStyle = cLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, y + rowHeight - 0.5);
    ctx.lineTo(rowHeaderWidth, y + rowHeight - 0.5);
    ctx.stroke();
  }

  ctx.strokeStyle = cHeaderLine;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(rowHeaderWidth - 0.5, 0);
  ctx.lineTo(rowHeaderWidth - 0.5, size.height);
  ctx.stroke();

  // LAYER 3: 冻结顶部列表头
  ctx.save();
  ctx.beginPath();
  ctx.rect(rowHeaderWidth, 0, size.width - rowHeaderWidth, HEADER_HEIGHT);
  ctx.clip();

  ctx.fillStyle = cHeaderBg;
  ctx.fillRect(rowHeaderWidth, 0, size.width - rowHeaderWidth, HEADER_HEIGHT);
  ctx.textBaseline = "middle";

  for (let c = firstVisCol; c <= lastVisCol && c < sheet.columns.length; c++) {
    const colMeta = sheet.columns[c];
    const x = rowHeaderWidth + colOffsets[c] - scrollLeft;
    const w = colMeta.width;
    const colSelected = c >= selC0 && c <= selC1;
    const isHovered = hoverHeaderCol === c;

    if (colSelected) {
      ctx.fillStyle = cHeaderActive;
      ctx.fillRect(x, 0, w, HEADER_HEIGHT - 1);
      ctx.fillStyle = cPrimary;
      ctx.fillRect(x, 0, w, 2);
    } else if (isHovered) {
      ctx.fillStyle = cHeaderHover;
      ctx.fillRect(x, 0, w, HEADER_HEIGHT - 1);
    }

    if (draggingColIdx !== null && dropColIdx === c) {
      ctx.fillStyle = cPrimary;
      ctx.fillRect(x, 0, 3, HEADER_HEIGHT);
    }

    const sortSpec = sheet.sortSpecs.find((s) => s.colId === colMeta.colId);
    const hasFilter = sheet.filterSpecs.some((f) => f.colId === colMeta.colId);

    const badge = typeBadge(colMeta.dataType);
    const showCaret = isHovered || hasFilter || Boolean(sortSpec);
    const badgeStyle = getBadgeStyle(colMeta.dataType, palette);

    ctx.font = FONT_BADGE;
    const badgeTextW = ctx.measureText(badge).width;
    const pillPadX = 5;
    const pillW = Math.ceil(badgeTextW + pillPadX * 2);
    const pillH = 18;
    const caretW = showCaret ? 13 : 0;
    const rightMargin = 6;
    const pillX = x + w - rightMargin - caretW - pillW;
    const pillY = Math.round((HEADER_HEIGHT - pillH) / 2);

    if (w >= pillW + caretW + 28) {
      ctx.fillStyle = hasFilter || sortSpec ? cHeaderActive : badgeStyle.bg;
      fillRoundedRect(ctx, pillX, pillY, pillW, pillH, 3);

      ctx.fillStyle = hasFilter || sortSpec ? cPrimary : badgeStyle.fg;
      ctx.textAlign = "center";
      ctx.fillText(badge, pillX + pillW / 2, HEADER_HEIGHT / 2 + 0.5);

      if (showCaret) {
        ctx.fillStyle = hasFilter || sortSpec ? cPrimary : cMuted;
        ctx.textAlign = "right";
        ctx.fillText("▾", x + w - rightMargin, HEADER_HEIGHT / 2 + 0.5);
      }
    }

    const reservedRight = w >= pillW + caretW + 28 ? pillW + caretW + rightMargin + 6 : 8;
    const sortArrow = sortSpec ? (sortSpec.direction === "ASC" ? " ↑" : " ↓") : "";
    const titleMaxW = Math.max(0, w - CELL_PAD_X - reservedRight);
    ctx.fillStyle = colSelected ? cPrimary : cText;
    ctx.font = FONT_HEADER;
    ctx.textAlign = "left";
    const displayName = truncateText(ctx, `${colMeta.name}${sortArrow}`, titleMaxW);
    ctx.fillText(displayName, x + CELL_PAD_X, HEADER_HEIGHT / 2);

    ctx.strokeStyle = cHeaderLine;
    ctx.beginPath();
    ctx.moveTo(x + w - 0.5, 0);
    ctx.lineTo(x + w - 0.5, HEADER_HEIGHT);
    ctx.stroke();
  }

  const addBtnX = rowHeaderWidth + totalColsWidth - scrollLeft;
  if (addBtnX < size.width) {
    if (hoverAddCol) {
      ctx.fillStyle = cHeaderHover;
      ctx.fillRect(addBtnX, 0, ADD_COL_WIDTH, HEADER_HEIGHT - 1);
    }
    ctx.fillStyle = hoverAddCol ? cPrimary : cMuted;
    ctx.font = '600 15px "Inter Variable", "Inter", sans-serif';
    ctx.textAlign = "center";
    ctx.fillText("+", addBtnX + ADD_COL_WIDTH / 2, HEADER_HEIGHT / 2 + 0.5);

    ctx.strokeStyle = cHeaderLine;
    ctx.beginPath();
    ctx.moveTo(addBtnX + ADD_COL_WIDTH - 0.5, 0);
    ctx.lineTo(addBtnX + ADD_COL_WIDTH - 0.5, HEADER_HEIGHT);
    ctx.stroke();
  }
  ctx.restore();

  // LAYER 4: 左上角冻结交汇块 (#) 与瑞士印刷墨色表头底线
  ctx.fillStyle = cHeaderBg;
  ctx.fillRect(0, 0, rowHeaderWidth - 1, HEADER_HEIGHT - 1);
  ctx.fillStyle = cMuted;
  ctx.font = FONT_ROWNUM;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("#", rowHeaderWidth / 2, HEADER_HEIGHT / 2);

  ctx.strokeStyle = cHeaderRule;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, HEADER_HEIGHT - 0.75);
  ctx.lineTo(size.width, HEADER_HEIGHT - 0.75);
  ctx.stroke();
}
