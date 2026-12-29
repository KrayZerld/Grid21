import { invoke } from "@tauri-apps/api/core";
import type {
  ApplyColumnFormulaRequest,
  AutofillRequest,
  AutofillResult,
  CastPreviewResponse,
  CellEditInput,
  CellEditResult,
  ClearRangeResult,
  ColumnTransformRequest,
  ColumnTransformResult,
  ColumnType,
  ConcatColumnsRequest,
  DedupRequest,
  DedupResult,
  ExportConfig,
  ExportResult,
  FilterSpec,
  FindMatch,
  GroupByRequest,
  GroupByResult,
  ImportSpec,
  JoinRequest,
  JoinResult,
  MergeRequest,
  MergeResult,
  ReloadPreviewResponse,
  ReplaceResult,
  SelectionStats,
  SheetMeta,
  SortSpec,
  SplitColumnRequest,
  SqlQueryResult,
  SqlSnippet,
  TopValueItem,
  ViewportResponse,
} from "../types/grid";

export interface WindowGeometry {
  width: number | null;
  height: number | null;
  x: number | null;
  y: number | null;
  maximized: boolean;
}

export interface AppConfig {
  windowGeometry: WindowGeometry | null;
  rowHeight: 30 | 36;
  showNullBadge: boolean;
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
}

export type AppPreferencesPatch = Partial<Omit<AppConfig, "windowGeometry">>;

export interface AppPathsInfo {
  configPath: string;
  cacheDir: string;
}

export interface AppUpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  publishedAt: string | null;
}

export const api = {
  getAppConfig: () => invoke<AppConfig>("get_app_config"),
  updateAppPreferences: (patch: AppPreferencesPatch) =>
    invoke<AppConfig>("update_app_preferences", { patch }),
  getAppPaths: () => invoke<AppPathsInfo>("get_app_paths"),
  cleanupOrphanCache: () => invoke<number>("cleanup_orphan_cache"),
  checkAppUpdate: () => invoke<AppUpdateInfo>("check_app_update"),
  openReleaseUrl: (url: string) => invoke<void>("open_release_url", { url }),
  takePendingOpenFiles: () => invoke<string[]>("take_pending_open_files"),

  listSheets: () => invoke<SheetMeta[]>("list_sheets"),
  hasUnsavedChanges: () => invoke<boolean>("has_unsaved_changes"),
  createBlankSheet: (name?: string, rowCount?: number, colCount?: number) =>
    invoke<SheetMeta>("create_blank_sheet", { name, rowCount, colCount }),
  renameSheet: (sheetId: string, newAlias: string) =>
    invoke<SheetMeta>("rename_sheet", { sheetId, newAlias }),
  closeSheet: (sheetId: string, discardRevision: number | null = null) =>
    invoke<
      { status: "closed" } | { status: "needsConfirmation"; alias: string; revision: number }
    >("close_sheet", { sheetId, discardRevision }),

  importFiles: (paths: string[]) => invoke<SheetMeta[]>("import_files", { paths }),
  previewReload: (spec: ImportSpec) =>
    invoke<ReloadPreviewResponse>("preview_reload", { spec }),
  reloadSheet: (sheetId: string, spec: ImportSpec) =>
    invoke<SheetMeta>("reload_sheet", { sheetId, spec }),

  getViewport: (
    sheetId: string,
    startRow: number,
    rowCount: number,
    startCol: number,
    colCount: number
  ) =>
    invoke<ViewportResponse>("get_viewport", {
      sheetId,
      startRow,
      rowCount,
      startCol,
      colCount,
    }),

  applySortFilter: (
    sheetId: string,
    sortSpecs: SortSpec[],
    filterSpecs: FilterSpec[]
  ) =>
    invoke<SheetMeta>("apply_sort_filter", {
      sheetId,
      sortSpecs,
      filterSpecs,
    }),
  clearView: (sheetId: string) => invoke<SheetMeta>("clear_view", { sheetId }),
  materializeView: (sheetId: string) =>
    invoke<SheetMeta>("materialize_view", { sheetId }),
  getColumnTopValues: (
    sheetId: string,
    colId: string,
    search?: string,
    limit?: number
  ) =>
    invoke<TopValueItem[]>("get_column_top_values", {
      sheetId,
      colId,
      search,
      limit,
    }),

  getSelectionStats: (
    sheetId: string,
    startRow: number,
    endRow: number,
    startCol: number,
    endCol: number
  ) =>
    invoke<SelectionStats>("get_selection_stats", {
      sheetId,
      startRow,
      endRow,
      startCol,
      endCol,
    }),

  copySelectionTsv: (
    sheetId: string,
    startRow: number,
    endRow: number,
    startCol: number,
    endCol: number
  ) =>
    invoke<string>("copy_selection_tsv", {
      sheetId,
      startRow,
      endRow,
      startCol,
      endCol,
    }),

  editCells: (sheetId: string, edits: CellEditInput[], expectedRevision: number) =>
    invoke<CellEditResult>("edit_cells", { sheetId, edits, expectedRevision }),
  clearColumnRange: (
    sheetId: string,
    colId: string,
    startRow: number,
    endRow: number,
    expectedRevision: number
  ) =>
    invoke<ClearRangeResult>("clear_column_range", {
      expectedRevision,
      sheetId,
      colId,
      startRow,
      endRow,
    }),
  undo: (sheetId: string) => invoke<SheetMeta>("undo", { sheetId }),
  redo: (sheetId: string) => invoke<SheetMeta>("redo", { sheetId }),

  addColumn: (sheetId: string, name: string, insertAt?: number) =>
    invoke<SheetMeta>("add_column", { sheetId, name, insertAt }),
  dropColumn: (sheetId: string, colId: string) =>
    invoke<SheetMeta>("drop_column", { sheetId, colId }),
  renameColumn: (sheetId: string, colId: string, newName: string) =>
    invoke<SheetMeta>("rename_column", { sheetId, colId, newName }),
  reorderColumns: (sheetId: string, newOrder: string[]) =>
    invoke<SheetMeta>("reorder_columns", { sheetId, newOrder }),
  castColumnPreview: (sheetId: string, colId: string, targetType: ColumnType) =>
    invoke<CastPreviewResponse>("cast_column_preview", {
      sheetId,
      colId,
      targetType,
    }),
  castColumnApply: (
    sheetId: string,
    colId: string,
    targetType: ColumnType,
    nullifyInvalid: boolean
  ) =>
    invoke<SheetMeta>("cast_column_apply", {
      sheetId,
      colId,
      targetType,
      nullifyInvalid,
    }),

  deleteRows: (sheetId: string, startRow: number, endRow: number, expectedRevision: number) =>
    invoke<SheetMeta>("delete_rows", { sheetId, startRow, endRow, expectedRevision }),
  pasteTsv: (sheetId: string, startRow: number, startCol: number, tsv: string, expectedRevision: number, confirmed = false) =>
    invoke<SheetMeta>("paste_tsv", { sheetId, startRow, startCol, tsv, expectedRevision, confirmed }),

  findMatches: (
    sheetId: string,
    query: string,
    colId: string | null,
    caseSensitive: boolean,
    limit?: number
  ) =>
    invoke<FindMatch[]>("find_matches", {
      sheetId,
      query,
      colId,
      caseSensitive,
      limit,
    }),
  replaceAll: (
    sheetId: string,
    findText: string,
    replaceText: string,
    colId: string | null,
    caseSensitive: boolean
  ) =>
    invoke<ReplaceResult>("replace_all", {
      sheetId,
      findText,
      replaceText,
      colId,
      caseSensitive,
    }),

  runVlookupJoin: (request: JoinRequest) =>
    invoke<JoinResult>("run_vlookup_join", { request }),
  runMergeSheets: (request: MergeRequest) =>
    invoke<MergeResult>("run_merge_sheets", { request }),
  runDedup: (request: DedupRequest) => invoke<DedupResult>("run_dedup", { request }),
  runAutofill: (request: AutofillRequest) =>
    invoke<AutofillResult>("run_autofill", { request }),
  applyColumnFormula: (request: ApplyColumnFormulaRequest) =>
    invoke<AutofillResult>("apply_column_formula", { request }),
  applyColumnTransform: (request: ColumnTransformRequest) =>
    invoke<ColumnTransformResult>("apply_column_transform", { request }),
  splitColumn: (request: SplitColumnRequest) =>
    invoke<ColumnTransformResult>("split_column", { request }),
  concatColumns: (request: ConcatColumnsRequest) =>
    invoke<ColumnTransformResult>("concat_columns", { request }),
  runGroupBy: (request: GroupByRequest) =>
    invoke<GroupByResult>("run_group_by", { request }),
  cancelOperation: (operationId: string) =>
    invoke<boolean>("cancel_operation", { operationId }),
  runExport: (config: ExportConfig) => invoke<ExportResult>("run_export", { config }),

  executeSqlQuery: (sql: string, resultName?: string) =>
    invoke<SqlQueryResult>("execute_sql_query", { sql, resultName }),
  cancelSqlQuery: () => invoke<boolean>("cancel_sql_query"),

  loadSqlSnippets: () => invoke<SqlSnippet[]>("load_sql_snippets"),
  saveSqlSnippet: (snippet: SqlSnippet) =>
    invoke<SqlSnippet[]>("save_sql_snippet", { snippet }),
  deleteSqlSnippet: (id: string) =>
    invoke<SqlSnippet[]>("delete_sql_snippet", { id }),
};
