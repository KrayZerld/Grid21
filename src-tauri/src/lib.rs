pub mod commands;
pub mod core;
pub mod ops;

use std::sync::Arc;
use tauri::Manager;

use crate::core::workspace::WorkspaceManager;

#[cfg(desktop)]
const APP_ICON_RGBA: &[u8] = include_bytes!("../icons/icon_64.rgba");

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let workspace = Arc::new(
        WorkspaceManager::new_default()
            .expect("Failed to initialize Grid21 temporary DuckDB session"),
    );
    let cleanup_ref = Arc::clone(&workspace);

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(workspace)
        .setup(|app| {
            #[cfg(desktop)]
            if let Some(win) = app.get_webview_window("main") {
                let icon = tauri::image::Image::new(APP_ICON_RGBA, 64, 64);
                let _ = win.set_icon(icon);
            }
            let _ = app;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_sheets,
            commands::has_unsaved_changes,
            commands::create_blank_sheet,
            commands::rename_sheet,
            commands::close_sheet,
            commands::import_files,
            commands::preview_reload,
            commands::reload_sheet,
            commands::get_viewport,
            commands::apply_sort_filter,
            commands::clear_view,
            commands::materialize_view,
            commands::get_column_top_values,
            commands::get_selection_stats,
            commands::copy_selection_tsv,
            commands::edit_cells,
            commands::clear_column_range,
            commands::undo,
            commands::redo,
            commands::add_column,
            commands::drop_column,
            commands::rename_column,
            commands::reorder_columns,
            commands::cast_column_preview,
            commands::cast_column_apply,
            commands::delete_rows,
            commands::paste_tsv,
            commands::find_matches,
            commands::replace_all,
            commands::run_vlookup_join,
            commands::run_merge_sheets,
            commands::preview_dedup,
            commands::run_dedup,
            commands::run_autofill,
            commands::run_export,
            commands::execute_sql_query,
            commands::cancel_sql_query,
            commands::load_export_templates,
            commands::save_export_template,
            commands::delete_export_template,
            commands::load_sql_snippets,
            commands::save_sql_snippet,
            commands::delete_sql_snippet,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Grid21")
        .run(move |_app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                cleanup_ref.shutdown_cleanup();
            }
        });
}
