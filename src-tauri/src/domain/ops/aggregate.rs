use super::shared::{materialize, schema, snapshot::Snapshot};
pub use crate::domain::core::types::{GroupByAggSpec, GroupByRequest, GroupByResult};
use crate::domain::core::{
    error::{GridError, GridResult},
    operation::OperationGuard,
    types::{quote_ident, ColumnMeta, ColumnType, SheetMeta},
    workspace::{TempTableGuard, WorkspaceManager},
};
use std::{collections::HashSet, time::Instant};
use uuid::Uuid;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Func {
    CountAll,
    CountNonNull,
    CountDistinct,
    Sum,
    Avg,
    Min,
    Max,
}

impl Func {
    fn parse(name: &str) -> GridResult<Self> {
        Ok(match name {
            "count_all" => Self::CountAll,
            "count_non_null" => Self::CountNonNull,
            "count_distinct" => Self::CountDistinct,
            "sum" => Self::Sum,
            "avg" => Self::Avg,
            "min" => Self::Min,
            "max" => Self::Max,
            _ => return Err(GridError::InvalidArgument("不支持的聚合函数".into())),
        })
    }
}

enum Check {
    Overflow,
    Finite,
}

struct Plan {
    columns: Vec<ColumnMeta>,
    checks: Vec<(usize, Check)>,
    select: String,
    rid: String,
}

fn plan(sheet: &SheetMeta, req: &GroupByRequest) -> GridResult<Plan> {
    if req.use_active_view && !sheet.has_active_view {
        return Err(GridError::InvalidArgument(
            "当前表未处于筛选/排序视图，无法按视图汇总".into(),
        ));
    }
    let groups = &req.group_by_col_ids;
    if groups.len() > 10 || groups.iter().collect::<HashSet<_>>().len() != groups.len() {
        return Err(GridError::InvalidArgument(
            "分组列最多 10 列且不能重复".into(),
        ));
    }
    if !(1..=20).contains(&req.aggregations.len()) {
        return Err(GridError::InvalidArgument(
            "请指定 1 到 20 项聚合规则".into(),
        ));
    }
    let by_metric = match req.sort_mode.as_str() {
        "group_asc" => false,
        "first_agg_desc" => true,
        _ => return Err(GridError::InvalidArgument("不支持的汇总排序模式".into())),
    };
    let lookup = |id: &str| {
        sheet
            .columns
            .iter()
            .find(|c| c.col_id == id)
            .ok_or_else(|| GridError::ColumnNotFound(id.into()))
    };
    let mut columns = vec![];
    let mut checks = vec![];
    let mut fields = vec![];
    let mut keys = vec![];
    let mut order = vec![];
    for id in groups {
        let col = lookup(id)?;
        let key = format!("p.{}", quote_ident(id));
        let out = schema::insert_column(&mut columns, fields.len(), &col.name, col.data_type);
        fields.push(format!("{key} AS {out}"));
        keys.push(key);
        order.push(format!("r.{out} ASC NULLS LAST"));
    }
    for spec in &req.aggregations {
        let func = Func::parse(&spec.func)?;
        let index = fields.len();
        let (expr, ty, default) = if func == Func::CountAll {
            ("COUNT(*)".into(), ColumnType::BigInt, "行数".into())
        } else {
            let id = spec
                .col_id
                .as_deref()
                .filter(|id| !id.is_empty())
                .ok_or_else(|| GridError::InvalidArgument("聚合规则缺少目标列".into()))?;
            let col = lookup(id)?;
            let arg = format!("p.{}", quote_ident(id));
            let ty = col.data_type;
            let (expr, ty) = match func {
                Func::CountAll => unreachable!(),
                Func::CountNonNull => (format!("COUNT({arg})"), ColumnType::BigInt),
                Func::CountDistinct => (format!("COUNT(DISTINCT {arg})"), ColumnType::BigInt),
                Func::Min => (format!("MIN({arg})"), ty),
                Func::Max => (format!("MAX({arg})"), ty),
                Func::Sum | Func::Avg if !ty.is_numeric() => {
                    return Err(GridError::TypeValidation(format!(
                        "{} 仅支持 BIGINT 或 DOUBLE 列",
                        spec.func
                    )))
                }
                Func::Sum if ty == ColumnType::BigInt => {
                    checks.push((index, Check::Overflow));
                    (format!("SUM({arg})::HUGEINT"), ty)
                }
                Func::Sum | Func::Avg => {
                    checks.push((index, Check::Finite));
                    let op = if func == Func::Sum { "SUM" } else { "AVG" };
                    (format!("{op}({arg})::DOUBLE"), ColumnType::Double)
                }
            };
            (
                expr,
                ty,
                format!("{}_{}", col.name, spec.func.to_ascii_uppercase()),
            )
        };
        let name = spec
            .output_name
            .as_deref()
            .map(str::trim)
            .filter(|n| !n.is_empty())
            .unwrap_or(&default);
        if name.contains('\0') {
            return Err(GridError::InvalidArgument("输出列名包含空字符".into()));
        }
        let out = schema::insert_column(&mut columns, index, name, ty);
        fields.push(format!("{expr} AS {out}"));
        if by_metric && index == groups.len() {
            order.insert(0, format!("r.{out} DESC NULLS LAST"));
        }
    }
    let mut source = format!(
        "{} p",
        quote_ident(&WorkspaceManager::phys_table_name(&sheet.sheet_id))
    );
    if req.use_active_view {
        let view = quote_ident(&WorkspaceManager::view_table_name(&sheet.sheet_id));
        source.push_str(&format!(" JOIN {view} v ON v.orig_rid = p.__rid"));
    }
    let mut select = format!("SELECT {} FROM {source}", fields.join(", "));
    let rid = if keys.is_empty() {
        "0::BIGINT".into()
    } else {
        select.push_str(&format!(" GROUP BY {}", keys.join(", ")));
        format!(
            "(row_number() OVER (ORDER BY {}) - 1)::BIGINT",
            order.join(", ")
        )
    };
    Ok(Plan {
        columns,
        checks,
        select,
        rid,
    })
}

impl Plan {
    fn compute(
        &mut self,
        guard: &OperationGuard,
        conn: &duckdb::Connection,
        stage: &str,
        progress: &dyn Fn(&str, f64, &str),
    ) -> GridResult<(u64, Vec<String>)> {
        let raw = TempTableGuard::new(conn, format!("__g21_raw_{}", Uuid::new_v4().simple()));
        let table = quote_ident(raw.name());
        progress("aggregate", 20.0, "计算分组汇总");
        guard.run_query(conn, || {
            conn.execute_batch(&format!(
                "CREATE TEMP TABLE {table} AS {}",
                materialize::probe_sql(&self.select)
            ))?;
            Ok(())
        })?;
        progress("validate", 60.0, "检查行数与数值精度");
        let mut stats = vec!["COUNT(*)".to_string()];
        for (i, check) in &self.checks {
            let id = &self.columns[*i].col_id;
            let invalid = match check {
                Check::Overflow => format!("TRY_CAST({id} AS BIGINT) IS NULL"),
                Check::Finite => format!("NOT isfinite({id})"),
            };
            stats.push(format!(
                "COUNT(*) FILTER (WHERE {id} IS NOT NULL AND {invalid})"
            ));
        }
        let counts: Vec<u64> = guard.run_query(conn, || {
            Ok(conn.query_row(
                &format!("SELECT {} FROM {table}", stats.join(", ")),
                [],
                |row| (0..stats.len()).map(|i| row.get(i)).collect(),
            )?)
        })?;
        materialize::check_row_limit(counts[0])?;
        let mut fallback = vec![];
        for ((i, check), count) in self.checks.iter().zip(&counts[1..]) {
            if *count == 0 {
                continue;
            }
            let col = &mut self.columns[*i];
            match check {
                Check::Overflow => {
                    col.data_type = ColumnType::Varchar;
                    fallback.push(col.name.clone());
                }
                Check::Finite => {
                    return Err(GridError::TypeValidation(format!(
                        "指标列「{}」出现 NaN 或 Infinity",
                        col.name
                    )))
                }
            }
        }
        progress("materialize", 75.0, "排序并生成结果表");
        // Qualify window keys with r so overflow text projections never affect numeric order.
        let projection = self
            .columns
            .iter()
            .map(|c| {
                format!(
                    "CAST(r.{0} AS {1}) AS {0}",
                    c.col_id,
                    c.data_type.to_duckdb_sql()
                )
            })
            .collect::<Vec<_>>()
            .join(", ");
        guard.run_query(conn, || {
            conn.execute_batch(&format!(
                "CREATE TABLE {} AS SELECT {} AS __rid, {projection} FROM {table} r",
                quote_ident(stage),
                self.rid
            ))?;
            Ok(())
        })?;
        Ok((counts[0], fallback))
    }
}

pub fn run_group_by(
    ws: &WorkspaceManager,
    guard: &OperationGuard,
    req: GroupByRequest,
    progress: &dyn Fn(&str, f64, &str),
) -> GridResult<GroupByResult> {
    let start = Instant::now();
    progress("snapshot", 5.0, "准备源表");
    guard.check()?;
    let (snapshot, mut plan) =
        Snapshot::capture_checked(ws, &[&req.sheet_id], |s| plan(&s[0], &req))?;
    let source = &snapshot.sheets[0];
    let source_rows = if req.use_active_view {
        source.visible_rows
    } else {
        source.total_rows
    };
    let desired = req
        .output_sheet_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| format!("{}_group", source.alias));
    let mut stage = TempTableGuard::new(
        &snapshot.conn,
        format!("__g21_stage_{}", Uuid::new_v4().simple()),
    );
    let result = plan.compute(guard, &snapshot.conn, stage.name(), progress);
    guard.check()?;
    progress("verify", 95.0, "核对版本并发布");
    let mut inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;
    guard.check()?;
    snapshot.verify(&inner)?;
    let (output_rows, precision_fallback_cols) = result?;
    let sheet = materialize::publish_new(
        &mut inner,
        &desired,
        plan.columns,
        output_rows,
        &mut stage,
        guard,
    )?;
    Ok(GroupByResult {
        sheet,
        source_rows,
        output_rows,
        precision_fallback_cols,
        elapsed_ms: start.elapsed().as_secs_f64() * 1000.0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn function_names_are_exact() {
        for bad in ["SUM", " avg", "count", "sum); DROP TABLE x", ""] {
            assert!(Func::parse(bad).is_err());
        }
    }
}
