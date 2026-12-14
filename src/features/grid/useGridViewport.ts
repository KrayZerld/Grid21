import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type SheetMeta, type ViewportResponse } from "../../types/grid";
import {
  buildColOffsets,
  computeRowHeaderWidth,
  findColAtX,
  maxScrollableRow,
} from "./scrollMath";
import { HEADER_HEIGHT } from "./gridRenderer";

const BUFFER_ROWS = 120;
const PREFETCH_MARGIN_ROWS = 50;
const BUFFER_COLS = 6;
const MAX_CACHED_ROWS = 2400;

interface CachedRow {
  cells: (string | null)[];
  deltas: boolean[];
}

interface RowCacheState {
  revision: number | null;
  sheetId: string;
  key: string;
  startCol: number;
  colCount: number;
  rows: Map<number, CachedRow>;
}

interface FetchTarget {
  rowStart: number;
  visColStart: number;
  visColEnd: number;
}

export interface CellDisplay {
  value: string | null;
  isDelta: boolean;
  loaded: boolean;
}

export function useGridViewport(
  sheet: SheetMeta,
  containerRef: React.RefObject<HTMLDivElement | null>
) {
  const selection = useWorkspaceStore((s) => s.selection);
  const setActiveCellValue = useWorkspaceStore((s) => s.setActiveCellValue);
  const setSelectionStats = useWorkspaceStore((s) => s.setSelectionStats);
  const rowHeight = useWorkspaceStore((s) => s.rowHeight);
  const gridVersion = useWorkspaceStore((s) => s.gridVersion);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const scrollRequest = useWorkspaceStore((s) => s.scrollRequest);

  const [size, setSize] = useState({ width: 900, height: 500 });
  const [topRow, setTopRow] = useState(0);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [viewport, setViewport] = useState<ViewportResponse | null>(null);
  const [cacheRevision, setCacheRevision] = useState(0);

  const cacheRef = useRef<RowCacheState>({
    sheetId: "",
    revision: null,
    key: "",
    startCol: 0,
    colCount: 0,
    rows: new Map(),
  });
  const epochRef = useRef(0);
  const inFlightRef = useRef<{
    startRow: number;
    endRow: number;
    startCol: number;
    endCol: number;
  } | null>(null);
  const pendingTargetRef = useRef<FetchTarget | null>(null);
  const topRowRef = useRef(0);
  topRowRef.current = topRow;
  const scrollLeftRef = useRef(0);
  scrollLeftRef.current = scrollLeft;

  const statsSeqRef = useRef(0);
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

  const layoutSnapshotRef = useRef({
    maxTopRow,
    visibleRowCapacity,
    colOffsets,
    columns: sheet.columns,
    scrollLeft,
    dataViewportWidth,
    maxScrollLeft,
    firstVisCol,
    lastVisCol,
  });
  layoutSnapshotRef.current = {
    maxTopRow,
    visibleRowCapacity,
    colOffsets,
    columns: sheet.columns,
    scrollLeft,
    dataViewportWidth,
    maxScrollLeft,
    firstVisCol,
    lastVisCol,
  };

  const dataKey = `${sheet.sheetId}:${gridVersion}:${sheet.visibleRows}:${sheet.columns.length}`;

  const isRangeCached = useCallback(
    (startRow: number, endRow: number, visColStart: number, visColEnd: number): boolean => {
      const cache = cacheRef.current;
      if (cache.key !== dataKey || cache.colCount <= 0) return false;
      if (visColStart < cache.startCol || visColEnd >= cache.startCol + cache.colCount) {
        return false;
      }
      const clampedStart = Math.max(0, startRow);
      const clampedEnd = Math.min(sheet.visibleRows - 1, endRow);
      for (let r = clampedStart; r <= clampedEnd; r++) {
        if (!cache.rows.has(r)) return false;
      }
      return true;
    },
    [dataKey, sheet.visibleRows]
  );

  const pruneCache = useCallback((anchorRow: number) => {
    const rows = cacheRef.current.rows;
    if (rows.size <= MAX_CACHED_ROWS) return;
    const keys = Array.from(rows.keys());
    keys.sort((a, b) => Math.abs(b - anchorRow) - Math.abs(a - anchorRow));
    const dropCount = rows.size - MAX_CACHED_ROWS;
    for (let i = 0; i < dropCount; i++) {
      rows.delete(keys[i]);
    }
  }, []);

  // 行+列双维度预取缓存：同版本响应始终合并进缓存，避免连续滚轮时丢包造成屏闪
  const triggerFetch = useCallback(
    (rowStart: number, visColStart: number, visColEnd: number, force = false) => {
      if (sheet.visibleRows === 0 || sheet.columns.length === 0) {
        cacheRef.current = {
          sheetId: sheet.sheetId,
          revision: null,
          key: dataKey,
          startCol: 0,
          colCount: 0,
          rows: new Map(),
        };
        inFlightRef.current = null;
        pendingTargetRef.current = null;
        setViewport(null);
        setCacheRevision((v) => v + 1);
        return;
      }

      const prefetchStart = Math.max(0, rowStart - PREFETCH_MARGIN_ROWS);
      const prefetchEnd = Math.min(
        sheet.visibleRows - 1,
        rowStart + visibleRowCapacity + PREFETCH_MARGIN_ROWS
      );

      if (!force && isRangeCached(prefetchStart, prefetchEnd, visColStart, visColEnd)) {
        return;
      }

      // 若已有在途请求覆盖当前可视区，记录待补取目标等待其完成即可，避免重复风暴
      const inFlight = inFlightRef.current;
      if (!force && inFlight) {
        const coversPrefetch =
          inFlight.startRow <= prefetchStart &&
          inFlight.endRow >= prefetchEnd &&
          inFlight.startCol <= visColStart &&
          inFlight.endCol >= visColEnd;
        if (!coversPrefetch) {
          pendingTargetRef.current = { rowStart, visColStart, visColEnd };
        }
        return;
      }

      const fetchStartRow = Math.max(0, rowStart - BUFFER_ROWS);
      const fetchRowCount = visibleRowCapacity + BUFFER_ROWS * 2;
      const fetchEndRow = Math.min(sheet.visibleRows - 1, fetchStartRow + fetchRowCount - 1);
      const fetchStartCol = Math.max(0, visColStart - BUFFER_COLS);
      const fetchEndCol = Math.min(sheet.columns.length - 1, visColEnd + BUFFER_COLS);
      const fetchColCount = Math.max(1, fetchEndCol - fetchStartCol + 1);

      const epoch = epochRef.current;
      const expectedKey = dataKey;
      inFlightRef.current = {
        startRow: fetchStartRow,
        endRow: fetchEndRow,
        startCol: fetchStartCol,
        endCol: fetchEndCol,
      };
      pendingTargetRef.current = null;

      api
        .getViewport(sheet.sheetId, fetchStartRow, fetchRowCount, fetchStartCol, fetchColCount)
        .then((res) => {
          if (epoch !== epochRef.current) return;
          inFlightRef.current = null;

          const resColCount = res.cells[0]?.length ?? fetchColCount;
          const cache = cacheRef.current;
          const sameColWindow =
            cache.key === expectedKey &&
            cache.revision === res.revision &&
            cache.startCol === res.startCol &&
            cache.colCount === resColCount;

          if (!sameColWindow) {
            cache.sheetId = res.sheetId;
            cache.key = expectedKey;
            cache.revision = res.revision;
            cache.startCol = res.startCol;
            cache.colCount = resColCount;
            cache.rows = new Map();
          }

          for (let i = 0; i < res.cells.length; i++) {
            cache.rows.set(res.startRow + i, {
              cells: res.cells[i],
              deltas: res.deltaFlags[i] ?? [],
            });
          }
          pruneCache(topRowRef.current);
          setViewport(res);
          setCacheRevision((v) => v + 1);

          const nextTarget = pendingTargetRef.current;
          pendingTargetRef.current = null;
          if (nextTarget) {
            triggerFetch(nextTarget.rowStart, nextTarget.visColStart, nextTarget.visColEnd, false);
          }
        })
        .catch((e) => {
          if (epoch !== epochRef.current) return;
          inFlightRef.current = null;
          pendingTargetRef.current = null;
          pushToast("error", formatError(e).message);
        });
    },
    [
      sheet.sheetId,
      sheet.visibleRows,
      sheet.columns.length,
      visibleRowCapacity,
      dataKey,
      isRangeCached,
      pruneCache,
      pushToast,
    ]
  );

  const triggerFetchRef = useRef(triggerFetch);
  triggerFetchRef.current = triggerFetch;

  // 切换 Sheet 时立即清空旧表缓存并复位滚动原点；同表数据更新时保留旧帧直至新响应到达，避免闪白
  useEffect(() => {
    epochRef.current += 1;
    inFlightRef.current = null;
    pendingTargetRef.current = null;
    const switchedSheet = cacheRef.current.sheetId !== sheet.sheetId;
    if (switchedSheet) {
      cacheRef.current = {
        sheetId: sheet.sheetId,
        revision: null,
        key: "",
        startCol: 0,
        colCount: 0,
        rows: new Map(),
      };
      topRowRef.current = 0;
      scrollLeftRef.current = 0;
      setTopRow(0);
      setScrollLeft(0);
    }
    const snap = layoutSnapshotRef.current;
    const startRow = switchedSheet ? 0 : topRowRef.current;
    const startCol = switchedSheet ? 0 : snap.firstVisCol;
    triggerFetchRef.current(startRow, startCol, snap.lastVisCol, true);
  }, [dataKey, sheet.sheetId]);

  // 响应外部滚动定位请求（位于切表复位之后，避免跨表点击列定位时被切表归零覆盖）
  useEffect(() => {
    if (!scrollRequest) return;
    const snap = layoutSnapshotRef.current;
    const targetTop = Math.max(
      0,
      Math.min(snap.maxTopRow, scrollRequest.row - Math.floor(snap.visibleRowCapacity / 3))
    );
    topRowRef.current = targetTop;
    setTopRow(targetTop);
    const targetX = snap.colOffsets[scrollRequest.col] ?? 0;
    const colW = snap.columns[scrollRequest.col]?.width ?? 140;
    const curScrollLeft = scrollLeftRef.current;
    if (targetX < curScrollLeft || targetX + colW > curScrollLeft + snap.dataViewportWidth) {
      const nextLeft = Math.max(0, Math.min(snap.maxScrollLeft, targetX - 40));
      scrollLeftRef.current = nextLeft;
      setScrollLeft(nextLeft);
    }
  }, [scrollRequest]);

  // 滚动时立即检查预取边界，不再使用会饿死请求的 cancelAnimationFrame 防抖
  useEffect(() => {
    triggerFetch(topRow, firstVisCol, lastVisCol, false);
  }, [topRow, firstVisCol, lastVisCol, triggerFetch]);

  const getCellDisplay = useCallback(
    (row: number, col: number): CellDisplay => {
      const cache = cacheRef.current;
      if (cache.sheetId !== sheet.sheetId || cache.colCount <= 0) {
        return { value: null, isDelta: false, loaded: false };
      }
      const localCol = col - cache.startCol;
      if (localCol < 0 || localCol >= cache.colCount) {
        return { value: null, isDelta: false, loaded: false };
      }
      const rowEntry = cache.rows.get(row);
      if (!rowEntry || localCol >= rowEntry.cells.length) {
        return { value: null, isDelta: false, loaded: false };
      }
      return {
        value: rowEntry.cells[localCol] ?? null,
        isDelta: rowEntry.deltas[localCol] ?? false,
        loaded: true,
      };
    },
    // cacheRevision 确保每次缓存合并后重算回调引用，驱动 Canvas 重绘
    [sheet.sheetId, dataKey, cacheRevision]
  );

  // 同表刷新时允许显示旧帧，但编辑只能使用当前版本的缓存。
  const getEditableCell = useCallback(
    (row: number, col: number) => cacheRef.current.key === dataKey
      ? { ...getCellDisplay(row, col), revision: cacheRef.current.revision }
      : { loaded: false, value: null, revision: null },
    [dataKey, getCellDisplay]
  );

  useLayoutEffect(() => {
    const { value, loaded, revision } = getEditableCell(selection.focusRow, selection.focusCol);
    setActiveCellValue(value ?? "", loaded && value === null, loaded ? revision : null, revision);
  }, [selection.focusRow, selection.focusCol, getEditableCell, setActiveCellValue]);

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
      statsSeqRef.current += 1;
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
    topRowRef,
    setTopRow,
    scrollLeft,
    scrollLeftRef,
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
    getEditableCell,
  };
}
