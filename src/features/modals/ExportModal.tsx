import React, { useEffect, useMemo, useRef, useState } from "react";
import { mapTemplateFields } from "./exportTemplate";
import { save } from "@tauri-apps/plugin-dialog";
import { ArrowDown, ArrowUp, BookmarkPlus, Trash2 } from "lucide-react";
import { api } from "../../api/tauri";
import { ModalShell } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import {
  formatError,
  type ExportConfig,
  type ExportFieldConfig,
  type ExportTemplate,
} from "../../types/grid";

export const ExportModal: React.FC = () => {
  const sheet = useWorkspaceStore((s) =>
    s.sheets.find((item) => item.sheetId === s.modalSheetId)
  );
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const instance = useWorkspaceStore((s) => s.modalInstance);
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
  const [templateNotice, setTemplateNotice] = useState("");
  const byId = useMemo(() => new Map(sheet?.columns.map((c) => [c.colId, c])), [sheet?.columns]);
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
    const result = mapTemplateFields(sheet.columns, tpl.fields);
    setFields(result.fields);
    const notices: string[] = [];
    if (result.legacy) notices.push("旧模板仅按导出名匹配，请核对源列");
    if (result.unmatched) notices.push(`${result.unmatched} 个模板字段无法唯一匹配`);
    if (result.excluded) notices.push(`${result.excluded} 个未匹配列已取消勾选`);
    setTemplateNotice(notices.join("，"));
    if (!notices.length) pushToast("info", `已套用导出模板「${tpl.name}」`);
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
        fields: fields.map((f) => ({ ...f, sourceName: byId.get(f.colId)?.name })),
      });
      setTemplates(updated);
      setTplName("");
      pushToast("success", `已保存导出模板「${name}」`);
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  const handleExport = async () => {
    if (exporting || includedCount === 0) return;
    setExporting(true);
    const ext = format === "csv" ? (delimiter === "\t" ? "tsv" : "csv") : format;
    let targetPath: string | null = null;
    try {
      targetPath = await save({
        defaultPath: `${sheet.alias}.${ext}`,
        filters: [{ name: format.toUpperCase(), extensions: [ext] }],
      });
    } catch (e) {
      pushToast("error", formatError(e).message);
      setExporting(false);
      return;
    }
    if (!targetPath || useWorkspaceStore.getState().modalInstance !== instance) {
      setExporting(false);
      return;
    }

    const normalizedChunkRows = Math.max(1, Math.min(1_048_500, Math.floor(xlsxChunkRows || 1_000_000)));
    const normalizedFields = fields.map((f) => ({
      ...f,
      decimalPlaces:
        f.decimalPlaces !== null && Number.isFinite(f.decimalPlaces)
          ? Math.max(0, Math.min(12, Math.trunc(f.decimalPlaces)))
          : null,
    }));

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
      useWorkspaceStore.getState().closeModalIfCurrent(instance);
    } catch (e) {
      pushToast("error", formatError(e).message);
    } finally {
      setExporting(false);
    }
  };

  return (
    <ModalShell
      open
      onClose={() => {
        if (!exporting) setActiveModal(null);
      }}
      eyebrow="EXPORT"
      maxWidthClassName="max-w-2xl"
    >
      <div className="flex flex-col max-h-[calc(100vh-5rem)]">
        <div inert={exporting} className="p-5 space-y-4 overflow-y-auto text-[13px]">
          <p className="truncate font-medium">工作表 · {sheet.alias}</p>
          {/* 模板快捷栏 */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium opacity-85">导出模板</span>
            {templates.map((t) => (
              <div
                key={t.id}
                className="inline-flex items-center gap-1.5 px-2.5 h-7 rounded-[4px] border text-xs cursor-pointer hover:bg-[var(--swiss-hover)]"
                style={{
                  backgroundColor: "var(--swiss-bg)",
                  borderColor: "var(--swiss-rule)",
                }}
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
                className="swiss-field w-36 h-7.5 rounded-[3px] px-2.5 text-xs"
              />
              <button
                onClick={handleSaveTemplate}
                data-tooltip="存为模板"
                data-tooltip-side="top"
                className="swiss-btn-secondary w-7.5 h-7.5 rounded-[3px] inline-flex items-center justify-center cursor-pointer"
              >
                <BookmarkPlus className="w-4 h-4" />
              </button>
            </div>
          </div>

          {templateNotice && (
            <p role="status" className="text-xs leading-relaxed">{templateNotice}</p>
          )}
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
                    className="h-8.5 rounded-[4px] border text-xs font-medium cursor-pointer transition-colors"
                    style={{
                      borderColor:
                        format === f.id ? "var(--swiss-accent)" : "var(--swiss-rule)",
                      backgroundColor:
                        format === f.id
                          ? "var(--swiss-accent-soft)"
                          : "var(--swiss-bg)",
                      color:
                        format === f.id
                          ? "var(--grid-accent-ink)"
                          : "var(--swiss-ink)",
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
                  className="swiss-field w-full h-8.5 rounded-[3px] px-2.5 text-[13px]"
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
              className="grid grid-cols-4 gap-3 p-3.5 rounded-[5px] border"
              style={{
                backgroundColor: "var(--swiss-surface-alt)",
                borderColor: "var(--swiss-rule)",
              }}
            >
              <label className="space-y-1.5">
                <div className="text-xs opacity-80">分隔符</div>
                <select
                  value={delimiter}
                  onChange={(e) => setDelimiter(e.target.value)}
                  className="swiss-field w-full h-8 rounded-[3px] px-2 text-xs"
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
                  className="swiss-field w-full h-8 rounded-[3px] px-2 text-xs"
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
                  className="swiss-field w-full h-8 rounded-[3px] px-2 text-xs"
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
              className="grid grid-cols-2 gap-3 p-3.5 rounded-[5px] border"
              style={{
                backgroundColor: "var(--swiss-surface-alt)",
                borderColor: "var(--swiss-rule)",
              }}
            >
              <label className="space-y-1.5">
                <div className="text-xs opacity-80">分片模式</div>
                <select
                  value={xlsxSplitMode}
                  onChange={(e) => setXlsxSplitMode(e.target.value as "sheets" | "files")}
                  className="swiss-field w-full h-8 rounded-[3px] px-2.5 text-xs"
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
                  className="swiss-field w-full h-8 rounded-[3px] px-2.5 text-xs"
                />
              </label>
              {xlsxSplitMode === "files" && (
                <p className="col-span-2 text-xs opacity-80">
                  超出单文件行数时，文件名会加上 _part1、_part2 等后缀。已有同名分片时停止导出，保留原文件。
                </p>
              )}
            </div>
          )}

          {format === "parquet" && (
            <div
              className="p-3.5 rounded-[5px] border flex items-center gap-4 text-xs"
              style={{
                backgroundColor: "var(--swiss-surface-alt)",
                borderColor: "var(--swiss-rule)",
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
              className="max-h-56 overflow-y-auto rounded-[5px] border"
              style={{
                backgroundColor: "var(--swiss-bg)",
                borderColor: "var(--swiss-rule)",
              }}
            >
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 z-20">
                  <tr
                    className="border-b"
                    style={{
                      backgroundColor: "var(--swiss-hover)",
                      borderColor: "var(--grid-line)",
                      color: "var(--swiss-ink-secondary)",
                    }}
                  >
                    <th
                      className="p-2 w-9 text-center"
                      style={{ backgroundColor: "var(--swiss-hover)" }}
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
                      style={{ backgroundColor: "var(--swiss-hover)" }}
                    >
                      顺序
                    </th>
                    <th
                      className="p-2"
                      style={{ backgroundColor: "var(--swiss-hover)" }}
                    >
                      导出列名
                    </th>
                    {format === "xlsx" && (
                      <th
                        className="p-2 w-24 text-center"
                        style={{ backgroundColor: "var(--swiss-hover)" }}
                      >
                        纯文本
                      </th>
                    )}
                    <th
                      className="p-2 w-32"
                      style={{ backgroundColor: "var(--swiss-hover)" }}
                    >
                      日期格式
                    </th>
                    <th
                      className="p-2 w-20"
                      data-tooltip="小数位只用于数值列。Excel 纯文本列保留原始值，忽略小数位和日期格式。"
                      style={{ backgroundColor: "var(--swiss-hover)" }}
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
                            className="p-1 rounded hover:bg-[var(--swiss-hover)] cursor-pointer"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => moveField(idx, 1)}
                            className="p-1 rounded hover:bg-[var(--swiss-hover)] cursor-pointer"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                      <td className="p-1.5">
                        <div className="truncate text-[11px] opacity-75" title={byId.get(f.colId)?.name}>
                          源列 · {byId.get(f.colId)?.name}
                        </div>
                        <input
                          value={f.outputName}
                          onChange={(e) =>
                            setFields((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, outputName: e.target.value } : item
                              )
                            )
                          }
                          className="swiss-field w-full h-7 rounded px-2 text-xs"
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
                            title="按原始文本导出，忽略小数位和日期格式"
                          />
                        </td>
                      )}
                      <td className="p-1.5">
                        <input
                          value={f.dateFormat ?? ""}
                          disabled={format === "xlsx" && f.forceText}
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
                          className="swiss-field w-full h-7 rounded px-2 font-mono text-xs"
                        />
                      </td>
                      <td className="p-1.5">
                        <input
                          type="number"
                          min={0}
                          max={12}
                          step={1}
                          value={f.decimalPlaces ?? ""}
                          disabled={(format === "xlsx" && f.forceText) ||
                            !["BIGINT", "DOUBLE"].includes(byId.get(f.colId)?.dataType ?? "")}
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
                          className="swiss-field w-full h-7 rounded px-2 text-xs"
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
          style={{ borderColor: "var(--swiss-rule)" }}
        >
          <button
            disabled={exporting}
            onClick={() => setActiveModal(null)}
            className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer"
          >
            取消
          </button>
          <button
            onClick={handleExport}
            disabled={exporting || includedCount === 0}
            className="swiss-btn-primary px-4 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer disabled:opacity-50"
          >
            {exporting ? "导出中..." : "确认"}
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
