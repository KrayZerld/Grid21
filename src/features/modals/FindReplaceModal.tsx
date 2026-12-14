import React, { useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { api } from "../../api/tauri";
import { ModalShell } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type FindMatch } from "../../types/grid";

export const FindReplaceModal: React.FC = () => {
  const modalSheetId = useWorkspaceStore((s) => s.modalSheetId);
  const sheet = useWorkspaceStore((s) =>
    s.sheets.find((item) => item.sheetId === (s.modalSheetId ?? s.activeSheetId))
  );
  const modalInstance = useWorkspaceStore((s) => s.modalInstance);
  const closeModalIfCurrent = useWorkspaceStore((s) => s.closeModalIfCurrent);
  const setActiveSheetId = useWorkspaceStore((s) => s.setActiveSheetId);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const requestScrollTo = useWorkspaceStore((s) => s.requestScrollTo);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const setHeavyOpPrompt = useWorkspaceStore((s) => s.setHeavyOpPrompt);

  const [query, setQuery] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [colId, setColId] = useState<string>("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [matches, setMatches] = useState<FindMatch[]>([]);
  const [cursor, setCursor] = useState(0);
  const [busy, setBusy] = useState(false);
  const findSeqRef = useRef(0);

  useLayoutEffect(() => {
    findSeqRef.current++;
    setMatches([]);
    setCursor(0);
    setBusy(false);
  }, [query, colId, caseSensitive]);

  if (!sheet) return null;
  const targetSheetId = modalSheetId ?? sheet.sheetId;

  const handleFind = async () => {
    if (busy || !query) return;
    const instance = modalInstance;
    const seq = ++findSeqRef.current;
    const isCurrent = () => {
      const state = useWorkspaceStore.getState();
      return seq === findSeqRef.current &&
        state.modalInstance === instance &&
        state.activeModal === "findReplace" &&
        state.modalSheetId === targetSheetId &&
        state.sheets.some((s) => s.sheetId === targetSheetId);
    };
    setBusy(true);
    try {
      const list = await api.findMatches(
        targetSheetId,
        query,
        colId || null,
        caseSensitive,
        200
      );
      if (!isCurrent()) return;
      setMatches(list);
      setCursor(0);
      if (list.length > 0) {
        if (useWorkspaceStore.getState().activeSheetId !== targetSheetId) {
          setActiveSheetId(targetSheetId);
        }
        requestScrollTo(list[0].viewRow, list[0].colIndex);
      } else {
        pushToast("info", "未找到匹配项");
      }
    } catch (e) {
      if (isCurrent()) pushToast("error", formatError(e).message);
    } finally {
      if (isCurrent()) setBusy(false);
    }
  };

  const jumpTo = (nextIdx: number) => {
    if (matches.length === 0) return;
    const wrapped = (nextIdx + matches.length) % matches.length;
    setCursor(wrapped);
    if (useWorkspaceStore.getState().activeSheetId !== targetSheetId) {
      setActiveSheetId(targetSheetId);
    }
    requestScrollTo(matches[wrapped].viewRow, matches[wrapped].colIndex);
  };

  const handleReplaceAll = () => {
    if (!query) return;
    const instance = modalInstance;
    const doReplace = async () => {
      try {
        const res = await api.replaceAll(
          sheet.sheetId,
          query,
          replaceText,
          colId || null,
          caseSensitive
        );
        upsertSheet(res.sheet);
        pushToast("success", `批量替换完成，共替换 ${res.replacedCount.toLocaleString()} 个单元格`);
        setMatches([]);
      } catch (e) {
        pushToast("error", formatError(e).message);
      }
    };

    if (sheet.hasActiveView) {
      setHeavyOpPrompt({
        title: "当前处于筛选/排序视图",
        description: `清除筛选后将在工作表「${sheet.alias}」的完整物理表中替换。若只需替换筛选结果，请先提取到新表。`,
        isActiveViewBlock: true,
        onConfirm: async () => {
          upsertSheet(await api.clearView(sheet.sheetId));
          await doReplace();
        },
        onExtractNewSheet: async () => {
          const mat = await api.materializeView(sheet.sheetId);
          upsertSheet(mat, true);
          closeModalIfCurrent(instance);
          pushToast("info", `已提取新表「${mat.alias}」，请重新打开查找替换（Ctrl+F）`);
        },
      });
      return;
    }

    setHeavyOpPrompt({
      title: "批量查找替换",
      description: `将在工作表「${sheet.alias}」的${colId ? "所选文本列" : "全部文本(VARCHAR)列"}中把 "${query}" 替换为 "${replaceText}"，此操作不可撤销，是否继续？`,
      onConfirm: doReplace,
    });
  };

  return (
    <ModalShell
      open
      onClose={() => {
        if (!busy) closeModalIfCurrent(modalInstance);
      }}
      eyebrow="FIND & REPLACE"
      maxWidthClassName="max-w-xl"
    >
      <div className="max-h-[calc(100vh-5rem)] overflow-y-auto p-4 space-y-3 text-[12.5px]">
        <h2 className="font-medium break-all">查找与替换 · 工作表「{sheet.alias}」</h2>
        <div className="space-y-2">
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter") void handleFind();
            }}
            placeholder="查找内容"
            className="swiss-field w-full h-8 rounded-[3px] px-2.5 text-[12.5px]"
          />
          <input
            value={replaceText}
            onChange={(e) => setReplaceText(e.target.value)}
            placeholder="替换为（仅作用于文本列）"
            className="swiss-field w-full h-8 rounded-[3px] px-2.5 text-[12.5px]"
          />

          <div className="flex items-center gap-2.5 min-w-0">
            <select
              value={colId}
              onChange={(e) => setColId(e.target.value)}
              className="swiss-field flex-1 min-w-0 h-8 rounded-[3px] px-2 text-[12.5px]"
            >
              <option value="">全部列</option>
              {sheet.columns.map((c) => (
                <option key={c.colId} value={c.colId}>
                  {c.name} [{c.dataType}]
                </option>
              ))}
            </select>
            <label className="inline-flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap text-xs">
              <input
                type="checkbox"
                checked={caseSensitive}
                onChange={(e) => setCaseSensitive(e.target.checked)}
              />
              <span>区分大小写</span>
            </label>
          </div>
        </div>

        <div className="flex items-center justify-between pt-1">
          <div className="flex items-center gap-1.5">
            <button
              onClick={handleFind}
              disabled={busy || !query}
              className="swiss-btn-primary px-3.5 h-8 rounded-[3px] text-xs font-medium cursor-pointer disabled:opacity-40"
            >
              查找
            </button>
            {matches.length > 0 && (
              <>
                <button
                  onClick={() => jumpTo(cursor - 1)}
                  className="swiss-btn-secondary w-7 h-7 rounded-[3px] flex items-center justify-center cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="font-mono tabular-nums text-xs px-1">
                  {cursor + 1}/{matches.length}
                </span>
                <button
                  onClick={() => jumpTo(cursor + 1)}
                  className="swiss-btn-secondary w-7 h-7 rounded-[3px] flex items-center justify-center cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </>
            )}
          </div>

          <button
            onClick={handleReplaceAll}
            disabled={busy || !query}
            className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-xs font-medium cursor-pointer disabled:opacity-40"
          >
            全部替换
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
