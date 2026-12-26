use std::collections::{HashMap, HashSet};
use std::time::Instant;

use duckdb::Connection;
use uuid::Uuid;

use crate::domain::core::error::{GridError, GridResult};
use crate::domain::core::types::{
    quote_ident, quote_str, ColumnMeta, ColumnType, FilterKind, FilterSpec, SelectionStats,
    SheetMeta, SortSpec, TopValueItem, ViewportResponse,
};
use crate::domain::core::workspace::{TempTableGuard, WorkspaceManager};

const MAX_VIEWPORT_ROWS: u64 = 2_000;

pub fn get_viewport(
    ws: &WorkspaceManager,
    sheet_id: &str,
    start_row: u64,
    row_count: u64,
    start_col: usize,
    col_count: usize,
) -> GridResult<ViewportResponse> {
    let t0 = Instant::now();
    let inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;

    let meta = inner
        .sheets
        .iter()
        .find(|s| s.sheet_id == sheet_id)
        .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;

    let total_visible = meta.visible_rows;
    let capped_row_count = row_count.min(MAX_VIEWPORT_ROWS);
    if total_visible == 0
        || capped_row_count == 0
        || col_count == 0
        || start_row >= total_visible
        || start_col >= meta.columns.len()
    {
        return Ok(ViewportResponse {
            revision: inner.sheet_revision(sheet_id),
            sheet_id: sheet_id.to_string(),
            start_row,
            start_col,
            total_visible_rows: total_visible,
            row_ids: Vec::new(),
            cells: Vec::new(),
            delta_flags: Vec::new(),
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        });
    }

    let end_col = start_col.saturating_add(col_count).min(meta.columns.len());
    let slice_cols = &meta.columns[start_col..end_col];
    let end_row = start_row
        .saturating_add(capped_row_count - 1)
        .min(total_visible - 1);

    let phys = WorkspaceManager::phys_table_name(sheet_id);
    let col_selects = slice_cols
        .iter()
        .map(|c| format!("CAST(p.{} AS VARCHAR)", quote_ident(&c.col_id)))
        .collect::<Vec<_>>()
        .join(", ");

    let sql = if meta.has_active_view {
        let view = WorkspaceManager::view_table_name(sheet_id);
        format!(
            "SELECT v.orig_rid::UBIGINT, {cols}
             FROM {view} v
             JOIN {phys} p ON v.orig_rid = p.__rid
             WHERE v.__vrid BETWEEN {s} AND {e}
             ORDER BY v.__vrid ASC",
            cols = col_selects,
            view = quote_ident(&view),
            phys = quote_ident(&phys),
            s = start_row,
            e = end_row
        )
    } else {
        format!(
            "SELECT p.__rid::UBIGINT, {cols}
             FROM {phys} p
             WHERE p.__rid BETWEEN {s} AND {e}
             ORDER BY p.__rid ASC",
            cols = col_selects,
            phys = quote_ident(&phys),
            s = start_row,
            e = end_row
        )
    };

    let delta_state = inner.deltas.get(sheet_id);
    let mut stmt = inner.conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;

    let cap = usize::try_from(end_row - start_row + 1).unwrap_or(0);
    let mut row_ids = Vec::with_capacity(cap);
    let mut cells = Vec::with_capacity(cap);
    let mut delta_flags = Vec::with_capacity(cap);

    while let Some(row) = rows.next()? {
        let orig_rid: u64 = row.get(0)?;
        row_ids.push(orig_rid);

        let mut row_cells = Vec::with_capacity(slice_cols.len());
        let mut row_flags = Vec::with_capacity(slice_cols.len());
        for (i, col_meta) in slice_cols.iter().enumerate() {
            if let Some(ov) = delta_state.and_then(|d| d.get_override(orig_rid, &col_meta.col_id)) {
                row_cells.push(ov.clone());
                row_flags.push(true);
            } else {
                let val: Option<String> = row.get(i + 1)?;
                row_cells.push(val);
                row_flags.push(false);
            }
        }
        cells.push(row_cells);
        delta_flags.push(row_flags);
    }

    Ok(ViewportResponse {
        revision: inner.sheet_revision(sheet_id),
        sheet_id: sheet_id.to_string(),
        start_row,
        start_col,
        total_visible_rows: total_visible,
        row_ids,
        cells,
        delta_flags,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    })
}

fn build_filter_clause(filter: &FilterSpec, col: &ColumnMeta) -> GridResult<String> {
    let col_ident = quote_ident(&col.col_id);
    let cast_literal = |raw: &str| -> GridResult<String> {
        let normalized = col.data_type.validate_input(&Some(raw.to_string()))?;
        let Some(v) = normalized else {
            return Err(GridError::InvalidArgument("筛选条件值不能为空".into()));
        };
        Ok(format!(
            "CAST({} AS {})",
            quote_str(&v),
            col.data_type.to_duckdb_sql()
        ))
    };

    let sql = match filter.kind {
        FilterKind::IsNull => {
            if col.data_type == ColumnType::Varchar {
                format!("({c} IS NULL OR {c} = '')", c = col_ident)
            } else {
                format!("{} IS NULL", col_ident)
            }
        }
        FilterKind::IsNotNull => {
            if col.data_type == ColumnType::Varchar {
                format!("({c} IS NOT NULL AND {c} <> '')", c = col_ident)
            } else {
                format!("{} IS NOT NULL", col_ident)
            }
        }
        FilterKind::ValuesIn => {
            if filter.values.is_empty() && !filter.include_null {
                "FALSE".to_string()
            } else {
                let mut parts = Vec::new();
                if !filter.values.is_empty() {
                    let literals: Vec<String> =
                        filter.values.iter().map(|v| quote_str(v)).collect();
                    parts.push(format!(
                        "CAST({} AS VARCHAR) IN ({})",
                        col_ident,
                        literals.join(", ")
                    ));
                }
                if filter.include_null {
                    parts.push(format!("{} IS NULL", col_ident));
                }
                format!("({})", parts.join(" OR "))
            }
        }
        FilterKind::Contains => {
            let v = filter.value.as_deref().unwrap_or("");
            format!(
                "strpos(lower(coalesce(CAST({} AS VARCHAR), '')), lower({})) > 0",
                col_ident,
                quote_str(v)
            )
        }
        FilterKind::NotContains => {
            let v = filter.value.as_deref().unwrap_or("");
            format!(
                "strpos(lower(coalesce(CAST({} AS VARCHAR), '')), lower({})) = 0",
                col_ident,
                quote_str(v)
            )
        }
        FilterKind::StartsWith => {
            let v = filter.value.as_deref().unwrap_or("");
            format!(
                "starts_with(lower(coalesce(CAST({} AS VARCHAR), '')), lower({}))",
                col_ident,
                quote_str(v)
            )
        }
        FilterKind::EndsWith => {
            let v = filter.value.as_deref().unwrap_or("");
            format!(
                "ends_with(lower(coalesce(CAST({} AS VARCHAR), '')), lower({}))",
                col_ident,
                quote_str(v)
            )
        }
        FilterKind::Equals => {
            let v = filter.value.as_deref().unwrap_or("");
            if col.data_type == ColumnType::Varchar {
                format!("{} = {}", col_ident, quote_str(v))
            } else {
                format!("{} = {}", col_ident, cast_literal(v)?)
            }
        }
        FilterKind::NotEquals => {
            let v = filter.value.as_deref().unwrap_or("");
            if col.data_type == ColumnType::Varchar {
                format!(
                    "({} IS NULL OR {} <> {})",
                    col_ident,
                    col_ident,
                    quote_str(v)
                )
            } else {
                format!(
                    "({} IS NULL OR {} <> {})",
                    col_ident,
                    col_ident,
                    cast_literal(v)?
                )
            }
        }
        FilterKind::Gt => {
            let v = filter.value.as_deref().unwrap_or("");
            format!("{} > {}", col_ident, cast_literal(v)?)
        }
        FilterKind::Gte => {
            let v = filter.value.as_deref().unwrap_or("");
            format!("{} >= {}", col_ident, cast_literal(v)?)
        }
        FilterKind::Lt => {
            let v = filter.value.as_deref().unwrap_or("");
            format!("{} < {}", col_ident, cast_literal(v)?)
        }
        FilterKind::Lte => {
            let v = filter.value.as_deref().unwrap_or("");
            format!("{} <= {}", col_ident, cast_literal(v)?)
        }
        FilterKind::Between => {
            let v1 = filter.value.as_deref().unwrap_or("");
            let v2 = filter.value2.as_deref().unwrap_or("");
            format!(
                "({} BETWEEN {} AND {})",
                col_ident,
                cast_literal(v1)?,
                cast_literal(v2)?
            )
        }
    };
    Ok(sql)
}

pub fn apply_sort_filter(
    ws: &WorkspaceManager,
    sheet_id: &str,
    sort_specs: Vec<SortSpec>,
    filter_specs: Vec<FilterSpec>,
) -> GridResult<SheetMeta> {
    if sort_specs.is_empty() && filter_specs.is_empty() {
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
        let view = WorkspaceManager::view_table_name(sheet_id);
        inner
            .conn
            .execute_batch(&format!("DROP TABLE IF EXISTS {};", quote_ident(&view)))?;
        let m = &mut inner.sheets[idx];
        m.has_active_view = false;
        m.visible_rows = m.total_rows;
        m.sort_specs.clear();
        m.filter_specs.clear();
        let out = m.clone();
        inner.bump_revision(sheet_id);
        return Ok(out);
    }

    // 1. 短锁内 flush、校验列与修订号并克隆独立连接，避免百万行排序筛选死抱全局锁
    let (meta_clone, src_rev, work_conn) = {
        let mut inner = ws
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        WorkspaceManager::flush_sheet_inner(&mut inner, sheet_id)?;
        let meta_clone = inner
            .sheets
            .iter()
            .find(|s| s.sheet_id == sheet_id)
            .cloned()
            .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;
        let src_rev = inner.sheet_revision(sheet_id);
        let conn = inner.conn.try_clone()?;
        (meta_clone, src_rev, conn)
    };

    let phys = WorkspaceManager::phys_table_name(sheet_id);
    let view = WorkspaceManager::view_table_name(sheet_id);

    let mut where_parts = Vec::new();
    for f in &filter_specs {
        let col = meta_clone
            .columns
            .iter()
            .find(|c| c.col_id == f.col_id)
            .ok_or_else(|| GridError::ColumnNotFound(f.col_id.clone()))?;
        where_parts.push(build_filter_clause(f, col)?);
    }

    let mut order_parts = Vec::new();
    for s in &sort_specs {
        let _col = meta_clone
            .columns
            .iter()
            .find(|c| c.col_id == s.col_id)
            .ok_or_else(|| GridError::ColumnNotFound(s.col_id.clone()))?;
        let dir = if s.direction.eq_ignore_ascii_case("DESC") {
            "DESC NULLS LAST"
        } else {
            "ASC NULLS LAST"
        };
        order_parts.push(format!("{} {}", quote_ident(&s.col_id), dir));
    }
    order_parts.push("__rid ASC".to_string());

    let where_sql = if where_parts.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", where_parts.join(" AND "))
    };

    let stage_view = format!(
        "__g21_vstage_{}",
        &Uuid::new_v4().simple().to_string()[..10]
    );
    let mut stage_guard = TempTableGuard::new(&work_conn, stage_view);

    // 2. 无主锁状态下计算排序筛选视图至暂存表（ORDER BY 置于窗口函数内部防乱序）
    let sql = format!(
        "CREATE TABLE {stage} AS
         SELECT (row_number() OVER (ORDER BY {order_sql}) - 1)::BIGINT AS __vrid, __rid AS orig_rid
         FROM {phys}
         {where_sql};",
        stage = quote_ident(stage_guard.name()),
        order_sql = order_parts.join(", "),
        phys = quote_ident(&phys),
        where_sql = where_sql,
    );
    work_conn.execute_batch(&sql)?;

    let visible_rows: u64 = work_conn.query_row(
        &format!(
            "SELECT COUNT(*)::UBIGINT FROM {}",
            quote_ident(stage_guard.name())
        ),
        [],
        |r| r.get(0),
    )?;

    // 3. 短锁校验修订号并事务原子切换正式视图表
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

    let tx_res: GridResult<()> = (|| {
        inner.conn.execute_batch("BEGIN TRANSACTION;")?;
        inner.conn.execute_batch(&format!(
            "DROP TABLE IF EXISTS {view};
             ALTER TABLE {stage} RENAME TO {view};",
            view = quote_ident(&view),
            stage = quote_ident(stage_guard.name())
        ))?;
        inner.conn.execute_batch("COMMIT;")?;
        Ok(())
    })();
    if let Err(err) = tx_res {
        let _ = inner.conn.execute_batch("ROLLBACK;");
        return Err(err);
    }

    stage_guard.disarm();
    let m = &mut inner.sheets[idx];
    m.has_active_view = true;
    m.visible_rows = visible_rows;
    m.sort_specs = sort_specs;
    m.filter_specs = filter_specs;
    let out = m.clone();
    inner.bump_revision(sheet_id);
    Ok(out)
}

pub fn clear_view(ws: &WorkspaceManager, sheet_id: &str) -> GridResult<SheetMeta> {
    apply_sort_filter(ws, sheet_id, Vec::new(), Vec::new())
}

/// 一键将当前筛选/排序结果提取为独立新 Sheet（独立连接无锁执行 + RAII 临时表防护）
pub fn materialize_view(ws: &WorkspaceManager, sheet_id: &str) -> GridResult<SheetMeta> {
    let (src, work_conn) = {
        let mut inner = ws
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        WorkspaceManager::flush_sheet_inner(&mut inner, sheet_id)?;
        let src = inner
            .sheets
            .iter()
            .find(|s| s.sheet_id == sheet_id)
            .cloned()
            .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;
        let conn = inner.conn.try_clone()?;
        (src, conn)
    };

    let new_id = WorkspaceManager::next_sheet_id();
    let new_phys = WorkspaceManager::phys_table_name(&new_id);
    let src_phys = WorkspaceManager::phys_table_name(sheet_id);
    let mut phys_guard = TempTableGuard::new(&work_conn, new_phys.clone());

    let col_select = if src.columns.is_empty() {
        String::new()
    } else {
        format!(
            ", {}",
            src.columns
                .iter()
                .map(|c| format!("p.{}", quote_ident(&c.col_id)))
                .collect::<Vec<_>>()
                .join(", ")
        )
    };

    let sql = if src.has_active_view {
        let view = WorkspaceManager::view_table_name(sheet_id);
        format!(
            "CREATE TABLE {new_phys} AS
             SELECT v.__vrid::BIGINT AS __rid{cols}
             FROM {view} v
             JOIN {src_phys} p ON v.orig_rid = p.__rid
             ORDER BY v.__vrid ASC;",
            new_phys = quote_ident(phys_guard.name()),
            cols = col_select,
            view = quote_ident(&view),
            src_phys = quote_ident(&src_phys)
        )
    } else {
        format!(
            "CREATE TABLE {new_phys} AS
             SELECT p.__rid{cols}
             FROM {src_phys} p
             ORDER BY p.__rid ASC;",
            new_phys = quote_ident(phys_guard.name()),
            cols = col_select,
            src_phys = quote_ident(&src_phys)
        )
    };
    work_conn.execute_batch(&sql)?;

    let total_rows: u64 = work_conn.query_row(
        &format!(
            "SELECT COUNT(*)::UBIGINT FROM {}",
            quote_ident(phys_guard.name())
        ),
        [],
        |r| r.get(0),
    )?;

    let mut inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;

    let desired = format!("{}_filtered", src.alias);
    let alias = WorkspaceManager::ensure_unique_alias(&inner.sheets, &desired);
    let meta = SheetMeta {
        sheet_id: new_id.clone(),
        alias,
        columns: src.columns.clone(),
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
    Ok(meta)
}

pub fn get_column_top_values(
    ws: &WorkspaceManager,
    sheet_id: &str,
    col_id: &str,
    search: Option<&str>,
    limit: usize,
) -> GridResult<Vec<TopValueItem>> {
    // 短锁内 flush、校验列并克隆独立连接，百万行 GROUP BY 绝不阻塞全局主锁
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

    let phys = WorkspaceManager::phys_table_name(sheet_id);
    let col_ident = quote_ident(col_id);
    let filter_clause = if let Some(q) = search.filter(|s| !s.is_empty()) {
        format!(
            "WHERE strpos(lower(coalesce(CAST({} AS VARCHAR), '')), lower({})) > 0",
            col_ident,
            quote_str(q)
        )
    } else {
        String::new()
    };

    let sql = format!(
        "SELECT CAST({col} AS VARCHAR) AS val, COUNT(*)::UBIGINT AS cnt
         FROM {phys}
         {where_clause}
         GROUP BY 1
         ORDER BY cnt DESC, val ASC NULLS LAST
         LIMIT {lim}",
        col = col_ident,
        phys = quote_ident(&phys),
        where_clause = filter_clause,
        lim = limit.clamp(1, 500)
    );

    let mut stmt = work_conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let value: Option<String> = r.get(0)?;
        let count: u64 = r.get(1)?;
        out.push(TopValueItem { value, count });
    }
    Ok(out)
}

fn load_rids_into_temp_table(conn: &Connection, table_name: &str, rids: &[u64]) -> GridResult<()> {
    conn.execute_batch(&format!(
        "CREATE OR REPLACE TEMP TABLE {} (__rid BIGINT);",
        quote_ident(table_name)
    ))?;
    let mut appender = conn.appender(table_name)?;
    for &rid in rids {
        if let Ok(rid_i64) = i64::try_from(rid) {
            appender.append_row(duckdb::params![rid_i64])?;
        }
    }
    appender.flush()?;
    Ok(())
}

fn is_non_empty_cell(val: &Option<String>, dtype: ColumnType) -> bool {
    match val {
        None => false,
        Some(s) => {
            if dtype == ColumnType::Varchar {
                !s.is_empty()
            } else {
                !s.trim().is_empty()
            }
        }
    }
}

/// 异步状态栏汇总（单条聚合 SQL + 内存叠加 DeltaMap 增量修正，绝不强制刷盘破坏未落盘角标）
pub fn get_selection_stats(
    ws: &WorkspaceManager,
    sheet_id: &str,
    start_row: u64,
    end_row: u64,
    start_col: usize,
    end_col: usize,
) -> GridResult<SelectionStats> {
    let inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;

    let meta = inner
        .sheets
        .iter()
        .find(|s| s.sheet_id == sheet_id)
        .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;

    if meta.visible_rows == 0 || meta.columns.is_empty() {
        return Ok(SelectionStats {
            count: 0,
            non_empty: 0,
            numeric_eligible: false,
            sum: None,
            avg: None,
        });
    }

    let r0 = start_row.min(end_row).min(meta.visible_rows - 1);
    let r1 = start_row.max(end_row).min(meta.visible_rows - 1);
    let c0 = start_col.min(end_col).min(meta.columns.len() - 1);
    let c1 = start_col.max(end_col).min(meta.columns.len() - 1);
    let snapshot = StatsSnapshot::capture(&inner, meta, c0, c1, r0, r1)?;
    drop(inner);
    compute_selection_stats(ws, snapshot, r0, r1)
}

struct StatsSnapshot {
    conn: Connection,
    sheet_id: String,
    revision: u64,
    has_active_view: bool,
    columns: Vec<ColumnMeta>,
    pending: HashMap<u64, HashMap<String, Option<String>>>,
}

impl StatsSnapshot {
    fn capture(
        inner: &crate::domain::core::workspace::WorkspaceInner,
        meta: &SheetMeta,
        c0: usize,
        c1: usize,
        r0: u64,
        r1: u64,
    ) -> GridResult<Self> {
        let sheet_id = &meta.sheet_id;
        let columns = &meta.columns[c0..=c1];
        let mut pending = HashMap::new();
        if let Some(delta) = inner.deltas.get(sheet_id).filter(|d| d.has_pending()) {
            let ids: HashSet<_> = columns.iter().map(|c| c.col_id.as_str()).collect();
            for (&rid, edits) in &delta.pending {
                if !meta.has_active_view && !(r0..=r1).contains(&rid) {
                    continue;
                }
                let selected: HashMap<_, _> = edits
                    .iter()
                    .filter(|(id, _)| ids.contains(id.as_str()))
                    .map(|(id, val)| (id.clone(), val.clone()))
                    .collect();
                if !selected.is_empty() {
                    pending.insert(rid, selected);
                }
            }
        }
        Ok(Self {
            conn: inner.conn.try_clone()?,
            sheet_id: sheet_id.clone(),
            revision: inner.sheet_revision(sheet_id),
            has_active_view: meta.has_active_view,
            columns: columns.to_vec(),
            pending,
        })
    }
}

fn compute_selection_stats(
    ws: &WorkspaceManager,
    snapshot: StatsSnapshot,
    r0: u64,
    r1: u64,
) -> GridResult<SelectionStats> {
    let StatsSnapshot {
        conn,
        sheet_id,
        revision,
        has_active_view,
        columns,
        pending,
    } = snapshot;
    let sheet_id = sheet_id.as_str();
    let selected_cols = columns.as_slice();
    // 聚合与旧值回读必须使用同一快照，避免并发刷盘导致重复叠加。
    let tx = conn.unchecked_transaction()?;

    let numeric_eligible = selected_cols.iter().all(|c| c.data_type.is_numeric());
    let phys = WorkspaceManager::phys_table_name(sheet_id);

    let from_clause = if has_active_view {
        let view = WorkspaceManager::view_table_name(sheet_id);
        format!(
            "{view} v JOIN {phys} p ON v.orig_rid = p.__rid WHERE v.__vrid BETWEEN {r0} AND {r1}",
            view = quote_ident(&view),
            phys = quote_ident(&phys),
            r0 = r0,
            r1 = r1
        )
    } else {
        format!(
            "{phys} p WHERE p.__rid BETWEEN {r0} AND {r1}",
            phys = quote_ident(&phys),
            r0 = r0,
            r1 = r1
        )
    };

    let row_span = r1 - r0 + 1;
    let total_cells = row_span
        .checked_mul(selected_cols.len() as u64)
        .ok_or_else(|| GridError::InvalidArgument("选区单元格数量超出计算范围".into()))?;

    // 单条聚合 SQL 一次性扫描选区全部列，彻底消除 N 次重复扫表
    let mut agg_exprs = Vec::with_capacity(selected_cols.len() * 2);
    for col in selected_cols {
        let col_ident = quote_ident(&col.col_id);
        if numeric_eligible {
            agg_exprs.push(format!("COUNT(p.{})::UBIGINT", col_ident));
            agg_exprs.push(format!(
                "COALESCE(SUM(CAST(p.{} AS DOUBLE)), 0.0)",
                col_ident
            ));
        } else if col.data_type == ColumnType::Varchar {
            agg_exprs.push(format!(
                "COUNT(*) FILTER (WHERE p.{c} IS NOT NULL AND p.{c} <> '')::UBIGINT",
                c = col_ident
            ));
        } else {
            agg_exprs.push(format!("COUNT(p.{})::UBIGINT", col_ident));
        }
    }

    let sql = format!("SELECT {} FROM {}", agg_exprs.join(", "), from_clause);
    let (mut total_non_empty, mut total_sum, mut numeric_count) =
        conn.query_row(&sql, [], |r| {
            let mut non_empty = 0u64;
            let mut sum = 0.0f64;
            let mut num_cnt = 0u64;
            if numeric_eligible {
                for i in 0..selected_cols.len() {
                    let cnt: u64 = r.get(i * 2)?;
                    let col_sum: f64 = r.get(i * 2 + 1)?;
                    non_empty += cnt;
                    num_cnt += cnt;
                    sum += col_sum;
                }
            } else {
                for i in 0..selected_cols.len() {
                    let cnt: u64 = r.get(i)?;
                    non_empty += cnt;
                }
            }
            Ok((non_empty, sum, num_cnt))
        })?;

    // 在内存中精确叠加未刷盘的 DeltaMap 覆盖值（无需 flush_sheet_inner）
    if !pending.is_empty() {
        let cand_rids: Vec<_> = pending.keys().copied().collect();
        // 若存在筛选/排序视图，先过滤出确实落在当前可见选区 [r0, r1] 内的 orig_rid（超 500 改走临时表 JOIN 防巨型 IN 解析退化）
        let in_scope_rids: HashSet<u64> = if has_active_view {
            let view = WorkspaceManager::view_table_name(sheet_id);
            let mut set = HashSet::new();
            if cand_rids.len() > 500 {
                let tmp_name = "__g21_stat_cand_rids";
                load_rids_into_temp_table(&conn, tmp_name, &cand_rids)?;
                let check_sql = format!(
                    "SELECT v.orig_rid::UBIGINT
                             FROM {view} v
                             JOIN {tmp} t ON v.orig_rid = t.__rid
                             WHERE v.__vrid BETWEEN {r0} AND {r1}",
                    view = quote_ident(&view),
                    tmp = quote_ident(tmp_name),
                    r0 = r0,
                    r1 = r1,
                );
                let mut st = conn.prepare(&check_sql)?;
                let mut rs = st.query([])?;
                while let Some(row) = rs.next()? {
                    set.insert(row.get::<_, u64>(0)?);
                }
                let _ =
                    conn.execute_batch(&format!("DROP TABLE IF EXISTS {};", quote_ident(tmp_name)));
            } else {
                let id_list = cand_rids
                    .iter()
                    .map(|r| r.to_string())
                    .collect::<Vec<_>>()
                    .join(", ");
                let check_sql = format!(
                            "SELECT orig_rid::UBIGINT FROM {view} WHERE __vrid BETWEEN {r0} AND {r1} AND orig_rid IN ({ids})",
                            view = quote_ident(&view),
                            r0 = r0,
                            r1 = r1,
                            ids = id_list
                        );
                let mut st = conn.prepare(&check_sql)?;
                let mut rs = st.query([])?;
                while let Some(row) = rs.next()? {
                    set.insert(row.get::<_, u64>(0)?);
                }
            }
            set
        } else {
            cand_rids.into_iter().collect()
        };

        if !in_scope_rids.is_empty() {
            let col_selects = selected_cols
                .iter()
                .map(|c| format!("CAST(p.{} AS VARCHAR)", quote_ident(&c.col_id)))
                .collect::<Vec<_>>()
                .join(", ");
            let use_tmp_join = in_scope_rids.len() > 500;
            let tmp_scope = "__g21_stat_scope_rids";
            let old_sql = if use_tmp_join {
                let rids_vec: Vec<u64> = in_scope_rids.iter().copied().collect();
                load_rids_into_temp_table(&conn, tmp_scope, &rids_vec)?;
                format!(
                    "SELECT p.__rid::UBIGINT, {cols}
                             FROM {phys} p
                             JOIN {tmp} t ON p.__rid = t.__rid",
                    cols = col_selects,
                    phys = quote_ident(&phys),
                    tmp = quote_ident(tmp_scope),
                )
            } else {
                let id_list = in_scope_rids
                    .iter()
                    .map(|r| r.to_string())
                    .collect::<Vec<_>>()
                    .join(", ");
                format!(
                    "SELECT p.__rid::UBIGINT, {cols} FROM {phys} p WHERE p.__rid IN ({ids})",
                    cols = col_selects,
                    phys = quote_ident(&phys),
                    ids = id_list
                )
            };
            let mut st = conn.prepare(&old_sql)?;
            let mut rs = st.query([])?;
            while let Some(row) = rs.next()? {
                let rid: u64 = row.get(0)?;
                if let Some(col_overrides) = pending.get(&rid) {
                    for (i, col_meta) in selected_cols.iter().enumerate() {
                        let Some(new_val) = col_overrides.get(&col_meta.col_id) else {
                            continue;
                        };
                        let old_val: Option<String> = row.get(i + 1)?;
                        let old_ne = is_non_empty_cell(&old_val, col_meta.data_type);
                        let new_ne = is_non_empty_cell(new_val, col_meta.data_type);
                        match (old_ne, new_ne) {
                            (true, false) => {
                                total_non_empty = total_non_empty.saturating_sub(1);
                            }
                            (false, true) => {
                                total_non_empty = total_non_empty.saturating_add(1);
                            }
                            _ => {}
                        }
                        if numeric_eligible {
                            if let Some(old_n) = old_val
                                .as_deref()
                                .and_then(|s| s.trim().parse::<f64>().ok())
                            {
                                numeric_count = numeric_count.saturating_sub(1);
                                total_sum -= old_n;
                            }
                            if let Some(new_n) = new_val
                                .as_deref()
                                .and_then(|s| s.trim().parse::<f64>().ok())
                            {
                                numeric_count = numeric_count.saturating_add(1);
                                total_sum += new_n;
                            }
                        }
                    }
                }
            }
            drop(rs);
            drop(st);
            if use_tmp_join {
                let _ = conn
                    .execute_batch(&format!("DROP TABLE IF EXISTS {};", quote_ident(tmp_scope)));
            }
        }
    }

    let (sum, avg) = if numeric_eligible && numeric_count > 0 {
        (Some(total_sum), Some(total_sum / numeric_count as f64))
    } else {
        (None, None)
    };

    tx.commit()?;
    ws.inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?
        .verify_revision(sheet_id, revision)?;
    Ok(SelectionStats {
        count: total_cells,
        non_empty: total_non_empty,
        numeric_eligible,
        sum,
        avg,
    })
}

fn format_tsv_field(s: &str) -> String {
    if s.contains(['\t', '\r', '\n', '"']) {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

/// 读取指定选区的 TSV 文本（叠加未刷盘 DeltaMap，遵循 RFC 4180 引号转义，最多 100,000 格保护）
pub fn copy_selection_tsv(
    ws: &WorkspaceManager,
    sheet_id: &str,
    start_row: u64,
    end_row: u64,
    start_col: usize,
    end_col: usize,
) -> GridResult<String> {
    let inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;

    let meta = inner
        .sheets
        .iter()
        .find(|s| s.sheet_id == sheet_id)
        .ok_or_else(|| GridError::SheetNotFound(sheet_id.to_string()))?;

    if meta.visible_rows == 0 || meta.columns.is_empty() {
        return Ok(String::new());
    }

    let r0 = start_row.min(end_row).min(meta.visible_rows - 1);
    let r1 = start_row.max(end_row).min(meta.visible_rows - 1);
    let c0 = start_col.min(end_col).min(meta.columns.len() - 1);
    let c1 = start_col.max(end_col).min(meta.columns.len() - 1);

    let cell_count = (r1 - r0 + 1).saturating_mul((c1 - c0 + 1) as u64);
    if cell_count > 100_000 {
        return Err(GridError::InvalidArgument(
            "当前选区包含超过剪贴板安全上限 (100,000 格) 的单元格，请使用「导出」功能输出大数据"
                .to_string(),
        ));
    }

    let slice_cols = &meta.columns[c0..=c1];
    let phys = WorkspaceManager::phys_table_name(sheet_id);
    let col_selects = slice_cols
        .iter()
        .map(|c| format!("CAST(p.{} AS VARCHAR)", quote_ident(&c.col_id)))
        .collect::<Vec<_>>()
        .join(", ");

    let sql = if meta.has_active_view {
        let view = WorkspaceManager::view_table_name(sheet_id);
        format!(
            "SELECT v.orig_rid::UBIGINT, {cols}
             FROM {view} v JOIN {phys} p ON v.orig_rid = p.__rid
             WHERE v.__vrid BETWEEN {r0} AND {r1}
             ORDER BY v.__vrid ASC",
            cols = col_selects,
            view = quote_ident(&view),
            phys = quote_ident(&phys),
            r0 = r0,
            r1 = r1
        )
    } else {
        format!(
            "SELECT p.__rid::UBIGINT, {cols}
             FROM {phys} p
             WHERE p.__rid BETWEEN {r0} AND {r1}
             ORDER BY p.__rid ASC",
            cols = col_selects,
            phys = quote_ident(&phys),
            r0 = r0,
            r1 = r1
        )
    };

    let delta = inner.deltas.get(sheet_id);
    let mut stmt = inner.conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    let mut lines = Vec::with_capacity((r1 - r0 + 1) as usize);
    while let Some(r) = rows.next()? {
        let orig_rid: u64 = r.get(0)?;
        let mut fields = Vec::with_capacity(slice_cols.len());
        for (i, col_meta) in slice_cols.iter().enumerate() {
            let val: Option<String> =
                if let Some(ov) = delta.and_then(|d| d.get_override(orig_rid, &col_meta.col_id)) {
                    ov.clone()
                } else {
                    r.get(i + 1)?
                };
            fields.push(format_tsv_field(val.as_deref().unwrap_or("")));
        }
        lines.push(fields.join("\t"));
    }
    Ok(lines.join("\n"))
}

#[cfg(test)]
mod stats_tests {
    use super::*;
    use crate::domain::core::session::SessionContext;
    use crate::domain::ops::structure;

    #[test]
    fn stats_snapshot_allows_viewport_and_rejects_stale_results() {
        let dir = tempfile::tempdir().unwrap();
        let session = SessionContext::create_in_root(dir.path()).unwrap();
        let ws = WorkspaceManager::new_with_paths(session, dir.path().join("config")).unwrap();
        let sheet = ws.create_blank_sheet(None, Some(100_000), Some(1)).unwrap();
        let id = &sheet.sheet_id;
        let rev = ws.inner.lock().unwrap().sheet_revision(id);
        structure::paste_tsv(&ws, id, rev, 0, 0, &vec!["x"; 501].join("\n"), false).unwrap();
        let snapshot =
            StatsSnapshot::capture(&ws.inner.lock().unwrap(), &sheet, 0, 0, 0, 99_999).unwrap();
        let stats = get_selection_stats(&ws, id, 0, 99_999, 0, 0).unwrap();
        assert_eq!((stats.count, stats.non_empty), (100_000, 501));
        let vp = get_viewport(&ws, id, 0, 1, 0, 1).unwrap();
        assert_eq!(vp.cells[0][0].as_deref(), Some("x"));
        structure::paste_tsv(&ws, id, vp.revision, 0, 0, "y", false).unwrap();
        assert!(matches!(
            compute_selection_stats(&ws, snapshot, 0, 99_999),
            Err(GridError::InvalidArgument(_))
        ));
        assert_eq!(
            ws.inner.lock().unwrap().deltas[id].pending_cell_count(),
            501
        );
    }
}
