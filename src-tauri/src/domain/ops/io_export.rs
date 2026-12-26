use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

use encoding_rs::GB18030;
use rust_xlsxwriter::{Format, Workbook};
use serde::{Deserialize, Serialize};
use tempfile::TempPath;
use uuid::Uuid;

use crate::domain::core::error::{GridError, GridResult};
use crate::domain::core::types::{
    quote_ident, quote_str, ColumnMeta, ColumnType, ExportConfig, ExportFieldConfig, SheetMeta,
};
use crate::domain::core::workspace::WorkspaceManager;

const MAX_EXCEL_COLS: usize = 16_384;
/// IEEE-754 f64 最大精确整数（2^53 - 1），超过此值的 BIGINT 必须以文本写出，防止 Excel 静默丢低位精度
const MAX_SAFE_EXCEL_INT: i64 = 9_007_199_254_740_991;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub output_files: Vec<String>,
    pub exported_rows: u64,
    pub elapsed_ms: f64,
}

/// 临时文件清理守卫：确保导出中途失败时自动清理未完成的临时文件，绝不覆盖损坏原目标文件
struct TempFileGuard {
    path: PathBuf,
    active: bool,
}

impl TempFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path, active: true }
    }

    fn path(&self) -> &Path {
        &self.path
    }

    fn commit_to(mut self, dest: &Path) -> GridResult<()> {
        fs::rename(&self.path, dest)?;
        self.active = false;
        Ok(())
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if self.active {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn make_temp_sibling(dest: &Path, ext_hint: &str) -> PathBuf {
    let parent = dest.parent().unwrap_or_else(|| Path::new("."));
    let stem = dest
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("export");
    parent.join(format!(
        ".{}.{}.tmp.{}",
        stem,
        &Uuid::new_v4().simple().to_string()[..8],
        ext_hint
    ))
}

fn part_path(base: &Path, index: u64) -> PathBuf {
    let stem = base
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("export");
    let ext = base.extension().and_then(|s| s.to_str()).unwrap_or("xlsx");
    base.with_file_name(format!("{stem}_part{index}.{ext}"))
}

fn part_conflict(index: u64) -> GridError {
    GridError::XlsxWrite(format!(
        "第 {index} 个分片已存在，请更换文件名或选择其他目录"
    ))
}

fn stage_workbook(wb: &mut Workbook, dest: &Path) -> GridResult<TempPath> {
    let dir = dest
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let tmp = tempfile::Builder::new()
        .prefix(".grid21-")
        .suffix(".tmp.xlsx")
        .tempfile_in(dir)?
        .into_temp_path();
    wb.save(&tmp)
        .map_err(|e| GridError::XlsxWrite(e.to_string()))?;
    Ok(tmp)
}

// 预检后仍可能出现同名文件。每次提交都禁止覆盖，已发布的路径可能被其他进程替换，不能按路径回删。
fn publish_parts(base: &Path, staged: Vec<TempPath>) -> GridResult<Vec<PathBuf>> {
    let mut published = Vec::new();
    for (index, tmp) in (1u64..).zip(staged) {
        let dest = part_path(base, index);
        if let Err(e) = tmp.persist_noclobber(&dest) {
            let err = if e.error.kind() == std::io::ErrorKind::AlreadyExists {
                part_conflict(index)
            } else {
                GridError::Io(e.error)
            };
            if published.is_empty() {
                return Err(err);
            }
            return Err(GridError::XlsxWrite(format!(
                "{err}。导出未完成，已保留前 {} 个分片，请检查导出目录",
                published.len()
            )));
        }
        published.push(dest);
    }
    Ok(published)
}

fn resolve_selected_fields<'a>(
    meta: &'a SheetMeta,
    fields: &'a [ExportFieldConfig],
) -> GridResult<Vec<(&'a ColumnMeta, &'a ExportFieldConfig)>> {
    let mut selected = Vec::new();
    for f in fields {
        if !f.included {
            continue;
        }
        let col = meta
            .columns
            .iter()
            .find(|c| c.col_id == f.col_id)
            .ok_or_else(|| GridError::ColumnNotFound(f.col_id.clone()))?;
        selected.push((col, f));
    }
    if selected.is_empty() {
        return Err(GridError::InvalidArgument("请至少勾选一列进行导出".into()));
    }
    Ok(selected)
}

#[derive(Clone, Copy, PartialEq)]
enum Projection {
    Delimited,
    Excel,
    Parquet,
}

fn build_projection_sql(
    selected: &[(&ColumnMeta, &ExportFieldConfig)],
    table_alias: &str,
    output: Projection,
) -> String {
    let as_varchar = output != Projection::Parquet;
    selected
        .iter()
        .map(|(col, f)| {
            let raw_ref = format!("{}.{}", table_alias, quote_ident(&col.col_id));
            let expr = if output == Projection::Excel && f.force_text {
                format!("CAST({raw_ref} AS VARCHAR)")
            } else if let Some(fmt) =
                f.date_format.as_deref().filter(|s| !s.trim().is_empty())
            {
                if matches!(col.data_type, ColumnType::Date | ColumnType::Timestamp) {
                    format!("strftime({}, {})", raw_ref, quote_str(fmt.trim()))
                } else {
                    format!(
                        "COALESCE(strftime(TRY_CAST({r} AS TIMESTAMP), {fmt}), CAST({r} AS VARCHAR))",
                        r = raw_ref,
                        fmt = quote_str(fmt.trim())
                    )
                }
            } else if let Some(dp) = f.decimal_places.filter(|_| col.data_type.is_numeric()) {
                let d = dp.clamp(0, 12);
                if col.data_type == ColumnType::BigInt {
                    // 整数不经过 DOUBLE。Excel 由单元格样式补零，Parquet 保留 BIGINT。
                    match output {
                        Projection::Parquet => raw_ref,
                        Projection::Delimited if d > 0 => {
                            format!("CAST({raw_ref} AS VARCHAR) || '.{}'", "0".repeat(d as usize))
                        }
                        _ => format!("CAST({raw_ref} AS VARCHAR)"),
                    }
                } else if as_varchar {
                    // 使用 printf 保留尾随小数零（如 21.00 而非 21.0）
                    let fmt_str = format!("%.{}f", d);
                    format!(
                        "COALESCE(printf({fmt}, TRY_CAST({r} AS DOUBLE)), CAST({r} AS VARCHAR))",
                        fmt = quote_str(&fmt_str),
                        r = raw_ref
                    )
                } else {
                    format!("round(CAST({} AS DOUBLE), {})", raw_ref, d)
                }
            } else if as_varchar {
                format!("CAST({} AS VARCHAR)", raw_ref)
            } else {
                raw_ref
            };

            if as_varchar {
                expr
            } else {
                format!("{} AS {}", expr, quote_ident(&f.output_name))
            }
        })
        .collect::<Vec<_>>()
        .join(", ")
}

fn build_source_query(meta: &SheetMeta, use_active_view: bool, select_list: &str) -> String {
    let phys = WorkspaceManager::phys_table_name(&meta.sheet_id);
    if use_active_view && meta.has_active_view {
        let view = WorkspaceManager::view_table_name(&meta.sheet_id);
        format!(
            "SELECT {cols}
             FROM {view} v
             JOIN {phys} p ON v.orig_rid = p.__rid
             ORDER BY v.__vrid ASC",
            cols = select_list,
            view = quote_ident(&view),
            phys = quote_ident(&phys)
        )
    } else {
        format!(
            "SELECT {cols}
             FROM {phys} p
             ORDER BY p.__rid ASC",
            cols = select_list,
            phys = quote_ident(&phys)
        )
    }
}

/// 功能 3：按特定格式流式导出（独立克隆连接释放主锁 + 原子临时文件替换 + 零 unwrap + 18位整数防丢精度）
pub fn run_export<F>(
    ws: &WorkspaceManager,
    cfg: &ExportConfig,
    mut on_progress: F,
) -> GridResult<ExportResult>
where
    F: FnMut(&str, Option<f64>, &str),
{
    let t0 = std::time::Instant::now();

    // 1. 短锁内刷盘、取元数据快照并克隆独立连接，立即释放全局主锁
    let (meta, work_conn) = {
        let mut inner = ws
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        WorkspaceManager::flush_sheet_inner(&mut inner, &cfg.sheet_id)?;
        let meta = inner
            .sheets
            .iter()
            .find(|s| s.sheet_id == cfg.sheet_id)
            .cloned()
            .ok_or_else(|| GridError::SheetNotFound(cfg.sheet_id.clone()))?;
        let conn = inner.conn.try_clone()?;
        (meta, conn)
    };

    let selected_fields = resolve_selected_fields(&meta, &cfg.fields)?;
    let total_expected = if cfg.use_active_view && meta.has_active_view {
        meta.visible_rows
    } else {
        meta.total_rows
    };

    let format_lower = cfg.format.to_ascii_lowercase();
    match format_lower.as_str() {
        "parquet" => {
            // Parquet 列名不可重复，提前校验并报错避免 DuckDB 晦涩错误
            let mut seen_names = HashSet::new();
            for (_, f) in &selected_fields {
                if !seen_names.insert(f.output_name.to_ascii_lowercase()) {
                    return Err(GridError::InvalidArgument(format!(
                        "Parquet 导出不支持重复输出列名: \"{}\"",
                        f.output_name
                    )));
                }
            }

            on_progress(
                "export",
                Some(30.0),
                "正在使用 DuckDB 多线程写出 Parquet...",
            );
            let select_list = build_projection_sql(&selected_fields, "p", Projection::Parquet);
            let query = build_source_query(&meta, cfg.use_active_view, &select_list);
            let comp = match cfg.parquet_compression.to_ascii_lowercase().as_str() {
                "zstd" => "ZSTD",
                "uncompressed" => "UNCOMPRESSED",
                _ => "SNAPPY",
            };

            let dest_path = PathBuf::from(&cfg.target_path);
            let tmp_guard = TempFileGuard::new(make_temp_sibling(&dest_path, "parquet"));
            let tmp_norm = tmp_guard.path().to_string_lossy().replace('\\', "/");

            work_conn.execute_batch(&format!(
                "COPY ({q}) TO {p} (FORMAT PARQUET, COMPRESSION {c});",
                q = query,
                p = quote_str(&tmp_norm),
                c = comp
            ))?;
            tmp_guard.commit_to(&dest_path)?;

            on_progress("done", Some(100.0), "Parquet 导出完成");
            Ok(ExportResult {
                output_files: vec![cfg.target_path.clone()],
                exported_rows: total_expected,
                elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
            })
        }
        "csv" | "tsv" => {
            on_progress("export", Some(10.0), "正在流式导出 CSV/TSV...");
            let varchar_selects =
                build_projection_sql(&selected_fields, "p", Projection::Delimited);
            let query = build_source_query(&meta, cfg.use_active_view, &varchar_selects);

            let dest_path = PathBuf::from(&cfg.target_path);
            let tmp_guard = TempFileGuard::new(make_temp_sibling(&dest_path, "csv"));
            let mut writer = BufWriter::with_capacity(1024 * 1024, File::create(tmp_guard.path())?);

            let enc_lower = cfg.encoding.to_ascii_lowercase();
            let use_gbk = matches!(enc_lower.as_str(), "gbk" | "gb18030" | "gb2312");
            let write_bom = matches!(enc_lower.as_str(), "utf8-bom" | "utf-8-bom");
            if write_bom {
                writer.write_all(&[0xEF, 0xBB, 0xBF])?;
            }

            let delim = if !cfg.delimiter.is_empty() {
                cfg.delimiter.as_str()
            } else if format_lower == "tsv" {
                "\t"
            } else {
                ","
            };

            let mut line_buf = String::with_capacity(selected_fields.len() * 24 + 8);
            let write_record =
                |w: &mut BufWriter<File>, buf: &mut String, fields: &[String]| -> GridResult<()> {
                    buf.clear();
                    for (i, val) in fields.iter().enumerate() {
                        let val = val.as_str();
                        if i > 0 {
                            buf.push_str(delim);
                        }
                        let must_quote = cfg.quote_all
                            || val.contains(delim)
                            || val.contains('"')
                            || val.contains('\n')
                            || val.contains('\r');
                        if must_quote {
                            buf.push('"');
                            if val.contains('"') {
                                for part in val.split('"') {
                                    buf.push_str(part);
                                    buf.push_str("\"\"");
                                }
                                buf.truncate(buf.len() - 2);
                            } else {
                                buf.push_str(val);
                            }
                            buf.push('"');
                        } else {
                            buf.push_str(val);
                        }
                    }
                    buf.push_str("\r\n");
                    if use_gbk {
                        let (encoded, _, _had_errors) = GB18030.encode(buf);
                        w.write_all(&encoded)?;
                    } else {
                        w.write_all(buf.as_bytes())?;
                    }
                    Ok(())
                };

            let headers: Vec<String> = selected_fields
                .iter()
                .map(|(_, f)| f.output_name.clone())
                .collect();
            write_record(&mut writer, &mut line_buf, &headers)?;

            let mut stmt = work_conn.prepare(&query)?;
            let mut rows = stmt.query([])?;
            let col_count = selected_fields.len();
            let mut exported_rows = 0u64;
            let mut row_buf: Vec<String> = vec![String::new(); col_count];

            while let Some(r) = rows.next()? {
                for (i, slot) in row_buf.iter_mut().enumerate().take(col_count) {
                    let v: Option<String> = r.get(i)?;
                    match v {
                        Some(s) => *slot = s,
                        None => {
                            slot.clear();
                            slot.push_str(&cfg.null_repr);
                        }
                    }
                }
                write_record(&mut writer, &mut line_buf, &row_buf)?;
                exported_rows += 1;

                if exported_rows.is_multiple_of(100_000) && total_expected > 0 {
                    let pct = (exported_rows as f64 / total_expected as f64) * 90.0 + 10.0;
                    on_progress(
                        "export_csv",
                        Some(pct.min(99.0)),
                        &format!("已写出 {} / {} 行...", exported_rows, total_expected),
                    );
                }
            }
            writer.flush()?;
            drop(writer);
            tmp_guard.commit_to(&dest_path)?;

            on_progress("done", Some(100.0), "CSV/TSV 导出完成");

            Ok(ExportResult {
                output_files: vec![cfg.target_path.clone()],
                exported_rows,
                elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
            })
        }
        "xlsx" => {
            if selected_fields.len() > MAX_EXCEL_COLS {
                return Err(GridError::InvalidArgument(format!(
                    "Excel (.xlsx) 最多支持 {} 列，当前勾选了 {} 列，请减少导出列或改用 CSV/Parquet",
                    MAX_EXCEL_COLS,
                    selected_fields.len()
                )));
            }

            on_progress("export", Some(5.0), "正在以恒定内存模式流式导出 Excel...");
            let chunk_limit = cfg.xlsx_chunk_rows.clamp(1, 1_048_500);
            let split_files = cfg.xlsx_split_mode.eq_ignore_ascii_case("files");
            let base = Path::new(&cfg.target_path);
            if split_files && total_expected > chunk_limit {
                for index in 1..=total_expected.div_ceil(chunk_limit) {
                    if part_path(base, index).try_exists()? {
                        return Err(part_conflict(index));
                    }
                }
            }

            let varchar_selects = build_projection_sql(&selected_fields, "p", Projection::Excel);
            let query = build_source_query(&meta, cfg.use_active_view, &varchar_selects);
            let mut stmt = work_conn.prepare(&query)?;
            let mut rows = stmt.query([])?;

            let default_format = Format::new().set_font_name("DengXian").set_font_size(11);
            let text_format = Format::new()
                .set_font_name("DengXian")
                .set_font_size(11)
                .set_num_format("@");
            let header_format = Format::new()
                .set_font_name("DengXian")
                .set_font_size(11)
                .set_bold();
            // 为勾选了小数位的数值列缓存对应 Excel 数字格式（如 0.00），确保 Excel 打开保留尾随零
            let mut decimal_formats: HashMap<i32, Format> = HashMap::new();
            for (_, field_cfg) in &selected_fields {
                if let Some(dp) = field_cfg.decimal_places {
                    let d = dp.clamp(0, 12);
                    decimal_formats.entry(d).or_insert_with(|| {
                        let num_fmt = if d == 0 {
                            "0".to_string()
                        } else {
                            format!("0.{}", "0".repeat(d as usize))
                        };
                        Format::new()
                            .set_font_name("DengXian")
                            .set_font_size(11)
                            .set_num_format(num_fmt)
                    });
                }
            }

            let mut staged = Vec::new();
            let mut exported_rows = 0u64;
            let output_files = {
                let mut part_idx = 1usize;

                let mut workbook = Workbook::new();
                let mut worksheet = workbook
                    .add_worksheet_with_constant_memory()
                    .map_err(|e| GridError::XlsxWrite(e.to_string()))?;
                worksheet
                    .set_name(format!("Sheet{}", part_idx))
                    .map_err(|e| GridError::XlsxWrite(e.to_string()))?;
                for (c_idx, (_, f)) in selected_fields.iter().enumerate() {
                    let col_u16 = u16::try_from(c_idx)
                        .map_err(|_| GridError::InvalidArgument("列索引超出 Excel 范围".into()))?;
                    worksheet
                        .write_string_with_format(0, col_u16, &f.output_name, &header_format)
                        .map_err(|e| GridError::XlsxWrite(e.to_string()))?;
                }
                let mut row_in_sheet: u32 = 1;

                while let Some(r) = rows.next()? {
                    if (row_in_sheet as u64) > chunk_limit {
                        if split_files {
                            staged.push(stage_workbook(&mut workbook, base)?);

                            part_idx += 1;
                            workbook = Workbook::new();
                            worksheet = workbook
                                .add_worksheet_with_constant_memory()
                                .map_err(|e| GridError::XlsxWrite(e.to_string()))?;
                            worksheet
                                .set_name("Sheet1")
                                .map_err(|e| GridError::XlsxWrite(e.to_string()))?;
                        } else {
                            part_idx += 1;
                            worksheet = workbook
                                .add_worksheet_with_constant_memory()
                                .map_err(|e| GridError::XlsxWrite(e.to_string()))?;
                            worksheet
                                .set_name(format!("Sheet{}", part_idx))
                                .map_err(|e| GridError::XlsxWrite(e.to_string()))?;
                        }

                        for (c_idx, (_, f)) in selected_fields.iter().enumerate() {
                            let col_u16 = u16::try_from(c_idx).map_err(|_| {
                                GridError::InvalidArgument("列索引超出 Excel 范围".into())
                            })?;
                            worksheet
                                .write_string_with_format(
                                    0,
                                    col_u16,
                                    &f.output_name,
                                    &header_format,
                                )
                                .map_err(|e| GridError::XlsxWrite(e.to_string()))?;
                        }
                        row_in_sheet = 1;
                    }

                    for (c_idx, (col_meta, field_cfg)) in selected_fields.iter().enumerate() {
                        let col_u16 = c_idx as u16;
                        let val: Option<String> = r.get(c_idx)?;
                        let Some(text) = val else {
                            if !cfg.null_repr.is_empty() {
                                worksheet
                                    .write_string_with_format(
                                        row_in_sheet,
                                        col_u16,
                                        &cfg.null_repr,
                                        &default_format,
                                    )
                                    .map_err(|e| GridError::XlsxWrite(e.to_string()))?;
                            }
                            continue;
                        };

                        // 强制文本，或超长 BigInt (> 2^53 - 1) 强制以文本写出（使用 unsigned_abs 彻底规避 i64::MIN 溢出 Panic/回绕）
                        let must_write_text = field_cfg.force_text
                            || (col_meta.data_type == ColumnType::BigInt
                                && text
                                    .parse::<i64>()
                                    .map(|v| v.unsigned_abs() > MAX_SAFE_EXCEL_INT as u64)
                                    .unwrap_or(true));

                        if must_write_text {
                            worksheet
                                .write_string_with_format(
                                    row_in_sheet,
                                    col_u16,
                                    &text,
                                    &text_format,
                                )
                                .map_err(|e| GridError::XlsxWrite(e.to_string()))?;
                        } else if col_meta.data_type.is_numeric() {
                            if let Ok(num) = text.parse::<f64>() {
                                if num.is_finite() {
                                    let num_fmt = field_cfg
                                        .decimal_places
                                        .map(|dp| dp.clamp(0, 12))
                                        .and_then(|d| decimal_formats.get(&d))
                                        .unwrap_or(&default_format);
                                    worksheet
                                        .write_number_with_format(
                                            row_in_sheet,
                                            col_u16,
                                            num,
                                            num_fmt,
                                        )
                                        .map_err(|e| GridError::XlsxWrite(e.to_string()))?;
                                } else {
                                    worksheet
                                        .write_string_with_format(
                                            row_in_sheet,
                                            col_u16,
                                            &text,
                                            &default_format,
                                        )
                                        .map_err(|e| GridError::XlsxWrite(e.to_string()))?;
                                }
                            } else {
                                worksheet
                                    .write_string_with_format(
                                        row_in_sheet,
                                        col_u16,
                                        &text,
                                        &default_format,
                                    )
                                    .map_err(|e| GridError::XlsxWrite(e.to_string()))?;
                            }
                        } else {
                            worksheet
                                .write_string_with_format(
                                    row_in_sheet,
                                    col_u16,
                                    &text,
                                    &default_format,
                                )
                                .map_err(|e| GridError::XlsxWrite(e.to_string()))?;
                        }
                    }

                    row_in_sheet += 1;
                    exported_rows += 1;

                    if exported_rows.is_multiple_of(50_000) && total_expected > 0 {
                        let pct = (exported_rows as f64 / total_expected as f64) * 90.0 + 5.0;
                        on_progress(
                            "export_xlsx",
                            Some(pct.min(98.0)),
                            &format!(
                                "Excel 已流式写出 {} / {} 行...",
                                exported_rows, total_expected
                            ),
                        );
                    }
                }

                let last = stage_workbook(&mut workbook, base)?;
                if staged.is_empty() {
                    // 单文件仍使用用户在保存对话框中明确选择的路径。
                    last.persist(base).map_err(|e| GridError::Io(e.error))?;
                    vec![base.to_path_buf()]
                } else {
                    staged.push(last);
                    publish_parts(base, staged)?
                }
            };

            on_progress("done", Some(100.0), "Excel 导出完成");
            Ok(ExportResult {
                output_files: output_files
                    .into_iter()
                    .map(|p| p.to_string_lossy().into_owned())
                    .collect(),
                exported_rows,
                elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
            })
        }
        other => Err(GridError::InvalidArgument(format!(
            "不支持的导出格式: {}",
            other
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conflict_during_publish_preserves_published_and_existing_files() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().join("report.xlsx");
        let staged = (0..3)
            .map(|_| {
                tempfile::NamedTempFile::new_in(dir.path())
                    .unwrap()
                    .into_temp_path()
            })
            .collect();
        // 模拟预检完成后，另一个进程先写入第二个分片。
        let existing = part_path(&base, 2);
        fs::write(&existing, b"original").unwrap();
        let err = publish_parts(&base, staged).unwrap_err();
        assert!(err.to_string().contains("第 2 个分片"));
        assert_eq!(fs::read(existing).unwrap(), b"original");
        assert!(err.to_string().contains("已保留前 1 个分片"));
        assert!(part_path(&base, 1).exists());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }
}
