import React, { useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { ArrowUpRight, Monitor, Moon, RefreshCw, Sun } from "lucide-react";
import { APP_META } from "../../app.meta";
import { PageHeader, SwissSwitch, isTauriRuntime, type ThemeMode } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";

const THEME_OPTIONS: Array<{ value: ThemeMode; code: string; label: string; icon: React.ReactNode }> = [
  { value: "system", code: "SYS", label: "跟随系统", icon: <Monitor className="w-3.5 h-3.5" /> },
  { value: "light", code: "LIGHT", label: "纸白浅色", icon: <Sun className="w-3.5 h-3.5" /> },
  { value: "dark", code: "DARK", label: "深炭暗色", icon: <Moon className="w-3.5 h-3.5" /> },
];

const ROW_HEIGHT_OPTIONS: Array<{ value: 30 | 36; code: string; label: string }> = [
  { value: 30, code: "30PX", label: "紧凑" },
  { value: 36, code: "36PX", label: "舒适" },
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

  const [appVersion, setAppVersion] = useState(APP_META.version);
  const themeBtnRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const rowHeightBtnRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let alive = true;
    void getVersion()
      .then((v) => {
        if (alive && v) setAppVersion(v);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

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

              <div
                role="radiogroup"
                aria-label="界面主题"
                className="inline-flex items-center gap-5 shrink-0"
              >
                {THEME_OPTIONS.map((opt, idx) => {
                  const active = themeMode === opt.value;
                  return (
                    <button
                      key={opt.value}
                      ref={(el) => {
                        themeBtnRefs.current[idx] = el;
                      }}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      tabIndex={active ? 0 : -1}
                      onClick={() => setThemeMode(opt.value)}
                      onKeyDown={(e) => {
                        if (e.key === "ArrowRight" || e.key === "ArrowDown") {
                          e.preventDefault();
                          const next = (idx + 1) % THEME_OPTIONS.length;
                          themeBtnRefs.current[next]?.focus();
                          setThemeMode(THEME_OPTIONS[next].value);
                        } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
                          e.preventDefault();
                          const prev = (idx - 1 + THEME_OPTIONS.length) % THEME_OPTIONS.length;
                          themeBtnRefs.current[prev]?.focus();
                          setThemeMode(THEME_OPTIONS[prev].value);
                        }
                      }}
                      className={`relative pb-1.5 inline-flex items-center gap-1.5 text-[12px] transition-colors cursor-pointer ${
                        active
                          ? "text-[var(--swiss-ink)] font-medium"
                          : "text-[var(--swiss-ink-muted)] hover:text-[var(--swiss-ink-secondary)]"
                      }`}
                    >
                      {opt.icon}
                      <span>{opt.label}</span>
                      {active && (
                        <span className="absolute left-0 right-0 bottom-0 h-[1.5px] bg-[var(--brand-signal)]" />
                      )}
                    </button>
                  );
                })}
              </div>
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

              <div
                role="radiogroup"
                aria-label="网格行高"
                className="inline-flex items-center gap-5 shrink-0"
              >
                {ROW_HEIGHT_OPTIONS.map((opt, idx) => {
                  const active = rowHeight === opt.value;
                  return (
                    <button
                      key={opt.value}
                      ref={(el) => {
                        rowHeightBtnRefs.current[idx] = el;
                      }}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      tabIndex={active ? 0 : -1}
                      onClick={() => setRowHeight(opt.value)}
                      onKeyDown={(e) => {
                        if (e.key === "ArrowRight" || e.key === "ArrowDown") {
                          e.preventDefault();
                          const next = (idx + 1) % ROW_HEIGHT_OPTIONS.length;
                          rowHeightBtnRefs.current[next]?.focus();
                          setRowHeight(ROW_HEIGHT_OPTIONS[next].value);
                        } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
                          e.preventDefault();
                          const prev = (idx - 1 + ROW_HEIGHT_OPTIONS.length) % ROW_HEIGHT_OPTIONS.length;
                          rowHeightBtnRefs.current[prev]?.focus();
                          setRowHeight(ROW_HEIGHT_OPTIONS[prev].value);
                        }
                      }}
                      className={`relative pb-1.5 font-mono text-[11.5px] tracking-[0.06em] tabular-nums transition-colors cursor-pointer ${
                        active
                          ? "text-[var(--swiss-ink)] font-medium"
                          : "text-[var(--swiss-ink-muted)] hover:text-[var(--swiss-ink-secondary)]"
                      }`}
                    >
                      <span>
                        {opt.label} · {opt.code}
                      </span>
                      {active && (
                        <span className="absolute left-0 right-0 bottom-0 h-[1.5px] bg-[var(--brand-signal)]" />
                      )}
                    </button>
                  );
                })}
              </div>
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
            <div className="py-5 flex items-start justify-between gap-4">
              <div className="min-w-0 space-y-1">
                <div className="flex items-baseline gap-2.5 flex-wrap font-mono">
                  <span className="text-[14px] font-medium text-[var(--swiss-ink)] tabular-nums">
                    v{updateInfo?.currentVersion ?? appVersion}
                  </span>
                  {updateInfo?.hasUpdate && (
                    <span className="text-[11px] text-[var(--swiss-accent)] tabular-nums">
                      / 发现 v{updateInfo.latestVersion}
                    </span>
                  )}
                </div>
                <div className="font-mono text-[11px] text-[var(--swiss-ink-muted)] truncate">
                  {updateCheckError
                    ? updateCheckError
                    : updateInfo
                      ? updateInfo.hasUpdate
                        ? "GitHub Releases 已有新版本可下载"
                        : "当前已是最新版本（仅手动检查）"
                      : "手动检查 KrayZerld/Grid21 最新版本"}
                </div>
              </div>

              <div className="shrink-0 flex items-center gap-4 pt-0.5">
                {updateInfo?.hasUpdate && (
                  <button
                    type="button"
                    onClick={() => void openReleaseUrl(updateInfo.releaseUrl)}
                    className="inline-flex items-center gap-1 font-mono text-[10.5px] tracking-[0.14em] uppercase text-[var(--swiss-accent)] underline underline-offset-4 cursor-pointer"
                  >
                    <span>DOWNLOAD</span>
                    <ArrowUpRight className="w-3 h-3" />
                  </button>
                )}
                <button
                  type="button"
                  disabled={checkingUpdate}
                  onClick={() => void checkAppUpdate()}
                  className="inline-flex items-center gap-1.5 font-mono text-[10.5px] tracking-[0.14em] uppercase text-[var(--swiss-ink-secondary)] hover:text-[var(--swiss-ink)] underline underline-offset-4 decoration-[var(--swiss-rule-strong)] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <RefreshCw className={`w-3 h-3 ${checkingUpdate ? "animate-spin" : ""}`} />
                  <span>{checkingUpdate ? "CHECKING" : "CHECK"}</span>
                </button>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
