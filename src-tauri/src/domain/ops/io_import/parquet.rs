use std::path::Path;

use uuid::Uuid;

use crate::domain::core::error::{GridError, GridResult};
use crate::domain::core::types::{
    quote_ident, quote_str, ColumnMeta, ColumnType, ImportSpec, SheetMeta,
};
use crate::domain::core::workspace::{TempTableGuard, WorkspaceManager};

use super::{commit_staged_sheet_atomic, ensure_unique_col_names, StagedSheetCommit};

/// 无主锁保序导入 Parquet + 事务原子切换（失败不毁原表）
pub fn import_parquet_inner<F>(
    ws: &WorkspaceManager,
    file_path: &str,
    reload_target: Option<(&str, u64)>,
    on_progress: &mut F,
) -> GridResult<SheetMeta>
where
    F: FnMut(&str, Option<f64>, &str),
{
    on_progress(
        "parquet",
        Some(25.0),
        "正在读取 Parquet 元数据与列式数据...",
    );
    let normalized = file_path.replace('\\', "/");

    let work_conn = {
        let inner = ws
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        inner.conn.try_clone()?
    };

    // 局部启用插入保序，确保 Parquet 行号 100% 匹配文件顺序
    work_conn.execute_batch("SET preserve_insertion_order=true;")?;

    let mut stmt = work_conn.prepare(&format!(
        "DESCRIBE SELECT * FROM read_parquet({})",
        quote_str(&normalized)
    ))?;
    let mut raw_cols: Vec<(String, ColumnType)> = Vec::new();
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let name: String = row.get(0)?;
        let raw_type: String = row.get(1)?;
        raw_cols.push((name, ColumnType::from_duckdb_str(&raw_type)));
    }
    drop(rows);
    drop(stmt);

    if raw_cols.is_empty() {
        return Err(GridError::InvalidArgument(
            "Parquet 文件不包含任何列".into(),
        ));
    }

    let display_names = ensure_unique_col_names(raw_cols.iter().map(|(n, _)| n.clone()).collect());
    let staged_phys = format!("__phys_pq_{}", &Uuid::new_v4().simple().to_string()[..10]);
    let mut phys_guard = TempTableGuard::new(&work_conn, staged_phys);

    let mut columns = Vec::with_capacity(raw_cols.len());
    let mut select_exprs = Vec::with_capacity(raw_cols.len() + 1);
    select_exprs.push("(row_number() OVER () - 1)::BIGINT AS __rid".to_string());

    for (idx, ((orig_name, col_type), disp_name)) in
        raw_cols.iter().zip(display_names.iter()).enumerate()
    {
        let col_id = format!("c{}", idx);
        select_exprs.push(format!(
            "CAST({} AS {}) AS {}",
            quote_ident(orig_name),
            col_type.to_duckdb_sql(),
            quote_ident(&col_id)
        ));
        columns.push(ColumnMeta {
            col_id,
            name: disp_name.clone(),
            data_type: *col_type,
            width: 140.0,
        });
    }

    work_conn.execute_batch(&format!(
        "CREATE TABLE {phys} AS SELECT {cols} FROM read_parquet({path});",
        phys = quote_ident(phys_guard.name()),
        cols = select_exprs.join(", "),
        path = quote_str(&normalized)
    ))?;

    let total_rows: u64 = work_conn.query_row(
        &format!(
            "SELECT COUNT(*)::UBIGINT FROM {}",
            quote_ident(phys_guard.name())
        ),
        [],
        |r| r.get(0),
    )?;

    let stem = Path::new(file_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("parquet_sheet");

    let spec = ImportSpec {
        source_path: file_path.to_string(),
        format: "parquet".to_string(),
        encoding: "utf8".to_string(),
        delimiter: ",".to_string(),
        has_header: true,
        skip_rows: 0,
        ignore_errors: false,
        sheet_name: None,
    };

    let mut inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;

    let meta = commit_staged_sheet_atomic(
        &mut inner,
        &mut phys_guard,
        StagedSheetCommit {
            reload_target,
            desired_alias: stem,
            columns,
            total_rows,
            import_spec: Some(spec),
            import_warnings: Vec::new(),
        },
    )?;
    on_progress("done", Some(100.0), "Parquet 导入完成");
    Ok(meta)
}
