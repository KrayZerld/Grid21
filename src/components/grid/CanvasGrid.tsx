import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type SheetMeta } from "../../types/grid";
import { findColAtX } from "../../utils/scrollMath";
import { ColumnHeaderMenu } from "./ColumnHeaderMenu";
import { FloatingEditor } from "./FloatingEditor";
import { ADD_COL_WIDTH, HEADER_HEIGHT, renderCanvasGrid } from "./gridRenderer";
import { useGridViewport } from "./useGridViewport";
import { HorizontalScrollbar, VirtualScrollbar } from "./VirtualScrollbar";

interface CanvasGridProps {
  sheet: SheetMeta;
}

export const CanvasGrid: React.FC<CanvasGridProps> = ({ sheet }) => {
  const {
    selection,
    setSelection,
    lastFormulaHint,
    setLastFormulaHint,
    rowHeight,
    upsertSheet,
    updateColumnWidthLocal,
    pushToast,
    setHeavyOpPrompt,
    resolvedTheme,
    showNullBadge,
  } = useWorkspaceStore();

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const {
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
  } = useGridViewport(sheet, containerRef);

  const [hoverRow, setHoverRow] = useState<number | null>(null);
  const [hoverHeaderCol, setHoverHeaderCol] = useState<number | null>(null);
  const [hoverAddCol, setHoverAddCol] = useState<boolean>(false);
  const [cursorStyle, setCursorStyle] = useState<string>("cell");

  const [editing, setEditing] = useState<{
    row: number;
    col: number;
    value: string;
  } | null>(null);

  const [headerMenu, setHeaderMenu] = useState<{
    colIndex: number;
    x: number;
    y: number;
  } | null>(null);

  const [fillDragTargetRow, setFillDragTargetRow] = useState<number | null>(null);
  const [draggingColIdx, setDraggingColIdx] = useState<number | null>(null);
  const [dropColIdx, setDropColIdx] = useState<number | null>(null);

  // 切换 Sheet 或尺寸缩小时校正偏移并关闭浮层
  useEffect(() => {
    setTopRow((prev) => Math.min(prev, maxTopRow));
    setScrollLeft((prev) => Math.min(prev, maxScrollLeft));
    setEditing(null);
    setHeaderMenu(null);
  }, [sheet.sheetId, maxTopRow, maxScrollLeft, setTopRow, setScrollLeft]);

  // 同步分层 Canvas 绘制
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    renderCanvasGrid({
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
      showNullBadge,
      hoverRow,
      hoverHeaderCol,
      hoverAddCol,
    });
  }, [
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
    viewport,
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

  const executeAutofill = useCallback(
    (
      colIndex: number,
      srcStart: number,
      srcEnd: number,
      targetEnd: number | null,
      forceInc: boolean
    ) => {
      const col = sheet.columns[colIndex];
      if (!col) return;

      const doRun = async () => {
        const formulaExpr =
          lastFormulaHint &&
          lastFormulaHint.sheetId === sheet.sheetId &&
          lastFormulaHint.colId === col.colId &&
          lastFormulaHint.row >= srcStart &&
          lastFormulaHint.row <= srcEnd
            ? lastFormulaHint.expr
            : null;
        try {
          const res = await api.runAutofill({
            sheetId: sheet.sheetId,
            colId: col.colId,
            sourceStartRow: srcStart,
            sourceEndRow: srcEnd,
            targetEndRow: targetEnd,
            forceIncrement: forceInc,
            formulaExpr,
          });
          upsertSheet(res.sheet);
          pushToast(
            "success",
            `已填充 ${res.filledRows.toLocaleString()} 行（${res.patternDesc}，耗时 ${res.elapsedMs.toFixed(1)} ms）`
          );
        } catch (e) {
          pushToast("error", formatError(e).message);
        }
      };

      if (sheet.hasActiveView) {
        setHeavyOpPrompt({
          title: "当前处于筛选/排序视图",
          description:
            "下拉自动填充始终面向完整物理表。您可以选择清除当前筛选/排序后对全表填充，或先将当前筛选结果提取为新表。",
          isActiveViewBlock: true,
          onConfirm: async () => {
            upsertSheet(await api.clearView(sheet.sheetId));
            await doRun();
          },
          onExtractNewSheet: async () => {
            const mat = await api.materializeView(sheet.sheetId);
            upsertSheet(mat, true);
            pushToast("info", `已提取筛选结果到新表「${mat.alias}」，现在可安全执行填充`);
          },
        });
        return;
      }

      const estimatedRows = (targetEnd ?? Math.max(0, sheet.totalRows - 1)) - srcEnd;
      if (estimatedRows > 5000) {
        setHeavyOpPrompt({
          title: `向量化批量填充 ${estimatedRows.toLocaleString()} 行`,
          description: `即将对列「${col.name}」执行超过 5,000 行的 DuckDB 向量化填充，此重操作不可撤销，是否继续？`,
          onConfirm: doRun,
        });
      } else {
        void doRun();
      }
    },
    [sheet, lastFormulaHint, upsertSheet, pushToast, setHeavyOpPrompt]
  );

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
    if (e.button !== 0) return;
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
          const onUp = () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
          };
          window.addEventListener("mousemove", onMove);
          window.addEventListener("mouseup", onUp);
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
              ev.clientX - rect.left - rowHeaderWidth + scrollLeft
            );
            setDropColIdx(targetCol >= 0 ? targetCol : null);
          }
        }
      };
      const onUp = async (ev: MouseEvent) => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        if (dragged) {
          const rect = canvasRef.current?.getBoundingClientRect();
          const targetCol = rect
            ? findColAtX(colOffsets, ev.clientX - rect.left - rowHeaderWidth + scrollLeft)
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
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      return;
    }

    // 2. 填充柄拖拽
    if (isOnFillHandle(x, y)) {
      e.preventDefault();
      const selR0 = Math.min(selection.anchorRow, selection.focusRow);
      const selR1 = Math.max(selection.anchorRow, selection.focusRow);
      const colIdx = selection.anchorCol;
      let lastTarget = selR1;

      const onMove = (ev: MouseEvent) => {
        const rect = canvasRef.current?.getBoundingClientRect();
        if (!rect) return;
        const relY = ev.clientY - rect.top;
        if (relY > size.height - 20) {
          setTopRow((prev) => Math.min(maxTopRow, prev + 8));
        }
        const row = Math.min(
          Math.max(0, sheet.visibleRows - 1),
          Math.max(selR1, topRow + Math.floor((relY - HEADER_HEIGHT) / rowHeight))
        );
        lastTarget = row;
        setFillDragTargetRow(row);
      };
      const onUp = (ev: MouseEvent) => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        setFillDragTargetRow(null);
        if (lastTarget > selR1) {
          executeAutofill(colIdx, selR0, selR1, lastTarget, ev.ctrlKey);
        }
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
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
          Math.max(0, topRow + Math.floor((ev.clientY - rect.top - HEADER_HEIGHT) / rowHeight))
        );
        const c = findColAtX(colOffsets, ev.clientX - rect.left - rowHeaderWidth + scrollLeft);
        if (c >= 0) {
          setSelection({ anchorRow: row, anchorCol: col, focusRow: r, focusCol: c });
        }
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    }
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    const pos = hitTestCell(e.clientX, e.clientY);
    if (!pos) return;
    const { x, y } = pos;

    if (isOnFillHandle(x, y)) {
      const selR0 = Math.min(selection.anchorRow, selection.focusRow);
      const selR1 = Math.max(selection.anchorRow, selection.focusRow);
      executeAutofill(selection.anchorCol, selR0, selR1, null, e.ctrlKey);
      return;
    }

    if (y < HEADER_HEIGHT && x >= rowHeaderWidth) {
      const contentX = x - rowHeaderWidth + scrollLeft;
      for (let c = 0; c < sheet.columns.length; c++) {
        if (Math.abs(contentX - colOffsets[c + 1]) <= 6) {
          let maxChars = sheet.columns[c].name.length + 6;
          if (viewport && c >= viewport.startCol) {
            const localCol = c - viewport.startCol;
            for (const row of viewport.cells) {
              const len = (row[localCol] ?? "").length;
              if (len > maxChars) maxChars = len;
            }
          }
          updateColumnWidthLocal(
            sheet.sheetId,
            sheet.columns[c].colId,
            Math.min(440, Math.max(92, maxChars * 8 + 30))
          );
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
      const { value } = getCellDisplay(row, col);
      setEditing({ row, col, value: value ?? "" });
    }
  };

  const commitEdit = async (moveDir: "down" | "right" | "none") => {
    if (!editing) return;
    const { row, col, value } = editing;
    setEditing(null);

    const colMeta = sheet.columns[col];
    if (!colMeta) return;

    try {
      const res = await api.editCells(sheet.sheetId, [
        { viewRow: row, colId: colMeta.colId, value: value === "" ? null : value },
      ]);
      upsertSheet(res.sheet);
      if (res.formulaHint) {
        setLastFormulaHint({
          sheetId: sheet.sheetId,
          row,
          colId: colMeta.colId,
          expr: res.formulaHint,
        });
        pushToast("info", "列级公式已计算单格，双击填充柄可向量化铺满整列");
      } else {
        setLastFormulaHint(null);
      }
    } catch (e) {
      pushToast("error", formatError(e).message);
    }

    if (moveDir === "down" && row + 1 < sheet.visibleRows) {
      setSelection({ anchorRow: row + 1, anchorCol: col, focusRow: row + 1, focusCol: col });
    } else if (moveDir === "right" && col + 1 < sheet.columns.length) {
      setSelection({ anchorRow: row, anchorCol: col + 1, focusRow: row, focusCol: col + 1 });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (editing) return;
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
      const { value } = getCellDisplay(focusRow, focusCol);
      setEditing({ row: focusRow, col: focusCol, value: value ?? "" });
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      const colMeta = sheet.columns[focusCol];
      if (colMeta && sheet.visibleRows > 0) {
        api
          .editCells(sheet.sheetId, [{ viewRow: focusRow, colId: colMeta.colId, value: null }])
          .then((res) => upsertSheet(res.sheet))
          .catch((err) => pushToast("error", formatError(err).message));
      }
    } else if (
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      e.key.length === 1 &&
      sheet.visibleRows > 0
    ) {
      e.preventDefault();
      setEditing({ row: focusRow, col: focusCol, value: e.key });
    }
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      const dx = Math.abs(e.deltaX) > 0 ? e.deltaX : e.deltaY;
      setScrollLeft((prev) => Math.max(0, Math.min(maxScrollLeft, prev + dx)));
    } else {
      const step = Math.sign(e.deltaY) * Math.max(1, Math.round(Math.abs(e.deltaY) / 30) * 3);
      setTopRow((prev) => Math.max(0, Math.min(maxTopRow, prev + step)));
    }
  };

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
          onWheel={handleWheel}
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

          {editing && editorCoords && (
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
          totalRows={sheet.visibleRows}
          visibleRowCapacity={visibleRowCapacity}
          topRow={topRow}
          height={size.height}
          onTopRowChange={setTopRow}
        />
      </div>

      <HorizontalScrollbar
        totalWidth={totalColsWidth}
        viewportWidth={dataViewportWidth}
        scrollLeft={scrollLeft}
        onScrollLeftChange={setScrollLeft}
      />

      {headerMenu && sheet.columns[headerMenu.colIndex] && (
        <ColumnHeaderMenu
          sheet={sheet}
          column={sheet.columns[headerMenu.colIndex]}
          colIndex={headerMenu.colIndex}
          x={headerMenu.x}
          y={headerMenu.y}
          onClose={() => setHeaderMenu(null)}
        />
      )}
    </div>
  );
};
