use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::domain::core::error::{GridError, GridResult};
use crate::domain::core::types::{quote_ident, quote_str, ColumnMeta, ColumnType, SheetMeta};
use crate::domain::core::workspace::{TempTableGuard, WorkspaceManager};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinKeyPair {
    pub left_col_id: String,
    pub right_col_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinBringCol {
    pub right_col_id: String,
    pub output_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinRequest {
    pub left_sheet_id: String,
    pub right_sheet_id: String,
    pub keys: Vec<JoinKeyPair>,
    pub bring_cols: Vec<JoinBringCol>,
    /// "vlookup" | "left" | "inner" | "right" | "full"
    pub mode: String,
    pub cast_keys_as_text: bool,
    /// "new_sheet" | "append_left"
    pub output_mode: String,
    pub output_sheet_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinResult {
    pub sheet: SheetMeta,
    pub total_rows: u64,
    pub matched_rows: u64,
    pub unmatched_rows: u64,
    pub elapsed_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DedupPreviewResult {
    pub total_rows: u64,
    pub duplicate_rows: u64,
    pub remaining_rows: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DedupRequest {
    pub sheet_id: String,
    pub key_col_ids: Vec<String>,
    /// "first" (__rid ASC) | "last" (__rid DESC)
    pub keep_strategy: String,
    /// "new_sheet" | "replace_current"
    pub output_mode: String,
    pub export_duplicates_sheet: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DedupResult {
    pub sheet: SheetMeta,
    pub duplicates_sheet: Option<SheetMeta>,
    pub original_rows: u64,
    pub removed_rows: u64,
    pub remaining_rows: u64,
    pub elapsed_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeRequest {
    pub sheet_ids: Vec<String>,
    /// 输出字段名（按用户选择顺序，必须全部属于选中表的列名交集）
    pub output_columns: Vec<String>,
    pub include_source_column: bool,
    pub output_sheet_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeResult {
    pub sheet: SheetMeta,
    pub total_rows: u64,
    pub source_sheets_count: usize,
    pub elapsed_ms: f64,
}

/// 功能 1：多表关联（VLOOKUP 严格去重防膨胀 + 标准 SQL JOIN；独立连接无主锁计算 + 事务原子切换）
pub fn run_vlookup_join(ws: &WorkspaceManager, req: JoinRequest) -> GridResult<JoinResult> {
    let t0 = std::time::Instant::now();
    if req.keys.is_empty() {
        return Err(GridError::InvalidArgument("请至少选择一对关联键".into()));
    }
    if req.bring_cols.is_empty() {
        return Err(GridError::InvalidArgument(
            "请至少选择一列从右表带回".into(),
        ));
    }
    // 严格收紧：标准 LEFT JOIN 在右表键重复时会膨胀主表行数，因此 append_left 仅允许 vlookup 严格模式
    if req.output_mode == "append_left" && req.mode != "vlookup" {
        return Err(GridError::InvalidArgument(
            "「追加列到当前表」仅支持 VLOOKUP 严格去重模式（标准 LEFT/INNER/RIGHT/FULL JOIN 可能改变主表行数，请输出为新 Sheet）".into(),
        ));
    }

    // 1. 短锁内刷盘、校验元数据、记录乐观修订号并克隆独立连接
    let (left_meta, right_meta, left_rev, work_conn) = {
        let mut inner = ws
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;

        WorkspaceManager::flush_sheet_inner(&mut inner, &req.left_sheet_id)?;
        if req.right_sheet_id != req.left_sheet_id {
            WorkspaceManager::flush_sheet_inner(&mut inner, &req.right_sheet_id)?;
        }

        let left_meta = inner
            .sheets
            .iter()
            .find(|s| s.sheet_id == req.left_sheet_id)
            .cloned()
            .ok_or_else(|| GridError::SheetNotFound(req.left_sheet_id.clone()))?;
        let right_meta = inner
            .sheets
            .iter()
            .find(|s| s.sheet_id == req.right_sheet_id)
            .cloned()
            .ok_or_else(|| GridError::SheetNotFound(req.right_sheet_id.clone()))?;

        WorkspaceManager::ensure_no_active_view(&left_meta, "多表关联 (VLOOKUP/JOIN)")?;
        let left_rev = inner.sheet_revision(&req.left_sheet_id);
        let conn = inner.conn.try_clone()?;
        (left_meta, right_meta, left_rev, conn)
    };

    for k in &req.keys {
        if !left_meta.columns.iter().any(|c| c.col_id == k.left_col_id) {
            return Err(GridError::ColumnNotFound(k.left_col_id.clone()));
        }
        if !right_meta
            .columns
            .iter()
            .any(|c| c.col_id == k.right_col_id)
        {
            return Err(GridError::ColumnNotFound(k.right_col_id.clone()));
        }
    }

    let left_phys = WorkspaceManager::phys_table_name(&left_meta.sheet_id);
    let right_phys = WorkspaceManager::phys_table_name(&right_meta.sheet_id);

    let right_source_cte = if req.mode == "vlookup" {
        let part_exprs: Vec<String> = req
            .keys
            .iter()
            .map(|k| {
                if req.cast_keys_as_text {
                    format!("CAST({} AS VARCHAR)", quote_ident(&k.right_col_id))
                } else {
                    quote_ident(&k.right_col_id)
                }
            })
            .collect();
        format!(
            "WITH __g21_r AS (
               SELECT *, 1 AS __g21_matched_flag
               FROM {rphys}
               QUALIFY row_number() OVER (PARTITION BY {part} ORDER BY __rid ASC) = 1
             )",
            rphys = quote_ident(&right_phys),
            part = part_exprs.join(", ")
        )
    } else {
        format!(
            "WITH __g21_r AS (SELECT *, 1 AS __g21_matched_flag FROM {rphys})",
            rphys = quote_ident(&right_phys)
        )
    };

    let join_kw = match req.mode.as_str() {
        "vlookup" | "left" => "LEFT JOIN",
        "inner" => "INNER JOIN",
        "right" => "RIGHT JOIN",
        "full" => "FULL OUTER JOIN",
        other => {
            return Err(GridError::InvalidArgument(format!(
                "不支持的关联模式: {}",
                other
            )));
        }
    };

    let on_clause = req
        .keys
        .iter()
        .map(|k| {
            let l_expr = if req.cast_keys_as_text {
                format!("CAST(l.{} AS VARCHAR)", quote_ident(&k.left_col_id))
            } else {
                format!("l.{}", quote_ident(&k.left_col_id))
            };
            let r_expr = if req.cast_keys_as_text {
                format!("CAST(r.{} AS VARCHAR)", quote_ident(&k.right_col_id))
            } else {
                format!("r.{}", quote_ident(&k.right_col_id))
            };
            format!("{} = {}", l_expr, r_expr)
        })
        .collect::<Vec<_>>()
        .join(" AND ");

    let mut new_columns: Vec<ColumnMeta> =
        Vec::with_capacity(left_meta.columns.len() + req.bring_cols.len());
    let mut select_exprs: Vec<String> = Vec::new();
    let mut used_names: std::collections::HashSet<String> = std::collections::HashSet::new();

    for (idx, lc) in left_meta.columns.iter().enumerate() {
        let new_cid = format!("c{}", idx);
        select_exprs.push(format!(
            "l.{} AS {}",
            quote_ident(&lc.col_id),
            quote_ident(&new_cid)
        ));
        used_names.insert(lc.name.clone());
        new_columns.push(ColumnMeta {
            col_id: new_cid,
            name: lc.name.clone(),
            data_type: lc.data_type,
            width: lc.width,
        });
    }

    for bc in &req.bring_cols {
        let rcol = right_meta
            .columns
            .iter()
            .find(|c| c.col_id == bc.right_col_id)
            .ok_or_else(|| GridError::ColumnNotFound(bc.right_col_id.clone()))?;
        let new_cid = format!("c{}", new_columns.len());
        let base_name = if bc.output_name.trim().is_empty() {
            rcol.name.clone()
        } else {
            bc.output_name.trim().to_string()
        };
        let mut final_name = base_name.clone();
        let mut sfx = 2usize;
        while used_names.contains(&final_name) {
            final_name = format!("{}_{}", base_name, sfx);
            sfx += 1;
        }
        used_names.insert(final_name.clone());

        select_exprs.push(format!(
            "r.{} AS {}",
            quote_ident(&rcol.col_id),
            quote_ident(&new_cid)
        ));
        new_columns.push(ColumnMeta {
            col_id: new_cid,
            name: final_name,
            data_type: rcol.data_type,
            width: rcol.width,
        });
    }

    // 2. 在无主锁状态下执行百万行 JOIN 至唯一 UUID 暂存表，并用 RAII 守卫确保失败必清理
    let target_sheet_id = if req.output_mode == "append_left" {
        left_meta.sheet_id.clone()
    } else {
        WorkspaceManager::next_sheet_id()
    };
    let target_phys = WorkspaceManager::phys_table_name(&target_sheet_id);
    let stage_table = format!(
        "__g21_jstage_{}",
        &Uuid::new_v4().simple().to_string()[..10]
    );
    let mut stage_guard = TempTableGuard::new(&work_conn, stage_table.clone());

    let build_sql = format!(
        "CREATE TABLE {stage} AS
         {cte}
         SELECT
           (row_number() OVER (ORDER BY l.__rid ASC NULLS LAST, r.__rid ASC NULLS LAST) - 1)::BIGINT AS __rid,
           {cols},
           COALESCE(r.__g21_matched_flag, 0) AS __g21_mf
         FROM {lphys} l
         {join_kw} __g21_r r ON {on_clause};",
        stage = quote_ident(stage_guard.name()),
        cte = right_source_cte,
        cols = select_exprs.join(", "),
        lphys = quote_ident(&left_phys),
        join_kw = join_kw,
        on_clause = on_clause
    );
    work_conn.execute_batch(&build_sql)?;

    let (total_rows, matched_rows): (u64, u64) = work_conn.query_row(
        &format!(
            "SELECT COUNT(*)::UBIGINT, COALESCE(SUM(__g21_mf), 0)::UBIGINT FROM {}",
            quote_ident(stage_guard.name())
        ),
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let unmatched_rows = total_rows.saturating_sub(matched_rows);

    // 直接丢弃辅助标记列，避免重复拷贝整张百万行表
    work_conn.execute_batch(&format!(
        "ALTER TABLE {} DROP COLUMN __g21_mf;",
        quote_ident(stage_guard.name())
    ))?;

    // 3. 短锁内事务原子切换/注册
    let mut inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;

    let result_meta = if req.output_mode == "append_left" {
        inner.verify_revision(&left_meta.sheet_id, left_rev)?;
        let idx = inner
            .sheets
            .iter()
            .position(|s| s.sheet_id == left_meta.sheet_id)
            .ok_or_else(|| GridError::SheetNotFound(left_meta.sheet_id.clone()))?;
        let current_alias = inner.sheets[idx].alias.clone();
        let view_tbl = WorkspaceManager::view_table_name(&left_meta.sheet_id);

        let mut candidate = inner.sheets[idx].clone();
        candidate.columns = new_columns.clone();
        candidate.total_rows = total_rows;
        candidate.visible_rows = total_rows;
        candidate.is_dirty = true;
        candidate.has_active_view = false;
        candidate.sort_specs.clear();
        candidate.filter_specs.clear();
        candidate.can_undo = false;
        candidate.can_redo = false;

        let tx_res: GridResult<()> = (|| {
            inner.conn.execute_batch("BEGIN TRANSACTION;")?;
            inner.conn.execute_batch(&format!(
                "DROP VIEW IF EXISTS {alias};
                 DROP TABLE IF EXISTS {view};
                 DROP TABLE {phys};
                 ALTER TABLE {stage} RENAME TO {phys};",
                alias = quote_ident(&current_alias),
                view = quote_ident(&view_tbl),
                phys = quote_ident(&target_phys),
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
        if let Some(d) = inner.deltas.get_mut(&left_meta.sheet_id) {
            d.pending.clear();
            d.clear_history();
        }
        inner.bump_revision(&left_meta.sheet_id);
        WorkspaceManager::sync_undo_flags(&mut inner, &left_meta.sheet_id);
        candidate
    } else {
        let desired = req
            .output_sheet_name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("{}_join", left_meta.alias));
        let alias = WorkspaceManager::ensure_unique_alias(&inner.sheets, &desired);
        let meta = SheetMeta {
            sheet_id: target_sheet_id.clone(),
            alias,
            columns: new_columns,
            total_rows,
            visible_rows: total_rows,
            is_dirty: true,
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
                "ALTER TABLE {stage} RENAME TO {phys};",
                stage = quote_ident(stage_guard.name()),
                phys = quote_ident(&target_phys)
            ))?;
            WorkspaceManager::sync_sheet_view(&inner.conn, &meta)?;
            inner.conn.execute_batch("COMMIT;")?;
            Ok(())
        })();
        if let Err(err) = tx_res {
            let _ = inner.conn.execute_batch("ROLLBACK;");
            return Err(err);
        }

        stage_guard.disarm();
        inner.sheets.push(meta.clone());
        inner.deltas.entry(target_sheet_id).or_default();
        meta
    };

    Ok(JoinResult {
        sheet: result_meta,
        total_rows,
        matched_rows,
        unmatched_rows,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    })
}

/// 功能 2：去重预检（短锁后克隆独立连接计算，不阻塞主线程）
pub fn preview_dedup(
    ws: &WorkspaceManager,
    sheet_id: &str,
    key_col_ids: &[String],
) -> GridResult<DedupPreviewResult> {
    if key_col_ids.is_empty() {
        return Err(GridError::InvalidArgument(
            "请至少勾选一列作为去重判定键".into(),
        ));
    }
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
        WorkspaceManager::ensure_no_active_view(&meta, "批量去重")?;
        let conn = inner.conn.try_clone()?;
        (meta, conn)
    };

    for cid in key_col_ids {
        if !meta.columns.iter().any(|c| c.col_id == *cid) {
            return Err(GridError::ColumnNotFound(cid.clone()));
        }
    }

    let phys = WorkspaceManager::phys_table_name(sheet_id);
    let keys_sql = key_col_ids
        .iter()
        .map(|c| quote_ident(c))
        .collect::<Vec<_>>()
        .join(", ");

    let remaining: u64 = work_conn.query_row(
        &format!(
            "SELECT COUNT(*)::UBIGINT FROM (SELECT 1 FROM {phys} GROUP BY {keys})",
            phys = quote_ident(&phys),
            keys = keys_sql
        ),
        [],
        |r| r.get(0),
    )?;
    let total = meta.total_rows;
    let duplicate = total.saturating_sub(remaining);

    Ok(DedupPreviewResult {
        total_rows: total,
        duplicate_rows: duplicate,
        remaining_rows: remaining,
    })
}

/// 功能 2：执行百万行批量去重（独立连接无锁执行 + RAII 临时表守卫 + 事务内原子切换）
pub fn run_dedup(ws: &WorkspaceManager, req: DedupRequest) -> GridResult<DedupResult> {
    let t0 = std::time::Instant::now();
    if req.key_col_ids.is_empty() {
        return Err(GridError::InvalidArgument(
            "请至少勾选一列作为去重判定键".into(),
        ));
    }

    // 1. 短锁内 flush + 校验 + 记录乐观修订号 + 克隆独立连接
    let (src, src_rev, work_conn) = {
        let mut inner = ws
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        WorkspaceManager::flush_sheet_inner(&mut inner, &req.sheet_id)?;

        let src = inner
            .sheets
            .iter()
            .find(|s| s.sheet_id == req.sheet_id)
            .cloned()
            .ok_or_else(|| GridError::SheetNotFound(req.sheet_id.clone()))?;
        WorkspaceManager::ensure_no_active_view(&src, "批量去重")?;
        let src_rev = inner.sheet_revision(&req.sheet_id);
        let conn = inner.conn.try_clone()?;
        (src, src_rev, conn)
    };

    for cid in &req.key_col_ids {
        if !src.columns.iter().any(|c| c.col_id == *cid) {
            return Err(GridError::ColumnNotFound(cid.clone()));
        }
    }

    let order_dir = if req.keep_strategy.eq_ignore_ascii_case("last") {
        "DESC"
    } else {
        "ASC"
    };
    let part_keys = req
        .key_col_ids
        .iter()
        .map(|c| quote_ident(c))
        .collect::<Vec<_>>()
        .join(", ");
    let col_select = if src.columns.is_empty() {
        String::new()
    } else {
        format!(
            ", {}",
            src.columns
                .iter()
                .map(|c| quote_ident(&c.col_id))
                .collect::<Vec<_>>()
                .join(", ")
        )
    };

    let src_phys = WorkspaceManager::phys_table_name(&src.sheet_id);
    let uid = Uuid::new_v4().simple().to_string();
    let ranked_tmp = format!("__g21_dedup_rank_{}", &uid[..10]);
    let kept_stage = format!("__g21_dedup_kept_{}", &uid[..10]);

    let ranked_guard = TempTableGuard::new(&work_conn, ranked_tmp);
    let mut kept_guard = TempTableGuard::new(&work_conn, kept_stage);

    // 2. 无主锁状态下计算去重保留集与可选重复集
    work_conn.execute_batch(&format!(
        "CREATE TEMP TABLE {ranked} AS
         SELECT __rid{cols},
                row_number() OVER (PARTITION BY {part} ORDER BY __rid {dir}) AS __rn
         FROM {phys};",
        ranked = quote_ident(ranked_guard.name()),
        cols = col_select,
        part = part_keys,
        dir = order_dir,
        phys = quote_ident(&src_phys)
    ))?;

    work_conn.execute_batch(&format!(
        "CREATE TABLE {kept} AS
         SELECT (row_number() OVER (ORDER BY __rid ASC) - 1)::BIGINT AS __rid{cols}
         FROM {ranked}
         WHERE __rn = 1;",
        kept = quote_ident(kept_guard.name()),
        cols = col_select,
        ranked = quote_ident(ranked_guard.name())
    ))?;

    let remaining_rows: u64 = work_conn.query_row(
        &format!(
            "SELECT COUNT(*)::UBIGINT FROM {}",
            quote_ident(kept_guard.name())
        ),
        [],
        |r| r.get(0),
    )?;

    let mut dup_prepared: Option<(String, TempTableGuard<'_>, u64)> = None;
    if req.export_duplicates_sheet {
        let dup_id = WorkspaceManager::next_sheet_id();
        let dup_phys = WorkspaceManager::phys_table_name(&dup_id);
        let dup_guard = TempTableGuard::new(&work_conn, dup_phys);
        work_conn.execute_batch(&format!(
            "CREATE TABLE {dup_phys} AS
             SELECT (row_number() OVER (ORDER BY __rid ASC) - 1)::BIGINT AS __rid{cols}
             FROM {ranked}
             WHERE __rn > 1;",
            dup_phys = quote_ident(dup_guard.name()),
            cols = col_select,
            ranked = quote_ident(ranked_guard.name())
        ))?;
        let dup_rows: u64 = work_conn.query_row(
            &format!(
                "SELECT COUNT(*)::UBIGINT FROM {}",
                quote_ident(dup_guard.name())
            ),
            [],
            |r| r.get(0),
        )?;
        dup_prepared = Some((dup_id, dup_guard, dup_rows));
    }

    // 尽早释放 ranked 临时表
    drop(ranked_guard);

    // 3. 短锁内事务原子提交（替换原表与注册重复表一起成功或一起回滚）
    let mut inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;

    let (result_meta, duplicates_sheet) = if req.output_mode == "replace_current" {
        inner.verify_revision(&src.sheet_id, src_rev)?;
        let idx = inner
            .sheets
            .iter()
            .position(|s| s.sheet_id == src.sheet_id)
            .ok_or_else(|| GridError::SheetNotFound(src.sheet_id.clone()))?;
        let current_alias = inner.sheets[idx].alias.clone();
        let view_tbl = WorkspaceManager::view_table_name(&src.sheet_id);

        let mut updated_meta = inner.sheets[idx].clone();
        updated_meta.total_rows = remaining_rows;
        updated_meta.visible_rows = remaining_rows;
        updated_meta.is_dirty = true;
        updated_meta.has_active_view = false;
        updated_meta.sort_specs.clear();
        updated_meta.filter_specs.clear();
        updated_meta.can_undo = false;
        updated_meta.can_redo = false;

        let dup_meta = dup_prepared.as_ref().map(|(dup_id, _, dup_rows)| {
            let alias = WorkspaceManager::ensure_unique_alias(
                &inner.sheets,
                &format!("{}_Duplicates", current_alias),
            );
            SheetMeta {
                sheet_id: dup_id.clone(),
                alias,
                columns: src.columns.clone(),
                total_rows: *dup_rows,
                visible_rows: *dup_rows,
                is_dirty: true,
                has_active_view: false,
                sort_specs: Vec::new(),
                filter_specs: Vec::new(),
                import_spec: None,
                can_undo: false,
                can_redo: false,
                import_warnings: Vec::new(),
            }
        });

        let tx_res: GridResult<()> = (|| {
            inner.conn.execute_batch("BEGIN TRANSACTION;")?;
            inner.conn.execute_batch(&format!(
                "DROP VIEW IF EXISTS {alias};
                 DROP TABLE IF EXISTS {view};
                 DROP TABLE {phys};
                 ALTER TABLE {kept} RENAME TO {phys};",
                alias = quote_ident(&current_alias),
                view = quote_ident(&view_tbl),
                phys = quote_ident(&src_phys),
                kept = quote_ident(kept_guard.name())
            ))?;
            WorkspaceManager::sync_sheet_view(&inner.conn, &updated_meta)?;
            if let Some(ref dm) = dup_meta {
                WorkspaceManager::sync_sheet_view(&inner.conn, dm)?;
            }
            inner.conn.execute_batch("COMMIT;")?;
            Ok(())
        })();
        if let Err(err) = tx_res {
            let _ = inner.conn.execute_batch("ROLLBACK;");
            return Err(err);
        }

        kept_guard.disarm();
        if let Some((dup_id, mut dup_guard, _)) = dup_prepared {
            dup_guard.disarm();
            if let Some(ref dm) = dup_meta {
                inner.sheets.push(dm.clone());
                inner.deltas.entry(dup_id).or_default();
            }
        }
        inner.sheets[idx] = updated_meta.clone();
        if let Some(d) = inner.deltas.get_mut(&src.sheet_id) {
            d.pending.clear();
            d.clear_history();
        }
        inner.bump_revision(&src.sheet_id);
        WorkspaceManager::sync_undo_flags(&mut inner, &src.sheet_id);
        (updated_meta, dup_meta)
    } else {
        let new_id = WorkspaceManager::next_sheet_id();
        let new_phys = WorkspaceManager::phys_table_name(&new_id);
        let dedup_alias =
            WorkspaceManager::ensure_unique_alias(&inner.sheets, &format!("{}_dedup", src.alias));
        let new_meta = SheetMeta {
            sheet_id: new_id.clone(),
            alias: dedup_alias,
            columns: src.columns.clone(),
            total_rows: remaining_rows,
            visible_rows: remaining_rows,
            is_dirty: true,
            has_active_view: false,
            sort_specs: Vec::new(),
            filter_specs: Vec::new(),
            import_spec: None,
            can_undo: false,
            can_redo: false,
            import_warnings: Vec::new(),
        };

        let mut tmp_sheets = inner.sheets.clone();
        tmp_sheets.push(new_meta.clone());
        let dup_meta = dup_prepared.as_ref().map(|(dup_id, _, dup_rows)| {
            let alias = WorkspaceManager::ensure_unique_alias(
                &tmp_sheets,
                &format!("{}_Duplicates", src.alias),
            );
            SheetMeta {
                sheet_id: dup_id.clone(),
                alias,
                columns: src.columns.clone(),
                total_rows: *dup_rows,
                visible_rows: *dup_rows,
                is_dirty: true,
                has_active_view: false,
                sort_specs: Vec::new(),
                filter_specs: Vec::new(),
                import_spec: None,
                can_undo: false,
                can_redo: false,
                import_warnings: Vec::new(),
            }
        });

        let tx_res: GridResult<()> = (|| {
            inner.conn.execute_batch("BEGIN TRANSACTION;")?;
            inner.conn.execute_batch(&format!(
                "ALTER TABLE {kept} RENAME TO {new_phys};",
                kept = quote_ident(kept_guard.name()),
                new_phys = quote_ident(&new_phys)
            ))?;
            WorkspaceManager::sync_sheet_view(&inner.conn, &new_meta)?;
            if let Some(ref dm) = dup_meta {
                WorkspaceManager::sync_sheet_view(&inner.conn, dm)?;
            }
            inner.conn.execute_batch("COMMIT;")?;
            Ok(())
        })();
        if let Err(err) = tx_res {
            let _ = inner.conn.execute_batch("ROLLBACK;");
            return Err(err);
        }

        kept_guard.disarm();
        inner.sheets.push(new_meta.clone());
        inner.deltas.entry(new_id).or_default();
        if let Some((dup_id, mut dup_guard, _)) = dup_prepared {
            dup_guard.disarm();
            if let Some(ref dm) = dup_meta {
                inner.sheets.push(dm.clone());
                inner.deltas.entry(dup_id).or_default();
            }
        }
        (new_meta, dup_meta)
    };

    let removed_rows = src.total_rows.saturating_sub(remaining_rows);

    Ok(DedupResult {
        sheet: result_meta,
        duplicates_sheet,
        original_rows: src.total_rows,
        removed_rows,
        remaining_rows,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    })
}

/// 功能 3：多表纵向合并（UNION ALL，按列名交集对齐，同名列类型冲突统一转为 VARCHAR，独立连接无主锁执行）
pub fn run_merge_sheets(ws: &WorkspaceManager, req: MergeRequest) -> GridResult<MergeResult> {
    let t0 = std::time::Instant::now();
    if req.sheet_ids.len() < 2 {
        return Err(GridError::InvalidArgument(
            "请至少选择 2 张表进行合并".into(),
        ));
    }
    if req.output_columns.is_empty() {
        return Err(GridError::InvalidArgument("请至少勾选 1 个输出字段".into()));
    }

    let mut seen_cols = HashSet::new();
    for col_name in &req.output_columns {
        if !seen_cols.insert(col_name.as_str()) {
            return Err(GridError::InvalidArgument(format!(
                "输出字段存在重复列名: {}",
                col_name
            )));
        }
    }

    // 1. 短锁内刷盘所有参与合并的表、校验元数据并克隆独立连接
    let (source_metas, work_conn) = {
        let mut inner = ws
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;

        let mut flushed = HashSet::new();
        for sid in &req.sheet_ids {
            if flushed.insert(sid.as_str()) {
                WorkspaceManager::flush_sheet_inner(&mut inner, sid)?;
            }
        }

        let mut metas = Vec::with_capacity(req.sheet_ids.len());
        for sid in &req.sheet_ids {
            let meta = inner
                .sheets
                .iter()
                .find(|s| &s.sheet_id == sid)
                .cloned()
                .ok_or_else(|| GridError::SheetNotFound(sid.clone()))?;
            metas.push(meta);
        }
        let conn = inner.conn.try_clone()?;
        (metas, conn)
    };

    // 2. 严格校验交集列并推导统一目标类型（完全一致保留原类型，存在差异统一 VARCHAR）
    let mut out_columns: Vec<ColumnMeta> =
        Vec::with_capacity(req.output_columns.len() + usize::from(req.include_source_column));
    let mut per_sheet_col_ids: Vec<Vec<String>> =
        vec![Vec::with_capacity(req.output_columns.len()); source_metas.len()];

    for (out_idx, col_name) in req.output_columns.iter().enumerate() {
        let mut resolved_type: Option<ColumnType> = None;
        for (s_idx, meta) in source_metas.iter().enumerate() {
            let col = meta
                .columns
                .iter()
                .find(|c| &c.name == col_name)
                .ok_or_else(|| {
                    GridError::InvalidArgument(format!(
                        "表「{}」不存在交集列「{}」",
                        meta.alias, col_name
                    ))
                })?;
            per_sheet_col_ids[s_idx].push(col.col_id.clone());
            resolved_type = match resolved_type {
                None => Some(col.data_type),
                Some(prev) if prev == col.data_type => Some(prev),
                Some(_) => Some(ColumnType::Varchar),
            };
        }

        out_columns.push(ColumnMeta {
            col_id: format!("c{}", out_idx),
            name: col_name.clone(),
            data_type: resolved_type.unwrap_or(ColumnType::Varchar),
            width: 140.0,
        });
    }

    let source_col_id = if req.include_source_column {
        let cid = format!("c{}", out_columns.len());
        let mut src_name = "_source".to_string();
        let mut suffix = 2usize;
        while out_columns.iter().any(|c| c.name == src_name) {
            src_name = format!("_source_{}", suffix);
            suffix += 1;
        }
        out_columns.push(ColumnMeta {
            col_id: cid.clone(),
            name: src_name,
            data_type: ColumnType::Varchar,
            width: 150.0,
        });
        Some(cid)
    } else {
        None
    };

    // 3. 在独立克隆连接上按用户选定表顺序与原行序保序执行 UNION ALL
    let _ = work_conn.execute_batch("SET preserve_insertion_order=true;");
    let new_id = WorkspaceManager::next_sheet_id();
    let new_phys = WorkspaceManager::phys_table_name(&new_id);
    let mut phys_guard = TempTableGuard::new(&work_conn, new_phys.clone());

    let mut branches = Vec::with_capacity(source_metas.len());
    for (s_idx, meta) in source_metas.iter().enumerate() {
        let phys = WorkspaceManager::phys_table_name(&meta.sheet_id);
        let mut select_items = Vec::with_capacity(out_columns.len() + 2);
        select_items.push(format!("{}::BIGINT AS __g21_src_ord", s_idx));
        select_items.push("__rid AS __g21_src_rid".to_string());

        for (out_idx, src_col_id) in per_sheet_col_ids[s_idx].iter().enumerate() {
            let target_col = &out_columns[out_idx];
            select_items.push(format!(
                "CAST({src} AS {ty}) AS {out}",
                src = quote_ident(src_col_id),
                ty = target_col.data_type.to_duckdb_sql(),
                out = quote_ident(&target_col.col_id)
            ));
        }

        if let Some(ref scid) = source_col_id {
            select_items.push(format!(
                "{}::VARCHAR AS {}",
                quote_str(&meta.alias),
                quote_ident(scid)
            ));
        }

        branches.push(format!(
            "SELECT {} FROM {}",
            select_items.join(", "),
            quote_ident(&phys)
        ));
    }

    let out_col_idents = out_columns
        .iter()
        .map(|c| quote_ident(&c.col_id))
        .collect::<Vec<_>>()
        .join(", ");

    let create_sql = format!(
        "CREATE TABLE {new_phys} AS
         SELECT (row_number() OVER (ORDER BY __g21_src_ord ASC, __g21_src_rid ASC) - 1)::BIGINT AS __rid,
                {cols}
         FROM (
           {union_sql}
         ) __g21_merged;",
        new_phys = quote_ident(phys_guard.name()),
        cols = out_col_idents,
        union_sql = branches.join("\n UNION ALL \n")
    );
    work_conn.execute_batch(&create_sql)?;

    let total_rows: u64 = work_conn.query_row(
        &format!(
            "SELECT COUNT(*)::UBIGINT FROM {}",
            quote_ident(phys_guard.name())
        ),
        [],
        |r| r.get(0),
    )?;

    // 4. 短锁注册新表并提交视图
    let mut inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;

    let desired_name = req
        .output_sheet_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("{}_merged", source_metas[0].alias));
    let alias = WorkspaceManager::ensure_unique_alias(&inner.sheets, &desired_name);

    let meta = SheetMeta {
        sheet_id: new_id.clone(),
        alias,
        columns: out_columns,
        total_rows,
        visible_rows: total_rows,
        is_dirty: true,
        has_active_view: false,
        sort_specs: Vec::new(),
        filter_specs: Vec::new(),
        import_spec: None,
        can_undo: false,
        can_redo: false,
        import_warnings: Vec::new(),
    };
    WorkspaceManager::sync_sheet_view(&inner.conn, &meta)?;
    phys_guard.disarm();
    inner.sheets.push(meta.clone());
    inner.deltas.entry(new_id).or_default();

    Ok(MergeResult {
        sheet: meta,
        total_rows,
        source_sheets_count: source_metas.len(),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    })
}
