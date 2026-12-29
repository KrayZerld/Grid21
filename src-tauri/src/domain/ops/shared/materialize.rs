use crate::domain::core::{
    error::{GridError, GridResult},
    operation::OperationGuard,
    types::{quote_ident, ColumnMeta, SheetMeta},
    workspace::{TempTableGuard, WorkspaceInner, WorkspaceManager},
};

pub const MAX_MATERIALIZED_ROWS: u64 = 50_000_000;
pub fn probe_sql(select: &str) -> String {
    format!(
        "SELECT * FROM ({select}) AS probe LIMIT {}",
        MAX_MATERIALIZED_ROWS + 1
    )
}
pub fn check_row_limit(rows: u64) -> GridResult<()> {
    if rows > MAX_MATERIALIZED_ROWS {
        return Err(GridError::InvalidArgument(format!(
            "结果超过 {MAX_MATERIALIZED_ROWS} 行上限"
        )));
    }
    Ok(())
}

/// Call under the same lock as Snapshot::verify. Source deltas remain untouched.
pub fn publish_new(
    inner: &mut WorkspaceInner,
    desired: &str,
    columns: Vec<ColumnMeta>,
    rows: u64,
    stage: &mut TempTableGuard<'_>,
    guard: &OperationGuard,
) -> GridResult<SheetMeta> {
    let sheet = SheetMeta {
        sheet_id: WorkspaceManager::next_sheet_id(),
        alias: WorkspaceManager::ensure_unique_alias(&inner.sheets, desired),
        columns,
        total_rows: rows,
        visible_rows: rows,
        is_dirty: true,
        has_active_view: false,
        sort_specs: vec![],
        filter_specs: vec![],
        import_spec: None,
        can_undo: false,
        can_redo: false,
        import_warnings: vec![],
    };
    let tx = inner.conn.transaction()?;
    tx.execute_batch(&format!(
        "ALTER TABLE {} RENAME TO {}",
        quote_ident(stage.name()),
        quote_ident(&WorkspaceManager::phys_table_name(&sheet.sheet_id))
    ))?;
    WorkspaceManager::sync_sheet_view(&tx, &sheet)?;
    guard.seal_for_commit()?;
    tx.commit()?;
    stage.disarm();
    inner.deltas.entry(sheet.sheet_id.clone()).or_default();
    inner.sheets.push(sheet.clone());
    Ok(sheet)
}

/// Caller has verified every source under this same workspace lock.
pub fn publish_in_place(
    inner: &mut WorkspaceInner,
    mut candidate: SheetMeta,
    stage: &mut TempTableGuard<'_>,
    guard: &OperationGuard,
) -> GridResult<SheetMeta> {
    let id = &candidate.sheet_id;
    let index = inner
        .sheets
        .iter()
        .position(|s| s.sheet_id == *id)
        .ok_or_else(|| GridError::SheetNotFound(id.clone()))?;
    WorkspaceManager::ensure_no_active_view(&inner.sheets[index], "替换数据表")?;
    candidate.is_dirty = true;
    candidate.can_undo = false;
    candidate.can_redo = false;
    let phys = quote_ident(&WorkspaceManager::phys_table_name(id));
    let tx = inner.conn.transaction()?;
    tx.execute_batch(&format!(
        "DROP VIEW IF EXISTS {};
        DROP TABLE {phys};
        ALTER TABLE {} RENAME TO {phys};",
        quote_ident(&inner.sheets[index].alias),
        quote_ident(stage.name())
    ))?;
    WorkspaceManager::sync_sheet_view(&tx, &candidate)?;
    guard.seal_for_commit()?;
    tx.commit()?;
    stage.disarm();
    inner.sheets[index] = candidate.clone();
    if let Some(delta) = inner.deltas.get_mut(id) {
        delta.pending.clear();
        delta.clear_history();
    }
    inner.bump_revision(id);
    Ok(candidate)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn probe_boundary() {
        assert!(probe_sql("SELECT 1").ends_with("LIMIT 50000001"));
        check_row_limit(50_000_000).unwrap();
        assert!(check_row_limit(50_000_001).is_err());
    }
}
