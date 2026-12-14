use std::collections::HashMap;

use uuid::Uuid;

use crate::domain::core::error::{GridError, GridResult};
use crate::domain::core::types::{quote_ident, quote_str, ColumnMeta, ColumnType};
use crate::domain::core::workspace::{TempTableGuard, WorkspaceManager};

use super::{FindMatch, ReplaceResult};

fn escape_duckdb_regex_replacement(raw: &str) -> String {
    // DuckDB regexp_replace 使用反斜杠进行反向引用 (\0, \1 等)，必须将字面反斜杠转义为 \\
    raw.replace('\\', "\\\\")
}

/// 按行优先、从左到右精确查找匹配单元格（彻底修复按列截断导致第 2 列顶部命中被遗漏的 Bug）
pub fn find_matches(
    ws: &WorkspaceManager,
    sheet_id: &str,
    query: &str,
    col_id: Option<&str>,
    case_sensitive: bool,
    limit: usize,
) -> GridResult<Vec<FindMatch>> {
    if query.is_empty() {
        return Ok(Vec::new());
    }
    // 短锁内 flush、拷贝元数据并克隆独立连接，百万行全表查找绝不阻塞全局主锁
    let (meta, work_conn) = {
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
        let conn = inner.conn.try_clone()?;
        (meta, conn)
    };

    let target_cols: Vec<(usize, &ColumnMeta)> = meta
        .columns
        .iter()
        .enumerate()
        .filter(|(_, c)| col_id.map(|id| c.col_id == id).unwrap_or(true))
        .collect();

    if target_cols.is_empty() {
        return Ok(Vec::new());
    }

    let phys = WorkspaceManager::phys_table_name(sheet_id);
    let max_hits = limit.clamp(1, 500);
    let q_lit = quote_str(query);

    let col_conds: Vec<String> = target_cols
        .iter()
        .map(|(_, col)| {
            let c = quote_ident(&col.col_id);
            if case_sensitive {
                format!("strpos(coalesce(CAST(p.{c} AS VARCHAR), ''), {q_lit}) > 0")
            } else {
                format!("strpos(lower(coalesce(CAST(p.{c} AS VARCHAR), '')), lower({q_lit})) > 0")
            }
        })
        .collect();

    let col_selects: Vec<String> = target_cols
        .iter()
        .map(|(_, col)| format!("CAST(p.{} AS VARCHAR)", quote_ident(&col.col_id)))
        .collect();

    // 单条行优先 SQL：按行号升序拿到最早命中的前 max_hits 行（每行至少命中 1 格，因此前 max_hits 行必然覆盖前 max_hits 格）
    let where_clause = col_conds.join(" OR ");
    let sql = if meta.has_active_view {
        let view = WorkspaceManager::view_table_name(sheet_id);
        format!(
            "SELECT v.__vrid::UBIGINT, {cols}
             FROM {view} v JOIN {phys} p ON v.orig_rid = p.__rid
             WHERE {cond}
             ORDER BY v.__vrid ASC
             LIMIT {lim}",
            cols = col_selects.join(", "),
            view = quote_ident(&view),
            phys = quote_ident(&phys),
            cond = where_clause,
            lim = max_hits
        )
    } else {
        format!(
            "SELECT p.__rid::UBIGINT, {cols}
             FROM {phys} p
             WHERE {cond}
             ORDER BY p.__rid ASC
             LIMIT {lim}",
            cols = col_selects.join(", "),
            phys = quote_ident(&phys),
            cond = where_clause,
            lim = max_hits
        )
    };

    let needle_lower = if case_sensitive {
        String::new()
    } else {
        query.to_lowercase()
    };

    let mut stmt = work_conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    let mut matches = Vec::with_capacity(max_hits.min(64));

    while let Some(r) = rows.next()? {
        let view_row: u64 = r.get(0)?;
        for (i, (col_idx, col)) in target_cols.iter().enumerate() {
            let val: Option<String> = r.get(i + 1)?;
            let Some(text) = val else { continue };
            let hit = if case_sensitive {
                text.contains(query)
            } else {
                text.to_lowercase().contains(&needle_lower)
            };
            if hit {
                matches.push(FindMatch {
                    view_row,
                    col_index: *col_idx,
                    col_id: col.col_id.clone(),
                    value: text,
                });
                if matches.len() >= max_hits {
                    return Ok(matches);
                }
            }
        }
    }

    Ok(matches)
}

/// 批量查找替换（短锁 Flush + 独立克隆连接无锁计算 + 乐观修订号校验 + 事务原子切换）
pub fn replace_all(
    ws: &WorkspaceManager,
    sheet_id: &str,
    find_text: &str,
    replace_text: &str,
    col_id: Option<&str>,
    case_sensitive: bool,
) -> GridResult<ReplaceResult> {
    if find_text.is_empty() {
        return Err(GridError::InvalidArgument("查找内容不能为空".into()));
    }

    // 1. 短锁内刷盘、校验元数据、记录修订号并克隆独立连接
    let (meta, src_rev, work_conn) = {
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
        WorkspaceManager::ensure_no_active_view(&meta, "批量查找替换")?;
        let src_rev = inner.sheet_revision(sheet_id);
        let conn = inner.conn.try_clone()?;
        (meta, src_rev, conn)
    };

    let target_cols: Vec<&ColumnMeta> = meta
        .columns
        .iter()
        .filter(|c| col_id.map(|id| c.col_id == id).unwrap_or(true))
        .filter(|c| c.data_type == ColumnType::Varchar)
        .collect();

    if target_cols.is_empty() {
        return Err(GridError::TypeValidation(
            "批量文本替换仅作用于文本(VARCHAR)列，请先选择文本列或转换列类型".into(),
        ));
    }

    let phys = WorkspaceManager::phys_table_name(sheet_id);
    let escaped_find = regex::escape(find_text);
    let escaped_replace = escape_duckdb_regex_replacement(replace_text);

    // 2. 无主锁状态下先单次扫描精确统计受影响单元格数，无命中直接短路零写盘
    let mut sum_terms = Vec::with_capacity(target_cols.len());
    let mut col_replace_map: HashMap<&str, (String, String)> =
        HashMap::with_capacity(target_cols.len());

    for col in &target_cols {
        let col_ident = quote_ident(&col.col_id);
        let where_cond = if case_sensitive {
            format!(
                "strpos(coalesce({c}, ''), {q}) > 0",
                c = col_ident,
                q = quote_str(find_text)
            )
        } else {
            format!(
                "strpos(lower(coalesce({c}, '')), lower({q})) > 0",
                c = col_ident,
                q = quote_str(find_text)
            )
        };
        let replace_expr = if case_sensitive {
            format!(
                "replace({c}, {f}, {r})",
                c = col_ident,
                f = quote_str(find_text),
                r = quote_str(replace_text)
            )
        } else {
            format!(
                "regexp_replace({c}, {pat}, {r}, 'gi')",
                c = col_ident,
                pat = quote_str(&escaped_find),
                r = quote_str(&escaped_replace)
            )
        };
        sum_terms.push(format!(
            "COALESCE(SUM(CASE WHEN {} THEN 1 ELSE 0 END), 0)",
            where_cond
        ));
        col_replace_map.insert(col.col_id.as_str(), (where_cond, replace_expr));
    }

    let replaced_count: u64 = work_conn.query_row(
        &format!(
            "SELECT ({})::UBIGINT FROM {}",
            sum_terms.join(" + "),
            quote_ident(&phys)
        ),
        [],
        |r| r.get(0),
    )?;

    if replaced_count == 0 {
        return Ok(ReplaceResult {
            sheet: meta,
            replaced_count: 0,
        });
    }

    let mut select_cols = Vec::with_capacity(meta.columns.len() + 1);
    select_cols.push("__rid".to_string());
    for col in &meta.columns {
        let cid = quote_ident(&col.col_id);
        if let Some((cond, expr)) = col_replace_map.get(col.col_id.as_str()) {
            select_cols.push(format!(
                "CASE WHEN {cond} THEN {expr} ELSE {cid} END AS {cid}",
                cond = cond,
                expr = expr,
                cid = cid
            ));
        } else {
            select_cols.push(cid);
        }
    }

    let stage_tbl = format!(
        "__g21_repstage_{}",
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

    Ok(ReplaceResult {
        sheet: candidate,
        replaced_count,
    })
}
