import { api } from "../../api/tauri";
import { formatError, type ImportSpec, type ReloadPreviewResponse } from "../../types/grid";

export type ReloadPreview =
  | { spec: ImportSpec; data: ReloadPreviewResponse; error: null }
  | { spec: ImportSpec; data: null; error: string };

export async function loadReloadPreview(spec: ImportSpec): Promise<ReloadPreview> {
  try {
    const data = await api.previewReload(spec);
    if (!data.headers.length) {
      return { spec, data: null, error: "未解析到任何列，请检查源文件和跳过行数。" };
    }
    return { spec, data, error: null };
  } catch (e) {
    return { spec, data: null, error: formatError(e).message };
  }
}

// 弹窗重开也共用一个解析槽。已提交的 IPC 允许完成，等待期间只保留最新参数。
let running = false;
let pending: (() => void) | null = null;

export function scheduleReloadPreview(spec: ImportSpec, publish: (result: ReloadPreview) => void) {
  let cancelled = false;
  const run = async () => {
    running = true;
    try {
      const result = await loadReloadPreview(spec);
      if (!cancelled) publish(result);
    } finally {
      running = false;
      const next = pending;
      pending = null;
      next?.();
    }
  };
  const timer = setTimeout(() => {
    if (running) pending = run;
    else void run();
  }, 300);
  return () => {
    cancelled = true;
    clearTimeout(timer);
    if (pending === run) pending = null;
  };
}

// 修改参数和重试都会生成新对象，旧响应在下一次 effect 执行前也不能用于提交。
export function currentPreview(spec: ImportSpec, result: ReloadPreview | null) {
  return result?.spec === spec ? result : null;
}
