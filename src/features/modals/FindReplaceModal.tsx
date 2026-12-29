import React, { useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { api } from "../../api/tauri";
import { ModalShell, SwissSelect, SwissSwitch } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type FindMatch } from "../../types/grid";

const ALL_SHEETS_VALUE = "__ALL_SHEETS__";
const MAX_TOTAL_MATCHES = 200;

interface SheetFindMatch extends FindMatch {
  sheetId: string;
  sheetAlias: string;
}

export const FindReplaceModal: React.FC = () => {
  const sheets = useWorkspaceStore((s) => s.sheets);
  const activeSheetId = useWorkspaceStore((s) => s.activeSheetId);
  const modalSheetId = useWorkspaceStore((s) => s.modalSheetId);
  const modalInstance = useWorkspaceStore((s) => s.modalInstance);
  const closeModalIfCurrent = useWorkspaceStore((s) => s.closeModalIfCurrent);
  const setActiveSheetId = useWorkspaceStore((s) => s.setActiveSheetId);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const requestScrollTo = useWorkspaceStore((s) => s.requestScrollTo);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const setHeavyOpPrompt = useWorkspaceStore((s) => s.setHeavyOpPrompt);

  const [scopeSheetId, setScopeSheetId] = useState<string>(
    () => modalSheetId ?? activeSheetId ?? sheets[0]?.sheetId ?? ALL_SHEETS_VALUE
  );
  const [query, setQuery] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [matches, setMatches] = useState<SheetFindMatch[]>([]);
  const [cursor, setCursor] = useState(0);
  const [busy, setBusy] = useState(false);
  const findSeqRef = useRef(0);

  const scopeClosed = scopeSheetId !== ALL_SHEETS_VALUE &&
    !sheets.some((s) => s.sheetId === scopeSheetId);
  const resolvedScopeId = scopeClosed ? ALL_SHEETS_VALUE : scopeSheetId;
  useLayoutEffect(() => {
    if (!scopeClosed) return;
    setScopeSheetId(ALL_SHEETS_VALUE);
    pushToast("info", "原目标表已关闭，查找范围已切换为所有表，全部替换已禁用");
  }, [scopeClosed, pushToast]);

  const isAllSheets = resolvedScopeId === ALL_SHEETS_VALUE;
  const selectedSheet = isAllSheets
    ? null
    : sheets.find((s) => s.sheetId === resolvedScopeId) ?? null;

  useLayoutEffect(() => {
    findSeqRef.current++;
    setMatches([]);
    setCursor(0);
    setBusy(false);
  }, [query, resolvedScopeId, caseSensitive]);

  if (sheets.length === 0) return null;

  const focusMatch = (match: SheetFindMatch) => {
    const state = useWorkspaceStore.getState();
    if (!state.sheets.some((s) => s.sheetId === match.sheetId)) {
      pushToast("warning", `表「${match.sheetAlias}」已关闭`);
      return;
    }
    if (state.activeSheetId !== match.sheetId) {
      setActiveSheetId(match.sheetId);
    }
    requestScrollTo(match.viewRow, match.colIndex);
  };

  const handleFind = async () => {
    if (busy || !query) return;
    const instance = modalInstance;
    const seq = ++findSeqRef.current;
    const isCurrent = () => {
      const state = useWorkspaceStore.getState();
      return (
        seq === findSeqRef.current &&
        state.modalInstance === instance &&
        state.activeModal === "findReplace"
      );
    };

    const targetSheets = isAllSheets
      ? [...sheets]
      : selectedSheet
      ? [selectedSheet]
      : [];
    if (targetSheets.length === 0) return;

    setBusy(true);
    try {
      const isOpen = (id: string) => useWorkspaceStore.getState().sheets.some((s) => s.sheetId === id);
      let collected: SheetFindMatch[] = [];
      for (const target of targetSheets) {
        if (!isCurrent()) return;
        if (!isOpen(target.sheetId)) continue;
        if (collected.length >= MAX_TOTAL_MATCHES) break;
        let list: FindMatch[];
        try {
          // 等待期间前面的表可能被关闭，当前表需能独立补足全部名额。
          list = await api.findMatches(target.sheetId, query, null, caseSensitive, MAX_TOTAL_MATCHES);
        } catch (e) {
          if (!isCurrent()) return;
          const { code } = formatError(e);
          if (!isOpen(target.sheetId) || code === "SHEET_NOT_FOUND" || code === "SheetNotFound") continue;
          throw e;
        }
        if (!isCurrent()) return;
        collected = collected.filter((match) => isOpen(match.sheetId));
        if (!isOpen(target.sheetId)) continue;
        for (const item of list) {
          collected.push({ ...item, sheetId: target.sheetId, sheetAlias: target.alias });
          if (collected.length >= MAX_TOTAL_MATCHES) break;
        }
      }
      if (!isCurrent()) return;
      collected = collected.filter((match) => isOpen(match.sheetId));
      setMatches(collected);
      setCursor(0);
      if (collected.length > 0) {
        focusMatch(collected[0]);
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
    focusMatch(matches[wrapped]);
  };

  const handleReplaceAll = () => {
    if (!query || isAllSheets || !selectedSheet) return;
    const targetSheet = selectedSheet;
    const instance = modalInstance;
    const doReplace = async () => {
      try {
        const res = await api.replaceAll(
          targetSheet.sheetId,
          query,
          replaceText,
          null,
          caseSensitive
        );
        upsertSheet(res.sheet);
        pushToast(
          "success",
          `批量替换完成，共替换 ${res.replacedCount.toLocaleString()} 个单元格`
        );
        setMatches([]);
      } catch (e) {
        pushToast("error", formatError(e).message);
      }
    };

    if (targetSheet.hasActiveView) {
      setHeavyOpPrompt({
        title: "当前处于筛选/排序视图",
        description: `清除筛选后将在表「${targetSheet.alias}」的完整物理表中替换。若只需替换筛选结果，请先提取到新表。`,
        isActiveViewBlock: true,
        onConfirm: async () => {
          upsertSheet(await api.clearView(targetSheet.sheetId));
          await doReplace();
        },
        onExtractNewSheet: async () => {
          const mat = await api.materializeView(targetSheet.sheetId);
          upsertSheet(mat, true);
          closeModalIfCurrent(instance);
          pushToast(
            "info",
            `已提取新表「${mat.alias}」，请重新打开查找替换（Ctrl+F）`
          );
        },
      });
      return;
    }

    setHeavyOpPrompt({
      title: "批量查找替换",
      description: `将在表「${targetSheet.alias}」的全部文本(VARCHAR)列中把 "${query}" 替换为 "${replaceText}"，此操作不可撤销，是否继续？`,
      onConfirm: doReplace,
    });
  };

  const currentMatch = matches[cursor] ?? null;

  return (
    <ModalShell
      open
      onClose={() => {
        if (!busy) closeModalIfCurrent(modalInstance);
      }}
      eyebrow="FIND & REPLACE"
      maxWidthClassName="max-w-xl"
    >
      <div className="flex flex-col max-h-[calc(100vh-5rem)]">
        <div className="px-5 py-4 divide-y divide-[var(--swiss-rule)] overflow-y-auto text-[12.5px]">
          <section className="pb-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
              <span>01 · QUERY</span>
              <span className="tracking-[0.12em] tabular-nums">
                {matches.length > 0 ? `${cursor + 1} / ${matches.length} MATCHES` : "TEXT SEARCH"}
              </span>
            </div>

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
                placeholder={
                  isAllSheets
                    ? "选择具体表后可执行全部替换"
                    : "替换为（仅作用于文本列）"
                }
                disabled={isAllSheets}
                className="swiss-field w-full h-8 rounded-[3px] px-2.5 text-[12.5px] disabled:opacity-50"
              />
            </div>
          </section>

          <section className="pt-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
              <span>02 · SCOPE</span>
              <span className="tracking-[0.12em]">
                {caseSensitive ? "CASE SENSITIVE" : "CASE INSENSITIVE"}
              </span>
            </div>

            <div className="flex items-center gap-3 min-w-0">
              <SwissSelect
                ariaLabel="选择查找范围表"
                size="sm"
                value={resolvedScopeId}
                onChange={setScopeSheetId}
                options={[
                  { value: ALL_SHEETS_VALUE, label: `所有表 (${sheets.length})` },
                  ...sheets.map((s) => ({ value: s.sheetId, label: s.alias })),
                ]}
                disabled={busy}
                className="flex-1 min-w-0"
              />
              <div className="shrink-0 flex items-center gap-2">
                <span className="text-xs text-[var(--swiss-ink-secondary)]">区分大小写</span>
                <SwissSwitch
                  checked={caseSensitive}
                  onToggle={() => setCaseSensitive((v) => !v)}
                  ariaLabel="区分大小写"
                />
              </div>
            </div>
          </section>
        </div>

        <div
          className="px-5 py-3 border-t flex items-center justify-between gap-2"
          style={{ borderColor: "var(--swiss-rule)" }}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={handleFind}
              disabled={busy || !query}
              className="swiss-btn-primary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer disabled:opacity-40 shrink-0"
            >
              查找
            </button>
            {matches.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => jumpTo(cursor - 1)}
                  aria-label="上一处匹配"
                  data-tooltip="上一处匹配"
                  className="swiss-btn-secondary w-7 h-7 rounded-[3px] flex items-center justify-center cursor-pointer shrink-0"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="font-mono tabular-nums text-xs px-1 shrink-0">
                  {cursor + 1}/{matches.length}
                </span>
                <button
                  type="button"
                  onClick={() => jumpTo(cursor + 1)}
                  aria-label="下一处匹配"
                  data-tooltip="下一处匹配"
                  className="swiss-btn-secondary w-7 h-7 rounded-[3px] flex items-center justify-center cursor-pointer shrink-0"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
                {isAllSheets && currentMatch && (
                  <span
                    className="truncate max-w-36 px-1.5 py-0.5 rounded-[3px] text-[11px] bg-[var(--swiss-surface-alt)] text-[var(--swiss-ink-secondary)]"
                    data-tooltip={`命中所在表：${currentMatch.sheetAlias}`}
                  >
                    {currentMatch.sheetAlias}
                  </span>
                )}
              </>
            )}
          </div>

          <button
            type="button"
            onClick={handleReplaceAll}
            disabled={busy || !query || isAllSheets}
            data-tooltip={
              isAllSheets ? "请先选择具体表再执行全部替换" : undefined
            }
            className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer disabled:opacity-40 shrink-0"
          >
            全部替换
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
