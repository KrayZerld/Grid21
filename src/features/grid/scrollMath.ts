/**
 * 纯数学虚拟滚动条映射工具：
 * 彻底规避 Chromium 3355 万像素 DOM 高度上限，支持 0 ~ 5,000,000+ 行 O(1) 无漂移定位。
 */

export function maxScrollableRow(totalRows: number, visibleRowCapacity: number): number {
  if (totalRows <= visibleRowCapacity) return 0;
  return Math.max(0, totalRows - visibleRowCapacity);
}

export function ratioToTopRow(
  ratio: number,
  totalRows: number,
  visibleRowCapacity: number
): number {
  const clamped = Math.min(1, Math.max(0, ratio));
  const maxRow = maxScrollableRow(totalRows, visibleRowCapacity);
  if (maxRow === 0) return 0;
  return Math.round(clamped * maxRow);
}

export function topRowToRatio(
  topRow: number,
  totalRows: number,
  visibleRowCapacity: number
): number {
  const maxRow = maxScrollableRow(totalRows, visibleRowCapacity);
  if (maxRow === 0) return 0;
  return Math.min(1, Math.max(0, topRow / maxRow));
}

export function computeThumbMetrics(
  trackPx: number,
  totalRows: number,
  visibleRowCapacity: number,
  topRow: number,
  minThumbPx = 32
): { thumbSize: number; thumbTop: number; scrollable: boolean } {
  if (totalRows <= visibleRowCapacity || trackPx <= 0) {
    return { thumbSize: trackPx, thumbTop: 0, scrollable: false };
  }
  const rawSize = (visibleRowCapacity / totalRows) * trackPx;
  const thumbSize = Math.min(trackPx, Math.max(minThumbPx, Math.round(rawSize)));
  const travel = Math.max(0, trackPx - thumbSize);
  const ratio = topRowToRatio(topRow, totalRows, visibleRowCapacity);
  return {
    thumbSize,
    thumbTop: Math.round(ratio * travel),
    scrollable: true,
  };
}

/**
 * 构建列宽前缀和数组并支持 O(log C) 坐标命中
 */
export function buildColOffsets(widths: number[]): number[] {
  const offsets = new Array<number>(widths.length + 1);
  offsets[0] = 0;
  for (let i = 0; i < widths.length; i++) {
    offsets[i + 1] = offsets[i] + widths[i];
  }
  return offsets;
}

export function findColAtX(offsets: number[], x: number): number {
  const colCount = offsets.length - 1;
  if (colCount <= 0 || x < 0 || x >= offsets[colCount]) return -1;
  let lo = 0;
  let hi = colCount - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (x < offsets[mid]) {
      hi = mid - 1;
    } else if (x >= offsets[mid + 1]) {
      lo = mid + 1;
    } else {
      return mid;
    }
  }
  return -1;
}

export function computeRowHeaderWidth(totalRows: number): number {
  const digits = Math.max(3, String(Math.max(1, totalRows)).length);
  return Math.max(48, digits * 8 + 20);
}
