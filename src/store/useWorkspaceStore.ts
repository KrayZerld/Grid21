import { create } from "zustand";
import { api, type AppConfig, type AppPreferencesPatch, type AppUpdateInfo } from "../api/tauri";
import {
  formatError,
  isTauriRuntime,
  useToastStore,
  type ToastItem,
} from "../shell";
import type {
  ExportConfig,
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
  | "gotoCoord"
  | "columnSplitConcat"
  | "columnActions"
  | "groupBy"
  | "closeConfirm";

export interface HeavyOpPrompt {
  confirmLabel?: string;
  onExport?: () => void;
  title: string;
  description: string;
  isActiveViewBlock?: boolean;
  onConfirm: () => Promise<void> | void;
  onExtractNewSheet?: () => Promise<void> | void;
}

export type { ToastItem };

interface WorkspaceStore {
  sheets: SheetMeta[];
  // 仅后端元数据替换时更新，调整本地列宽不会使在途编辑失效。
  sheetEpochs: Record<string, number>;
  activeSheetId: string | null;
  committedViewportSheetId: string | null;
  setCommittedViewportSheetId: (id: string | null) => void;
  previousSheetId: string | null;
  selection: GridSelection;
  activeCellValue: string;
  activeCellIsNull: boolean;
  activeCellRevision: number | null;
  viewportRevision: number | null;
  lastFormulaHint: FormulaHint | null;
  selectionStats: SelectionStats | null;
  gridVersion: number; // 递增以触发 CanvasGrid 清空缓存重绘
  viewBusySheetIds: Record<string, boolean>;
  staleViewSheetIds: Record<string, boolean>;

  // UI 布局与偏好（由 Rust config.json 统一持久化）
  showNullBadge: boolean;
  rowHeight: 30 | 36;
  joinCastKeysAsText: boolean;
  mergeIncludeSourceColumn: boolean;
  dedupKeepStrategy: "first" | "last";
  dedupExportDuplicates: boolean;
  exportFormat: ExportConfig["format"];
  exportCsvDelimiter: string;
  exportCsvEncoding: ExportConfig["encoding"];
  exportCsvQuoteAll: boolean;
  exportCsvNullRepr: string;
  exportXlsxSplitMode: ExportConfig["xlsxSplitMode"];
  exportXlsxChunkRows: number;
  exportParquetCompression: ExportConfig["parquetCompression"];
  settingsOpen: boolean;
  aboutOpen: boolean;
  updateInfo: AppUpdateInfo | null;
  checkingUpdate: boolean;
  updateCheckError: string | null;
  pinnedSheetIds: string[];
  recentTopSheetIds: string[];
  sidebarOpen: boolean;
  sidebarWidth: number;
  commandPaletteOpen: boolean;
  sqlDrawerOpen: boolean;
  sqlDrawerHeight: number;
  sqlInsertRequest: { text: string; seq: number } | null;
  activeModal: ModalKind;
  modalInstance: number;
  closeModalIfCurrent: (instance: number) => void;
  modalSheetId: string | null;
  modalColId: string | null;
  heavyOpPrompt: HeavyOpPrompt | null;
  progress: ProgressPayload | null;
  progressTasks: Record<string, ProgressPayload>;
  scrollRequest: { row: number; col: number; seq: number } | null;

  // Actions
  bootstrapConfig: () => Promise<void>;
  setSheets: (sheets: SheetMeta[], activateId?: string | null) => void;
  upsertSheet: (sheet: SheetMeta, activate?: boolean, options?: { closeSettings?: boolean }) => void;
  setActiveSheetId: (id: string | null) => void;
  setSelection: (sel: GridSelection) => void;
  setActiveCellValue: (val: string, isNull: boolean, revision: number | null, viewportRevision?: number | null) => void;
  setLastFormulaHint: (hint: FormulaHint | null) => void;
  setSelectionStats: (stats: SelectionStats | null) => void;
  bumpGridVersion: () => void;
  setSheetViewBusy: (sheetId: string, busy: boolean) => void;
  markViewStale: (sheetId: string) => void;
  clearViewStale: (sheetId: string) => void;
  updateColumnWidthLocal: (sheetId: string, colId: string, width: number) => void;

  updatePreferences: (patch: AppPreferencesPatch) => void;
  setShowNullBadge: (show: boolean) => void;
  setRowHeight: (h: 30 | 36) => void;
  setSettingsOpen: (open: boolean) => void;
  toggleSettings: () => void;
  setAboutOpen: (open: boolean) => void;
  toggleAbout: () => void;
  checkAppUpdate: () => Promise<void>;
  openReleaseUrl: (url: string) => Promise<void>;
  togglePinSheet: (sheetId: string) => void;
  setSidebarOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  setSidebarWidth: (w: number) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setSqlDrawerOpen: (open: boolean) => void;
  setSqlDrawerHeight: (h: number) => void;
  requestSqlInsert: (text: string) => void;
  setActiveModal: (modal: ModalKind, sheetId?: string, colId?: string) => void;
  setModalSheetId: (sheetId: string | null) => void;
  setHeavyOpPrompt: (prompt: HeavyOpPrompt | null) => void;
  setProgress: (progress: ProgressPayload | null) => void;
  handleProgressEvent: (payload: ProgressPayload) => void;
  pushToast: (kind: ToastItem["kind"], message: string) => void;
  dismissToast: (id: number) => void;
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

export function openFirstDirtyExport() {
  const { sheets, setActiveModal } = useWorkspaceStore.getState();
  const first = sheets.find((sheet) => sheet.isDirty);
  if (first) setActiveModal("export", first.sheetId);
}

export function dirtySheetsForExport(sheets: SheetMeta[]) {
  return sheets.filter((sheet) => sheet.isDirty);
}

/** 计算右侧栏顶部最多 N 行展示表：已置顶表（稳居最前）+ 未置顶表（按最近打开/栏外激活顺序） */
export function selectTopSidebarSheets(
  sheets: SheetMeta[],
  pinnedSheetIds: string[],
  recentTopSheetIds: string[] = [],
  activeSheetId: string | null = null,
  limit = 3
): SheetMeta[] {
  if (sheets.length === 0 || limit <= 0) return [];
  const byId = new Map<string, SheetMeta>();
  for (const s of sheets) {
    byId.set(s.sheetId, s);
  }

  const result: SheetMeta[] = [];
  const included = new Set<string>();

  for (const id of pinnedSheetIds) {
    const sheet = byId.get(id);
    if (sheet && !included.has(id)) {
      result.push(sheet);
      included.add(id);
      if (result.length >= limit) break;
    }
  }

  // 若已置顶满 limit 张表，且当前激活表不在顶部栏位中，临时占最后一行以保证当前表可见
  if (result.length >= limit) {
    if (activeSheetId && !included.has(activeSheetId)) {
      const active = byId.get(activeSheetId);
      if (active) {
        result[limit - 1] = active;
      }
    }
    return result;
  }

  for (const id of recentTopSheetIds) {
    const sheet = byId.get(id);
    if (sheet && !included.has(id)) {
      result.push(sheet);
      included.add(id);
      if (result.length >= limit) return result;
    }
  }

  for (let i = sheets.length - 1; i >= 0; i--) {
    const sheet = sheets[i];
    if (!included.has(sheet.sheetId)) {
      result.push(sheet);
      included.add(sheet.sheetId);
      if (result.length >= limit) break;
    }
  }

  return result;
}

/** 若激活表不在当前顶部 3 栏中，则将其推进到未置顶展示序的最前面；已在顶部 3 栏中则保持顺序不跳动 */
function promoteActiveIfOutsideTop(
  sheets: SheetMeta[],
  pinnedSheetIds: string[],
  recentTopSheetIds: string[],
  activeId: string | null,
  limit = 3
): string[] {
  const validIds = new Set(sheets.map((s) => s.sheetId));
  const cleaned = recentTopSheetIds.filter((id) => validIds.has(id));
  if (!activeId || !validIds.has(activeId) || pinnedSheetIds.includes(activeId)) {
    return cleaned;
  }
  const currentTop = selectTopSidebarSheets(sheets, pinnedSheetIds, cleaned, null, limit);
  if (currentTop.some((s) => s.sheetId === activeId)) {
    return cleaned;
  }
  return [activeId, ...cleaned.filter((id) => id !== activeId)];
}

function selectionInvalid(state: WorkspaceStore, sheet: SheetMeta | undefined) {
  if (state.activeSheetId !== (sheet?.sheetId ?? null)) return true;
  if (!sheet) return false;
  const { anchorRow, focusRow, anchorCol, focusCol } = state.selection;
  return [anchorRow, focusRow].some((r) => !Number.isInteger(r) || r < 0 || r >= sheet.visibleRows) ||
    [anchorCol, focusCol].some((c) => !Number.isInteger(c) || c < 0 || c >= sheet.columns.length);
}

function resetSheetSelection() {
  return {
    selection: { anchorRow: 0, anchorCol: 0, focusRow: 0, focusCol: 0 },
    activeCellValue: "",
    activeCellIsNull: false,
    activeCellRevision: null,
    viewportRevision: null,
    lastFormulaHint: null,
    selectionStats: null,
    scrollRequest: null,
  };
}

let preferenceWrites: Promise<unknown> = Promise.resolve();

function enqueuePreferenceWrite(write: () => Promise<unknown>) {
  const pending = preferenceWrites.then(write);
  preferenceWrites = pending.catch(() => undefined);
  return pending;
}

const prefVersions: Partial<Record<keyof AppPreferencesPatch, number>> = {};

function bumpPrefVersions(patch: AppPreferencesPatch) {
  for (const key of Object.keys(patch) as (keyof AppPreferencesPatch)[]) {
    if (patch[key] !== undefined) {
      prefVersions[key] = (prefVersions[key] ?? 0) + 1;
    }
  }
}

export const useWorkspaceStore = create<WorkspaceStore>((set, get) => ({
  sheets: [],
  sheetEpochs: {},
  activeSheetId: null,
  committedViewportSheetId: null,
  setCommittedViewportSheetId: (id) => set({ committedViewportSheetId: id }),
  previousSheetId: null,
  ...resetSheetSelection(),
  gridVersion: 0,
  viewBusySheetIds: {},
  staleViewSheetIds: {},

  showNullBadge: true,
  rowHeight: 30,
  joinCastKeysAsText: false,
  mergeIncludeSourceColumn: false,
  dedupKeepStrategy: "first",
  dedupExportDuplicates: false,
  exportFormat: "csv",
  exportCsvDelimiter: ",",
  exportCsvEncoding: "utf8-bom",
  exportCsvQuoteAll: false,
  exportCsvNullRepr: "",
  exportXlsxSplitMode: "files",
  exportXlsxChunkRows: 1_000_000,
  exportParquetCompression: "snappy",
  settingsOpen: false,
  aboutOpen: false,
  updateInfo: null,
  checkingUpdate: false,
  updateCheckError: null,
  pinnedSheetIds: [],
  recentTopSheetIds: [],
  sidebarOpen: true,
  sidebarWidth: 244,
  commandPaletteOpen: false,
  sqlDrawerOpen: false,
  sqlDrawerHeight: 260,
  sqlInsertRequest: null,
  activeModal: null,
  modalInstance: 0,
  modalSheetId: null,
  modalColId: null,
  heavyOpPrompt: null,
  progress: null,
  progressTasks: {},

  bootstrapConfig: async () => {
    if (!isTauriRuntime()) return;
    const snap = { ...prefVersions };
    try {
      const cfg: AppConfig = await api.getAppConfig();
      const pick = <K extends keyof AppPreferencesPatch>(
        key: K,
        state: WorkspaceStore
      ): AppConfig[K] =>
        (prefVersions[key] ?? 0) === (snap[key] ?? 0)
          ? cfg[key]
          : (state[key] as unknown as AppConfig[K]);
      set((state) => ({
        rowHeight: pick("rowHeight", state),
        showNullBadge: pick("showNullBadge", state),
        joinCastKeysAsText: pick("joinCastKeysAsText", state),
        mergeIncludeSourceColumn: pick("mergeIncludeSourceColumn", state),
        dedupKeepStrategy: pick("dedupKeepStrategy", state),
        dedupExportDuplicates: pick("dedupExportDuplicates", state),
        exportFormat: pick("exportFormat", state),
        exportCsvDelimiter: pick("exportCsvDelimiter", state),
        exportCsvEncoding: pick("exportCsvEncoding", state),
        exportCsvQuoteAll: pick("exportCsvQuoteAll", state),
        exportCsvNullRepr: pick("exportCsvNullRepr", state),
        exportXlsxSplitMode: pick("exportXlsxSplitMode", state),
        exportXlsxChunkRows: pick("exportXlsxChunkRows", state),
        exportParquetCompression: pick("exportParquetCompression", state),
      }));
    } catch (err) {
      useToastStore.getState().pushToast("error", formatError(err, "读取配置文件失败").message);
    }
  },

  setSheets: (sheets, activateId) =>
    set((state) => {
      const previous = new Set(state.sheets);
      const mergedSheets = sheets.map((s) => mergePreservedColumnWidths(state.sheets, s));
      const hasSheet = (id: string | null) =>
        id !== null && mergedSheets.some((s) => s.sheetId === id);

      let nextActive = activateId !== undefined ? activateId : state.activeSheetId;
      if (nextActive && !hasSheet(nextActive)) {
        if (hasSheet(state.previousSheetId)) {
          nextActive = state.previousSheetId;
        } else {
          nextActive = mergedSheets.length > 0 ? mergedSheets[mergedSheets.length - 1].sheetId : null;
        }
      } else if (!nextActive && mergedSheets.length > 0) {
        nextActive = mergedSheets[0].sheetId;
      }

      let nextPrevious: string | null = state.previousSheetId;
      if (nextActive !== state.activeSheetId) {
        if (state.activeSheetId && hasSheet(state.activeSheetId)) {
          nextPrevious = state.activeSheetId;
        }
      }
      if (!nextPrevious || nextPrevious === nextActive || !hasSheet(nextPrevious)) {
        nextPrevious = null;
      }

      const closeModal = state.activeModal === "findReplace" || state.activeModal === "gotoCoord"
        ? !nextActive
        : state.modalSheetId && !hasSheet(state.modalSheetId);
      const nextPinned = state.pinnedSheetIds.filter((id) => hasSheet(id));
      const prevIds = new Set(state.sheets.map((s) => s.sheetId));
      const newlyAddedIds = mergedSheets
        .filter((s) => !prevIds.has(s.sheetId))
        .map((s) => s.sheetId)
        .reverse();
      const baseRecent = [
        ...newlyAddedIds,
        ...state.recentTopSheetIds.filter((id) => hasSheet(id) && !newlyAddedIds.includes(id)),
      ];
      const nextRecent =
        nextActive !== state.activeSheetId
          ? promoteActiveIfOutsideTop(mergedSheets, nextPinned, baseRecent, nextActive)
          : baseRecent;

      return {
        sheets: mergedSheets,
        lastFormulaHint: state.lastFormulaHint && mergedSheets.some(
          (s) => s.sheetId === state.lastFormulaHint?.sheetId && previous.has(s)
        ) ? state.lastFormulaHint : null,
        sheetEpochs: Object.fromEntries(mergedSheets.map((s) => [s.sheetId,
          previous.has(s) ? state.sheetEpochs[s.sheetId] : state.gridVersion + 1,
        ])),
        viewBusySheetIds: Object.fromEntries(
          Object.entries(state.viewBusySheetIds).filter(([id, busy]) => busy && hasSheet(id))
        ),
        staleViewSheetIds: Object.fromEntries(
          Object.entries(state.staleViewSheetIds).filter(([id, stale]) => {
            const matched = mergedSheets.find((s) => s.sheetId === id);
            return Boolean(stale && matched?.hasActiveView);
          })
        ),
        ...(selectionInvalid(state, mergedSheets.find((s) => s.sheetId === nextActive)) ? resetSheetSelection() : {}),
        ...(closeModal
          ? { activeModal: null, modalSheetId: null, modalInstance: state.modalInstance + 1 }
          : {}),
        activeSheetId: nextActive,
        previousSheetId: nextPrevious,
        pinnedSheetIds: nextPinned,
        recentTopSheetIds: nextRecent,
        gridVersion: state.gridVersion + 1,
      };
    }),

  upsertSheet: (sheet, activate = false, options) =>
    set((state) => {
      const merged = mergePreservedColumnWidths(state.sheets, sheet);
      const idx = state.sheets.findIndex((s) => s.sheetId === merged.sheetId);
      const next =
        idx >= 0
          ? state.sheets.map((s, i) => (i === idx ? merged : s))
          : [...state.sheets, merged];
      const nextActive = activate ? merged.sheetId : state.activeSheetId ?? merged.sheetId;

      let nextPrevious: string | null = state.previousSheetId;
      if (
        nextActive !== state.activeSheetId &&
        state.activeSheetId !== null &&
        next.some((s) => s.sheetId === state.activeSheetId)
      ) {
        nextPrevious = state.activeSheetId;
      }
      if (
        !nextPrevious ||
        nextPrevious === nextActive ||
        !next.some((s) => s.sheetId === nextPrevious)
      ) {
        nextPrevious = null;
      }

      const baseRecent =
        idx < 0
          ? [merged.sheetId, ...state.recentTopSheetIds.filter((id) => id !== merged.sheetId)]
          : state.recentTopSheetIds;
      const nextRecent =
        activate && nextActive !== state.activeSheetId
          ? promoteActiveIfOutsideTop(next, state.pinnedSheetIds, baseRecent, nextActive)
          : baseRecent;

      return {
        sheets: next,
        lastFormulaHint: state.lastFormulaHint?.sheetId === merged.sheetId
          ? null
          : state.lastFormulaHint,
        sheetEpochs: { ...state.sheetEpochs, [merged.sheetId]: state.gridVersion + 1 },
        staleViewSheetIds: merged.hasActiveView
          ? state.staleViewSheetIds
          : Object.fromEntries(
              Object.entries(state.staleViewSheetIds).filter(([id]) => id !== merged.sheetId)
            ),
        ...(selectionInvalid(state, next.find((s) => s.sheetId === nextActive)) ? resetSheetSelection() : {}),
        activeSheetId: nextActive,
        previousSheetId: nextPrevious,
        recentTopSheetIds: nextRecent,
        ...(activate && (options?.closeSettings ?? true)
          ? { settingsOpen: false, aboutOpen: false }
          : {}),
        gridVersion: state.gridVersion + 1,
      };
    }),

  setActiveSheetId: (id) =>
    set((state) => {
      if (id === state.activeSheetId) {
        return state.settingsOpen || state.aboutOpen
          ? { settingsOpen: false, aboutOpen: false }
          : state;
      }
      const nextPrevious =
        id !== null &&
        state.activeSheetId !== null &&
        state.sheets.some((s) => s.sheetId === state.activeSheetId)
          ? state.activeSheetId
          : null;
      const nextRecent = promoteActiveIfOutsideTop(
        state.sheets,
        state.pinnedSheetIds,
        state.recentTopSheetIds,
        id
      );
      return {
        activeSheetId: id,
        previousSheetId: nextPrevious,
        recentTopSheetIds: nextRecent,
        settingsOpen: false,
        aboutOpen: false,
        ...resetSheetSelection(),
        gridVersion: state.gridVersion + 1,
      };
    }),

  setSelection: (selection) => set({ selection }),
  setActiveCellValue: (activeCellValue, isNull, activeCellRevision, viewportRevision = activeCellRevision) =>
    set({ activeCellValue, activeCellIsNull: isNull, activeCellRevision, viewportRevision }),
  setLastFormulaHint: (lastFormulaHint) => set({ lastFormulaHint }),
  setSelectionStats: (selectionStats) => set({ selectionStats }),
  bumpGridVersion: () => set((s) => ({ gridVersion: s.gridVersion + 1 })),

  setSheetViewBusy: (sheetId, busy) =>
    set((state) => {
      if (Boolean(state.viewBusySheetIds[sheetId]) === busy) return state;
      if (!busy) {
        const next = { ...state.viewBusySheetIds };
        delete next[sheetId];
        return { viewBusySheetIds: next };
      }
      return { viewBusySheetIds: { ...state.viewBusySheetIds, [sheetId]: true } };
    }),

  markViewStale: (sheetId) =>
    set((state) => {
      const sheet = state.sheets.find((s) => s.sheetId === sheetId);
      if (!sheet?.hasActiveView || state.staleViewSheetIds[sheetId]) return state;
      return { staleViewSheetIds: { ...state.staleViewSheetIds, [sheetId]: true } };
    }),

  clearViewStale: (sheetId) =>
    set((state) => {
      if (!state.staleViewSheetIds[sheetId]) return state;
      const next = { ...state.staleViewSheetIds };
      delete next[sheetId];
      return { staleViewSheetIds: next };
    }),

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

  updatePreferences: (patch) => {
    bumpPrefVersions(patch);
    set(patch);
    if (isTauriRuntime()) {
      void enqueuePreferenceWrite(() => api.updateAppPreferences(patch)).catch((err) => {
        useToastStore.getState().pushToast("error", formatError(err, "保存设置失败").message);
      });
    }
  },
  setShowNullBadge: (showNullBadge) => get().updatePreferences({ showNullBadge }),
  setRowHeight: (rowHeight) => get().updatePreferences({ rowHeight }),
  setSettingsOpen: (settingsOpen) =>
    set((state) => ({
      settingsOpen,
      aboutOpen: settingsOpen ? false : state.aboutOpen,
    })),
  toggleSettings: () =>
    set((state) => ({
      settingsOpen: !state.settingsOpen,
      aboutOpen: false,
    })),
  setAboutOpen: (aboutOpen) =>
    set((state) => ({
      aboutOpen,
      settingsOpen: aboutOpen ? false : state.settingsOpen,
    })),
  toggleAbout: () =>
    set((state) => ({
      aboutOpen: !state.aboutOpen,
      settingsOpen: false,
    })),
  checkAppUpdate: async () => {
    if (!isTauriRuntime() || get().checkingUpdate) return;
    set({ checkingUpdate: true, updateCheckError: null });
    try {
      const info = await api.checkAppUpdate();
      set({ updateInfo: info, checkingUpdate: false, updateCheckError: null });
      if (info.hasUpdate) {
        useToastStore.getState().pushToast("info", `发现新版本 v${info.latestVersion}`);
      } else {
        useToastStore.getState().pushToast("success", `当前已是最新版本 v${info.currentVersion}`);
      }
    } catch (err) {
      const msg = formatError(err, "检查更新失败").message;
      set({ checkingUpdate: false, updateInfo: null, updateCheckError: msg });
      useToastStore.getState().pushToast("error", msg);
    }
  },
  openReleaseUrl: async (url) => {
    if (!isTauriRuntime()) return;
    try {
      await api.openReleaseUrl(url);
    } catch (err) {
      useToastStore.getState().pushToast("error", formatError(err, "打开下载页失败").message);
    }
  },
  togglePinSheet: (sheetId) =>
    set((state) => {
      if (!state.sheets.some((s) => s.sheetId === sheetId)) return state;
      const exists = state.pinnedSheetIds.includes(sheetId);
      return {
        pinnedSheetIds: exists
          ? state.pinnedSheetIds.filter((id) => id !== sheetId)
          : [sheetId, ...state.pinnedSheetIds],
      };
    }),
  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
  toggleSidebar: () => set((state) => ({ sidebarOpen: !state.sidebarOpen })),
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
  setActiveModal: (activeModal, sheetId, colId) =>
    set((state) => ({
      activeModal,
      modalInstance: state.modalInstance + 1,
      modalSheetId:
        activeModal === "reload" ||
        activeModal === "export" ||
        activeModal === "dedup" ||
        activeModal === "vlookup" ||
        activeModal === "findReplace" ||
        activeModal === "columnSplitConcat" ||
        activeModal === "columnActions" ||
        activeModal === "groupBy"
          ? sheetId ?? state.activeSheetId
          : null,
      modalColId:
        activeModal === "columnSplitConcat" || activeModal === "columnActions"
          ? colId ?? null
          : null,
    })),
  setModalSheetId: (modalSheetId) => set({ modalSheetId }),
  closeModalIfCurrent: (instance) =>
    set((state) => state.modalInstance === instance
      ? { activeModal: null, modalSheetId: null, modalColId: null, modalInstance: instance + 1 }
      : state),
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
    useToastStore.getState().pushToast(kind, message);
  },

  dismissToast: (id) => {
    useToastStore.getState().dismissToast(id);
  },

  requestScrollTo: (row, col) =>
    set((state) => ({
      scrollRequest: { row, col, seq: (state.scrollRequest?.seq ?? 0) + 1 },
      selection: { anchorRow: row, anchorCol: col, focusRow: row, focusCol: col },
    })),
}));
