import React, { useEffect, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { ArrowDown, ArrowUp, BookmarkPlus, Trash2, X } from "lucide-react";
import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import {
  formatError,
  type ExportConfig,
  type ExportFieldConfig,
  type ExportTemplate,
} from "../../types/grid";
import { Tooltip } from "../common/Tooltip";

export const ExportModal: React.FC = () => {
  const sheet = useWorkspaceStore((s) =>
    s.sheets.find((item) => item.sheetId === s.activeSheetId)
  );
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const pushToast = useWorkspaceStore((s) => s.pushToast);

  const [format, setFormat] = useState<ExportConfig["format"]>("csv");
  const [useActiveView, setUseActiveView] = useState(Boolean(sheet?.hasActiveView));
  const [delimiter, setDelimiter] = useState(",");
  const [encoding, setEncoding] = useState<ExportConfig["encoding"]>("utf8-bom");
  const [quoteAll, setQuoteAll] = useState(false);
  const [nullRepr, setNullRepr] = useState("");
  const [xlsxSplitMode, setXlsxSplitMode] = useState<"sheets" | "files">("files");
  const [xlsxChunkRows, setXlsxChunkRows] = useState(1_000_000);
  const [parquetCompression, setParquetCompression] = useState<"snappy" | "zstd">("snappy");

  const [fields, setFields] = useState<ExportFieldConfig[]>(() =>
    (sheet?.columns ?? []).map((c) => ({
      colId: c.colId,
      outputName: c.name,
      included: true,
      forceText: false,
      dateFormat: null,
      decimalPlaces: null,
    }))
  );

  const [templates, setTemplates] = useState<ExportTemplate[]>([]);
  const [tplName, setTplName] = useState("");
  const [exporting, setExporting] = useState(false);
  const selectAllRef = useRef<HTMLInputElement>(null);

  const includedCount = fields.filter((f) => f.included).length;
  const allIncluded = fields.length > 0 && includedCount === fields.length;
  const someIncluded = includedCount > 0 && includedCount < fields.length;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someIncluded;
    }
  }, [someIncluded]);

  useEffect(() => {
    api
      .loadExportTemplates()
      .then(setTemplates)
      .catch(() => {});
  }, []);

  if (!sheet) return null;

  const moveField = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= fields.length) return;
    setFields((prev) => {
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const applyTemplate = (tpl: ExportTemplate) => {
    setFormat(tpl.format);
    setDelimiter(tpl.delimiter);
    setEncoding(tpl.encoding);
    setQuoteAll(tpl.quoteAll);
    setNullRepr(tpl.nullRepr);
    setXlsxSplitMode(tpl.xlsxSplitMode);
    setXlsxChunkRows(tpl.xlsxChunkRows);
    setParquetCompression(tpl.parquetCompression);
    setFields((prev) =>
      prev.map((f) => {
        const hit = tpl.fields.find(
          (tf) => tf.colId === f.colId || tf.outputName === f.outputName
        );
        return hit
          ? {
              ...f,
              included: hit.included,
              outputName: hit.outputName,
              forceText: hit.forceText,
              dateFormat: hit.dateFormat,
              decimalPlaces: hit.decimalPlaces,
            }
          : f;
      })
    );
    pushToast("info", `已套用导出模板「${tpl.name}」`);
  };

  const handleSaveTemplate = async () => {
    const name = tplName.trim() || `导出模板_${templates.length + 1}`;
    try {
      const updated = await api.saveExportTemplate({
        id: `tpl_${Date.now()}`,
        name,
        format,
        delimiter,
        encoding,
        quoteAll,
        nullRepr,
        xlsxSplitMode,
        xlsxChunkRows,
        parquetCompression,
        fields,
      });
      setTemplates(updated);
      setTplName("");
      pushToast("success", `已保存导出模板「${name}」`);
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  const handleExport = async () => {
    const ext = format === "csv" ? (delimiter === "\t" ? "tsv" : "csv") : format;
    let targetPath: string | null = null;
    try {
      targetPath = await save({
        defaultPath: `${sheet.alias}.${ext}`,
        filters: [{ name: format.toUpperCase(), extensions: [ext] }],
      });
    } catch (e) {
      pushToast("error", formatError(e).message);
      return;
    }
    if (!targetPath) return;

    const normalizedChunkRows = Math.max(1, Math.min(1_048_500, Math.floor(xlsxChunkRows || 1_000_000)));
    const normalizedFields = fields.map((f) => ({
      ...f,
      decimalPlaces:
        f.decimalPlaces !== null && Number.isFinite(f.decimalPlaces)
          ? Math.max(0, Math.min(12, Math.trunc(f.decimalPlaces)))
          : null,
    }));

    setExporting(true);
    try {
      const res = await api.runExport({
        sheetId: sheet.sheetId,
        targetPath,
        format,
        useActiveView,
        delimiter,
        encoding,
        quoteAll,
        nullRepr,
        xlsxSplitMode,
        xlsxChunkRows: normalizedChunkRows,
        parquetCompression,
        fields: normalizedFields,
      });
      pushToast(
        "success",
        `导出成功：共 ${res.exportedRows.toLocaleString()} 行，生成 ${res.outputFiles.length} 个文件（${res.elapsedMs.toFixed(
          0
        )} ms）`
      );
      setActiveModal(null);
    } catch (e) {
      pushToast("error", formatError(e).message);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4">
      <div
        className="w-full max-w-3xl rounded-2xl border shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        style={{
          backgroundColor: "var(--md-surface-container-low)",
          borderColor: "var(--grid-line)",
        }}
      >
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between gap-3"
          style={{ borderColor: "var(--grid-line)" }}
        >
          <h2 className="text-[15px] font-semibold truncate">导出 {sheet.alias}</h2>
          <button
            onClick={() => setActiveModal(null)}
            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-[var(--md-surface-container-highest)] transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto text-[13px]">
          {/* 模板快捷栏 */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium opacity-85">导出模板</span>
            {templates.map((t) => (
              <div
                key={t.id}
                className="inline-flex items-center gap-1.5 px-2.5 h-7 rounded-lg text-xs cursor-pointer hover:brightness-105"
                style={{ backgroundColor: "var(--md-surface-container-high)" }}
                onClick={() => applyTemplate(t)}
              >
                <span>{t.name}</span>
                <button
                  onClick={async (e) => {
                    e.stopPropagation();
                    try {
                      setTemplates(await api.deleteExportTemplate(t.id));
                    } catch (err) {
                      pushToast("error", formatError(err).message);
                    }
                  }}
                  className="opacity-60 hover:text-red-500 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
            <div className="flex items-center gap-1.5 ml-auto">
              <input
                value={tplName}
                onChange={(e) => setTplName(e.target.value)}
                placeholder="新模板名称"
                className="g21-field w-36 h-8 rounded-lg px-2.5 text-xs"
              />
              <Tooltip label="存为模板">
                <button
                  onClick={handleSaveTemplate}
                  className="w-8 h-8 rounded-lg inline-flex items-center justify-center cursor-pointer hover:brightness-105 transition-all"
                  style={{
                    backgroundColor: "var(--md-secondary-container)",
                    color: "var(--md-on-secondary-container)",
                  }}
                >
                  <BookmarkPlus className="w-4 h-4" />
                </button>
              </Tooltip>
            </div>
          </div>

          {/* 格式与导出范围 */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="font-medium opacity-85">目标格式</div>
              <div className="grid grid-cols-3 gap-1.5">
                {[
                  { id: "csv", label: "CSV / TSV" },
                  { id: "xlsx", label: "Excel (.xlsx)" },
                  { id: "parquet", label: "Parquet" },
                ].map((f) => (
                  <button
                    key={f.id}
                    onClick={() => setFormat(f.id as ExportConfig["format"])}
                    className="h-9 rounded-lg border text-xs font-medium cursor-pointer transition-colors"
                    style={{
                      borderColor:
                        format === f.id ? "var(--md-primary)" : "var(--grid-line)",
                      backgroundColor:
                        format === f.id
                          ? "var(--md-primary-container)"
                          : "var(--md-surface-container-lowest)",
                      color:
                        format === f.id
                          ? "var(--md-on-primary-container)"
                          : "var(--md-on-surface)",
                    }}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {sheet.hasActiveView && (
              <label className="space-y-1.5">
                <div className="font-medium opacity-85">导出范围</div>
                <select
                  value={useActiveView ? "view" : "all"}
                  onChange={(e) => setUseActiveView(e.target.value === "view")}
                  className="g21-field w-full h-9 rounded-lg px-2.5 text-[13px]"
                >
                  <option value="view">当前筛选视图 ({sheet.visibleRows.toLocaleString()} 行)</option>
                  <option value="all">完整表 ({sheet.totalRows.toLocaleString()} 行)</option>
                </select>
              </label>
            )}
          </div>

          {/* 格式专属定制项 */}
          {format === "csv" && (
            <div
              className="grid grid-cols-4 gap-3 p-3.5 rounded-xl border"
              style={{
                backgroundColor: "var(--md-surface-container)",
                borderColor: "var(--grid-line)",
              }}
            >
              <label className="space-y-1.5">
                <div className="text-xs opacity-80">分隔符</div>
                <select
                  value={delimiter}
                  onChange={(e) => setDelimiter(e.target.value)}
                  className="g21-field w-full h-8 rounded-lg px-2 text-xs"
                >
                  <option value=",">逗号 (,)</option>
                  <option value={"\t"}>制表符 (\t)</option>
                  <option value="|">竖线 (|)</option>
                  <option value=";">分号 (;)</option>
                </select>
              </label>
              <label className="space-y-1.5">
                <div className="text-xs opacity-80">字符编码</div>
                <select
                  value={encoding}
                  onChange={(e) => setEncoding(e.target.value as ExportConfig["encoding"])}
                  className="g21-field w-full h-8 rounded-lg px-2 text-xs"
                >
                  <option value="utf8-bom">UTF-8 BOM</option>
                  <option value="utf8">UTF-8</option>
                  <option value="gb18030">GB18030 / GBK</option>
                </select>
              </label>
              <label className="space-y-1.5">
                <div className="text-xs opacity-80">空值显示</div>
                <input
                  value={nullRepr}
                  onChange={(e) => setNullRepr(e.target.value)}
                  placeholder='默认 ""'
                  className="g21-field w-full h-8 rounded-lg px-2 text-xs"
                />
              </label>
              <label className="flex items-end pb-1.5 gap-2 cursor-pointer text-xs">
                <input
                  type="checkbox"
                  checked={quoteAll}
                  onChange={(e) => setQuoteAll(e.target.checked)}
                />
                <span>全字段双引号</span>
              </label>
            </div>
          )}

          {format === "xlsx" && (
            <div
              className="grid grid-cols-2 gap-3 p-3.5 rounded-xl border"
              style={{
                backgroundColor: "var(--md-surface-container)",
                borderColor: "var(--grid-line)",
              }}
            >
              <label className="space-y-1.5">
                <div className="text-xs opacity-80">分片模式</div>
                <select
                  value={xlsxSplitMode}
                  onChange={(e) => setXlsxSplitMode(e.target.value as "sheets" | "files")}
                  className="g21-field w-full h-8 rounded-lg px-2.5 text-xs"
                >
                  <option value="files">拆分为多个文件</option>
                  <option value="sheets">拆分为多个表</option>
                </select>
              </label>
              <label className="space-y-1.5">
                <div className="text-xs opacity-80">单分片最大行数</div>
                <input
                  type="number"
                  value={xlsxChunkRows > 0 ? xlsxChunkRows : ""}
                  onChange={(e) => {
                    if (e.target.value === "") {
                      setXlsxChunkRows(0);
                      return;
                    }
                    const parsed = Number(e.target.value);
                    setXlsxChunkRows(Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0);
                  }}
                  onBlur={() => {
                    if (!xlsxChunkRows || xlsxChunkRows < 1) {
                      setXlsxChunkRows(1_000_000);
                    }
                  }}
                  min={1}
                  max={1048500}
                  className="g21-field w-full h-8 rounded-lg px-2.5 text-xs"
                />
              </label>
            </div>
          )}

          {format === "parquet" && (
            <div
              className="p-3.5 rounded-xl border flex items-center gap-4 text-xs"
              style={{
                backgroundColor: "var(--md-surface-container)",
                borderColor: "var(--grid-line)",
              }}
            >
              <span className="font-medium opacity-85">压缩算法</span>
              {(["snappy", "zstd"] as const).map((comp) => (
                <label key={comp} className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    checked={parquetCompression === comp}
                    onChange={() => setParquetCompression(comp)}
                  />
                  <span className="uppercase">{comp}</span>
                </label>
              ))}
            </div>
          )}

          {/* 导出字段 */}
          <div className="space-y-1.5">
            <div className="font-medium opacity-85">导出字段</div>
            <div
              className="max-h-56 overflow-y-auto rounded-xl border"
              style={{
                backgroundColor: "var(--md-surface-container-lowest)",
                borderColor: "var(--grid-line)",
              }}
            >
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 z-20">
                  <tr
                    className="border-b"
                    style={{
                      backgroundColor: "var(--md-surface-container-high)",
                      borderColor: "var(--grid-line)",
                      color: "var(--md-on-surface-variant)",
                    }}
                  >
                    <th
                      className="p-2 w-9 text-center"
                      style={{ backgroundColor: "var(--md-surface-container-high)" }}
                    >
                      <input
                        ref={selectAllRef}
                        type="checkbox"
                        checked={allIncluded}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setFields((prev) => prev.map((item) => ({ ...item, included: checked })));
                        }}
                        aria-label="全选或取消全选导出字段"
                      />
                    </th>
                    <th
                      className="p-2 w-14"
                      style={{ backgroundColor: "var(--md-surface-container-high)" }}
                    >
                      顺序
                    </th>
                    <th
                      className="p-2"
                      style={{ backgroundColor: "var(--md-surface-container-high)" }}
                    >
                      导出列名
                    </th>
                    {format === "xlsx" && (
                      <th
                        className="p-2 w-24 text-center"
                        style={{ backgroundColor: "var(--md-surface-container-high)" }}
                      >
                        纯文本
                      </th>
                    )}
                    <th
                      className="p-2 w-32"
                      style={{ backgroundColor: "var(--md-surface-container-high)" }}
                    >
                      日期格式
                    </th>
                    <th
                      className="p-2 w-20"
                      style={{ backgroundColor: "var(--md-surface-container-high)" }}
                    >
                      小数位
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {fields.map((f, idx) => (
                    <tr
                      key={f.colId}
                      className="border-b last:border-b-0"
                      style={{ borderColor: "var(--grid-line)" }}
                    >
                      <td className="p-1.5 text-center">
                        <input
                          type="checkbox"
                          checked={f.included}
                          onChange={(e) =>
                            setFields((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, included: e.target.checked } : item
                              )
                            )
                          }
                        />
                      </td>
                      <td className="p-1.5">
                        <div className="flex gap-0.5">
                          <button
                            onClick={() => moveField(idx, -1)}
                            className="p-1 rounded hover:bg-[var(--md-surface-container-high)] cursor-pointer"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => moveField(idx, 1)}
                            className="p-1 rounded hover:bg-[var(--md-surface-container-high)] cursor-pointer"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                      <td className="p-1.5">
                        <input
                          value={f.outputName}
                          onChange={(e) =>
                            setFields((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, outputName: e.target.value } : item
                              )
                            )
                          }
                          className="g21-field w-full h-7 rounded px-2 text-xs"
                        />
                      </td>
                      {format === "xlsx" && (
                        <td className="p-1.5 text-center">
                          <input
                            type="checkbox"
                            checked={f.forceText}
                            onChange={(e) =>
                              setFields((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, forceText: e.target.checked } : item
                                )
                              )
                            }
                            title="防科学计数法"
                          />
                        </td>
                      )}
                      <td className="p-1.5">
                        <input
                          value={f.dateFormat ?? ""}
                          onChange={(e) =>
                            setFields((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? { ...item, dateFormat: e.target.value || null }
                                  : item
                              )
                            )
                          }
                          placeholder="%Y-%m-%d"
                          className="g21-field w-full h-7 rounded px-2 font-mono text-xs"
                        />
                      </td>
                      <td className="p-1.5">
                        <input
                          type="number"
                          min={0}
                          max={12}
                          step={1}
                          value={f.decimalPlaces ?? ""}
                          onChange={(e) => {
                            const raw = e.target.value;
                            const parsed = raw === "" ? null : Number(raw);
                            const normalized =
                              parsed !== null && Number.isFinite(parsed)
                                ? Math.max(0, Math.min(12, Math.trunc(parsed)))
                                : null;
                            setFields((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? {
                                      ...item,
                                      decimalPlaces: normalized,
                                    }
                                  : item
                              )
                            );
                          }}
                          placeholder="-"
                          className="g21-field w-full h-7 rounded px-2 text-xs"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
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
            onClick={handleExport}
            disabled={exporting}
            className="px-5 h-9 rounded-full text-[13px] font-semibold cursor-pointer disabled:opacity-50 hover:brightness-105 transition-all"
            style={{
              backgroundColor: "var(--md-primary)",
              color: "var(--md-on-primary)",
            }}
          >
            {exporting ? "导出中..." : "确认"}
          </button>
        </div>
      </div>
    </div>
  );
};
