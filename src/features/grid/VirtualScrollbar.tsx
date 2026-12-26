import React, { useLayoutEffect, useRef } from "react";
import { computeThumbMetrics, ratioToTopRow } from "./scrollMath";

interface VirtualScrollbarProps {
  disabled?: boolean;
  totalRows: number;
  visibleRowCapacity: number;
  topRow: number;
  height: number;
  onTopRowChange: (nextTopRow: number) => void;
}

export const VirtualScrollbar: React.FC<VirtualScrollbarProps> = ({
  disabled = false,
  totalRows,
  visibleRowCapacity,
  topRow,
  height,
  onTopRowChange,
}) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, [disabled]);

  const { thumbSize, thumbTop, scrollable } = computeThumbMetrics(
    height,
    totalRows,
    visibleRowCapacity,
    topRow,
    36
  );

  if (!scrollable) {
    return (
      <div
        className="w-2.5 shrink-0 border-l"
        style={{
          height,
          backgroundColor: "var(--swiss-surface)",
          borderColor: "var(--grid-header-line)",
        }}
      />
    );
  }

  const travel = Math.max(1, height - thumbSize);

  const handleThumbMouseDown = (e: React.MouseEvent) => {
    if (disabled) return;
    e.preventDefault();
    e.stopPropagation();
    const startY = e.clientY;
    const startThumbTop = thumbTop;

    const onMove = (ev: MouseEvent) => {
      const nextTop = Math.min(travel, Math.max(0, startThumbTop + (ev.clientY - startY)));
      const ratio = nextTop / travel;
      onTopRowChange(ratioToTopRow(ratio, totalRows, visibleRowCapacity));
    };
    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", cleanup);
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
    };
    dragCleanupRef.current?.();
    dragCleanupRef.current = cleanup;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", cleanup);
  };

  const handleTrackMouseDown = (e: React.MouseEvent) => {
    if (disabled) return;
    if (!trackRef.current) return;
    const rect = trackRef.current.getBoundingClientRect();
    const clickY = e.clientY - rect.top - thumbSize / 2;
    const ratio = Math.min(1, Math.max(0, clickY / travel));
    onTopRowChange(ratioToTopRow(ratio, totalRows, visibleRowCapacity));
  };

  return (
    <div
      ref={trackRef} aria-disabled={disabled}
      onMouseDown={handleTrackMouseDown}
      className="relative w-2.5 shrink-0 cursor-pointer border-l select-none"
      style={{
        height,
        backgroundColor: "var(--swiss-surface)",
        borderColor: "var(--grid-header-line)",
      }}
    >
      <div
        onMouseDown={handleThumbMouseDown}
        className="absolute left-[2px] right-[2px] rounded-[3px] opacity-50 hover:opacity-85 transition-opacity"
        style={{
          top: thumbTop,
          height: thumbSize,
          backgroundColor: "var(--swiss-ink-muted)",
        }}
      />
    </div>
  );
};

interface HorizontalScrollbarProps {
  disabled?: boolean;
  totalWidth: number;
  viewportWidth: number;
  scrollLeft: number;
  onScrollLeftChange: (nextLeft: number) => void;
}

export const HorizontalScrollbar: React.FC<HorizontalScrollbarProps> = ({
  disabled = false,
  totalWidth,
  viewportWidth,
  scrollLeft,
  onScrollLeftChange,
}) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, [disabled]);

  const maxScroll = Math.max(0, totalWidth - viewportWidth);
  if (maxScroll <= 0) return null;

  const handleTrackMouseDown = (e: React.MouseEvent) => {
    if (disabled) return;
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const trackW = rect.width;
    const thumbW = Math.min(trackW, Math.max(40, (viewportWidth / totalWidth) * trackW));
    const travel = Math.max(1, trackW - thumbW);
    const clickX = e.clientX - rect.left - thumbW / 2;
    const ratio = Math.min(1, Math.max(0, clickX / travel));
    onScrollLeftChange(Math.round(ratio * maxScroll));
  };

  const handleThumbMouseDown = (e: React.MouseEvent) => {
    if (disabled) return;
    e.preventDefault();
    e.stopPropagation();
    const el = trackRef.current;
    if (!el) return;
    const trackW = el.getBoundingClientRect().width;
    const thumbW = Math.min(trackW, Math.max(40, (viewportWidth / totalWidth) * trackW));
    const travel = Math.max(1, trackW - thumbW);
    const startX = e.clientX;
    const startLeft = (scrollLeft / maxScroll) * travel;

    const onMove = (ev: MouseEvent) => {
      const next = Math.min(travel, Math.max(0, startLeft + (ev.clientX - startX)));
      onScrollLeftChange(Math.round((next / travel) * maxScroll));
    };
    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", cleanup);
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
    };
    dragCleanupRef.current?.();
    dragCleanupRef.current = cleanup;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", cleanup);
  };

  const thumbPercent = Math.min(100, Math.max(8, (viewportWidth / totalWidth) * 100));
  const leftPercent = (scrollLeft / maxScroll) * (100 - thumbPercent);

  return (
    <div
      className="h-2.5 flex items-center border-t shrink-0 select-none"
      style={{
        backgroundColor: "var(--swiss-surface)",
        borderColor: "var(--grid-header-line)",
      }}
    >
      <div
        ref={trackRef} aria-disabled={disabled}
        onMouseDown={handleTrackMouseDown}
        className="relative flex-1 h-full cursor-pointer"
      >
        <div
          onMouseDown={handleThumbMouseDown}
          className="absolute top-[2px] bottom-[2px] rounded-[3px] opacity-50 hover:opacity-85 transition-opacity"
          style={{
            left: `${leftPercent}%`,
            width: `${thumbPercent}%`,
            backgroundColor: "var(--swiss-ink-muted)",
          }}
        />
      </div>
      {/* 右下角滚动条交汇留白块 */}
      <div
        className="w-2.5 h-full border-l shrink-0"
        style={{ borderColor: "var(--grid-header-line)" }}
      />
    </div>
  );
};
