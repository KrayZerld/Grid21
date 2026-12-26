import React, { useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { api } from "../../api/tauri";
import { ModalShell, SwissSelect } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import {
  formatError,
  type JoinBringCol,
  type JoinKeyPair,
  type JoinRequest,
} from "../../types/grid";
import { ModalFieldPicker } from "./ModalFieldPicker";

interface KeyPairRow extends JoinKeyPair {
  uid: number;
}

export const VlookupModal: React.FC = () => {
  const sheets = useWorkspaceStore((s) => s.sheets);
  const activeSheetId = useWorkspaceStore((s) => s.modalSheetId);
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const instance = useWorkspaceStore((s) => s.modalInstance);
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
  const [selectedBringIds, setSelectedBringIds] = useState<Set<string>>(() => new Set());
  const [running, setRunning] = useState(false);

  const hasTypeMismatch = useMemo(() => {
    if (!leftSheet || !rightSheet) return false;
    return keys.some((k) => {
      const lc = leftSheet.columns.find((c) => c.colId === k.leftColId);
      const rc = rightSheet.columns.find((c) => c.colId === k.rightColId);
      return lc && rc && lc.dataType !== rc.dataType;
    });
  }, [keys, leftSheet, rightSheet]);

  const rightFieldItems = useMemo(
    () =>
      (rightSheet?.columns ?? []).map((c) => ({
        id: c.colId,
        name: c.name,
        dataType: c.dataType,
      })),
    [rightSheet]
  );

  const toggleBring = (colId: string) => {
    setSelectedBringIds((prev) => {
      const next = new Set(prev);
      if (next.has(colId)) next.delete(colId);
      else next.add(colId);
      return next;
    });
  };

  const selectAllBring = () => {
    if (!rightSheet) return;
    setSelectedBringIds(new Set(rightSheet.columns.map((c) => c.colId)));
  };

  const handleRun = async () => {
    const selectedBring: JoinBringCol[] = (rightSheet?.columns ?? [])
      .filter((c) => selectedBringIds.has(c.colId))
      .map((c) => ({ rightColId: c.colId, outputName: c.name }));
    if (selectedBring.length === 0) {
      pushToast("warning", "请至少勾选一个输出字段");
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
      upsertSheet(res.sheet, useWorkspaceStore.getState().modalInstance === instance);
      pushToast(
        "success",
        `关联完成：共 ${res.totalRows.toLocaleString()} 行，匹配 ${res.matchedRows.toLocaleString()} 行，未匹配 ${res.unmatchedRows.toLocaleString()} 行（${res.elapsedMs.toFixed(
          0
        )} ms）`
      );
      useWorkspaceStore.getState().closeModalIfCurrent(instance);
    } catch (e) {
      pushToast("error", formatError(e).message);
    } finally {
      setRunning(false);
    }
  };

  return (
    <ModalShell
      open
      onClose={() => {
        if (!running) setActiveModal(null);
      }}
      eyebrow="JOIN · VLOOKUP"
      maxWidthClassName="max-w-3xl"
    >
      <div className="flex flex-col max-h-[calc(100vh-5rem)]">
        <div className="p-5 space-y-4 overflow-y-auto text-[13px]">
          {/* 选择左右表 */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="font-medium opacity-85">主表（左表）</div>
              <SwissSelect
                ariaLabel="主表（左表）"
                value={leftId}
                onChange={(id) => {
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
                options={sheets.map((s) => ({ value: s.sheetId, label: s.alias }))}
                disabled={running}
                className="w-full"
              />
            </div>

            <div className="space-y-1.5">
              <div className="font-medium opacity-85">查找表（右表）</div>
              <SwissSelect
                ariaLabel="查找表（右表）"
                value={rightId}
                onChange={(id) => {
                  setRightId(id);
                  setSelectedBringIds(new Set());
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
                options={sheets.map((s) => ({ value: s.sheetId, label: s.alias }))}
                disabled={running}
                className="w-full"
              />
            </div>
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
                  type="button"
                  onClick={() => {
                    const nextMode = m.id as JoinRequest["mode"];
                    setMode(nextMode);
                    if (nextMode !== "vlookup" && outputMode === "append_left") {
                      setOutputMode("new_sheet");
                    }
                  }}
                  className={`px-3 h-8 rounded-[3px] border cursor-pointer text-xs font-medium transition-colors ${
                    mode === m.id
                      ? "border-[var(--swiss-accent)] bg-[var(--swiss-accent-soft)] text-[var(--grid-accent-ink)]"
                      : "border-[var(--swiss-rule)] bg-[var(--swiss-bg)] text-[var(--swiss-ink)] hover:bg-[var(--swiss-hover)]"
                  }`}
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
                data-tooltip="添加关联键"
                data-tooltip-side="top"
                className="swiss-btn-secondary w-7 h-7 rounded-[3px] inline-flex items-center justify-center cursor-pointer"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>
            {keys.map((k) => (
              <div key={k.uid} className="flex items-center gap-2">
                <SwissSelect
                  ariaLabel="左表关联列"
                  value={k.leftColId}
                  onChange={(val) =>
                    setKeys((prev) =>
                      prev.map((item) =>
                        item.uid === k.uid ? { ...item, leftColId: val } : item
                      )
                    )
                  }
                  options={(leftSheet?.columns ?? []).map((c) => ({
                    value: c.colId,
                    label: `${c.name} [${c.dataType}]`,
                  }))}
                  disabled={running}
                  className="flex-1 min-w-0"
                />
                <span className="font-mono font-bold opacity-60">=</span>
                <SwissSelect
                  ariaLabel="右表关联列"
                  value={k.rightColId}
                  onChange={(val) =>
                    setKeys((prev) =>
                      prev.map((item) =>
                        item.uid === k.uid ? { ...item, rightColId: val } : item
                      )
                    )
                  }
                  options={(rightSheet?.columns ?? []).map((c) => ({
                    value: c.colId,
                    label: `${c.name} [${c.dataType}]`,
                  }))}
                  disabled={running}
                  className="flex-1 min-w-0"
                />
                {keys.length > 1 && (
                  <button
                    type="button"
                    aria-label="删除关联键"
                    onClick={() => setKeys((prev) => prev.filter((item) => item.uid !== k.uid))}
                    className="w-8 h-8 rounded-[3px] flex items-center justify-center hover:text-[var(--swiss-danger)] hover:bg-[var(--swiss-active)] cursor-pointer shrink-0"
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

          {/* 输出字段 */}
          <ModalFieldPicker
            label="输出字段"
            items={rightFieldItems}
            selectedIds={selectedBringIds}
            search={bringSearch}
            onSearchChange={setBringSearch}
            onToggle={toggleBring}
            onSelectAll={selectAllBring}
            onClearAll={() => setSelectedBringIds(new Set())}
            disabled={running}
          />

          {/* 输出方式 */}
          <div className="grid grid-cols-2 gap-3 pt-1">
            <div className="space-y-1.5">
              <div className="font-medium opacity-85">输出方式</div>
              <SwissSelect
                ariaLabel="输出方式"
                value={outputMode}
                onChange={setOutputMode}
                options={[
                  { value: "new_sheet" as const, label: "生成新建表" },
                  {
                    value: "append_left" as const,
                    label: "追加当前表（仅 VLOOKUP 严格去重模式）",
                    disabled: mode !== "vlookup",
                  },
                ]}
                disabled={running}
                className="w-full"
              />
            </div>
            {outputMode === "new_sheet" && (
              <label className="space-y-1.5">
                <div className="font-medium opacity-85">新表名称</div>
                <input
                  value={outputName}
                  onChange={(e) => setOutputName(e.target.value)}
                  placeholder={`${leftSheet?.alias ?? "sheet"}_join`}
                  className="swiss-field w-full h-8 rounded-[3px] px-2.5 text-[12.5px]"
                />
              </label>
            )}
          </div>
        </div>

        <div
          className="px-5 py-3 border-t flex items-center justify-end gap-2"
          style={{ borderColor: "var(--swiss-rule)" }}
        >
          <button
            disabled={running}
            onClick={() => setActiveModal(null)}
            className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer"
          >
            取消
          </button>
          <button
            onClick={handleRun}
            disabled={running}
            className="swiss-btn-primary px-4 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer disabled:opacity-50"
          >
            {running ? "关联中..." : "确认"}
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
