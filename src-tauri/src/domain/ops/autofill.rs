use std::sync::OnceLock;

use chrono::{Datelike, Duration, NaiveDate};
use regex::Regex;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::domain::core::delta::{read_current_col_range, CellChange, UndoEntry};
use crate::domain::core::error::{GridError, GridResult};
use crate::domain::core::types::{quote_ident, quote_str, ColumnMeta, ColumnType, SheetMeta};
use crate::domain::core::workspace::{TempTableGuard, WorkspaceManager};

pub use crate::domain::ops::formula::translate_column_formula;

pub const DELTA_AUTOFILL_THRESHOLD: u64 = 5_000;
const MAX_PATTERN_SAMPLES: u64 = 1_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutofillRequest {
    pub expected_revision: u64,
    pub sheet_id: String,
    pub col_id: String,
    pub source_start_row: u64,
    pub source_end_row: u64,
    /// 若为 None，表示双击填充柄，后端自动填充至最大行（total_rows - 1）
    pub target_end_row: Option<u64>,
    /// 单格拖拽时按住 Ctrl 可强制 +1 递增
    pub force_increment: bool,
    /// 若源单元格刚由一次性列级表达式算出（如 =[单价]*[数量]），由前端传入该表达式
    pub formula_expr: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyColumnFormulaRequest {
    pub expected_revision: u64,
    pub sheet_id: String,
    pub col_id: String,
    pub formula_expr: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutofillResult {
    pub sheet: SheetMeta,
    pub filled_rows: u64,
    pub pattern_desc: String,
    pub used_vectorized_sql: bool,
    pub elapsed_ms: f64,
}

#[derive(Debug, Clone)]
enum FillPattern {
    Formula(String),
    CopyCycle,
    NumericInt {
        base: i64,
        step: i64,
    },
    NumericFloat {
        base: f64,
        step: f64,
        decimals: usize,
    },
    PrefixNumber {
        prefix: String,
        suffix: String,
        base: i64,
        step: i64,
        width: usize,
    },
    DateDays {
        base: NaiveDate,
        step_days: i64,
    },
    DateMonths {
        base: NaiveDate,
        step_months: i32,
    },
}

fn parse_prefix_number(s: &str) -> Option<(String, i64, usize, String)> {
    static PREFIX_NUM_RE: OnceLock<Regex> = OnceLock::new();
    let re = PREFIX_NUM_RE
        .get_or_init(|| Regex::new(r"^(.*?)(\d+)(\D*)$").expect("valid prefix number regex"));
    let caps = re.captures(s)?;
    let prefix = caps.get(1)?.as_str().to_string();
    let num_str = caps.get(2)?.as_str();
    let suffix = caps.get(3)?.as_str().to_string();
    let val = num_str.parse::<i64>().ok()?;
    let width = if num_str.starts_with('0') && num_str.len() > 1 {
        num_str.len()
    } else {
        0
    };
    Some((prefix, val, width, suffix))
}

fn count_decimals(s: &str) -> usize {
    let (mantissa, exponent) = s
        .trim()
        .split_once(['e', 'E'])
        .map_or((s.trim(), 0), |(m, e)| (m, e.parse::<i32>().unwrap_or(0)));
    let fraction = mantissa.split_once('.').map_or(0, |(_, d)| d.len());
    fraction.saturating_add_signed(-(exponent as isize))
}

fn detect_pattern(
    samples: &[Option<String>],
    force_increment: bool,
    formula_expr: Option<&str>,
    columns: &[ColumnMeta],
) -> GridResult<(FillPattern, String)> {
    if let Some(expr) = formula_expr.filter(|s| s.trim().starts_with('=')) {
        let sql = translate_column_formula(expr, columns)?;
        return Ok((
            FillPattern::Formula(sql),
            format!("列级公式 {}", expr.trim()),
        ));
    }

    if samples.is_empty() {
        return Ok((FillPattern::CopyCycle, "空值填充".into()));
    }

    if samples.len() == 1 {
        let Some(s) = samples[0]
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            return Ok((FillPattern::CopyCycle, "复制空值".into()));
        };
        if force_increment {
            if let Ok(v) = s.parse::<i64>() {
                return Ok((
                    FillPattern::NumericInt { base: v, step: 1 },
                    format!("整数递增 (+1，起值 {})", v),
                ));
            }
            if let Ok(d) = NaiveDate::parse_from_str(s, "%Y-%m-%d") {
                return Ok((
                    FillPattern::DateDays {
                        base: d,
                        step_days: 1,
                    },
                    format!("按天递增 (+1天，起值 {})", d),
                ));
            }
            if let Some((prefix, val, width, suffix)) = parse_prefix_number(s) {
                return Ok((
                    FillPattern::PrefixNumber {
                        prefix: prefix.clone(),
                        suffix: suffix.clone(),
                        base: val,
                        step: 1,
                        width,
                    },
                    format!("编号递增 ({}{}...)", prefix, val),
                ));
            }
        }
        return Ok((FillPattern::CopyCycle, format!("向下复制 \"{}\"", s)));
    }

    // 多格源区域规律识别：等差整数 -> 等差浮点 -> 日期序列 -> 前缀+数字 -> 循环复制
    let strs: Option<Vec<&str>> = samples
        .iter()
        .map(|o| o.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .collect();

    if let Some(strs) = strs {
        if strs.len() >= 2 {
            // 1. 等差整数（使用 checked_sub 防止溢出 Panic）
            if let Ok(ints) = strs
                .iter()
                .map(|s| s.parse::<i64>())
                .collect::<Result<Vec<_>, _>>()
            {
                if let Some(step) = ints[1].checked_sub(ints[0]) {
                    if ints
                        .windows(2)
                        .all(|w| w[1].checked_sub(w[0]) == Some(step))
                    {
                        return Ok((
                            FillPattern::NumericInt {
                                base: ints[0],
                                step,
                            },
                            format!("等差整数 (步长 {:+})", step),
                        ));
                    }
                }
            }

            // 2. 等差浮点
            if let Ok(floats) = strs
                .iter()
                .map(|s| s.parse::<f64>())
                .collect::<Result<Vec<_>, _>>()
            {
                if floats.iter().all(|f| f.is_finite()) {
                    let step = floats[1] - floats[0];
                    if step.is_finite()
                        && floats
                            .windows(2)
                            .all(|w| ((w[1] - w[0]) - step).abs() < 1e-9)
                    {
                        let decimals = strs.iter().map(|s| count_decimals(s)).max().unwrap_or(2);
                        return Ok((
                            FillPattern::NumericFloat {
                                base: floats[0],
                                step,
                                decimals: decimals.min(324),
                            },
                            format!("等差小数 (步长 {:+.*})", decimals.min(324), step),
                        ));
                    }
                }
            }

            // 3. 日期序列（按天或按整月）
            if let Ok(dates) = strs
                .iter()
                .map(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d"))
                .collect::<Result<Vec<_>, _>>()
            {
                let day_step = (dates[1] - dates[0]).num_days();
                if dates
                    .windows(2)
                    .all(|w| (w[1] - w[0]).num_days() == day_step)
                {
                    return Ok((
                        FillPattern::DateDays {
                            base: dates[0],
                            step_days: day_step,
                        },
                        format!("日期按天递增 ({:+} 天)", day_step),
                    ));
                }
                let m0 = dates[0]
                    .year()
                    .saturating_mul(12)
                    .saturating_add(dates[0].month0() as i32);
                let m1 = dates[1]
                    .year()
                    .saturating_mul(12)
                    .saturating_add(dates[1].month0() as i32);
                let month_step = m1.saturating_sub(m0);
                let same_day = dates.iter().all(|d| d.day() == dates[0].day());
                if same_day
                    && month_step != 0
                    && dates.windows(2).all(|w| {
                        let a = w[0]
                            .year()
                            .saturating_mul(12)
                            .saturating_add(w[0].month0() as i32);
                        let b = w[1]
                            .year()
                            .saturating_mul(12)
                            .saturating_add(w[1].month0() as i32);
                        b.saturating_sub(a) == month_step
                    })
                {
                    return Ok((
                        FillPattern::DateMonths {
                            base: dates[0],
                            step_months: month_step,
                        },
                        format!("日期按月递增 ({:+} 月)", month_step),
                    ));
                }
            }

            // 4. 前缀 + 数字后缀（如 ORD-001, ORD-002）
            if let Some(parsed) = strs
                .iter()
                .map(|s| parse_prefix_number(s))
                .collect::<Option<Vec<_>>>()
            {
                let p0 = &parsed[0].0;
                let s0 = &parsed[0].3;
                if let Some(step) = parsed[1].1.checked_sub(parsed[0].1) {
                    if parsed.iter().all(|(p, _, _, suf)| p == p0 && suf == s0)
                        && parsed
                            .windows(2)
                            .all(|w| w[1].1.checked_sub(w[0].1) == Some(step))
                    {
                        let width = parsed.iter().map(|(_, _, w, _)| *w).max().unwrap_or(0);
                        return Ok((
                            FillPattern::PrefixNumber {
                                prefix: p0.clone(),
                                suffix: s0.clone(),
                                base: parsed[0].1,
                                step,
                                width,
                            },
                            format!("文本编号递增 (步长 {:+})", step),
                        ));
                    }
                }
            }
        }
    }

    Ok((FillPattern::CopyCycle, "序列循环复制".into()))
}

fn add_months(base: NaiveDate, months: i32) -> Option<NaiveDate> {
    let base_m = base
        .year()
        .checked_mul(12)?
        .checked_add(base.month0() as i32)?;
    let total_m = base_m.checked_add(months)?;
    let year = total_m.div_euclid(12);
    let month = total_m.rem_euclid(12) as u32 + 1;
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0) => 29,
        _ => 28,
    };
    NaiveDate::from_ymd_opt(year, month, base.day().min(max_day))
}

fn eval_pattern_in_rust(
    pattern: &FillPattern,
    offset: u64,
    cycle: &[Option<String>],
) -> GridResult<Option<String>> {
    let offset_i64 = i64::try_from(offset)
        .map_err(|_| GridError::InvalidArgument("填充偏移超出整数范围".into()))?;
    match pattern {
        FillPattern::CopyCycle => {
            if cycle.is_empty() {
                return Err(GridError::Internal("自动填充源区域为空".into()));
            }
            Ok(cycle[(offset % cycle.len() as u64) as usize].clone())
        }
        FillPattern::NumericInt { base, step } => {
            let delta = offset_i64
                .checked_mul(*step)
                .ok_or_else(|| GridError::TypeValidation("自动填充整数序列发生溢出".into()))?;
            let val = base
                .checked_add(delta)
                .ok_or_else(|| GridError::TypeValidation("自动填充整数序列发生溢出".into()))?;
            Ok(Some(val.to_string()))
        }
        FillPattern::NumericFloat {
            base,
            step,
            decimals,
        } => {
            let v = base + (offset as f64) * step;
            if !v.is_finite() {
                return Err(GridError::TypeValidation("自动填充小数序列发生溢出".into()));
            }
            Ok(Some(format!("{:.*}", decimals, v)))
        }
        FillPattern::PrefixNumber {
            prefix,
            suffix,
            base,
            step,
            width,
        } => {
            let delta = offset_i64
                .checked_mul(*step)
                .ok_or_else(|| GridError::TypeValidation("自动填充编号序列发生溢出".into()))?;
            let v = base
                .checked_add(delta)
                .ok_or_else(|| GridError::TypeValidation("自动填充编号序列发生溢出".into()))?;
            let num_str = if *width > 0 && v >= 0 {
                format!("{:0width$}", v, width = *width)
            } else {
                v.to_string()
            };
            Ok(Some(format!("{}{}{}", prefix, num_str, suffix)))
        }
        FillPattern::DateDays { base, step_days } => {
            let days = offset_i64
                .checked_mul(*step_days)
                .ok_or_else(|| GridError::TypeValidation("自动填充日期天数发生溢出".into()))?;
            let dur = Duration::try_days(days)
                .ok_or_else(|| GridError::TypeValidation("自动填充日期超出范围".into()))?;
            let d = base
                .checked_add_signed(dur)
                .ok_or_else(|| GridError::TypeValidation("自动填充日期超出范围".into()))?;
            Ok(Some(d.format("%Y-%m-%d").to_string()))
        }
        FillPattern::DateMonths { base, step_months } => {
            let off_i32 = i32::try_from(offset)
                .map_err(|_| GridError::TypeValidation("自动填充月份偏移溢出".into()))?;
            let months = off_i32
                .checked_mul(*step_months)
                .ok_or_else(|| GridError::TypeValidation("自动填充月份偏移溢出".into()))?;
            let d = add_months(*base, months)
                .ok_or_else(|| GridError::TypeValidation("自动填充日期超出范围".into()))?;
            Ok(Some(d.format("%Y-%m-%d").to_string()))
        }
        FillPattern::Formula(_) => Ok(None),
    }
}

fn pattern_to_duckdb_expr(
    pattern: &FillPattern,
    src_start_rid: u64,
    target_type: ColumnType,
) -> String {
    let raw_expr = match pattern {
        FillPattern::Formula(sql) => format!("({})", sql),
        FillPattern::NumericInt { base, step } => {
            format!(
                "({}::BIGINT + (__rid - {}::BIGINT) * {}::BIGINT)",
                base, src_start_rid, step
            )
        }
        FillPattern::NumericFloat {
            base,
            step,
            decimals,
        } => {
            format!(
                "round({:?}::DOUBLE + (__rid - {})::DOUBLE * {:?}::DOUBLE, {})",
                base, src_start_rid, step, decimals
            )
        }
        FillPattern::PrefixNumber {
            prefix,
            suffix,
            base,
            step,
            width,
        } => {
            let num_expr = format!(
                "({}::BIGINT + (__rid - {}::BIGINT) * {}::BIGINT)",
                base, src_start_rid, step
            );
            // 修复 lpad 截断 Bug：仅当非负且实际位数 < width 时左补零，超过位宽（如 099 -> 1000）绝不截断
            let formatted = if *width > 0 {
                format!(
                    "(CASE WHEN ({n}) >= 0 AND length(CAST(({n}) AS VARCHAR)) < {w} \
                     THEN lpad(CAST(({n}) AS VARCHAR), {w}, '0') \
                     ELSE CAST(({n}) AS VARCHAR) END)",
                    n = num_expr,
                    w = width
                )
            } else {
                format!("CAST(({}) AS VARCHAR)", num_expr)
            };
            format!(
                "({} || {} || {})",
                quote_str(prefix),
                formatted,
                quote_str(suffix)
            )
        }
        FillPattern::DateDays { base, step_days } => {
            format!(
                "(DATE {} + CAST((__rid - {}) * {} AS INTEGER))",
                quote_str(&base.format("%Y-%m-%d").to_string()),
                src_start_rid,
                step_days
            )
        }
        FillPattern::DateMonths { base, step_months } => {
            format!(
                "(DATE {} + to_months(CAST((__rid - {}) * {} AS INTEGER)))",
                quote_str(&base.format("%Y-%m-%d").to_string()),
                src_start_rid,
                step_months
            )
        }
        FillPattern::CopyCycle => "__cycle_value".to_owned(),
    };

    format!("CAST(({}) AS {})", raw_expr, target_type.to_duckdb_sql())
}

/// 功能 4：百万行特化下拉自动填充（<= 5,000 行走两阶段原子 DeltaMap 可撤销；> 5,000 行向量化 SQL 一步更新）
pub fn run_autofill(ws: &WorkspaceManager, req: AutofillRequest) -> GridResult<AutofillResult> {
    let t0 = std::time::Instant::now();
    let mut inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;

    inner.verify_revision(&req.sheet_id, req.expected_revision)?;
    let meta = inner
        .sheets
        .iter()
        .find(|s| s.sheet_id == req.sheet_id)
        .cloned()
        .ok_or_else(|| GridError::SheetNotFound(req.sheet_id.clone()))?;
    WorkspaceManager::ensure_no_active_view(&meta, "下拉自动填充")?;

    if meta.total_rows == 0 {
        return Err(GridError::InvalidArgument("当前表没有任何数据行".into()));
    }

    let col = meta
        .columns
        .iter()
        .find(|c| c.col_id == req.col_id)
        .cloned()
        .ok_or_else(|| GridError::ColumnNotFound(req.col_id.clone()))?;

    let max_row = meta.total_rows - 1;
    let src_start = req.source_start_row.min(req.source_end_row).min(max_row);
    let src_end = req.source_start_row.max(req.source_end_row).min(max_row);
    let fill_start = src_end.saturating_add(1);
    let fill_end = req.target_end_row.unwrap_or(max_row).min(max_row);

    if fill_start > fill_end {
        return Ok(AutofillResult {
            sheet: meta,
            filled_rows: 0,
            pattern_desc: "目标区域为空，无需填充".into(),
            used_vectorized_sql: false,
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        });
    }

    let phys = WorkspaceManager::phys_table_name(&req.sheet_id);
    // 最多读取 1,000 行用于模式识别，循环周期始终由源区边界决定。
    let sample_end = src_end.min(src_start.saturating_add(MAX_PATTERN_SAMPLES - 1));
    let samples: Vec<Option<String>> = {
        let inner_ref = &mut *inner;
        let delta = inner_ref.deltas.entry(req.sheet_id.clone()).or_default();
        read_current_col_range(
            &inner_ref.conn,
            &phys,
            delta,
            &col.col_id,
            src_start,
            sample_end,
        )?
        .into_iter()
        .map(|(_, v)| v)
        .collect()
    };

    let (pattern, pattern_desc) = detect_pattern(
        &samples,
        req.force_increment,
        req.formula_expr.as_deref(),
        &meta.columns,
    )?;

    let filled_rows = fill_end - fill_start + 1;
    let is_formula = matches!(pattern, FillPattern::Formula(_));
    let use_sql = filled_rows > DELTA_AUTOFILL_THRESHOLD || is_formula;

    let cycle_len = src_end - src_start + 1;
    if !use_sql {
        // 目标紧接源区，只需读取最多一个周期且不超过目标长度。
        let cycle = if matches!(pattern, FillPattern::CopyCycle) && cycle_len > MAX_PATTERN_SAMPLES
        {
            read_current_col_range(
                &inner.conn,
                &phys,
                &inner.deltas[&req.sheet_id],
                &col.col_id,
                src_start,
                src_start + filled_rows.min(cycle_len) - 1,
            )?
            .into_iter()
            .map(|(_, value)| value)
            .collect()
        } else {
            samples
        };
        // Phase A：单条批量查旧值 + 全量校验新值（绝不边校验边污染 delta.pending）
        let existing_rows = {
            let inner_ref = &mut *inner;
            let delta = inner_ref.deltas.entry(req.sheet_id.clone()).or_default();
            read_current_col_range(
                &inner_ref.conn,
                &phys,
                delta,
                &col.col_id,
                fill_start,
                fill_end,
            )?
        };
        if existing_rows.len() as u64 != filled_rows {
            return Err(GridError::Internal(
                "自动填充目标行范围与物理表不一致".into(),
            ));
        }

        let mut changes = Vec::with_capacity(filled_rows as usize);
        for (rid, old_val) in existing_rows {
            let offset = if matches!(pattern, FillPattern::CopyCycle) {
                rid - fill_start
            } else {
                rid - src_start
            };
            let raw_val = eval_pattern_in_rust(&pattern, offset, &cycle)?;
            let validated = col.data_type.validate_input(&raw_val)?;
            changes.push(CellChange {
                orig_rid: rid,
                col_id: col.col_id.clone(),
                old_val,
                new_val: validated,
            });
        }

        // Phase B：全部校验通过后一次性原子提交到 DeltaMap 和 Undo 栈
        {
            let delta = inner.deltas.entry(req.sheet_id.clone()).or_default();
            for ch in &changes {
                delta.set_override(ch.orig_rid, ch.col_id.clone(), ch.new_val.clone());
            }
            delta.push_undo(UndoEntry::CellBatch(changes));
        }
        if let Some(m) = inner.sheets.iter_mut().find(|s| s.sheet_id == req.sheet_id) {
            m.is_dirty = true;
        }
        inner.bump_revision(&req.sheet_id);
        WorkspaceManager::sync_undo_flags(&mut inner, &req.sheet_id);
    } else {
        // 百万行向量化路径（或列级表达式）：短锁 Flush + 克隆独立连接无锁重建暂存表 + 乐观修订号事务原子切换
        WorkspaceManager::flush_sheet_inner(&mut inner, &req.sheet_id)?;
        let src_rev = inner.sheet_revision(&req.sheet_id);
        let work_conn = inner.conn.try_clone()?;
        drop(inner);

        let expr_sql = pattern_to_duckdb_expr(&pattern, src_start, col.data_type);
        let mut select_cols = Vec::with_capacity(meta.columns.len() + 1);
        select_cols.push("__rid".to_string());
        for c in &meta.columns {
            let cid = quote_ident(&c.col_id);
            if c.col_id == col.col_id {
                select_cols.push(format!(
                    "CASE WHEN __rid BETWEEN {s} AND {e} THEN {expr} ELSE {cid} END AS {cid}",
                    s = fill_start,
                    e = fill_end,
                    expr = expr_sql,
                    cid = cid
                ));
            } else {
                select_cols.push(cid);
            }
        }

        let stage_tbl = format!(
            "__g21_afstage_{}",
            &Uuid::new_v4().simple().to_string()[..10]
        );
        let mut stage_guard = TempTableGuard::new(&work_conn, stage_tbl);
        let join = if matches!(pattern, FillPattern::CopyCycle) {
            format!(
                " LEFT JOIN (
                    SELECT __rid AS __cycle_id, {} AS __cycle_value FROM {}
                    WHERE __rid BETWEEN {src_start} AND {src_end}
                 ) src ON src.__cycle_id = CASE WHEN __rid BETWEEN {fill_start} AND {fill_end}
                     THEN {src_start} + ((__rid - {fill_start}) % {cycle_len}) END",
                quote_ident(&col.col_id),
                quote_ident(&phys)
            )
        } else {
            String::new()
        };
        let build_sql = format!(
            "CREATE TABLE {stage} AS SELECT {cols} FROM {phys}{join};",
            stage = quote_ident(stage_guard.name()),
            cols = select_cols.join(", "),
            phys = quote_ident(&phys)
        );
        if let Err(e) = work_conn.execute_batch(&build_sql) {
            let err_msg = e.to_string();
            let lower = err_msg.to_ascii_lowercase();
            if lower.contains("conversion")
                || lower.contains("cast")
                || lower.contains("out of range")
                || lower.contains("binder")
            {
                return Err(GridError::TypeValidation(format!(
                    "向量化自动填充失败（请检查源列与目标列类型是否匹配）: {}",
                    err_msg
                )));
            }
            return Err(GridError::DuckDb(e));
        }

        let mut inner = ws
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        inner.verify_revision(&req.sheet_id, src_rev)?;
        let idx = inner
            .sheets
            .iter()
            .position(|s| s.sheet_id == req.sheet_id)
            .ok_or_else(|| GridError::SheetNotFound(req.sheet_id.clone()))?;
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
        if let Some(d) = inner.deltas.get_mut(&req.sheet_id) {
            d.pending.clear();
            d.clear_history();
        }
        inner.bump_revision(&req.sheet_id);
        WorkspaceManager::sync_undo_flags(&mut inner, &req.sheet_id);

        return Ok(AutofillResult {
            sheet: candidate,
            filled_rows,
            pattern_desc,
            used_vectorized_sql: true,
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        });
    }

    let updated = inner
        .sheets
        .iter()
        .find(|s| s.sheet_id == req.sheet_id)
        .cloned()
        .ok_or_else(|| GridError::SheetNotFound(req.sheet_id))?;

    Ok(AutofillResult {
        sheet: updated,
        filled_rows,
        pattern_desc,
        used_vectorized_sql: use_sql,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    })
}

/// 整列公式一步向量化计算（无论光标在哪一行，直接覆写目标列第 0 行至末尾）
pub fn apply_column_formula(
    ws: &WorkspaceManager,
    req: ApplyColumnFormulaRequest,
) -> GridResult<AutofillResult> {
    let t0 = std::time::Instant::now();
    let trimmed = req.formula_expr.trim();
    if !trimmed.starts_with('=') || trimmed.len() <= 1 {
        return Err(GridError::InvalidArgument(
            "列级公式必须以 '=' 开头且不能为空".into(),
        ));
    }

    let (meta, col, phys, src_rev, work_conn, expr_sql) = {
        let mut inner = ws
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;

        inner.verify_revision(&req.sheet_id, req.expected_revision)?;
        let meta = inner
            .sheets
            .iter()
            .find(|s| s.sheet_id == req.sheet_id)
            .cloned()
            .ok_or_else(|| GridError::SheetNotFound(req.sheet_id.clone()))?;
        WorkspaceManager::ensure_no_active_view(&meta, "列级公式整列计算")?;

        if meta.total_rows == 0 {
            return Err(GridError::InvalidArgument("当前表没有任何数据行".into()));
        }

        let col = meta
            .columns
            .iter()
            .find(|c| c.col_id == req.col_id)
            .cloned()
            .ok_or_else(|| GridError::ColumnNotFound(req.col_id.clone()))?;

        let sql_body = translate_column_formula(trimmed, &meta.columns)?;
        WorkspaceManager::flush_sheet_inner(&mut inner, &req.sheet_id)?;
        let src_rev = inner.sheet_revision(&req.sheet_id);
        let work_conn = inner.conn.try_clone()?;
        let phys = WorkspaceManager::phys_table_name(&req.sheet_id);
        (meta, col, phys, src_rev, work_conn, sql_body)
    };

    let cast_expr = format!("CAST(({}) AS {})", expr_sql, col.data_type.to_duckdb_sql());
    let mut select_cols = Vec::with_capacity(meta.columns.len() + 1);
    select_cols.push("__rid".to_string());
    for c in &meta.columns {
        let cid = quote_ident(&c.col_id);
        if c.col_id == col.col_id {
            select_cols.push(format!("{expr} AS {cid}", expr = cast_expr, cid = cid));
        } else {
            select_cols.push(cid);
        }
    }

    let stage_tbl = format!(
        "__g21_fmstage_{}",
        &Uuid::new_v4().simple().to_string()[..10]
    );
    let mut stage_guard = TempTableGuard::new(&work_conn, stage_tbl);
    let build_sql = format!(
        "CREATE TABLE {stage} AS SELECT {cols} FROM {phys};",
        stage = quote_ident(stage_guard.name()),
        cols = select_cols.join(", "),
        phys = quote_ident(&phys)
    );
    if let Err(e) = work_conn.execute_batch(&build_sql) {
        let err_msg = e.to_string();
        let lower = err_msg.to_ascii_lowercase();
        if lower.contains("conversion")
            || lower.contains("cast")
            || lower.contains("out of range")
            || lower.contains("binder")
        {
            return Err(GridError::TypeValidation(format!(
                "列级公式求值失败（请检查引用列与目标列类型是否匹配）: {}",
                err_msg
            )));
        }
        return Err(GridError::DuckDb(e));
    }

    let mut inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;
    inner.verify_revision(&req.sheet_id, src_rev)?;
    let idx = inner
        .sheets
        .iter()
        .position(|s| s.sheet_id == req.sheet_id)
        .ok_or_else(|| GridError::SheetNotFound(req.sheet_id.clone()))?;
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
    if let Some(d) = inner.deltas.get_mut(&req.sheet_id) {
        d.pending.clear();
        d.clear_history();
    }
    inner.bump_revision(&req.sheet_id);
    WorkspaceManager::sync_undo_flags(&mut inner, &req.sheet_id);

    Ok(AutofillResult {
        sheet: candidate,
        filled_rows: meta.total_rows,
        pattern_desc: format!("列级公式 {}", trimmed),
        used_vectorized_sql: true,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    })
}

#[cfg(test)]
mod formula_column_tests {
    use super::*;
    use crate::domain::ops::structure::{self, CellEditInput};
    use crate::domain::ops::view;

    fn test_workspace() -> (tempfile::TempDir, WorkspaceManager) {
        let dir = tempfile::tempdir().unwrap();
        let session =
            crate::domain::core::session::SessionContext::create_in_root(dir.path()).unwrap();
        let ws = WorkspaceManager::new_with_paths(session, dir.path().join("config")).unwrap();
        (dir, ws)
    }

    #[test]
    fn scientific_scale() {
        assert_eq!(count_decimals("1e-3"), 3);
        assert_eq!(count_decimals("1.2E-3"), 4);
        assert_eq!(count_decimals("1.20e+5"), 0);
    }

    #[test]
    fn apply_column_formula_fills_entire_column_atomically() {
        let (_dir, ws) = test_workspace();
        let sheet = ws
            .create_blank_sheet(Some("calc"), Some(4), Some(3))
            .expect("create blank sheet");
        let c0 = sheet.columns[0].col_id.clone();
        let c1 = sheet.columns[1].col_id.clone();
        let c2 = sheet.columns[2].col_id.clone();

        let sheet = structure::rename_column(&ws, &sheet.sheet_id, &c0, "单价").unwrap();
        let sheet = structure::rename_column(&ws, &sheet.sheet_id, &c1, "数量").unwrap();
        let sheet = structure::rename_column(&ws, &sheet.sheet_id, &c2, "小计").unwrap();

        let vp = view::get_viewport(&ws, &sheet.sheet_id, 0, 4, 0, 3).unwrap();
        let edits = vec![
            CellEditInput {
                view_row: 0,
                col_id: c0.clone(),
                value: Some("10".into()),
            },
            CellEditInput {
                view_row: 1,
                col_id: c0.clone(),
                value: Some("20".into()),
            },
            CellEditInput {
                view_row: 2,
                col_id: c0.clone(),
                value: Some("30".into()),
            },
            CellEditInput {
                view_row: 3,
                col_id: c0.clone(),
                value: Some("40".into()),
            },
            CellEditInput {
                view_row: 0,
                col_id: c1.clone(),
                value: Some("2".into()),
            },
            CellEditInput {
                view_row: 1,
                col_id: c1.clone(),
                value: Some("3".into()),
            },
            CellEditInput {
                view_row: 2,
                col_id: c1.clone(),
                value: Some("4".into()),
            },
            CellEditInput {
                view_row: 3,
                col_id: c1.clone(),
                value: Some("5".into()),
            },
        ];
        structure::edit_cells(&ws, &sheet.sheet_id, vp.revision, edits).unwrap();
        structure::cast_column_apply(&ws, &sheet.sheet_id, &c0, ColumnType::Double, false).unwrap();
        structure::cast_column_apply(&ws, &sheet.sheet_id, &c1, ColumnType::BigInt, false).unwrap();
        structure::cast_column_apply(&ws, &sheet.sheet_id, &c2, ColumnType::Double, false).unwrap();

        let vp2 = view::get_viewport(&ws, &sheet.sheet_id, 0, 4, 0, 3).unwrap();
        let res = apply_column_formula(
            &ws,
            ApplyColumnFormulaRequest {
                expected_revision: vp2.revision,
                sheet_id: sheet.sheet_id.clone(),
                col_id: c2.clone(),
                formula_expr: "=[单价] * [数量]".into(),
            },
        )
        .expect("apply column formula");

        assert_eq!(res.filled_rows, 4);
        assert!(res.used_vectorized_sql);

        let vp3 = view::get_viewport(&ws, &sheet.sheet_id, 0, 4, 2, 1).unwrap();
        let vals: Vec<Option<String>> = vp3.cells.into_iter().map(|r| r[0].clone()).collect();
        assert_eq!(
            vals,
            vec![
                Some("20.0".into()),
                Some("60.0".into()),
                Some("120.0".into()),
                Some("200.0".into()),
            ]
        );
        ws.shutdown_cleanup();
    }

    #[test]
    fn apply_column_formula_rejects_active_view() {
        let (_dir, ws) = test_workspace();
        let sheet = ws
            .create_blank_sheet(Some("filtered"), Some(3), Some(2))
            .expect("create sheet");
        let c0 = sheet.columns[0].col_id.clone();
        let c1 = sheet.columns[1].col_id.clone();
        let sort = vec![crate::domain::core::types::SortSpec {
            col_id: c0.clone(),
            direction: "ASC".into(),
        }];
        view::apply_sort_filter(&ws, &sheet.sheet_id, sort, vec![]).unwrap();
        let vp = view::get_viewport(&ws, &sheet.sheet_id, 0, 3, 0, 2).unwrap();

        let err = apply_column_formula(
            &ws,
            ApplyColumnFormulaRequest {
                expected_revision: vp.revision,
                sheet_id: sheet.sheet_id.clone(),
                col_id: c1,
                formula_expr: "='ok'".into(),
            },
        )
        .expect_err("must reject active view");

        assert!(err.to_string().contains("筛选") || err.to_string().contains("排序"));
        ws.shutdown_cleanup();
    }
}
