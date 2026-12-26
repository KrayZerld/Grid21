import React from "react";
import type { ColumnType } from "../../types/grid";

export function shortTypeTag(t: ColumnType): {
  label: string;
  colorVar: string;
  bgVar: string;
} {
  switch (t) {
    case "BIGINT":
      return {
        label: "123",
        colorVar: "var(--grid-badge-num-fg)",
        bgVar: "var(--grid-badge-num-bg)",
      };
    case "DOUBLE":
      return {
        label: "1.2",
        colorVar: "var(--grid-badge-num-fg)",
        bgVar: "var(--grid-badge-num-bg)",
      };
    case "DATE":
      return {
        label: "DATE",
        colorVar: "var(--grid-badge-date-fg)",
        bgVar: "var(--grid-badge-date-bg)",
      };
    case "TIMESTAMP":
      return {
        label: "TIME",
        colorVar: "var(--grid-badge-date-fg)",
        bgVar: "var(--grid-badge-date-bg)",
      };
    case "BOOLEAN":
      return {
        label: "T/F",
        colorVar: "var(--grid-badge-bool-fg)",
        bgVar: "var(--grid-badge-bool-bg)",
      };
    default:
      return {
        label: "Aa",
        colorVar: "var(--grid-badge-text-fg)",
        bgVar: "var(--grid-badge-text-bg)",
      };
  }
}

interface ColumnTypeBadgeProps {
  dataType: ColumnType;
  suffix?: string;
  title?: string;
}

export const ColumnTypeBadge: React.FC<ColumnTypeBadgeProps> = ({
  dataType,
  suffix = "",
  title,
}) => {
  const tag = shortTypeTag(dataType);
  return (
    <span
      className="px-1.5 py-[1px] rounded-[3px] text-[10px] font-mono font-medium shrink-0"
      style={{
        backgroundColor: tag.bgVar,
        color: tag.colorVar,
      }}
      data-tooltip={title ?? dataType}
    >
      {tag.label}
      {suffix}
    </span>
  );
};
