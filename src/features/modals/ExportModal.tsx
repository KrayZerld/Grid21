import React, { useMemo, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { api } from "../../api/tauri";
import { ModalShell, SwissSelect } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type ExportFieldConfig } from "../../types/grid";
import { ModalFieldPicker } from "./ModalFieldPicker";
import { resolveParquetNames } from "./parquetNames";

export const ExportModal: React.FC = () => {
  const sheet = useWorkspaceStore((s) =>
    s.sheets.find((item) => item.sheetId === s.modalSheetId)
  );
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const instance = useWorkspaceStore((s) => s.modalInstance);
  const pushToast = useWorkspaceStore((s) => s.pushToast);

  // 目标格式及格式专属参数统一从持久化设置读取
  const format = useWorkspaceStore((s) => s.exportFormat);
  const delimiter = useWorkspaceStore((s) => s.exportCsvDelimiter);
  const encoding = useWorkspaceStore((s) => s.exportCsvEncoding);
  const quoteAll = useWorkspaceStore((s) => s.exportCsvQuoteAll);
  const nullRepr = useWorkspaceStore((s) => s.exportCsvNullRepr);
  const xlsxSplitMode = useWorkspaceStore((s) => s.exportXlsxSplitMode);
  const xlsxChunkRows = useWorkspaceStore((s) => s.exportXlsxChunkRows);
  const parquetCompression = useWorkspaceStore((s) => s.exportParquetCompression);

  const [useActiveView, setUseActiveView] = useState(Boolean(sheet?.hasActiveView));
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
      eyebrow={`EXPORT · ${sheet.alias}`}
      maxWidthClassName="max-w-2xl"
    >
      <div className="flex flex-col max-h-[calc(100vh-5rem)]">
        <div
          inert={exporting}
          className="px-5 py-4 divide-y divide-[var(--swiss-rule)] overflow-y-auto text-[12.5px]"
        >
          <section className="pb-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
              <span>01 · TARGET</span>
              <span className="tracking-[0.12em]">FORMAT · {format.toUpperCase()}</span>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-[var(--swiss-ink-secondary)]">
                导出范围
              </span>
              {sheet.hasActiveView ? (
                <SwissSelect
                  ariaLabel="导出范围"
                  size="sm"
                  value={useActiveView ? "view" : "all"}
                  onChange={(val) => setUseActiveView(val === "view")}
                  options={[
                    {
                      value: "view",
                      label: `当前筛选视图 (${sheet.visibleRows.toLocaleString()} 行)`,
                    },
                    {
                      value: "all",
                      label: `完整表 (${sheet.totalRows.toLocaleString()} 行)`,
                    },
                  ]}
                  disabled={exporting}
                  className="w-60 shrink-0"
                />
              ) : (
                <span className="font-mono text-xs tabular-nums text-[var(--swiss-ink)]">
                  完整表 · {sheet.totalRows.toLocaleString()} 行
                </span>
              )}
            </div>
          </section>

          <section className="pt-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
              <span>02 · FIELDS</span>
              <span className="tracking-[0.12em] tabular-nums">
                {includedCount} / {sheet.columns.length}
              </span>
            </div>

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
          </section>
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
            {exporting ? "处理中..." : "确认"}
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
