import React from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import type { ThemeMode } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string; icon: React.ReactNode }> = [
  { value: "system", label: "跟随系统", icon: <Monitor className="w-3.5 h-3.5" /> },
  { value: "light", label: "纸白浅色", icon: <Sun className="w-3.5 h-3.5" /> },
  { value: "dark", label: "深炭暗色", icon: <Moon className="w-3.5 h-3.5" /> },
];

const ROW_HEIGHT_OPTIONS: Array<{ value: 30 | 36; label: string }> = [
  { value: 30, label: "紧凑 30px" },
  { value: 36, label: "舒适 36px" },
];

export const SettingsPage: React.FC = () => {
  const themeMode = useWorkspaceStore((s) => s.themeMode);
  const resolvedTheme = useWorkspaceStore((s) => s.resolvedTheme);
  const setThemeMode = useWorkspaceStore((s) => s.setThemeMode);
  const rowHeight = useWorkspaceStore((s) => s.rowHeight);
  const setRowHeight = useWorkspaceStore((s) => s.setRowHeight);
  const showNullBadge = useWorkspaceStore((s) => s.showNullBadge);
  const setShowNullBadge = useWorkspaceStore((s) => s.setShowNullBadge);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-6 sm:px-10 py-8 bg-[var(--swiss-bg)] text-[var(--swiss-ink)]">
      <div className="w-full max-w-[920px] mx-auto space-y-7 pb-12">
        {/* Header */}
        <div className="pb-5 border-b border-[var(--swiss-rule)] flex items-end justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 font-mono text-[10.5px] tracking-[0.14em] uppercase text-[var(--swiss-ink-secondary)]">
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--brand-signal)]" />
              <span>PREFERENCES</span>
            </div>
            <h1 className="mt-1.5 text-[34px] font-semibold tracking-[-0.035em] leading-none text-[var(--swiss-ink)]">
              设置
            </h1>
          </div>

          <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--swiss-ink-secondary)] shrink-0 pb-0.5">
            <span className="swiss-kbd">Esc</span>
            <span>返回</span>
          </div>
        </div>

        {/* Appearance & Grid Display */}
        <section className="rounded-[4px] bg-[var(--swiss-surface)] border border-[var(--swiss-rule)] p-5 space-y-5">
          <div className="swiss-mono-label text-[var(--swiss-ink-secondary)]">APPEARANCE &amp; GRID · 外观与表格视图</div>

          {/* Theme */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="text-[13px] font-medium text-[var(--swiss-ink)]">
                界面主题
              </div>
              <div className="text-[12px] text-[var(--swiss-ink-secondary)]">
                中性纸白 / 工业深炭双态画布，默认跟随系统
                {themeMode === "system"
                  ? `（当前为${resolvedTheme === "dark" ? "深色" : "浅色"}）`
                  : ""}
              </div>
            </div>
            <div role="group" aria-label="界面主题" className="inline-flex p-0.5 rounded-[4px] border border-[var(--swiss-rule)] bg-[var(--swiss-bg)] shrink-0">
              {THEME_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={themeMode === opt.value}
                  onClick={() => setThemeMode(opt.value)}
                  className={`h-7 px-2.5 rounded-[3px] text-[12px] flex items-center gap-1.5 transition-colors cursor-pointer ${
                    themeMode === opt.value
                      ? "bg-[var(--swiss-accent-fill)] text-[var(--swiss-accent-ink)] font-medium"
                      : "text-[var(--swiss-ink-secondary)] hover:text-[var(--swiss-ink)]"
                  }`}
                >
                  {opt.icon}
                  <span>{opt.label}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Row Height */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-[var(--swiss-rule)]">
            <div>
              <div className="text-[13px] font-medium text-[var(--swiss-ink)]">
                表格行高密度
              </div>
              <div className="text-[12px] text-[var(--swiss-ink-secondary)]">
                调整数据网格每行高度，平衡单屏信息量与阅读舒适度
              </div>
            </div>
            <div role="group" aria-label="网格行高" className="inline-flex p-0.5 rounded-[4px] border border-[var(--swiss-rule)] bg-[var(--swiss-bg)] shrink-0">
              {ROW_HEIGHT_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={rowHeight === opt.value}
                  onClick={() => setRowHeight(opt.value)}
                  className={`h-7 px-2.5 rounded-[3px] text-[12px] font-mono transition-colors cursor-pointer ${
                    rowHeight === opt.value
                      ? "bg-[var(--swiss-accent-fill)] text-[var(--swiss-accent-ink)] font-medium"
                      : "text-[var(--swiss-ink-secondary)] hover:text-[var(--swiss-ink)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* NULL Badge */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-[var(--swiss-rule)]">
            <div>
              <div className="text-[13px] font-medium text-[var(--swiss-ink)]">
                显示 NULL 徽章
              </div>
              <div className="text-[12px] text-[var(--swiss-ink-secondary)]">
                以弱化等宽标签标出空值单元格，便于区分空字符串与缺失值
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-label="显示 NULL 徽章"
              aria-checked={showNullBadge}
              onClick={() => setShowNullBadge(!showNullBadge)}
              className="relative inline-flex items-center w-9 h-5 rounded-full transition-colors cursor-pointer shrink-0"
              style={{
                backgroundColor: showNullBadge
                  ? "var(--swiss-accent)"
                  : "var(--swiss-ink-muted)",
              }}
            >
              <span
                className="inline-block w-3.5 h-3.5 rounded-full bg-white transition-transform"
                style={{
                  transform: showNullBadge ? "translateX(19px)" : "translateX(3px)",
                }}
              />
            </button>
          </div>
        </section>
      </div>
    </div>
  );
};
