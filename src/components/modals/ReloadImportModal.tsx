import React, { useEffect, useState } from "react";
import { X } from "lucide-react";
import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import {
  formatError,
  type ImportSpec,
  type ReloadPreviewResponse,
} from "../../types/grid";

const STANDARD_ENCODINGS = [
  { value: "utf8", label: "UTF-8" },
  { value: "utf8-bom", label: "UTF-8 BOM" },
  { value: "gb18030", label: "GB18030 / GBK" },
  { value: "utf16le", label: "UTF-16 LE" },
  { value: "utf16be", label: "UTF-16 BE" },
];

export const ReloadImportModal: React.FC = () => {
  const sheet = useWorkspaceStore((s) =>
    s.sheets.find((item) => item.sheetId === s.activeSheetId)
  );
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const [spec, setSpec] = useState<ImportSpec | null>(sheet?.importSpec ?? null);
  const [preview, setPreview] = useState<ReloadPreviewResponse | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!spec) return;
    let alive = true;
    api
      .previewReload(spec)
      .then((res) => {
        if (alive) setPreview(res);
      })
      .catch((e) => {
        if (alive) pushToast("error", formatError(e).message);
      });
    return () => {
      alive = false;
    };
  }, [spec, pushToast]);

  if (!sheet || !spec) return null;

  const encodingOptions = STANDARD_ENCODINGS.some((opt) => opt.value === spec.encoding)
    ? STANDARD_ENCODINGS
    : [...STANDARD_ENCODINGS, { value: spec.encoding, label: `${spec.encoding} (自动探测)` }];

  const handleReload = async () => {
    setLoading(true);
    try {
      const normalizedSpec: ImportSpec = {
        ...spec,
        skipRows: Math.max(0, Math.floor(spec.skipRows || 0)),
      };
      const updated = await api.reloadSheet(sheet.sheetId, normalizedSpec);
      upsertSheet(updated, true);
      pushToast("success", `已按新参数重新加载「${updated.alias}」`);
      for (const w of updated.importWarnings ?? []) {
        pushToast("warning", `「${updated.alias}」${w}`);
      }
      setActiveModal(null);
    } catch (e) {
      pushToast("error", formatError(e).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4">
      <div
        className="w-full max-w-3xl rounded-2xl border shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
        style={{
          backgroundColor: "var(--md-surface-container-low)",
          borderColor: "var(--grid-line)",
        }}
      >
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between gap-3"
          style={{ borderColor: "var(--grid-line)" }}
        >
          <h2 className="text-[15px] font-semibold truncate">重新加载 {sheet.alias}</h2>
          <button
            onClick={() => setActiveModal(null)}
            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-[var(--md-surface-container-highest)] transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto text-[13px]">
          {spec.format !== "parquet" && (
            <div className="grid grid-cols-4 gap-3">
              {spec.format === "csv" && (
                <>
                  <label className="space-y-1.5">
                    <div className="font-medium opacity-85">字符编码</div>
                    <select
                      value={spec.encoding}
                      onChange={(e) => setSpec({ ...spec, encoding: e.target.value })}
                      className="g21-field w-full h-9 rounded-lg px-2.5 text-[13px]"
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
                      className="g21-field w-full h-9 rounded-lg px-2.5 text-[13px]"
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
                  className="g21-field w-full h-9 rounded-lg px-2.5 text-[13px]"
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
            <div
              className="max-h-64 overflow-auto rounded-xl border"
              style={{
                backgroundColor: "var(--md-surface-container-lowest)",
                borderColor: "var(--grid-line)",
              }}
            >
              <table className="w-full text-left border-collapse font-mono text-xs select-text">
                <thead>
                  <tr
                    className="border-b sticky top-0"
                    style={{
                      backgroundColor: "var(--md-surface-container-high)",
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
          className="px-5 py-3 border-t flex justify-end gap-2"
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
            onClick={handleReload}
            disabled={loading}
            className="px-5 h-9 rounded-full text-[13px] font-semibold cursor-pointer disabled:opacity-50 hover:brightness-105 transition-all"
            style={{
              backgroundColor: "var(--md-primary)",
              color: "var(--md-on-primary)",
            }}
          >
            {loading ? "加载中..." : "确认"}
          </button>
        </div>
      </div>
    </div>
  );
};
