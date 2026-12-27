use std::sync::OnceLock;

use regex::Regex;
use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum GridError {
    #[error("工作区中未找到目标表: {0}")]
    SheetNotFound(String),

    #[error("未找到目标列: {0}")]
    ColumnNotFound(String),

    #[error("数据类型校验失败: {0}")]
    TypeValidation(String),

    #[error("当前表处于筛选/排序视图状态，无法直接执行批量修改操作: {0}")]
    ActiveViewBlocked(String),

    #[error("SQL 安全校验未通过（仅允许只读查询语句）: {0}")]
    SqlReadOnlyViolation(String),

    #[error("查询已被用户手动中断")]
    QueryInterrupted,

    #[error("粘贴 {0} 个单元格将清空本表撤销和重做记录，操作不可撤销。是否继续？")]
    PasteConfirmationRequired(usize),

    #[error("参数无效: {0}")]
    InvalidArgument(String),

    #[error("数据版本冲突: {0}")]
    Conflict(String),

    #[error("DuckDB 计算引擎错误: {0}")]
    DuckDb(#[from] duckdb::Error),

    #[error("文件读写错误: {0}")]
    Io(#[from] std::io::Error),

    #[error("JSON 序列化错误: {0}")]
    Serde(#[from] serde_json::Error),

    #[error("Excel 读取错误: {0}")]
    XlsxRead(String),

    #[error("Excel 写出错误: {0}")]
    XlsxWrite(String),

    #[error("内部状态错误: {0}")]
    Internal(String),
}

fn sanitize_error_message(raw: &str) -> String {
    static INTERNAL_OBJ_RE: OnceLock<Regex> = OnceLock::new();
    static SESSION_PATH_RE: OnceLock<Regex> = OnceLock::new();

    let obj_re = INTERNAL_OBJ_RE.get_or_init(|| {
        Regex::new(r#""?__(?:phys|view|g21|sql_stage|stage)_[A-Za-z0-9_]+"?"#)
            .expect("valid internal object regex")
    });
    let path_re = SESSION_PATH_RE.get_or_init(|| {
        Regex::new(r#"(?i)[A-Za-z]:[\\/][^\s'"<>]*Grid21[\\/]sessions[\\/][^\s'"<>]*|/[^\s'"<>]*Grid21/sessions/[^\s'"<>]*"#)
            .expect("valid session path regex")
    });

    let masked = obj_re.replace_all(raw, "<内部表>");
    path_re.replace_all(&masked, "<会话临时目录>").into_owned()
}

#[derive(Debug, Serialize)]
struct SerializedError {
    code: &'static str,
    message: String,
}

impl Serialize for GridError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        let code = match self {
            GridError::SheetNotFound(_) => "SHEET_NOT_FOUND",
            GridError::ColumnNotFound(_) => "COLUMN_NOT_FOUND",
            GridError::TypeValidation(_) => "TYPE_VALIDATION",
            GridError::ActiveViewBlocked(_) => "ACTIVE_VIEW_BLOCKED",
            GridError::SqlReadOnlyViolation(_) => "SQL_READONLY_VIOLATION",
            GridError::QueryInterrupted => "QUERY_INTERRUPTED",
            GridError::PasteConfirmationRequired(_) => "PASTE_CONFIRMATION_REQUIRED",
            GridError::InvalidArgument(_) => "INVALID_ARGUMENT",
            GridError::Conflict(_) => "CONFLICT",
            GridError::DuckDb(_) => "DUCKDB_ERROR",
            GridError::Io(_) => "IO_ERROR",
            GridError::Serde(_) => "SERDE_ERROR",
            GridError::XlsxRead(_) => "XLSX_READ_ERROR",
            GridError::XlsxWrite(_) => "XLSX_WRITE_ERROR",
            GridError::Internal(_) => "INTERNAL_ERROR",
        };
        let raw_msg = self.to_string();
        let message = sanitize_error_message(&raw_msg);
        SerializedError { code, message }.serialize(serializer)
    }
}

pub type GridResult<T> = Result<T, GridError>;
