import React from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { APP_META } from "../../app.meta";
import {
  PageHeader,
  ReleaseUpdateRow,
  SwissRadioGroup,
  SwissSwitch,
  toUpdateState,
  useAppVersion,
  type SwissRadioOption,
  type ThemeMode,
} from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";

const THEME_OPTIONS: readonly SwissRadioOption<ThemeMode>[] = [
  { value: "system", label: "跟随系统", icon: <Monitor className="w-3.5 h-3.5" /> },
  { value: "light", label: "纸白浅色", icon: <Sun className="w-3.5 h-3.5" /> },
  { value: "dark", label: "深炭暗色", icon: <Moon className="w-3.5 h-3.5" /> },
];

const ROW_HEIGHT_OPTIONS: readonly SwissRadioOption<30 | 36>[] = [
  { value: 30, label: "紧凑 · 30PX" },
  { value: 36, label: "舒适 · 36PX" },
];

export const SettingsPage: React.FC = () => {
  const themeMode = useWorkspaceStore((s) => s.themeMode);
  const resolvedTheme = useWorkspaceStore((s) => s.resolvedTheme);
  const setThemeMode = useWorkspaceStore((s) => s.setThemeMode);
  const rowHeight = useWorkspaceStore((s) => s.rowHeight);
  const setRowHeight = useWorkspaceStore((s) => s.setRowHeight);
  const showNullBadge = useWorkspaceStore((s) => s.showNullBadge);
  const setShowNullBadge = useWorkspaceStore((s) => s.setShowNullBadge);
  const updateInfo = useWorkspaceStore((s) => s.updateInfo);
  const checkingUpdate = useWorkspaceStore((s) => s.checkingUpdate);
  const updateCheckError = useWorkspaceStore((s) => s.updateCheckError);
  const checkAppUpdate = useWorkspaceStore((s) => s.checkAppUpdate);
  const openReleaseUrl = useWorkspaceStore((s) => s.openReleaseUrl);

  const appVersion = useAppVersion(APP_META.version);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-[var(--swiss-bg)] text-[var(--swiss-ink)]">
      <div className="page-enter w-full max-w-[1040px] mx-auto px-8 py-7 pb-14">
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

        {/* Section 01: Appearance */}
        <section className="py-7 border-b border-[var(--swiss-rule)] space-y-5">
          <div className="flex items-center justify-between gap-3 font-mono text-[10px] tracking-[0.22em] uppercase text-[var(--swiss-ink-muted)]">
            <span>01 · APPEARANCE</span>
            <span className="tracking-[0.14em]">
              {themeMode === "system"
                ? `FOLLOWING OS · ${resolvedTheme === "dark" ? "DARK" : "LIGHT"}`
                : themeMode === "dark"
                  ? "INDUSTRIAL CHARCOAL"
                  : "NEUTRAL PAPER"}
            </span>
          </div>

          <div className="divide-y divide-[var(--swiss-rule)] border-t border-[var(--swiss-rule)]">
            <div className="py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-5">
              <div className="min-w-0 space-y-1">
                <div className="text-[14.5px] font-medium text-[var(--swiss-ink)]">
                  界面主题
                </div>
                <p className="text-xs text-[var(--swiss-ink-secondary)] leading-relaxed">
                  中性纸白 / 工业深炭双态画布，默认实时跟随操作系统明暗外观。
                </p>
              </div>

              <SwissRadioGroup
                value={themeMode}
                options={THEME_OPTIONS}
                onChange={setThemeMode}
                ariaLabel="界面主题"
              />
            </div>
          </div>
        </section>

        {/* Section 02: Grid View */}
        <section className="py-7 border-b border-[var(--swiss-rule)] space-y-5">
          <div className="flex items-center justify-between gap-3 font-mono text-[10px] tracking-[0.22em] uppercase text-[var(--swiss-ink-muted)]">
            <span>02 · GRID VIEW</span>
            <span className="tracking-[0.14em] tabular-nums">
              ROW {rowHeight}PX · NULL {showNullBadge ? "BADGE" : "PLAIN"}
            </span>
          </div>

          <div className="divide-y divide-[var(--swiss-rule)] border-t border-[var(--swiss-rule)]">
            {/* Row Height */}
            <div className="py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-5">
              <div className="min-w-0 space-y-1">
                <div className="text-[14.5px] font-medium text-[var(--swiss-ink)]">
                  表格行高密度
                </div>
                <p className="text-xs text-[var(--swiss-ink-secondary)] leading-relaxed">
                  调整数据网格每行高度，平衡单屏信息密度与长时间审阅舒适度。
                </p>
              </div>

              <SwissRadioGroup
                value={rowHeight}
                options={ROW_HEIGHT_OPTIONS}
                onChange={setRowHeight}
                ariaLabel="表格行高密度"
                mono
              />
            </div>

            {/* NULL Badge */}
            <div className="py-5 flex items-center justify-between gap-6">
              <div className="min-w-0 space-y-1">
                <div className="text-[14.5px] font-medium text-[var(--swiss-ink)]">
                  显示 NULL 徽章
                </div>
                <p className="text-xs text-[var(--swiss-ink-secondary)] leading-relaxed">
                  以弱化等宽标签标出空值单元格，便于区分空字符串与缺失值。
                </p>
              </div>

              <SwissSwitch
                checked={showNullBadge}
                onToggle={() => setShowNullBadge(!showNullBadge)}
                ariaLabel="显示 NULL 徽章"
              />
            </div>
          </div>
        </section>

        {/* Section 03: Release & Manual Update Check */}
        <section className="py-7 space-y-5">
          <div className="flex items-center justify-between gap-3 font-mono text-[10px] tracking-[0.22em] uppercase text-[var(--swiss-ink-muted)]">
            <span>03 · RELEASE</span>
            <span className="tracking-[0.14em]">MANUAL CHECK ONLY</span>
          </div>

          <div className="divide-y divide-[var(--swiss-rule)] border-t border-b border-[var(--swiss-rule)]">
            <ReleaseUpdateRow
              currentVersion={appVersion}
              repoLabel="KrayZerld/Grid21"
              state={toUpdateState({
                checking: checkingUpdate,
                info: updateInfo,
                error: updateCheckError,
              })}
              onCheck={() => void checkAppUpdate()}
              onOpenRelease={(url) => void openReleaseUrl(url)}
            />
          </div>
        </section>
      </div>
    </div>
  );
};
