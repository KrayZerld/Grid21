use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use duckdb::{Connection, InterruptHandle};
use uuid::Uuid;

use crate::domain::core::delta::{flush_sheet_delta, SheetDeltaState};
use crate::domain::core::error::{GridError, GridResult};
use crate::domain::core::session::SessionContext;
use crate::domain::core::types::{
    quote_ident, sanitize_alias, ColumnMeta, ColumnType, ExportTemplate, SheetMeta, SqlSnippet,
};

#[derive(Debug, serde::Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum CloseSheetResult {
    NeedsConfirmation { alias: String, revision: u64 },
    Closed,
}

pub struct WorkspaceInner {
    pub conn: Connection,
    pub sheets: Vec<SheetMeta>,
    pub deltas: HashMap<String, SheetDeltaState>,
    /// 单调递增的表修订号：用于无锁重计算提交前做乐观并发校验（防 TOCTOU 静默覆盖用户编辑）
    pub revisions: HashMap<String, u64>,
}

impl WorkspaceInner {
    pub fn sheet_revision(&self, sheet_id: &str) -> u64 {
        self.revisions.get(sheet_id).copied().unwrap_or(0)
    }

    pub fn bump_revision(&mut self, sheet_id: &str) -> u64 {
        let entry = self.revisions.entry(sheet_id.to_string()).or_insert(0);
        *entry = entry.saturating_add(1);
        *entry
    }

    pub fn verify_revision(&self, sheet_id: &str, expected: u64) -> GridResult<()> {
        if !self.sheets.iter().any(|s| s.sheet_id == sheet_id) {
            return Err(GridError::SheetNotFound(sheet_id.to_string()));
        }
        if self.sheet_revision(sheet_id) != expected {
            return Err(GridError::InvalidArgument(
                "目标表在计算期间已被其他操作修改，为避免覆盖最新更改已取消本次替换，请重试".into(),
            ));
        }
        Ok(())
    }
}

/// RAII 临时表守卫：任何错误提前返回时自动 DROP 暂存表，防止百万行中间表泄漏占用磁盘
pub struct TempTableGuard<'a> {
    conn: &'a Connection,
    table_name: String,
    active: bool,
}

impl<'a> TempTableGuard<'a> {
    pub fn new(conn: &'a Connection, table_name: String) -> Self {
        Self {
            conn,
            table_name,
            active: true,
        }
    }

    pub fn name(&self) -> &str {
        &self.table_name
    }

    /// 所有权已成功交接（如 RENAME 成为正式表），取消自动删除
    pub fn disarm(&mut self) {
        self.active = false;
    }
}

impl Drop for TempTableGuard<'_> {
    fn drop(&mut self) {
        if self.active {
            let _ = self.conn.execute_batch(&format!(
                "DROP TABLE IF EXISTS {};",
                quote_ident(&self.table_name)
            ));
        }
    }
}

pub struct WorkspaceManager {
    pub session: SessionContext,
    pub inner: Arc<Mutex<WorkspaceInner>>,
    pub sql_interrupts: Arc<Mutex<HashMap<u64, Arc<InterruptHandle>>>>,
    next_sql_id: AtomicU64,
    config_lock: Mutex<()>,
    pub config_dir: PathBuf,
}

impl WorkspaceManager {
    pub fn new_default() -> GridResult<Self> {
        let session = SessionContext::create_default()?;
        let config_dir = SessionContext::app_config_dir();
        Self::new_with_paths(session, config_dir)
    }

    pub fn new_with_paths(session: SessionContext, config_dir: PathBuf) -> GridResult<Self> {
        fs::create_dir_all(&config_dir)?;
        let conn = session.open_connection()?;
        Ok(Self {
            session,
            inner: Arc::new(Mutex::new(WorkspaceInner {
                conn,
                sheets: Vec::new(),
                deltas: HashMap::new(),
                revisions: HashMap::new(),
            })),
            sql_interrupts: Arc::new(Mutex::new(HashMap::new())),
            next_sql_id: AtomicU64::new(1),
            config_lock: Mutex::new(()),
            config_dir,
        })
    }

    pub fn register_sql_interrupt(&self, handle: Arc<InterruptHandle>) -> GridResult<u64> {
        let id = self.next_sql_id.fetch_add(1, Ordering::Relaxed);
        let mut guard = self
            .sql_interrupts
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        guard.insert(id, handle);
        Ok(id)
    }

    pub fn unregister_sql_interrupt(&self, id: u64) {
        if let Ok(mut guard) = self.sql_interrupts.lock() {
            guard.remove(&id);
        }
    }

    pub fn cancel_all_sql_queries(&self) -> GridResult<bool> {
        let guard = self
            .sql_interrupts
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        if guard.is_empty() {
            return Ok(false);
        }
        for handle in guard.values() {
            handle.interrupt();
        }
        Ok(true)
    }

    pub fn phys_table_name(sheet_id: &str) -> String {
        format!("__phys_{}", sheet_id)
    }

    pub fn view_table_name(sheet_id: &str) -> String {
        format!("__view_{}", sheet_id)
    }

    pub fn next_sheet_id() -> String {
        format!("s_{}", &Uuid::new_v4().simple().to_string()[..10])
    }

    pub fn ensure_unique_alias(sheets: &[SheetMeta], desired: &str) -> String {
        let base = sanitize_alias(desired);
        let exists = |cand: &str| sheets.iter().any(|s| s.alias.eq_ignore_ascii_case(cand));
        if !exists(&base) {
            return base;
        }
        let mut idx = 2usize;
        loop {
            let cand = format!("{}_{}", base, idx);
            if !exists(&cand) {
                return cand;
            }
            idx += 1;
        }
    }

    /// 重建对外只读 SQL 视图（按逻辑列序映射且自动隐藏内部 __rid）
    pub fn sync_sheet_view(conn: &Connection, meta: &SheetMeta) -> GridResult<()> {
        let phys = Self::phys_table_name(&meta.sheet_id);
        let select_cols = if meta.columns.is_empty() {
            "NULL AS \"empty\"".to_string()
        } else {
            meta.columns
                .iter()
                .map(|c| format!("{} AS {}", quote_ident(&c.col_id), quote_ident(&c.name)))
                .collect::<Vec<_>>()
                .join(", ")
        };
        let sql = format!(
            "CREATE OR REPLACE VIEW {alias} AS SELECT {cols} FROM {phys} ORDER BY __rid ASC;",
            alias = quote_ident(&meta.alias),
            cols = select_cols,
            phys = quote_ident(&phys)
        );
        conn.execute_batch(&sql)?;
        Ok(())
    }

    pub fn drop_sheet_objects(conn: &Connection, meta: &SheetMeta) -> GridResult<()> {
        let phys = Self::phys_table_name(&meta.sheet_id);
        let view = Self::view_table_name(&meta.sheet_id);
        conn.execute_batch(&format!(
            "DROP VIEW IF EXISTS {alias};
             DROP TABLE IF EXISTS {view};
             DROP TABLE IF EXISTS {phys};",
            alias = quote_ident(&meta.alias),
            view = quote_ident(&view),
            phys = quote_ident(&phys)
        ))?;
        Ok(())
    }

    pub fn flush_sheet_inner(inner: &mut WorkspaceInner, sheet_id: &str) -> GridResult<usize> {
        let meta = inner
            .sheets
            .iter()
            .find(|s| s.sheet_id == sheet_id)
            .cloned()
            .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;
        let phys = Self::phys_table_name(sheet_id);
        let delta = inner.deltas.entry(sheet_id.to_string()).or_default();
        flush_sheet_delta(&inner.conn, &phys, &meta, delta)
    }

    pub fn flush_all_inner(inner: &mut WorkspaceInner) -> GridResult<usize> {
        let ids: Vec<String> = inner.sheets.iter().map(|s| s.sheet_id.clone()).collect();
        let mut total = 0usize;
        for id in ids {
            total += Self::flush_sheet_inner(inner, &id)?;
        }
        Ok(total)
    }

    pub fn sync_undo_flags(inner: &mut WorkspaceInner, sheet_id: &str) {
        let (can_undo, can_redo) = inner
            .deltas
            .get(sheet_id)
            .map(|d| (!d.undo_stack.is_empty(), !d.redo_stack.is_empty()))
            .unwrap_or((false, false));
        if let Some(meta) = inner.sheets.iter_mut().find(|s| s.sheet_id == sheet_id) {
            meta.can_undo = can_undo;
            meta.can_redo = can_redo;
        }
    }

    pub fn ensure_no_active_view(meta: &SheetMeta, op_name: &str) -> GridResult<()> {
        if meta.has_active_view {
            return Err(GridError::ActiveViewBlocked(format!(
                "执行「{}」前请先清除当前筛选/排序，或先将筛选结果提取为新表",
                op_name
            )));
        }
        Ok(())
    }

    pub fn list_sheets(&self) -> GridResult<Vec<SheetMeta>> {
        let inner = self
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        Ok(inner.sheets.clone())
    }

    pub fn has_unsaved_changes(&self) -> GridResult<bool> {
        let inner = self
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        Ok(inner.sheets.iter().any(|s| s.is_dirty))
    }

    pub fn create_blank_sheet(
        &self,
        name: Option<&str>,
        row_count: Option<u64>,
        col_count: Option<usize>,
    ) -> GridResult<SheetMeta> {
        let rows = row_count.unwrap_or(100).clamp(1, 100_000);
        let cols = col_count.unwrap_or(8).clamp(1, 100);
        let mut inner = self
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;

        let sheet_id = Self::next_sheet_id();
        let phys = Self::phys_table_name(&sheet_id);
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
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("sheet"))
        {
            Some(custom) => Self::ensure_unique_alias(&inner.sheets, custom),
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
            Self::sync_sheet_view(&inner.conn, &meta)?;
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
    }

    pub fn rename_sheet(&self, sheet_id: &str, new_alias_raw: &str) -> GridResult<SheetMeta> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        let idx = inner
            .sheets
            .iter()
            .position(|s| s.sheet_id == sheet_id)
            .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;

        let old_alias = inner.sheets[idx].alias.clone();
        let other_sheets: Vec<SheetMeta> = inner
            .sheets
            .iter()
            .enumerate()
            .filter(|(i, _)| *i != idx)
            .map(|(_, s)| s.clone())
            .collect();
        let new_alias = Self::ensure_unique_alias(&other_sheets, new_alias_raw);
        if new_alias == old_alias {
            return Ok(inner.sheets[idx].clone());
        }

        // 先创建新视图，成功后再删除旧视图并更新内存，避免中途失败导致视图消失或状态脱节
        let mut candidate = inner.sheets[idx].clone();
        candidate.alias = new_alias.clone();
        Self::sync_sheet_view(&inner.conn, &candidate)?;
        if !old_alias.eq_ignore_ascii_case(&new_alias) {
            inner
                .conn
                .execute_batch(&format!("DROP VIEW IF EXISTS {};", quote_ident(&old_alias)))?;
        }

        inner.sheets[idx].alias = new_alias;
        inner.bump_revision(sheet_id);
        Ok(inner.sheets[idx].clone())
    }

    pub fn close_sheet(
        &self,
        sheet_id: &str,
        discard_revision: Option<u64>,
    ) -> GridResult<CloseSheetResult> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        let idx = inner
            .sheets
            .iter()
            .position(|s| s.sheet_id == sheet_id)
            .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;
        let meta = inner.sheets[idx].clone();
        let revision = inner.sheet_revision(sheet_id);
        if let Some(expected) = discard_revision {
            if expected != revision {
                return Err(GridError::InvalidArgument(
                    "确认期间工作表已发生变化，已取消关闭，请检查后重试".into(),
                ));
            }
        } else if meta.is_dirty {
            return Ok(CloseSheetResult::NeedsConfirmation {
                alias: meta.alias,
                revision,
            });
        }
        // 先删数据库对象，成功后再移除内存元数据
        Self::drop_sheet_objects(&inner.conn, &meta)?;
        inner.sheets.remove(idx);
        inner.deltas.remove(sheet_id);
        inner.revisions.remove(sheet_id);
        Ok(CloseSheetResult::Closed)
    }

    pub fn next_col_id(columns: &[ColumnMeta]) -> String {
        let mut max_n = 0usize;
        for c in columns {
            if let Some(rest) = c.col_id.strip_prefix('c') {
                if let Ok(n) = rest.parse::<usize>() {
                    max_n = max_n.max(n + 1);
                }
            }
        }
        format!("c{}", max_n)
    }

    // ---- AppData 持久化配置（加锁 + 原子临时文件替换写入，防并发/崩溃损毁 JSON）----

    fn atomic_write_json(path: &Path, content: &str) -> GridResult<()> {
        let parent = path.parent().unwrap_or_else(|| Path::new("."));
        fs::create_dir_all(parent)?;
        let tmp_name = format!(
            ".{}.{}.tmp",
            path.file_name().and_then(|n| n.to_str()).unwrap_or("cfg"),
            &Uuid::new_v4().simple().to_string()[..8]
        );
        let tmp_path = parent.join(tmp_name);
        {
            let mut f = File::create(&tmp_path)?;
            f.write_all(content.as_bytes())?;
            f.sync_all()?;
        }
        if let Err(err) = fs::rename(&tmp_path, path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(err.into());
        }
        Ok(())
    }

    fn read_export_templates_unlocked(&self) -> GridResult<Vec<ExportTemplate>> {
        let path = self.config_dir.join("export_templates.json");
        if !path.exists() {
            return Ok(Vec::new());
        }
        let raw = fs::read_to_string(path)?;
        Ok(serde_json::from_str(&raw)?)
    }

    pub fn load_export_templates(&self) -> GridResult<Vec<ExportTemplate>> {
        let _guard = self
            .config_lock
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        self.read_export_templates_unlocked()
    }

    pub fn save_export_template(
        &self,
        template: ExportTemplate,
    ) -> GridResult<Vec<ExportTemplate>> {
        let _guard = self
            .config_lock
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        let mut list = self.read_export_templates_unlocked()?;
        if let Some(existing) = list.iter_mut().find(|t| t.id == template.id) {
            *existing = template;
        } else {
            list.push(template);
        }
        let path = self.config_dir.join("export_templates.json");
        Self::atomic_write_json(&path, &serde_json::to_string_pretty(&list)?)?;
        Ok(list)
    }

    pub fn delete_export_template(&self, id: &str) -> GridResult<Vec<ExportTemplate>> {
        let _guard = self
            .config_lock
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        let mut list = self.read_export_templates_unlocked()?;
        list.retain(|t| t.id != id);
        let path = self.config_dir.join("export_templates.json");
        Self::atomic_write_json(&path, &serde_json::to_string_pretty(&list)?)?;
        Ok(list)
    }

    fn read_sql_snippets_unlocked(&self) -> GridResult<Vec<SqlSnippet>> {
        let path = self.config_dir.join("sql_snippets.json");
        if !path.exists() {
            return Ok(Vec::new());
        }
        let raw = fs::read_to_string(path)?;
        Ok(serde_json::from_str(&raw)?)
    }

    pub fn load_sql_snippets(&self) -> GridResult<Vec<SqlSnippet>> {
        let _guard = self
            .config_lock
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        self.read_sql_snippets_unlocked()
    }

    pub fn save_sql_snippet(&self, snippet: SqlSnippet) -> GridResult<Vec<SqlSnippet>> {
        let _guard = self
            .config_lock
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        let mut list = self.read_sql_snippets_unlocked()?;
        if let Some(existing) = list.iter_mut().find(|s| s.id == snippet.id) {
            *existing = snippet;
        } else {
            list.push(snippet);
        }
        let path = self.config_dir.join("sql_snippets.json");
        Self::atomic_write_json(&path, &serde_json::to_string_pretty(&list)?)?;
        Ok(list)
    }

    pub fn delete_sql_snippet(&self, id: &str) -> GridResult<Vec<SqlSnippet>> {
        let _guard = self
            .config_lock
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        let mut list = self.read_sql_snippets_unlocked()?;
        list.retain(|s| s.id != id);
        let path = self.config_dir.join("sql_snippets.json");
        Self::atomic_write_json(&path, &serde_json::to_string_pretty(&list)?)?;
        Ok(list)
    }

    pub fn shutdown_cleanup(&self) {
        if let Ok(mut guard) = self.sql_interrupts.lock() {
            for (_, handle) in guard.drain() {
                handle.interrupt();
            }
        }
        // Windows 需先释放 session.duckdb 的文件句柄，才能立即删除临时会话目录
        if let Ok(mut inner) = self.inner.lock() {
            if let Ok(mem_conn) = Connection::open_in_memory() {
                inner.conn = mem_conn;
            }
        }
        let _ = self.session.cleanup();
    }
}
