import React, { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { api } from "../../api/tauri";
import { ModalShell, SwissSelect, SwissSwitch } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type SheetMeta } from "../../types/grid";

interface KeyPairDraft {
  id: number;
  leftColId: string;
  rightColId: string;
}

interface CompareColDraft {
  id: number;
  leftColId: string;
  rightColId: string;
  label: string;
}

function buildAutoCompareCols(
  left: SheetMeta | undefined,
  right: SheetMeta | undefined,
  keys: KeyPairDraft[],
  startId: number
): { cols: CompareColDraft[]; nextId: number } {
  if (!left || !right) return { cols: [], nextId: startId };
  const leftKeySet = new Set(keys.map((k) => k.leftColId));
  const rightKeySet = new Set(keys.map((k) => k.rightColId));
  const usedRight = new Set<string>();
  const matchedLeft = new Map<string, string>();

  const availLeft = left.columns.filter((c) => !leftKeySet.has(c.colId));
  const availRight = right.columns.filter((c) => !rightKeySet.has(c.colId));

  // 第一轮：优先精确列名 + 同类型匹配，不复用右表列
  for (const lc of availLeft) {
    if (matchedLeft.size >= 50) break;
    const exact = availRight.find(
      (rc) => !usedRight.has(rc.colId) && rc.name === lc.name && rc.dataType === lc.dataType
    );
    if (exact) {
      matchedLeft.set(lc.colId, exact.colId);
      usedRight.add(exact.colId);
    }
  }

  // 第二轮：大小写不敏感匹配，仅在左右两侧该小写名均无歧义（唯一）时才自动配对
  const leftLowerCount = new Map<string, number>();
  for (const lc of availLeft) {
    if (matchedLeft.has(lc.colId)) continue;
    const key = lc.name.toLowerCase();
    leftLowerCount.set(key, (leftLowerCount.get(key) ?? 0) + 1);
  }
  const rightLowerCount = new Map<string, number>();
  for (const rc of availRight) {
    if (usedRight.has(rc.colId)) continue;
    const key = rc.name.toLowerCase();
    rightLowerCount.set(key, (rightLowerCount.get(key) ?? 0) + 1);
  }

  for (const lc of availLeft) {
    if (matchedLeft.size >= 50) break;
    if (matchedLeft.has(lc.colId)) continue;
    const lower = lc.name.toLowerCase();
    if (leftLowerCount.get(lower) !== 1 || rightLowerCount.get(lower) !== 1) continue;
    const ci = availRight.find(
      (rc) =>
        !usedRight.has(rc.colId) &&
        rc.name.toLowerCase() === lower &&
        rc.dataType === lc.dataType
    );
    if (ci) {
      matchedLeft.set(lc.colId, ci.colId);
      usedRight.add(ci.colId);
    }
  }

  const cols: CompareColDraft[] = [];
  let seq = startId;
  for (const lc of availLeft) {
    const rightColId = matchedLeft.get(lc.colId);
    if (rightColId) {
      cols.push({ id: seq++, leftColId: lc.colId, rightColId, label: "" });
    }
  }
  return { cols, nextId: seq };
}

function parseOptionalTolerance(raw: string): { value: number | null; valid: boolean } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: null, valid: true };
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return { value: null, valid: false };
  return { value: n, valid: true };
}

export const SheetDiffModal: React.FC = () => {
  const sheets = useWorkspaceStore((s) => s.sheets);
  const activeSheetId = useWorkspaceStore((s) => s.activeSheetId);
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const instance = useWorkspaceStore((s) => s.modalInstance);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const pushToast = useWorkspaceStore((s) => s.pushToast);

  const defaultLeft =
    sheets.find((s) => s.sheetId === activeSheetId) ?? sheets[0];
  const defaultRight =
    sheets.find((s) => s.sheetId !== defaultLeft?.sheetId) ?? sheets[1];

  const [leftId, setLeftId] = useState<string>(defaultLeft?.sheetId ?? "");
  const [rightId, setRightId] = useState<string>(defaultRight?.sheetId ?? "");

  const leftSheet = useMemo(
    () => sheets.find((s) => s.sheetId === leftId) ?? null,
    [sheets, leftId]
  );
  const rightSheet = useMemo(
    () => sheets.find((s) => s.sheetId === rightId) ?? null,
    [sheets, rightId]
  );

  // 若打开弹窗期间某张表被外部关闭导致不足 2 张表或目标表失效，及时关闭弹窗防残留阻塞快捷键
  useEffect(() => {
    if (sheets.length < 2 || !leftSheet || !rightSheet) {
      useWorkspaceStore.getState().closeModalIfCurrent(instance);
    }
  }, [sheets.length, leftSheet, rightSheet, instance]);

  const seqRef = useRef(100);
  const [keys, setKeys] = useState<KeyPairDraft[]>(() => {
    if (!defaultLeft || !defaultRight) return [];
    const l0 = defaultLeft.columns[0];
    const rMatch =
      defaultRight.columns.find((c) => l0 && c.name.toLowerCase() === l0.name.toLowerCase()) ??
      defaultRight.columns[0];
    if (!l0 || !rMatch) return [];
    return [{ id: 1, leftColId: l0.colId, rightColId: rMatch.colId }];
  });

  const [compareCols, setCompareCols] = useState<CompareColDraft[]>(() => {
    const initialKeys =
      defaultLeft?.columns[0] && defaultRight?.columns[0]
        ? [
            {
              id: 1,
              leftColId: defaultLeft.columns[0].colId,
              rightColId: (
                defaultRight.columns.find(
                  (c) => c.name.toLowerCase() === defaultLeft.columns[0].name.toLowerCase()
                ) ?? defaultRight.columns[0]
              ).colId,
            },
          ]
        : [];
    const { cols, nextId } = buildAutoCompareCols(defaultLeft, defaultRight, initialKeys, 10);
    seqRef.current = nextId + 10;
    return cols;
  });

  const [castKeysAsText, setCastKeysAsText] = useState(false);
  const [trimKeys, setTrimKeys] = useState(false);
  const [trimValues, setTrimValues] = useState(false);
  const [emptyAsNull, setEmptyAsNull] = useState(false);
  const [onlyDifferences, setOnlyDifferences] = useState(true);
  const [absTolInput, setAbsTolInput] = useState("");
  const [relTolInput, setRelTolInput] = useState("");
  const [outputName, setOutputName] = useState("");
  const [busy, setBusy] = useState(false);
  const opIdRef = useRef<string | null>(null);

  if (!leftSheet || !rightSheet) return null;

  const sameSheet = leftSheet.sheetId === rightSheet.sheetId;
  const absTol = parseOptionalTolerance(absTolInput);
  const relTol = parseOptionalTolerance(relTolInput);

  const resetPairsForSheets = (nextLeft: SheetMeta | undefined, nextRight: SheetMeta | undefined) => {
    if (!nextLeft || !nextRight) {
      setKeys([]);
      setCompareCols([]);
      return;
    }
    const l0 = nextLeft.columns[0];
    const r0 =
      nextRight.columns.find((c) => l0 && c.name.toLowerCase() === l0.name.toLowerCase()) ??
      nextRight.columns[0];
    const nextKeys =
      l0 && r0 ? [{ id: seqRef.current++, leftColId: l0.colId, rightColId: r0.colId }] : [];
    setKeys(nextKeys);
    const auto = buildAutoCompareCols(nextLeft, nextRight, nextKeys, seqRef.current);
    seqRef.current = auto.nextId + 1;
    setCompareCols(auto.cols);
  };

  const handleChangeLeft = (nextId: string) => {
    setLeftId(nextId);
    const nextLeft = sheets.find((s) => s.sheetId === nextId);
    let nextRight = rightSheet;
    if (nextId === rightId) {
      const alt = sheets.find((s) => s.sheetId !== nextId);
      if (alt) {
        setRightId(alt.sheetId);
        nextRight = alt;
      }
    }
    resetPairsForSheets(nextLeft, nextRight);
  };

  const handleChangeRight = (nextId: string) => {
    setRightId(nextId);
    const nextRight = sheets.find((s) => s.sheetId === nextId);
    let nextLeft = leftSheet;
    if (nextId === leftId) {
      const alt = sheets.find((s) => s.sheetId !== nextId);
      if (alt) {
        setLeftId(alt.sheetId);
        nextLeft = alt;
      }
    }
    resetPairsForSheets(nextLeft, nextRight);
  };

  const addKeyPair = () => {
    if (keys.length >= 5) {
      pushToast("warning", "最多配置 5 对复合主键");
      return;
    }
    const usedL = new Set(keys.map((k) => k.leftColId));
    const usedR = new Set(keys.map((k) => k.rightColId));
    const lc = leftSheet.columns.find((c) => !usedL.has(c.colId));
    const rc = rightSheet.columns.find((c) => !usedR.has(c.colId));
    if (!lc || !rc) {
      pushToast("warning", "没有更多可用列作为复合主键");
      return;
    }
    const nextKeys = [...keys, { id: seqRef.current++, leftColId: lc.colId, rightColId: rc.colId }];
    setKeys(nextKeys);
    // 自动移除被新主键占用的比对列
    setCompareCols((prev) =>
      prev.filter((c) => c.leftColId !== lc.colId && c.rightColId !== rc.colId)
    );
  };

  const addCompareCol = () => {
    if (compareCols.length >= 50) {
      pushToast("warning", "首版最多同时比对 50 对字段");
      return;
    }
    const keyL = new Set(keys.map((k) => k.leftColId));
    const keyR = new Set(keys.map((k) => k.rightColId));
    const usedL = new Set(compareCols.map((c) => c.leftColId));
    const usedR = new Set(compareCols.map((c) => c.rightColId));
    let matched: { leftColId: string; rightColId: string } | null = null;
    for (const lc of leftSheet.columns) {
      if (keyL.has(lc.colId) || usedL.has(lc.colId)) continue;
      const rc =
        rightSheet.columns.find(
          (c) =>
            !keyR.has(c.colId) &&
            !usedR.has(c.colId) &&
            c.dataType === lc.dataType &&
            c.name === lc.name
        ) ??
        rightSheet.columns.find(
          (c) => !keyR.has(c.colId) && !usedR.has(c.colId) && c.dataType === lc.dataType
        ) ??
        rightSheet.columns.find((c) => !keyR.has(c.colId) && c.dataType === lc.dataType);
      if (rc) {
        matched = { leftColId: lc.colId, rightColId: rc.colId };
        break;
      }
    }
    if (!matched) {
      pushToast("warning", "没有更多类型匹配的非主键比对列");
      return;
    }
    setCompareCols((prev) => [
      ...prev,
      { id: seqRef.current++, leftColId: matched.leftColId, rightColId: matched.rightColId, label: "" },
    ]);
  };

  const handleAutoMatchCompareCols = () => {
    const auto = buildAutoCompareCols(leftSheet, rightSheet, keys, seqRef.current);
    seqRef.current = auto.nextId + 1;
    setCompareCols(auto.cols);
    pushToast("info", `已自动匹配 ${auto.cols.length} 对同名同类型比对列`);
  };

  const handleCancelOp = () => {
    if (opIdRef.current) {
      void api.cancelOperation(opIdRef.current).catch(() => {});
    }
  };

  const canRun =
    !busy &&
    !sameSheet &&
    keys.length >= 1 &&
    keys.length <= 5 &&
    compareCols.length <= 50 &&
    absTol.valid &&
    relTol.valid;

  const handleRun = async () => {
    if (!canRun) return;
    const operationId = `diff-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    opIdRef.current = operationId;
    setBusy(true);
    try {
      const res = await api.runSheetDiff({
        operationId,
        leftSheetId: leftSheet.sheetId,
        rightSheetId: rightSheet.sheetId,
        keys: keys.map((k) => ({ leftColId: k.leftColId, rightColId: k.rightColId })),
        compareCols: compareCols.map((c) => ({
          leftColId: c.leftColId,
          rightColId: c.rightColId,
          label: c.label.trim() || null,
        })),
        castKeysAsText,
        trimKeys,
        trimValues,
        emptyAsNull,
        onlyDifferences,
        floatAbsTolerance: absTol.value,
        floatRelTolerance: relTol.value,
        outputSheetName: outputName.trim() || null,
      });
      upsertSheet(res.sheet, useWorkspaceStore.getState().modalInstance === instance);
      pushToast(
        "success",
        `对账完成：新增 ${res.addedRows.toLocaleString()}、删除 ${res.removedRows.toLocaleString()}、变更 ${res.changedRows.toLocaleString()}、一致 ${res.unchangedRows.toLocaleString()}（${res.elapsedMs.toFixed(
          0
        )} ms）`
      );
      useWorkspaceStore.getState().closeModalIfCurrent(instance);
    } catch (e) {
      const parsed = formatError(e);
      if (parsed.code === "QUERY_INTERRUPTED") {
        pushToast("info", "已取消双表对账任务");
      } else {
        pushToast("error", parsed.message);
      }
    } finally {
      opIdRef.current = null;
      setBusy(false);
    }
  };

  const leftKeyIds = new Set(keys.map((k) => k.leftColId));
  const rightKeyIds = new Set(keys.map((k) => k.rightColId));

  return (
    <ModalShell
      open
      onClose={() => {
        if (!busy) setActiveModal(null);
      }}
      eyebrow="SHEET DIFF · COMPARE"
      maxWidthClassName="max-w-3xl"
    >
      <div className="flex flex-col max-h-[calc(100vh-5rem)]">
        <div className="p-5 space-y-4 overflow-y-auto text-[13px]">
          {/* 左右表选择 */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="text-[12px] font-medium opacity-85">左表（基准表）</div>
              <SwissSelect
                ariaLabel="左表（基准表）"
                value={leftSheet.sheetId}
                onChange={handleChangeLeft}
                options={sheets.map((s) => ({
                  value: s.sheetId,
                  label: `${s.alias} (${s.totalRows.toLocaleString()} 行)`,
                }))}
                disabled={busy}
                className="w-full"
              />
            </div>
            <div className="space-y-1.5">
              <div className="text-[12px] font-medium opacity-85">右表（对照表）</div>
              <SwissSelect
                ariaLabel="右表（对照表）"
                value={rightSheet.sheetId}
                onChange={handleChangeRight}
                options={sheets.map((s) => ({
                  value: s.sheetId,
                  label: `${s.alias} (${s.totalRows.toLocaleString()} 行)`,
                  disabled: s.sheetId === leftSheet.sheetId,
                }))}
                disabled={busy}
                className="w-full"
              />
            </div>
          </div>

          {/* 主键配对 (1~5) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div className="text-[12px] font-medium opacity-85">
                主键配对 ({keys.length} / 5)
                <span className="ml-1.5 text-[11px] font-normal text-[var(--swiss-ink-muted)]">
                  严格校验唯一性与非空，按源表全量数据对账
                </span>
              </div>
              <button
                type="button"
                disabled={busy || keys.length >= 5}
                onClick={addKeyPair}
                className="swiss-btn-secondary inline-flex items-center gap-1 px-2.5 h-7 rounded-[3px] text-[11.5px] font-medium cursor-pointer disabled:opacity-40"
              >
                <Plus className="w-3.5 h-3.5" /> 添加复合键
              </button>
            </div>

            <div className="space-y-1.5">
              {keys.map((k) => (
                <div key={k.id} className="grid grid-cols-[1fr_1fr_28px] gap-2 items-center">
                  <SwissSelect
                    ariaLabel="左表主键列"
                    size="sm"
                    value={k.leftColId}
                    onChange={(cid) => {
                      setKeys((prev) =>
                        prev.map((row) => (row.id === k.id ? { ...row, leftColId: cid } : row))
                      );
                      setCompareCols((prev) => prev.filter((c) => c.leftColId !== cid));
                    }}
                    options={leftSheet.columns.map((c) => ({
                      value: c.colId,
                      label: `${c.name} (${c.dataType})`,
                    }))}
                    disabled={busy}
                    className="w-full"
                  />
                  <SwissSelect
                    ariaLabel="右表主键列"
                    size="sm"
                    value={k.rightColId}
                    onChange={(cid) => {
                      setKeys((prev) =>
                        prev.map((row) => (row.id === k.id ? { ...row, rightColId: cid } : row))
                      );
                      setCompareCols((prev) => prev.filter((c) => c.rightColId !== cid));
                    }}
                    options={rightSheet.columns.map((c) => ({
                      value: c.colId,
                      label: `${c.name} (${c.dataType})`,
                    }))}
                    disabled={busy}
                    className="w-full"
                  />
                  <button
                    type="button"
                    disabled={busy || keys.length <= 1}
                    onClick={() => setKeys((prev) => prev.filter((row) => row.id !== k.id))}
                    aria-label="删除主键对"
                    className="w-7 h-7 rounded-[4px] flex items-center justify-center text-[var(--swiss-ink-muted)] hover:text-[var(--swiss-danger-ink)] hover:bg-[var(--swiss-active)] cursor-pointer disabled:opacity-30"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* 比对列配对 (0~50) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div className="text-[12px] font-medium opacity-85">
                值比对列 ({compareCols.length} / 50)
                <span className="ml-1.5 text-[11px] font-normal text-[var(--swiss-ink-muted)]">
                  并排输出「左 / 右」原类型列，不选则仅核对主键增删
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleAutoMatchCompareCols}
                  className="swiss-btn-secondary px-2.5 h-7 rounded-[3px] text-[11.5px] font-medium cursor-pointer disabled:opacity-40"
                >
                  自动匹配同名列
                </button>
                <button
                  type="button"
                  disabled={busy || compareCols.length >= 50}
                  onClick={addCompareCol}
                  className="swiss-btn-secondary inline-flex items-center gap-1 px-2.5 h-7 rounded-[3px] text-[11.5px] font-medium cursor-pointer disabled:opacity-40"
                >
                  <Plus className="w-3.5 h-3.5" /> 添加比对列
                </button>
              </div>
            </div>

            {compareCols.length > 0 && (
              <div className="max-h-44 overflow-y-auto space-y-1.5 pr-1">
                {compareCols.map((c) => (
                  <div
                    key={c.id}
                    className="grid grid-cols-[1fr_1fr_120px_28px] gap-2 items-center"
                  >
                    <SwissSelect
                      ariaLabel="左表比对列"
                      size="sm"
                      value={c.leftColId}
                      onChange={(cid) =>
                        setCompareCols((prev) =>
                          prev.map((row) => (row.id === c.id ? { ...row, leftColId: cid } : row))
                        )
                      }
                      options={leftSheet.columns
                        .filter((col) => !leftKeyIds.has(col.colId))
                        .map((col) => ({
                          value: col.colId,
                          label: `${col.name} (${col.dataType})`,
                        }))}
                      disabled={busy}
                      className="w-full"
                    />
                    <SwissSelect
                      ariaLabel="右表比对列"
                      size="sm"
                      value={c.rightColId}
                      onChange={(cid) =>
                        setCompareCols((prev) =>
                          prev.map((row) => (row.id === c.id ? { ...row, rightColId: cid } : row))
                        )
                      }
                      options={rightSheet.columns
                        .filter((col) => !rightKeyIds.has(col.colId))
                        .map((col) => ({
                          value: col.colId,
                          label: `${col.name} (${col.dataType})`,
                        }))}
                      disabled={busy}
                      className="w-full"
                    />
                    <input
                      value={c.label}
                      onChange={(e) =>
                        setCompareCols((prev) =>
                          prev.map((row) =>
                            row.id === c.id ? { ...row, label: e.target.value } : row
                          )
                        )
                      }
                      disabled={busy}
                      placeholder="自动列名"
                      className="swiss-input h-7 px-2 text-[12px] rounded-[4px]"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setCompareCols((prev) => prev.filter((row) => row.id !== c.id))}
                      aria-label="删除比对列"
                      className="w-7 h-7 rounded-[4px] flex items-center justify-center text-[var(--swiss-ink-muted)] hover:text-[var(--swiss-danger-ink)] hover:bg-[var(--swiss-active)] cursor-pointer disabled:opacity-30"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 规范化与输出开关 */}
          <div className="grid grid-cols-2 gap-x-6 gap-y-2.5 pt-2 border-t border-[var(--swiss-rule)] text-[12px]">
            <div className="flex items-center justify-between">
              <span>仅输出差异行（新增 / 删除 / 变更）</span>
              <SwissSwitch
                checked={onlyDifferences}
                onToggle={() => setOnlyDifferences((v) => !v)}
                disabled={busy}
                ariaLabel="仅输出差异行"
              />
            </div>
            <div className="flex items-center justify-between">
              <span>主键跨类型文本兼容（保留前导零）</span>
              <SwissSwitch
                checked={castKeysAsText}
                onToggle={() => setCastKeysAsText((v) => !v)}
                disabled={busy}
                ariaLabel="主键跨类型文本兼容"
              />
            </div>
            <div className="flex items-center justify-between">
              <span>忽略比对值首尾空白 (VARCHAR)</span>
              <SwissSwitch
                checked={trimValues}
                onToggle={() => setTrimValues((v) => !v)}
                disabled={busy}
                ariaLabel="忽略比对值首尾空白"
              />
            </div>
            <div className="flex items-center justify-between">
              <span>将空串 (&quot;&quot;) 视为 NULL 比对</span>
              <SwissSwitch
                checked={emptyAsNull}
                onToggle={() => setEmptyAsNull((v) => !v)}
                disabled={busy}
                ariaLabel="将空串视为 NULL 比对"
              />
            </div>
            <div className="flex items-center justify-between">
              <span>忽略主键首尾空白（谨慎开启）</span>
              <SwissSwitch
                checked={trimKeys}
                onToggle={() => setTrimKeys((v) => !v)}
                disabled={busy}
                ariaLabel="忽略主键首尾空白"
              />
            </div>
          </div>

          {/* 高级浮点容差 & 输出表名 */}
          <div className="grid grid-cols-3 gap-3 pt-1">
            <div className="space-y-1">
              <div className="text-[11.5px] font-medium opacity-85">DOUBLE 绝对容差（可选）</div>
              <input
                value={absTolInput}
                onChange={(e) => setAbsTolInput(e.target.value)}
                disabled={busy}
                placeholder="留空为精确比较，如 1e-6"
                className="swiss-input w-full h-8 px-2.5 text-[12px] font-mono rounded-[4px]"
              />
              {!absTol.valid && (
                <div className="text-[10.5px] text-[var(--swiss-danger-ink)]">须为 ≥ 0 的有限数字</div>
              )}
            </div>
            <div className="space-y-1">
              <div className="text-[11.5px] font-medium opacity-85">DOUBLE 相对容差（可选）</div>
              <input
                value={relTolInput}
                onChange={(e) => setRelTolInput(e.target.value)}
                disabled={busy}
                placeholder="留空为精确比较，如 1e-9"
                className="swiss-input w-full h-8 px-2.5 text-[12px] font-mono rounded-[4px]"
              />
              {!relTol.valid && (
                <div className="text-[10.5px] text-[var(--swiss-danger-ink)]">须为 ≥ 0 的有限数字</div>
              )}
            </div>
            <div className="space-y-1">
              <div className="text-[11.5px] font-medium opacity-85">结果表名（可选）</div>
              <input
                value={outputName}
                onChange={(e) => setOutputName(e.target.value)}
                disabled={busy}
                placeholder={`${leftSheet.alias}_vs_${rightSheet.alias}`}
                className="swiss-input w-full h-8 px-2.5 text-[12px] rounded-[4px]"
              />
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-[var(--swiss-rule)]">
          {busy ? (
            <button
              type="button"
              onClick={handleCancelOp}
              className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer"
            >
              取消任务
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setActiveModal(null)}
              className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer"
            >
              取消
            </button>
          )}
          <button
            type="button"
            disabled={!canRun}
            onClick={() => void handleRun()}
            className="swiss-btn-primary px-4 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer disabled:opacity-40"
          >
            {busy ? "对账比对中…" : "开始对账"}
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
