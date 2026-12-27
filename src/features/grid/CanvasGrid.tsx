import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type SheetMeta } from "../../types/grid";
import { findColAtX } from "./scrollMath";
import { requestAutofill } from "./autofill";
import { beginCellDraft, commitCellDraft, type CellDraft } from "./cellEditing";
import { ColumnHeaderMenu } from "./ColumnHeaderMenu";
import { ColumnProfilePopover } from "./ColumnProfilePopover";
import { createCanvasTextMeasurer, measureAutoFitColumnWidth } from "./columnAutoFit";
import { FloatingEditor } from "./FloatingEditor";
import { ADD_COL_WIDTH, HEADER_HEIGHT, renderCanvasGrid } from "./gridRenderer";
import { useGridViewport } from "./useGridViewport";
import { HorizontalScrollbar, VirtualScrollbar } from "./VirtualScrollbar";

interface CanvasGridProps {
  sheet: SheetMeta;
}

export const CanvasGrid: React.FC<CanvasGridProps> = ({ sheet }) => {
  const selection = useWorkspaceStore((s) => s.selection);
  const setSelection = useWorkspaceStore((s) => s.setSelection);
  const rowHeight = useWorkspaceStore((s) => s.rowHeight);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const updateColumnWidthLocal = useWorkspaceStore((s) => s.updateColumnWidthLocal);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const setHeavyOpPrompt = useWorkspaceStore((s) => s.setHeavyOpPrompt);
  const resolvedTheme = useWorkspaceStore((s) => s.resolvedTheme);
  const showNullBadge = useWorkspaceStore((s) => s.showNullBadge);

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const committingRef = useRef(false);

  const {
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
    rowHeaderWidth,
    colOffsets,
    totalColsWidth,
    dataViewportWidth,
    visibleRowCapacity,
    maxTopRow,
    maxScrollLeft,
    getCellDisplay,
    getEditableCell,
  } = useGridViewport(sheet, containerRef);

  const [hoverRow, setHoverRow] = useState<number | null>(null);
  const [hoverHeaderCol, setHoverHeaderCol] = useState<number | null>(null);
  const [hoverAddCol, setHoverAddCol] = useState<boolean>(false);
  const [cursorStyle, setCursorStyle] = useState<string>("cell");

  const [editing, setEditing] = useState<CellDraft | null>(null);

  const startEdit = (row: number, col: number, typed?: string) => {
    const column = sheet.columns[col];
    if (!column || row < 0 || row >= sheet.visibleRows) return;
    const draft = beginCellDraft(sheet.sheetId, row, col, column.colId, getEditableCell(row, col), typed);
    if (!draft) {
      pushToast("info", "数据正在加载，请稍后编辑");
      return;
    }
    committingRef.current = false;
    setEditing(draft);
  };

  const [headerMenu, setHeaderMenu] = useState<{
    colIndex: number;
    x: number;
    y: number;
  } | null>(null);

  const [profileTarget, setProfileTarget] = useState<{
    colIndex: number;
    x: number;
    y: number;
  } | null>(null);

  const [fillDragTargetRow, setFillDragTargetRow] = useState<number | null>(null);
  const [draggingColIdx, setDraggingColIdx] = useState<number | null>(null);
  const [dropColIdx, setDropColIdx] = useState<number | null>(null);

  // 统一挂载 window 拖拽监听，确保组件卸载或新拖拽启动时必清理，杜绝僵尸监听泄漏
  const bindWindowDrag = useCallback(
    (onMove: (ev: MouseEvent) => void, onUp: (ev: MouseEvent) => void) => {
      dragCleanupRef.current?.();
      const cleanup = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", handleUp);
        if (dragCleanupRef.current === cleanup) {
          dragCleanupRef.current = null;
        }
      };
      const handleUp = (ev: MouseEvent) => {
        cleanup();
        onUp(ev);
      };
      dragCleanupRef.current = cleanup;
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", handleUp);
    },
    []
  );

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  // 尺寸或数据边界缩小时校正偏移（不再误关编辑框与列菜单）
  useEffect(() => {
    setTopRow((prev) => Math.min(prev, maxTopRow));
    setScrollLeft((prev) => Math.min(prev, maxScrollLeft));
  }, [maxTopRow, maxScrollLeft, setTopRow, setScrollLeft]);

  // 切表或列顺序变化时清理旧坐标对应的编辑框、菜单和拖拽
  useLayoutEffect(() => {
    dragCleanupRef.current?.();
    setEditing(null);
    setHeaderMenu(null);
    setProfileTarget(null);
    setFillDragTargetRow(null);
    setDraggingColIdx(null);
    setDropColIdx(null);
  }, [frameKey]);

  const isSwitchingRef = useRef(isSwitchingSheet);
  isSwitchingRef.current = isSwitchingSheet;

  // 同步分层 Canvas 绘制（切表首屏未到达前保持绘制旧表完整帧，实现无闪烁原子切换）
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    renderCanvasGrid({
      canvas,
      size,
      sheet: displaySheet,
      topRow,
      scrollLeft,
      rowHeight,
      rowHeaderWidth,
      colOffsets,
      totalColsWidth,
      dataViewportWidth,
      visibleRowCapacity,
      selection: displaySelection,
      getCellDisplay,
      fillDragTargetRow,
      draggingColIdx,
      dropColIdx,
      resolvedTheme,
      showNullBadge,
      hoverRow,
      hoverHeaderCol,
      hoverAddCol,
    });
  }, [
    size,
    displaySheet,
    topRow,
    scrollLeft,
    rowHeight,
    rowHeaderWidth,
    colOffsets,
    totalColsWidth,
    dataViewportWidth,
    visibleRowCapacity,
    displaySelection,
    getCellDisplay,
    fillDragTargetRow,
    draggingColIdx,
    dropColIdx,
    resolvedTheme,
    showNullBadge,
    hoverRow,
    hoverHeaderCol,
    hoverAddCol,
  ]);

  const hitTestCell = (clientX: number, clientY: number) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return { x: clientX - rect.left, y: clientY - rect.top };
  };

  const isOnFillHandle = (x: number, y: number): boolean => {
    const selC0 = Math.min(selection.anchorCol, selection.focusCol);
    const selC1 = Math.max(selection.anchorCol, selection.focusCol);
    if (selC0 !== selC1) return false;
    const selR1 = Math.max(selection.anchorRow, selection.focusRow);
    const hx = rowHeaderWidth + (colOffsets[selC1 + 1] ?? 0) - scrollLeft;
    const hy = HEADER_HEIGHT + (selR1 - topRow + 1) * rowHeight;
    return (
      x >= rowHeaderWidth && y >= HEADER_HEIGHT && Math.abs(x - hx) <= 7 && Math.abs(y - hy) <= 7
    );
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (isSwitchingSheet) return;
    const pos = hitTestCell(e.clientX, e.clientY);
    if (!pos) return;
    const { x, y } = pos;

    if (y < HEADER_HEIGHT && x >= rowHeaderWidth) {
      setHoverRow(null);
      const contentX = x - rowHeaderWidth + scrollLeft;
      if (contentX >= totalColsWidth && contentX <= totalColsWidth + ADD_COL_WIDTH) {
        setHoverAddCol(true);
        setHoverHeaderCol(null);
        setCursorStyle("pointer");
        return;
      }
      setHoverAddCol(false);

      let onEdge = false;
      for (let c = 0; c < sheet.columns.length; c++) {
        if (Math.abs(contentX - colOffsets[c + 1]) <= 5) {
          onEdge = true;
          break;
        }
      }
      if (onEdge) {
        setCursorStyle("col-resize");
        setHoverHeaderCol(null);
      } else {
        setCursorStyle("pointer");
        const colIdx = findColAtX(colOffsets, contentX);
        setHoverHeaderCol(colIdx >= 0 ? colIdx : null);
      }
      return;
    }

    setHoverHeaderCol(null);
    setHoverAddCol(false);
    if (y >= HEADER_HEIGHT && sheet.visibleRows > 0) {
      const r = topRow + Math.floor((y - HEADER_HEIGHT) / rowHeight);
      setHoverRow(r >= 0 && r < sheet.visibleRows ? r : null);
      if (isOnFillHandle(x, y)) {
        setCursorStyle("crosshair");
      } else {
        setCursorStyle(x < rowHeaderWidth ? "default" : "cell");
      }
    } else {
      setHoverRow(null);
      setCursorStyle("default");
    }
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if (isSwitchingSheet) return;
    const pos = hitTestCell(e.clientX, e.clientY);
    if (!pos) return;
    const { x, y } = pos;
    if (y < HEADER_HEIGHT && x >= rowHeaderWidth) {
      const colIdx = findColAtX(colOffsets, x - rowHeaderWidth + scrollLeft);
      if (colIdx >= 0) {
        setHeaderMenu({ colIndex: colIdx, x: e.clientX, y: e.clientY + 6 });
      }
    }
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || isSwitchingSheet) return;
    const pos = hitTestCell(e.clientX, e.clientY);
    if (!pos) return;
    const { x, y } = pos;

    // 1. 表头区域
    if (y < HEADER_HEIGHT && x >= rowHeaderWidth) {
      const contentX = x - rowHeaderWidth + scrollLeft;
      if (contentX >= totalColsWidth && contentX <= totalColsWidth + ADD_COL_WIDTH) {
        e.preventDefault();
        api
          .addColumn(sheet.sheetId, String(sheet.columns.length + 1))
          .then((updated) => upsertSheet(updated))
          .catch((err) => pushToast("error", formatError(err).message));
        return;
      }

      for (let c = 0; c < sheet.columns.length; c++) {
        const edge = colOffsets[c + 1];
        if (Math.abs(contentX - edge) <= 5) {
          e.preventDefault();
          const startX = e.clientX;
          const startW = sheet.columns[c].width;
          const colId = sheet.columns[c].colId;
          const onMove = (ev: MouseEvent) => {
            updateColumnWidthLocal(sheet.sheetId, colId, startW + (ev.clientX - startX));
          };
          bindWindowDrag(onMove, () => {});
          return;
        }
      }

      const colIdx = findColAtX(colOffsets, contentX);
      if (colIdx < 0) return;

      const colRightEdge = colOffsets[colIdx + 1];
      if (colRightEdge - contentX <= 30) {
        e.preventDefault();
        setHeaderMenu({ colIndex: colIdx, x: e.clientX, y: e.clientY + 6 });
        return;
      }

      const startX = e.clientX;
      let dragged = false;
      const onMove = (ev: MouseEvent) => {
        if (Math.abs(ev.clientX - startX) > 10) {
          dragged = true;
          setDraggingColIdx(colIdx);
          const rect = canvasRef.current?.getBoundingClientRect();
          if (rect) {
            const targetCol = findColAtX(
              colOffsets,
              ev.clientX - rect.left - rowHeaderWidth + scrollLeftRef.current
            );
            setDropColIdx(targetCol >= 0 ? targetCol : null);
          }
        }
      };
      const onUp = async (ev: MouseEvent) => {
        if (dragged) {
          const rect = canvasRef.current?.getBoundingClientRect();
          const targetCol = rect
            ? findColAtX(
                colOffsets,
                ev.clientX - rect.left - rowHeaderWidth + scrollLeftRef.current
              )
            : -1;
          setDraggingColIdx(null);
          setDropColIdx(null);
          if (targetCol >= 0 && targetCol !== colIdx) {
            const nextOrder = sheet.columns.map((c) => c.colId);
            const [moved] = nextOrder.splice(colIdx, 1);
            nextOrder.splice(targetCol, 0, moved);
            try {
              upsertSheet(await api.reorderColumns(sheet.sheetId, nextOrder));
            } catch (err) {
              pushToast("error", formatError(err).message);
            }
          }
        } else {
          setSelection({
            anchorRow: 0,
            anchorCol: colIdx,
            focusRow: Math.max(0, sheet.visibleRows - 1),
            focusCol: colIdx,
          });
        }
      };
      bindWindowDrag(onMove, (ev) => void onUp(ev));
      return;
    }

    // 2. 填充柄拖拽（始终读取 topRowRef.current，彻底修复跨屏滚屏拖拽的陈旧闭包 Bug）
    if (isOnFillHandle(x, y)) {
      e.preventDefault();
      const selR0 = Math.min(selection.anchorRow, selection.focusRow);
      const selR1 = Math.max(selection.anchorRow, selection.focusRow);
      const colIdx = selection.anchorCol;
      const revision = useWorkspaceStore.getState().viewportRevision;
      let lastTarget = selR1;

      const onMove = (ev: MouseEvent) => {
        const rect = canvasRef.current?.getBoundingClientRect();
        if (!rect) return;
        const relY = ev.clientY - rect.top;
        let currentTop = topRowRef.current;
        if (relY > size.height - 20) {
          currentTop = Math.min(maxTopRow, currentTop + 8);
          topRowRef.current = currentTop;
          setTopRow(currentTop);
        } else if (relY < HEADER_HEIGHT + 12 && currentTop > 0) {
          currentTop = Math.max(0, currentTop - 8);
          topRowRef.current = currentTop;
          setTopRow(currentTop);
        }
        const row = Math.min(
          Math.max(0, sheet.visibleRows - 1),
          Math.max(selR1, currentTop + Math.floor((relY - HEADER_HEIGHT) / rowHeight))
        );
        lastTarget = row;
        setFillDragTargetRow(row);
      };
      const onUp = (ev: MouseEvent) => {
        setFillDragTargetRow(null);
        if (lastTarget > selR1) {
          void requestAutofill(sheet, colIdx, selR0, selR1, lastTarget, ev.ctrlKey, revision);
        }
      };
      bindWindowDrag(onMove, onUp);
      return;
    }

    // 3. 点击行号选中整行
    if (y >= HEADER_HEIGHT && x < rowHeaderWidth && sheet.visibleRows > 0) {
      const row = Math.min(
        sheet.visibleRows - 1,
        Math.max(0, topRow + Math.floor((y - HEADER_HEIGHT) / rowHeight))
      );
      setSelection({
        anchorRow: row,
        anchorCol: 0,
        focusRow: row,
        focusCol: Math.max(0, sheet.columns.length - 1),
      });
      return;
    }

    // 4. 数据区选区点击/框选
    if (y >= HEADER_HEIGHT && x >= rowHeaderWidth && sheet.visibleRows > 0) {
      const row = Math.min(
        sheet.visibleRows - 1,
        Math.max(0, topRow + Math.floor((y - HEADER_HEIGHT) / rowHeight))
      );
      const col = findColAtX(colOffsets, x - rowHeaderWidth + scrollLeft);
      if (col < 0) return;

      if (e.shiftKey) {
        setSelection({ ...selection, focusRow: row, focusCol: col });
        return;
      }

      setSelection({ anchorRow: row, anchorCol: col, focusRow: row, focusCol: col });

      const onMove = (ev: MouseEvent) => {
        const rect = canvasRef.current?.getBoundingClientRect();
        if (!rect) return;
        const r = Math.min(
          sheet.visibleRows - 1,
          Math.max(
            0,
            topRowRef.current + Math.floor((ev.clientY - rect.top - HEADER_HEIGHT) / rowHeight)
          )
        );
        const c = findColAtX(
          colOffsets,
          ev.clientX - rect.left - rowHeaderWidth + scrollLeftRef.current
        );
        if (c >= 0) {
          setSelection({ anchorRow: row, anchorCol: col, focusRow: r, focusCol: c });
        }
      };
      bindWindowDrag(onMove, () => {});
    }
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    if (isSwitchingSheet) return;
    const pos = hitTestCell(e.clientX, e.clientY);
    if (!pos) return;
    const { x, y } = pos;

    if (isOnFillHandle(x, y)) {
      const selR0 = Math.min(selection.anchorRow, selection.focusRow);
      const selR1 = Math.max(selection.anchorRow, selection.focusRow);
      void requestAutofill(sheet, selection.anchorCol, selR0, selR1, null, e.ctrlKey, useWorkspaceStore.getState().viewportRevision);
      return;
    }

    if (y < HEADER_HEIGHT && x >= rowHeaderWidth) {
      const contentX = x - rowHeaderWidth + scrollLeft;
      for (let c = 0; c < sheet.columns.length; c++) {
        if (Math.abs(contentX - colOffsets[c + 1]) <= 6) {
          const column = sheet.columns[c];
          const sampleValues: (string | null)[] = [];
          const endRow = Math.min(sheet.visibleRows, topRow + visibleRowCapacity + 2);
          for (let r = topRow; r < endRow; r++) {
            const cell = getCellDisplay(r, c);
            if (cell.loaded) {
              sampleValues.push(cell.value);
            }
          }
          const fitted = measureAutoFitColumnWidth({
            column,
            hasSort: sheet.sortSpecs.some((s) => s.colId === column.colId),
            hasFilter: sheet.filterSpecs.some((f) => f.colId === column.colId),
            sampleValues,
            measureText: createCanvasTextMeasurer(canvasRef.current),
          });
          updateColumnWidthLocal(sheet.sheetId, column.colId, fitted);
          return;
        }
      }
      const colIdx = findColAtX(colOffsets, contentX);
      if (colIdx >= 0) {
        setHeaderMenu({ colIndex: colIdx, x: e.clientX, y: e.clientY + 6 });
      }
      return;
    }

    if (y >= HEADER_HEIGHT && x >= rowHeaderWidth && sheet.visibleRows > 0) {
      const row = Math.min(
        sheet.visibleRows - 1,
        Math.max(0, topRow + Math.floor((y - HEADER_HEIGHT) / rowHeight))
      );
      const col = findColAtX(colOffsets, x - rowHeaderWidth + scrollLeft);
      if (col < 0) return;
      startEdit(row, col);
    }
  };

  const commitEdit = async (moveDir: "down" | "right" | "none", explicitSubmit = false) => {
    if (!editing || committingRef.current) return;
    committingRef.current = true;
    setEditing(null);
    try {
      await commitCellDraft(editing, selection, moveDir, { explicitSubmit });
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (isSwitchingSheet || editing || headerMenu || profileTarget) return;
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable)
    ) {
      return;
    }
    const { focusRow, focusCol } = selection;
    const maxR = Math.max(0, sheet.visibleRows - 1);
    const maxC = Math.max(0, sheet.columns.length - 1);

    const move = (nr: number, nc: number) => {
      const r = Math.min(maxR, Math.max(0, nr));
      const c = Math.min(maxC, Math.max(0, nc));
      setSelection(
        e.shiftKey
          ? { ...selection, focusRow: r, focusCol: c }
          : { anchorRow: r, anchorCol: c, focusRow: r, focusCol: c }
      );
      if (r < topRow) setTopRow(r);
      else if (r >= topRow + visibleRowCapacity) {
        setTopRow(Math.min(maxTopRow, r - visibleRowCapacity + 1));
      }
      const cx = colOffsets[c] ?? 0;
      const cw = sheet.columns[c]?.width ?? 140;
      if (cx < scrollLeft) setScrollLeft(cx);
      else if (cx + cw > scrollLeft + dataViewportWidth) {
        setScrollLeft(Math.min(maxScrollLeft, cx + cw - dataViewportWidth));
      }
    };

    if (e.key === "ArrowDown") {
      e.preventDefault();
      move(focusRow + 1, focusCol);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      move(focusRow - 1, focusCol);
    } else if (e.key === "ArrowRight" || e.key === "Tab") {
      e.preventDefault();
      move(focusRow, focusCol + (e.shiftKey && e.key === "Tab" ? -1 : 1));
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      move(focusRow, focusCol - 1);
    } else if (e.key === "PageDown") {
      e.preventDefault();
      move(focusRow + visibleRowCapacity, focusCol);
    } else if (e.key === "PageUp") {
      e.preventDefault();
      move(focusRow - visibleRowCapacity, focusCol);
    } else if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      startEdit(focusRow, focusCol);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      if (sheet.visibleRows === 0 || sheet.columns.length === 0) return;
      const selR0 = Math.min(selection.anchorRow, selection.focusRow);
      const selR1 = Math.max(selection.anchorRow, selection.focusRow);
      const selC0 = Math.min(selection.anchorCol, selection.focusCol);
      const selC1 = Math.max(selection.anchorCol, selection.focusCol);
      if (selC0 !== selC1) {
        pushToast("warning", "仅支持单列选区批量清空");
        return;
      }
      const colMeta = sheet.columns[selC0];
      if (!colMeta) return;

      const initial = useWorkspaceStore.getState();
      const revision = initial.viewportRevision;
      if (revision === null || initial.heavyOpPrompt || initial.selection !== selection) {
        pushToast("info", "正在更新视图，请稍后重新选择清空范围");
        return;
      }
      const rowSpan = selR1 - selR0 + 1;
      const runClear = async () => {
        try {
          const current = useWorkspaceStore.getState();
          if (current.activeSheetId !== sheet.sheetId || current.selection !== selection ||
              current.sheetEpochs[sheet.sheetId] !== initial.sheetEpochs[sheet.sheetId]) {
            pushToast("info", "表或选区已变化，请重新选择清空范围");
            return;
          }
          const res = await api.clearColumnRange(sheet.sheetId, colMeta.colId, selR0, selR1, revision);
          const latest = useWorkspaceStore.getState();
          if (latest.sheetEpochs[sheet.sheetId] === initial.sheetEpochs[sheet.sheetId]) {
            upsertSheet(res.sheet);
            if (res.sheet.hasActiveView) latest.markViewStale(sheet.sheetId);
          } else {
            latest.bumpGridVersion();
          }
          if (rowSpan > 1) {
            pushToast(
              "success",
              `已清空列「${colMeta.name}」的 ${res.clearedRows.toLocaleString()} 个单元格`
            );
          }
        } catch (err) {
          pushToast("error", formatError(err).message);
        }
      };

      if (rowSpan > 5000) {
        setHeavyOpPrompt({
          title: `清空列「${colMeta.name}」的 ${rowSpan.toLocaleString()} 行`,
          description: `即将批量清空当前选中范围内的 ${rowSpan.toLocaleString()} 个单元格，执行后不可撤销，是否继续？`,
          onConfirm: runClear,
        });
      } else {
        void runClear();
      }
    } else if (
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      e.key.length === 1 &&
      sheet.visibleRows > 0
    ) {
      e.preventDefault();
      startEdit(focusRow, focusCol, e.key);
    }
  };

  // 使用原生 non-passive wheel 监听，避免 React 被动事件导致 preventDefault 失效及 WebView2 滚动屏闪
  const scrollBoundsRef = useRef({ maxTopRow, maxScrollLeft });
  scrollBoundsRef.current = { maxTopRow, maxScrollLeft };

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (isSwitchingRef.current) return;
      const { maxTopRow: curMaxTop, maxScrollLeft: curMaxLeft } = scrollBoundsRef.current;
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const dx = Math.abs(e.deltaX) > 0 ? e.deltaX : e.deltaY;
        setScrollLeft((prev) => Math.max(0, Math.min(curMaxLeft, prev + dx)));
      } else {
        const step = Math.sign(e.deltaY) * Math.max(1, Math.round(Math.abs(e.deltaY) / 30) * 3);
        setTopRow((prev) => Math.max(0, Math.min(curMaxTop, prev + step)));
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
    };
  }, [setScrollLeft, setTopRow]);

  const editorCoords = editing
    ? {
        x: Math.max(rowHeaderWidth, rowHeaderWidth + (colOffsets[editing.col] ?? 0) - scrollLeft),
        y: HEADER_HEIGHT + (editing.row - topRow) * rowHeight,
        width: sheet.columns[editing.col]?.width ?? 140,
      }
    : null;

  return (
    <div
      className="relative flex flex-col flex-1 min-h-0 overflow-hidden outline-none"
      tabIndex={0}
      onKeyDown={handleKeyDown}
    >
      <div className="relative flex flex-1 min-h-0">
        <div
          ref={containerRef}
          className="relative flex-1 min-w-0 min-h-0 overflow-hidden"
          style={{ backgroundColor: "var(--grid-bg)" }}
        >
          <canvas
            ref={canvasRef}
            onMouseMove={handleMouseMove}
            onMouseLeave={() => {
              setHoverRow(null);
              setHoverHeaderCol(null);
              setHoverAddCol(false);
            }}
            onMouseDown={handleMouseDown}
            onDoubleClick={handleDoubleClick}
            onContextMenu={handleContextMenu}
            style={{ cursor: cursorStyle, width: size.width, height: size.height }}
            className="block"
          />

          {!isSwitchingSheet && editing && editorCoords && (
            <FloatingEditor
              x={editorCoords.x}
              y={editorCoords.y}
              width={editorCoords.width}
              height={rowHeight}
              value={editing.value}
              onChange={(val) => setEditing((prev) => (prev ? { ...prev, value: val } : null))}
              onCommit={commitEdit}
              onCancel={() => setEditing(null)}
            />
          )}
        </div>

        <VirtualScrollbar
          disabled={isSwitchingSheet}
          totalRows={displaySheet.visibleRows}
          visibleRowCapacity={visibleRowCapacity}
          topRow={topRow}
          height={size.height}
          onTopRowChange={setTopRow}
        />
      </div>

      <HorizontalScrollbar
        disabled={isSwitchingSheet}
        totalWidth={totalColsWidth}
        viewportWidth={dataViewportWidth}
        scrollLeft={scrollLeft}
        onScrollLeftChange={setScrollLeft}
      />

      {!isSwitchingSheet && headerMenu && sheet.columns[headerMenu.colIndex] && (
        <ColumnHeaderMenu
          sheet={sheet}
          column={sheet.columns[headerMenu.colIndex]}
          colIndex={headerMenu.colIndex}
          x={headerMenu.x}
          y={headerMenu.y}
          onOpenProfile={() =>
            setProfileTarget({
              colIndex: headerMenu.colIndex,
              x: headerMenu.x,
              y: headerMenu.y,
            })
          }
          onClose={() => setHeaderMenu(null)}
        />
      )}

      {!isSwitchingSheet && profileTarget && sheet.columns[profileTarget.colIndex] && (
        <ColumnProfilePopover
          sheet={sheet}
          column={sheet.columns[profileTarget.colIndex]}
          x={profileTarget.x}
          y={profileTarget.y}
          onClose={() => setProfileTarget(null)}
        />
      )}
    </div>
  );
};
