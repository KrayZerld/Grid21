import React, { useMemo, useState } from "react";
import { Plus, Search, Trash2, X } from "lucide-react";
import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import {
  formatError,
  type JoinBringCol,
  type JoinKeyPair,
  type JoinRequest,
} from "../../types/grid";
import { Tooltip } from "../common/Tooltip";

interface KeyPairRow extends JoinKeyPair {
  uid: number;
}

export const VlookupModal: React.FC = () => {
  const sheets = useWorkspaceStore((s) => s.sheets);
  const activeSheetId = useWorkspaceStore((s) => s.activeSheetId);
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const pushToast = useWorkspaceStore((s) => s.pushToast);

  const [leftId, setLeftId] = useState(activeSheetId ?? sheets[0]?.sheetId ?? "");
  const [rightId, setRightId] = useState(
    sheets.find((s) => s.sheetId !== leftId)?.sheetId ?? leftId
  );

  const leftSheet = sheets.find((s) => s.sheetId === leftId);
  const rightSheet = sheets.find((s) => s.sheetId === rightId);

  const [mode, setMode] = useState<JoinRequest["mode"]>("vlookup");
  const [outputMode, setOutputMode] =
    useState<JoinRequest["outputMode"]>("new_sheet");
  const [castKeysAsText, setCastKeysAsText] = useState(false);
  const [outputName, setOutputName] = useState("");
  const [bringSearch, setBringSearch] = useState("");
  const nextKeyUidRef = React.useRef(2);
  const [keys, setKeys] = useState<KeyPairRow[]>(() => [
    {
      uid: 1,
      leftColId: leftSheet?.columns[0]?.colId ?? "",
      rightColId: rightSheet?.columns[0]?.colId ?? "",
    },
  ]);
  const [bringCols, setBringCols] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);

  const hasTypeMismatch = useMemo(() => {
    if (!leftSheet || !rightSheet) return false;
    return keys.some((k) => {
      const lc = leftSheet.columns.find((c) => c.colId === k.leftColId);
      const rc = rightSheet.columns.find((c) => c.colId === k.rightColId);
      return lc && rc && lc.dataType !== rc.dataType;
    });
  }, [keys, leftSheet, rightSheet]);

  const filteredRightCols = useMemo(() => {
    const cols = rightSheet?.columns ?? [];
    const q = bringSearch.trim().toLowerCase();
    if (!q) return cols;
    return cols.filter((c) => c.name.toLowerCase().includes(q));
  }, [rightSheet, bringSearch]);

  const toggleBring = (colId: string, defaultName: string) => {
    setBringCols((prev) => {
      const next = { ...prev };
      if (colId in next) delete next[colId];
      else next[colId] = defaultName;
      return next;
    });
  };

  const selectAllBring = () => {
    if (!rightSheet) return;
    const next: Record<string, string> = {};
    for (const c of rightSheet.columns) {
      next[c.colId] = bringCols[c.colId] ?? c.name;
    }
    setBringCols(next);
  };

  const handleRun = async () => {
    const selectedBring: JoinBringCol[] = Object.entries(bringCols).map(
      ([rightColId, outputName]) => ({ rightColId, outputName })
    );
    if (selectedBring.length === 0) {
      pushToast("warning", "请至少勾选一列返回列");
      return;
    }
    setRunning(true);
    try {
      const res = await api.runVlookupJoin({
        leftSheetId: leftId,
        rightSheetId: rightId,
        keys: keys.map(({ leftColId, rightColId }) => ({ leftColId, rightColId })),
        bringCols: selectedBring,
        mode,
        castKeysAsText: castKeysAsText || hasTypeMismatch,
        outputMode,
        outputSheetName: outputName.trim() || null,
      });
      upsertSheet(res.sheet, true);
      pushToast(
        "success",
        `关联完成：共 ${res.totalRows.toLocaleString()} 行，匹配 ${res.matchedRows.toLocaleString()} 行，未匹配 ${res.unmatchedRows.toLocaleString()} 行（${res.elapsedMs.toFixed(
          0
        )} ms）`
      );
      setActiveModal(null);
    } catch (e) {
      pushToast("error", formatError(e).message);
    } finally {
      setRunning(false);
    }
  };

  const selectedCount = Object.keys(bringCols).length;

  return (
    <div className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4">
      <div
        className="w-full max-w-2xl rounded-2xl border shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
        style={{
          backgroundColor: "var(--md-surface-container-low)",
          borderColor: "var(--grid-line)",
        }}
      >
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between gap-3"
          style={{ borderColor: "var(--grid-line)" }}
        >
          <h2 className="text-[15px] font-semibold">多表关联</h2>
          <button
            onClick={() => setActiveModal(null)}
            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-[var(--md-surface-container-highest)] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto text-[13px]">
          {/* 选择左右表 */}
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1.5">
              <div className="font-medium opacity-85">主表（左表）</div>
              <select
                value={leftId}
                onChange={(e) => {
                  const id = e.target.value;
                  setLeftId(id);
                  const ls = sheets.find((s) => s.sheetId === id);
                  setKeys([
                    {
                      uid: nextKeyUidRef.current++,
                      leftColId: ls?.columns[0]?.colId ?? "",
                      rightColId: rightSheet?.columns[0]?.colId ?? "",
                    },
                  ]);
                }}
                className="g21-field w-full h-9 rounded-lg px-2.5 text-[13px]"
              >
                {sheets.map((s) => (
                  <option key={s.sheetId} value={s.sheetId}>
                    {s.alias}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1.5">
              <div className="font-medium opacity-85">查找表（右表）</div>
              <select
                value={rightId}
                onChange={(e) => {
                  const id = e.target.value;
                  setRightId(id);
                  setBringCols({});
                  setBringSearch("");
                  const rs = sheets.find((s) => s.sheetId === id);
                  setKeys([
                    {
                      uid: nextKeyUidRef.current++,
                      leftColId: leftSheet?.columns[0]?.colId ?? "",
                      rightColId: rs?.columns[0]?.colId ?? "",
                    },
                  ]);
                }}
                className="g21-field w-full h-9 rounded-lg px-2.5 text-[13px]"
              >
                {sheets.map((s) => (
                  <option key={s.sheetId} value={s.sheetId}>
                    {s.alias}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* 关联模式 */}
          <div className="space-y-1.5">
            <div className="font-medium opacity-85">关联模式</div>
            <div className="flex flex-wrap gap-1.5">
              {[
                { id: "vlookup", label: "VLOOKUP" },
                { id: "left", label: "LEFT JOIN" },
                { id: "inner", label: "INNER JOIN" },
                { id: "right", label: "RIGHT JOIN" },
                { id: "full", label: "FULL OUTER JOIN" },
              ].map((m) => (
                <button
                  key={m.id}
                  onClick={() => {
                    const nextMode = m.id as JoinRequest["mode"];
                    setMode(nextMode);
                    if (nextMode !== "vlookup" && outputMode === "append_left") {
                      setOutputMode("new_sheet");
                    }
                  }}
                  className="px-3 h-8 rounded-lg border cursor-pointer text-xs font-medium transition-colors"
                  style={{
                    borderColor:
                      mode === m.id ? "var(--md-primary)" : "var(--grid-line)",
                    backgroundColor:
                      mode === m.id
                        ? "var(--md-primary-container)"
                        : "var(--md-surface-container-lowest)",
                    color:
                      mode === m.id
                        ? "var(--md-on-primary-container)"
                        : "var(--md-on-surface)",
                  }}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {/* 关联键 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-medium opacity-85">关联键</span>
              <Tooltip label="添加关联键">
                <button
                  onClick={() =>
                    setKeys((prev) => [
                      ...prev,
                      {
                        uid: nextKeyUidRef.current++,
                        leftColId: leftSheet?.columns[0]?.colId ?? "",
                        rightColId: rightSheet?.columns[0]?.colId ?? "",
                      },
                    ])
                  }
                  className="w-7 h-7 rounded-lg inline-flex items-center justify-center cursor-pointer hover:bg-[var(--md-surface-container-highest)] transition-colors"
                  style={{ backgroundColor: "var(--md-surface-container-high)" }}
                >
                  <Plus className="w-4 h-4" />
                </button>
              </Tooltip>
            </div>
            {keys.map((k) => (
              <div key={k.uid} className="flex items-center gap-2">
                <select
                  value={k.leftColId}
                  onChange={(e) =>
                    setKeys((prev) =>
                      prev.map((item) =>
                        item.uid === k.uid ? { ...item, leftColId: e.target.value } : item
                      )
                    )
                  }
                  className="g21-field flex-1 min-w-0 h-9 rounded-lg px-2.5 text-[13px]"
                >
                  {leftSheet?.columns.map((c) => (
                    <option key={c.colId} value={c.colId}>
                      {c.name} [{c.dataType}]
                    </option>
                  ))}
                </select>
                <span className="font-mono font-bold opacity-60">=</span>
                <select
                  value={k.rightColId}
                  onChange={(e) =>
                    setKeys((prev) =>
                      prev.map((item) =>
                        item.uid === k.uid ? { ...item, rightColId: e.target.value } : item
                      )
                    )
                  }
                  className="g21-field flex-1 min-w-0 h-9 rounded-lg px-2.5 text-[13px]"
                >
                  {rightSheet?.columns.map((c) => (
                    <option key={c.colId} value={c.colId}>
                      {c.name} [{c.dataType}]
                    </option>
                  ))}
                </select>
                {keys.length > 1 && (
                  <button
                    onClick={() => setKeys((prev) => prev.filter((item) => item.uid !== k.uid))}
                    className="w-8 h-8 rounded-lg flex items-center justify-center hover:text-red-500 hover:bg-[var(--md-surface-container-highest)] cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            ))}
            <label className="inline-flex items-center gap-2 pt-0.5 cursor-pointer text-xs opacity-85">
              <input
                type="checkbox"
                checked={castKeysAsText || hasTypeMismatch}
                onChange={(e) => setCastKeysAsText(e.target.checked)}
              />
              <span>
                按文本兼容比较
                {hasTypeMismatch && (
                  <strong className="ml-1 text-amber-500">（键类型不同，已自动启用）</strong>
                )}
              </span>
            </label>
          </div>

          {/* 返回列（支持搜索、全选/清空、双列网格与重命名） */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium opacity-85">
                返回列
                <span className="ml-1.5 text-xs font-mono opacity-55">
                  ({selectedCount}/{rightSheet?.columns.length ?? 0})
                </span>
              </span>
              <div className="flex items-center gap-2">
                {(rightSheet?.columns.length ?? 0) > 8 && (
                  <div className="relative flex items-center">
                    <Search className="w-3.5 h-3.5 opacity-50 absolute left-2 pointer-events-none" />
                    <input
                      value={bringSearch}
                      onChange={(e) => setBringSearch(e.target.value)}
                      placeholder="筛选列..."
                      className="g21-field h-7 w-40 rounded-lg pl-7 pr-2 text-xs"
                    />
                  </div>
                )}
                <button
                  onClick={selectAllBring}
                  className="text-xs opacity-75 hover:opacity-100 hover:underline cursor-pointer"
                >
                  全选
                </button>
                <button
                  onClick={() => setBringCols({})}
                  className="text-xs opacity-75 hover:opacity-100 hover:underline cursor-pointer"
                >
                  清空
                </button>
              </div>
            </div>
            <div
              className="max-h-48 overflow-y-auto rounded-xl border p-2.5 grid grid-cols-2 gap-1.5"
              style={{
                backgroundColor: "var(--md-surface-container-lowest)",
                borderColor: "var(--grid-line)",
              }}
            >
              {filteredRightCols.map((c) => {
                const checked = c.colId in bringCols;
                return (
                  <div
                    key={c.colId}
                    className="flex items-center gap-2 px-2 py-1 rounded-lg transition-colors hover:bg-[var(--md-surface-container-high)]"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleBring(c.colId, c.name)}
                    />
                    {checked ? (
                      <input
                        value={bringCols[c.colId]}
                        onChange={(e) =>
                          setBringCols((prev) => ({ ...prev, [c.colId]: e.target.value }))
                        }
                        placeholder="输出列名"
                        className="g21-field flex-1 min-w-0 h-6 rounded px-1.5 text-xs"
                      />
                    ) : (
                      <span
                        onClick={() => toggleBring(c.colId, c.name)}
                        className="flex-1 min-w-0 truncate cursor-pointer"
                        title={`${c.name} [${c.dataType}]`}
                      >
                        {c.name}
                        <span className="ml-1 opacity-45 font-mono text-[11px]">
                          {c.dataType}
                        </span>
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* 输出方式 */}
          <div className="grid grid-cols-2 gap-3 pt-1">
            <label className="space-y-1.5">
              <div className="font-medium opacity-85">输出方式</div>
              <select
                value={outputMode}
                onChange={(e) =>
                  setOutputMode(e.target.value as JoinRequest["outputMode"])
                }
                className="g21-field w-full h-9 rounded-lg px-2.5 text-[13px]"
              >
                <option value="new_sheet">生成新建表</option>
                <option value="append_left" disabled={mode !== "vlookup"}>
                  追加当前表（仅 VLOOKUP 严格去重模式）
                </option>
              </select>
            </label>
            {outputMode === "new_sheet" && (
              <label className="space-y-1.5">
                <div className="font-medium opacity-85">新表名称</div>
                <input
                  value={outputName}
                  onChange={(e) => setOutputName(e.target.value)}
                  placeholder={`${leftSheet?.alias ?? "sheet"}_join`}
                  className="g21-field w-full h-9 rounded-lg px-2.5 text-[13px]"
                />
              </label>
            )}
          </div>
        </div>

        <div
          className="px-5 py-3 border-t flex items-center justify-end gap-2"
          style={{ borderColor: "var(--grid-line)" }}
        >
          <button
            onClick={() => setActiveModal(null)}
            className="px-4 h-9 rounded-full text-[13px] font-medium cursor-pointer hover:bg-[var(--md-surface-container-highest)] transition-colors"
            style={{ backgroundColor: "var(--md-surface-container-high)" }}
          >
            取消
          </button>
          <button
            onClick={handleRun}
            disabled={running}
            className="px-5 h-9 rounded-full text-[13px] font-semibold cursor-pointer disabled:opacity-50 hover:brightness-105 transition-all"
            style={{
              backgroundColor: "var(--md-primary)",
              color: "var(--md-on-primary)",
            }}
          >
            {running ? "关联中..." : "确认"}
          </button>
        </div>
      </div>
    </div>
  );
};
