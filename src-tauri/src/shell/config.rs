use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, RwLock};

use serde::{Deserialize, Deserializer, Serialize};
use tracing::warn;

use crate::shell::error::{AppError, AppResult};
use crate::shell::window_geometry::WindowGeometry;

static ATOMIC_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ThemeMode {
    #[default]
    System,
    Light,
    Dark,
}

impl FromStr for ThemeMode {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "system" => Ok(Self::System),
            "light" => Ok(Self::Light),
            "dark" => Ok(Self::Dark),
            _ => Err(AppError::InvalidInput(format!("不支持的主题模式: {s}"))),
        }
    }
}

fn deserialize_lenient_theme<'de, D>(deserializer: D) -> Result<ThemeMode, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Option::<serde_json::Value>::deserialize(deserializer)?;
    match value {
        None => Ok(ThemeMode::default()),
        Some(serde_json::Value::String(raw)) => match raw.parse::<ThemeMode>() {
            Ok(mode) => Ok(mode),
            Err(_) => {
                warn!(
                    theme = %raw,
                    "invalid theme in config.json; falling back to system"
                );
                Ok(ThemeMode::default())
            }
        },
        Some(other) => {
            warn!(
                theme = %other,
                "unexpected theme value in config.json; falling back to system"
            );
            Ok(ThemeMode::default())
        }
    }
}

fn valid_row_height(height: u32) -> bool {
    matches!(height, 30 | 36)
}

fn deserialize_row_height<'de, D: Deserializer<'de>>(d: D) -> Result<u32, D::Error> {
    let value = serde_json::Value::deserialize(d)?;
    Ok(serde_json::from_value(value)
        .ok()
        .filter(|&h| valid_row_height(h))
        .unwrap_or(30))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    /// "system" | "light" | "dark"
    #[serde(default, deserialize_with = "deserialize_lenient_theme")]
    pub theme: ThemeMode,
    #[serde(default)]
    pub window_geometry: Option<WindowGeometry>,
    #[serde(deserialize_with = "deserialize_row_height")]
    pub row_height: u32,
    pub show_null_badge: bool,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            theme: ThemeMode::System,
            window_geometry: None,
            row_height: 30,
            show_null_badge: true,
        }
    }
}

/// Atomic file write: writes to a sibling temporary file, fsyncs, and renames into place.
pub fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }

    let seq = ATOMIC_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("config.json");
    let tmp_path = path.with_file_name(format!(".{file_name}.{pid}.{seq}.tmp"));

    let payload = serde_json::to_vec_pretty(value)?;
    let write_res: std::io::Result<()> = (|| {
        let mut file = File::create(&tmp_path)?;
        file.write_all(&payload)?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err.into());
    }

    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err.into());
    }

    Ok(())
}

/// Thread-safe JSON configuration store persisted under Tauri `app_data_dir`.
/// Uses an `RwLock` for non-blocking reads and a dedicated `write_lock` to serialize
/// disk writes without blocking concurrent `get()` callers during `fsync`.
pub struct ConfigStore {
    path: PathBuf,
    state: RwLock<AppConfig>,
    write_lock: Mutex<()>,
    writable: bool,
}

impl ConfigStore {
    pub fn load_from_dir(app_data_dir: PathBuf) -> Self {
        let path = app_data_dir.join("config.json");
        let (config, needs_save, writable) = match fs::read_to_string(&path) {
            Ok(raw) => match serde_json::from_str::<AppConfig>(&raw) {
                Ok(parsed) => (parsed, false, true),
                Err(err) => {
                    warn!(
                        %err,
                        path = %path.display(),
                        "invalid config.json; backing up before resetting to defaults"
                    );
                    let backup_path = path.with_extension("json.corrupt");
                    let backed_up = match fs::copy(&path, &backup_path) {
                        Ok(_) => true,
                        Err(copy_err) => {
                            warn!(
                                err = %copy_err,
                                backup = %backup_path.display(),
                                "failed to back up corrupt config.json; keeping disk file untouched"
                            );
                            false
                        }
                    };
                    (AppConfig::default(), backed_up, backed_up)
                }
            },
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                (AppConfig::default(), true, true)
            }
            Err(err) => {
                warn!(
                    %err,
                    path = %path.display(),
                    "failed to read config.json; keeping disk file untouched"
                );
                (AppConfig::default(), false, false)
            }
        };

        let store = Self {
            path,
            state: RwLock::new(config),
            write_lock: Mutex::new(()),
            writable,
        };
        if needs_save {
            if let Err(err) = store.save_current() {
                warn!(
                    %err,
                    path = %store.path.display(),
                    "failed to persist initialized config.json"
                );
            }
        }
        store
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn get(&self) -> AppConfig {
        self.state
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    pub fn update<F>(&self, mutate: F) -> AppResult<AppConfig>
    where
        F: FnOnce(&mut AppConfig),
    {
        if !self.writable {
            return Err(AppError::Internal(
                "原始配置读取或备份失败，本次运行已暂停写入".into(),
            ));
        }
        let _write_guard = self
            .write_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut next = self.get();
        mutate(&mut next);
        write_json_atomic(&self.path, &next)?;
        *self
            .state
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = next.clone();
        Ok(next)
    }

    pub fn update_preferences(
        &self,
        row_height: Option<u32>,
        show_null_badge: Option<bool>,
    ) -> AppResult<AppConfig> {
        if row_height.is_some_and(|height| !valid_row_height(height)) {
            return Err(AppError::InvalidInput("rowHeight must be 30 or 36".into()));
        }
        self.update(|cfg| {
            if let Some(height) = row_height {
                cfg.row_height = height;
            }
            if let Some(show) = show_null_badge {
                cfg.show_null_badge = show;
            }
        })
    }

    fn save_current(&self) -> AppResult<()> {
        let _write_guard = self
            .write_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let snapshot = self.get();
        write_json_atomic(&self.path, &snapshot)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shell::window_geometry::NormalBounds;
    use tempfile::TempDir;

    #[test]
    fn invalid_row_height_preserves_other_preferences() {
        for raw in ["null", "false", "-1", "32", "36.5", "4294967296", r#""36""#] {
            let json = format!(r#"{{"rowHeight":{raw},"showNullBadge":false,"theme":"dark"}}"#);
            let cfg: AppConfig = serde_json::from_str(&json).unwrap();
            assert_eq!(cfg.row_height, 30);
            assert!(!cfg.show_null_badge);
            assert_eq!(cfg.theme, ThemeMode::Dark);
        }
    }

    #[test]
    fn persists_partial_preferences_and_rejects_invalid_updates_atomically() {
        let dir = TempDir::new().unwrap();
        let store = ConfigStore::load_from_dir(dir.path().into());
        let defaults: AppConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(defaults.row_height, 30);
        assert!(defaults.show_null_badge);
        store.update_preferences(Some(36), None).unwrap();
        store.update_preferences(None, Some(false)).unwrap();
        assert!(matches!(
            store.update_preferences(Some(31), Some(true)),
            Err(AppError::InvalidInput(_))
        ));
        let cfg = ConfigStore::load_from_dir(dir.path().into()).get();
        assert_eq!(cfg.row_height, 36);
        assert!(!cfg.show_null_badge);
        assert_eq!(
            store.update_preferences(Some(30), None).unwrap().row_height,
            30
        );
        assert!(!store.get().show_null_badge);
    }

    #[test]
    fn persists_config_atomically_and_parses_theme_mode() {
        let dir = TempDir::new().expect("temp dir");
        let store = ConfigStore::load_from_dir(dir.path().to_path_buf());
        assert_eq!(store.get().theme, ThemeMode::System);

        let updated = store
            .update(|cfg| {
                cfg.theme = ThemeMode::Dark;
                cfg.window_geometry = Some(WindowGeometry::from_bounds(
                    Some(NormalBounds {
                        width: 1280,
                        height: 800,
                        x: 100,
                        y: 100,
                    }),
                    false,
                ));
            })
            .expect("update config");
        assert_eq!(updated.theme, ThemeMode::Dark);

        let reloaded = ConfigStore::load_from_dir(dir.path().to_path_buf());
        assert_eq!(reloaded.get().theme, ThemeMode::Dark);
        assert_eq!(
            reloaded.get().window_geometry.expect("geometry").width,
            Some(1280)
        );

        assert_eq!(
            "light".parse::<ThemeMode>().expect("parse light"),
            ThemeMode::Light
        );
        let err = "invalid-theme"
            .parse::<ThemeMode>()
            .expect_err("invalid theme should fail");
        assert_eq!(err.code(), "INVALID_INPUT");
    }

    #[test]
    fn falls_back_invalid_theme_without_dropping_window_geometry() {
        let dir = TempDir::new().expect("temp dir");
        let config_path = dir.path().join("config.json");
        let raw = r#"{
            "theme": "neon",
            "windowGeometry": {
                "width": 1280,
                "height": 800,
                "x": 100,
                "y": 120,
                "maximized": false
            }
        }"#;
        fs::write(&config_path, raw).expect("write config with invalid theme");

        let store = ConfigStore::load_from_dir(dir.path().to_path_buf());
        let cfg = store.get();
        assert_eq!(cfg.theme, ThemeMode::System);
        assert_eq!(
            cfg.window_geometry.expect("preserved geometry").width,
            Some(1280)
        );
        assert!(!config_path.with_extension("json.corrupt").exists());

        // Non-string theme value should also fall back leniently without corrupting config.
        let parsed: AppConfig =
            serde_json::from_str(r#"{"theme": 42}"#).expect("lenient non-string theme");
        assert_eq!(parsed.theme, ThemeMode::System);
    }

    #[test]
    fn deserializes_legacy_numeric_window_geometry() {
        let legacy_json = r#"{
            "theme": "dark",
            "windowGeometry": {
                "width": 1280,
                "height": 800,
                "x": 100,
                "y": 120,
                "maximized": true
            }
        }"#;
        let parsed: AppConfig = serde_json::from_str(legacy_json).expect("parse legacy config");
        let geom = parsed.window_geometry.expect("window geometry");
        assert_eq!(
            geom.normal_bounds(),
            Some(NormalBounds {
                width: 1280,
                height: 800,
                x: 100,
                y: 120,
            })
        );
        assert!(geom.maximized);
    }

    #[test]
    fn keeps_memory_unchanged_when_disk_persist_fails() {
        let dir = TempDir::new().expect("temp dir");
        let store = ConfigStore::load_from_dir(dir.path().to_path_buf());
        store
            .update(|cfg| cfg.theme = ThemeMode::Dark)
            .expect("initial update");

        // Replace config.json with a directory to deterministically fail atomic rename.
        fs::remove_file(store.path()).expect("remove config file");
        fs::create_dir(store.path()).expect("create blocking directory");

        let err = store.update(|cfg| cfg.theme = ThemeMode::Light);
        assert!(err.is_err());
        assert_eq!(store.get().theme, ThemeMode::Dark);

        // Ensure failed atomic write leaves no leftover .tmp files behind.
        let leftover_tmps: Vec<_> = fs::read_dir(dir.path())
            .expect("read temp dir")
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftover_tmps.is_empty());
    }

    #[test]
    fn backs_up_corrupt_config_before_resetting_to_defaults() {
        let dir = TempDir::new().expect("temp dir");
        let config_path = dir.path().join("config.json");
        let corrupt_raw = "{ invalid json";
        fs::write(&config_path, corrupt_raw).expect("write corrupt config");

        let store = ConfigStore::load_from_dir(dir.path().to_path_buf());
        assert_eq!(store.get().theme, ThemeMode::System);

        let backup_path = config_path.with_extension("json.corrupt");
        assert_eq!(
            fs::read_to_string(&backup_path).expect("read corrupt backup"),
            corrupt_raw
        );
        let reset_raw = fs::read_to_string(&config_path).expect("read reset config");
        let parsed: AppConfig = serde_json::from_str(&reset_raw).expect("valid reset json");
        assert_eq!(parsed.theme, ThemeMode::System);
    }

    #[test]
    fn does_not_overwrite_disk_when_read_fails_with_non_not_found_error() {
        let dir = TempDir::new().expect("temp dir");
        let config_path = dir.path().join("config.json");
        // Create a directory at config.json so read_to_string fails with a non-NotFound I/O error.
        fs::create_dir(&config_path).expect("create blocking directory");

        let store = ConfigStore::load_from_dir(dir.path().to_path_buf());
        assert_eq!(store.get().theme, ThemeMode::System);
        assert!(store.update(|cfg| cfg.theme = ThemeMode::Light).is_err());
        assert!(config_path.is_dir());
        assert!(!config_path.with_extension("json.corrupt").exists());
    }

    #[test]
    fn keeps_corrupt_config_untouched_when_backup_fails() {
        let dir = TempDir::new().expect("temp dir");
        let config_path = dir.path().join("config.json");
        let backup_path = config_path.with_extension("json.corrupt");
        let corrupt_raw = "{ invalid json";
        fs::write(&config_path, corrupt_raw).expect("write corrupt config");
        // Block the backup destination with a directory so fs::copy fails deterministically.
        fs::create_dir(&backup_path).expect("create blocking backup directory");

        let store = ConfigStore::load_from_dir(dir.path().to_path_buf());
        assert_eq!(store.get().theme, ThemeMode::System);
        assert!(store.update(|cfg| cfg.theme = ThemeMode::Light).is_err());
        assert_eq!(store.get().theme, ThemeMode::System);
        assert_eq!(
            fs::read_to_string(&config_path).expect("read original corrupt config"),
            corrupt_raw
        );
    }
}
