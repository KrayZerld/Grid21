export type ColumnType =
  | "VARCHAR"
  | "BIGINT"
  | "DOUBLE"
  | "DATE"
  | "TIMESTAMP"
  | "BOOLEAN";

export interface ColumnMeta {
  colId: string;
  name: string;
  dataType: ColumnType;
  width: number;
}

export interface ImportSpec {
  sourcePath: string;
  format: string;
  encoding: string;
  delimiter: string;
  hasHeader: boolean;
  skipRows: number;
  ignoreErrors: boolean;
  sheetName: string | null;
}

export interface SortSpec {
  colId: string;
  direction: "ASC" | "DESC";
}

export type FilterKind =
  | "values_in"
  | "contains"
  | "not_contains"
  | "equals"
  | "not_equals"
  | "starts_with"
  | "ends_with"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "between"
  | "is_null"
  | "is_not_null";

export interface FilterSpec {
  colId: string;
  kind: FilterKind;
  values: string[];
  includeNull?: boolean;
  value?: string | null;
  value2?: string | null;
}

export interface SheetMeta {
  sheetId: string;
  alias: string;
  columns: ColumnMeta[];
  totalRows: number;
  visibleRows: number;
  isDirty: boolean;
  hasActiveView: boolean;
  sortSpecs: SortSpec[];
  filterSpecs: FilterSpec[];
  importSpec: ImportSpec | null;
  canUndo: boolean;
  canRedo: boolean;
  importWarnings?: string[];
}

export interface ViewportResponse {
  revision: number;
  sheetId: string;
  startRow: number;
  startCol: number;
  totalVisibleRows: number;
  rowIds: number[];
  cells: (string | null)[][];
  deltaFlags: boolean[][];
  elapsedMs: number;
}

export interface SelectionStats {
  count: number;
  nonEmpty: number;
  numericEligible: boolean;
  sum: number | null;
  avg: number | null;
}

export interface ProgressPayload {
  taskId: string;
  stage: string;
  percent: number | null;
  detail: string;
  done: boolean;
}

export interface TopValueItem {
  value: string | null;
  count: number;
}

export interface ColumnProfileResponse {
  sheetId: string;
  colId: string;
  colName: string;
  dataType: ColumnType;
  revision: number;
  isActiveView: boolean;
  totalRows: number;
  nonEmptyCount: number;
  nullCount: number;
  emptyStringCount: number;
  distinctApprox: number;
  minValue: string | null;
  maxValue: string | null;
  avgValue: number | null;
  p50Approx: number | null;
  minLength: number | null;
  maxLength: number | null;
  topValues: TopValueItem[];
  elapsedMs: number;
}

export interface CellEditInput {
  viewRow: number;
  colId: string;
  value: string | null;
}

export interface CellEditResult {
  revision: number;
  sheet: SheetMeta;
  resolvedValues: (string | null)[];
  formulaHint: string | null;
}

export interface ClearRangeResult {
  sheet: SheetMeta;
  clearedRows: number;
  usedVectorizedSql: boolean;
}

export interface CastPreviewResponse {
  totalNonNull: number;
  invalidCount: number;
  invalidSamples: string[];
}

export interface FindMatch {
  viewRow: number;
  colIndex: number;
  colId: string;
  value: string;
}

export interface ReplaceResult {
  sheet: SheetMeta;
  replacedCount: number;
}

export interface JoinKeyPair {
  leftColId: string;
  rightColId: string;
}

export interface JoinBringCol {
  rightColId: string;
  outputName: string;
}

export interface JoinRequest {
  leftSheetId: string;
  rightSheetId: string;
  keys: JoinKeyPair[];
  bringCols: JoinBringCol[];
  mode: "vlookup" | "left" | "inner" | "right" | "full";
  castKeysAsText: boolean;
  outputMode: "new_sheet" | "append_left";
  outputSheetName: string | null;
}

export interface JoinResult {
  sheet: SheetMeta;
  totalRows: number;
  matchedRows: number;
  unmatchedRows: number;
  elapsedMs: number;
}

export interface MergeRequest {
  sheetIds: string[];
  outputColumns: string[];
  includeSourceColumn: boolean;
  outputSheetName: string | null;
}

export interface MergeResult {
  sheet: SheetMeta;
  totalRows: number;
  sourceSheetsCount: number;
  elapsedMs: number;
}

export interface DedupRequest {
  sheetId: string;
  keyColIds: string[];
  keepStrategy: "first" | "last";
  outputMode: "new_sheet" | "replace_current";
  exportDuplicatesSheet: boolean;
}

export interface DedupResult {
  sheet: SheetMeta;
  duplicatesSheet: SheetMeta | null;
  originalRows: number;
  removedRows: number;
  remainingRows: number;
  elapsedMs: number;
}

export interface AutofillRequest {
  expectedRevision: number;
  sheetId: string;
  colId: string;
  sourceStartRow: number;
  sourceEndRow: number;
  targetEndRow: number | null;
  forceIncrement: boolean;
  formulaExpr: string | null;
}

export interface ApplyColumnFormulaRequest {
  expectedRevision: number;
  sheetId: string;
  colId: string;
  formulaExpr: string;
}

export interface AutofillResult {
  sheet: SheetMeta;
  filledRows: number;
  patternDesc: string;
  usedVectorizedSql: boolean;
  elapsedMs: number;
}

export type ColumnTransformKind =
  | "trim"
  | "upper"
  | "lower"
  | "strip_controls"
  | "fill_null"
  | "forward_fill";

export interface ColumnTransformRequest {
  operationId?: string | null;
  sheetId: string;
  colId: string;
  kind: ColumnTransformKind;
  fillValue?: string | null;
  includeEmptyStrings?: boolean | null;
}

export interface SplitColumnRequest {
  operationId?: string | null;
  sheetId: string;
  colId: string;
  delimiter: string;
  maxParts: number;
  overflowMode: "merge_last" | "drop";
}

export interface ConcatColumnsRequest {
  operationId?: string | null;
  sheetId: string;
  colIds: string[];
  delimiter: string;
  skipEmpty: boolean;
  outputName: string;
  insertAt?: number | null;
}

export interface ColumnTransformResult {
  sheet: SheetMeta;
  affectedRows: number;
  skippedNoChange: boolean;
  newColIds: string[];
  elapsedMs: number;
}

export type GroupByAggFunc =
  | "count_all"
  | "count_non_null"
  | "count_distinct"
  | "sum"
  | "avg"
  | "min"
  | "max";

export interface GroupByAggSpec {
  func: GroupByAggFunc;
  colId?: string | null;
  outputName?: string | null;
}

export interface GroupByRequest {
  operationId?: string | null;
  sheetId: string;
  useActiveView: boolean;
  groupByColIds: string[];
  aggregations: GroupByAggSpec[];
  sortMode: "group_asc" | "first_agg_desc";
  outputSheetName?: string | null;
}

export interface GroupByResult {
  sheet: SheetMeta;
  sourceRows: number;
  outputRows: number;
  precisionFallbackCols: string[];
  elapsedMs: number;
}

export interface DiffKeyPair {
  leftColId: string;
  rightColId: string;
}

export interface DiffCompareCol {
  leftColId: string;
  rightColId: string;
  label?: string | null;
}

export interface SheetDiffRequest {
  operationId?: string | null;
  leftSheetId: string;
  rightSheetId: string;
  keys: DiffKeyPair[];
  compareCols: DiffCompareCol[];
  castKeysAsText: boolean;
  trimKeys: boolean;
  trimValues: boolean;
  emptyAsNull: boolean;
  onlyDifferences: boolean;
  floatAbsTolerance?: number | null;
  floatRelTolerance?: number | null;
  outputSheetName?: string | null;
}

export interface SheetDiffResult {
  sheet: SheetMeta;
  leftRows: number;
  rightRows: number;
  addedRows: number;
  removedRows: number;
  changedRows: number;
  unchangedRows: number;
  outputRows: number;
  elapsedMs: number;
}

export interface ExportFieldConfig {
  colId: string;
  outputName: string;
  included: boolean;
  forceText: boolean;
  dateFormat: string | null;
  decimalPlaces: number | null;
}

export interface ExportConfig {
  sheetId: string;
  targetPath: string;
  format: "csv" | "xlsx" | "parquet";
  useActiveView: boolean;
  delimiter: string;
  encoding: "utf8-bom" | "utf8" | "gb18030";
  quoteAll: boolean;
  nullRepr: string;
  xlsxSplitMode: "sheets" | "files";
  xlsxChunkRows: number;
  parquetCompression: "snappy" | "zstd";
  fields: ExportFieldConfig[];
}

export interface ExportResult {
  outputFiles: string[];
  exportedRows: number;
  elapsedMs: number;
}

export interface SqlSnippet {
  id: string;
  name: string;
  sql: string;
  updatedAt: string;
}

export interface SqlQueryResult {
  sheet: SheetMeta;
  rowCount: number;
  elapsedMs: number;
}

export interface ReloadPreviewResponse {
  headers: string[];
  rows: (string | null)[][];
  detectedEncoding: string;
  detectedDelimiter: string;
  availableSheets: string[];
}

export interface GridSelection {
  anchorRow: number;
  anchorCol: number;
  focusRow: number;
  focusCol: number;
}

export interface FormulaHint {
  revision: number;
  sheetId: string;
  row: number;
  colId: string;
  expr: string;
}

export interface BackendError {
  code?: string;
  message?: string;
}

export function formatError(err: unknown): { code: string; message: string } {
  if (typeof err === "object" && err !== null) {
    const e = err as BackendError;
    if (e.message) {
      return { code: e.code ?? "ERROR", message: e.message };
    }
  }
  return { code: "ERROR", message: String(err) };
}
