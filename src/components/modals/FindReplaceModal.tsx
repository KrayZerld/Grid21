import React, { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type FindMatch } from "../../types/grid";

export const FindReplaceModal: React.FC = () => {
  const activeSheetId = useWorkspaceStore((s) => s.activeSheetId);
  const sheet = useWorkspaceStore((s) =>
    s.sheets.find((item) => item.sheetId === s.activeSheetId)
  );
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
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

  // 切换工作表时清空旧表匹配结果与列筛选，防止跳转到错误坐标
  useEffect(() => {
    setMatches([]);
    setCursor(0);
    setColId("");
  }, [activeSheetId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setActiveModal(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setActiveModal]);

  if (!sheet) return null;

  const handleFind = async () => {
    if (!query) return;
    setBusy(true);
    try {
      const list = await api.findMatches(
        sheet.sheetId,
        query,
        colId || null,
        caseSensitive,
        200
      );
      setMatches(list);
      setCursor(0);
      if (list.length > 0) {
        requestScrollTo(list[0].viewRow, list[0].colIndex);
      } else {
        pushToast("info", "未找到匹配项");
      }
    } catch (e) {
      pushToast("error", formatError(e).message);
    } finally {
      setBusy(false);
    }
  };

  const jumpTo = (nextIdx: number) => {
    if (matches.length === 0) return;
    const wrapped = (nextIdx + matches.length) % matches.length;
    setCursor(wrapped);
    requestScrollTo(matches[wrapped].viewRow, matches[wrapped].colIndex);
  };

  const handleReplaceAll = () => {
    if (!query) return;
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
        description: "批量查找替换面向完整物理表。请先清除筛选或先提取筛选结果到新表。",
        isActiveViewBlock: true,
        onConfirm: async () => {
          upsertSheet(await api.clearView(sheet.sheetId));
          await doReplace();
        },
        onExtractNewSheet: async () => {
          const mat = await api.materializeView(sheet.sheetId);
          upsertSheet(mat, true);
          pushToast("info", `已提取新表「${mat.alias}」，请重新点击全部替换`);
        },
      });
      return;
    }

    setHeavyOpPrompt({
      title: "批量查找替换",
      description: `将在${colId ? "所选文本列" : "全部文本(VARCHAR)列"}中把 "${query}" 替换为 "${replaceText}"，此操作不可撤销，是否继续？`,
      onConfirm: doReplace,
    });
  };

  return (
    <div
      className="fixed right-5 top-14 z-50 w-[400px] rounded-2xl border shadow-2xl p-4 space-y-3 text-[13px]"
      style={{
        backgroundColor: "var(--md-surface-container-low)",
        borderColor: "var(--grid-line)",
      }}
    >
      <div className="flex items-center justify-between">
        <span className="font-semibold text-[14px]">查找与替换</span>
        <button
          onClick={() => setActiveModal(null)}
          className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-[var(--md-surface-container-highest)] transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="space-y-2.5">
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void handleFind();
          }}
          placeholder="查找内容"
          className="g21-field w-full h-9 rounded-lg px-3 text-[13px]"
        />
        <input
          value={replaceText}
          onChange={(e) => setReplaceText(e.target.value)}
          placeholder="替换为（仅作用于文本列）"
          className="g21-field w-full h-9 rounded-lg px-3 text-[13px]"
        />

        <div className="flex items-center gap-2.5 min-w-0">
          <select
            value={colId}
            onChange={(e) => setColId(e.target.value)}
            className="g21-field flex-1 min-w-0 h-9 rounded-lg px-2.5 text-[13px]"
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
            className="px-4 h-8 rounded-full text-[13px] font-medium cursor-pointer disabled:opacity-40 hover:brightness-105 transition-all"
            style={{
              backgroundColor: "var(--md-primary)",
              color: "var(--md-on-primary)",
            }}
          >
            查找
          </button>
          {matches.length > 0 && (
            <>
              <button
                onClick={() => jumpTo(cursor - 1)}
                className="w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer hover:bg-[var(--md-surface-container-highest)]"
                style={{ backgroundColor: "var(--md-surface-container-high)" }}
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="font-mono text-xs px-1">
                {cursor + 1}/{matches.length}
              </span>
              <button
                onClick={() => jumpTo(cursor + 1)}
                className="w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer hover:bg-[var(--md-surface-container-highest)]"
                style={{ backgroundColor: "var(--md-surface-container-high)" }}
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </>
          )}
        </div>

        <button
          onClick={handleReplaceAll}
          disabled={!query}
          className="px-4 h-8 rounded-full text-[13px] font-medium cursor-pointer disabled:opacity-40 hover:brightness-105 transition-all"
          style={{
            backgroundColor: "var(--md-secondary-container)",
            color: "var(--md-on-secondary-container)",
          }}
        >
          全部替换
        </button>
      </div>
    </div>
  );
};
