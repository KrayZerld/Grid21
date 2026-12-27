use super::shared::{expressions, materialize, schema, snapshot::Snapshot};
pub use crate::domain::core::types::{
    ColumnTransformRequest, ColumnTransformResult, ConcatColumnsRequest, SplitColumnRequest,
};
use crate::domain::core::{
    error::{GridError, GridResult},
    operation::OperationGuard,
    types::{quote_ident, ColumnType, SheetMeta},
    workspace::{TempTableGuard, WorkspaceManager},
};
use duckdb::Connection;
use std::time::Instant;
use uuid::Uuid;

pub type Progress<'a> = &'a dyn Fn(&str, f64, &str);

struct Build<'a> {
    conn: &'a Connection,
    guard: &'a OperationGuard,
    source: String,
    stage: String,
}

impl Build<'_> {
    fn create(&self, sql: &str, param: Option<&str>) -> GridResult<()> {
        self.guard.run_query(self.conn, || {
            self.conn.execute(sql, duckdb::params_from_iter(param))?;
            Ok(())
        })
    }
}

fn execute(
    ws: &WorkspaceManager,
    guard: &OperationGuard,
    id: &str,
    progress: Progress<'_>,
    build: impl FnOnce(&Build<'_>, &mut SheetMeta) -> GridResult<(u64, Vec<String>)>,
) -> GridResult<ColumnTransformResult> {
    let start = Instant::now();
    guard.check()?;
    progress("snapshot", 5.0, "准备源表");
    let snapshot = Snapshot::capture(ws, &[id], Some("列变换"))?;
    let mut sheet = snapshot.sheets[0].clone();
    let mut stage = TempTableGuard::new(
        &snapshot.conn,
        format!("__g21_stage_{}", Uuid::new_v4().simple()),
    );
    let ctx = Build {
        conn: &snapshot.conn,
        guard,
        source: quote_ident(&WorkspaceManager::phys_table_name(id)),
        stage: quote_ident(stage.name()),
    };
    guard.check()?;
    progress("transform", 25.0, "计算列变换");
    let result = build(&ctx, &mut sheet);
    guard.check()?;
    progress("verify", 90.0, "核对版本并发布");
    let mut inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;
    guard.check()?;
    snapshot.verify(&inner)?;
    let (affected_rows, new_col_ids) = result?;
    let skipped_no_change = affected_rows == 0 && new_col_ids.is_empty();
    if skipped_no_change {
        guard.seal_for_commit()?;
        sheet = inner
            .sheets
            .iter()
            .find(|s| s.sheet_id == id)
            .cloned()
            .ok_or_else(|| GridError::SheetNotFound(id.into()))?;
    } else {
        sheet = materialize::publish_in_place(&mut inner, sheet, &mut stage, guard)?;
    }
    Ok(ColumnTransformResult {
        sheet,
        affected_rows,
        new_col_ids,
        skipped_no_change,
        elapsed_ms: start.elapsed().as_secs_f64() * 1000.0,
    })
}

fn column_index(sheet: &SheetMeta, id: &str) -> GridResult<usize> {
    sheet
        .columns
        .iter()
        .position(|c| c.col_id == id)
        .ok_or_else(|| GridError::ColumnNotFound(id.into()))
}

pub fn apply_column_transform(
    ws: &WorkspaceManager,
    guard: &OperationGuard,
    req: ColumnTransformRequest,
    progress: Progress<'_>,
) -> GridResult<ColumnTransformResult> {
    execute(ws, guard, &req.sheet_id, progress, |ctx, sheet| {
        let col = &sheet.columns[column_index(sheet, &req.col_id)?];
        let cid = quote_ident(&col.col_id);
        let text = col.data_type == ColumnType::Varchar;
        let input = if text && req.include_empty_strings.unwrap_or(true) {
            format!("NULLIF({cid}, '')")
        } else {
            cid.clone()
        };
        let mut param = None;
        let expr = match req.kind.as_str() {
            "trim" | "strip_controls" | "upper" | "lower" if !text => {
                return Err(GridError::TypeValidation("文本变换仅支持 VARCHAR".into()))
            }
            "trim" => expressions::trim(&cid),
            "strip_controls" => expressions::strip_controls(&cid),
            "upper" => format!("upper({cid})"),
            "lower" => format!("lower({cid})"),
            "fill_null" => {
                let value = if text {
                    req.fill_value
                } else {
                    col.data_type.validate_input(&req.fill_value)?
                };
                param = Some(
                    value.ok_or_else(|| GridError::TypeValidation("请提供有效填充值".into()))?,
                );
                format!(
                    "COALESCE({input},CAST(? AS {}))",
                    col.data_type.to_duckdb_sql()
                )
            }
            "forward_fill" => format!(
                "COALESCE(LAST_VALUE({input} IGNORE NULLS) OVER (
                    ORDER BY __rid ASC ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                ), {cid})"
            ),
            _ => return Err(GridError::InvalidArgument("未知列变换".into())),
        };
        // Materialize only changed (rid, value) pairs. The window never carries other columns.
        let changes = TempTableGuard::new(
            ctx.conn,
            format!("__g21_changes_{}", Uuid::new_v4().simple()),
        );
        let delta = quote_ident(changes.name());
        ctx.create(
            &format!(
                "CREATE TEMP TABLE {delta} AS
            SELECT __rid, new_value FROM
            (SELECT __rid, {cid}, {expr} AS new_value FROM {}) AS computed
            WHERE new_value IS DISTINCT FROM {cid}",
                ctx.source
            ),
            param.as_deref(),
        )?;
        let count: u64 = guard.run_query(ctx.conn, || {
            Ok(ctx
                .conn
                .query_row(&format!("SELECT count(*) FROM {delta}"), [], |r| r.get(0))?)
        })?;
        if count > 0 {
            ctx.create(
                &format!(
                    "CREATE TABLE {} AS SELECT s.* REPLACE (
                CASE WHEN d.__rid IS NULL THEN s.{cid} ELSE d.new_value END AS {cid})
                FROM {} s LEFT JOIN {delta} d ON s.__rid=d.__rid",
                    ctx.stage, ctx.source
                ),
                None,
            )?;
        }
        Ok((count, vec![]))
    })
}

pub fn split_column(
    ws: &WorkspaceManager,
    guard: &OperationGuard,
    req: SplitColumnRequest,
    progress: Progress<'_>,
) -> GridResult<ColumnTransformResult> {
    execute(ws, guard, &req.sheet_id, progress, |ctx, sheet| {
        let n = req.max_parts;
        if !(2..=20).contains(&n)
            || req.delimiter.is_empty()
            || !matches!(req.overflow_mode.as_str(), "merge_last" | "drop")
        {
            return Err(GridError::InvalidArgument(
                "请检查拆分列数 (2–20)、分隔符和溢出模式".into(),
            ));
        }
        let index = column_index(sheet, &req.col_id)?;
        let col = sheet.columns[index].clone();
        if col.data_type != ColumnType::Varchar {
            return Err(GridError::TypeValidation("仅支持拆分 VARCHAR 列".into()));
        }
        let mut ids = Vec::new();
        let mut fields = Vec::new();
        for i in 1..=n {
            let id = schema::insert_column(
                &mut sheet.columns,
                index + i,
                &format!("{}_{i}", col.name),
                ColumnType::Varchar,
            );
            let expr = if i == n && req.overflow_mode == "merge_last" {
                format!("CASE WHEN len(parts)>={n} THEN array_to_string(parts[{n}:], $1) END")
            } else {
                format!("parts[{i}]")
            };
            fields.push(format!("{expr} AS {}", quote_ident(&id)));
            ids.push(id);
        }
        ctx.create(
            &format!(
                "CREATE TABLE {} AS SELECT * EXCLUDE(parts), {} FROM
            (SELECT *, string_split({}, $1) AS parts FROM {}) AS split_data",
                ctx.stage,
                fields.join(", "),
                quote_ident(&col.col_id),
                ctx.source
            ),
            Some(&req.delimiter),
        )?;
        Ok((sheet.total_rows, ids))
    })
}

pub fn concat_columns(
    ws: &WorkspaceManager,
    guard: &OperationGuard,
    req: ConcatColumnsRequest,
    progress: Progress<'_>,
) -> GridResult<ColumnTransformResult> {
    execute(ws, guard, &req.sheet_id, progress, |ctx, sheet| {
        let at = req.insert_at.unwrap_or(sheet.columns.len());
        let name = req.output_name.trim();
        if !(2..=20).contains(&req.col_ids.len())
            || at > sheet.columns.len()
            || name.is_empty()
            || name.contains('\0')
        {
            return Err(GridError::InvalidArgument(
                "请检查拼接列数 (2–20)、输出列名和插入位置".into(),
            ));
        }
        let mut args = Vec::new();
        for id in &req.col_ids {
            let col = &sheet.columns[column_index(sheet, id)?];
            let cast = format!("CAST({} AS VARCHAR)", quote_ident(&col.col_id));
            args.push(if req.skip_empty {
                format!("NULLIF({cast}, '')")
            } else {
                format!("COALESCE({cast}, '')")
            });
        }
        let id = schema::insert_column(&mut sheet.columns, at, name, ColumnType::Varchar);
        ctx.create(
            &format!(
                "CREATE TABLE {} AS SELECT *, concat_ws(?, {}) AS {} FROM {}",
                ctx.stage,
                args.join(", "),
                quote_ident(&id),
                ctx.source
            ),
            Some(&req.delimiter),
        )?;
        Ok((sheet.total_rows, vec![id]))
    })
}
