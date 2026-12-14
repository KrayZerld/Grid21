use std::fs::File;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;

use calamine::{open_workbook_auto, Reader};
use duckdb::Connection;

use crate::domain::core::error::{GridError, GridResult};
use crate::domain::core::types::{quote_ident, quote_str, ImportSpec};

use super::encoding::resolve_encoding;
use super::xlsx::cell_data_to_string;
use super::{ensure_unique_col_names, ReloadPreviewResponse};

// 按 CSV 记录跳过前缀，保留跨块的多字节字符和引号内换行。
struct PreviewReader {
    file: BufReader<File>,
    decoder: encoding_rs::Decoder,
    pending: Vec<u8>,
    offset: usize,
    done: bool,
}

impl Read for PreviewReader {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        if out.is_empty() {
            return Ok(0);
        }
        while self.offset == self.pending.len() && !self.done {
            let input = self.file.fill_buf()?;
            self.pending.resize(32768, 0);
            let (status, used, written, _) =
                self.decoder
                    .decode_to_utf8(input, &mut self.pending, input.is_empty());
            self.done = input.is_empty() && status == encoding_rs::CoderResult::InputEmpty;
            self.file.consume(used);
            self.pending.truncate(written);
            self.pending.retain(|b| *b != 0);
            self.offset = 0;
        }
        let n = (&self.pending[self.offset..]).read(out)?;
        self.offset += n;
        Ok(n)
    }
}

fn preview_csv(path: &Path, spec: &ImportSpec) -> GridResult<Vec<Vec<Option<String>>>> {
    let mut file = BufReader::new(File::open(path)?);
    let bom = match file.fill_buf()? {
        [0xef, 0xbb, 0xbf, ..] => 3,
        [0xff, 0xfe, ..] | [0xfe, 0xff, ..] => 2,
        _ => 0,
    };
    file.consume(bom);
    let input = PreviewReader {
        file,
        decoder: resolve_encoding(&spec.encoding).new_decoder_without_bom_handling(),
        pending: Vec::new(),
        offset: 0,
        done: false,
    };
    const MAX_RECORD: u64 = 10 * 1024 * 1024;
    let mut reader = csv::ReaderBuilder::new()
        .delimiter(spec.delimiter.as_bytes().first().copied().unwrap_or(b','))
        .has_headers(false)
        .flexible(true)
        .from_reader(input.take(MAX_RECORD));
    let mut record = csv::StringRecord::new();
    let mut rows = Vec::new();
    let mut bytes = 0;
    for i in 0..spec
        .skip_rows
        .saturating_add(50 + usize::from(spec.has_header))
    {
        reader.get_mut().set_limit(MAX_RECORD);
        let found = reader
            .read_record(&mut record)
            .map_err(|e| GridError::InvalidArgument(format!("CSV 预览失败：{e}")))?;
        if reader.get_ref().limit() == 0 {
            return Err(GridError::InvalidArgument(
                "CSV 预览单条记录超过 10 MB，请检查引号和编码".into(),
            ));
        }
        if !found {
            break;
        }
        if i < spec.skip_rows {
            continue;
        }
        bytes += record.as_slice().len() + record.len();
        if bytes > 256 * 1024 && !rows.is_empty() {
            break;
        }
        rows.push(
            record
                .iter()
                .map(|s| (!s.is_empty()).then(|| s.to_owned()))
                .collect(),
        );
    }
    Ok(rows)
}

/// 按需重载预览，最多返回 50 行数据。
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

    let mut all_rows = preview_csv(path, spec)?;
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
