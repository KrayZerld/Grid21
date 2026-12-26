import React, { useMemo, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { api } from "../../api/tauri";
import { ModalShell, SwissSelect } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import {
  formatError,
  type ExportConfig,
  type ExportFieldConfig,
} from "../../types/grid";
import { ModalFieldPicker } from "./ModalFieldPicker";
import { resolveParquetNames } from "./parquetNames";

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

  const [selectedColIds, setSelectedColIds] = useState<Set<string>>(
    () => new Set((sheet?.columns ?? []).map((c) => c.colId))
  );
  const [colSearch, setColSearch] = useState("");
  const [exporting, setExporting] = useState(false);

  const fieldItems = useMemo(
    () =>
      (sheet?.columns ?? []).map((c) => ({
        id: c.colId,
        name: c.name,
        dataType: c.dataType,
      })),
    [sheet]
  );

  if (!sheet) return null;

  const includedCount = sheet.columns.filter((c) => selectedColIds.has(c.colId)).length;

  const toggleCol = (colId: string) => {
    setSelectedColIds((prev) => {
      const next = new Set(prev);
      if (next.has(colId)) next.delete(colId);
      else next.add(colId);
      return next;
    });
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

    const normalizedChunkRows = Math.max(
      1,
      Math.min(1_048_500, Math.floor(xlsxChunkRows || 1_000_000))
    );
    const selected = sheet.columns.filter((c) => selectedColIds.has(c.colId));
    const names = selected.map((c) => c.name);
    const outputNames = format === "parquet" ? resolveParquetNames(names) : names;
    const renamed = outputNames.filter((name, i) => name !== names[i]).length;
    const normalizedFields: ExportFieldConfig[] = selected.map((c, i) => ({
      colId: c.colId,
      outputName: outputNames[i],
      included: true,
      forceText: false,
      dateFormat: null,
      decimalPlaces: null,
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
        )} ms）` + (renamed ? `。Parquet 已为 ${renamed} 个重名字段自动添加数字后缀` : "")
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
          <p className="truncate font-medium">表 · {sheet.alias}</p>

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
                    type="button"
                    onClick={() => setFormat(f.id as ExportConfig["format"])}
                    className={`h-8.5 rounded-[4px] border text-xs font-medium cursor-pointer transition-colors ${
                      format === f.id
                        ? "border-[var(--swiss-accent)] bg-[var(--swiss-accent-soft)] text-[var(--grid-accent-ink)]"
                        : "border-[var(--swiss-rule)] bg-[var(--swiss-bg)] text-[var(--swiss-ink)] hover:bg-[var(--swiss-hover)]"
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {sheet.hasActiveView && (
              <div className="space-y-1.5">
                <div className="font-medium opacity-85">导出范围</div>
                <SwissSelect
                  ariaLabel="导出范围"
                  value={useActiveView ? "view" : "all"}
                  onChange={(val) => setUseActiveView(val === "view")}
                  options={[
                    { value: "view", label: `当前筛选视图 (${sheet.visibleRows.toLocaleString()} 行)` },
                    { value: "all", label: `完整表 (${sheet.totalRows.toLocaleString()} 行)` },
                  ]}
                  disabled={exporting}
                  className="w-full"
                />
              </div>
            )}
          </div>

          {/* 格式专属定制项 */}
          {format === "csv" && (
            <div className="grid grid-cols-4 gap-3 p-3.5 rounded-[4px] border border-[var(--swiss-rule)] bg-[var(--swiss-surface-alt)]">
              <div className="space-y-1.5">
                <div className="text-xs opacity-80">分隔符</div>
                <SwissSelect
                  ariaLabel="分隔符"
                  size="sm"
                  value={delimiter}
                  onChange={setDelimiter}
                  options={[
                    { value: ",", label: "逗号 (,)" },
                    { value: "\t", label: "制表符 (\\t)" },
                    { value: "|", label: "竖线 (|)" },
                    { value: ";", label: "分号 (;)" },
                  ]}
                  disabled={exporting}
                  className="w-full"
                />
              </div>
              <div className="space-y-1.5">
                <div className="text-xs opacity-80">字符编码</div>
                <SwissSelect
                  ariaLabel="字符编码"
                  size="sm"
                  value={encoding}
                  onChange={setEncoding}
                  options={[
                    { value: "utf8-bom" as const, label: "UTF-8 BOM" },
                    { value: "utf8" as const, label: "UTF-8" },
                    { value: "gb18030" as const, label: "GB18030 / GBK" },
                  ]}
                  disabled={exporting}
                  className="w-full"
                />
              </div>
              <label className="space-y-1.5">
                <div className="text-xs opacity-80">空值显示</div>
                <input
                  value={nullRepr}
                  onChange={(e) => setNullRepr(e.target.value)}
                  placeholder='默认 ""'
                  className="swiss-field w-full h-7 rounded-[3px] px-2 text-xs"
                />
              </label>
              <label className="flex items-end pb-1 gap-2 cursor-pointer text-xs">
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
            <div className="grid grid-cols-2 gap-3 p-3.5 rounded-[4px] border border-[var(--swiss-rule)] bg-[var(--swiss-surface-alt)]">
              <div className="space-y-1.5">
                <div className="text-xs opacity-80">分片模式</div>
                <SwissSelect
                  ariaLabel="分片模式"
                  size="sm"
                  value={xlsxSplitMode}
                  onChange={setXlsxSplitMode}
                  options={[
                    { value: "files" as const, label: "拆分为多个文件" },
                    { value: "sheets" as const, label: "拆分为多个表" },
                  ]}
                  disabled={exporting}
                  className="w-full"
                />
              </div>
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
                  className="swiss-field w-full h-7 rounded-[3px] px-2.5 text-xs font-mono tabular-nums"
                />
              </label>
            </div>
          )}

          {format === "parquet" && (
            <div className="p-3.5 rounded-[4px] border border-[var(--swiss-rule)] bg-[var(--swiss-surface-alt)] space-y-1.5 text-xs">
              <div className="text-xs opacity-80">压缩算法</div>
              <div className="h-8 flex items-center gap-4">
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
            </div>
          )}

          {/* 导出字段 */}
          <ModalFieldPicker
            label="导出字段"
            items={fieldItems}
            selectedIds={selectedColIds}
            search={colSearch}
            onSearchChange={setColSearch}
            onToggle={toggleCol}
            onSelectAll={() => setSelectedColIds(new Set(sheet.columns.map((c) => c.colId)))}
            onClearAll={() => setSelectedColIds(new Set())}
            disabled={exporting}
          />
        </div>

        <div
          className="px-5 py-3 border-t flex items-center justify-end gap-2"
          style={{ borderColor: "var(--swiss-rule)" }}
        >
          <button
            type="button"
            disabled={exporting}
            onClick={() => setActiveModal(null)}
            className="swiss-btn-secondary px-3.5 h-8 rounded-[3px] text-[12.5px] font-medium cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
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
