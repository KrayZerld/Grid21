use std::collections::HashMap;

use uuid::Uuid;

use crate::domain::core::delta::{read_current_cell, CellChange, UndoEntry};
use crate::domain::core::error::{GridError, GridResult};
use crate::domain::core::types::{quote_ident, ColumnMeta, SheetMeta};
use crate::domain::core::workspace::{TempTableGuard, WorkspaceInner, WorkspaceManager};
use crate::domain::ops::formula::translate_column_formula;

use super::{CellEditInput, CellEditResult, ClearRangeResult};

const CLEAR_DELTA_LIMIT: u64 = 5_000;

pub(super) fn resolve_orig_rid(
    inner: &WorkspaceInner,
    meta: &SheetMeta,
    view_row: u64,
) -> GridResult<u64> {
    if view_row >= meta.visible_rows {
        return Err(GridError::InvalidArgument(format!(
            "行索引 {} 超出可见行数 {}",
            view_row, meta.visible_rows
        )));
    }
    if !meta.has_active_view {
        return Ok(view_row);
    }
    let view = WorkspaceManager::view_table_name(&meta.sheet_id);
    let orig_rid: u64 = inner.conn.query_row(
        &format!(
            "SELECT orig_rid::UBIGINT FROM {} WHERE __vrid = {}",
            quote_ident(&view),
            view_row
        ),
        [],
        |r| r.get(0),
    )?;
    Ok(orig_rid)
}

pub(super) fn apply_column_order_strict(
    columns: &mut Vec<ColumnMeta>,
    order: &[String],
) -> GridResult<()> {
    if order.len() != columns.len() {
        return Err(GridError::InvalidArgument(format!(
            "列重排列表长度 ({}) 与当前列数 ({}) 不一致",
            order.len(),
            columns.len()
        )));
    }
    let mut map: HashMap<String, ColumnMeta> = columns
        .iter()
        .cloned()
        .map(|c| (c.col_id.clone(), c))
        .collect();
    let mut reordered = Vec::with_capacity(columns.len());
    for id in order {
        let Some(col) = map.remove(id) else {
            return Err(GridError::InvalidArgument(format!(
                "列重排包含不存在或重复的列标识: {}",
                id
            )));
        };
        reordered.push(col);
    }
    *columns = reordered;
    Ok(())
}

/// 单格/小批量编辑（两阶段原子校验：全部通过后一次性提交到 DeltaMap 与 Undo 栈，失败绝不留脏数据）
pub fn edit_cells(
    ws: &WorkspaceManager,
    sheet_id: &str,
    expected_revision: u64,
    edits: Vec<CellEditInput>,
) -> GridResult<CellEditResult> {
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

    if edits.is_empty() {
        return Ok(CellEditResult {
            revision: inner.sheet_revision(sheet_id),
            sheet: meta,
            resolved_values: vec![],
            formula_hint: None,
        });
    }

    let phys = WorkspaceManager::phys_table_name(sheet_id);

    // 若包含以 '=' 开头的列级表达式，先 Flush Delta 确保引用列在物理表中最新
    let has_formula = edits.iter().any(|e| {
        e.value
            .as_deref()
            .is_some_and(|v| v.trim().starts_with('='))
    });
    if has_formula {
        WorkspaceManager::flush_sheet_inner(&mut inner, sheet_id)?;
    }

    // Phase A：只读解析、求值与类型校验（维护局部 staged 映射跟踪同批次前序编辑的旧值，不触碰 delta.pending）
    let mut staged_vals: HashMap<(u64, String), Option<String>> = HashMap::new();
    let mut changes = Vec::with_capacity(edits.len());
    let mut resolved_values = Vec::with_capacity(edits.len());
    let mut formula_hint: Option<String> = None;

    for edit in edits {
        let col = meta
            .columns
            .iter()
            .find(|c| c.col_id == edit.col_id)
            .ok_or_else(|| GridError::ColumnNotFound(edit.col_id.clone()))?;

        let orig_rid = resolve_orig_rid(&inner, &meta, edit.view_row)?;

        let final_val = if let Some(raw) = edit.value.as_deref() {
            let trimmed = raw.trim();
            if trimmed.starts_with('=') && trimmed.len() > 1 {
                let expr_sql = translate_column_formula(trimmed, &meta.columns)?;
                let eval_sql = format!(
                    "SELECT CAST(({expr}) AS VARCHAR) FROM {phys} WHERE __rid = {rid}",
                    expr = expr_sql,
                    phys = quote_ident(&phys),
                    rid = orig_rid
                );
                let evaluated: Option<String> = inner
                    .conn
                    .query_row(&eval_sql, [], |r| r.get(0))
                    .map_err(|e| {
                    let msg = e.to_string();
                    let lower = msg.to_ascii_lowercase();
                    if lower.contains("conversion")
                        || lower.contains("cast")
                        || lower.contains("binder")
                        || lower.contains("out of range")
                    {
                        GridError::TypeValidation(format!(
                            "列级表达式求值失败（请检查列类型是否已显式转换）: {}",
                            msg
                        ))
                    } else {
                        GridError::DuckDb(e)
                    }
                })?;
                let validated = col.data_type.validate_input(&evaluated)?;
                formula_hint = Some(trimmed.to_string());
                validated
            } else {
                col.data_type.validate_input(&edit.value)?
            }
        } else {
            None
        };

        let key = (orig_rid, edit.col_id.clone());
        let old_val = if let Some(prev) = staged_vals.get(&key) {
            prev.clone()
        } else {
            let inner_ref = &mut *inner;
            let delta = inner_ref.deltas.entry(sheet_id.to_string()).or_default();
            read_current_cell(&inner_ref.conn, &phys, delta, orig_rid, &edit.col_id)?
        };

        staged_vals.insert(key, final_val.clone());
        changes.push(CellChange {
            orig_rid,
            col_id: edit.col_id,
            old_val,
            new_val: final_val.clone(),
        });
        resolved_values.push(final_val);
    }

    // Phase B：全部校验通过后一次性原子提交到 DeltaMap 和 Undo 栈
    if !changes.is_empty() {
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
    }

    let updated = inner
        .sheets
        .iter()
        .find(|s| s.sheet_id == sheet_id)
        .cloned()
        .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;

    Ok(CellEditResult {
        revision: inner.sheet_revision(sheet_id),
        sheet: updated,
        resolved_values,
        formula_hint,
    })
}

fn apply_history_entry(
    inner: &mut WorkspaceInner,
    sheet_id: &str,
    entry: &UndoEntry,
    is_undo: bool,
) -> GridResult<()> {
    match entry {
        UndoEntry::PasteBatch {
            original_rows,
            added,
            changes,
        } => {
            let meta = inner
                .sheets
                .iter_mut()
                .find(|s| s.sheet_id == sheet_id)
                .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;
            WorkspaceManager::ensure_no_active_view(meta, "撤销或重做跨表尾粘贴")?;
            let end = original_rows + added;
            if meta.total_rows != if is_undo { end } else { *original_rows } {
                return Err(GridError::InvalidArgument("工作表行数已变化".into()));
            }
            let delta = inner.deltas.entry(sheet_id.to_string()).or_default();
            if is_undo {
                inner.conn.execute_batch(&format!(
                    "DELETE FROM {} WHERE __rid >= {original_rows}",
                    quote_ident(&WorkspaceManager::phys_table_name(sheet_id))
                ))?;
                delta.pending.retain(|rid, _| rid < original_rows);
                for ch in changes.iter().filter(|ch| ch.orig_rid < *original_rows) {
                    delta.set_override(ch.orig_rid, ch.col_id.clone(), ch.old_val.clone());
                }
                meta.total_rows = *original_rows;
            } else {
                super::rows::append_blank_rows(&inner.conn, meta, *added)?;
                for ch in changes {
                    delta.set_override(ch.orig_rid, ch.col_id.clone(), ch.new_val.clone());
                }
                meta.total_rows = end;
            }
            meta.visible_rows = meta.total_rows;
            meta.is_dirty = true;
        }
        UndoEntry::CellBatch(changes) => {
            let delta = inner.deltas.entry(sheet_id.to_string()).or_default();
            if is_undo {
                for ch in changes.iter().rev() {
                    delta.set_override(ch.orig_rid, ch.col_id.clone(), ch.old_val.clone());
                }
            } else {
                for ch in changes {
                    delta.set_override(ch.orig_rid, ch.col_id.clone(), ch.new_val.clone());
                }
            }
        }
        UndoEntry::RenameColumn {
            col_id,
            old_name,
            new_name,
        } => {
            let idx = inner
                .sheets
                .iter()
                .position(|s| s.sheet_id == sheet_id)
                .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;
            let mut candidate = inner.sheets[idx].clone();
            let target = if is_undo { old_name } else { new_name };
            if let Some(c) = candidate.columns.iter_mut().find(|c| c.col_id == *col_id) {
                c.name = target.clone();
            }
            // 先同步数据库 VIEW，成功后再提交内存状态
            WorkspaceManager::sync_sheet_view(&inner.conn, &candidate)?;
            inner.sheets[idx] = candidate;
        }
        UndoEntry::ReorderColumns {
            old_order,
            new_order,
        } => {
            let idx = inner
                .sheets
                .iter()
                .position(|s| s.sheet_id == sheet_id)
                .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;
            let mut candidate = inner.sheets[idx].clone();
            let target_order = if is_undo { old_order } else { new_order };
            apply_column_order_strict(&mut candidate.columns, target_order)?;
            WorkspaceManager::sync_sheet_view(&inner.conn, &candidate)?;
            inner.sheets[idx] = candidate;
        }
    }
    Ok(())
}

pub fn undo(ws: &WorkspaceManager, sheet_id: &str) -> GridResult<SheetMeta> {
    let mut inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;

    let entry = inner
        .deltas
        .get(sheet_id)
        .and_then(|d| d.undo_stack.back())
        .cloned();

    let Some(entry) = entry else {
        return inner
            .sheets
            .iter()
            .find(|s| s.sheet_id == sheet_id)
            .cloned()
            .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()));
    };

    // 先应用并同步 DB，全部成功后再移动 undo/redo 栈，失败不丢历史记录
    apply_history_entry(&mut inner, sheet_id, &entry, true)?;

    if let Some(delta) = inner.deltas.get_mut(sheet_id) {
        if let Some(popped) = delta.undo_stack.pop_back() {
            delta.redo_stack.push(popped);
        }
    }
    inner.bump_revision(sheet_id);
    WorkspaceManager::sync_undo_flags(&mut inner, sheet_id);

    inner
        .sheets
        .iter()
        .find(|s| s.sheet_id == sheet_id)
        .cloned()
        .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))
}

pub fn redo(ws: &WorkspaceManager, sheet_id: &str) -> GridResult<SheetMeta> {
    let mut inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;

    let entry = inner
        .deltas
        .get(sheet_id)
        .and_then(|d| d.redo_stack.last())
        .cloned();

    let Some(entry) = entry else {
        return inner
            .sheets
            .iter()
            .find(|s| s.sheet_id == sheet_id)
            .cloned()
            .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()));
    };

    apply_history_entry(&mut inner, sheet_id, &entry, false)?;

    if let Some(delta) = inner.deltas.get_mut(sheet_id) {
        if let Some(popped) = delta.redo_stack.pop() {
            delta.undo_stack.push_back(popped);
        }
    }
    inner.bump_revision(sheet_id);
    WorkspaceManager::sync_undo_flags(&mut inner, sheet_id);

    inner
        .sheets
        .iter()
        .find(|s| s.sheet_id == sheet_id)
        .cloned()
        .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))
}

/// 单列选区批量清空（≤ 5,000 行走 DeltaMap 支持 Ctrl+Z 撤销；> 5,000 行走 DuckDB 向量化 UPDATE，精准仅清当前可见行）
pub fn clear_column_range(
    ws: &WorkspaceManager,
    sheet_id: &str,
    col_id: &str,
    start_row: u64,
    end_row: u64,
    expected_revision: u64,
) -> GridResult<ClearRangeResult> {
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

    if !meta.columns.iter().any(|c| c.col_id == col_id) {
        return Err(GridError::ColumnNotFound(col_id.to_string()));
    }

    let r0 = start_row.min(end_row);
    let r1 = start_row.max(end_row);
    if r1 >= meta.visible_rows {
        return Err(GridError::InvalidArgument(
            "清空范围已超出可见行，请重新选择".into(),
        ));
    }
    let row_span = r1 - r0 + 1;
    let phys = WorkspaceManager::phys_table_name(sheet_id);
    let col_ident = quote_ident(col_id);

    if row_span <= CLEAR_DELTA_LIMIT {
        let query_sql = if meta.has_active_view {
            let view = WorkspaceManager::view_table_name(sheet_id);
            format!(
                "SELECT v.orig_rid::UBIGINT, CAST(p.{col} AS VARCHAR)
                 FROM {view} v
                 JOIN {phys} p ON v.orig_rid = p.__rid
                 WHERE v.__vrid BETWEEN {r0} AND {r1}
                 ORDER BY v.__vrid ASC",
                col = col_ident,
                view = quote_ident(&view),
                phys = quote_ident(&phys),
                r0 = r0,
                r1 = r1
            )
        } else {
            format!(
                "SELECT p.__rid::UBIGINT, CAST(p.{col} AS VARCHAR)
                 FROM {phys} p
                 WHERE p.__rid BETWEEN {r0} AND {r1}
                 ORDER BY p.__rid ASC",
                col = col_ident,
                phys = quote_ident(&phys),
                r0 = r0,
                r1 = r1
            )
        };

        let mut rows_data: Vec<(u64, Option<String>)> = Vec::with_capacity(row_span as usize);
        {
            let mut stmt = inner.conn.prepare(&query_sql)?;
            let mut rows = stmt.query([])?;
            while let Some(r) = rows.next()? {
                let rid: u64 = r.get(0)?;
                let db_val: Option<String> = r.get(1)?;
                rows_data.push((rid, db_val));
            }
        }

        let mut changes = Vec::new();
        {
            let delta = inner.deltas.entry(sheet_id.to_string()).or_default();
            for (rid, db_val) in rows_data {
                let old_val = match delta.get_override(rid, col_id) {
                    Some(ov) => ov.clone(),
                    None => db_val,
                };
                if old_val.is_some() {
                    changes.push(CellChange {
                        orig_rid: rid,
                        col_id: col_id.to_string(),
                        old_val,
                        new_val: None,
                    });
                }
            }
            if !changes.is_empty() {
                for ch in &changes {
                    delta.set_override(ch.orig_rid, ch.col_id.clone(), None);
                }
                let cleared_num = changes.len() as u64;
                delta.push_undo(UndoEntry::CellBatch(changes));
                if let Some(m) = inner.sheets.iter_mut().find(|s| s.sheet_id == sheet_id) {
                    m.is_dirty = true;
                }
                inner.bump_revision(sheet_id);
                WorkspaceManager::sync_undo_flags(&mut inner, sheet_id);
                let updated = inner
                    .sheets
                    .iter()
                    .find(|s| s.sheet_id == sheet_id)
                    .cloned()
                    .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;
                return Ok(ClearRangeResult {
                    sheet: updated,
                    cleared_rows: cleared_num,
                    used_vectorized_sql: false,
                });
            }
        }

        return Ok(ClearRangeResult {
            sheet: meta,
            cleared_rows: 0,
            used_vectorized_sql: false,
        });
    }

    // 大选区：短锁刷盘并克隆独立连接，无主锁构建新暂存表，再短锁校验乐观修订号事务原子切换
    WorkspaceManager::flush_sheet_inner(&mut inner, sheet_id)?;
    let src_rev = inner.sheet_revision(sheet_id);
    let work_conn = inner.conn.try_clone()?;
    drop(inner);

    let target_col_type = meta
        .columns
        .iter()
        .find(|c| c.col_id == col_id)
        .map(|c| c.data_type.to_duckdb_sql())
        .ok_or_else(|| GridError::ColumnNotFound(col_id.to_string()))?;

    let stage_tbl = format!(
        "__g21_clrstage_{}",
        &Uuid::new_v4().simple().to_string()[..10]
    );
    let mut stage_guard = TempTableGuard::new(&work_conn, stage_tbl);

    let build_sql = if meta.has_active_view {
        let view = WorkspaceManager::view_table_name(sheet_id);
        let mut select_cols = Vec::with_capacity(meta.columns.len() + 1);
        select_cols.push("p.__rid".to_string());
        for c in &meta.columns {
            let cid = quote_ident(&c.col_id);
            if c.col_id == col_id {
                select_cols.push(format!(
                    "CASE WHEN __g21_clr_v.orig_rid IS NOT NULL THEN NULL::{ty} ELSE p.{cid} END AS {cid}",
                    ty = target_col_type,
                    cid = cid
                ));
            } else {
                select_cols.push(format!("p.{}", cid));
            }
        }
        format!(
            "CREATE TABLE {stage} AS
             SELECT {cols}
             FROM {phys} p
             LEFT JOIN (SELECT DISTINCT orig_rid FROM {view} WHERE __vrid BETWEEN {r0} AND {r1}) __g21_clr_v
               ON p.__rid = __g21_clr_v.orig_rid;",
            stage = quote_ident(stage_guard.name()),
            cols = select_cols.join(", "),
            phys = quote_ident(&phys),
            view = quote_ident(&view),
            r0 = r0,
            r1 = r1
        )
    } else {
        let mut select_cols = Vec::with_capacity(meta.columns.len() + 1);
        select_cols.push("__rid".to_string());
        for c in &meta.columns {
            let cid = quote_ident(&c.col_id);
            if c.col_id == col_id {
                select_cols.push(format!(
                    "CASE WHEN __rid BETWEEN {r0} AND {r1} THEN NULL::{ty} ELSE {cid} END AS {cid}",
                    r0 = r0,
                    r1 = r1,
                    ty = target_col_type,
                    cid = cid
                ));
            } else {
                select_cols.push(cid);
            }
        }
        format!(
            "CREATE TABLE {stage} AS SELECT {cols} FROM {phys};",
            stage = quote_ident(stage_guard.name()),
            cols = select_cols.join(", "),
            phys = quote_ident(&phys)
        )
    };
    work_conn.execute_batch(&build_sql)?;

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
    let current_alias = inner.sheets[idx].alias.clone();

    let mut candidate = inner.sheets[idx].clone();
    candidate.is_dirty = true;
    candidate.can_undo = false;
    candidate.can_redo = false;

    let tx_res: GridResult<()> = (|| {
        inner.conn.execute_batch("BEGIN TRANSACTION;")?;
        inner.conn.execute_batch(&format!(
            "DROP VIEW IF EXISTS {alias};
             DROP TABLE {phys};
             ALTER TABLE {stage} RENAME TO {phys};",
            alias = quote_ident(&current_alias),
            phys = quote_ident(&phys),
            stage = quote_ident(stage_guard.name())
        ))?;
        WorkspaceManager::sync_sheet_view(&inner.conn, &candidate)?;
        inner.conn.execute_batch("COMMIT;")?;
        Ok(())
    })();
    if let Err(err) = tx_res {
        let _ = inner.conn.execute_batch("ROLLBACK;");
        return Err(err);
    }

    stage_guard.disarm();
    inner.sheets[idx] = candidate.clone();
    if let Some(d) = inner.deltas.get_mut(sheet_id) {
        d.pending.clear();
        d.clear_history();
    }
    inner.bump_revision(sheet_id);
    WorkspaceManager::sync_undo_flags(&mut inner, sheet_id);

    Ok(ClearRangeResult {
        sheet: candidate,
        cleared_rows: row_span,
        used_vectorized_sql: true,
    })
}
