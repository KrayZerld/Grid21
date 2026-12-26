use std::collections::{HashMap, VecDeque};

use duckdb::Connection;
use serde::{Deserialize, Serialize};

use crate::domain::core::error::{GridError, GridResult};
use crate::domain::core::types::{quote_ident, quote_str, ColumnMeta, SheetMeta};

pub const MAX_UNDO_STEPS: usize = 100;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CellChange {
    pub orig_rid: u64,
    pub col_id: String,
    pub old_val: Option<String>,
    pub new_val: Option<String>,
}

#[derive(Debug, Clone)]
pub enum UndoEntry {
    CellBatch(Vec<CellChange>),
    PasteBatch {
        original_rows: u64,
        added: u64,
        changes: Vec<CellChange>,
    },
    RenameColumn {
        col_id: String,
        old_name: String,
        new_name: String,
    },
    ReorderColumns {
        old_order: Vec<String>,
        new_order: Vec<String>,
    },
}

#[derive(Debug, Default)]
pub struct SheetDeltaState {
    /// orig_rid -> (col_id -> 最新未刷盘的值)，二级索引支持零堆分配查询
    pub pending: HashMap<u64, HashMap<String, Option<String>>>,
    pub undo_stack: VecDeque<UndoEntry>,
    pub redo_stack: Vec<UndoEntry>,
}

impl SheetDeltaState {
    pub fn push_undo(&mut self, entry: UndoEntry) {
        if self.undo_stack.len() >= MAX_UNDO_STEPS {
            self.undo_stack.pop_front();
        }
        self.undo_stack.push_back(entry);
        self.redo_stack.clear();
    }

    pub fn clear_history(&mut self) {
        self.undo_stack.clear();
        self.redo_stack.clear();
    }

    pub fn has_pending(&self) -> bool {
        !self.pending.is_empty()
    }

    pub fn pending_cell_count(&self) -> usize {
        self.pending.values().map(HashMap::len).sum()
    }

    /// 零堆分配查询单元格覆写值
    pub fn get_override(&self, orig_rid: u64, col_id: &str) -> Option<&Option<String>> {
        self.pending
            .get(&orig_rid)
            .and_then(|cols| cols.get(col_id))
    }

    pub fn set_override(&mut self, orig_rid: u64, col_id: String, val: Option<String>) {
        self.pending
            .entry(orig_rid)
            .or_default()
            .insert(col_id, val);
    }

    pub fn iter_entries(&self) -> impl Iterator<Item = (u64, &str, &Option<String>)> {
        self.pending.iter().flat_map(|(&rid, cols)| {
            cols.iter()
                .map(move |(col_id, val)| (rid, col_id.as_str(), val))
        })
    }
}

/// Commit-before-Heavy-Op：将指定 Sheet 内存中未落盘的零星修改批量刷入 DuckDB 物理表。
/// 事务安全保证：仅在 COMMIT 成功之后才清空 delta.pending，失败回滚时内存编辑毫发无损。
pub fn flush_sheet_delta(
    conn: &Connection,
    phys_table: &str,
    meta: &SheetMeta,
    delta: &mut SheetDeltaState,
) -> GridResult<usize> {
    if delta.pending.is_empty() {
        return Ok(0);
    }

    let col_map: HashMap<&str, &ColumnMeta> = meta
        .columns
        .iter()
        .map(|c| (c.col_id.as_str(), c))
        .collect();

    // 按列聚合 pending 修改（仅借用，不提前 drain 丢失数据）
    let mut by_col: HashMap<&str, Vec<(i64, Option<&str>)>> = HashMap::new();
    let mut total_flushed = 0usize;
    for (rid, col_id, val) in delta.iter_entries() {
        if col_map.contains_key(col_id) {
            let rid_i64 = i64::try_from(rid).map_err(|_| {
                GridError::InvalidArgument(format!("行号 {} 超出 BIGINT 范围", rid))
            })?;
            by_col
                .entry(col_id)
                .or_default()
                .push((rid_i64, val.as_deref()));
            total_flushed += 1;
        }
    }

    if total_flushed == 0 {
        delta.pending.clear();
        return Ok(0);
    }

    conn.execute_batch("BEGIN TRANSACTION;")?;
    let res: GridResult<()> = (|| {
        for (col_id, rows) in &by_col {
            let col_meta = col_map
                .get(*col_id)
                .ok_or_else(|| GridError::ColumnNotFound((*col_id).to_string()))?;

            conn.execute_batch(
                "CREATE OR REPLACE TEMP TABLE __g21_delta_stage (__rid BIGINT, val VARCHAR);",
            )?;
            {
                let mut appender = conn.appender("__g21_delta_stage")?;
                for (rid, val) in rows {
                    appender.append_row(duckdb::params![rid, *val])?;
                }
                appender.flush()?;
            }

            let update_sql = format!(
                "UPDATE {tbl} AS t
                 SET {col} = CAST(d.val AS {dtype})
                 FROM __g21_delta_stage AS d
                 WHERE t.__rid = d.__rid;",
                tbl = quote_ident(phys_table),
                col = quote_ident(&col_meta.col_id),
                dtype = col_meta.data_type.to_duckdb_sql()
            );
            conn.execute_batch(&update_sql)?;
            conn.execute_batch("DROP TABLE IF EXISTS __g21_delta_stage;")?;
        }
        Ok(())
    })();

    match res {
        Ok(()) => {
            if let Err(commit_err) = conn.execute_batch("COMMIT;") {
                let _ = conn.execute_batch("ROLLBACK;");
                return Err(commit_err.into());
            }
            // 仅在 COMMIT 完全落盘成功后才清空内存 DeltaMap
            delta.pending.clear();
            Ok(total_flushed)
        }
        Err(err) => {
            if let Err(rb_err) = conn.execute_batch("ROLLBACK;") {
                return Err(GridError::Internal(format!(
                    "刷盘失败且事务回滚失败: {} (回滚错误: {})",
                    err, rb_err
                )));
            }
            Err(err)
        }
    }
}

/// 读取当前物理表（叠加 DeltaMap 后）指定单元格的值，用于构造 Undo 记录
pub fn read_current_cell(
    conn: &Connection,
    phys_table: &str,
    delta: &SheetDeltaState,
    orig_rid: u64,
    col_id: &str,
) -> GridResult<Option<String>> {
    if let Some(v) = delta.get_override(orig_rid, col_id) {
        return Ok(v.clone());
    }
    let sql = format!(
        "SELECT CAST({col} AS VARCHAR) FROM {tbl} WHERE __rid = {rid} LIMIT 1",
        col = quote_ident(col_id),
        tbl = quote_ident(phys_table),
        rid = orig_rid
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    if let Some(row) = rows.next()? {
        let val: Option<String> = row.get(0)?;
        Ok(val)
    } else {
        Err(GridError::InvalidArgument(format!(
            "行号 {} 超出范围 (表 {})",
            orig_rid,
            quote_str(phys_table)
        )))
    }
}

/// 单条 SQL 批量读取指定物理行区间内某一列的当前值（叠加 DeltaMap），彻底消除 N+1 往返
pub fn read_current_col_range(
    conn: &Connection,
    phys_table: &str,
    delta: &SheetDeltaState,
    col_id: &str,
    start_rid: u64,
    end_rid: u64,
) -> GridResult<Vec<(u64, Option<String>)>> {
    if start_rid > end_rid {
        return Ok(Vec::new());
    }
    let sql = format!(
        "SELECT __rid::UBIGINT, CAST({col} AS VARCHAR)
         FROM {tbl}
         WHERE __rid BETWEEN {s} AND {e}
         ORDER BY __rid ASC",
        col = quote_ident(col_id),
        tbl = quote_ident(phys_table),
        s = start_rid,
        e = end_rid
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    let span = end_rid.saturating_sub(start_rid).saturating_add(1);
    let expected = usize::try_from(span.min(100_000)).unwrap_or(0);
    let mut out = Vec::with_capacity(expected);
    while let Some(r) = rows.next()? {
        let rid: u64 = r.get(0)?;
        let val = if let Some(ov) = delta.get_override(rid, col_id) {
            ov.clone()
        } else {
            r.get(1)?
        };
        out.push((rid, val));
    }
    Ok(out)
}
