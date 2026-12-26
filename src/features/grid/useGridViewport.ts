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
  frameKey: string;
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

export function viewportFrameKey(sheet: SheetMeta) {
  return JSON.stringify([sheet.sheetId, ...sheet.columns.map((column) => column.colId)]);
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
  const setCommittedViewportSheetId = useWorkspaceStore((s) => s.setCommittedViewportSheetId);
  const frameKey = useMemo(() => viewportFrameKey(sheet), [sheet.sheetId, sheet.columns]);
  const [frame, setFrame] = useState<{ key: string; failed: boolean } | null>(null);
  const [topRow, setTopRow] = useState(0);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [viewport, setViewport] = useState<ViewportResponse | null>(null);
  const [cacheRevision, setCacheRevision] = useState(0);

  // 原子切帧：切表首屏未就绪前继续完整展示旧表画面，避免新表头 + 空白格闪白
  const lastRequestedFrameRef = useRef<string | null>(null);
  const snapshotRef = useRef({ sheet, selection });
  const isSwitchingSheet = frame?.key !== frameKey ||
    lastRequestedFrameRef.current !== frameKey;
  const displaySheet = isSwitchingSheet ? snapshotRef.current.sheet : sheet;
  const displaySelection = isSwitchingSheet ? snapshotRef.current.selection : selection;

  useLayoutEffect(() => {
    if (!isSwitchingSheet) snapshotRef.current = { sheet, selection };
  }, [isSwitchingSheet, sheet, selection]);

  // React 提交滚动位置与数据后，才向快捷键和命令面板开放操作。
  useLayoutEffect(() => {
    setCommittedViewportSheetId(isSwitchingSheet || frame?.failed ? null : sheet.sheetId);
  }, [isSwitchingSheet, frame?.failed, sheet.sheetId, setCommittedViewportSheetId]);

  const cacheRef = useRef<RowCacheState>({
    frameKey: "",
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
  const appliedScrollReqRef = useRef<typeof scrollRequest>(null);

  useLayoutEffect(() => () => {
    epochRef.current++;
    inFlightRef.current = null;
    pendingTargetRef.current = null;
    lastRequestedFrameRef.current = null;
    setCommittedViewportSheetId(null);
  }, [setCommittedViewportSheetId]);

  const statsSeqRef = useRef(0);
  const statsTimerRef = useRef<number | null>(null);

  const rowHeaderWidth = useMemo(
    () => computeRowHeaderWidth(displaySheet.visibleRows),
    [displaySheet.visibleRows]
  );

  const colOffsets = useMemo(
    () => buildColOffsets(displaySheet.columns.map((c) => c.width)),
    [displaySheet.columns]
  );
  const totalColsWidth = colOffsets[colOffsets.length - 1] ?? 0;

  const dataViewportWidth = Math.max(100, size.width - rowHeaderWidth);
  const bodyHeight = Math.max(100, size.height - HEADER_HEIGHT);
  const visibleRowCapacity = Math.max(1, Math.floor(bodyHeight / rowHeight));
  const maxTopRow = maxScrollableRow(displaySheet.visibleRows, visibleRowCapacity);
  const maxScrollLeft = Math.max(0, totalColsWidth - dataViewportWidth);

  const { firstVisCol, lastVisCol } = useMemo(() => {
    const first = Math.max(0, findColAtX(colOffsets, scrollLeft));
    let last = first;
    while (
      last + 1 < displaySheet.columns.length &&
      colOffsets[last + 1] - scrollLeft < dataViewportWidth
    ) {
      last++;
    }
    return { firstVisCol: first, lastVisCol: last };
  }, [colOffsets, scrollLeft, displaySheet.columns.length, dataViewportWidth]);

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
    sizeWidth: size.width,
    maxTopRow,
    visibleRowCapacity,
    colOffsets,
    columns: displaySheet.columns,
    scrollLeft,
    dataViewportWidth,
    maxScrollLeft,
    firstVisCol,
    lastVisCol,
  });
  layoutSnapshotRef.current = {
    sizeWidth: size.width,
    maxTopRow,
    visibleRowCapacity,
    colOffsets,
    columns: displaySheet.columns,
    scrollLeft,
    dataViewportWidth,
    maxScrollLeft,
    firstVisCol,
    lastVisCol,
  };

  const sheetRef = useRef(sheet);
  sheetRef.current = sheet;
  const lastRequestedKeyRef = useRef<string | null>(null);

  const dataKey = `${frameKey}:${gridVersion}:${sheet.visibleRows}:${sheet.columns.length}`;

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

  // 行+列双维度预取缓存：同版本响应始终合并进缓存；切表时待新表首屏到达后原子切换展示帧
  const triggerFetch = useCallback(
    (
      rowStart: number,
      visColStart: number,
      visColEnd: number,
      force = false,
      atomicSwitchTarget?: { topRow: number; scrollLeft: number; request: typeof scrollRequest }
    ) => {
      const commitFrame = () => {
        if (atomicSwitchTarget?.request) appliedScrollReqRef.current = atomicSwitchTarget.request;
        setFrame((prev) => prev?.key === frameKey && !prev.failed
          ? prev
          : { key: frameKey, failed: false });
      };
      if (sheet.visibleRows === 0 || sheet.columns.length === 0) {
        cacheRef.current = {
          frameKey,
          revision: null,
          key: dataKey,
          startCol: 0,
          colCount: 0,
          rows: new Map(),
        };
        inFlightRef.current = null;
        pendingTargetRef.current = null;
        if (atomicSwitchTarget) {
          topRowRef.current = 0;
          scrollLeftRef.current = 0;
          setTopRow(0);
          setScrollLeft(0);
        }
        commitFrame();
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
            cache.frameKey = frameKey;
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

          if (atomicSwitchTarget) {
            topRowRef.current = atomicSwitchTarget.topRow;
            scrollLeftRef.current = atomicSwitchTarget.scrollLeft;
            pruneCache(atomicSwitchTarget.topRow);
            setTopRow(atomicSwitchTarget.topRow);
            setScrollLeft(atomicSwitchTarget.scrollLeft);
          } else {
            pruneCache(topRowRef.current);
          }

          commitFrame();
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
          if (atomicSwitchTarget) {
            cacheRef.current = {
              frameKey,
              revision: null,
              key: "",
              startCol: 0,
              colCount: 0,
              rows: new Map(),
            };
            topRowRef.current = atomicSwitchTarget.topRow;
            scrollLeftRef.current = atomicSwitchTarget.scrollLeft;
            setTopRow(atomicSwitchTarget.topRow);
            setScrollLeft(atomicSwitchTarget.scrollLeft);
            setFrame({ key: frameKey, failed: true });
            setViewport(null);
            setCacheRevision((v) => v + 1);
          }
          const message = formatError(e).message;
          pushToast("error", atomicSwitchTarget ? "首屏加载失败，请滚动或重新切换表重试。" + message : message);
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

  // 切换 Sheet 时保留旧帧直到新表首屏就绪后再原子提交；同表数据更新时同样保留旧帧直至新响应到达
  useLayoutEffect(() => {
    // 首屏在途时追加的定位也要重发原子请求；同表定位交给下方滚动逻辑。
    if (lastRequestedKeyRef.current === dataKey && !isSwitchingSheet && !frame?.failed) return;
    lastRequestedKeyRef.current = dataKey;
    epochRef.current += 1;
    inFlightRef.current = null;
    pendingTargetRef.current = null;

    const snap = layoutSnapshotRef.current;
    const targetSheet = sheetRef.current;
    const switchedSheet = isSwitchingSheet || frame?.failed;
    lastRequestedFrameRef.current = frameKey;

    if (switchedSheet) {
      setFrame(null);
      const nextRowHeaderWidth = computeRowHeaderWidth(targetSheet.visibleRows);
      const nextColOffsets = buildColOffsets(targetSheet.columns.map((c) => c.width));
      const nextTotalColsWidth = nextColOffsets[nextColOffsets.length - 1] ?? 0;
      const nextDataViewportWidth = Math.max(100, snap.sizeWidth - nextRowHeaderWidth);
      const nextMaxTopRow = maxScrollableRow(targetSheet.visibleRows, snap.visibleRowCapacity);
      const nextMaxScrollLeft = Math.max(0, nextTotalColsWidth - nextDataViewportWidth);

      const sameSheet = snapshotRef.current.sheet.sheetId === targetSheet.sheetId;
      let targetTopRow = sameSheet ? Math.min(topRowRef.current, nextMaxTopRow) : 0;
      let targetScrollLeft = sameSheet ? Math.min(scrollLeftRef.current, nextMaxScrollLeft) : 0;

      // 若切表伴随跨表列定位请求，直接在新表首屏对齐目标行/列
      const pendingReq = scrollRequest === appliedScrollReqRef.current ? null : scrollRequest;
      if (pendingReq) {
        targetTopRow = Math.max(
          0,
          Math.min(nextMaxTopRow, pendingReq.row - Math.floor(snap.visibleRowCapacity / 3))
        );
        targetScrollLeft = 0;
        const targetX = nextColOffsets[pendingReq.col] ?? 0;
        const colW = targetSheet.columns[pendingReq.col]?.width ?? 140;
        if (targetX + colW > nextDataViewportWidth) {
          targetScrollLeft = Math.max(0, Math.min(nextMaxScrollLeft, targetX - 40));
        }
      }

      const nextFirstVisCol = Math.max(0, findColAtX(nextColOffsets, targetScrollLeft));
      let nextLastVisCol = nextFirstVisCol;
      while (
        nextLastVisCol + 1 < targetSheet.columns.length &&
        nextColOffsets[nextLastVisCol + 1] - targetScrollLeft < nextDataViewportWidth
      ) {
        nextLastVisCol++;
      }

      triggerFetchRef.current(targetTopRow, nextFirstVisCol, nextLastVisCol, true, {
        topRow: targetTopRow,
        scrollLeft: targetScrollLeft,
        request: pendingReq,
      });
      return;
    }

    triggerFetchRef.current(topRowRef.current, snap.firstVisCol, snap.lastVisCol, true);
  }, [dataKey, sheet.sheetId, scrollRequest]);

  // 响应同表外部滚动定位请求（跨表定位已在上方切表首屏中一并消费）
  useEffect(() => {
    if (!scrollRequest || scrollRequest === appliedScrollReqRef.current || isSwitchingSheet || frame?.failed) {
      return;
    }
    appliedScrollReqRef.current = scrollRequest;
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
  }, [scrollRequest, isSwitchingSheet, frame?.failed]);

  // 滚动时立即检查预取边界（切表等待新表首屏期间跳过，避免用旧表滚动偏移误拉新表）
  useEffect(() => {
    if (isSwitchingSheet) return;
    triggerFetch(topRow, firstVisCol, lastVisCol, false);
  }, [topRow, firstVisCol, lastVisCol, triggerFetch, isSwitchingSheet]);

  const displayFrameKey = useMemo(() => viewportFrameKey(displaySheet), [displaySheet.sheetId, displaySheet.columns]);
  const getCellDisplay = useCallback(
    (row: number, col: number): CellDisplay => {
      const cache = cacheRef.current;
      if (cache.frameKey !== displayFrameKey || cache.colCount <= 0) {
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
    [displayFrameKey, dataKey, cacheRevision]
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
    frameKey,
    displaySheet,
    displaySelection,
    isSwitchingSheet,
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
