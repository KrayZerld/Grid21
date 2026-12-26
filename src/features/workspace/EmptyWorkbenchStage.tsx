import React from "react";
import { ArrowUpRight, FolderOpen, Plus } from "lucide-react";
import { APP_META } from "../../app.meta";

interface EmptyWorkbenchStageProps {
  onOpenFiles: () => void;
  onCreateBlank: () => void;
}

const SUPPORTED_FORMATS = [".csv", ".tsv", ".txt", ".xlsx", ".xls", ".parquet"] as const;

const SHORTCUT_INDEX = [
  { key: "Ctrl+K", desc: "命令面板" },
  { key: "Ctrl+F", desc: "查找替换" },
  { key: "Ctrl+G", desc: "坐标跳转" },
  { key: "Ctrl+B", desc: "大纲栏" },
] as const;

/**
 * Frameless Swiss editorial cover stage for empty Grid21 workspace.
 */
export const EmptyWorkbenchStage: React.FC<EmptyWorkbenchStageProps> = ({
  onOpenFiles,
  onCreateBlank,
}) => {
  return (
    <div className="flex-1 flex items-center justify-center p-8 sm:p-12 overflow-y-auto bg-[var(--swiss-bg)]">
      <div className="page-enter w-full max-w-[920px]">
        {/* Top Masthead Index Rule */}
        <div className="pb-3.5 border-b border-[var(--swiss-rule)] flex items-center justify-between gap-4 font-mono text-[10.5px] tracking-[0.2em] uppercase text-[var(--swiss-ink-muted)]">
          <div className="flex items-center gap-2.5">
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-[var(--brand-signal)]" />
            <span>
              {APP_META.brandWord} / {APP_META.code} · LOCAL DATA WORKBENCH
            </span>
          </div>
          <span className="tabular-nums tracking-[0.12em]">v{APP_META.version}</span>
        </div>

        {/* Asymmetric Editorial Spread (7 : 5) */}
        <div className="grid grid-cols-1 md:grid-cols-12 border-b border-[var(--swiss-rule)]">
          {/* Left Primary Stage */}
          <div className="md:col-span-7 md:pr-10 py-10 md:border-r md:border-[var(--swiss-rule)] flex flex-col justify-between gap-9">
            <div className="space-y-3">
              <h1 className="text-[48px] sm:text-[54px] font-semibold tracking-[-0.04em] leading-none text-[var(--swiss-ink)]">
                Grid21
              </h1>
              <p className="text-[13px] text-[var(--swiss-ink-secondary)] leading-relaxed max-w-[400px]">
                纯会话式本地大表清洗工作台。拖入任意表格文件即可就地审阅、多表关联、SQL 探索与流式导出。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={onOpenFiles}
                className="swiss-btn-primary inline-flex items-center gap-2.5 h-10 px-5 text-[13.5px] font-medium cursor-pointer"
              >
                <FolderOpen className="w-4 h-4 stroke-[1.75]" />
                <span>打开本地文件</span>
                <ArrowUpRight className="w-3.5 h-3.5 opacity-80" />
              </button>
              <button
                type="button"
                onClick={onCreateBlank}
                className="swiss-btn-secondary inline-flex items-center gap-2 h-10 px-4 text-[13.5px] font-medium cursor-pointer"
              >
                <Plus className="w-4 h-4 stroke-[1.75]" />
                <span>新建空白表</span>
              </button>
            </div>
          </div>

          {/* Right Colophon Specification Index */}
          <aside className="md:col-span-5 md:pl-10 py-10 flex flex-col justify-between gap-6">
            <div className="space-y-4">
              <div className="font-mono text-[10px] tracking-[0.22em] uppercase text-[var(--swiss-ink-muted)]">
                INDEX · SPECIFICATIONS
              </div>

              <dl className="divide-y divide-[var(--swiss-rule)] border-t border-b border-[var(--swiss-rule)]">
                <div className="py-3 flex items-baseline justify-between gap-4">
                  <dt className="font-mono text-[10px] tracking-[0.16em] uppercase text-[var(--swiss-ink-muted)] shrink-0">
                    FORMATS
                  </dt>
                  <dd className="font-mono text-[11.5px] text-[var(--swiss-ink)] text-right leading-relaxed">
                    {SUPPORTED_FORMATS.join(" / ")}
                  </dd>
                </div>

                <div className="py-3 flex items-baseline justify-between gap-4">
                  <dt className="font-mono text-[10px] tracking-[0.16em] uppercase text-[var(--swiss-ink-muted)] shrink-0">
                    ENGINE
                  </dt>
                  <dd className="font-mono text-[11.5px] text-[var(--swiss-ink-secondary)] text-right">
                    DuckDB · In-Session
                  </dd>
                </div>

                <div className="py-3 flex items-baseline justify-between gap-4">
                  <dt className="font-mono text-[10px] tracking-[0.16em] uppercase text-[var(--swiss-ink-muted)] shrink-0">
                    DROP ZONE
                  </dt>
                  <dd className="text-[12px] text-[var(--swiss-ink-secondary)] text-right">
                    支持直接拖入多文件
                  </dd>
                </div>
              </dl>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pt-1">
              {SHORTCUT_INDEX.map((item) => (
                <div
                  key={item.key}
                  className="inline-flex items-center gap-1.5 text-[11px] text-[var(--swiss-ink-muted)]"
                >
                  <span className="swiss-kbd">{item.key}</span>
                  <span>{item.desc}</span>
                </div>
              ))}
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
};
