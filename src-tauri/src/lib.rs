pub mod commands;
pub mod domain;
pub mod shell;

#[cfg(desktop)]
use std::sync::Mutex;
use std::sync::{Arc, OnceLock};
use tauri::Manager;
use tracing_subscriber::EnvFilter;

use crate::commands::AppState;
use crate::domain::core::workspace::WorkspaceManager;
use crate::shell::config::ConfigStore;
#[cfg(desktop)]
use crate::shell::window_geometry::{
    capture_window_geometry, merge_window_geometry, restore_window_geometry, WindowGeometry,
};

#[cfg(desktop)]
const APP_ICON_RGBA: &[u8] = include_bytes!("../icons/icon_64.rgba");

#[cfg(desktop)]
#[derive(Default)]
struct GeometrySnapshot(Mutex<Option<WindowGeometry>>);

#[cfg(desktop)]
impl GeometrySnapshot {
    fn capture(&self, window: &tauri::WebviewWindow, min_w: u32, min_h: u32) {
        if let Some(current) = capture_window_geometry(window, min_w, min_h) {
            let mut last = self.0.lock().unwrap_or_else(|e| e.into_inner());
            *last = Some(merge_window_geometry(last.as_ref(), current));
        }
    }

    fn persist(&self, config: &ConfigStore) {
        let mut last = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(snapshot) = last.clone() {
            match config.update(|cfg| {
                cfg.window_geometry = Some(merge_window_geometry(
                    cfg.window_geometry.as_ref(),
                    snapshot,
                ));
            }) {
                Ok(_) => *last = None,
                Err(err) => tracing::warn!(%err, "failed to save window geometry"),
            }
        }
    }
}

fn startup_failed(err: impl std::fmt::Display) -> ! {
    tracing::error!(%err, "应用启动失败");
    #[cfg(target_os = "windows")]
    {
        #[link(name = "user32")]
        extern "system" {
            fn MessageBoxW(
                owner: *mut std::ffi::c_void,
                text: *const u16,
                title: *const u16,
                flags: u32,
            ) -> i32;
        }
        let title: Vec<_> = "Grid21 启动失败\0".encode_utf16().collect();
        let message: Vec<_> = format!("{err}\0").encode_utf16().collect();
        // SAFETY: both UTF-16 buffers are NUL-terminated and live until the dialog closes.
        unsafe {
            MessageBoxW(std::ptr::null_mut(), message.as_ptr(), title.as_ptr(), 0x10);
        }
    }
    std::process::exit(1)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .try_init();

    let cleanup = Arc::new(OnceLock::new());
    let cleanup_for_setup = cleanup.clone();
    #[cfg(desktop)]
    let geometry = Arc::new(GeometrySnapshot::default());
    #[cfg(desktop)]
    let on_exit = geometry.clone();

    let pending = Arc::new(shell::open_files::PendingOpenFiles::new(
        domain::ops::io_import::is_supported_import_extension,
    ));
    #[cfg(desktop)]
    let relay = pending.clone();
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(move |app, args, cwd| {
        use tauri::Emitter;
        relay.enqueue(args, std::path::Path::new(&cwd));
        let _ = app.emit("app:open-files-pending", ());
        let app_for_main = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(window) = app_for_main.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        });
    }));

    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            #[cfg(desktop)]
            if let Ok(cwd) = std::env::current_dir() {
                pending.enqueue(std::env::args_os(), &cwd);
            }
            app.manage(pending);
            app.manage(domain::core::operation::OperationRegistry::default());
            app.manage(domain::ops::profile::ProfileSlot::default());
            let workspace =
                Arc::new(WorkspaceManager::new_default().unwrap_or_else(|err| startup_failed(err)));
            let _ = cleanup_for_setup.set(workspace.clone());
            app.manage(workspace);
            let dir = app.path().app_data_dir().unwrap_or_else(|err| {
                tracing::warn!(%err, "using temporary config directory");
                std::env::temp_dir().join("grid21")
            });
            let config = Arc::new(ConfigStore::load_from_dir(dir));
            app.manage(AppState {
                config: config.clone(),
            });
            let window = app
                .get_webview_window("main")
                .ok_or("missing main window")?;
            #[cfg(desktop)]
            {
                let _ = window.set_icon(tauri::image::Image::new(APP_ICON_RGBA, 64, 64));
                let main = app.config().app.windows.iter().find(|w| w.label == "main");
                let min_w = main.and_then(|w| w.min_width).unwrap_or(1024.0) as u32;
                let min_h = main.and_then(|w| w.min_height).unwrap_or(640.0) as u32;
                if let Some(geom) = config.get().window_geometry {
                    restore_window_geometry(&window, &geom, min_w, min_h);
                }
                geometry.capture(&window, min_w, min_h);
                let win = window.clone();
                // Keep normal bounds in memory even when the frontend destroys the window directly.
                window.on_window_event(move |event| match event {
                    tauri::WindowEvent::Moved(_)
                    | tauri::WindowEvent::Resized(_)
                    | tauri::WindowEvent::CloseRequested { .. } => {
                        geometry.capture(&win, min_w, min_h)
                    }
                    tauri::WindowEvent::Destroyed => geometry.persist(&config),
                    _ => {}
                });
            }
            window.show()?;
            window.set_focus()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_app_config,
            commands::update_app_preferences,
            commands::get_app_paths,
            commands::cleanup_orphan_cache,
            commands::check_app_update,
            commands::open_release_url,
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
            commands::take_pending_open_files,
            commands::get_column_profile,
            commands::cancel_column_profile,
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
            commands::run_dedup,
            commands::run_autofill,
            commands::apply_column_formula,
            commands::apply_column_transform,
            commands::split_column,
            commands::concat_columns,
            commands::cancel_operation,
            commands::run_group_by,
            commands::run_export,
            commands::execute_sql_query,
            commands::cancel_sql_query,
            commands::load_sql_snippets,
            commands::save_sql_snippet,
            commands::delete_sql_snippet,
        ])
        .build(tauri::generate_context!())
        .unwrap_or_else(|err| {
            if let Some(workspace) = cleanup.get() {
                workspace.shutdown_cleanup();
            }
            startup_failed(err)
        });
    app.run(move |_handle, event| {
        if let tauri::RunEvent::Exit = event {
            #[cfg(desktop)]
            if let Some(state) = _handle.try_state::<AppState>() {
                on_exit.persist(&state.config);
            }
            if let Some(workspace) = _handle.try_state::<Arc<WorkspaceManager>>() {
                workspace.shutdown_cleanup();
            }
        }
    });
}
