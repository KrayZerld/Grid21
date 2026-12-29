import React, { useMemo, useState } from "react";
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
import { ModalOutputSection } from "./ModalOutputSection";
import { ModalRuleList, ModalRuleRow } from "./ModalRuleList";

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
  const castKeysAsText = useWorkspaceStore((s) => s.joinCastKeysAsText);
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
      maxWidthClassName="max-w-4xl"
    >
      <div className="flex flex-col max-h-[calc(100vh-5rem)]">
        <div className="grid grid-cols-1 lg:grid-cols-12 overflow-y-auto text-[12.5px]">
          {/* 左栏：01 · TABLES / 02 · MODE / 03 · JOIN KEYS */}
          <div className="lg:col-span-6 px-5 py-4 lg:pr-6 lg:border-r lg:border-[var(--swiss-rule)] divide-y divide-[var(--swiss-rule)]">
            {/* 01 · TABLES */}
            <section className="pb-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
                <span>01 · TABLES</span>
                <span className="tracking-[0.12em]">LEFT → RIGHT</span>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-[var(--swiss-ink-secondary)]">
                    主表（左表）
                  </div>
                  <SwissSelect
                    ariaLabel="主表（左表）"
                    size="sm"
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
                  <div className="text-xs font-medium text-[var(--swiss-ink-secondary)]">
                    查找表（右表）
                  </div>
                  <SwissSelect
                    ariaLabel="查找表（右表）"
                    size="sm"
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
            </section>

            {/* 02 · MODE */}
            <section className="py-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
                <span>02 · MODE</span>
                <span className="tracking-[0.12em]">{mode.toUpperCase()}</span>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {[
                  { id: "vlookup", label: "VLOOKUP" },
                  { id: "left", label: "LEFT JOIN" },
                  { id: "inner", label: "INNER JOIN" },
                  { id: "right", label: "RIGHT JOIN" },
                  { id: "full", label: "FULL OUTER" },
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
                    className={`px-2.5 h-7.5 rounded-[3px] border cursor-pointer font-mono text-[11px] font-medium transition-colors ${
                      mode === m.id
                        ? "border-[var(--swiss-accent)] bg-[var(--swiss-accent-soft)] text-[var(--grid-accent-ink)]"
                        : "border-[var(--swiss-rule)] bg-[var(--swiss-surface)] text-[var(--swiss-ink)] hover:bg-[var(--swiss-hover)]"
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </section>

            {/* 03 · JOIN KEYS */}
            <section className="pt-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
                <span>03 · JOIN KEYS</span>
                <span className="tracking-[0.12em] tabular-nums">
                  {castKeysAsText || hasTypeMismatch ? "TEXT COMPAT" : `${keys.length} PAIRS`}
                </span>
              </div>

              <ModalRuleList
                title="关联键"
                rowCount={keys.length}
                addTooltip="添加关联键"
                addDisabled={running}
                onAdd={() =>
                  setKeys((prev) => [
                    ...prev,
                    {
                      uid: nextKeyUidRef.current++,
                      leftColId: leftSheet?.columns[0]?.colId ?? "",
                      rightColId: rightSheet?.columns[0]?.colId ?? "",
                    },
                  ])
                }
              >
                {keys.map((k) => (
                  <ModalRuleRow
                    key={k.uid}
                    onRemove={
                      keys.length > 1
                        ? () => setKeys((prev) => prev.filter((item) => item.uid !== k.uid))
                        : undefined
                    }
                    removeDisabled={running}
                    removeLabel="删除关联键"
                  >
                    <SwissSelect
                      ariaLabel="左表关联列"
                      size="sm"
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
                    <span className="font-mono font-bold text-xs opacity-60 shrink-0">=</span>
                    <SwissSelect
                      ariaLabel="右表关联列"
                      size="sm"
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
                  </ModalRuleRow>
                ))}
              </ModalRuleList>
            </section>
          </div>

          {/* 右栏：04 · BRING FIELDS / 05 · OUTPUT */}
          <div className="lg:col-span-6 px-5 py-4 lg:pl-6 border-t lg:border-t-0 border-[var(--swiss-rule)] flex flex-col justify-between gap-4">
            <section className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
                <span>04 · BRING FIELDS</span>
                <span className="tracking-[0.12em] tabular-nums">
                  {selectedBringIds.size} / {rightFieldItems.length}
                </span>
              </div>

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
            </section>

            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
                <span>05 · OUTPUT</span>
                <span className="tracking-[0.12em]">
                  {outputMode === "new_sheet" ? "NEW SHEET" : "APPEND"}
                </span>
              </div>

              <ModalOutputSection
                mode={outputMode}
                modeOptions={[
                  { value: "new_sheet", label: "输出为新表" },
                  {
                    value: "append_left",
                    label: "追加当前表",
                    disabled: mode !== "vlookup",
                  },
                ]}
                onModeChange={setOutputMode}
                showNewSheetName={outputMode === "new_sheet"}
                outputName={outputName}
                onOutputNameChange={setOutputName}
                outputNamePlaceholder={`${leftSheet?.alias ?? "sheet"}_join`}
                disabled={running}
              />
            </section>
          </div>
        </div>

        <div
          className="px-5 py-3 border-t flex items-center justify-end gap-2"
          style={{ borderColor: "var(--swiss-rule)" }}
        >
          <button
            type="button"
            disabled={running}
            onClick={() => setActiveModal(null)}
            className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleRun}
            disabled={running}
            className="swiss-btn-primary px-4 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer disabled:opacity-50"
          >
            {running ? "处理中..." : "确认"}
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
