use super::shared::{expressions, materialize, schema, snapshot::Snapshot};
pub use crate::domain::core::types::{
    DiffCompareCol, DiffKeyPair, SheetDiffRequest, SheetDiffResult,
};
use crate::domain::core::{
    error::{GridError, GridResult},
    operation::OperationGuard,
    types::{quote_ident, quote_str, ColumnMeta, ColumnType, SheetMeta},
    workspace::{TempTableGuard, WorkspaceManager},
};
use duckdb::Connection;
use std::{collections::HashSet, time::Instant};
use uuid::Uuid;

fn validate(q: &SheetDiffRequest) -> GridResult<()> {
    if q.left_sheet_id == q.right_sheet_id {
        return Err(GridError::InvalidArgument(
            "请选择两张不同的表进行对账".into(),
        ));
    }
    if !(1..=5).contains(&q.keys.len()) || q.compare_cols.len() > 50 {
        return Err(GridError::InvalidArgument(
            "需指定 1 到 5 对主键，最多 50 对比对列".into(),
        ));
    }
    let mut left = HashSet::new();
    let mut right = HashSet::new();
    for k in &q.keys {
        if !left.insert(&k.left_col_id) || !right.insert(&k.right_col_id) {
            return Err(GridError::InvalidArgument(
                "左右表各自主键列不能重复".into(),
            ));
        }
    }
    if q.compare_cols
        .iter()
        .any(|c| left.contains(&c.left_col_id) || right.contains(&c.right_col_id))
    {
        return Err(GridError::InvalidArgument("比对列不能包含主键".into()));
    }
    for t in [q.float_abs_tolerance, q.float_rel_tolerance]
        .into_iter()
        .flatten()
    {
        if !t.is_finite() || t < 0.0 {
            return Err(GridError::InvalidArgument(
                "浮点容差必须为非负有限数".into(),
            ));
        }
    }
    Ok(())
}

fn column<'a>(s: &'a SheetMeta, id: &str) -> GridResult<&'a ColumnMeta> {
    s.columns
        .iter()
        .find(|c| c.col_id == id)
        .ok_or_else(|| GridError::ColumnNotFound(id.into()))
}

fn key_expr(side: &str, c: &ColumnMeta, q: &SheetDiffRequest) -> String {
    let mut expr = format!("{side}.{}", quote_ident(&c.col_id));
    if q.cast_keys_as_text {
        expr = format!("CAST({expr} AS VARCHAR)");
    }
    if q.trim_keys && (q.cast_keys_as_text || c.data_type == ColumnType::Varchar) {
        expr = expressions::trim(&expr);
    }
    expr
}

fn distinct(a: &str, b: &str, ty: ColumnType, q: &SheetDiffRequest) -> String {
    if ty == ColumnType::Double
        && (q.float_abs_tolerance.is_some() || q.float_rel_tolerance.is_some())
    {
        let abs = q.float_abs_tolerance.unwrap_or_default();
        let rel = q.float_rel_tolerance.unwrap_or_default();
        return format!("CASE WHEN {a} IS NULL OR {b} IS NULL THEN {a} IS DISTINCT FROM {b}
            WHEN NOT isfinite({a}) OR NOT isfinite({b}) THEN {a} IS DISTINCT FROM {b}
            ELSE abs({a}-{b}) > greatest({abs:e}::DOUBLE, {rel:e}::DOUBLE * greatest(abs({a}), abs({b}))) END");
    }
    let normalize = |expr: &str| {
        let mut v = expr.to_owned();
        if ty == ColumnType::Varchar {
            if q.trim_values {
                v = expressions::trim(&v);
            }
            if q.empty_as_null {
                v = format!("NULLIF({v}, '')");
            }
        }
        v
    };
    format!("{} IS DISTINCT FROM {}", normalize(a), normalize(b))
}

struct Source {
    table: String,
    description: String,
    keys: Vec<String>,
    missing: Vec<String>,
}
impl Source {
    fn new(s: &SheetMeta, alias: &str, side: &str) -> Self {
        Self {
            table: format!(
                "{} {alias}",
                quote_ident(&WorkspaceManager::phys_table_name(&s.sheet_id))
            ),
            description: format!("{side}表「{}」", s.alias),
            keys: vec![],
            missing: vec![],
        }
    }

    fn push_key(&mut self, expr: String, ty: ColumnType) {
        self.missing.push(if ty == ColumnType::Varchar {
            format!("{expr} IS NULL OR {expr} = ''")
        } else {
            format!("{expr} IS NULL")
        });
        self.keys.push(expr);
    }

    fn preflight(&self, conn: &Connection, guard: &OperationGuard) -> GridResult<u64> {
        let table = &self.table;
        let name = &self.description;
        let keys = self.keys.join(", ");
        let missing = self.missing.join(" OR ");
        let (rows, empty): (u64, u64) = guard.run_query(conn, || {
            Ok(conn.query_row(
                &format!("SELECT count(*), count(*) FILTER (WHERE {missing}) FROM {table}"),
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })?;
        if empty > 0 {
            return Err(GridError::InvalidArgument(format!(
                "{name} 有 {empty} 行空主键，请先清洗空键"
            )));
        }
        let group = self
            .keys
            .iter()
            .map(|k| format!("CAST({k} AS VARCHAR)"))
            .collect::<Vec<_>>()
            .join(", ");
        let samples = guard.run_query(conn, || {
            let mut stmt = conn.prepare(&format!(
                "SELECT {group}, COUNT(*) AS cnt FROM {table}
                GROUP BY {keys} HAVING COUNT(*) > 1 ORDER BY cnt DESC LIMIT 5"
            ))?;
            let mut result = stmt.query([])?;
            let mut samples = vec![];
            while let Some(row) = result.next()? {
                let values = (0..self.keys.len())
                    .map(|i| row.get::<_, String>(i))
                    .collect::<duckdb::Result<Vec<_>>>()?;
                samples.push(format!(
                    "{values:?} ({} 次)",
                    row.get::<_, u64>(self.keys.len())?
                ));
            }
            Ok(samples)
        })?;
        if !samples.is_empty() {
            return Err(GridError::InvalidArgument(format!(
                "{name} 存在重复主键 {}，请增加复合键或先去重",
                samples.join("、")
            )));
        }
        Ok(rows)
    }
}

struct Plan {
    left: Source,
    right: Source,
    columns: Vec<ColumnMeta>,
    status_sql: String,
    output_sql: String,
}

fn plan(l: &SheetMeta, r: &SheetMeta, q: &SheetDiffRequest) -> GridResult<Plan> {
    let mut left = Source::new(l, "l", "左");
    let mut right = Source::new(r, "r", "右");
    let mut columns = vec![];
    let mut fields = vec![];
    let mut add = |name: &str, ty, expr: String| {
        let id = schema::insert_column(&mut columns, fields.len(), name, ty);
        fields.push(format!("{expr} AS {id}"));
    };
    add(
        "对账状态",
        ColumnType::Varchar,
        "CASE d.kind WHEN 0 THEN '有变更' WHEN 1 THEN '仅右表(新增)'
         WHEN 2 THEN '仅左表(删除)' ELSE '一致' END"
            .into(),
    );
    let mut on = vec![];
    for k in &q.keys {
        let a = column(l, &k.left_col_id)?;
        let b = column(r, &k.right_col_id)?;
        let ty = if q.cast_keys_as_text {
            ColumnType::Varchar
        } else if a.data_type == b.data_type {
            a.data_type
        } else {
            return Err(GridError::TypeValidation(format!(
                "主键「{}」与「{}」类型不同，请开启文本兼容或先转换类型",
                a.name, b.name
            )));
        };
        let x = key_expr("l", a, q);
        let y = key_expr("r", b, q);
        on.push(format!("{x} = {y}"));
        add(&a.name, ty, format!("COALESCE({x}, {y})"));
        left.push_key(x, ty);
        right.push_key(y, ty);
    }

    // Each pair owns one bit (at most 50). Keep raw values out of the status table.
    let mut bits = vec![];
    let mut labels = vec![];
    let mut values = vec![];
    let mut used_labels = std::collections::HashSet::new();
    for (i, c) in q.compare_cols.iter().enumerate() {
        let a = column(l, &c.left_col_id)?;
        let b = column(r, &c.right_col_id)?;
        if a.data_type != b.data_type {
            return Err(GridError::TypeValidation(format!(
                "比对列「{}」与「{}」类型不同，请先转换类型",
                a.name, b.name
            )));
        }
        let base_label = c
            .label
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&a.name);
        if base_label.contains('\0') {
            return Err(GridError::InvalidArgument("比对列名包含空字符".into()));
        }
        let mut unique_label = base_label.to_string();
        let mut suffix = 2usize;
        while !used_labels.insert(unique_label.to_ascii_lowercase()) {
            unique_label = format!("{base_label}_{suffix}");
            suffix += 1;
        }
        let x = format!("l.{}", quote_ident(&a.col_id));
        let y = format!("r.{}", quote_ident(&b.col_id));
        let diff = distinct(&x, &y, a.data_type, q);
        let bit = 1u64 << i;
        bits.push(format!("CASE WHEN {diff} THEN {bit}::BIGINT ELSE 0 END"));
        labels.push(format!(
            "CASE WHEN (d.mask & {bit}::BIGINT) <> 0 THEN {} END",
            quote_str(&unique_label)
        ));
        values.push((format!("{unique_label}_左"), a.data_type, x));
        values.push((format!("{unique_label}_右"), b.data_type, y));
    }
    let (mask, changes) = if bits.is_empty() {
        ("0::BIGINT".into(), "''".into())
    } else {
        (
            bits.join(" + "),
            format!(
                "CASE WHEN d.kind=0 THEN concat_ws(', ', {}) ELSE '' END",
                labels.join(", ")
            ),
        )
    };
    add("变更字段", ColumnType::Varchar, changes);
    for (name, ty, expr) in values {
        add(&name, ty, expr);
    }
    let status_sql = format!(
        "SELECT *, CASE WHEN lid IS NULL THEN 1 WHEN rid IS NULL THEN 2
         WHEN mask <> 0 THEN 0 ELSE 3 END AS kind FROM (
             SELECT l.__rid AS lid, r.__rid AS rid, {mask} AS mask
             FROM {} FULL OUTER JOIN {} ON {}
         ) matched",
        left.table,
        right.table,
        on.join(" AND ")
    );
    let filter = if q.only_differences {
        "WHERE kind <> 3"
    } else {
        ""
    };
    let output_sql = format!(
        "SELECT d.__rid, {} FROM (
        SELECT (row_number() OVER (ORDER BY kind, lid, rid)-1)::BIGINT AS __rid, *
        FROM diff_status {filter}) d
        LEFT JOIN {} ON d.lid=l.__rid LEFT JOIN {} ON d.rid=r.__rid ORDER BY d.__rid",
        fields.join(", "),
        left.table,
        right.table
    );
    Ok(Plan {
        left,
        right,
        columns,
        status_sql,
        output_sql,
    })
}

struct Counts {
    left: u64,
    right: u64,
    added: u64,
    removed: u64,
    changed: u64,
    unchanged: u64,
    output: u64,
}

impl Plan {
    fn compute(
        &self,
        conn: &Connection,
        guard: &OperationGuard,
        stage: &str,
        only_diff: bool,
        progress: &dyn Fn(&str, f64, &str),
    ) -> GridResult<Counts> {
        guard.check()?;
        let tx = conn.unchecked_transaction()?;
        progress("preflight_left", 15.0, "检查左表主键");
        let left = self.left.preflight(&tx, guard)?;
        progress("preflight_right", 30.0, "检查右表主键");
        let right = self.right.preflight(&tx, guard)?;
        progress("compare", 45.0, "匹配主键并比对字段");
        guard.run_query(&tx, || {
            tx.execute_batch(&format!(
                "CREATE TEMP TABLE diff_status AS {}",
                self.status_sql
            ))?;
            Ok(())
        })?;
        let (changed, added, removed, unchanged): (u64, u64, u64, u64) =
            guard.run_query(&tx, || {
                Ok(tx.query_row(
                    "SELECT count(*) FILTER (WHERE kind=0),count(*) FILTER (WHERE kind=1),
             count(*) FILTER (WHERE kind=2),count(*) FILTER (WHERE kind=3) FROM diff_status",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )?)
            })?;
        if left != removed + changed + unchanged || right != added + changed + unchanged {
            return Err(GridError::Internal("对账状态计数与源表行数不符".into()));
        }
        let output = added + removed + changed + if only_diff { 0 } else { unchanged };
        materialize::check_row_limit(output)?;
        progress("materialize", 75.0, "生成并排对账结果");
        guard.run_query(&tx, || {
            tx.execute_batch(&format!("CREATE TABLE {stage} AS {}", self.output_sql))?;
            Ok(())
        })?;
        let actual: u64 = guard.run_query(&tx, || {
            Ok(tx.query_row(&format!("SELECT count(*) FROM {stage}"), [], |r| r.get(0))?)
        })?;
        materialize::check_row_limit(actual)?;
        if actual != output {
            return Err(GridError::Internal("对账结果行数与统计不符".into()));
        }
        guard.check()?;
        tx.commit()?;
        Ok(Counts {
            left,
            right,
            added,
            removed,
            changed,
            unchanged,
            output,
        })
    }
}

pub fn run_sheet_diff(
    ws: &WorkspaceManager,
    guard: &OperationGuard,
    q: SheetDiffRequest,
    progress: &dyn Fn(&str, f64, &str),
) -> GridResult<SheetDiffResult> {
    let start = Instant::now();
    progress("snapshot", 5.0, "准备左右表");
    guard.check()?;
    validate(&q)?;
    let (snapshot, plan) =
        Snapshot::capture_checked(ws, &[&q.left_sheet_id, &q.right_sheet_id], |s| {
            plan(&s[0], &s[1], &q)
        })?;
    let desired = q
        .output_sheet_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| {
            format!(
                "{}_vs_{}",
                snapshot.sheets[0].alias, snapshot.sheets[1].alias
            )
        });
    let mut stage = TempTableGuard::new(
        &snapshot.conn,
        format!("__g21_stage_{}", Uuid::new_v4().simple()),
    );
    let result = plan.compute(
        &snapshot.conn,
        guard,
        stage.name(),
        q.only_differences,
        progress,
    );
    guard.check()?;
    progress("verify", 95.0, "核对两表版本并发布");
    let mut inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;
    guard.check()?;
    snapshot.verify(&inner)?;
    let counts = result?;
    let sheet = materialize::publish_new(
        &mut inner,
        &desired,
        plan.columns,
        counts.output,
        &mut stage,
        guard,
    )?;
    Ok(SheetDiffResult {
        sheet,
        left_rows: counts.left,
        right_rows: counts.right,
        added_rows: counts.added,
        removed_rows: counts.removed,
        changed_rows: counts.changed,
        unchanged_rows: counts.unchanged,
        output_rows: counts.output,
        elapsed_ms: start.elapsed().as_secs_f64() * 1000.0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request() -> SheetDiffRequest {
        serde_json::from_value(serde_json::json!({
            "leftSheetId":"l","rightSheetId":"r",
            "keys":[{"leftColId":"a","rightColId":"b"}],
            "compareCols":[],"castKeysAsText":false,"trimValues":false,
            "emptyAsNull":false,"onlyDifferences":true
        }))
        .unwrap()
    }

    #[test]
    fn contract_and_tolerances() {
        let mut q = request();
        assert!(!q.trim_keys);
        assert_eq!(
            serde_json::to_value(&q).unwrap()["keys"][0]["rightColId"],
            "b"
        );
        for bad in [-1.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            q.float_abs_tolerance = Some(bad);
            assert!(validate(&q).is_err());
            q.float_abs_tolerance = Some(0.0);
            q.float_rel_tolerance = Some(bad);
            assert!(validate(&q).is_err());
            q.float_rel_tolerance = None;
        }
        validate(&q).unwrap();
    }

    #[test]
    fn sheet_key_and_pair_constraints() {
        let mut q = request();
        q.right_sheet_id = q.left_sheet_id.clone();
        assert!(matches!(validate(&q), Err(GridError::InvalidArgument(_))));
        let mut q = request();
        q.keys.clear();
        assert!(validate(&q).is_err());
        for i in 0..6 {
            q.keys.push(DiffKeyPair {
                left_col_id: format!("a{i}"),
                right_col_id: format!("b{i}"),
            });
            assert_eq!(validate(&q).is_ok(), i < 5);
        }
        q.keys.pop();
        q.keys[1].left_col_id = "a0".into();
        assert!(validate(&q).is_err());
        q.keys[1].left_col_id = "a1".into();
        q.keys[1].right_col_id = "b0".into();
        assert!(validate(&q).is_err());
        let mut q = request();
        q.compare_cols = vec![
            DiffCompareCol {
                left_col_id: "x".into(),
                right_col_id: "y".into(),
                label: None
            };
            51
        ];
        assert!(validate(&q).is_err());
        q.compare_cols.pop();
        validate(&q).unwrap();
        q.compare_cols[0].right_col_id = "b".into();
        assert!(validate(&q).is_err());
    }
}
