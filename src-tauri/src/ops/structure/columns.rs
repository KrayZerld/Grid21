use crate::core::delta::UndoEntry;
use crate::core::error::{GridError, GridResult};
use crate::core::types::{quote_ident, ColumnMeta, ColumnType, SheetMeta};
use crate::core::workspace::{WorkspaceInner, WorkspaceManager};

use super::cells::apply_column_order_strict;
use super::CastPreviewResponse;

pub fn add_column(
    ws: &WorkspaceManager,
    sheet_id: &str,
    name: &str,
    insert_at: Option<usize>,
) -> GridResult<SheetMeta> {
    let mut inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;
    let idx = inner
        .sheets
        .iter()
        .position(|s| s.sheet_id == sheet_id)
        .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;

    let col_id = WorkspaceManager::next_col_id(&inner.sheets[idx].columns);
    let trimmed = name.trim();
    let base = if trimmed.is_empty() {
        (inner.sheets[idx].columns.len() + 1).to_string()
    } else {
        trimmed.to_string()
    };
    let mut final_name = base.clone();
    let mut suffix = 2usize;
    while inner.sheets[idx]
        .columns
        .iter()
        .any(|c| c.name == final_name)
    {
        final_name = format!("{}_{}", base, suffix);
        suffix += 1;
    }

    let new_col = ColumnMeta {
        col_id: col_id.clone(),
        name: final_name,
        data_type: ColumnType::Varchar,
        width: 140.0,
    };
    let mut candidate = inner.sheets[idx].clone();
    let pos = insert_at
        .unwrap_or(candidate.columns.len())
        .min(candidate.columns.len());
    candidate.columns.insert(pos, new_col);
    candidate.is_dirty = true;

    let phys = WorkspaceManager::phys_table_name(sheet_id);
    let tx_res: GridResult<()> = (|| {
        inner.conn.execute_batch("BEGIN TRANSACTION;")?;
        inner.conn.execute_batch(&format!(
            "ALTER TABLE {} ADD COLUMN {} VARCHAR;",
            quote_ident(&phys),
            quote_ident(&col_id)
        ))?;
        WorkspaceManager::sync_sheet_view(&inner.conn, &candidate)?;
        inner.conn.execute_batch("COMMIT;")?;
        Ok(())
    })();
    if let Err(err) = tx_res {
        let _ = inner.conn.execute_batch("ROLLBACK;");
        return Err(err);
    }

    // 列结构变化后清空历史（避免旧 ReorderColumns 记录与新列集不匹配）
    if let Some(d) = inner.deltas.get_mut(sheet_id) {
        d.clear_history();
    }
    inner.sheets[idx] = candidate;
    WorkspaceManager::sync_undo_flags(&mut inner, sheet_id);
    Ok(inner.sheets[idx].clone())
}

pub fn drop_column(ws: &WorkspaceManager, sheet_id: &str, col_id: &str) -> GridResult<SheetMeta> {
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

    if inner.sheets[idx].columns.len() <= 1 {
        return Err(GridError::InvalidArgument("至少需保留一列，无法删除最后一列".into()));
    }
    if !inner.sheets[idx].columns.iter().any(|c| c.col_id == col_id) {
        return Err(GridError::ColumnNotFound(col_id.to_string()));
    }

    let mut candidate = inner.sheets[idx].clone();
    candidate.columns.retain(|c| c.col_id != col_id);
    candidate.has_active_view = false;
    candidate.visible_rows = candidate.total_rows;
    candidate.sort_specs.clear();
    candidate.filter_specs.clear();
    candidate.is_dirty = true;
    candidate.can_undo = false;
    candidate.can_redo = false;

    let phys = WorkspaceManager::phys_table_name(sheet_id);
    let view = WorkspaceManager::view_table_name(sheet_id);
    let alias = candidate.alias.clone();

    let tx_res: GridResult<()> = (|| {
        inner.conn.execute_batch("BEGIN TRANSACTION;")?;
        inner.conn.execute_batch(&format!(
            "DROP VIEW IF EXISTS {alias};
             ALTER TABLE {phys} DROP COLUMN {col};
             DROP TABLE IF EXISTS {view};",
            alias = quote_ident(&alias),
            phys = quote_ident(&phys),
            col = quote_ident(col_id),
            view = quote_ident(&view)
        ))?;
        WorkspaceManager::sync_sheet_view(&inner.conn, &candidate)?;
        inner.conn.execute_batch("COMMIT;")?;
        Ok(())
    })();
    if let Err(err) = tx_res {
        let _ = inner.conn.execute_batch("ROLLBACK;");
        return Err(err);
    }

    inner.sheets[idx] = candidate;
    if let Some(d) = inner.deltas.get_mut(sheet_id) {
        d.clear_history();
    }
    WorkspaceManager::sync_undo_flags(&mut inner, sheet_id);
    Ok(inner.sheets[idx].clone())
}

pub fn rename_column(
    ws: &WorkspaceManager,
    sheet_id: &str,
    col_id: &str,
    new_name: &str,
) -> GridResult<SheetMeta> {
    let trimmed = new_name.trim();
    if trimmed.is_empty() {
        return Err(GridError::InvalidArgument("列名不能为空".into()));
    }

    let mut inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;
    let idx = inner
        .sheets
        .iter()
        .position(|s| s.sheet_id == sheet_id)
        .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;

    if inner.sheets[idx]
        .columns
        .iter()
        .any(|c| c.col_id != col_id && c.name == trimmed)
    {
        return Err(GridError::InvalidArgument(format!("列名 \"{}\" 已存在", trimmed)));
    }

    let mut candidate = inner.sheets[idx].clone();
    let col = candidate
        .columns
        .iter_mut()
        .find(|c| c.col_id == col_id)
        .ok_or_else(|| GridError::ColumnNotFound(col_id.to_string()))?;

    let old_name = col.name.clone();
    if old_name == trimmed {
        return Ok(inner.sheets[idx].clone());
    }
    col.name = trimmed.to_string();
    candidate.is_dirty = true;

    // 先同步 DB VIEW，成功后再提交内存与 Undo 栈
    WorkspaceManager::sync_sheet_view(&inner.conn, &candidate)?;

    inner.sheets[idx] = candidate;
    inner
        .deltas
        .entry(sheet_id.to_string())
        .or_default()
        .push_undo(UndoEntry::RenameColumn {
            col_id: col_id.to_string(),
            old_name,
            new_name: trimmed.to_string(),
        });
    WorkspaceManager::sync_undo_flags(&mut inner, sheet_id);

    Ok(inner.sheets[idx].clone())
}

pub fn reorder_columns(
    ws: &WorkspaceManager,
    sheet_id: &str,
    new_order: Vec<String>,
) -> GridResult<SheetMeta> {
    let mut inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;
    let idx = inner
        .sheets
        .iter()
        .position(|s| s.sheet_id == sheet_id)
        .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;

    let old_order: Vec<String> = inner.sheets[idx]
        .columns
        .iter()
        .map(|c| c.col_id.clone())
        .collect();
    if old_order == new_order {
        return Ok(inner.sheets[idx].clone());
    }

    let mut candidate = inner.sheets[idx].clone();
    apply_column_order_strict(&mut candidate.columns, &new_order)?;
    candidate.is_dirty = true;

    WorkspaceManager::sync_sheet_view(&inner.conn, &candidate)?;

    inner.sheets[idx] = candidate;
    inner
        .deltas
        .entry(sheet_id.to_string())
        .or_default()
        .push_undo(UndoEntry::ReorderColumns {
            old_order,
            new_order,
        });
    WorkspaceManager::sync_undo_flags(&mut inner, sheet_id);

    Ok(inner.sheets[idx].clone())
}

fn cast_column_preview_locked(
    inner: &WorkspaceInner,
    sheet_id: &str,
    col_id: &str,
    target_type: ColumnType,
) -> GridResult<CastPreviewResponse> {
    let meta = inner
        .sheets
        .iter()
        .find(|s| s.sheet_id == sheet_id)
        .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;
    let _col = meta
        .columns
        .iter()
        .find(|c| c.col_id == col_id)
        .ok_or_else(|| GridError::ColumnNotFound(col_id.to_string()))?;

    let phys = WorkspaceManager::phys_table_name(sheet_id);
    let col_ident = quote_ident(col_id);

    if target_type == ColumnType::Varchar {
        let total_non_null: u64 = inner.conn.query_row(
            &format!(
                "SELECT COUNT({c})::UBIGINT FROM {t}",
                c = col_ident,
                t = quote_ident(&phys)
            ),
            [],
            |r| r.get(0),
        )?;
        return Ok(CastPreviewResponse {
            total_non_null,
            invalid_count: 0,
            invalid_samples: vec![],
        });
    }

    let sql = format!(
        "SELECT
           COUNT(*) FILTER (WHERE {c} IS NOT NULL AND trim(CAST({c} AS VARCHAR)) <> '')::UBIGINT,
           COUNT(*) FILTER (WHERE {c} IS NOT NULL AND trim(CAST({c} AS VARCHAR)) <> '' AND TRY_CAST(trim(CAST({c} AS VARCHAR)) AS {ty}) IS NULL)::UBIGINT
         FROM {t}",
        c = col_ident,
        ty = target_type.to_duckdb_sql(),
        t = quote_ident(&phys)
    );
    let (total_non_null, invalid_count): (u64, u64) = inner
        .conn
        .query_row(&sql, [], |r| Ok((r.get(0)?, r.get(1)?)))?;

    let mut invalid_samples = Vec::new();
    if invalid_count > 0 {
        let sample_sql = format!(
            "SELECT DISTINCT CAST({c} AS VARCHAR)
             FROM {t}
             WHERE {c} IS NOT NULL AND trim(CAST({c} AS VARCHAR)) <> ''
               AND TRY_CAST(trim(CAST({c} AS VARCHAR)) AS {ty}) IS NULL
             LIMIT 5",
            c = col_ident,
            ty = target_type.to_duckdb_sql(),
            t = quote_ident(&phys)
        );
        let mut stmt = inner.conn.prepare(&sample_sql)?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            if let Some(s) = r.get::<_, Option<String>>(0)? {
                invalid_samples.push(s);
            }
        }
    }

    Ok(CastPreviewResponse {
        total_non_null,
        invalid_count,
        invalid_samples,
    })
}

/// 严格显式列类型转换预检：统计无法解析的脏值行数与样本
pub fn cast_column_preview(
    ws: &WorkspaceManager,
    sheet_id: &str,
    col_id: &str,
    target_type: ColumnType,
) -> GridResult<CastPreviewResponse> {
    let mut inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;
    WorkspaceManager::flush_sheet_inner(&mut inner, sheet_id)?;
    cast_column_preview_locked(&inner, sheet_id, col_id, target_type)
}

/// 同锁原子校验与转换（消除 TOCTOU 竞态；nullify_invalid=false 使用严格 CAST 且包裹事务）
pub fn cast_column_apply(
    ws: &WorkspaceManager,
    sheet_id: &str,
    col_id: &str,
    target_type: ColumnType,
    nullify_invalid: bool,
) -> GridResult<SheetMeta> {
    let mut inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;

    WorkspaceManager::flush_sheet_inner(&mut inner, sheet_id)?;

    if !nullify_invalid {
        let preview = cast_column_preview_locked(&inner, sheet_id, col_id, target_type)?;
        if preview.invalid_count > 0 {
            return Err(GridError::TypeValidation(format!(
                "发现 {} 行无法转换为 {}（例如: {}），请勾选「无法转换的值置空」或先清洗数据",
                preview.invalid_count,
                target_type.to_duckdb_sql(),
                preview.invalid_samples.join(", ")
            )));
        }
    }

    let idx = inner
        .sheets
        .iter()
        .position(|s| s.sheet_id == sheet_id)
        .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;

    let mut candidate = inner.sheets[idx].clone();
    let col = candidate
        .columns
        .iter_mut()
        .find(|c| c.col_id == col_id)
        .ok_or_else(|| GridError::ColumnNotFound(col_id.to_string()))?;
    col.data_type = target_type;
    candidate.has_active_view = false;
    candidate.visible_rows = candidate.total_rows;
    candidate.sort_specs.clear();
    candidate.filter_specs.clear();
    candidate.is_dirty = true;
    candidate.can_undo = false;
    candidate.can_redo = false;

    let phys = WorkspaceManager::phys_table_name(sheet_id);
    let view = WorkspaceManager::view_table_name(sheet_id);
    let alias = candidate.alias.clone();
    let col_ident = quote_ident(col_id);

    let using_expr = if target_type == ColumnType::Varchar {
        format!("CAST({} AS VARCHAR)", col_ident)
    } else if nullify_invalid {
        format!(
            "CASE WHEN {c} IS NULL OR trim(CAST({c} AS VARCHAR)) = '' THEN NULL ELSE TRY_CAST(trim(CAST({c} AS VARCHAR)) AS {ty}) END",
            c = col_ident,
            ty = target_type.to_duckdb_sql()
        )
    } else {
        format!(
            "CASE WHEN {c} IS NULL OR trim(CAST({c} AS VARCHAR)) = '' THEN NULL ELSE CAST(trim(CAST({c} AS VARCHAR)) AS {ty}) END",
            c = col_ident,
            ty = target_type.to_duckdb_sql()
        )
    };

    let tx_res: GridResult<()> = (|| {
        inner.conn.execute_batch("BEGIN TRANSACTION;")?;
        inner.conn.execute_batch(&format!(
            "DROP VIEW IF EXISTS {alias};
             ALTER TABLE {phys} ALTER COLUMN {c} SET DATA TYPE {ty} USING {using};
             DROP TABLE IF EXISTS {view};",
            alias = quote_ident(&alias),
            phys = quote_ident(&phys),
            c = col_ident,
            ty = target_type.to_duckdb_sql(),
            using = using_expr,
            view = quote_ident(&view)
        ))?;
        WorkspaceManager::sync_sheet_view(&inner.conn, &candidate)?;
        inner.conn.execute_batch("COMMIT;")?;
        Ok(())
    })();
    if let Err(err) = tx_res {
        let _ = inner.conn.execute_batch("ROLLBACK;");
        return Err(err);
    }

    inner.sheets[idx] = candidate;
    if let Some(d) = inner.deltas.get_mut(sheet_id) {
        d.clear_history();
    }
    WorkspaceManager::sync_undo_flags(&mut inner, sheet_id);

    Ok(inner.sheets[idx].clone())
}
