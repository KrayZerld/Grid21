import { create } from "zustand";
import type {
  FormulaHint,
  GridSelection,
  ProgressPayload,
  SelectionStats,
  SheetMeta,
} from "../types/grid";

export type ModalKind =
  | null
  | "vlookup"
  | "merge"
  | "dedup"
  | "export"
  | "reload"
  | "findReplace"
  | "about"
  | "closeConfirm";

export interface HeavyOpPrompt {
  title: string;
  description: string;
  isActiveViewBlock?: boolean;
  onConfirm: () => Promise<void> | void;
  onExtractNewSheet?: () => Promise<void> | void;
}

export interface ToastItem {
  id: string;
  kind: "info" | "success" | "warning" | "error";
  message: string;
}

interface WorkspaceStore {
  sheets: SheetMeta[];
  activeSheetId: string | null;
  selection: GridSelection;
  activeCellValue: string;
  activeCellIsNull: boolean;
  lastFormulaHint: FormulaHint | null;
  selectionStats: SelectionStats | null;
  gridVersion: number; // 递增以触发 CanvasGrid 清空缓存重绘

  // UI 布局与偏好
  themeMode: "system" | "light" | "dark";
  resolvedTheme: "light" | "dark";
  showNullBadge: boolean;
  rowHeight: 30 | 36;
  sidebarOpen: boolean;
  sidebarWidth: number;
  commandPaletteOpen: boolean;
  sqlDrawerOpen: boolean;
  sqlDrawerHeight: number;
  sqlInsertRequest: { text: string; seq: number } | null;
  activeModal: ModalKind;
  heavyOpPrompt: HeavyOpPrompt | null;
  progress: ProgressPayload | null;
  progressTasks: Record<string, ProgressPayload>;
  toasts: ToastItem[];
  scrollRequest: { row: number; col: number; seq: number } | null;

  // Actions
  setSheets: (sheets: SheetMeta[], activateId?: string | null) => void;
  upsertSheet: (sheet: SheetMeta, activate?: boolean) => void;
  setActiveSheetId: (id: string | null) => void;
  setSelection: (sel: GridSelection) => void;
  setActiveCellValue: (val: string, isNull?: boolean) => void;
  setLastFormulaHint: (hint: FormulaHint | null) => void;
  setSelectionStats: (stats: SelectionStats | null) => void;
  bumpGridVersion: () => void;
  updateColumnWidthLocal: (sheetId: string, colId: string, width: number) => void;

  setThemeMode: (mode: "system" | "light" | "dark") => void;
  setResolvedTheme: (t: "light" | "dark") => void;
  setShowNullBadge: (show: boolean) => void;
  setRowHeight: (h: 30 | 36) => void;
  setSidebarOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  setSidebarWidth: (w: number) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setSqlDrawerOpen: (open: boolean) => void;
  setSqlDrawerHeight: (h: number) => void;
  requestSqlInsert: (text: string) => void;
  setActiveModal: (modal: ModalKind) => void;
  setHeavyOpPrompt: (prompt: HeavyOpPrompt | null) => void;
  setProgress: (progress: ProgressPayload | null) => void;
  handleProgressEvent: (payload: ProgressPayload) => void;
  pushToast: (kind: ToastItem["kind"], message: string) => void;
  dismissToast: (id: string) => void;
  requestScrollTo: (row: number, col: number) => void;
}

/** 保留前端已手动调整的列宽，避免后端返回的默认 width(140) 在每次编辑/排序后冲毁列宽 */
function mergePreservedColumnWidths(prevSheets: SheetMeta[], incoming: SheetMeta): SheetMeta {
  const prev = prevSheets.find((s) => s.sheetId === incoming.sheetId);
  if (!prev) return incoming;
  const widthMap = new Map<string, number>();
  for (const col of prev.columns) {
    widthMap.set(col.colId, col.width);
  }
  let changed = false;
  const mergedCols = incoming.columns.map((col) => {
    const saved = widthMap.get(col.colId);
    if (saved !== undefined && saved !== col.width) {
      changed = true;
      return { ...col, width: saved };
    }
    return col;
  });
  return changed ? { ...incoming, columns: mergedCols } : incoming;
}

const THEME_STORAGE_KEY = "grid21.themeMode";
const SIDEBAR_OPEN_STORAGE_KEY = "grid21.sidebarOpen";

function loadSavedSidebarOpen(): boolean {
  try {
    if (typeof window === "undefined" || !window.localStorage) return true;
    const saved = window.localStorage.getItem(SIDEBAR_OPEN_STORAGE_KEY);
    if (saved === "false") return false;
  } catch {
    // 忽略无存储权限环境
  }
  return true;
}

function persistSidebarOpen(open: boolean): void {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(SIDEBAR_OPEN_STORAGE_KEY, String(open));
    }
  } catch {
    // 忽略无存储权限环境
  }
}

function loadSavedThemeMode(): "system" | "light" | "dark" {
  try {
    if (typeof window === "undefined" || !window.localStorage) return "system";
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark" || saved === "system") {
      return saved;
    }
  } catch {
    // 忽略无存储权限环境
  }
  return "system";
}

function persistThemeMode(mode: "system" | "light" | "dark"): void {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(THEME_STORAGE_KEY, mode);
    }
  } catch {
    // 忽略无存储权限环境
  }
}

export const useWorkspaceStore = create<WorkspaceStore>((set) => ({
  sheets: [],
  activeSheetId: null,
  selection: { anchorRow: 0, anchorCol: 0, focusRow: 0, focusCol: 0 },
  activeCellValue: "",
  activeCellIsNull: false,
  lastFormulaHint: null,
  selectionStats: null,
  gridVersion: 0,

  themeMode: loadSavedThemeMode(),
  resolvedTheme:
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light",
  showNullBadge: false,
  rowHeight: 30,
  sidebarOpen: loadSavedSidebarOpen(),
  sidebarWidth: 244,
  commandPaletteOpen: false,
  sqlDrawerOpen: false,
  sqlDrawerHeight: 260,
  sqlInsertRequest: null,
  activeModal: null,
  heavyOpPrompt: null,
  progress: null,
  progressTasks: {},
  toasts: [],
  scrollRequest: null,

  setSheets: (sheets, activateId) =>
    set((state) => {
      const mergedSheets = sheets.map((s) => mergePreservedColumnWidths(state.sheets, s));
      let nextActive = activateId !== undefined ? activateId : state.activeSheetId;
      if (nextActive && !mergedSheets.some((s) => s.sheetId === nextActive)) {
        nextActive = mergedSheets.length > 0 ? mergedSheets[mergedSheets.length - 1].sheetId : null;
      } else if (!nextActive && mergedSheets.length > 0) {
        nextActive = mergedSheets[0].sheetId;
      }
      return {
        sheets: mergedSheets,
        activeSheetId: nextActive,
        gridVersion: state.gridVersion + 1,
      };
    }),

  upsertSheet: (sheet, activate = false) =>
    set((state) => {
      const merged = mergePreservedColumnWidths(state.sheets, sheet);
      const idx = state.sheets.findIndex((s) => s.sheetId === merged.sheetId);
      const next =
        idx >= 0
          ? state.sheets.map((s, i) => (i === idx ? merged : s))
          : [...state.sheets, merged];
      return {
        sheets: next,
        activeSheetId: activate ? merged.sheetId : state.activeSheetId ?? merged.sheetId,
        gridVersion: state.gridVersion + 1,
      };
    }),

  setActiveSheetId: (id) =>
    set((state) => ({
      activeSheetId: id,
      selection: { anchorRow: 0, anchorCol: 0, focusRow: 0, focusCol: 0 },
      activeCellValue: "",
      lastFormulaHint: null,
      selectionStats: null,
      gridVersion: state.gridVersion + 1,
    })),

  setSelection: (selection) => set({ selection }),
  setActiveCellValue: (activeCellValue, isNull = false) =>
    set({ activeCellValue, activeCellIsNull: isNull }),
  setLastFormulaHint: (lastFormulaHint) => set({ lastFormulaHint }),
  setSelectionStats: (selectionStats) => set({ selectionStats }),
  bumpGridVersion: () => set((s) => ({ gridVersion: s.gridVersion + 1 })),

  updateColumnWidthLocal: (sheetId, colId, width) =>
    set((state) => ({
      sheets: state.sheets.map((s) =>
        s.sheetId !== sheetId
          ? s
          : {
              ...s,
              columns: s.columns.map((c) =>
                c.colId === colId ? { ...c, width: Math.max(60, Math.min(600, width)) } : c
              ),
            }
      ),
    })),

  setThemeMode: (themeMode) => {
    persistThemeMode(themeMode);
    set({ themeMode });
  },
  setResolvedTheme: (resolvedTheme) => set({ resolvedTheme }),
  setShowNullBadge: (showNullBadge) => set({ showNullBadge }),
  setRowHeight: (rowHeight) => set({ rowHeight }),
  setSidebarOpen: (sidebarOpen) => {
    persistSidebarOpen(sidebarOpen);
    set({ sidebarOpen });
  },
  toggleSidebar: () =>
    set((state) => {
      const next = !state.sidebarOpen;
      persistSidebarOpen(next);
      return { sidebarOpen: next };
    }),
  setSidebarWidth: (sidebarWidth) =>
    set({ sidebarWidth: Math.max(196, Math.min(360, Math.round(sidebarWidth))) }),
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
  setSqlDrawerOpen: (sqlDrawerOpen) => set({ sqlDrawerOpen }),
  setSqlDrawerHeight: (sqlDrawerHeight) =>
    set({ sqlDrawerHeight: Math.max(160, Math.min(540, sqlDrawerHeight)) }),
  requestSqlInsert: (text) =>
    set((state) => ({
      sqlInsertRequest: { text, seq: (state.sqlInsertRequest?.seq ?? 0) + 1 },
    })),
  setActiveModal: (activeModal) => set({ activeModal }),
  setHeavyOpPrompt: (heavyOpPrompt) => set({ heavyOpPrompt }),
  setProgress: (progress) =>
    set({
      progress,
      progressTasks: progress ? { [progress.taskId]: progress } : {},
    }),

  handleProgressEvent: (payload) =>
    set((state) => {
      const nextTasks = { ...state.progressTasks };
      if (payload.done) {
        delete nextTasks[payload.taskId];
      } else {
        nextTasks[payload.taskId] = payload;
      }
      const remaining = Object.values(nextTasks);
      const active = payload.done
        ? remaining.length > 0
          ? remaining[remaining.length - 1]
          : null
        : payload;
      return {
        progressTasks: nextTasks,
        progress: active,
      };
    }),

  pushToast: (kind, message) => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    set((state) => ({
      toasts: [...state.toasts.slice(-3), { id, kind, message }],
    }));
    window.setTimeout(() => {
      set((state) => ({
        toasts: state.toasts.filter((t) => t.id !== id),
      }));
    }, kind === "error" ? 6000 : 3500);
  },

  dismissToast: (id) =>
    set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),

  requestScrollTo: (row, col) =>
    set((state) => ({
      scrollRequest: { row, col, seq: (state.scrollRequest?.seq ?? 0) + 1 },
      selection: { anchorRow: row, anchorCol: col, focusRow: row, focusCol: col },
    })),
}));
