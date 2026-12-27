mod csv;
mod encoding;
mod parquet;
mod preview;
mod xlsx;

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::domain::core::error::{GridError, GridResult};
use crate::domain::core::types::{quote_ident, ColumnMeta, ImportSpec, SheetMeta};
use crate::domain::core::workspace::{TempTableGuard, WorkspaceInner, WorkspaceManager};

pub use csv::import_csv_inner;
pub use encoding::detect_encoding_and_delim;
pub use parquet::import_parquet_inner;
pub use preview::preview_reload;
pub use xlsx::import_xlsx_single_sheet;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReloadPreviewResponse {
    pub headers: Vec<String>,
    pub rows: Vec<Vec<Option<String>>>,
    pub detected_encoding: String,
    pub detected_delimiter: String,
    pub available_sheets: Vec<String>,
}

pub(super) fn ensure_unique_col_names(raw_names: Vec<String>) -> Vec<String> {
    let mut seen: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut out = Vec::with_capacity(raw_names.len());
    for (idx, raw) in raw_names.into_iter().enumerate() {
        let base = if raw.trim().is_empty() {
            (idx + 1).to_string()
        } else {
            raw.trim().to_string()
        };
        let entry = seen.entry(base.clone()).or_insert(0);
        *entry += 1;
        if *entry == 1 {
            out.push(base);
        } else {
            out.push(format!("{}_{}", base, *entry));
        }
    }
    out
}

fn import_format(ext: &str) -> Option<&'static str> {
    match ext.to_ascii_lowercase().as_str() {
        "csv" | "tsv" | "txt" => Some("csv"),
        "xlsx" | "xls" | "xlsm" => Some("xlsx"),
        "parquet" => Some("parquet"),
        _ => None,
    }
}

pub fn is_supported_import_extension(ext: &str) -> bool {
    import_format(ext).is_some()
}

pub fn import_file<F>(
    ws: &WorkspaceManager,
    file_path: &str,
    mut on_progress: F,
) -> GridResult<Vec<SheetMeta>>
where
    F: FnMut(&str, Option<f64>, &str),
{
    let path = Path::new(file_path);
    if !path.exists() {
        return Err(GridError::InvalidArgument(format!(
            "文件不存在: {}",
            file_path
        )));
    }
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    match import_format(&ext) {
        Some("csv") => {
            on_progress("detect", Some(5.0), "正在探测编码与分隔符...");
            let (encoding, delimiter) = detect_encoding_and_delim(path)?;
            let spec = ImportSpec {
                source_path: file_path.to_string(),
                format: "csv".to_string(),
                encoding,
                delimiter,
                has_header: true,
                skip_rows: 0,
                ignore_errors: false,
                sheet_name: None,
            };
            let meta = import_csv_inner(ws, &spec, None, &mut on_progress)?;
            Ok(vec![meta])
        }
        Some("xlsx") => xlsx::import_xlsx_all_sheets(ws, file_path, &mut on_progress),
        Some("parquet") => {
            let meta = import_parquet_inner(ws, file_path, None, &mut on_progress)?;
            Ok(vec![meta])
        }
        _ => Err(GridError::InvalidArgument(format!(
            "暂不支持的文件格式: .{}（支持 .csv / .tsv / .txt / .xlsx / .xls / .xlsm / .parquet）",
            ext
        ))),
    }
}

pub fn reload_sheet<F>(
    ws: &WorkspaceManager,
    sheet_id: &str,
    spec: &ImportSpec,
    mut on_progress: F,
) -> GridResult<SheetMeta>
where
    F: FnMut(&str, Option<f64>, &str),
{
    // 读取源文件前记录版本，提交暂存表时在同一把工作区锁下复核。
    let target = {
        let inner = ws
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        if !inner.sheets.iter().any(|s| s.sheet_id == sheet_id) {
            return Err(GridError::SheetNotFound(sheet_id.into()));
        }
        Some((sheet_id, inner.sheet_revision(sheet_id)))
    };
    match spec.format.as_str() {
        "csv" => import_csv_inner(ws, spec, target, &mut on_progress),
        "xlsx" => import_xlsx_single_sheet(ws, spec, target, &mut on_progress)?
            .ok_or_else(|| GridError::XlsxRead("重载目标表为空".into())),
        "parquet" => import_parquet_inner(ws, &spec.source_path, target, &mut on_progress),
        other => Err(GridError::InvalidArgument(format!(
            "不支持的重载格式: {}",
            other
        ))),
    }
}

pub(super) struct StagedSheetCommit<'a> {
    pub reload_target: Option<(&'a str, u64)>,
    pub desired_alias: &'a str,
    pub columns: Vec<ColumnMeta>,
    pub total_rows: u64,
    pub import_spec: Option<ImportSpec>,
    pub import_warnings: Vec<String>,
}

/// 在事务内原子将已构建好的暂存物理表（staged_guard）切换为目标物理表并同步对外只读视图，
/// 彻底杜绝 reload_sheet 中途失败毁掉原表数据的问题。
pub(super) fn commit_staged_sheet_atomic(
    inner: &mut WorkspaceInner,
    staged_guard: &mut TempTableGuard<'_>,
    commit: StagedSheetCommit<'_>,
) -> GridResult<SheetMeta> {
    let StagedSheetCommit {
        reload_target,
        desired_alias,
        columns,
        total_rows,
        import_spec,
        import_warnings,
    } = commit;
    if let Some((old_id, revision)) = reload_target {
        inner.verify_revision(old_id, revision)?;
        let Some(idx) = inner.sheets.iter().position(|s| s.sheet_id == old_id) else {
            return Err(GridError::SheetNotFound(old_id.to_string()));
        };
        let phys = WorkspaceManager::phys_table_name(old_id);
        let view_tbl = WorkspaceManager::view_table_name(old_id);
        let current_alias = inner.sheets[idx].alias.clone();

        let mut candidate = inner.sheets[idx].clone();
        candidate.columns = columns;
        candidate.total_rows = total_rows;
        candidate.visible_rows = total_rows;
        candidate.is_dirty = false;
        candidate.has_active_view = false;
        candidate.sort_specs.clear();
        candidate.filter_specs.clear();
        candidate.import_spec = import_spec;
        candidate.can_undo = false;
        candidate.can_redo = false;
        candidate.import_warnings = import_warnings;

        let tx_res: GridResult<()> = (|| {
            inner.conn.execute_batch("BEGIN TRANSACTION;")?;
            inner.conn.execute_batch(&format!(
                "DROP VIEW IF EXISTS {alias};
                 DROP TABLE IF EXISTS {view};
                 DROP TABLE IF EXISTS {phys};
                 ALTER TABLE {staged} RENAME TO {phys};",
                alias = quote_ident(&current_alias),
                view = quote_ident(&view_tbl),
                phys = quote_ident(&phys),
                staged = quote_ident(staged_guard.name())
            ))?;
            WorkspaceManager::sync_sheet_view(&inner.conn, &candidate)?;
            inner.conn.execute_batch("COMMIT;")?;
            Ok(())
        })();
        if let Err(err) = tx_res {
            let _ = inner.conn.execute_batch("ROLLBACK;");
            return Err(err);
        }

        staged_guard.disarm();
        inner.deltas.remove(old_id);
        inner.sheets[idx] = candidate.clone();
        inner.bump_revision(old_id);
        return Ok(candidate);
    }

    let sheet_id = WorkspaceManager::next_sheet_id();
    let phys = WorkspaceManager::phys_table_name(&sheet_id);
    let alias = WorkspaceManager::ensure_unique_alias(&inner.sheets, desired_alias);
    let meta = SheetMeta {
        sheet_id: sheet_id.clone(),
        alias,
        columns,
        total_rows,
        visible_rows: total_rows,
        is_dirty: false,
        has_active_view: false,
        sort_specs: Vec::new(),
        filter_specs: Vec::new(),
        import_spec,
        can_undo: false,
        can_redo: false,
        import_warnings,
    };

    let tx_res: GridResult<()> = (|| {
        inner.conn.execute_batch("BEGIN TRANSACTION;")?;
        inner.conn.execute_batch(&format!(
            "ALTER TABLE {staged} RENAME TO {phys};",
            staged = quote_ident(staged_guard.name()),
            phys = quote_ident(&phys)
        ))?;
        WorkspaceManager::sync_sheet_view(&inner.conn, &meta)?;
        inner.conn.execute_batch("COMMIT;")?;
        Ok(())
    })();
    if let Err(err) = tx_res {
        let _ = inner.conn.execute_batch("ROLLBACK;");
        return Err(err);
    }

    staged_guard.disarm();
    inner.sheets.push(meta.clone());
    inner.deltas.entry(sheet_id).or_default();
    Ok(meta)
}
