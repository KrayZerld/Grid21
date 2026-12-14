use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};

use uuid::Uuid;

use crate::domain::core::error::{GridError, GridResult};
use crate::domain::core::types::{
    quote_ident, quote_str, ColumnMeta, ColumnType, ImportSpec, SheetMeta,
};
use crate::domain::core::workspace::{TempTableGuard, WorkspaceManager};

use super::encoding::transcode_to_temp_utf8;
use super::{commit_staged_sheet_atomic, ensure_unique_col_names, StagedSheetCommit};

struct CsvReadOpts<'a> {
    stage: &'a str,
    path: &'a str,
    delim: &'a str,
    has_header: bool,
    skip_rows: usize,
    ignore_errors: bool,
    no_quote: bool,
    rejects_table: Option<(&'a str, &'a str)>,
}

const MAX_HEADER_LINE_BYTES: u64 = 10 * 1024 * 1024;

/// 快速读取 CSV 首行（跳过 skip_rows）并提取列名，带单行 10MB 上限防无换行巨型脏文件 OOM
fn peek_csv_header_names(
    path: &Path,
    delim: &str,
    skip_rows: usize,
    has_header: bool,
    no_quote: bool,
) -> GridResult<Vec<String>> {
    let mut reader = BufReader::with_capacity(64 * 1024, File::open(path)?);
    let mut line = String::new();
    for _ in 0..skip_rows {
        line.clear();
        if reader
            .by_ref()
            .take(MAX_HEADER_LINE_BYTES)
            .read_line(&mut line)?
            == 0
        {
            break;
        }
    }
    line.clear();
    let n = reader
        .by_ref()
        .take(MAX_HEADER_LINE_BYTES)
        .read_line(&mut line)?;
    if n == 0 {
        return Ok(vec![]);
    }
    let trimmed = line
        .trim_start_matches('\u{feff}')
        .trim_end_matches(&['\r', '\n'][..]);
    let delim_byte = delim.as_bytes().first().copied().unwrap_or(b',');

    let raw_fields: Vec<String> = if no_quote {
        let delim_char = delim.chars().next().unwrap_or(',');
        trimmed.split(delim_char).map(|s| s.to_string()).collect()
    } else {
        let mut rdr = csv::ReaderBuilder::new()
            .delimiter(delim_byte)
            .has_headers(false)
            .flexible(true)
            .from_reader(trimmed.as_bytes());
        match rdr.records().next() {
            Some(Ok(rec)) => rec.iter().map(|s| s.to_string()).collect(),
            _ => {
                let delim_char = delim.chars().next().unwrap_or(',');
                trimmed.split(delim_char).map(|s| s.to_string()).collect()
            }
        }
    };

    if raw_fields.is_empty() {
        return Ok(vec![]);
    }

    if has_header {
        Ok(ensure_unique_col_names(raw_fields))
    } else {
        Ok((0..raw_fields.len()).map(|i| (i + 1).to_string()).collect())
    }
}

fn build_explicit_schema_csv_sql(opts: &CsvReadOpts<'_>, col_names: &[String]) -> String {
    let cols_map = col_names
        .iter()
        .map(|name| format!("{}: 'VARCHAR'", quote_str(name)))
        .collect::<Vec<_>>()
        .join(", ");
    let quote_opts = if opts.no_quote {
        "quote='',\n           escape='',\n           comment='',\n           "
    } else {
        "quote='\"',\n           escape='\"',\n           "
    };
    let reject_opts = if let Some((err_tbl, scan_tbl)) = opts.rejects_table {
        format!(
            "store_rejects=true,\n           rejects_table={},\n           rejects_scan={},\n           rejects_limit=100000,\n           ",
            quote_str(err_tbl),
            quote_str(scan_tbl)
        )
    } else {
        String::new()
    };
    format!(
        "DROP TABLE IF EXISTS {stage};
         CREATE TEMP TABLE {stage} AS
         SELECT * FROM read_csv(
           {path},
           delim={delim},
           {quote_opts}{reject_opts}header={header},
           skip={skip},
           columns={{{cols_map}}},
           auto_detect=false,
           strict_mode=false,
           null_padding=true,
           ignore_errors={ignore},
           max_line_size=10485760
         );",
        stage = quote_ident(opts.stage),
        path = quote_str(opts.path),
        delim = quote_str(opts.delim),
        quote_opts = quote_opts,
        reject_opts = reject_opts,
        header = if opts.has_header { "true" } else { "false" },
        skip = opts.skip_rows,
        cols_map = cols_map,
        ignore = if opts.ignore_errors { "true" } else { "false" },
    )
}

fn build_read_csv_sql(opts: &CsvReadOpts<'_>) -> String {
    let quote_opts = if opts.no_quote {
        "quote='',\n                   escape='',\n                   comment='',\n                   "
    } else {
        "quote='\"',\n                   escape='\"',\n                   "
    };
    let reject_opts = if let Some((err_tbl, scan_tbl)) = opts.rejects_table {
        format!(
            "store_rejects=true,\n                   rejects_table={},\n                   rejects_scan={},\n                   rejects_limit=100000,\n                   ",
            quote_str(err_tbl),
            quote_str(scan_tbl)
        )
    } else {
        String::new()
    };
    format!(
        "DROP TABLE IF EXISTS {stage};
         CREATE TEMP TABLE {stage} AS
         SELECT * FROM read_csv(
           {path},
           delim={delim},
           {quote_opts}{reject_opts}header={header},
           skip={skip},
           all_varchar=true,
           auto_detect=true,
           strict_mode=false,
           null_padding=true,
           ignore_errors={ignore},
           max_line_size=10485760
         );",
        stage = quote_ident(opts.stage),
        path = quote_str(opts.path),
        delim = quote_str(opts.delim),
        quote_opts = quote_opts,
        reject_opts = reject_opts,
        header = if opts.has_header { "true" } else { "false" },
        skip = opts.skip_rows,
        ignore = if opts.ignore_errors { "true" } else { "false" },
    )
}

/// 统计被 DuckDB `store_rejects=true` 精确跳过的脏行数，并清理 reject 临时表
fn collect_rejected_rows(conn: &duckdb::Connection, err_tbl: &str, scan_tbl: &str) -> u64 {
    let cnt: u64 = conn
        .query_row(
            &format!(
                "SELECT COUNT(DISTINCT line)::UBIGINT FROM {}",
                quote_ident(err_tbl)
            ),
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let _ = conn.execute_batch(&format!(
        "DROP TABLE IF EXISTS {}; DROP TABLE IF EXISTS {};",
        quote_ident(err_tbl),
        quote_ident(scan_tbl)
    ));
    cnt
}

/// 无主锁流式导入 CSV（局部 preserve_insertion_order=true 保序 + Stage 4 容错强制统计丢行告警 + 事务原子切换）
pub fn import_csv_inner<F>(
    ws: &WorkspaceManager,
    spec: &ImportSpec,
    reload_target: Option<(&str, u64)>,
    on_progress: &mut F,
) -> GridResult<SheetMeta>
where
    F: FnMut(&str, Option<f64>, &str),
{
    let src_path = Path::new(&spec.source_path);
    let mut effective_spec = spec.clone();
    let mut warnings: Vec<String> = Vec::new();
    let needs_transcode = !matches!(
        spec.encoding.to_ascii_lowercase().as_str(),
        "utf8" | "utf-8" | "utf8-bom" | "utf-8-bom"
    );

    let mut temp_files: Vec<PathBuf> = Vec::new();
    let initial_temp = if needs_transcode {
        on_progress("transcode", Some(20.0), "正在流式转码并清洗为 UTF-8...");
        let (p, had_err) = transcode_to_temp_utf8(src_path, &spec.encoding, &ws.session.spill_dir)?;
        if had_err {
            warnings.push(format!(
                "按 {} 解码时检测到少量非法字节，已替换为占位字符",
                spec.encoding
            ));
        }
        temp_files.push(p.clone());
        Some(p)
    } else {
        None
    };

    let mut read_path = initial_temp
        .as_deref()
        .unwrap_or(src_path)
        .to_string_lossy()
        .replace('\\', "/");

    on_progress("load", Some(45.0), "正在通过 DuckDB 多线程引擎导入数据...");

    // 短锁克隆独立连接，全程在无主锁状态下完成转码与大文件导入，避免冻死 UI 主线程
    let work_conn = {
        let inner = ws
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        inner.conn.try_clone()?
    };

    let result = (|| -> GridResult<SheetMeta> {
        // 局部启用插入保序，确保 CSV 导入生成的 __rid 100% 严格对应源文件行号
        work_conn.execute_batch("SET preserve_insertion_order=true;")?;

        let uid = Uuid::new_v4().simple().to_string();
        let raw_stage = format!("__stage_{}", &uid[..10]);
        let staged_phys = format!("__phys_stage_{}", &uid[..10]);
        let rej_err_tbl = format!("__g21_rej_err_{}", &uid[..8]);
        let rej_scan_tbl = format!("__g21_rej_scan_{}", &uid[..8]);

        let raw_guard = TempTableGuard::new(&work_conn, raw_stage.clone());
        let mut phys_guard = TempTableGuard::new(&work_conn, staged_phys);
        let mut skipped_rows_count = 0u64;
        let mut used_auto_fallback = false;

        let initial_rejects = if spec.ignore_errors {
            Some((rej_err_tbl.as_str(), rej_scan_tbl.as_str()))
        } else {
            None
        };

        // Stage 1: 标准宽松模式
        let s1 = build_read_csv_sql(&CsvReadOpts {
            stage: raw_guard.name(),
            path: &read_path,
            delim: &spec.delimiter,
            has_header: spec.has_header,
            skip_rows: spec.skip_rows,
            ignore_errors: spec.ignore_errors,
            no_quote: false,
            rejects_table: initial_rejects,
        });
        let mut last_err = match work_conn.execute_batch(&s1) {
            Ok(()) => {
                if spec.ignore_errors {
                    skipped_rows_count =
                        collect_rejected_rows(&work_conn, &rej_err_tbl, &rej_scan_tbl);
                }
                None
            }
            Err(e) => Some(e),
        };

        let try_explicit_schema = |conn: &duckdb::Connection,
                                   file_on_disk: &Path,
                                   sql_path: &str,
                                   ignore: bool|
         -> Result<u64, duckdb::Error> {
            let mut err_opt: Option<duckdb::Error> = None;
            let rej_pair = if ignore {
                Some((rej_err_tbl.as_str(), rej_scan_tbl.as_str()))
            } else {
                None
            };
            for no_quote in [true, false] {
                if let Ok(hdrs) = peek_csv_header_names(
                    file_on_disk,
                    &spec.delimiter,
                    spec.skip_rows,
                    spec.has_header,
                    no_quote,
                ) {
                    if !hdrs.is_empty() {
                        let _ = conn.execute_batch(&format!(
                            "DROP TABLE IF EXISTS {}; DROP TABLE IF EXISTS {};",
                            quote_ident(&rej_err_tbl),
                            quote_ident(&rej_scan_tbl)
                        ));
                        let sql = build_explicit_schema_csv_sql(
                            &CsvReadOpts {
                                stage: raw_guard.name(),
                                path: sql_path,
                                delim: &spec.delimiter,
                                has_header: spec.has_header,
                                skip_rows: spec.skip_rows,
                                ignore_errors: ignore,
                                no_quote,
                                rejects_table: rej_pair,
                            },
                            &hdrs,
                        );
                        match conn.execute_batch(&sql) {
                            Ok(()) => {
                                let rej = if ignore {
                                    collect_rejected_rows(conn, &rej_err_tbl, &rej_scan_tbl)
                                } else {
                                    0
                                };
                                return Ok(rej);
                            }
                            Err(e) => err_opt = Some(e),
                        }
                    }
                }
            }
            Err(err_opt.unwrap_or(duckdb::Error::InvalidQuery))
        };

        let mut active_disk_path = initial_temp.as_deref().unwrap_or(src_path).to_path_buf();

        // Stage 2: 无引号 + 显式表头 Schema 绕过 DuckDB sniffer
        if last_err.is_some() {
            let _ = work_conn.execute_batch(&format!(
                "DROP TABLE IF EXISTS {}; DROP TABLE IF EXISTS {};",
                quote_ident(&rej_err_tbl),
                quote_ident(&rej_scan_tbl)
            ));
            let s2 = build_read_csv_sql(&CsvReadOpts {
                stage: raw_guard.name(),
                path: &read_path,
                delim: &spec.delimiter,
                has_header: spec.has_header,
                skip_rows: spec.skip_rows,
                ignore_errors: spec.ignore_errors,
                no_quote: true,
                rejects_table: initial_rejects,
            });
            last_err = match work_conn.execute_batch(&s2) {
                Ok(()) => {
                    if spec.ignore_errors {
                        skipped_rows_count =
                            collect_rejected_rows(&work_conn, &rej_err_tbl, &rej_scan_tbl);
                    }
                    None
                }
                Err(_) => match try_explicit_schema(
                    &work_conn,
                    &active_disk_path,
                    &read_path,
                    spec.ignore_errors,
                ) {
                    Ok(rej) => {
                        skipped_rows_count = rej;
                        None
                    }
                    Err(e) => Some(e),
                },
            };
        }

        // Stage 3: 若此前未经过流式清洗（前 64KB 纯 ASCII 被判 UTF-8，但后文含 GBK 或 NUL），流式清洗再试
        if let Some(ref err) = last_err {
            if !needs_transcode {
                let err_lower = err.to_string().to_ascii_lowercase();
                let fallback_enc = if err_lower.contains("unicode")
                    || err_lower.contains("utf-8")
                    || err_lower.contains("utf8")
                {
                    effective_spec.encoding = "gb18030".to_string();
                    "gb18030"
                } else {
                    "utf8"
                };
                on_progress(
                    "transcode",
                    Some(55.0),
                    "检测到非常规字节，正在流式清洗后重试...",
                );
                let (sanitized, had_err) =
                    transcode_to_temp_utf8(src_path, fallback_enc, &ws.session.spill_dir)?;
                if had_err {
                    warnings.push(format!(
                        "流式清洗转码 ({}) 时检测到非法字节并已替换",
                        fallback_enc
                    ));
                }
                read_path = sanitized.to_string_lossy().replace('\\', "/");
                active_disk_path = sanitized.clone();
                temp_files.push(sanitized);

                for no_quote in [false, true] {
                    let _ = work_conn.execute_batch(&format!(
                        "DROP TABLE IF EXISTS {}; DROP TABLE IF EXISTS {};",
                        quote_ident(&rej_err_tbl),
                        quote_ident(&rej_scan_tbl)
                    ));
                    let sql = build_read_csv_sql(&CsvReadOpts {
                        stage: raw_guard.name(),
                        path: &read_path,
                        delim: &spec.delimiter,
                        has_header: spec.has_header,
                        skip_rows: spec.skip_rows,
                        ignore_errors: spec.ignore_errors,
                        no_quote,
                        rejects_table: initial_rejects,
                    });
                    match work_conn.execute_batch(&sql) {
                        Ok(()) => {
                            if spec.ignore_errors {
                                skipped_rows_count =
                                    collect_rejected_rows(&work_conn, &rej_err_tbl, &rej_scan_tbl);
                            }
                            last_err = None;
                            break;
                        }
                        Err(e) => last_err = Some(e),
                    }
                }
                if last_err.is_some() {
                    if let Ok(rej) = try_explicit_schema(
                        &work_conn,
                        &active_disk_path,
                        &read_path,
                        spec.ignore_errors,
                    ) {
                        skipped_rows_count = rej;
                        last_err = None;
                    }
                }
            }
        }

        // Stage 4: 极端脏行自动容错兜底，但强制精确统计丢弃行数并生成显式 Warning 上报前端
        if last_err.is_some() && !spec.ignore_errors {
            on_progress(
                "load",
                Some(70.0),
                "检测到极端错列脏行，启用容错模式并统计跳过行数...",
            );
            match try_explicit_schema(&work_conn, &active_disk_path, &read_path, true) {
                Ok(rej) => {
                    effective_spec.ignore_errors = true;
                    skipped_rows_count = rej;
                    used_auto_fallback = true;
                    last_err = None;
                }
                Err(e) => {
                    last_err = Some(e);
                }
            }
        }

        if let Some(err) = last_err {
            return Err(err.into());
        }

        if skipped_rows_count > 0 {
            warnings.push(format!(
                "容错导入警告：已跳过 {} 行格式异常/错列的脏数据，如需调整分隔符或编码请点击「重新加载」",
                skipped_rows_count
            ));
        } else if used_auto_fallback {
            warnings.push(
                "容错导入提示：文件包含非标准格式行，已自动启用容错模式导入，建议核对数据完整性"
                    .to_string(),
            );
        }

        let mut stmt = work_conn.prepare(&format!("DESCRIBE {}", quote_ident(raw_guard.name())))?;
        let mut raw_col_names = Vec::new();
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let name: String = row.get(0)?;
            raw_col_names.push(name);
        }
        drop(rows);
        drop(stmt);

        if raw_col_names.is_empty() {
            return Err(GridError::InvalidArgument(
                "导入文件为空或无法解析任何列".into(),
            ));
        }

        let display_names = ensure_unique_col_names(if spec.has_header {
            raw_col_names.clone()
        } else {
            (0..raw_col_names.len())
                .map(|i| (i + 1).to_string())
                .collect()
        });

        let mut columns = Vec::with_capacity(raw_col_names.len());
        let mut select_exprs = Vec::with_capacity(raw_col_names.len() + 1);
        select_exprs.push("(row_number() OVER () - 1)::BIGINT AS __rid".to_string());

        for (idx, (orig_name, disp_name)) in
            raw_col_names.iter().zip(display_names.iter()).enumerate()
        {
            let col_id = format!("c{}", idx);
            select_exprs.push(format!(
                "CAST({} AS VARCHAR) AS {}",
                quote_ident(orig_name),
                quote_ident(&col_id)
            ));
            columns.push(ColumnMeta {
                col_id,
                name: disp_name.clone(),
                data_type: ColumnType::Varchar,
                width: 140.0,
            });
        }

        on_progress("finalize", Some(85.0), "正在建立行号索引与表视图...");

        work_conn.execute_batch(&format!(
            "CREATE TABLE {phys} AS SELECT {cols} FROM {stage};",
            phys = quote_ident(phys_guard.name()),
            cols = select_exprs.join(", "),
            stage = quote_ident(raw_guard.name())
        ))?;
        drop(raw_guard);

        let total_rows: u64 = work_conn.query_row(
            &format!(
                "SELECT COUNT(*)::UBIGINT FROM {}",
                quote_ident(phys_guard.name())
            ),
            [],
            |r| r.get(0),
        )?;

        let stem = src_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("sheet");

        // 仅在最终原子注册/替换时短持主锁
        let mut inner = ws
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;

        commit_staged_sheet_atomic(
            &mut inner,
            &mut phys_guard,
            StagedSheetCommit {
                reload_target,
                desired_alias: stem,
                columns,
                total_rows,
                import_spec: Some(effective_spec),
                import_warnings: warnings,
            },
        )
    })();

    for tmp in temp_files {
        let _ = fs::remove_file(tmp);
    }

    if result.is_ok() {
        on_progress("done", Some(100.0), "导入完成");
    }
    result
}
