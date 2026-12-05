use std::path::Path;

use calamine::{open_workbook_auto, Reader};
use duckdb::Connection;

use crate::core::error::{GridError, GridResult};
use crate::core::types::{quote_ident, quote_str, ImportSpec};

use super::encoding::{read_sample_bytes, resolve_encoding, trim_incomplete_utf8_tail};
use super::xlsx::cell_data_to_string;
use super::{ensure_unique_col_names, ReloadPreviewResponse};

/// 按需重载预览（仅读取前 50 行，修复 UTF-8 截断与预览引号解析一致性）
pub fn preview_reload(spec: &ImportSpec) -> GridResult<ReloadPreviewResponse> {
    let path = Path::new(&spec.source_path);
    if !path.exists() {
        return Err(GridError::InvalidArgument("源文件已移动或不存在".into()));
    }

    if spec.format == "parquet" {
        let conn = Connection::open_in_memory()?;
        let normalized = spec.source_path.replace('\\', "/");
        let mut desc_stmt = conn.prepare(&format!(
            "DESCRIBE SELECT * FROM read_parquet({})",
            quote_str(&normalized)
        ))?;
        let mut raw_cols = Vec::new();
        let mut desc_rows = desc_stmt.query([])?;
        while let Some(r) = desc_rows.next()? {
            raw_cols.push(r.get::<_, String>(0)?);
        }
        drop(desc_rows);
        drop(desc_stmt);

        if raw_cols.is_empty() {
            return Ok(ReloadPreviewResponse {
                headers: vec![],
                rows: vec![],
                detected_encoding: "utf8".into(),
                detected_delimiter: ",".into(),
                available_sheets: vec![],
            });
        }

        let headers = ensure_unique_col_names(raw_cols.clone());
        let select_exprs = raw_cols
            .iter()
            .map(|c| format!("CAST({} AS VARCHAR)", quote_ident(c)))
            .collect::<Vec<_>>()
            .join(", ");
        let mut stmt = conn.prepare(&format!(
            "SELECT {cols} FROM read_parquet({path}) LIMIT 50",
            cols = select_exprs,
            path = quote_str(&normalized)
        ))?;
        let mut rows_iter = stmt.query([])?;
        let mut rows = Vec::new();
        while let Some(r) = rows_iter.next()? {
            let mut row = Vec::with_capacity(raw_cols.len());
            for i in 0..raw_cols.len() {
                row.push(r.get::<_, Option<String>>(i)?);
            }
            rows.push(row);
        }
        return Ok(ReloadPreviewResponse {
            headers,
            rows,
            detected_encoding: "utf8".into(),
            detected_delimiter: ",".into(),
            available_sheets: vec![],
        });
    }

    if spec.format == "xlsx" {
        let mut workbook =
            open_workbook_auto(path).map_err(|e| GridError::XlsxRead(e.to_string()))?;
        let available_sheets = workbook.sheet_names().to_vec();
        let sname = spec
            .sheet_name
            .clone()
            .or_else(|| available_sheets.first().cloned())
            .ok_or_else(|| GridError::XlsxRead("无可用表".into()))?;
        let range = workbook
            .worksheet_range(&sname)
            .map_err(|e| GridError::XlsxRead(e.to_string()))?;
        let mut iter = range.rows().skip(spec.skip_rows);
        let Some(first) = iter.next() else {
            return Ok(ReloadPreviewResponse {
                headers: vec![],
                rows: vec![],
                detected_encoding: "utf8".into(),
                detected_delimiter: ",".into(),
                available_sheets,
            });
        };
        let col_count = first.len();
        let mut rows = Vec::new();
        let headers = if spec.has_header {
            ensure_unique_col_names(
                first
                    .iter()
                    .map(|c| cell_data_to_string(c).unwrap_or_default())
                    .collect(),
            )
        } else {
            rows.push(first.iter().map(cell_data_to_string).collect());
            (0..col_count).map(|i| (i + 1).to_string()).collect()
        };
        for r in iter.take(50) {
            rows.push(
                (0..col_count)
                    .map(|i| r.get(i).and_then(cell_data_to_string))
                    .collect(),
            );
        }
        return Ok(ReloadPreviewResponse {
            headers,
            rows,
            detected_encoding: "utf8".into(),
            detected_delimiter: ",".into(),
            available_sheets,
        });
    }

    // CSV 预览：循环读满前 256KB 并修剪末尾不完整多字节字符
    let buf = read_sample_bytes(path, 256 * 1024)?;
    let enc = resolve_encoding(&spec.encoding);
    let slice = if buf.starts_with(&[0xEF, 0xBB, 0xBF]) {
        &buf[3..]
    } else if buf.starts_with(&[0xFF, 0xFE]) || buf.starts_with(&[0xFE, 0xFF]) {
        &buf[2..]
    } else {
        &buf[..]
    };
    let slice = if enc == encoding_rs::UTF_8 {
        trim_incomplete_utf8_tail(slice)
    } else {
        slice
    };
    let (decoded, _, _) = enc.decode(slice);
    let sanitized = if decoded.as_bytes().contains(&0u8) {
        decoded.replace('\0', "")
    } else {
        decoded.into_owned()
    };
    let delim_byte = spec.delimiter.as_bytes().first().copied().unwrap_or(b',');

    // 先按标准引号解析，若遇裸引号解析失败再回退无引号模式
    let parse_with_quoting = |quoting: bool| -> Vec<Vec<Option<String>>> {
        let mut rdr = csv::ReaderBuilder::new()
            .delimiter(delim_byte)
            .has_headers(false)
            .flexible(true)
            .quoting(quoting)
            .from_reader(sanitized.as_bytes());
        let mut out = Vec::new();
        for record in rdr.records().skip(spec.skip_rows).take(51).flatten() {
            out.push(
                record
                    .iter()
                    .map(|s| {
                        if s.is_empty() {
                            None
                        } else {
                            Some(s.to_string())
                        }
                    })
                    .collect(),
            );
        }
        out
    };

    let mut all_rows = parse_with_quoting(true);
    if all_rows.is_empty() {
        all_rows = parse_with_quoting(false);
    }

    if all_rows.is_empty() {
        return Ok(ReloadPreviewResponse {
            headers: vec![],
            rows: vec![],
            detected_encoding: spec.encoding.clone(),
            detected_delimiter: spec.delimiter.clone(),
            available_sheets: vec![],
        });
    }

    let col_count = all_rows.iter().map(|r| r.len()).max().unwrap_or(0);
    let headers = if spec.has_header {
        let first = all_rows.remove(0);
        ensure_unique_col_names(
            (0..col_count)
                .map(|i| first.get(i).and_then(|v| v.clone()).unwrap_or_default())
                .collect(),
        )
    } else {
        (0..col_count).map(|i| (i + 1).to_string()).collect()
    };

    for row in &mut all_rows {
        row.resize(col_count, None);
    }

    Ok(ReloadPreviewResponse {
        headers,
        rows: all_rows,
        detected_encoding: spec.encoding.clone(),
        detected_delimiter: spec.delimiter.clone(),
        available_sheets: vec![],
    })
}
