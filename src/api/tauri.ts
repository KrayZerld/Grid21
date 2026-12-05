import { invoke } from "@tauri-apps/api/core";
import type {
  AutofillRequest,
  AutofillResult,
  CastPreviewResponse,
  CellEditInput,
  CellEditResult,
  ClearRangeResult,
  ColumnType,
  DedupPreviewResult,
  DedupRequest,
  DedupResult,
  ExportConfig,
  ExportResult,
  ExportTemplate,
  FilterSpec,
  FindMatch,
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
  SqlQueryResult,
  SqlSnippet,
  TopValueItem,
  ViewportResponse,
} from "../types/grid";

export const api = {
  listSheets: () => invoke<SheetMeta[]>("list_sheets"),
  hasUnsavedChanges: () => invoke<boolean>("has_unsaved_changes"),
  createBlankSheet: (name?: string, rowCount?: number, colCount?: number) =>
    invoke<SheetMeta>("create_blank_sheet", { name, rowCount, colCount }),
  renameSheet: (sheetId: string, newAlias: string) =>
    invoke<SheetMeta>("rename_sheet", { sheetId, newAlias }),
  closeSheet: (sheetId: string) => invoke<SheetMeta[]>("close_sheet", { sheetId }),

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

  editCells: (sheetId: string, edits: CellEditInput[]) =>
    invoke<CellEditResult>("edit_cells", { sheetId, edits }),
  clearColumnRange: (
    sheetId: string,
    colId: string,
    startRow: number,
    endRow: number
  ) =>
    invoke<ClearRangeResult>("clear_column_range", {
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

  appendRows: (sheetId: string, count: number) =>
    invoke<SheetMeta>("append_rows", { sheetId, count }),
  deleteRows: (sheetId: string, startRow: number, endRow: number) =>
    invoke<SheetMeta>("delete_rows", { sheetId, startRow, endRow }),
  pasteTsv: (sheetId: string, startRow: number, startCol: number, tsv: string) =>
    invoke<SheetMeta>("paste_tsv", { sheetId, startRow, startCol, tsv }),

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
  previewDedup: (sheetId: string, keyColIds: string[]) =>
    invoke<DedupPreviewResult>("preview_dedup", { sheetId, keyColIds }),
  runDedup: (request: DedupRequest) => invoke<DedupResult>("run_dedup", { request }),
  runAutofill: (request: AutofillRequest) =>
    invoke<AutofillResult>("run_autofill", { request }),
  runExport: (config: ExportConfig) => invoke<ExportResult>("run_export", { config }),

  executeSqlQuery: (sql: string, resultName?: string) =>
    invoke<SqlQueryResult>("execute_sql_query", { sql, resultName }),
  cancelSqlQuery: () => invoke<boolean>("cancel_sql_query"),

  loadExportTemplates: () => invoke<ExportTemplate[]>("load_export_templates"),
  saveExportTemplate: (template: ExportTemplate) =>
    invoke<ExportTemplate[]>("save_export_template", { template }),
  deleteExportTemplate: (id: string) =>
    invoke<ExportTemplate[]>("delete_export_template", { id }),

  loadSqlSnippets: () => invoke<SqlSnippet[]>("load_sql_snippets"),
  saveSqlSnippet: (snippet: SqlSnippet) =>
    invoke<SqlSnippet[]>("save_sql_snippet", { snippet }),
  deleteSqlSnippet: (id: string) =>
    invoke<SqlSnippet[]>("delete_sql_snippet", { id }),
};
