use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, RwLock};

use serde::{Deserialize, Deserializer, Serialize};
use tracing::warn;

use crate::shell::error::{AppError, AppResult};
use crate::shell::window_geometry::WindowGeometry;

static ATOMIC_SEQ: AtomicU64 = AtomicU64::new(1);

fn valid_row_height(height: u32) -> bool {
    matches!(height, 30 | 36)
}

fn valid_dedup_keep_strategy(val: &str) -> bool {
    matches!(val, "first" | "last")
}

fn valid_export_format(val: &str) -> bool {
    matches!(val, "csv" | "xlsx" | "parquet")
}

fn valid_csv_delimiter(val: &str) -> bool {
    matches!(val, "," | "\t" | "|" | ";")
}

fn valid_csv_encoding(val: &str) -> bool {
    matches!(val, "utf8-bom" | "utf8" | "gb18030")
}

fn valid_xlsx_split_mode(val: &str) -> bool {
    matches!(val, "files" | "sheets")
}

fn valid_xlsx_chunk_rows(val: u32) -> bool {
    (1..=1_048_500).contains(&val)
}

fn valid_parquet_compression(val: &str) -> bool {
    matches!(val, "snappy" | "zstd")
}

fn deserialize_row_height<'de, D: Deserializer<'de>>(d: D) -> Result<u32, D::Error> {
    let value = serde_json::Value::deserialize(d)?;
    Ok(serde_json::from_value(value)
        .ok()
        .filter(|&h| valid_row_height(h))
        .unwrap_or(30))
}

fn deserialize_string_checked<'de, D: Deserializer<'de>>(
    d: D,
    check: fn(&str) -> bool,
    fallback: &str,
) -> Result<String, D::Error> {
    let value = serde_json::Value::deserialize(d)?;
    Ok(serde_json::from_value::<String>(value)
        .ok()
        .filter(|v| check(v))
        .unwrap_or_else(|| fallback.to_string()))
}

fn deserialize_dedup_keep_strategy<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    deserialize_string_checked(d, valid_dedup_keep_strategy, "first")
}

fn deserialize_export_format<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    deserialize_string_checked(d, valid_export_format, "csv")
}

fn deserialize_csv_delimiter<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    deserialize_string_checked(d, valid_csv_delimiter, ",")
}

fn deserialize_csv_encoding<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    deserialize_string_checked(d, valid_csv_encoding, "utf8-bom")
}

fn deserialize_xlsx_split_mode<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    deserialize_string_checked(d, valid_xlsx_split_mode, "files")
}

fn deserialize_xlsx_chunk_rows<'de, D: Deserializer<'de>>(d: D) -> Result<u32, D::Error> {
    let value = serde_json::Value::deserialize(d)?;
    Ok(serde_json::from_value::<u32>(value)
        .ok()
        .filter(|&v| valid_xlsx_chunk_rows(v))
        .unwrap_or(1_000_000))
}

fn deserialize_parquet_compression<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    deserialize_string_checked(d, valid_parquet_compression, "snappy")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    #[serde(default)]
    pub window_geometry: Option<WindowGeometry>,
    #[serde(deserialize_with = "deserialize_row_height")]
    pub row_height: u32,
    pub show_null_badge: bool,
    pub join_cast_keys_as_text: bool,
    pub merge_include_source_column: bool,
    #[serde(deserialize_with = "deserialize_dedup_keep_strategy")]
    pub dedup_keep_strategy: String,
    pub dedup_export_duplicates: bool,
    #[serde(deserialize_with = "deserialize_export_format")]
    pub export_format: String,
    #[serde(deserialize_with = "deserialize_csv_delimiter")]
    pub export_csv_delimiter: String,
    #[serde(deserialize_with = "deserialize_csv_encoding")]
    pub export_csv_encoding: String,
    pub export_csv_quote_all: bool,
    pub export_csv_null_repr: String,
    #[serde(deserialize_with = "deserialize_xlsx_split_mode")]
    pub export_xlsx_split_mode: String,
    #[serde(deserialize_with = "deserialize_xlsx_chunk_rows")]
    pub export_xlsx_chunk_rows: u32,
    #[serde(deserialize_with = "deserialize_parquet_compression")]
    pub export_parquet_compression: String,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            window_geometry: None,
            row_height: 30,
            show_null_badge: true,
            join_cast_keys_as_text: false,
            merge_include_source_column: false,
            dedup_keep_strategy: "first".to_string(),
            dedup_export_duplicates: false,
            export_format: "csv".to_string(),
            export_csv_delimiter: ",".to_string(),
            export_csv_encoding: "utf8-bom".to_string(),
            export_csv_quote_all: false,
            export_csv_null_repr: String::new(),
            export_xlsx_split_mode: "files".to_string(),
            export_xlsx_chunk_rows: 1_000_000,
            export_parquet_compression: "snappy".to_string(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
#[serde(rename_all = "camelCase")]
pub struct AppPreferencesPatch {
    pub row_height: Option<u32>,
    pub show_null_badge: Option<bool>,
    pub join_cast_keys_as_text: Option<bool>,
    pub merge_include_source_column: Option<bool>,
    pub dedup_keep_strategy: Option<String>,
    pub dedup_export_duplicates: Option<bool>,
    pub export_format: Option<String>,
    pub export_csv_delimiter: Option<String>,
    pub export_csv_encoding: Option<String>,
    pub export_csv_quote_all: Option<bool>,
    pub export_csv_null_repr: Option<String>,
    pub export_xlsx_split_mode: Option<String>,
    pub export_xlsx_chunk_rows: Option<u32>,
    pub export_parquet_compression: Option<String>,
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

    pub fn update_preferences(&self, patch: AppPreferencesPatch) -> AppResult<AppConfig> {
        if patch.row_height.is_some_and(|h| !valid_row_height(h)) {
            return Err(AppError::InvalidInput("rowHeight must be 30 or 36".into()));
        }
        if patch
            .dedup_keep_strategy
            .as_deref()
            .is_some_and(|v| !valid_dedup_keep_strategy(v))
        {
            return Err(AppError::InvalidInput(
                "dedupKeepStrategy must be 'first' or 'last'".into(),
            ));
        }
        if patch
            .export_format
            .as_deref()
            .is_some_and(|v| !valid_export_format(v))
        {
            return Err(AppError::InvalidInput(
                "exportFormat must be 'csv', 'xlsx', or 'parquet'".into(),
            ));
        }
        if patch
            .export_csv_delimiter
            .as_deref()
            .is_some_and(|v| !valid_csv_delimiter(v))
        {
            return Err(AppError::InvalidInput(
                "exportCsvDelimiter must be ',', '\\t', '|', or ';'".into(),
            ));
        }
        if patch
            .export_csv_encoding
            .as_deref()
            .is_some_and(|v| !valid_csv_encoding(v))
        {
            return Err(AppError::InvalidInput(
                "exportCsvEncoding must be 'utf8-bom', 'utf8', or 'gb18030'".into(),
            ));
        }
        if patch
            .export_xlsx_split_mode
            .as_deref()
            .is_some_and(|v| !valid_xlsx_split_mode(v))
        {
            return Err(AppError::InvalidInput(
                "exportXlsxSplitMode must be 'files' or 'sheets'".into(),
            ));
        }
        if patch
            .export_xlsx_chunk_rows
            .is_some_and(|v| !valid_xlsx_chunk_rows(v))
        {
            return Err(AppError::InvalidInput(
                "exportXlsxChunkRows must be within 1..=1048500".into(),
            ));
        }
        if patch
            .export_parquet_compression
            .as_deref()
            .is_some_and(|v| !valid_parquet_compression(v))
        {
            return Err(AppError::InvalidInput(
                "exportParquetCompression must be 'snappy' or 'zstd'".into(),
            ));
        }

        self.update(|cfg| {
            if let Some(v) = patch.row_height {
                cfg.row_height = v;
            }
            if let Some(v) = patch.show_null_badge {
                cfg.show_null_badge = v;
            }
            if let Some(v) = patch.join_cast_keys_as_text {
                cfg.join_cast_keys_as_text = v;
            }
            if let Some(v) = patch.merge_include_source_column {
                cfg.merge_include_source_column = v;
            }
            if let Some(v) = patch.dedup_keep_strategy {
                cfg.dedup_keep_strategy = v;
            }
            if let Some(v) = patch.dedup_export_duplicates {
                cfg.dedup_export_duplicates = v;
            }
            if let Some(v) = patch.export_format {
                cfg.export_format = v;
            }
            if let Some(v) = patch.export_csv_delimiter {
                cfg.export_csv_delimiter = v;
            }
            if let Some(v) = patch.export_csv_encoding {
                cfg.export_csv_encoding = v;
            }
            if let Some(v) = patch.export_csv_quote_all {
                cfg.export_csv_quote_all = v;
            }
            if let Some(v) = patch.export_csv_null_repr {
                cfg.export_csv_null_repr = v;
            }
            if let Some(v) = patch.export_xlsx_split_mode {
                cfg.export_xlsx_split_mode = v;
            }
            if let Some(v) = patch.export_xlsx_chunk_rows {
                cfg.export_xlsx_chunk_rows = v;
            }
            if let Some(v) = patch.export_parquet_compression {
                cfg.export_parquet_compression = v;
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
        }
    }

    #[test]
    fn persists_partial_preferences_and_rejects_invalid_updates_atomically() {
        let dir = TempDir::new().unwrap();
        let store = ConfigStore::load_from_dir(dir.path().into());
        let defaults: AppConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(defaults.row_height, 30);
        assert!(defaults.show_null_badge);
        assert_eq!(defaults.export_format, "csv");

        store
            .update_preferences(AppPreferencesPatch {
                row_height: Some(36),
                join_cast_keys_as_text: Some(true),
                merge_include_source_column: Some(true),
                dedup_keep_strategy: Some("last".into()),
                dedup_export_duplicates: Some(true),
                export_format: Some("xlsx".into()),
                export_xlsx_split_mode: Some("sheets".into()),
                export_xlsx_chunk_rows: Some(500_000),
                ..Default::default()
            })
            .unwrap();
        store
            .update_preferences(AppPreferencesPatch {
                show_null_badge: Some(false),
                ..Default::default()
            })
            .unwrap();

        assert!(matches!(
            store.update_preferences(AppPreferencesPatch {
                row_height: Some(31),
                show_null_badge: Some(true),
                ..Default::default()
            }),
            Err(AppError::InvalidInput(_))
        ));

        let cfg = ConfigStore::load_from_dir(dir.path().into()).get();
        assert_eq!(cfg.row_height, 36);
        assert!(!cfg.show_null_badge);
        assert!(cfg.join_cast_keys_as_text);
        assert!(cfg.merge_include_source_column);
        assert_eq!(cfg.dedup_keep_strategy, "last");
        assert!(cfg.dedup_export_duplicates);
        assert_eq!(cfg.export_format, "xlsx");
        assert_eq!(cfg.export_xlsx_split_mode, "sheets");
        assert_eq!(cfg.export_xlsx_chunk_rows, 500_000);
    }

    #[test]
    fn ignores_legacy_theme_field_without_dropping_window_geometry() {
        let dir = TempDir::new().expect("temp dir");
        let config_path = dir.path().join("config.json");
        let raw = r#"{
            "theme": "dark",
            "windowGeometry": {
                "width": 1280,
                "height": 800,
                "x": 100,
                "y": 120,
                "maximized": true
            }
        }"#;
        fs::write(&config_path, raw).expect("write legacy config");

        let store = ConfigStore::load_from_dir(dir.path().to_path_buf());
        let cfg = store.get();
        let geom = cfg.window_geometry.expect("preserved geometry");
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
        assert!(!config_path.with_extension("json.corrupt").exists());
    }

    #[test]
    fn keeps_memory_unchanged_when_disk_persist_fails() {
        let dir = TempDir::new().expect("temp dir");
        let store = ConfigStore::load_from_dir(dir.path().to_path_buf());
        store
            .update(|cfg| cfg.row_height = 36)
            .expect("initial update");

        fs::remove_file(store.path()).expect("remove config file");
        fs::create_dir(store.path()).expect("create blocking directory");

        let err = store.update(|cfg| cfg.row_height = 30);
        assert!(err.is_err());
        assert_eq!(store.get().row_height, 36);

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
        assert_eq!(store.get().row_height, 30);

        let backup_path = config_path.with_extension("json.corrupt");
        assert_eq!(
            fs::read_to_string(&backup_path).expect("read corrupt backup"),
            corrupt_raw
        );
    }

    #[test]
    fn does_not_overwrite_disk_when_read_fails_with_non_not_found_error() {
        let dir = TempDir::new().expect("temp dir");
        let config_path = dir.path().join("config.json");
        fs::create_dir(&config_path).expect("create blocking directory");

        let store = ConfigStore::load_from_dir(dir.path().to_path_buf());
        assert_eq!(store.get().row_height, 30);
        assert!(store.update(|cfg| cfg.row_height = 36).is_err());
        assert!(config_path.is_dir());
        assert!(!config_path.with_extension("json.corrupt").exists());
    }
}
