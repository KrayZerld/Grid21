import React, { useEffect, useState } from "react";
import { api } from "../../api/tauri";
import { ModalShell } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type ImportSpec } from "../../types/grid";
import { currentPreview, scheduleReloadPreview, type ReloadPreview } from "./reloadPreview";

const STANDARD_ENCODINGS = [
  { value: "utf8", label: "UTF-8" },
  { value: "utf8-bom", label: "UTF-8 BOM" },
  { value: "gb18030", label: "GB18030 / GBK" },
  { value: "utf16le", label: "UTF-16 LE" },
  { value: "utf16be", label: "UTF-16 BE" },
];

export const ReloadImportModal: React.FC = () => {
  const sheet = useWorkspaceStore((s) =>
    s.sheets.find((item) => item.sheetId === s.modalSheetId)
  );
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const instance = useWorkspaceStore((s) => s.modalInstance);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const [spec, setSpec] = useState<ImportSpec | null>(sheet?.importSpec ?? null);
  const [result, setResult] = useState<ReloadPreview | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!spec) return;
    return scheduleReloadPreview(spec, setResult);
  }, [spec]);

  if (!sheet || !spec) return null;
  const current = currentPreview(spec, result);
  const preview = current?.data;

  const encodingOptions = STANDARD_ENCODINGS.some((opt) => opt.value === spec.encoding)
    ? STANDARD_ENCODINGS
    : [...STANDARD_ENCODINGS, { value: spec.encoding, label: `${spec.encoding} (自动探测)` }];

  const handleReload = async () => {
    if (loading || !current?.data) return;
    setLoading(true);
    try {
      const updated = await api.reloadSheet(sheet.sheetId, current.spec);
      if (useWorkspaceStore.getState().sheets.some((s) => s.sheetId === updated.sheetId)) {
        upsertSheet(updated);
      }
      pushToast("success", `已按新参数重新加载「${updated.alias}」`);
      for (const w of updated.importWarnings ?? []) {
        pushToast("warning", `「${updated.alias}」${w}`);
      }
      useWorkspaceStore.getState().closeModalIfCurrent(instance);
    } catch (e) {
      pushToast("error", formatError(e).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <ModalShell
      open
      onClose={() => {
        if (!loading) setActiveModal(null);
      }}
      eyebrow="RELOAD · IMPORT"
      maxWidthClassName="max-w-4xl"
    >
      <div className="flex flex-col max-h-[calc(100vh-5rem)]">
        <div inert={loading} className="p-5 space-y-4 overflow-y-auto text-[13px]">
          <p className="truncate font-medium">工作表 · {sheet.alias}</p>
          {spec.format !== "parquet" && (
            <div className="grid grid-cols-4 gap-3">
              {spec.format === "csv" && (
                <>
                  <label className="space-y-1.5">
                    <div className="font-medium opacity-85">字符编码</div>
                    <select
                      value={spec.encoding}
                      onChange={(e) => setSpec({ ...spec, encoding: e.target.value })}
                      className="swiss-field w-full h-8.5 rounded-[3px] px-2.5 text-[13px]"
                    >
                      {encodingOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="space-y-1.5">
                    <div className="font-medium opacity-85">分隔符</div>
                    <select
                      value={spec.delimiter}
                      onChange={(e) => setSpec({ ...spec, delimiter: e.target.value })}
                      className="swiss-field w-full h-8.5 rounded-[3px] px-2.5 text-[13px]"
                    >
                      <option value=",">逗号 (,)</option>
                      <option value={"\t"}>制表符 (\t)</option>
                      <option value=";">分号 (;)</option>
                      <option value="|">竖线 (|)</option>
                    </select>
                  </label>
                </>
              )}

              <label className="space-y-1.5">
                <div className="font-medium opacity-85">跳过前 N 行</div>
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={spec.skipRows}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    const nextSkip =
                      Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
                    setSpec({ ...spec, skipRows: nextSkip });
                  }}
                  className="swiss-field w-full h-8.5 rounded-[3px] px-2.5 text-[13px]"
                />
              </label>

              <div className="flex flex-col justify-end gap-2 pb-1">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={spec.hasHeader}
                    onChange={(e) => setSpec({ ...spec, hasHeader: e.target.checked })}
                  />
                  <span>首行作为表头</span>
                </label>
                {spec.format === "csv" && (
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={spec.ignoreErrors}
                      onChange={(e) => setSpec({ ...spec, ignoreErrors: e.target.checked })}
                    />
                    <span>忽略脏行错误</span>
                  </label>
                )}
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <div className="font-medium opacity-85">解析预览</div>
            {!current && <p role="status">正在生成预览…</p>}
            {current && !preview && (
              <div role="alert" className="flex items-center gap-3">
                <span className="break-all" style={{ color: "var(--swiss-danger)" }}>{current.error}</span>
                <button
                  className="swiss-btn-secondary shrink-0 px-3 h-8 rounded-[3px]"
                  onClick={() => setSpec({ ...spec })}
                >
                  重试预览
                </button>
              </div>
            )}
            <div
              hidden={!preview}
              className="max-h-64 overflow-auto rounded-[5px] border"
              style={{
                backgroundColor: "var(--swiss-bg)",
                borderColor: "var(--swiss-rule)",
              }}
            >
              <table className="w-full text-left border-collapse font-mono text-xs select-text">
                <thead>
                  <tr
                    className="border-b sticky top-0"
                    style={{
                      backgroundColor: "var(--swiss-hover)",
                      borderColor: "var(--grid-line)",
                    }}
                  >
                    {(preview?.headers ?? []).map((h, i) => (
                      <th
                        key={i}
                        className="px-2.5 py-2 border-r whitespace-nowrap font-semibold"
                        style={{ borderColor: "var(--grid-line)" }}
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(preview?.rows ?? []).slice(0, 20).map((row, ri) => (
                    <tr key={ri} className="border-b last:border-b-0" style={{ borderColor: "var(--grid-line)" }}>
                      {row.map((cell, ci) => (
                        <td
                          key={ci}
                          className="px-2.5 py-1.5 border-r max-w-44 truncate"
                          style={{ borderColor: "var(--grid-line)" }}
                        >
                          {cell ?? ""}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div
          className="px-5 py-3 border-t flex items-center justify-end gap-2"
          style={{ borderColor: "var(--swiss-rule)" }}
        >
          {sheet.isDirty && (
            <p role="alert" className="mr-auto text-xs" style={{ color: "var(--swiss-danger)" }}>
              重新加载会丢弃当前修改和撤销记录。如需保留，请先导出。
            </p>
          )}
          <button
            disabled={loading}
            onClick={() => setActiveModal(null)}
            className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer"
          >
            取消
          </button>
          <button
            onClick={handleReload}
            disabled={loading || !preview}
            className="swiss-btn-primary px-4 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer disabled:opacity-50"
          >
            {loading ? "加载中..." : sheet.isDirty ? "放弃修改并重载" : "确认"}
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
