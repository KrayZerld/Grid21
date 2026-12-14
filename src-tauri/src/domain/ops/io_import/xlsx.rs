use calamine::{open_workbook_auto, Data, Reader, Sheets};
use chrono::NaiveTime;
use uuid::Uuid;

use crate::domain::core::error::{GridError, GridResult};
use crate::domain::core::types::{quote_ident, ColumnMeta, ColumnType, ImportSpec, SheetMeta};
use crate::domain::core::workspace::{TempTableGuard, WorkspaceManager};

use super::{commit_staged_sheet_atomic, ensure_unique_col_names, StagedSheetCommit};

pub(super) fn cell_data_to_string(cell: &Data) -> Option<String> {
    match cell {
        Data::Empty => None,
        Data::String(s) => {
            if s.is_empty() {
                None
            } else {
                Some(s.clone())
            }
        }
        Data::Int(i) => Some(i.to_string()),
        Data::Float(f) => {
            if f.fract() == 0.0 && f.abs() < 9_007_199_254_740_992.0 {
                Some(format!("{:.0}", f))
            } else {
                Some(f.to_string())
            }
        }
        Data::Bool(b) => Some(if *b { "true" } else { "false" }.to_string()),
        Data::DateTime(dt) => {
            if let Some(dur) = dt.is_duration().then(|| dt.as_duration()).flatten() {
                let total_secs = dur.num_seconds();
                let sign = if total_secs < 0 { "-" } else { "" };
                let abs_secs = total_secs.unsigned_abs();
                let hours = abs_secs / 3600;
                let mins = (abs_secs % 3600) / 60;
                let secs = abs_secs % 60;
                return Some(format!("{}{:02}:{:02}:{:02}", sign, hours, mins, secs));
            }
            if let Some(naive) = dt.as_datetime() {
                let serial = dt.as_f64();
                if (0.0..1.0).contains(&serial) {
                    Some(naive.time().format("%H:%M:%S").to_string())
                } else if naive.time() == NaiveTime::MIN {
                    Some(naive.date().format("%Y-%m-%d").to_string())
                } else {
                    Some(naive.format("%Y-%m-%d %H:%M:%S").to_string())
                }
            } else {
                Some(dt.as_f64().to_string())
            }
        }
        Data::DateTimeIso(s) => {
            let trimmed = s.trim();
            if let Some(date_only) = trimmed
                .strip_suffix("T00:00:00")
                .or_else(|| trimmed.strip_suffix("T00:00:00.000"))
                .or_else(|| trimmed.strip_suffix("T00:00:00Z"))
            {
                Some(date_only.to_string())
            } else {
                Some(trimmed.replace('T', " "))
            }
        }
        Data::DurationIso(s) => Some(s.clone()),
        Data::Error(e) => Some(format!("#ERR:{:?}", e)),
    }
}

/// 复用单个打开的工作簿句柄导入全部非空 Sheet，彻底消除重复解压 .xlsx N+1 次
pub(super) fn import_xlsx_all_sheets<F>(
    ws: &WorkspaceManager,
    file_path: &str,
    on_progress: &mut F,
) -> GridResult<Vec<SheetMeta>>
where
    F: FnMut(&str, Option<f64>, &str),
{
    on_progress("open", Some(10.0), "正在解析 Excel 工作簿结构...");
    let mut workbook =
        open_workbook_auto(file_path).map_err(|e| GridError::XlsxRead(e.to_string()))?;
    let sheet_names = workbook.sheet_names().to_vec();

    if sheet_names.is_empty() {
        return Err(GridError::XlsxRead("Excel 文件中没有任何表".into()));
    }

    let mut metas = Vec::new();
    let total_sheets = sheet_names.len();
    for (idx, sname) in sheet_names.iter().enumerate() {
        let spec = ImportSpec {
            source_path: file_path.to_string(),
            format: "xlsx".to_string(),
            encoding: "utf8".to_string(),
            delimiter: ",".to_string(),
            has_header: true,
            skip_rows: 0,
            ignore_errors: false,
            sheet_name: Some(sname.clone()),
        };
        let base_pct = 15.0 + (idx as f64 / total_sheets as f64) * 80.0;
        on_progress(
            "xlsx_sheet",
            Some(base_pct),
            &format!("正在导入 Sheet ({}/{}): {}", idx + 1, total_sheets, sname),
        );
        match import_xlsx_from_workbook(ws, &mut workbook, &spec, None, on_progress) {
            Ok(Some(meta)) => metas.push(meta),
            Ok(None) => continue, // 跳过空 Sheet
            Err(e) => return Err(e),
        }
    }

    if metas.is_empty() {
        return Err(GridError::XlsxRead("Excel 中所有表均为空".into()));
    }
    on_progress("done", Some(100.0), "Excel 全部表导入完成");
    Ok(metas)
}

pub fn import_xlsx_single_sheet<F>(
    ws: &WorkspaceManager,
    spec: &ImportSpec,
    reload_target: Option<(&str, u64)>,
    on_progress: &mut F,
) -> GridResult<Option<SheetMeta>>
where
    F: FnMut(&str, Option<f64>, &str),
{
    let mut workbook =
        open_workbook_auto(&spec.source_path).map_err(|e| GridError::XlsxRead(e.to_string()))?;
    import_xlsx_from_workbook(ws, &mut workbook, spec, reload_target, on_progress)
}

fn import_xlsx_from_workbook<F, RS>(
    ws: &WorkspaceManager,
    workbook: &mut Sheets<RS>,
    spec: &ImportSpec,
    reload_target: Option<(&str, u64)>,
    on_progress: &mut F,
) -> GridResult<Option<SheetMeta>>
where
    F: FnMut(&str, Option<f64>, &str),
    RS: std::io::Read + std::io::Seek,
{
    let target_name = spec
        .sheet_name
        .clone()
        .or_else(|| workbook.sheet_names().first().cloned())
        .ok_or_else(|| GridError::XlsxRead("找不到目标表".into()))?;

    let range = workbook
        .worksheet_range(&target_name)
        .map_err(|e| GridError::XlsxRead(e.to_string()))?;

    let mut iter = range.rows().skip(spec.skip_rows);
    let Some(first_row) = iter.next() else {
        return Ok(None);
    };
    let col_count = first_row.len();
    if col_count == 0 {
        return Ok(None);
    }

    let (raw_headers, first_data_row): (Vec<String>, Option<&[Data]>) = if spec.has_header {
        let hdrs = first_row
            .iter()
            .map(|c| cell_data_to_string(c).unwrap_or_default())
            .collect();
        (hdrs, None)
    } else {
        let hdrs = (0..col_count).map(|i| (i + 1).to_string()).collect();
        (hdrs, Some(first_row))
    };

    let display_names = ensure_unique_col_names(raw_headers);
    let columns: Vec<ColumnMeta> = display_names
        .iter()
        .enumerate()
        .map(|(i, name)| ColumnMeta {
            col_id: format!("c{}", i),
            name: name.clone(),
            data_type: ColumnType::Varchar,
            width: 140.0,
        })
        .collect();

    // 独立连接无锁建暂存物理表 + 复用单行 Value 缓冲消除三重堆分配
    let work_conn = {
        let inner = ws
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        inner.conn.try_clone()?
    };

    let staged_phys = format!("__phys_xlsx_{}", &Uuid::new_v4().simple().to_string()[..10]);
    let mut phys_guard = TempTableGuard::new(&work_conn, staged_phys);

    let mut col_defs = Vec::with_capacity(columns.len() + 1);
    col_defs.push("__rid BIGINT".to_string());
    for c in &columns {
        col_defs.push(format!("{} VARCHAR", quote_ident(&c.col_id)));
    }

    work_conn.execute_batch(&format!(
        "CREATE TABLE {phys} ({defs});",
        phys = quote_ident(phys_guard.name()),
        defs = col_defs.join(", ")
    ))?;

    let mut total_rows = 0u64;
    {
        let mut appender = work_conn.appender(phys_guard.name())?;
        let mut row_vals: Vec<duckdb::types::Value> = Vec::with_capacity(col_count + 1);

        let mut append_slice = |rid: u64, row_slice: &[Data]| -> GridResult<()> {
            row_vals.clear();
            row_vals.push(duckdb::types::Value::BigInt(rid as i64));
            for idx in 0..col_count {
                match row_slice.get(idx).and_then(cell_data_to_string) {
                    Some(s) => row_vals.push(duckdb::types::Value::Text(s)),
                    None => row_vals.push(duckdb::types::Value::Null),
                }
            }
            let refs: Vec<&dyn duckdb::ToSql> =
                row_vals.iter().map(|v| v as &dyn duckdb::ToSql).collect();
            appender.append_row(refs.as_slice())?;
            Ok(())
        };

        if let Some(first_vals) = first_data_row {
            append_slice(total_rows, first_vals)?;
            total_rows += 1;
        }

        for r in iter {
            append_slice(total_rows, r)?;
            total_rows += 1;
            if total_rows.is_multiple_of(50_000) {
                on_progress(
                    "xlsx_rows",
                    None,
                    &format!("Sheet {} 已写入 {} 行...", target_name, total_rows),
                );
            }
        }
        appender.flush()?;
    }

    let mut inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;

    let meta = commit_staged_sheet_atomic(
        &mut inner,
        &mut phys_guard,
        StagedSheetCommit {
            reload_target,
            desired_alias: &target_name,
            columns,
            total_rows,
            import_spec: Some(spec.clone()),
            import_warnings: Vec::new(),
        },
    )?;
    Ok(Some(meta))
}
