use std::collections::HashMap;

use uuid::Uuid;

use crate::domain::core::delta::{read_current_cell, CellChange, UndoEntry};
use crate::domain::core::error::{GridError, GridResult};
use crate::domain::core::types::{quote_ident, SheetMeta};
use crate::domain::core::workspace::{TempTableGuard, WorkspaceInner, WorkspaceManager};

use super::cells::resolve_orig_rid;

const MAX_PASTE_CELLS: usize = 100_000;
const DELTA_PASTE_THRESHOLD: usize = 5_000;

fn append_rows_locked(
    inner: &mut WorkspaceInner,
    sheet_id: &str,
    count: u64,
) -> GridResult<SheetMeta> {
    if count == 0 || count > 100_000 {
        return Err(GridError::InvalidArgument(
            "单次追加行数需在 1 ~ 100,000 之间".into(),
        ));
    }

    let idx = inner
        .sheets
        .iter()
        .position(|s| s.sheet_id == sheet_id)
        .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;
    WorkspaceManager::ensure_no_active_view(&inner.sheets[idx], "末尾追加行")?;

    let phys = WorkspaceManager::phys_table_name(sheet_id);
    let start_rid = inner.sheets[idx].total_rows;
    let null_cols = if inner.sheets[idx].columns.is_empty() {
        String::new()
    } else {
        format!(
            ", {}",
            inner.sheets[idx]
                .columns
                .iter()
                .map(|c| format!("NULL::{}", c.data_type.to_duckdb_sql()))
                .collect::<Vec<_>>()
                .join(", ")
        )
    };

    inner.conn.execute_batch(&format!(
        "INSERT INTO {phys}
         SELECT (i + {start})::BIGINT{nulls}
         FROM range({cnt}) t(i);",
        phys = quote_ident(&phys),
        start = start_rid,
        nulls = null_cols,
        cnt = count
    ))?;

    inner.sheets[idx].total_rows = inner.sheets[idx].total_rows.saturating_add(count);
    inner.sheets[idx].visible_rows = inner.sheets[idx].total_rows;
    inner.sheets[idx].is_dirty = true;
    inner.bump_revision(sheet_id);
    Ok(inner.sheets[idx].clone())
}

/// 删除物理行区间（真正释放主锁的独立连接构建 + 乐观修订号校验 + RAII 临时表守卫 + 事务原子切换）
pub fn delete_rows(
    ws: &WorkspaceManager,
    sheet_id: &str,
    start_row: u64,
    end_row: u64,
) -> GridResult<SheetMeta> {
    let r0 = start_row.min(end_row);
    let r1 = start_row.max(end_row);

    // 1. 短锁内 flush、校验、记录修订号并克隆独立连接，立即释放全局主锁
    let (meta_snapshot, src_rev, work_conn) = {
        let mut inner = ws
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;

        WorkspaceManager::flush_sheet_inner(&mut inner, sheet_id)?;

        let idx = inner
            .sheets
            .iter()
            .position(|s| s.sheet_id == sheet_id)
            .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;
        WorkspaceManager::ensure_no_active_view(&inner.sheets[idx], "删除行")?;

        if inner.sheets[idx].total_rows == 0 || r0 >= inner.sheets[idx].total_rows {
            return Ok(inner.sheets[idx].clone());
        }

        let snap = inner.sheets[idx].clone();
        let rev = inner.sheet_revision(sheet_id);
        let conn = inner.conn.try_clone()?;
        (snap, rev, conn)
    };

    let phys = WorkspaceManager::phys_table_name(sheet_id);
    let tmp = format!(
        "__g21_deltmp_{}",
        &Uuid::new_v4().simple().to_string()[..10]
    );
    let col_select = if meta_snapshot.columns.is_empty() {
        String::new()
    } else {
        format!(
            ", {}",
            meta_snapshot
                .columns
                .iter()
                .map(|c| quote_ident(&c.col_id))
                .collect::<Vec<_>>()
                .join(", ")
        )
    };

    // 2. 无主锁状态下构建新物理表，显式在 row_number() OVER (ORDER BY __rid ASC) 内部排序杜绝乱序
    let mut tmp_guard = TempTableGuard::new(&work_conn, tmp);
    work_conn.execute_batch(&format!(
        "CREATE TABLE {tmp} AS
         SELECT (row_number() OVER (ORDER BY __rid ASC) - 1)::BIGINT AS __rid{cols}
         FROM {phys}
         WHERE __rid < {r0} OR __rid > {r1};",
        tmp = quote_ident(tmp_guard.name()),
        cols = col_select,
        phys = quote_ident(&phys),
        r0 = r0,
        r1 = r1
    ))?;

    let total_rows: u64 = work_conn.query_row(
        &format!(
            "SELECT COUNT(*)::UBIGINT FROM {}",
            quote_ident(tmp_guard.name())
        ),
        [],
        |r| r.get(0),
    )?;

    // 3. 短锁校验修订号并事务原子切换
    let mut inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;
    inner.verify_revision(sheet_id, src_rev)?;
    let idx = inner
        .sheets
        .iter()
        .position(|s| s.sheet_id == sheet_id)
        .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;
    let alias = inner.sheets[idx].alias.clone();

    let mut candidate = inner.sheets[idx].clone();
    candidate.total_rows = total_rows;
    candidate.visible_rows = total_rows;
    candidate.is_dirty = true;
    candidate.can_undo = false;
    candidate.can_redo = false;

    let tx_res: GridResult<()> = (|| {
        inner.conn.execute_batch("BEGIN TRANSACTION;")?;
        inner.conn.execute_batch(&format!(
            "DROP VIEW IF EXISTS {alias};
             DROP TABLE {phys};
             ALTER TABLE {tmp} RENAME TO {phys};",
            alias = quote_ident(&alias),
            phys = quote_ident(&phys),
            tmp = quote_ident(tmp_guard.name())
        ))?;
        WorkspaceManager::sync_sheet_view(&inner.conn, &candidate)?;
        inner.conn.execute_batch("COMMIT;")?;
        Ok(())
    })();
    if let Err(err) = tx_res {
        let _ = inner.conn.execute_batch("ROLLBACK;");
        return Err(err);
    }

    tmp_guard.disarm();
    inner.sheets[idx] = candidate;
    if let Some(d) = inner.deltas.get_mut(sheet_id) {
        d.pending.clear();
        d.clear_history();
    }
    inner.bump_revision(sheet_id);
    WorkspaceManager::sync_undo_flags(&mut inner, sheet_id);

    Ok(inner.sheets[idx].clone())
}

/// 流式解析 Excel TSV 剪贴板文本：支持空行保留与 RFC 4180 带引号多行单元格，
/// 且边解析边检查 100,000 格上限（绝不先分配巨量内存 OOM 再报错）。
fn parse_tsv_bounded(tsv: &str) -> GridResult<(Vec<Vec<Option<String>>>, usize)> {
    // 仅剥离末尾单个换行符（Excel 复制整行/多行习惯带一个尾随 \r\n），保留中间空行
    let trimmed = tsv
        .strip_suffix("\r\n")
        .or_else(|| tsv.strip_suffix('\n'))
        .unwrap_or(tsv);
    if trimmed.is_empty() {
        return Ok((Vec::new(), 0));
    }

    let mut rdr = csv::ReaderBuilder::new()
        .delimiter(b'\t')
        .has_headers(false)
        .flexible(true)
        .quoting(true)
        .from_reader(trimmed.as_bytes());

    let mut parsed_rows: Vec<Vec<Option<String>>> = Vec::new();
    let mut max_cols = 0usize;
    let mut actual_cells = 0usize;

    for rec in rdr.records() {
        let record =
            rec.map_err(|e| GridError::InvalidArgument(format!("剪贴板 TSV 格式解析失败: {}", e)))?;
        let row_len = record.len().max(1);
        max_cols = max_cols.max(row_len);
        actual_cells = actual_cells.saturating_add(row_len);

        let rect_cells = (parsed_rows.len() + 1).saturating_mul(max_cols);
        if actual_cells > MAX_PASTE_CELLS || rect_cells > MAX_PASTE_CELLS {
            return Err(GridError::InvalidArgument(format!(
                "粘贴数据超过单次粘贴上限 ({} 格)，建议保存为 CSV 直接拖入导入",
                MAX_PASTE_CELLS
            )));
        }

        let row: Vec<Option<String>> = record
            .iter()
            .map(|cell| {
                if cell.is_empty() {
                    None
                } else {
                    Some(cell.to_string())
                }
            })
            .collect();
        parsed_rows.push(row);
    }

    Ok((parsed_rows, actual_cells))
}

/// 粘贴外部 Excel TSV 文本（单锁原子执行：先全量类型校验，通过后再按需补行并原子写入；
/// <= 5,000 格进 DeltaMap 可撤销；5,001~100,000 格刷盘落库）
pub fn paste_tsv(
    ws: &WorkspaceManager,
    sheet_id: &str,
    expected_revision: u64,
    start_row: u64,
    start_col: usize,
    tsv: &str,
    confirmed: bool,
) -> GridResult<SheetMeta> {
    let (parsed_rows, total_cells) = parse_tsv_bounded(tsv)?;

    let mut inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;

    inner.verify_revision(sheet_id, expected_revision)?;
    let meta = inner
        .sheets
        .iter()
        .find(|s| s.sheet_id == sheet_id)
        .cloned()
        .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;

    if start_col >= meta.columns.len()
        || start_row >= meta.visible_rows.max(1)
        || (meta.visible_rows == 0 && meta.has_active_view)
    {
        return Err(GridError::InvalidArgument(
            "粘贴起点已超出可见范围，请重新选择".into(),
        ));
    }
    if parsed_rows.is_empty() {
        return Ok(meta);
    }

    if total_cells > 1 && meta.has_active_view {
        return Err(GridError::ActiveViewBlocked(
            "粘贴多格区域前请先清除筛选/排序或提取筛选结果到新表".into(),
        ));
    }

    let needed_end = start_row
        .checked_add(parsed_rows.len() as u64)
        .ok_or_else(|| GridError::InvalidArgument("粘贴行号超出范围".into()))?;
    let rows_to_append = if !meta.has_active_view && needed_end > meta.total_rows {
        let extra = needed_end - meta.total_rows;
        if extra > 100_000 {
            return Err(GridError::InvalidArgument(
                "粘贴区域超出当前表末尾超过 100,000 行，请缩小粘贴范围或通过文件导入".into(),
            ));
        }
        extra
    } else {
        0
    };

    // Phase A：全量类型校验（在追加空行或修改任何 delta 之前，确保校验失败时零副作用）
    let mut validated_edits: Vec<(u64, String, Option<String>)> = Vec::with_capacity(total_cells);
    for (r_off, row) in parsed_rows.iter().enumerate() {
        let view_row = start_row + r_off as u64;
        for (c_off, val) in row.iter().enumerate() {
            let col_idx = start_col + c_off;
            if col_idx >= meta.columns.len() {
                break;
            }
            let col = &meta.columns[col_idx];
            let validated = col.data_type.validate_input(val)?;
            validated_edits.push((view_row, col.col_id.clone(), validated));
        }
    }

    if validated_edits.len() > DELTA_PASTE_THRESHOLD && !confirmed {
        return Err(GridError::PasteConfirmationRequired(validated_edits.len()));
    }
    if validated_edits.is_empty() {
        return Ok(meta);
    }

    let phys = WorkspaceManager::phys_table_name(sheet_id);

    if validated_edits.len() <= DELTA_PASTE_THRESHOLD {
        // 小批量：按需补足空行后收集全部旧值，再一次性原子写入 DeltaMap 与 Undo 栈
        if rows_to_append > 0 {
            WorkspaceManager::flush_sheet_inner(&mut inner, sheet_id)?;
            append_rows_locked(&mut inner, sheet_id, rows_to_append)?;
        }
        let updated_meta = inner
            .sheets
            .iter()
            .find(|s| s.sheet_id == sheet_id)
            .cloned()
            .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;

        let mut staged: HashMap<(u64, String), Option<String>> = HashMap::new();
        let mut changes = Vec::with_capacity(validated_edits.len());
        for (view_row, col_id, new_val) in validated_edits {
            let orig_rid = resolve_orig_rid(&inner, &updated_meta, view_row)?;
            let key = (orig_rid, col_id.clone());
            let old_val = if let Some(prev) = staged.get(&key) {
                prev.clone()
            } else {
                let inner_ref = &mut *inner;
                let delta = inner_ref.deltas.entry(sheet_id.to_string()).or_default();
                read_current_cell(&inner_ref.conn, &phys, delta, orig_rid, &col_id)?
            };
            staged.insert(key, new_val.clone());
            changes.push(CellChange {
                orig_rid,
                col_id,
                old_val,
                new_val,
            });
        }

        let delta = inner.deltas.entry(sheet_id.to_string()).or_default();
        for ch in &changes {
            delta.set_override(ch.orig_rid, ch.col_id.clone(), ch.new_val.clone());
        }
        delta.push_undo(UndoEntry::CellBatch(changes));

        if let Some(m) = inner.sheets.iter_mut().find(|s| s.sheet_id == sheet_id) {
            m.is_dirty = true;
        }
        inner.bump_revision(sheet_id);
        WorkspaceManager::sync_undo_flags(&mut inner, sheet_id);
    } else {
        // 5,001 ~ 100,000 格：将“末尾补空行 + 批量落盘更新”纳入同一 DuckDB 事务，失败整体回滚不残留孤儿空行
        WorkspaceManager::flush_sheet_inner(&mut inner, sheet_id)?;

        let mut by_col: HashMap<String, Vec<(i64, Option<String>)>> = HashMap::new();
        for (rid, col_id, val) in validated_edits {
            let rid_i64 = i64::try_from(rid).map_err(|_| {
                GridError::InvalidArgument(format!("行号 {} 超出 BIGINT 范围", rid))
            })?;
            by_col.entry(col_id).or_default().push((rid_i64, val));
        }

        let col_types: HashMap<&str, &str> = meta
            .columns
            .iter()
            .map(|c| (c.col_id.as_str(), c.data_type.to_duckdb_sql()))
            .collect();

        let tx_res: GridResult<()> = (|| {
            inner.conn.execute_batch("BEGIN TRANSACTION;")?;
            if rows_to_append > 0 {
                let null_cols = if meta.columns.is_empty() {
                    String::new()
                } else {
                    format!(
                        ", {}",
                        meta.columns
                            .iter()
                            .map(|c| format!("NULL::{}", c.data_type.to_duckdb_sql()))
                            .collect::<Vec<_>>()
                            .join(", ")
                    )
                };
                inner.conn.execute_batch(&format!(
                    "INSERT INTO {phys}
                     SELECT (i + {start})::BIGINT{nulls}
                     FROM range({cnt}) t(i);",
                    phys = quote_ident(&phys),
                    start = meta.total_rows,
                    nulls = null_cols,
                    cnt = rows_to_append
                ))?;
            }

            for (col_id, rows) in &by_col {
                let dtype = col_types
                    .get(col_id.as_str())
                    .copied()
                    .ok_or_else(|| GridError::ColumnNotFound(col_id.clone()))?;
                inner.conn.execute_batch(
                    "CREATE OR REPLACE TEMP TABLE __g21_paste_stage (__rid BIGINT, val VARCHAR);",
                )?;
                {
                    let mut appender = inner.conn.appender("__g21_paste_stage")?;
                    for (rid, val) in rows {
                        appender.append_row(duckdb::params![rid, val.as_deref()])?;
                    }
                    appender.flush()?;
                }
                inner.conn.execute_batch(&format!(
                    "UPDATE {tbl} AS t
                     SET {col} = CAST(d.val AS {dtype})
                     FROM __g21_paste_stage AS d
                     WHERE t.__rid = d.__rid;
                     DROP TABLE IF EXISTS __g21_paste_stage;",
                    tbl = quote_ident(&phys),
                    col = quote_ident(col_id),
                    dtype = dtype
                ))?;
            }

            inner.conn.execute_batch("COMMIT;")?;
            Ok(())
        })();

        if let Err(err) = tx_res {
            let _ = inner.conn.execute_batch("ROLLBACK;");
            return Err(err);
        }

        if let Some(d) = inner.deltas.get_mut(sheet_id) {
            d.clear_history();
        }
        if let Some(m) = inner.sheets.iter_mut().find(|s| s.sheet_id == sheet_id) {
            m.total_rows = m.total_rows.saturating_add(rows_to_append);
            m.visible_rows = m.total_rows;
            m.is_dirty = true;
        }
        inner.bump_revision(sheet_id);
        WorkspaceManager::sync_undo_flags(&mut inner, sheet_id);
    }

    inner
        .sheets
        .iter()
        .find(|s| s.sheet_id == sheet_id)
        .cloned()
        .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))
}
