use std::sync::{Arc, Mutex};
use std::time::Instant;

use duckdb::{Connection, InterruptHandle};

use crate::domain::core::error::{GridError, GridResult};
use crate::domain::core::types::{
    quote_ident, quote_str, ColumnMeta, ColumnProfileResponse, ColumnType, FilterSpec, TopValueItem,
};
use crate::domain::core::workspace::WorkspaceManager;
use crate::domain::ops::view::build_filter_clause;

pub(crate) const STALE_COLUMN: &str = "统计期间目标表已修改或关闭，请重试";

#[derive(Default)]
struct Active {
    generation: u64,
    handle: Option<Arc<InterruptHandle>>,
}

#[derive(Default, Clone)]
pub struct ProfileSlot(Arc<Mutex<Active>>);

pub struct ProfileRequest {
    slot: ProfileSlot,
    generation: u64,
}

impl ProfileSlot {
    // Reserve before scheduling blocking work, so a queued request can also be cancelled.
    pub fn begin(&self) -> ProfileRequest {
        let mut active = self.0.lock().unwrap_or_else(|e| e.into_inner());
        active.generation = active.generation.wrapping_add(1);
        if let Some(handle) = active.handle.take() {
            handle.interrupt();
        }
        ProfileRequest {
            slot: self.clone(),
            generation: active.generation,
        }
    }

    pub fn cancel(&self) {
        drop(self.begin());
    }
}

impl ProfileRequest {
    fn current(&self) -> GridResult<std::sync::MutexGuard<'_, Active>> {
        let active = self.slot.0.lock().unwrap_or_else(|e| e.into_inner());
        if active.generation != self.generation {
            return Err(GridError::QueryInterrupted);
        }
        Ok(active)
    }
}

impl Drop for ProfileRequest {
    fn drop(&mut self) {
        if let Ok(mut active) = self.current() {
            active.handle = None;
        }
    }
}

struct Snapshot {
    conn: Connection,
    col: ColumnMeta,
    revision: u64,
    view: bool,
    other_filters: Vec<(FilterSpec, ColumnMeta)>,
    edits: Vec<(u64, Option<String>)>,
}

impl Snapshot {
    fn capture(
        ws: &WorkspaceManager,
        sheet: &str,
        column: &str,
        include_self_filter: bool,
    ) -> GridResult<Self> {
        let inner = ws
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        let meta = inner
            .sheets
            .iter()
            .find(|s| s.sheet_id == sheet)
            .ok_or_else(|| GridError::SheetNotFound(sheet.into()))?;
        let col = meta
            .columns
            .iter()
            .find(|c| c.col_id == column)
            .ok_or_else(|| GridError::ColumnNotFound(column.into()))?;
        let other_filters = if include_self_filter {
            Vec::new()
        } else {
            meta.filter_specs
                .iter()
                .filter(|f| f.col_id != column)
                .filter_map(|f| {
                    meta.columns
                        .iter()
                        .find(|c| c.col_id == f.col_id)
                        .map(|c| (f.clone(), c.clone()))
                })
                .collect()
        };
        let edits = inner
            .deltas
            .get(sheet)
            .into_iter()
            .flat_map(|delta| delta.iter_entries())
            .filter(|(_, id, _)| *id == column)
            .map(|(rid, _, value)| (rid, value.clone()))
            .collect();
        Ok(Self {
            col: col.clone(),
            revision: inner.sheet_revision(sheet),
            view: include_self_filter && meta.has_active_view,
            other_filters,
            edits,
            conn: inner.conn.try_clone()?,
        })
    }

    fn verify(&self, ws: &WorkspaceManager, sheet: &str) -> GridResult<()> {
        let inner = ws
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        inner
            .verify_revision(sheet, self.revision)
            .map_err(|_| GridError::Conflict(STALE_COLUMN.into()))
    }

    fn source(&self, sheet: &str) -> GridResult<String> {
        let mut from = format!(
            "{} p",
            quote_ident(&WorkspaceManager::phys_table_name(sheet))
        );
        if self.view {
            let view = quote_ident(&WorkspaceManager::view_table_name(sheet));
            from.push_str(&format!(" JOIN {view} v ON v.orig_rid = p.__rid"));
        }
        let col = quote_ident(&self.col.col_id);
        let expr = if self.edits.is_empty() {
            format!("p.{col}")
        } else {
            // Connection-local table disappears with this clone, including on error.
            self.conn.execute_batch(
                "CREATE TEMP TABLE __g21_profile_delta (__rid UBIGINT, raw_value VARCHAR)",
            )?;
            let mut appender = self.conn.appender("__g21_profile_delta")?;
            for (rid, value) in &self.edits {
                appender.append_row(duckdb::params![rid, value])?;
            }
            appender.flush()?;
            let ty = self.col.data_type.to_duckdb_sql();
            from.push_str(&format!(" LEFT JOIN (SELECT __rid, CAST(raw_value AS {ty}) AS val FROM __g21_profile_delta) d ON d.__rid = p.__rid"));
            format!("CASE WHEN d.__rid IS NOT NULL THEN d.val ELSE p.{col} END")
        };
        let where_sql = if self.other_filters.is_empty() {
            String::new()
        } else {
            let mut parts = Vec::with_capacity(self.other_filters.len());
            for (f, c) in &self.other_filters {
                parts.push(build_filter_clause(f, c)?);
            }
            format!(" WHERE {}", parts.join(" AND "))
        };
        Ok(format!("SELECT {expr} AS x FROM {from}{where_sql}"))
    }

    fn top(
        &self,
        source: &str,
        search: Option<&str>,
        limit: usize,
        merge_empty: bool,
    ) -> GridResult<Vec<TopValueItem>> {
        let filter = search
            .filter(|q| !q.is_empty())
            .map(|q| {
                format!(
                    "WHERE strpos(lower(CAST(x AS VARCHAR)), lower({})) > 0",
                    quote_str(q)
                )
            })
            .unwrap_or_default();
        let value = if merge_empty && self.col.data_type == ColumnType::Varchar {
            "NULLIF(x, '')"
        } else {
            "x"
        };
        let sql = format!(
            "SELECT CAST({value} AS VARCHAR) AS val, COUNT(*)::UBIGINT AS cnt
            FROM ({source}) t {filter} GROUP BY 1 ORDER BY cnt DESC, val ASC NULLS LAST LIMIT {}",
            limit.clamp(1, 500)
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map([], |row| {
            Ok(TopValueItem {
                value: row.get(0)?,
                count: row.get(1)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    fn aggregate(&self, sheet: &str, source: &str) -> GridResult<ColumnProfileResponse> {
        let ty = self.col.data_type;
        let (empty, distinct, lengths) = if ty == ColumnType::Varchar {
            (
                "count(*) FILTER (WHERE x = '')",
                "NULLIF(x, '')",
                "min(length(NULLIF(x,''))), max(length(NULLIF(x,'')))",
            )
        } else {
            ("0", "x", "NULL::BIGINT, NULL::BIGINT")
        };
        let numeric = if ty.is_numeric() {
            "avg(x), approx_quantile(x::DOUBLE, 0.5)"
        } else {
            "NULL::DOUBLE, NULL::DOUBLE"
        };
        let sql = format!(
            "SELECT count(*), count(*) FILTER (WHERE x IS NULL), {empty},
            approx_count_distinct({distinct}), min(x)::VARCHAR, max(x)::VARCHAR,
            {numeric}, {lengths} FROM ({source}) t"
        );
        Ok(self.conn.query_row(&sql, [], |row| {
            let total_rows: u64 = row.get(0)?;
            let null_count: u64 = row.get(1)?;
            let empty_string_count: u64 = row.get(2)?;
            Ok(ColumnProfileResponse {
                sheet_id: sheet.into(),
                col_id: self.col.col_id.clone(),
                col_name: self.col.name.clone(),
                data_type: ty,
                revision: self.revision,
                is_active_view: self.view,
                total_rows,
                null_count,
                empty_string_count,
                non_empty_count: total_rows - null_count - empty_string_count,
                distinct_approx: row.get(3)?,
                min_value: row.get(4)?,
                max_value: row.get(5)?,
                avg_value: row.get::<_, Option<f64>>(6)?.filter(|v| v.is_finite()),
                p50_approx: row.get::<_, Option<f64>>(7)?.filter(|v| v.is_finite()),
                min_length: row.get(8)?,
                max_length: row.get(9)?,
                top_values: Vec::new(),
                elapsed_ms: 0.0,
            })
        })?)
    }
}

pub(super) fn column_top_values(
    ws: &WorkspaceManager,
    sheet: &str,
    column: &str,
    search: Option<&str>,
    limit: usize,
) -> GridResult<Vec<TopValueItem>> {
    let snapshot = Snapshot::capture(ws, sheet, column, false)?;
    let result = snapshot
        .source(sheet)
        .and_then(|source| snapshot.top(&source, search, limit, false));
    snapshot.verify(ws, sheet)?;
    result
}

pub fn get_column_profile(
    ws: &WorkspaceManager,
    sheet: &str,
    column: &str,
    request: ProfileRequest,
) -> GridResult<ColumnProfileResponse> {
    let start = Instant::now();
    drop(request.current()?);
    let snapshot = Snapshot::capture(ws, sheet, column, true)?;
    request.current()?.handle = Some(snapshot.conn.interrupt_handle());
    let result: GridResult<ColumnProfileResponse> = (|| {
        let source = snapshot.source(sheet)?;
        drop(request.current()?);
        let mut response = snapshot.aggregate(sheet, &source)?;
        drop(request.current()?);
        response.top_values = snapshot.top(&source, None, 10, true)?;
        Ok(response)
    })();
    let verified = snapshot.verify(ws, sheet);
    request.current()?.handle = None;
    verified?;
    let mut response: ColumnProfileResponse = result?;
    response.elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_changed_or_closed_sheet() {
        use crate::domain::core::session::SessionContext;
        let dir = tempfile::tempdir().unwrap();
        let session = SessionContext::create_in_root(dir.path()).unwrap();
        let ws = WorkspaceManager::new_with_paths(session, dir.path().join("config")).unwrap();
        let id = ws
            .create_blank_sheet(None, Some(2), Some(1))
            .unwrap()
            .sheet_id;
        let before = Snapshot::capture(&ws, &id, "c0", true).unwrap();
        ws.inner.lock().unwrap().bump_revision(&id);
        assert!(matches!(
            before.verify(&ws, &id),
            Err(GridError::Conflict(_))
        ));
        let after = Snapshot::capture(&ws, &id, "c0", true).unwrap();
        ws.close_sheet(&id, Some(after.revision)).unwrap();
        assert!(matches!(
            after.verify(&ws, &id),
            Err(GridError::Conflict(_))
        ));
    }

    #[test]
    fn stale_request_cannot_unregister_successor() {
        let slot = ProfileSlot::default();
        let old = slot.begin();
        let new = slot.begin();
        assert!(matches!(old.current(), Err(GridError::QueryInterrupted)));
        let conn = Connection::open_in_memory().unwrap();
        new.current().unwrap().handle = Some(conn.interrupt_handle());
        drop(old);
        assert!(new.current().unwrap().handle.is_some());
        slot.cancel();
        assert!(matches!(new.current(), Err(GridError::QueryInterrupted)));
    }
}
