import React, { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Maximize2, Minimize2, Minus, X } from "lucide-react";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError } from "../../types/grid";

export const WindowControls: React.FC = () => {
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    let disposed = false;
    const win = getCurrentWindow();
    win
      .isMaximized()
      .then((val) => {
        if (!disposed) setIsMaximized(val);
      })
      .catch(() => {});
    let unlisten: (() => void) | null = null;
    win
      .onResized(() => {
        if (disposed) return;
        win
          .isMaximized()
          .then((val) => {
            if (!disposed) setIsMaximized(val);
          })
          .catch(() => {});
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const handleCloseWindow = async () => {
    try {
      await getCurrentWindow().close();
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  return (
    <div className="flex items-center h-full">
      <button
        type="button"
        onClick={() => void getCurrentWindow().minimize()}
        className="w-11 h-full flex items-center justify-center hover:bg-black/8 dark:hover:bg-white/10 transition-colors cursor-pointer"
        title="最小化"
      >
        <Minus className="w-4 h-4" />
      </button>
      <button
        type="button"
        onClick={() => void getCurrentWindow().toggleMaximize()}
        className="w-11 h-full flex items-center justify-center hover:bg-black/8 dark:hover:bg-white/10 transition-colors cursor-pointer"
        title={isMaximized ? "向下还原" : "最大化"}
      >
        {isMaximized ? (
          <Minimize2 className="w-3.5 h-3.5" />
        ) : (
          <Maximize2 className="w-3.5 h-3.5" />
        )}
      </button>
      <button
        type="button"
        onClick={() => void handleCloseWindow()}
        className="w-11 h-full flex items-center justify-center hover:bg-[#b42318] hover:text-white transition-colors cursor-pointer"
        title="关闭"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
};
