import React, { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, Copy, RefreshCw, Trash2 } from "lucide-react";
import { api, type AppPathsInfo } from "../../api/tauri";
import {
  PageHeader,
  SwissRadioGroup,
  SwissSelect,
  SwissSwitch,
  copyToClipboard,
  isTauriRuntime,
  type SwissRadioOption,
} from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type ExportConfig } from "../../types/grid";

const ROW_HEIGHT_OPTIONS: readonly SwissRadioOption<30 | 36>[] = [
  { value: 30, label: "紧凑 · 30PX" },
  { value: 36, label: "舒适 · 36PX" },
];

const DEDUP_KEEP_OPTIONS: readonly SwissRadioOption<"first" | "last">[] = [
  { value: "first", label: "保留首行" },
  { value: "last", label: "保留末行" },
];

const EXPORT_FORMAT_OPTIONS: readonly SwissRadioOption<ExportConfig["format"]>[] = [
  { value: "csv", label: "CSV / TSV" },
  { value: "xlsx", label: "Excel (.xlsx)" },
  { value: "parquet", label: "Parquet" },
];

const PARQUET_COMP_OPTIONS: readonly SwissRadioOption<"snappy" | "zstd">[] = [
  { value: "snappy", label: "SNAPPY" },
  { value: "zstd", label: "ZSTD" },
];

interface PathRow {
  id: "config" | "cache";
  label: string;
  value: string;
}

export const SettingsPage: React.FC = () => {
  const rowHeight = useWorkspaceStore((s) => s.rowHeight);
  const showNullBadge = useWorkspaceStore((s) => s.showNullBadge);
  const joinCastKeysAsText = useWorkspaceStore((s) => s.joinCastKeysAsText);
  const mergeIncludeSourceColumn = useWorkspaceStore((s) => s.mergeIncludeSourceColumn);
  const dedupKeepStrategy = useWorkspaceStore((s) => s.dedupKeepStrategy);
  const dedupExportDuplicates = useWorkspaceStore((s) => s.dedupExportDuplicates);
  const exportFormat = useWorkspaceStore((s) => s.exportFormat);
  const exportCsvDelimiter = useWorkspaceStore((s) => s.exportCsvDelimiter);
  const exportCsvEncoding = useWorkspaceStore((s) => s.exportCsvEncoding);
  const exportCsvQuoteAll = useWorkspaceStore((s) => s.exportCsvQuoteAll);
  const exportCsvNullRepr = useWorkspaceStore((s) => s.exportCsvNullRepr);
  const exportXlsxSplitMode = useWorkspaceStore((s) => s.exportXlsxSplitMode);
  const exportXlsxChunkRows = useWorkspaceStore((s) => s.exportXlsxChunkRows);
  const exportParquetCompression = useWorkspaceStore((s) => s.exportParquetCompression);
  const updatePreferences = useWorkspaceStore((s) => s.updatePreferences);

  const updateInfo = useWorkspaceStore((s) => s.updateInfo);
  const checkingUpdate = useWorkspaceStore((s) => s.checkingUpdate);
  const checkAppUpdate = useWorkspaceStore((s) => s.checkAppUpdate);
  const openReleaseUrl = useWorkspaceStore((s) => s.openReleaseUrl);
  const pushToast = useWorkspaceStore((s) => s.pushToast);

  const [paths, setPaths] = useState<AppPathsInfo | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [cleaningCache, setCleaningCache] = useState(false);
  const timerRef = useRef<number | null>(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    if (isTauriRuntime()) {
      api
        .getAppPaths()
        .then((info) => {
          if (aliveRef.current) setPaths(info);
        })
        .catch(() => {});
    }
    return () => {
      aliveRef.current = false;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  const pathRows: PathRow[] = [
    {
      id: "config",
      label: "HOST CONFIG",
      value: paths?.configPath ?? "config.json",
    },
    {
      id: "cache",
      label: "SESSION CACHE",
      value: paths?.cacheDir ?? "sessions/",
    },
  ];

  const handleCopyRow = async (row: PathRow) => {
    if (!paths) return;
    const ok = await copyToClipboard(row.value);
    if (!aliveRef.current) return;
    if (!ok) {
      pushToast("error", "复制失败");
      return;
    }
    setCopiedId(row.id);
    pushToast("success", `已复制 ${row.label}`);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setCopiedId(null);
      timerRef.current = null;
    }, 1800);
  };

  const handleCleanupCache = async () => {
    if (!isTauriRuntime() || cleaningCache) return;
    setCleaningCache(true);
    try {
      const removed = await api.cleanupOrphanCache();
      pushToast(
        "success",
        removed > 0 ? `已清理 ${removed} 个孤儿会话缓存目录` : "暂无可清理的孤儿缓存"
      );
    } catch (err) {
      pushToast("error", formatError(err).message);
    } finally {
      setCleaningCache(false);
    }
  };

  const rowCls = "h-[52px] flex items-center justify-between gap-6";
  const labelCls = "text-[14.5px] font-medium text-[var(--swiss-ink)] shrink-0";

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-[var(--swiss-bg)] text-[var(--swiss-ink)]">
      <div className="page-enter w-full max-w-[1440px] mx-auto px-8 py-7">
        <PageHeader
          eyebrow="PREFERENCES"
          title="设置"
          right={
            <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--swiss-ink-muted)] pb-0.5">
              <span className="swiss-kbd">Esc</span>
              <span>返回工作区</span>
            </div>
          }
        />

        {/* Upper Editorial Spread: Grid & Release | Data Operations */}
        <section className="grid grid-cols-1 lg:grid-cols-12 border-b border-[var(--swiss-rule)]">
          {/* Left Column: 01 · GRID & RELEASE */}
          <div className="lg:col-span-6 lg:pr-10 py-5 lg:border-r lg:border-[var(--swiss-rule)] space-y-3.5">
            <div className="flex items-center justify-between gap-3 font-mono text-[10px] tracking-[0.22em] uppercase text-[var(--swiss-ink-muted)]">
              <span>01 · GRID &amp; RELEASE</span>
              <span className="tracking-[0.14em] tabular-nums">ROW {rowHeight}PX</span>
            </div>

            <div className="divide-y divide-[var(--swiss-rule)] border-t border-[var(--swiss-rule)]">
              <div className={rowCls}>
                <span className={labelCls}>表格行高密度</span>
                <SwissRadioGroup
                  value={rowHeight}
                  options={ROW_HEIGHT_OPTIONS}
                  onChange={(v) => updatePreferences({ rowHeight: v })}
                  ariaLabel="表格行高密度"
                  mono
                />
              </div>

              <div className={rowCls}>
                <span className={labelCls}>显示 NULL 徽章</span>
                <SwissSwitch
                  checked={showNullBadge}
                  onToggle={() => updatePreferences({ showNullBadge: !showNullBadge })}
                  ariaLabel="显示 NULL 徽章"
                />
              </div>

              <div className={rowCls}>
                <span className={labelCls}>检查更新</span>
                {updateInfo?.hasUpdate ? (
                  <button
                    type="button"
                    onClick={() => void openReleaseUrl(updateInfo.releaseUrl)}
                    className="shrink-0 inline-flex items-center gap-1 font-mono text-[10.5px] tracking-[0.14em] uppercase text-[var(--swiss-accent)] hover:text-[var(--swiss-ink)] underline underline-offset-4 decoration-[var(--brand-signal)] transition-colors cursor-pointer"
                  >
                    <span>DOWNLOAD</span>
                    <ArrowUpRight className="w-3 h-3" />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={checkingUpdate}
                    aria-busy={checkingUpdate || undefined}
                    onClick={() => void checkAppUpdate()}
                    className="shrink-0 inline-flex items-center gap-1.5 font-mono text-[10.5px] tracking-[0.14em] uppercase text-[var(--swiss-ink-secondary)] hover:text-[var(--swiss-ink)] underline underline-offset-4 decoration-[var(--swiss-rule-strong)] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <RefreshCw className={`w-3 h-3 ${checkingUpdate ? "animate-spin" : ""}`} />
                    <span>{checkingUpdate ? "CHECKING" : "CHECK"}</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Right Column: 02 · DATA OPERATIONS */}
          <div className="lg:col-span-6 lg:pl-10 py-5 space-y-3.5">
            <div className="flex items-center justify-between gap-3 font-mono text-[10px] tracking-[0.22em] uppercase text-[var(--swiss-ink-muted)]">
              <span>02 · DATA OPERATIONS</span>
              <span className="tracking-[0.14em]">PERSISTED</span>
            </div>

            <div className="divide-y divide-[var(--swiss-rule)] border-t border-[var(--swiss-rule)]">
              <div className={rowCls}>
                <span className={labelCls}>关联 · 按文本兼容比较</span>
                <SwissSwitch
                  checked={joinCastKeysAsText}
                  onToggle={() =>
                    updatePreferences({ joinCastKeysAsText: !joinCastKeysAsText })
                  }
                  ariaLabel="关联按文本兼容比较"
                />
              </div>

              <div className={rowCls}>
                <span className={labelCls}>合并 · 附加来源表名</span>
                <SwissSwitch
                  checked={mergeIncludeSourceColumn}
                  onToggle={() =>
                    updatePreferences({ mergeIncludeSourceColumn: !mergeIncludeSourceColumn })
                  }
                  ariaLabel="合并附加来源表名"
                />
              </div>

              <div className={rowCls}>
                <span className={labelCls}>去重 · 保留策略</span>
                <SwissRadioGroup
                  value={dedupKeepStrategy}
                  options={DEDUP_KEEP_OPTIONS}
                  onChange={(v) => updatePreferences({ dedupKeepStrategy: v })}
                  ariaLabel="去重保留策略"
                />
              </div>

              <div className={rowCls}>
                <span className={labelCls}>去重 · 输出删除行</span>
                <SwissSwitch
                  checked={dedupExportDuplicates}
                  onToggle={() =>
                    updatePreferences({ dedupExportDuplicates: !dedupExportDuplicates })
                  }
                  ariaLabel="去重输出删除行"
                />
              </div>
            </div>
          </div>
        </section>

        {/* Middle Section: 03 · EXPORT */}
        <section className="py-5 border-b border-[var(--swiss-rule)] space-y-3.5">
          <div className="flex items-center justify-between gap-4 font-mono text-[10px] tracking-[0.22em] uppercase text-[var(--swiss-ink-muted)]">
            <span>03 · EXPORT</span>
            <span className="tracking-[0.14em]">FORMAT · {exportFormat.toUpperCase()}</span>
          </div>

          <div className="divide-y divide-[var(--swiss-rule)] border-t border-[var(--swiss-rule)]">
            <div className={rowCls}>
              <span className={labelCls}>目标格式</span>
              <SwissRadioGroup
                value={exportFormat}
                options={EXPORT_FORMAT_OPTIONS}
                onChange={(v) => updatePreferences({ exportFormat: v })}
                ariaLabel="导出目标格式"
              />
            </div>

            {exportFormat === "csv" && (
              <div className="py-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-8 gap-y-4">
                <div className="space-y-1.5">
                  <div className="font-mono text-[10px] tracking-[0.16em] uppercase text-[var(--swiss-ink-muted)]">
                    分隔符
                  </div>
                  <SwissSelect
                    ariaLabel="分隔符"
                    size="sm"
                    value={exportCsvDelimiter}
                    onChange={(v) => updatePreferences({ exportCsvDelimiter: v })}
                    options={[
                      { value: ",", label: "逗号 (,)" },
                      { value: "\t", label: "制表符 (\\t)" },
                      { value: "|", label: "竖线 (|)" },
                      { value: ";", label: "分号 (;)" },
                    ]}
                    className="w-full"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="font-mono text-[10px] tracking-[0.16em] uppercase text-[var(--swiss-ink-muted)]">
                    字符编码
                  </div>
                  <SwissSelect
                    ariaLabel="字符编码"
                    size="sm"
                    value={exportCsvEncoding}
                    onChange={(v) => updatePreferences({ exportCsvEncoding: v })}
                    options={[
                      { value: "utf8-bom" as const, label: "UTF-8 BOM" },
                      { value: "utf8" as const, label: "UTF-8" },
                      { value: "gb18030" as const, label: "GB18030 / GBK" },
                    ]}
                    className="w-full"
                  />
                </div>

                <label className="space-y-1.5">
                  <div className="font-mono text-[10px] tracking-[0.16em] uppercase text-[var(--swiss-ink-muted)]">
                    空值显示
                  </div>
                  <input
                    value={exportCsvNullRepr}
                    onChange={(e) =>
                      updatePreferences({ exportCsvNullRepr: e.target.value })
                    }
                    placeholder='默认 ""'
                    className="swiss-field w-full h-7 rounded-[3px] px-2 text-xs"
                  />
                </label>

                <div className="flex items-end justify-between pb-1">
                  <span className="text-[13.5px] font-medium text-[var(--swiss-ink)]">
                    全字段双引号
                  </span>
                  <SwissSwitch
                    checked={exportCsvQuoteAll}
                    onToggle={() =>
                      updatePreferences({ exportCsvQuoteAll: !exportCsvQuoteAll })
                    }
                    ariaLabel="全字段双引号"
                  />
                </div>
              </div>
            )}

            {exportFormat === "xlsx" && (
              <div className="py-4 grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-4">
                <div className="space-y-1.5">
                  <div className="font-mono text-[10px] tracking-[0.16em] uppercase text-[var(--swiss-ink-muted)]">
                    分片模式
                  </div>
                  <SwissSelect
                    ariaLabel="分片模式"
                    size="sm"
                    value={exportXlsxSplitMode}
                    onChange={(v) => updatePreferences({ exportXlsxSplitMode: v })}
                    options={[
                      { value: "files" as const, label: "拆分为多个文件" },
                      { value: "sheets" as const, label: "拆分为多个表" },
                    ]}
                    className="w-full"
                  />
                </div>

                <label className="space-y-1.5">
                  <div className="font-mono text-[10px] tracking-[0.16em] uppercase text-[var(--swiss-ink-muted)]">
                    单分片最大行数
                  </div>
                  <input
                    type="number"
                    min={1}
                    max={1048500}
                    value={exportXlsxChunkRows}
                    onChange={(e) => {
                      const n = Math.floor(Number(e.target.value));
                      if (Number.isFinite(n) && n >= 1 && n <= 1_048_500) {
                        updatePreferences({ exportXlsxChunkRows: n });
                      }
                    }}
                    className="swiss-field w-full h-7 rounded-[3px] px-2.5 text-xs font-mono tabular-nums"
                  />
                </label>
              </div>
            )}

            {exportFormat === "parquet" && (
              <div className={rowCls}>
                <span className={labelCls}>压缩算法</span>
                <SwissRadioGroup
                  value={exportParquetCompression}
                  options={PARQUET_COMP_OPTIONS}
                  onChange={(v) => updatePreferences({ exportParquetCompression: v })}
                  ariaLabel="Parquet 压缩算法"
                  mono
                />
              </div>
            )}
          </div>
        </section>

        {/* Bottom Section: 04 · STORAGE & PATHS */}
        <section className="py-5 space-y-3">
          <div className="flex items-center justify-between gap-4">
            <span className="font-mono text-[10px] tracking-[0.22em] uppercase text-[var(--swiss-ink-muted)]">
              04 · STORAGE &amp; PATHS
            </span>
            <div className="flex items-center gap-5">
              <span className="hidden sm:inline font-mono text-[10px] tracking-[0.12em] uppercase text-[var(--swiss-ink-muted)]">
                CLICK ROW TO COPY
              </span>
              <button
                type="button"
                disabled={cleaningCache}
                onClick={() => void handleCleanupCache()}
                className="inline-flex items-center gap-1.5 font-mono text-[10.5px] tracking-[0.14em] uppercase text-[var(--swiss-ink-secondary)] hover:text-[var(--swiss-danger-ink)] underline underline-offset-4 decoration-[var(--swiss-rule-strong)] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Trash2 className="w-3 h-3" />
                <span>{cleaningCache ? "CLEANING" : "CLEAN CACHE"}</span>
              </button>
            </div>
          </div>

          <div className="divide-y divide-[var(--swiss-rule)] border-t border-b border-[var(--swiss-rule)]">
            {pathRows.map((row) => {
              const copied = copiedId === row.id;
              return (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => void handleCopyRow(row)}
                  data-tooltip={copied ? "已复制到剪贴板" : "点击复制完整路径"}
                  className="group w-[calc(100%+1rem)] -mx-2 px-2 py-2.5 rounded-[3px] flex items-baseline justify-between gap-6 text-left hover:bg-[var(--swiss-surface)]/55 transition-colors cursor-pointer"
                >
                  <span className="font-mono text-[10px] tracking-[0.16em] uppercase text-[var(--swiss-ink-muted)] w-36 shrink-0">
                    {row.label}
                  </span>
                  <span className="flex-1 min-w-0 font-mono text-[12px] font-normal text-[var(--swiss-ink)] break-all">
                    {row.value}
                  </span>
                  <span className="shrink-0 text-[var(--swiss-ink-muted)] group-hover:text-[var(--swiss-ink)] transition-colors">
                    {copied ? (
                      <Check className="w-3.5 h-3.5 text-[var(--swiss-success)]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
};
