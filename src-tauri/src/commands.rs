use crate::domain::core::operation::{OperationGuard, OperationRegistry};
use crate::domain::core::types::{GroupByRequest, GroupByResult};
use crate::domain::ops::{
    aggregate,
    sheet_diff::{self, SheetDiffRequest, SheetDiffResult},
    transform,
};
use std::sync::Arc;

use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

use crate::domain::core::error::{GridError, GridResult};
use crate::domain::core::types::{
    ColumnProfileResponse, ColumnType, ExportConfig, FilterSpec, ImportSpec, ProgressPayload,
    SelectionStats, SheetMeta, SortSpec, SqlSnippet, TopValueItem, ViewportResponse,
};
use crate::domain::core::workspace::{CloseSheetResult, WorkspaceManager};
use crate::domain::ops::{
    autofill::{self, ApplyColumnFormulaRequest, AutofillRequest, AutofillResult},
    io_export::{self, ExportResult},
    io_import::{self, ReloadPreviewResponse},
    join_dedup::{
        self, DedupRequest, DedupResult, JoinRequest, JoinResult, MergeRequest, MergeResult,
    },
    profile::{self, ProfileSlot},
    sql_console::{self, SqlQueryResult},
    structure::{
        self, CastPreviewResponse, CellEditInput, CellEditResult, ClearRangeResult, FindMatch,
        ReplaceResult,
    },
    view,
};

use crate::shell::config::{AppConfig, ConfigStore};
use crate::shell::error::{AppError, AppResult};
use crate::shell::open_files::PendingOpenFiles;
use crate::shell::update_check::{
    check_app_update as fetch_app_update, open_allowed_release_url, AppUpdateInfo,
};

pub struct AppState {
    pub config: Arc<ConfigStore>,
}

#[tauri::command]
pub fn get_app_config(state: State<'_, AppState>) -> AppResult<AppConfig> {
    Ok(state.config.get())
}

#[tauri::command]
pub async fn set_theme(theme: String, state: State<'_, AppState>) -> AppResult<AppConfig> {
    let theme = theme.parse()?;
    let config = Arc::clone(&state.config);
    tauri::async_runtime::spawn_blocking(move || config.update(|cfg| cfg.theme = theme))
        .await
        .map_err(|err| AppError::Internal(format!("配置写入任务失败: {err}")))?
}

#[tauri::command]
pub async fn update_app_preferences(
    row_height: Option<u32>,
    show_null_badge: Option<bool>,
    state: State<'_, AppState>,
) -> AppResult<AppConfig> {
    let config = Arc::clone(&state.config);
    tauri::async_runtime::spawn_blocking(move || {
        config.update_preferences(row_height, show_null_badge)
    })
    .await
    .map_err(|err| AppError::Internal(format!("配置写入任务失败: {err}")))?
}

#[tauri::command]
pub async fn check_app_update(app: AppHandle) -> AppResult<AppUpdateInfo> {
    let current_ver = app.package_info().version.to_string();
    fetch_app_update(&current_ver).await
}

#[tauri::command]
pub fn open_release_url(url: String) -> AppResult<()> {
    open_allowed_release_url(&url)
}

pub type SharedWorkspace = Arc<WorkspaceManager>;

#[tauri::command]
pub fn cancel_operation(registry: State<'_, OperationRegistry>, operation_id: String) -> bool {
    registry.cancel(&operation_id)
}

#[tauri::command]
pub async fn run_sheet_diff(
    app: AppHandle,
    ws: State<'_, SharedWorkspace>,
    ops: State<'_, OperationRegistry>,
    request: SheetDiffRequest,
) -> GridResult<SheetDiffResult> {
    let guard = ops.register(request.operation_id.clone())?;
    let task_id = guard.id().to_owned();
    let worker = app.clone();
    let ws = Arc::clone(&ws);
    let result = run_blocking(move || {
        sheet_diff::run_sheet_diff(&ws, &guard, request, &|stage, pct, detail| {
            emit_progress(&worker, guard.id(), stage, Some(pct), detail, false)
        })
    })
    .await;
    match &result {
        Ok(_) => emit_progress(&app, &task_id, "done", Some(100.0), "对账完成", true),
        Err(_) => emit_progress(&app, &task_id, "error", None, "对账未完成", true),
    }
    result
}

#[tauri::command]
pub async fn run_group_by(
    app: AppHandle,
    ws: State<'_, SharedWorkspace>,
    ops: State<'_, OperationRegistry>,
    request: GroupByRequest,
) -> GridResult<GroupByResult> {
    let guard = ops.register(request.operation_id.clone())?;
    let task_id = guard.id().to_owned();
    let worker = app.clone();
    let ws = Arc::clone(&ws);
    let result = run_blocking(move || {
        aggregate::run_group_by(&ws, &guard, request, &|stage, pct, detail| {
            emit_progress(&worker, guard.id(), stage, Some(pct), detail, false)
        })
    })
    .await;
    match &result {
        Ok(_) => emit_progress(&app, &task_id, "done", Some(100.0), "分组汇总完成", true),
        Err(_) => emit_progress(&app, &task_id, "error", None, "分组汇总未完成", true),
    }
    result
}

async fn run_transform<R: Send + 'static>(
    app: AppHandle,
    ws: SharedWorkspace,
    guard: OperationGuard,
    request: R,
    transform: fn(
        &WorkspaceManager,
        &OperationGuard,
        R,
        transform::Progress<'_>,
    ) -> GridResult<transform::ColumnTransformResult>,
) -> GridResult<transform::ColumnTransformResult> {
    let task_id = guard.id().to_owned();
    let worker = app.clone();
    let result = run_blocking(move || {
        transform(&ws, &guard, request, &|stage, pct, detail| {
            emit_progress(&worker, guard.id(), stage, Some(pct), detail, false)
        })
    })
    .await;
    match &result {
        Ok(_) => emit_progress(&app, &task_id, "done", Some(100.0), "列变换完成", true),
        Err(_) => emit_progress(&app, &task_id, "error", None, "列变换未完成", true),
    }
    result
}

#[tauri::command]
pub async fn apply_column_transform(
    app: AppHandle,
    ws: State<'_, SharedWorkspace>,
    registry: State<'_, OperationRegistry>,
    request: transform::ColumnTransformRequest,
) -> GridResult<transform::ColumnTransformResult> {
    let guard = registry.register(request.operation_id.clone())?;
    run_transform(
        app,
        Arc::clone(&ws),
        guard,
        request,
        transform::apply_column_transform,
    )
    .await
}

#[tauri::command]
pub async fn split_column(
    app: AppHandle,
    ws: State<'_, SharedWorkspace>,
    registry: State<'_, OperationRegistry>,
    request: transform::SplitColumnRequest,
) -> GridResult<transform::ColumnTransformResult> {
    let guard = registry.register(request.operation_id.clone())?;
    run_transform(
        app,
        Arc::clone(&ws),
        guard,
        request,
        transform::split_column,
    )
    .await
}

#[tauri::command]
pub async fn concat_columns(
    app: AppHandle,
    ws: State<'_, SharedWorkspace>,
    registry: State<'_, OperationRegistry>,
    request: transform::ConcatColumnsRequest,
) -> GridResult<transform::ColumnTransformResult> {
    let guard = registry.register(request.operation_id.clone())?;
    run_transform(
        app,
        Arc::clone(&ws),
        guard,
        request,
        transform::concat_columns,
    )
    .await
}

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
    run_blocking(move || ws_arc.create_blank_sheet(name.as_deref(), row_count, col_count)).await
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
    discard_revision: Option<u64>,
) -> GridResult<CloseSheetResult> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || ws_arc.close_sheet(&sheet_id, discard_revision)).await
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
        view::get_viewport(
            &ws_arc, &sheet_id, start_row, row_count, start_col, col_count,
        )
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
pub async fn clear_view(ws: State<'_, SharedWorkspace>, sheet_id: String) -> GridResult<SheetMeta> {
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
pub async fn take_pending_open_files(
    pending: State<'_, Arc<PendingOpenFiles>>,
) -> GridResult<Vec<String>> {
    let pending = Arc::clone(&pending);
    run_blocking(move || Ok(pending.take())).await
}

#[tauri::command]
pub async fn get_column_profile(
    ws: State<'_, SharedWorkspace>,
    slot: State<'_, ProfileSlot>,
    sheet_id: String,
    col_id: String,
) -> GridResult<ColumnProfileResponse> {
    let ws = Arc::clone(&ws);
    let request = slot.begin();
    run_blocking(move || profile::get_column_profile(&ws, &sheet_id, &col_id, request)).await
}

#[tauri::command]
pub fn cancel_column_profile(slot: State<'_, ProfileSlot>) {
    slot.cancel();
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
    expected_revision: u64,
) -> GridResult<CellEditResult> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || structure::edit_cells(&ws_arc, &sheet_id, expected_revision, edits)).await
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
pub async fn delete_rows(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    expected_revision: u64,
    start_row: u64,
    end_row: u64,
) -> GridResult<SheetMeta> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || {
        structure::delete_rows(&ws_arc, &sheet_id, expected_revision, start_row, end_row)
    })
    .await
}

#[tauri::command]
pub async fn paste_tsv(
    ws: State<'_, SharedWorkspace>,
    sheet_id: String,
    expected_revision: u64,
    start_row: u64,
    start_col: usize,
    tsv: String,
    confirmed: bool,
) -> GridResult<SheetMeta> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || {
        structure::paste_tsv(
            &ws_arc,
            &sheet_id,
            expected_revision,
            start_row,
            start_col,
            &tsv,
            confirmed,
        )
    })
    .await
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
    expected_revision: u64,
) -> GridResult<ClearRangeResult> {
    let ws_arc = Arc::clone(&ws);
    run_blocking(move || {
        structure::clear_column_range(
            &ws_arc,
            &sheet_id,
            &col_id,
            start_row,
            end_row,
            expected_revision,
        )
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
pub async fn apply_column_formula(
    app: AppHandle,
    ws: State<'_, SharedWorkspace>,
    request: ApplyColumnFormulaRequest,
) -> GridResult<AutofillResult> {
    let ws_arc = Arc::clone(&ws);
    let task_id = Uuid::new_v4().simple().to_string();

    emit_progress(
        &app,
        &task_id,
        "formula",
        Some(30.0),
        "正在执行整列公式计算...",
        false,
    );
    let res = run_blocking(move || autofill::apply_column_formula(&ws_arc, request)).await;
    match &res {
        Ok(_) => emit_progress(
            &app,
            &task_id,
            "done",
            Some(100.0),
            "整列公式计算完成",
            true,
        ),
        Err(_) => emit_progress(&app, &task_id, "error", None, "整列公式计算失败", true),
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

#[cfg(test)]
mod column_error_tests {
    use super::*;

    #[test]
    fn conflicts_and_interruptions_are_distinct() {
        let error = GridError::Conflict(profile::STALE_COLUMN.into());
        assert_eq!(serde_json::to_value(error).unwrap()["code"], "CONFLICT");
        let error = GridError::QueryInterrupted;
        assert_eq!(
            serde_json::to_value(error).unwrap()["code"],
            "QUERY_INTERRUPTED"
        );
    }
}
