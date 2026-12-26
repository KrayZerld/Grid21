import React, { useState } from "react";
import { ModalShell } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";

function parsePositiveInt(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

export const GotoCoordModal: React.FC = () => {
  const activeSheet = useWorkspaceStore((s) =>
    s.sheets.find((item) => item.sheetId === s.activeSheetId)
  );
  const selection = useWorkspaceStore((s) => s.selection);
  const modalInstance = useWorkspaceStore((s) => s.modalInstance);
  const closeModalIfCurrent = useWorkspaceStore((s) => s.closeModalIfCurrent);
  const requestScrollTo = useWorkspaceStore((s) => s.requestScrollTo);
  const pushToast = useWorkspaceStore((s) => s.pushToast);

  const [coordCol, setCoordCol] = useState("");
  const [coordRow, setCoordRow] = useState("");

  if (!activeSheet) return null;

  const totalCols = activeSheet.columns.length;
  const totalRows = activeSheet.visibleRows;

  const handleJump = () => {
    if (totalCols === 0 || totalRows === 0) {
      pushToast("warning", `表「${activeSheet.alias}」当前无可见数据`);
      return;
    }

    const colRaw = coordCol.trim();
    const rowRaw = coordRow.trim();
    if (!colRaw && !rowRaw) {
      pushToast("warning", "请输入列号 (C) 或行号 (R)");
      return;
    }

    let targetCol = Math.max(0, Math.min(selection.focusCol, totalCols - 1));
    let targetRow = Math.max(0, Math.min(selection.focusRow, totalRows - 1));

    if (colRaw) {
      const parsedCol = parsePositiveInt(colRaw);
      if (parsedCol === null || parsedCol > totalCols) {
        pushToast("warning", `列号超出范围（有效范围：1 ~ ${totalCols}）`);
        return;
      }
      targetCol = parsedCol - 1;
    }

    if (rowRaw) {
      const parsedRow = parsePositiveInt(rowRaw);
      if (parsedRow === null || parsedRow > totalRows) {
        pushToast(
          "warning",
          `行号超出范围（有效范围：1 ~ ${totalRows.toLocaleString()}）`
        );
        return;
      }
      targetRow = parsedRow - 1;
    }

    requestScrollTo(targetRow, targetCol);
    closeModalIfCurrent(modalInstance);
  };

  return (
    <ModalShell
      open
      onClose={() => closeModalIfCurrent(modalInstance)}
      eyebrow="GO TO"
      maxWidthClassName="max-w-sm"
    >
      <div className="p-4 space-y-3.5 text-[12.5px]">
        <div className="flex items-center justify-between gap-2 min-w-0">
          <h2 className="font-medium shrink-0">快速定位</h2>
          <span
            className="truncate text-xs text-[var(--swiss-ink-secondary)]"
            data-tooltip={activeSheet.alias}
          >
            表 · {activeSheet.alias}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <label className="space-y-1">
            <div className="font-mono text-xs opacity-75">C · 列号</div>
            <input
              type="text"
              inputMode="numeric"
              value={coordCol}
              onChange={(e) => setCoordCol(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter") handleJump();
              }}
              placeholder={`1 ~ ${totalCols}`}
              aria-label="列号 C"
              className="swiss-field w-full h-8 rounded-[3px] px-2.5 font-mono text-[12.5px]"
            />
          </label>
          <label className="space-y-1">
            <div className="font-mono text-xs opacity-75">R · 行号</div>
            <input
              autoFocus
              type="text"
              inputMode="numeric"
              value={coordRow}
              onChange={(e) => setCoordRow(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter") handleJump();
              }}
              placeholder={`1 ~ ${totalRows.toLocaleString()}`}
              aria-label="行号 R"
              className="swiss-field w-full h-8 rounded-[3px] px-2.5 font-mono text-[12.5px]"
            />
          </label>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={() => closeModalIfCurrent(modalInstance)}
            className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-xs font-medium cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleJump}
            disabled={!coordCol.trim() && !coordRow.trim()}
            className="swiss-btn-primary px-4 h-8 rounded-[3px] text-xs font-medium cursor-pointer disabled:opacity-40"
          >
            定位
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
