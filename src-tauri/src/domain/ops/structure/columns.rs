use duckdb::Connection;
use uuid::Uuid;

use crate::domain::core::delta::UndoEntry;
use crate::domain::core::error::{GridError, GridResult};
use crate::domain::core::types::{quote_ident, ColumnMeta, ColumnType, SheetMeta};
use crate::domain::core::workspace::{TempTableGuard, WorkspaceManager};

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
    inner.bump_revision(sheet_id);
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
        return Err(GridError::InvalidArgument(
            "至少需保留一列，无法删除最后一列".into(),
        ));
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
    inner.bump_revision(sheet_id);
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
        return Err(GridError::InvalidArgument(format!(
            "列名 \"{}\" 已存在",
            trimmed
        )));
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
    inner.bump_revision(sheet_id);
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
    inner.bump_revision(sheet_id);
    WorkspaceManager::sync_undo_flags(&mut inner, sheet_id);

    Ok(inner.sheets[idx].clone())
}

/// 构建列类型转换解析表达式（预检与实际转换共用同一逻辑）
/// 对 DATE / TIMESTAMP 额外兼容 Excel 1900 序列号（如 "46240" -> 2026-08-06）及常见斜杠/点/中文/8位日期格式
fn build_try_parse_expr(col_ident: &str, target_type: ColumnType) -> String {
    let v = format!("trim(CAST({} AS VARCHAR))", col_ident);
    match target_type {
        ColumnType::Date => format!(
            "COALESCE(
                TRY_CAST({v} AS DATE),
                CAST(TRY_CAST({v} AS TIMESTAMP) AS DATE),
                CAST(try_strptime({v}, '%Y/%m/%d') AS DATE),
                CAST(try_strptime({v}, '%Y.%m.%d') AS DATE),
                CAST(try_strptime({v}, '%Y年%m月%d日') AS DATE),
                CAST(try_strptime({v}, '%Y/%m/%d %H:%M:%S') AS DATE),
                CAST(try_strptime({v}, '%Y/%m/%d %H:%M') AS DATE),
                CAST(try_strptime({v}, '%Y-%m-%d %H:%M') AS DATE),
                CAST(try_strptime({v}, '%Y年%m月%d日 %H:%M:%S') AS DATE),
                CASE
                    WHEN regexp_matches({v}, '^(19|20)\\d{{2}}(0[1-9]|1[0-2])(0[1-9]|[12]\\d|3[01])$')
                    THEN CAST(try_strptime({v}, '%Y%m%d') AS DATE)
                END,
                CASE
                    WHEN regexp_matches({v}, '^\\d+(\\.\\d+)?$')
                     AND TRY_CAST({v} AS DOUBLE) >= 1.0
                     AND TRY_CAST({v} AS DOUBLE) < 2958466.0
                    THEN CASE
                        WHEN TRY_CAST({v} AS DOUBLE) >= 60.0
                        THEN DATE '1899-12-30' + CAST(floor(TRY_CAST({v} AS DOUBLE)) AS INTEGER)
                        ELSE DATE '1899-12-31' + CAST(floor(TRY_CAST({v} AS DOUBLE)) AS INTEGER)
                    END
                END
            )",
            v = v
        ),
        ColumnType::Timestamp => format!(
            "COALESCE(
                TRY_CAST({v} AS TIMESTAMP),
                try_strptime({v}, '%Y/%m/%d %H:%M:%S.%f'),
                try_strptime({v}, '%Y/%m/%d %H:%M:%S'),
                try_strptime({v}, '%Y/%m/%d %H:%M'),
                try_strptime({v}, '%Y-%m-%d %H:%M'),
                try_strptime({v}, '%Y年%m月%d日 %H:%M:%S'),
                try_strptime({v}, '%Y/%m/%d'),
                try_strptime({v}, '%Y.%m.%d'),
                try_strptime({v}, '%Y年%m月%d日'),
                CASE
                    WHEN regexp_matches({v}, '^(19|20)\\d{{2}}(0[1-9]|1[0-2])(0[1-9]|[12]\\d|3[01])$')
                    THEN try_strptime({v}, '%Y%m%d')
                END,
                CASE
                    WHEN regexp_matches({v}, '^\\d+(\\.\\d+)?$')
                     AND TRY_CAST({v} AS DOUBLE) >= 1.0
                     AND TRY_CAST({v} AS DOUBLE) < 2958466.0
                    THEN CAST(
                        CASE
                            WHEN TRY_CAST({v} AS DOUBLE) >= 60.0
                            THEN DATE '1899-12-30' + CAST(floor(TRY_CAST({v} AS DOUBLE)) AS INTEGER)
                            ELSE DATE '1899-12-31' + CAST(floor(TRY_CAST({v} AS DOUBLE)) AS INTEGER)
                        END AS TIMESTAMP
                    ) + to_milliseconds(
                        CAST(round((TRY_CAST({v} AS DOUBLE) - floor(TRY_CAST({v} AS DOUBLE))) * 86400000.0) AS BIGINT)
                    )
                END
            )",
            v = v
        ),
        _ => format!("TRY_CAST({v} AS {ty})", v = v, ty = target_type.to_duckdb_sql()),
    }
}

fn cast_column_preview_on_conn(
    conn: &Connection,
    sheet_id: &str,
    col_id: &str,
    target_type: ColumnType,
) -> GridResult<CastPreviewResponse> {
    let phys = WorkspaceManager::phys_table_name(sheet_id);
    let col_ident = quote_ident(col_id);

    if target_type == ColumnType::Varchar {
        let total_non_null: u64 = conn.query_row(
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

    let parse_expr = build_try_parse_expr(&col_ident, target_type);
    let sql = format!(
        "SELECT
           COUNT(*) FILTER (WHERE {c} IS NOT NULL AND trim(CAST({c} AS VARCHAR)) <> '')::UBIGINT,
           COUNT(*) FILTER (WHERE {c} IS NOT NULL AND trim(CAST({c} AS VARCHAR)) <> '' AND ({parse}) IS NULL)::UBIGINT
         FROM {t}",
        c = col_ident,
        parse = parse_expr,
        t = quote_ident(&phys)
    );
    let (total_non_null, invalid_count): (u64, u64) =
        conn.query_row(&sql, [], |r| Ok((r.get(0)?, r.get(1)?)))?;

    let mut invalid_samples = Vec::new();
    if invalid_count > 0 {
        let sample_sql = format!(
            "SELECT DISTINCT CAST({c} AS VARCHAR)
             FROM {t}
             WHERE {c} IS NOT NULL AND trim(CAST({c} AS VARCHAR)) <> ''
               AND ({parse}) IS NULL
             LIMIT 5",
            c = col_ident,
            parse = parse_expr,
            t = quote_ident(&phys)
        );
        let mut stmt = conn.prepare(&sample_sql)?;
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

/// 严格显式列类型转换预检：短锁 flush + 校验 + 克隆独立连接，百万行正则扫表不阻塞主锁
pub fn cast_column_preview(
    ws: &WorkspaceManager,
    sheet_id: &str,
    col_id: &str,
    target_type: ColumnType,
) -> GridResult<CastPreviewResponse> {
    let work_conn = {
        let mut inner = ws
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        WorkspaceManager::flush_sheet_inner(&mut inner, sheet_id)?;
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
        inner.conn.try_clone()?
    };
    cast_column_preview_on_conn(&work_conn, sheet_id, col_id, target_type)
}

/// 无主锁校验与类型转换：短锁 flush + 独立连接预检并构建暂存表 + 乐观修订号校验防 TOCTOU + 事务原子切换
pub fn cast_column_apply(
    ws: &WorkspaceManager,
    sheet_id: &str,
    col_id: &str,
    target_type: ColumnType,
    nullify_invalid: bool,
) -> GridResult<SheetMeta> {
    // 1. 短锁刷盘、校验列、记录乐观修订号并克隆独立连接
    let (meta_snapshot, src_rev, work_conn) = {
        let mut inner = ws
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        WorkspaceManager::flush_sheet_inner(&mut inner, sheet_id)?;
        let meta = inner
            .sheets
            .iter()
            .find(|s| s.sheet_id == sheet_id)
            .cloned()
            .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;
        if !meta.columns.iter().any(|c| c.col_id == col_id) {
            return Err(GridError::ColumnNotFound(col_id.to_string()));
        }
        let src_rev = inner.sheet_revision(sheet_id);
        let conn = inner.conn.try_clone()?;
        (meta, src_rev, conn)
    };

    // 2. 无主锁状态下执行脏值校验与整列类型转换至暂存表
    if !nullify_invalid {
        let preview = cast_column_preview_on_conn(&work_conn, sheet_id, col_id, target_type)?;
        if preview.invalid_count > 0 {
            return Err(GridError::TypeValidation(format!(
                "发现 {} 行无法转换为 {}（例如: {}），请勾选「无法转换的值置空」或先清洗数据",
                preview.invalid_count,
                target_type.to_duckdb_sql(),
                preview.invalid_samples.join(", ")
            )));
        }
    }

    let phys = WorkspaceManager::phys_table_name(sheet_id);
    let col_ident = quote_ident(col_id);
    let parse_expr = build_try_parse_expr(&col_ident, target_type);
    let cast_expr = if target_type == ColumnType::Varchar {
        format!("CAST({} AS VARCHAR)", col_ident)
    } else if nullify_invalid {
        format!(
            "CAST((CASE WHEN {c} IS NULL OR trim(CAST({c} AS VARCHAR)) = '' THEN NULL ELSE ({parse}) END) AS {ty})",
            c = col_ident,
            parse = parse_expr,
            ty = target_type.to_duckdb_sql()
        )
    } else {
        format!(
            "CAST((CASE WHEN {c} IS NULL OR trim(CAST({c} AS VARCHAR)) = '' THEN NULL ELSE COALESCE(({parse}), CAST(trim(CAST({c} AS VARCHAR)) AS {ty})) END) AS {ty})",
            c = col_ident,
            parse = parse_expr,
            ty = target_type.to_duckdb_sql()
        )
    };

    let mut select_cols = Vec::with_capacity(meta_snapshot.columns.len() + 1);
    select_cols.push("__rid".to_string());
    for c in &meta_snapshot.columns {
        let cid = quote_ident(&c.col_id);
        if c.col_id == col_id {
            select_cols.push(format!("{} AS {}", cast_expr, cid));
        } else {
            select_cols.push(cid);
        }
    }

    let stage_tbl = format!(
        "__g21_caststage_{}",
        &Uuid::new_v4().simple().to_string()[..10]
    );
    let mut stage_guard = TempTableGuard::new(&work_conn, stage_tbl);
    work_conn.execute_batch(&format!(
        "CREATE TABLE {stage} AS SELECT {cols} FROM {phys};",
        stage = quote_ident(stage_guard.name()),
        cols = select_cols.join(", "),
        phys = quote_ident(&phys)
    ))?;

    // 3. 短锁校验乐观修订号并事务原子切换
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

    let view = WorkspaceManager::view_table_name(sheet_id);
    let alias = candidate.alias.clone();

    let tx_res: GridResult<()> = (|| {
        inner.conn.execute_batch("BEGIN TRANSACTION;")?;
        inner.conn.execute_batch(&format!(
            "DROP VIEW IF EXISTS {alias};
             DROP TABLE IF EXISTS {view};
             DROP TABLE {phys};
             ALTER TABLE {stage} RENAME TO {phys};",
            alias = quote_ident(&alias),
            view = quote_ident(&view),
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

    Ok(candidate)
}
