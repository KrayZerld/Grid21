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
  | "dedup"
  | "export"
  | "reload"
  | "findReplace"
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
  sqlDrawerOpen: boolean;
  sqlDrawerHeight: number;
  activeModal: ModalKind;
  heavyOpPrompt: HeavyOpPrompt | null;
  progress: ProgressPayload | null;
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
  setSqlDrawerOpen: (open: boolean) => void;
  setSqlDrawerHeight: (h: number) => void;
  setActiveModal: (modal: ModalKind) => void;
  setHeavyOpPrompt: (prompt: HeavyOpPrompt | null) => void;
  setProgress: (progress: ProgressPayload | null) => void;
  pushToast: (kind: ToastItem["kind"], message: string) => void;
  dismissToast: (id: string) => void;
  requestScrollTo: (row: number, col: number) => void;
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

  themeMode: "system",
  resolvedTheme:
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light",
  showNullBadge: false,
  rowHeight: 30,
  sqlDrawerOpen: false,
  sqlDrawerHeight: 260,
  activeModal: null,
  heavyOpPrompt: null,
  progress: null,
  toasts: [],
  scrollRequest: null,

  setSheets: (sheets, activateId) =>
    set((state) => {
      let nextActive = activateId !== undefined ? activateId : state.activeSheetId;
      if (nextActive && !sheets.some((s) => s.sheetId === nextActive)) {
        nextActive = sheets.length > 0 ? sheets[sheets.length - 1].sheetId : null;
      } else if (!nextActive && sheets.length > 0) {
        nextActive = sheets[0].sheetId;
      }
      return {
        sheets,
        activeSheetId: nextActive,
        gridVersion: state.gridVersion + 1,
      };
    }),

  upsertSheet: (sheet, activate = false) =>
    set((state) => {
      const idx = state.sheets.findIndex((s) => s.sheetId === sheet.sheetId);
      const next =
        idx >= 0
          ? state.sheets.map((s, i) => (i === idx ? sheet : s))
          : [...state.sheets, sheet];
      return {
        sheets: next,
        activeSheetId: activate ? sheet.sheetId : state.activeSheetId ?? sheet.sheetId,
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

  setThemeMode: (themeMode) => set({ themeMode }),
  setResolvedTheme: (resolvedTheme) => set({ resolvedTheme }),
  setShowNullBadge: (showNullBadge) => set({ showNullBadge }),
  setRowHeight: (rowHeight) => set({ rowHeight }),
  setSqlDrawerOpen: (sqlDrawerOpen) => set({ sqlDrawerOpen }),
  setSqlDrawerHeight: (sqlDrawerHeight) =>
    set({ sqlDrawerHeight: Math.max(160, Math.min(540, sqlDrawerHeight)) }),
  setActiveModal: (activeModal) => set({ activeModal }),
  setHeavyOpPrompt: (heavyOpPrompt) => set({ heavyOpPrompt }),
  setProgress: (progress) => set({ progress }),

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
