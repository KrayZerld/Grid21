use std::sync::Arc;

use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

use crate::core::error::{GridError, GridResult};
use crate::core::types::{
    quote_ident, ColumnMeta, ColumnType, ExportConfig, ExportTemplate, FilterSpec, ImportSpec,
    ProgressPayload, SelectionStats, SheetMeta, SortSpec, SqlSnippet, TopValueItem,
    ViewportResponse,
};
use crate::core::workspace::WorkspaceManager;
use crate::ops::{
    autofill::{self, AutofillRequest, AutofillResult},
    io_export::{self, ExportResult},
    io_import::{self, ReloadPreviewResponse},
    join_dedup::{
        self, DedupPreviewResult, DedupRequest, DedupResult, JoinRequest, JoinResult,
        MergeRequest, MergeResult,
    },
    sql_console::{self, SqlQueryResult},
    structure::{
        self, CastPreviewResponse, CellEditInput, CellEditResult, ClearRangeResult, FindMatch,
        ReplaceResult,
    },
    view,
};

pub type SharedWorkspace = Arc<WorkspaceManager>;

async fn run_blocking<T, F>(f: F) -> GridResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> GridResult<T> + Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| GridError::Internal(e.to_string()))?
}

fn emit_progress(
    app: &AppHandle,
    task_id: &str,
    stage: &str,
    percent: Option<f64>,
    detail: &str,
    done: bool,
) {
    let _ = app.emit(
        "grid21://progress",
        ProgressPayload {
            task_id: task_id.to_string(),
            stage: stage.to_string(),
            percent,
            detail: detail.to_string(),
            done,
        },
    );
}

#[tauri::command]
pub async fn list_sheets(ws: State<'_, SharedWorkspace>) -> GridResult<Vec<SheetMeta>> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || ws_arc.list_sheets()).await
}

#[tauri::command]
pub async fn has_unsaved_changes(ws: State<'_, SharedWorkspace>) -> GridResult<bool> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || ws_arc.has_unsaved_changes()).await
}

#[tauri::command]
pub async fn create_blank_sheet(
    ws: State<'_, SharedWorkspace>,
    name: Option<String>,
    row_count: Option<u64>,
    col_count: Option<usize>,
) -> GridResult<SheetMeta> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || {
        let rows = row_count.unwrap_or(100).clamp(1, 100_000);
        let cols = col_count.unwrap_or(8).clamp(1, 100);
        let mut inner = ws_arc
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;

        let sheet_id = WorkspaceManager::next_sheet_id();
        let phys = WorkspaceManager::phys_table_name(&sheet_id);
        let mut columns = Vec::with_capacity(cols);
        let mut defs = Vec::with_capacity(cols + 1);
        let mut nulls = Vec::with_capacity(cols);
        defs.push("__rid BIGINT".to_string());
        for i in 0..cols {
            let cid = format!("c{}", i);
            defs.push(format!("{} VARCHAR", quote_ident(&cid)));
            nulls.push("NULL::VARCHAR".to_string());
            columns.push(ColumnMeta {
                col_id: cid,
                name: (i + 1).to_string(),
                data_type: ColumnType::Varchar,
                width: 140.0,
            });
        }

        let alias = match name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("sheet"))
        {
            Some(custom) => WorkspaceManager::ensure_unique_alias(&inner.sheets, custom),
            None => {
                let mut idx = 1usize;
                loop {
                    let cand = format!("Sheet{}", idx);
                    if !inner
                        .sheets
                        .iter()
                        .any(|s| s.alias.eq_ignore_ascii_case(&cand))
                    {
                        break cand;
                    }
                    idx += 1;
                }
            }
        };
        let meta = SheetMeta {
            sheet_id: sheet_id.clone(),
            alias,
            columns,
            total_rows: rows,
            visible_rows: rows,
            is_dirty: false,
            has_active_view: false,
            sort_specs: Vec::new(),
            filter_specs: Vec::new(),
            import_spec: None,
            can_undo: false,
            can_redo: false,
            import_warnings: Vec::new(),
        };

        let tx_res: GridResult<()> = (|| {
            inner.conn.execute_batch("BEGIN TRANSACTION;")?;
            inner.conn.execute_batch(&format!(
                "CREATE TABLE {phys} ({defs});
                 INSERT INTO {phys} SELECT i::BIGINT, {nulls} FROM range({rows}) t(i);",
                phys = quote_ident(&phys),
                defs = defs.join(", "),
                nulls = nulls.join(", "),
                rows = rows
            ))?;
            WorkspaceManager::sync_sheet_view(&inner.conn, &meta)?;
            inner.conn.execute_batch("COMMIT;")?;
            Ok(())
        })();
        if let Err(err) = tx_res {
            let _ = inner.conn.execute_batch("ROLLBACK;");
            return Err(err);
        }

        inner.sheets.push(meta.clone());
        inner.deltas.entry(sheet_id).or_default();
        Ok(meta)
    })
    .await
}

#[tauri::command]
pub async fn rename_sheet(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    new_alias: String,
) -> GridResult<SheetMeta> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || ws_arc.rename_sheet(&sheet_id, &new_alias)).await
}

#[tauri::command]
pub async fn close_sheet(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
) -> GridResult<Vec<SheetMeta>> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || ws_arc.close_sheet(&sheet_id)).await
}

#[tauri::command]
pub async fn import_files(
    app: AppHandle,
    ws: State<'_, SharedWorkspace>,
    paths: Vec<String>,
) -> GridResult<Vec<SheetMeta>> {
    let ws_arc = Arc::clone(&ws);
    let task_id = Uuid::new_v4().simple().to_string();
    let tid = task_id.clone();
    let app_clone = app.clone();

    let res = run_blocking(move || -> GridResult<Vec<SheetMeta>> {
        let mut imported = Vec::new();
        for p in paths {
            let mut sheets = io_import::import_file(&ws_arc, &p, |stage, pct, detail| {
                emit_progress(&app_clone, &tid, stage, pct, detail, false);
            })?;
            imported.append(&mut sheets);
        }
        emit_progress(&app_clone, &tid, "done", Some(100.0), "导入完成", true);
        Ok(imported)
    })
    .await;

    if res.is_err() {
        emit_progress(&app, &task_id, "error", None, "导入失败", true);
    }
    res
}

#[tauri::command]
pub async fn preview_reload(spec: ImportSpec) -> GridResult<ReloadPreviewResponse> {
    run_blocking(move || io_import::preview_reload(&spec)).await
}

#[tauri::command]
pub async fn reload_sheet(
    app: AppHandle,
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    spec: ImportSpec,
) -> GridResult<SheetMeta> {
    let ws_arc = Arc::clone(&ws);
    let task_id = Uuid::new_v4().simple().to_string();
    let tid = task_id.clone();
    let app_clone = app.clone();

    let res = run_blocking(move || {
        let meta = io_import::reload_sheet(&ws_arc, &sheet_id, &spec, |stage, pct, detail| {
            emit_progress(&app_clone, &tid, stage, pct, detail, false);
        })?;
        emit_progress(&app_clone, &tid, "done", Some(100.0), "重新加载完成", true);
        Ok(meta)
    })
    .await;

    if res.is_err() {
        emit_progress(&app, &task_id, "error", None, "重新加载失败", true);
    }
    res
}

#[tauri::command]
pub async fn get_viewport(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    start_row: u64,
    row_count: u64,
    start_col: usize,
    col_count: usize,
) -> GridResult<ViewportResponse> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || {
        view::get_viewport(&ws_arc, &sheet_id, start_row, row_count, start_col, col_count)
    })
    .await
}

#[tauri::command]
pub async fn apply_sort_filter(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    sort_specs: Vec<SortSpec>,
    filter_specs: Vec<FilterSpec>,
) -> GridResult<SheetMeta> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || view::apply_sort_filter(&ws_arc, &sheet_id, sort_specs, filter_specs))
        .await
}

#[tauri::command]
pub async fn clear_view(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
) -> GridResult<SheetMeta> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || view::clear_view(&ws_arc, &sheet_id)).await
}

#[tauri::command]
pub async fn materialize_view(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
) -> GridResult<SheetMeta> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || view::materialize_view(&ws_arc, &sheet_id)).await
}

#[tauri::command]
pub async fn get_column_top_values(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    col_id: String,
    search: Option<String>,
    limit: Option<usize>,
) -> GridResult<Vec<TopValueItem>> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || {
        view::get_column_top_values(
            &ws_arc,
            &sheet_id,
            &col_id,
            search.as_deref(),
            limit.unwrap_or(100),
        )
    })
    .await
}

#[tauri::command]
pub async fn get_selection_stats(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    start_row: u64,
    end_row: u64,
    start_col: usize,
    end_col: usize,
) -> GridResult<SelectionStats> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || {
        view::get_selection_stats(&ws_arc, &sheet_id, start_row, end_row, start_col, end_col)
    })
    .await
}

#[tauri::command]
pub async fn copy_selection_tsv(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    start_row: u64,
    end_row: u64,
    start_col: usize,
    end_col: usize,
) -> GridResult<String> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || {
        view::copy_selection_tsv(&ws_arc, &sheet_id, start_row, end_row, start_col, end_col)
    })
    .await
}

#[tauri::command]
pub async fn edit_cells(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    edits: Vec<CellEditInput>,
) -> GridResult<CellEditResult> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || structure::edit_cells(&ws_arc, &sheet_id, edits)).await
}

#[tauri::command]
pub async fn undo(ws: State<'_, SharedWorkspace>, sheet_id: String) -> GridResult<SheetMeta> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || structure::undo(&ws_arc, &sheet_id)).await
}

#[tauri::command]
pub async fn redo(ws: State<'_, SharedWorkspace>, sheet_id: String) -> GridResult<SheetMeta> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || structure::redo(&ws_arc, &sheet_id)).await
}

#[tauri::command]
pub async fn add_column(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    name: String,
    insert_at: Option<usize>,
) -> GridResult<SheetMeta> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || structure::add_column(&ws_arc, &sheet_id, &name, insert_at)).await
}

#[tauri::command]
pub async fn drop_column(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    col_id: String,
) -> GridResult<SheetMeta> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || structure::drop_column(&ws_arc, &sheet_id, &col_id)).await
}

#[tauri::command]
pub async fn rename_column(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    col_id: String,
    new_name: String,
) -> GridResult<SheetMeta> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || structure::rename_column(&ws_arc, &sheet_id, &col_id, &new_name)).await
}

#[tauri::command]
pub async fn reorder_columns(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    new_order: Vec<String>,
) -> GridResult<SheetMeta> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || structure::reorder_columns(&ws_arc, &sheet_id, new_order)).await
}

#[tauri::command]
pub async fn cast_column_preview(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    col_id: String,
    target_type: ColumnType,
) -> GridResult<CastPreviewResponse> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || structure::cast_column_preview(&ws_arc, &sheet_id, &col_id, target_type))
        .await
}

#[tauri::command]
pub async fn cast_column_apply(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    col_id: String,
    target_type: ColumnType,
    nullify_invalid: bool,
) -> GridResult<SheetMeta> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || {
        structure::cast_column_apply(&ws_arc, &sheet_id, &col_id, target_type, nullify_invalid)
    })
    .await
}

#[tauri::command]
pub async fn append_rows(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    count: u64,
) -> GridResult<SheetMeta> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || structure::append_rows(&ws_arc, &sheet_id, count)).await
}

#[tauri::command]
pub async fn delete_rows(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    start_row: u64,
    end_row: u64,
) -> GridResult<SheetMeta> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || structure::delete_rows(&ws_arc, &sheet_id, start_row, end_row)).await
}

#[tauri::command]
pub async fn paste_tsv(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    start_row: u64,
    start_col: usize,
    tsv: String,
) -> GridResult<SheetMeta> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || structure::paste_tsv(&ws_arc, &sheet_id, start_row, start_col, &tsv)).await
}

#[tauri::command]
pub async fn find_matches(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    query: String,
    col_id: Option<String>,
    case_sensitive: bool,
    limit: Option<usize>,
) -> GridResult<Vec<FindMatch>> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || {
        structure::find_matches(
            &ws_arc,
            &sheet_id,
            &query,
            col_id.as_deref(),
            case_sensitive,
            limit.unwrap_or(200),
        )
    })
    .await
}

#[tauri::command]
pub async fn replace_all(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    find_text: String,
    replace_text: String,
    col_id: Option<String>,
    case_sensitive: bool,
) -> GridResult<ReplaceResult> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || {
        structure::replace_all(
            &ws_arc,
            &sheet_id,
            &find_text,
            &replace_text,
            col_id.as_deref(),
            case_sensitive,
        )
    })
    .await
}

#[tauri::command]
pub async fn clear_column_range(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    col_id: String,
    start_row: u64,
    end_row: u64,
) -> GridResult<ClearRangeResult> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || {
        structure::clear_column_range(&ws_arc, &sheet_id, &col_id, start_row, end_row)
    })
    .await
}

#[tauri::command]
pub async fn run_vlookup_join(
    ws: State<'_, SharedWorkspace>,
    request: JoinRequest,
) -> GridResult<JoinResult> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || join_dedup::run_vlookup_join(&ws_arc, request)).await
}

#[tauri::command]
pub async fn run_merge_sheets(
    ws: State<'_, SharedWorkspace>,
    request: MergeRequest,
) -> GridResult<MergeResult> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || join_dedup::run_merge_sheets(&ws_arc, request)).await
}

#[tauri::command]
pub async fn preview_dedup(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    key_col_ids: Vec<String>,
) -> GridResult<DedupPreviewResult> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || join_dedup::preview_dedup(&ws_arc, &sheet_id, &key_col_ids)).await
}

#[tauri::command]
pub async fn run_dedup(
    ws: State<'_, SharedWorkspace>,
    request: DedupRequest,
) -> GridResult<DedupResult> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || join_dedup::run_dedup(&ws_arc, request)).await
}

#[tauri::command]
pub async fn run_autofill(
    app: AppHandle,
    ws: State<'_, SharedWorkspace>,
    request: AutofillRequest,
) -> GridResult<AutofillResult> {
    let ws_arc = Arc::clone(&ws);
    let task_id = Uuid::new_v4().simple().to_string();

    emit_progress(
        &app,
        &task_id,
        "autofill",
        Some(30.0),
        "正在执行智能填充...",
        false,
    );
    let res = run_blocking(move || autofill::run_autofill(&ws_arc, request)).await;
    match &res {
        Ok(_) => emit_progress(&app, &task_id, "done", Some(100.0), "填充完成", true),
        Err(_) => emit_progress(&app, &task_id, "error", None, "填充失败", true),
    }
    res
}

#[tauri::command]
pub async fn run_export(
    app: AppHandle,
    ws: State<'_, SharedWorkspace>,
    config: ExportConfig,
) -> GridResult<ExportResult> {
    let ws_arc = Arc::clone(&ws);
    let task_id = Uuid::new_v4().simple().to_string();
    let tid = task_id.clone();
    let app_clone = app.clone();

    let res = run_blocking(move || {
        let out = io_export::run_export(&ws_arc, &config, |stage, pct, detail| {
            emit_progress(&app_clone, &tid, stage, pct, detail, false);
        })?;
        emit_progress(&app_clone, &tid, "done", Some(100.0), "导出完成", true);
        Ok(out)
    })
    .await;

    if res.is_err() {
        emit_progress(&app, &task_id, "error", None, "导出失败", true);
    }
    res
}

#[tauri::command]
pub async fn execute_sql_query(
    ws: State<'_, SharedWorkspace>,
    sql: String,
    result_name: Option<String>,
) -> GridResult<SqlQueryResult> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || sql_console::execute_sql_query(&ws_arc, &sql, result_name.as_deref()))
        .await
}

#[tauri::command]
pub async fn cancel_sql_query(ws: State<'_, SharedWorkspace>) -> GridResult<bool> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || sql_console::cancel_sql_query(&ws_arc)).await
}

#[tauri::command]
pub async fn load_export_templates(
    ws: State<'_, SharedWorkspace>,
) -> GridResult<Vec<ExportTemplate>> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || ws_arc.load_export_templates()).await
}

#[tauri::command]
pub async fn save_export_template(
    ws: State<'_, SharedWorkspace>,
    template: ExportTemplate,
) -> GridResult<Vec<ExportTemplate>> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || ws_arc.save_export_template(template)).await
}

#[tauri::command]
pub async fn delete_export_template(
    ws: State<'_, SharedWorkspace>,
    id: String,
) -> GridResult<Vec<ExportTemplate>> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || ws_arc.delete_export_template(&id)).await
}

#[tauri::command]
pub async fn load_sql_snippets(ws: State<'_, SharedWorkspace>) -> GridResult<Vec<SqlSnippet>> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || ws_arc.load_sql_snippets()).await
}

#[tauri::command]
pub async fn save_sql_snippet(
    ws: State<'_, SharedWorkspace>,
    snippet: SqlSnippet,
) -> GridResult<Vec<SqlSnippet>> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || ws_arc.save_sql_snippet(snippet)).await
}

#[tauri::command]
pub async fn delete_sql_snippet(
    ws: State<'_, SharedWorkspace>,
    id: String,
) -> GridResult<Vec<SqlSnippet>> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || ws_arc.delete_sql_snippet(&id)).await
}
