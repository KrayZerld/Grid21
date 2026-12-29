import { ArrowUpRight, RefreshCw } from "lucide-react";
import type { UpdateState } from "../lib/updateCheck";

export interface ReleaseUpdateRowProps {
  /** Current app version string without leading `v` (e.g. `"0.5.1"`) */
  currentVersion: string;
  /** Repository display label (kept for API compatibility) */
  repoLabel: string;
  state: UpdateState;
  onCheck: () => void;
  onOpenRelease: (releaseUrl: string) => void;
  className?: string;
}

/**
 * Compact Swiss manual GitHub Releases update check row for Settings pages.
 */
export function ReleaseUpdateRow({
  currentVersion,
  state,
  onCheck,
  onOpenRelease,
  className = "",
}: ReleaseUpdateRowProps) {
  const checking = state.status === "checking";
  const info = state.status === "success" ? state.info : null;
  const displayVersion = info?.currentVersion ?? currentVersion;

  return (
    <div className={`py-3.5 flex items-center justify-between gap-4 ${className}`}>
      <div className="min-w-0 flex items-center gap-2.5 flex-wrap">
        <span className="text-[13.5px] font-medium text-[var(--swiss-ink)]">检查更新</span>
        <span className="font-mono text-[11.5px] text-[var(--swiss-ink-muted)] tabular-nums">
          v{displayVersion}
        </span>
        {info?.hasUpdate && (
          <span className="font-mono text-[11.5px] text-[var(--swiss-accent)] tabular-nums">
            → v{info.latestVersion}
          </span>
        )}
        {state.status === "error" && (
          <span
            role="status"
            aria-live="polite"
            className="font-mono text-[11px] text-[var(--swiss-danger)] truncate max-w-xs"
            title={state.message}
          >
            {state.message}
          </span>
        )}
      </div>

      <div className="shrink-0 flex items-center gap-3.5">
        {info?.hasUpdate && (
          <button
            type="button"
            onClick={() => onOpenRelease(info.releaseUrl)}
            className="inline-flex items-center gap-1 font-mono text-[10.5px] tracking-[0.14em] uppercase text-[var(--swiss-accent)] underline underline-offset-4 cursor-pointer rounded-[2px]"
          >
            <span>DOWNLOAD</span>
            <ArrowUpRight className="w-3 h-3" />
          </button>
        )}
        <button
          type="button"
          disabled={checking}
          aria-busy={checking || undefined}
          onClick={onCheck}
          className="inline-flex items-center gap-1.5 font-mono text-[10.5px] tracking-[0.14em] uppercase text-[var(--swiss-ink-secondary)] hover:text-[var(--swiss-ink)] underline underline-offset-4 decoration-[var(--swiss-rule-strong)] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed rounded-[2px]"
        >
          <RefreshCw className={`w-3 h-3 ${checking ? "animate-spin" : ""}`} />
          <span>{checking ? "CHECKING" : "CHECK"}</span>
        </button>
      </div>
    </div>
  );
}
