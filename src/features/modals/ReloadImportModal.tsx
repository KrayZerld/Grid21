import React, { useEffect, useState } from "react";
import { api } from "../../api/tauri";
import { ModalShell, SwissSelect, SwissSwitch } from "../../shell";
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
      eyebrow={`RELOAD · ${sheet.alias}`}
      maxWidthClassName="max-w-4xl"
    >
      <div className="flex flex-col max-h-[calc(100vh-5rem)]">
        <div
          inert={loading}
          className="px-5 py-4 divide-y divide-[var(--swiss-rule)] overflow-y-auto text-[12.5px]"
        >
          {spec.format !== "parquet" && (
            <section className="pb-4 space-y-3">
              <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
                <span>01 · PARSE OPTIONS</span>
                <span className="tracking-[0.12em]">{spec.format.toUpperCase()}</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
                {spec.format === "csv" && (
                  <>
                    <div className="space-y-1.5">
                      <div className="text-xs font-medium text-[var(--swiss-ink-secondary)]">
                        字符编码
                      </div>
                      <SwissSelect
                        ariaLabel="字符编码"
                        size="sm"
                        value={spec.encoding}
                        onChange={(encoding) => setSpec({ ...spec, encoding })}
                        options={encodingOptions}
                        disabled={loading}
                        className="w-full"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <div className="text-xs font-medium text-[var(--swiss-ink-secondary)]">
                        分隔符
                      </div>
                      <SwissSelect
                        ariaLabel="分隔符"
                        size="sm"
                        value={spec.delimiter}
                        onChange={(delimiter) => setSpec({ ...spec, delimiter })}
                        options={[
                          { value: ",", label: "逗号 (,)" },
                          { value: "\t", label: "制表符 (\\t)" },
                          { value: ";", label: "分号 (;)" },
                          { value: "|", label: "竖线 (|)" },
                        ]}
                        disabled={loading}
                        className="w-full"
                      />
                    </div>
                  </>
                )}

                <label className="space-y-1.5">
                  <div className="text-xs font-medium text-[var(--swiss-ink-secondary)]">
                    跳过前 N 行
                  </div>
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
                    className="swiss-field w-full h-7 rounded-[3px] px-2.5 font-mono text-xs tabular-nums"
                  />
                </label>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 h-7">
                    <span className="text-xs text-[var(--swiss-ink-secondary)]">首行作为表头</span>
                    <SwissSwitch
                      checked={spec.hasHeader}
                      onToggle={() => setSpec({ ...spec, hasHeader: !spec.hasHeader })}
                      ariaLabel="首行作为表头"
                    />
                  </div>
                  {spec.format === "csv" && (
                    <div className="flex items-center justify-between gap-2 h-7">
                      <span className="text-xs text-[var(--swiss-ink-secondary)]">忽略脏行错误</span>
                      <SwissSwitch
                        checked={spec.ignoreErrors}
                        onToggle={() => setSpec({ ...spec, ignoreErrors: !spec.ignoreErrors })}
                        ariaLabel="忽略脏行错误"
                      />
                    </div>
                  )}
                </div>
              </div>
            </section>
          )}

          <section className={spec.format !== "parquet" ? "pt-4 space-y-2.5" : "space-y-2.5"}>
            <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
              <span>{spec.format !== "parquet" ? "02 · PREVIEW" : "01 · PREVIEW"}</span>
              <span className="tracking-[0.12em]">TOP 20 ROWS</span>
            </div>

            {!current && (
              <p role="status" className="text-xs text-[var(--swiss-ink-muted)]">
                正在生成预览…
              </p>
            )}
            {current && !preview && (
              <div role="alert" className="flex items-center gap-3">
                <span className="break-all text-xs" style={{ color: "var(--swiss-danger)" }}>
                  {current.error}
                </span>
                <button
                  type="button"
                  className="swiss-btn-secondary shrink-0 px-3 h-7 rounded-[3px] text-xs cursor-pointer"
                  onClick={() => setSpec({ ...spec })}
                >
                  重试预览
                </button>
              </div>
            )}
            <div
              hidden={!preview}
              className="max-h-64 overflow-auto rounded-[4px] border"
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
                      backgroundColor: "var(--grid-header-bg)",
                      borderColor: "var(--grid-header-line)",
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
                    <tr
                      key={ri}
                      className="border-b last:border-b-0"
                      style={{ borderColor: "var(--grid-line)" }}
                    >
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
          </section>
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
            {loading ? "处理中..." : "确认"}
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
