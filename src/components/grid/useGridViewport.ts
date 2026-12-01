import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type SheetMeta, type ViewportResponse } from "../../types/grid";
import {
  buildColOffsets,
  computeRowHeaderWidth,
  findColAtX,
  maxScrollableRow,
} from "../../utils/scrollMath";
import { HEADER_HEIGHT } from "./gridRenderer";

const BUFFER_ROWS = 40;
const BUFFER_COLS = 6;

export function useGridViewport(
  sheet: SheetMeta,
  containerRef: React.RefObject<HTMLDivElement | null>
) {
  const {
    selection,
    setActiveCellValue,
    setSelectionStats,
    rowHeight,
    gridVersion,
    pushToast,
    scrollRequest,
  } = useWorkspaceStore();

  const [size, setSize] = useState({ width: 900, height: 500 });
  const [topRow, setTopRow] = useState(0);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [viewport, setViewport] = useState<ViewportResponse | null>(null);

  const requestSeqRef = useRef(0);
  const statsSeqRef = useRef(0);
  const fetchTimerRef = useRef<number | null>(null);
  const statsTimerRef = useRef<number | null>(null);

  const rowHeaderWidth = useMemo(
    () => computeRowHeaderWidth(sheet.visibleRows),
    [sheet.visibleRows]
  );

  const colOffsets = useMemo(
    () => buildColOffsets(sheet.columns.map((c) => c.width)),
    [sheet.columns]
  );
  const totalColsWidth = colOffsets[colOffsets.length - 1] ?? 0;

  const dataViewportWidth = Math.max(100, size.width - rowHeaderWidth);
  const bodyHeight = Math.max(100, size.height - HEADER_HEIGHT);
  const visibleRowCapacity = Math.max(1, Math.floor(bodyHeight / rowHeight));
  const maxTopRow = maxScrollableRow(sheet.visibleRows, visibleRowCapacity);
  const maxScrollLeft = Math.max(0, totalColsWidth - dataViewportWidth);

  const { firstVisCol, lastVisCol } = useMemo(() => {
    const first = Math.max(0, findColAtX(colOffsets, scrollLeft));
    let last = first;
    while (
      last + 1 < sheet.columns.length &&
      colOffsets[last + 1] - scrollLeft < dataViewportWidth
    ) {
      last++;
    }
    return { firstVisCol: first, lastVisCol: last };
  }, [colOffsets, scrollLeft, sheet.columns.length, dataViewportWidth]);

  // 监听容器尺寸变化
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const syncSize = (wRaw: number, hRaw: number) => {
      const w = Math.max(200, Math.floor(wRaw));
      const h = Math.max(150, Math.floor(hRaw));
      setSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
    };
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      syncSize(rect.width, rect.height);
    }
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        syncSize(entry.contentRect.width, entry.contentRect.height);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [containerRef]);

  // 响应外部滚动定位请求（查找匹配跳转）
  useEffect(() => {
    if (!scrollRequest) return;
    const targetTop = Math.max(
      0,
      Math.min(maxTopRow, scrollRequest.row - Math.floor(visibleRowCapacity / 3))
    );
    setTopRow(targetTop);
    const targetX = colOffsets[scrollRequest.col] ?? 0;
    const colW = sheet.columns[scrollRequest.col]?.width ?? 140;
    if (targetX < scrollLeft || targetX + colW > scrollLeft + dataViewportWidth) {
      setScrollLeft(Math.max(0, Math.min(maxScrollLeft, targetX - 40)));
    }
  }, [scrollRequest]);

  // 行+列双维度虚拟切片拉取（避免宽表每次滚动拉取全部列）
  const fetchViewport = useCallback(
    (rowStart: number, visColStart: number, visColEnd: number, force = false) => {
      if (sheet.visibleRows === 0 || sheet.columns.length === 0) {
        setViewport(null);
        return;
      }

      const cachedCols = viewport?.cells[0]?.length ?? 0;
      const rowCovered =
        viewport &&
        viewport.sheetId === sheet.sheetId &&
        rowStart >= viewport.startRow &&
        rowStart + visibleRowCapacity <= viewport.startRow + viewport.cells.length;
      const colCovered =
        viewport &&
        viewport.sheetId === sheet.sheetId &&
        cachedCols > 0 &&
        visColStart >= viewport.startCol &&
        visColEnd < viewport.startCol + cachedCols;

      if (!force && rowCovered && colCovered) {
        return;
      }

      const fetchStartRow = Math.max(0, rowStart - BUFFER_ROWS);
      const fetchRowCount = visibleRowCapacity + BUFFER_ROWS * 2;
      const fetchStartCol = Math.max(0, visColStart - BUFFER_COLS);
      const fetchEndCol = Math.min(sheet.columns.length - 1, visColEnd + BUFFER_COLS);
      const fetchColCount = Math.max(1, fetchEndCol - fetchStartCol + 1);
      const seq = ++requestSeqRef.current;

      api
        .getViewport(sheet.sheetId, fetchStartRow, fetchRowCount, fetchStartCol, fetchColCount)
        .then((res) => {
          if (seq === requestSeqRef.current) {
            setViewport(res);
          }
        })
        .catch((e) => {
          if (seq === requestSeqRef.current) {
            pushToast("error", formatError(e).message);
          }
        });
    },
    [sheet.sheetId, sheet.visibleRows, sheet.columns.length, visibleRowCapacity, viewport, pushToast]
  );

  useEffect(() => {
    fetchViewport(topRow, firstVisCol, lastVisCol, true);
  }, [sheet.sheetId, gridVersion, sheet.visibleRows, sheet.columns.length]);

  useEffect(() => {
    if (fetchTimerRef.current) window.cancelAnimationFrame(fetchTimerRef.current);
    fetchTimerRef.current = window.requestAnimationFrame(() => {
      fetchViewport(topRow, firstVisCol, lastVisCol, false);
    });
    return () => {
      if (fetchTimerRef.current) window.cancelAnimationFrame(fetchTimerRef.current);
    };
  }, [topRow, firstVisCol, lastVisCol, fetchViewport]);

  const getCellDisplay = useCallback(
    (row: number, col: number): { value: string | null; isDelta: boolean } => {
      if (!viewport || viewport.sheetId !== sheet.sheetId) {
        return { value: null, isDelta: false };
      }
      const localRow = row - viewport.startRow;
      const localCol = col - viewport.startCol;
      if (localRow < 0 || localRow >= viewport.cells.length || localCol < 0) {
        return { value: null, isDelta: false };
      }
      const rowData = viewport.cells[localRow];
      const deltaRow = viewport.deltaFlags[localRow];
      if (!rowData || localCol >= rowData.length) {
        return { value: null, isDelta: false };
      }
      return {
        value: rowData[localCol] ?? null,
        isDelta: deltaRow?.[localCol] ?? false,
      };
    },
    [viewport, sheet.sheetId]
  );

  useEffect(() => {
    const { value } = getCellDisplay(selection.focusRow, selection.focusCol);
    setActiveCellValue(value ?? "", value === null);
  }, [selection.focusRow, selection.focusCol, getCellDisplay, setActiveCellValue]);

  // 选区统计（带 statsSeqRef 防竞态，避免慢请求覆盖新选区）
  useEffect(() => {
    if (statsTimerRef.current) window.clearTimeout(statsTimerRef.current);
    if (sheet.visibleRows === 0 || sheet.columns.length === 0) {
      setSelectionStats(null);
      return;
    }
    const seq = ++statsSeqRef.current;
    statsTimerRef.current = window.setTimeout(() => {
      api
        .getSelectionStats(
          sheet.sheetId,
          selection.anchorRow,
          selection.focusRow,
          selection.anchorCol,
          selection.focusCol
        )
        .then((stats) => {
          if (seq === statsSeqRef.current) {
            setSelectionStats(stats);
          }
        })
        .catch(() => {
          // 状态栏汇总非关键路径，失败静默保留上次值
        });
    }, 120);
    return () => {
      if (statsTimerRef.current) window.clearTimeout(statsTimerRef.current);
    };
  }, [
    sheet.sheetId,
    sheet.visibleRows,
    sheet.columns.length,
    selection,
    gridVersion,
    setSelectionStats,
  ]);

  return {
    size,
    topRow,
    setTopRow,
    scrollLeft,
    setScrollLeft,
    viewport,
    rowHeaderWidth,
    colOffsets,
    totalColsWidth,
    dataViewportWidth,
    visibleRowCapacity,
    maxTopRow,
    maxScrollLeft,
    getCellDisplay,
  };
}
