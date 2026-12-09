import React, { useEffect, useRef } from "react";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { SidebarSchemaTree } from "./SidebarSchemaTree";
import { SidebarSheetList } from "./SidebarSheetList";

export const WorkspaceSidebar: React.FC = () => {
  const sheetCount = useWorkspaceStore((s) => s.sheets.length);
  const sidebarOpen = useWorkspaceStore((s) => s.sidebarOpen);
  const sidebarWidth = useWorkspaceStore((s) => s.sidebarWidth);
  const setSidebarWidth = useWorkspaceStore((s) => s.setSidebarWidth);
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
    };
  }, []);

  // 空态自动隐藏侧栏，或用户手动收起时隐藏
  if (sheetCount === 0 || !sidebarOpen) return null;

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    resizeCleanupRef.current?.();
    const startX = e.clientX;
    const startW = sidebarWidth;
    const onMove = (ev: MouseEvent) => {
      setSidebarWidth(startW + (ev.clientX - startX));
    };
    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", cleanup);
      if (resizeCleanupRef.current === cleanup) resizeCleanupRef.current = null;
    };
    resizeCleanupRef.current = cleanup;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", cleanup);
  };

  return (
    <aside
      className="relative h-full flex flex-col border-r shrink-0 select-none"
      style={{
        width: sidebarWidth,
        backgroundColor: "var(--md-surface-container-low)",
        borderColor: "var(--grid-header-line)",
      }}
    >
      <SidebarSheetList />
      <SidebarSchemaTree />

      {/* 右侧拖拽调宽细条 */}
      <div
        onMouseDown={startResize}
        title="拖拽调整大纲栏宽度"
        className="absolute top-0 right-0 bottom-0 w-1 cursor-ew-resize hover:bg-[var(--md-primary)]/45 transition-colors"
      />
    </aside>
  );
};
