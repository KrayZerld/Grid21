use chrono::{NaiveDate, NaiveDateTime, NaiveTime};
use serde::{Deserialize, Serialize};

use crate::domain::core::error::{GridError, GridResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum ColumnType {
    Varchar,
    BigInt,
    Double,
    Date,
    Timestamp,
    Boolean,
}

impl ColumnType {
    pub fn to_duckdb_sql(self) -> &'static str {
        match self {
            ColumnType::Varchar => "VARCHAR",
            ColumnType::BigInt => "BIGINT",
            ColumnType::Double => "DOUBLE",
            ColumnType::Date => "DATE",
            ColumnType::Timestamp => "TIMESTAMP",
            ColumnType::Boolean => "BOOLEAN",
        }
    }

    pub fn from_duckdb_str(raw: &str) -> Self {
        let upper = raw.trim().to_ascii_uppercase();
        match upper.as_str() {
            "TINYINT" | "SMALLINT" | "INTEGER" | "INT" | "BIGINT" | "UTINYINT" | "USMALLINT"
            | "UINTEGER" => Self::BigInt,
            "DOUBLE" | "FLOAT" | "REAL" => Self::Double,
            "DATE" => Self::Date,
            "TIMESTAMP" | "TIMESTAMP_S" | "TIMESTAMP_MS" => Self::Timestamp,
            "BOOLEAN" | "BOOL" => Self::Boolean,
            // 宽整数、定点数和复合类型按原值转文本，避免溢出或精度损失。
            _ => Self::Varchar,
        }
    }

    pub fn is_numeric(self) -> bool {
        matches!(self, ColumnType::BigInt | ColumnType::Double)
    }

    /// 严格显式模式校验：检查用户输入字符串是否合法匹配当前列类型
    pub fn validate_input(self, value: &Option<String>) -> GridResult<Option<String>> {
        let Some(raw) = value else {
            return Ok(None);
        };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Ok(None);
        }
        match self {
            ColumnType::Varchar => Ok(Some(raw.clone())),
            ColumnType::BigInt => {
                let parsed = trimmed.parse::<i64>().map_err(|_| {
                    GridError::TypeValidation(format!(
                        "当前列为整数(BIGINT)类型，\"{}\" 不是有效整数，请修正或先将该列转为文本(VARCHAR)",
                        raw
                    ))
                })?;
                Ok(Some(parsed.to_string()))
            }
            ColumnType::Double => {
                let parsed = trimmed.parse::<f64>().map_err(|_| {
                    GridError::TypeValidation(format!(
                        "当前列为小数(DOUBLE)类型，\"{}\" 不是有效数字，请修正或先将该列转为文本(VARCHAR)",
                        raw
                    ))
                })?;
                if !parsed.is_finite() {
                    return Err(GridError::TypeValidation(
                        "不支持 NaN 或 Infinity 数值".into(),
                    ));
                }
                Ok(Some(trimmed.to_string()))
            }
            ColumnType::Date => {
                let parsed = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d")
                    .or_else(|_| NaiveDate::parse_from_str(trimmed, "%Y/%m/%d"))
                    .map_err(|_| {
                        GridError::TypeValidation(format!(
                            "当前列为日期(DATE)类型，\"{}\" 需符合 YYYY-MM-DD 格式",
                            raw
                        ))
                    })?;
                Ok(Some(parsed.format("%Y-%m-%d").to_string()))
            }
            ColumnType::Timestamp => {
                let parsed = NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S%.f")
                    .or_else(|_| NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%dT%H:%M:%S%.f"))
                    .or_else(|_| NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S"))
                    .or_else(|_| NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%dT%H:%M:%S"))
                    .or_else(|_| {
                        NaiveDate::parse_from_str(trimmed, "%Y-%m-%d")
                            .map(|d| d.and_time(NaiveTime::MIN))
                    })
                    .map_err(|_| {
                        GridError::TypeValidation(format!(
                            "当前列为时间(TIMESTAMP)类型，\"{}\" 需符合 YYYY-MM-DD HH:MM:SS 格式",
                            raw
                        ))
                    })?;
                let formatted = if parsed.and_utc().timestamp_subsec_nanos() > 0 {
                    parsed.format("%Y-%m-%d %H:%M:%S%.f").to_string()
                } else {
                    parsed.format("%Y-%m-%d %H:%M:%S").to_string()
                };
                Ok(Some(formatted))
            }
            ColumnType::Boolean => match trimmed.to_ascii_lowercase().as_str() {
                "true" | "1" | "yes" | "t" => Ok(Some("true".to_string())),
                "false" | "0" | "no" | "f" => Ok(Some("false".to_string())),
                _ => Err(GridError::TypeValidation(format!(
                    "当前列为布尔(BOOLEAN)类型，\"{}\" 需为 true/false",
                    raw
                ))),
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnMeta {
    pub col_id: String,
    pub name: String,
    pub data_type: ColumnType,
    pub width: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSpec {
    pub source_path: String,
    pub format: String, // "csv" | "xlsx" | "parquet"
    pub encoding: String,
    pub delimiter: String,
    pub has_header: bool,
    pub skip_rows: usize,
    pub ignore_errors: bool,
    pub sheet_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SortSpec {
    pub col_id: String,
    pub direction: String, // "ASC" | "DESC"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FilterKind {
    ValuesIn,
    Contains,
    NotContains,
    Equals,
    NotEquals,
    StartsWith,
    EndsWith,
    Gt,
    Gte,
    Lt,
    Lte,
    Between,
    IsNull,
    IsNotNull,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilterSpec {
    pub col_id: String,
    pub kind: FilterKind,
    pub values: Vec<String>,
    #[serde(default)]
    pub include_null: bool,
    pub value: Option<String>,
    pub value2: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetMeta {
    pub sheet_id: String,
    pub alias: String,
    pub columns: Vec<ColumnMeta>,
    pub total_rows: u64,
    pub visible_rows: u64,
    pub is_dirty: bool,
    pub has_active_view: bool,
    pub sort_specs: Vec<SortSpec>,
    pub filter_specs: Vec<FilterSpec>,
    pub import_spec: Option<ImportSpec>,
    pub can_undo: bool,
    pub can_redo: bool,
    #[serde(default)]
    pub import_warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffKeyPair {
    pub left_col_id: String,
    pub right_col_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffCompareCol {
    pub left_col_id: String,
    pub right_col_id: String,
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetDiffRequest {
    pub operation_id: Option<String>,
    pub left_sheet_id: String,
    pub right_sheet_id: String,
    pub keys: Vec<DiffKeyPair>,
    pub compare_cols: Vec<DiffCompareCol>,
    pub cast_keys_as_text: bool,
    #[serde(default)]
    pub trim_keys: bool,
    pub trim_values: bool,
    pub empty_as_null: bool,
    pub only_differences: bool,
    pub float_abs_tolerance: Option<f64>,
    pub float_rel_tolerance: Option<f64>,
    pub output_sheet_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetDiffResult {
    pub sheet: SheetMeta,
    pub left_rows: u64,
    pub right_rows: u64,
    pub added_rows: u64,
    pub removed_rows: u64,
    pub changed_rows: u64,
    pub unchanged_rows: u64,
    pub output_rows: u64,
    pub elapsed_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupByAggSpec {
    pub func: String,
    pub col_id: Option<String>,
    pub output_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupByRequest {
    pub operation_id: Option<String>,
    pub sheet_id: String,
    pub use_active_view: bool,
    pub group_by_col_ids: Vec<String>,
    pub aggregations: Vec<GroupByAggSpec>,
    pub sort_mode: String,
    pub output_sheet_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupByResult {
    pub sheet: SheetMeta,
    pub source_rows: u64,
    pub output_rows: u64,
    pub precision_fallback_cols: Vec<String>,
    pub elapsed_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewportResponse {
    pub revision: u64,
    pub sheet_id: String,
    pub start_row: u64,
    pub start_col: usize,
    pub total_visible_rows: u64,
    pub row_ids: Vec<u64>,
    pub cells: Vec<Vec<Option<String>>>,
    pub delta_flags: Vec<Vec<bool>>,
    pub elapsed_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectionStats {
    pub count: u64,
    pub non_empty: u64,
    pub numeric_eligible: bool,
    pub sum: Option<f64>,
    pub avg: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressPayload {
    pub task_id: String,
    pub stage: String,
    pub percent: Option<f64>,
    pub detail: String,
    pub done: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopValueItem {
    pub value: Option<String>,
    pub count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportFieldConfig {
    pub col_id: String,
    pub output_name: String,
    pub included: bool,
    pub force_text: bool,
    pub date_format: Option<String>,
    pub decimal_places: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportConfig {
    pub sheet_id: String,
    pub target_path: String,
    pub format: String, // "csv" | "xlsx" | "parquet"
    pub use_active_view: bool,
    pub delimiter: String,
    pub encoding: String, // "utf8-bom" | "utf8" | "gb18030"
    pub quote_all: bool,
    pub null_repr: String,
    pub xlsx_split_mode: String, // "sheets" | "files"
    pub xlsx_chunk_rows: u64,
    pub parquet_compression: String, // "snappy" | "zstd"
    pub fields: Vec<ExportFieldConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SqlSnippet {
    pub id: String,
    pub name: String,
    pub sql: String,
    pub updated_at: String,
}

/// 安全转义 SQL 标识符（双引号包裹，内部双引号加倍）
pub fn quote_ident(ident: &str) -> String {
    format!("\"{}\"", ident.replace('"', "\"\""))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnTransformRequest {
    pub operation_id: Option<String>,
    pub sheet_id: String,
    pub col_id: String,
    pub kind: String,
    pub fill_value: Option<String>,
    pub include_empty_strings: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitColumnRequest {
    pub operation_id: Option<String>,
    pub sheet_id: String,
    pub col_id: String,
    pub delimiter: String,
    pub max_parts: usize,
    pub overflow_mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConcatColumnsRequest {
    pub operation_id: Option<String>,
    pub sheet_id: String,
    pub col_ids: Vec<String>,
    pub delimiter: String,
    pub skip_empty: bool,
    pub output_name: String,
    pub insert_at: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnTransformResult {
    pub sheet: SheetMeta,
    pub affected_rows: u64,
    pub skipped_no_change: bool,
    pub new_col_ids: Vec<String>,
    pub elapsed_ms: f64,
}

/// 安全转义 SQL 字符串字面量（单引号包裹，内部单引号加倍）
pub fn quote_str(val: &str) -> String {
    format!("'{}'", val.replace('\'', "''"))
}

/// 将任意字符串清洗为合法且友好的 SQL 表别名
pub fn sanitize_alias(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch.is_alphanumeric() || ch == '_' || !ch.is_ascii() {
            out.push(ch);
        } else if ch == ' ' || ch == '-' || ch == '.' {
            out.push('_');
        }
    }
    let trimmed = out.trim_matches('_');
    if trimmed.is_empty() {
        "sheet".to_string()
    } else if trimmed.chars().next().is_some_and(|c| c.is_ascii_digit()) {
        format!("t_{}", trimmed)
    } else {
        trimmed.to_string()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnProfileResponse {
    pub sheet_id: String,
    pub col_id: String,
    pub col_name: String,
    pub data_type: ColumnType,
    pub revision: u64,
    pub is_active_view: bool,
    pub total_rows: u64,
    pub non_empty_count: u64,
    pub null_count: u64,
    pub empty_string_count: u64,
    pub distinct_approx: u64,
    pub min_value: Option<String>,
    pub max_value: Option<String>,
    pub avg_value: Option<f64>,
    pub p50_approx: Option<f64>,
    pub min_length: Option<u64>,
    pub max_length: Option<u64>,
    pub top_values: Vec<TopValueItem>,
    pub elapsed_ms: f64,
}
