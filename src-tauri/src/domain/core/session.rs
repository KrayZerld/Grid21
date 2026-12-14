use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use duckdb::Connection;
use sysinfo::System;
use uuid::Uuid;

use crate::domain::core::error::{GridError, GridResult};
use crate::domain::core::types::quote_str;

const SESSION_LOCK_FILE: &str = "session.lock";

#[derive(Debug, Clone)]
pub struct SessionContext {
    pub session_dir: PathBuf,
    pub db_path: PathBuf,
    pub spill_dir: PathBuf,
    pub memory_limit_mb: u64,
    lock_file: Arc<Mutex<Option<File>>>,
}

impl SessionContext {
    pub fn sessions_root() -> PathBuf {
        dirs::data_local_dir()
            .unwrap_or_else(std::env::temp_dir)
            .join("Grid21")
            .join("sessions")
    }

    pub fn app_config_dir() -> PathBuf {
        dirs::config_dir()
            .unwrap_or_else(std::env::temp_dir)
            .join("Grid21")
    }

    /// 基于跨平台独占文件锁扫描并清理已退出/崩溃进程遗留的孤儿会话目录。
    /// 彻底规避 Windows PID 复用误判与启动期全量枚举进程开销。
    pub fn cleanup_orphan_sessions(root: &Path) -> usize {
        let Ok(entries) = fs::read_dir(root) else {
            return 0;
        };

        let mut cleaned = 0usize;
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let lock_path = path.join(SESSION_LOCK_FILE);
            let can_remove = if lock_path.exists() {
                match OpenOptions::new().read(true).write(true).open(&lock_path) {
                    Ok(file) => match file.try_lock() {
                        Ok(()) => {
                            // 拿到独占锁说明原持有进程已退出；先释放锁句柄再删除目录
                            drop(file);
                            true
                        }
                        Err(_) => false,
                    },
                    Err(_) => false,
                }
            } else {
                // 兼容历史遗留无 lock 文件的旧会话目录：仅当目录静置超过 10 秒且文件句柄未占用时才清理，
                // 避免并发启动的兄弟实例刚创建空目录、尚未建 session.lock 时被误删（TOCTOU）
                let is_stale = fs::metadata(&path)
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|mtime| SystemTime::now().duration_since(mtime).ok())
                    .is_some_and(|age| age > Duration::from_secs(10));
                if !is_stale {
                    false
                } else {
                    let db_path = path.join("session.duckdb");
                    if db_path.exists() {
                        OpenOptions::new()
                            .read(true)
                            .write(true)
                            .open(&db_path)
                            .is_ok()
                    } else {
                        true
                    }
                }
            };

            if can_remove && fs::remove_dir_all(&path).is_ok() {
                cleaned += 1;
            }
        }
        cleaned
    }

    pub fn create_default() -> GridResult<Self> {
        let root = Self::sessions_root();
        fs::create_dir_all(&root)?;
        Self::cleanup_orphan_sessions(&root);
        Self::create_in_root(&root)
    }

    pub fn create_in_root(root: &Path) -> GridResult<Self> {
        fs::create_dir_all(root)?;
        let pid = std::process::id();
        let id = Uuid::new_v4().simple().to_string();
        let session_dir = root.join(format!("{}_{}", pid, &id[..12]));
        let spill_dir = session_dir.join("spill");
        fs::create_dir_all(&spill_dir)?;

        // 创建并长期持有独占会话锁文件（进程崩溃时 OS 内核自动释放锁）
        let lock_path = session_dir.join(SESSION_LOCK_FILE);
        let lock_file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(&lock_path)?;
        lock_file
            .try_lock()
            .map_err(|e| GridError::Internal(format!("无法获取临时会话目录独占锁: {}", e)))?;

        let db_path = session_dir.join("session.duckdb");

        let mut sys = System::new();
        sys.refresh_memory();
        let total_mb = sys.total_memory() / (1024 * 1024);
        let memory_limit_mb = ((total_mb as f64) * 0.55).round() as u64;
        let memory_limit_mb = memory_limit_mb.clamp(512, 16384);

        Ok(Self {
            session_dir,
            db_path,
            spill_dir,
            memory_limit_mb,
            lock_file: Arc::new(Mutex::new(Some(lock_file))),
        })
    }

    pub fn open_connection(&self) -> GridResult<Connection> {
        let conn = Connection::open(&self.db_path)?;
        let spill_path = self.spill_dir.to_string_lossy().replace('\\', "/");
        conn.execute_batch(&format!(
            "PRAGMA memory_limit='{}MB';
             PRAGMA temp_directory={};
             SET preserve_insertion_order=false;
             SET autoinstall_known_extensions=false;",
            self.memory_limit_mb,
            quote_str(&spill_path)
        ))?;
        Ok(conn)
    }

    pub fn cleanup(&self) -> GridResult<()> {
        // Windows 需先释放 session.lock 文件句柄才能删除会话目录
        if let Ok(mut guard) = self.lock_file.lock() {
            guard.take();
        }
        if self.session_dir.exists() {
            fs::remove_dir_all(&self.session_dir).map_err(GridError::Io)?;
        }
        Ok(())
    }
}
