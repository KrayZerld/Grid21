use std::fs;

use encoding_rs::GB18030;
use grid21_lib::core::delta::flush_sheet_delta;
use grid21_lib::core::error::GridError;
use grid21_lib::core::session::SessionContext;
use grid21_lib::core::types::{
    ColumnType, ExportConfig, ExportFieldConfig, ExportTemplate, FilterKind, FilterSpec,
    ImportSpec, SortSpec, SqlSnippet,
};
use grid21_lib::core::workspace::WorkspaceManager;
use grid21_lib::ops::{
    autofill::{self, AutofillRequest},
    formula, io_export, io_import,
    join_dedup::{self, DedupRequest, JoinBringCol, JoinKeyPair, JoinRequest},
    sql_console,
    structure::{self, CellEditInput},
    view,
};
use tempfile::tempdir;

fn make_test_ws() -> (tempfile::TempDir, WorkspaceManager) {
    let dir = tempdir().unwrap();
    let sess = SessionContext::create_in_root(&dir.path().join("sessions")).unwrap();
    let cfg = dir.path().join("config");
    let ws = WorkspaceManager::new_with_paths(sess, cfg).unwrap();
    (dir, ws)
}

#[test]
fn test_gbk_csv_import_preserves_leading_zeros_and_id_card() {
    let (dir, ws) = make_test_ws();
    let csv_path = dir.path().join("orders_gbk.csv");
    let content = "订单号,身份证号,金额,客户\r\n000123,110101199001011234,125.50,张三\r\n000124,110101199002025678,200.00,李四\r\n";
    let (encoded, _, _) = GB18030.encode(content);
    fs::write(&csv_path, &encoded).unwrap();

    let sheets = io_import::import_file(&ws, csv_path.to_str().unwrap(), |_, _, _| {}).unwrap();
    assert_eq!(sheets.len(), 1);
    let sheet = &sheets[0];
    assert_eq!(sheet.total_rows, 2);
    assert!(sheet.import_warnings.is_empty());
    assert!(sheet.columns.iter().all(|c| c.data_type == ColumnType::Varchar));

    let vp = view::get_viewport(&ws, &sheet.sheet_id, 0, 10, 0, 10).unwrap();
    assert_eq!(vp.cells[0][0].as_deref(), Some("000123"));
    assert_eq!(vp.cells[0][1].as_deref(), Some("110101199001011234"));
    assert_eq!(vp.cells[0][3].as_deref(), Some("张三"));

    let stats_varchar = view::get_selection_stats(&ws, &sheet.sheet_id, 0, 1, 2, 2).unwrap();
    assert!(!stats_varchar.numeric_eligible);
    assert!(stats_varchar.sum.is_none());

    let preview =
        structure::cast_column_preview(&ws, &sheet.sheet_id, "c2", ColumnType::Double).unwrap();
    assert_eq!(preview.invalid_count, 0);
    structure::cast_column_apply(&ws, &sheet.sheet_id, "c2", ColumnType::Double, false).unwrap();

    let stats_num = view::get_selection_stats(&ws, &sheet.sheet_id, 0, 1, 2, 2).unwrap();
    assert!(stats_num.numeric_eligible);
    assert!((stats_num.sum.unwrap() - 325.5).abs() < 1e-6);

    let err = structure::edit_cells(
        &ws,
        &sheet.sheet_id,
        vec![CellEditInput {
            view_row: 0,
            col_id: "c2".into(),
            value: Some("非数字".into()),
        }],
    )
    .unwrap_err();
    assert!(matches!(err, GridError::TypeValidation(_)));

    ws.shutdown_cleanup();
}

#[test]
fn test_delta_flush_rollback_preserves_pending_edits_and_readonly_stats_no_flush() {
    let (dir, ws) = make_test_ws();
    let csv_path = dir.path().join("nums.csv");
    fs::write(&csv_path, "id,val\n1,10\n2,20\n").unwrap();
    let sheet = io_import::import_file(&ws, csv_path.to_str().unwrap(), |_, _, _| {}).unwrap()[0]
        .clone();
    structure::cast_column_apply(&ws, &sheet.sheet_id, "c1", ColumnType::BigInt, false).unwrap();

    // 1. 编辑一格后调用只读统计与复制：delta.pending 不应被刷空，delta_flags 必须仍为 true，且统计反映最新编辑
    structure::edit_cells(
        &ws,
        &sheet.sheet_id,
        vec![CellEditInput {
            view_row: 0,
            col_id: "c1".into(),
            value: Some("100".into()),
        }],
    )
    .unwrap();

    let stats = view::get_selection_stats(&ws, &sheet.sheet_id, 0, 1, 1, 1).unwrap();
    assert_eq!(stats.non_empty, 2);
    assert!((stats.sum.unwrap() - 120.0).abs() < 1e-6);
    assert!((stats.avg.unwrap() - 60.0).abs() < 1e-6);

    let tsv = view::copy_selection_tsv(&ws, &sheet.sheet_id, 0, 1, 0, 1).unwrap();
    assert_eq!(tsv, "1\t100\n2\t20");

    let vp = view::get_viewport(&ws, &sheet.sheet_id, 0, 5, 0, 2).unwrap();
    assert_eq!(vp.cells[0][1].as_deref(), Some("100"));
    assert!(vp.delta_flags[0][1], "只读统计/复制绝不应清空未落盘编辑角标");

    // 2. 模拟 flush_sheet_delta 事务内失败（注入无法 CAST 为 BIGINT 的坏值），确认 ROLLBACK 后 pending 完整保留
    {
        let mut inner = ws.inner.lock().unwrap();
        let inner_ref = &mut *inner;
        let meta = inner_ref.sheets[0].clone();
        let phys = WorkspaceManager::phys_table_name(&meta.sheet_id);
        let delta = inner_ref.deltas.get_mut(&meta.sheet_id).unwrap();
        delta.set_override(1, "c1".into(), Some("BAD_INT_FORCE_ROLLBACK".into()));
        let count_before = delta.pending_cell_count();
        assert_eq!(count_before, 2);

        let err = flush_sheet_delta(&inner_ref.conn, &phys, &meta, delta).unwrap_err();
        assert!(matches!(err, GridError::DuckDb(_)));
        // 关键断言：失败后内存中的 pending 编辑不能丢失！
        assert_eq!(delta.pending_cell_count(), 2);
        assert_eq!(
            delta.get_override(0, "c1").and_then(|v| v.as_deref()),
            Some("100")
        );
    }

    ws.shutdown_cleanup();
}

#[test]
fn test_batch_edit_and_paste_tsv_failure_no_partial_pollution() {
    let (dir, ws) = make_test_ws();
    let csv_path = dir.path().join("strict.csv");
    fs::write(&csv_path, "id,amount\n1,10\n2,20\n").unwrap();
    let sheet = io_import::import_file(&ws, csv_path.to_str().unwrap(), |_, _, _| {}).unwrap()[0]
        .clone();
    structure::cast_column_apply(&ws, &sheet.sheet_id, "c1", ColumnType::BigInt, false).unwrap();

    // 批量编辑第 2 格失败 -> 第 1 格绝不能被写入 delta.pending
    let err = structure::edit_cells(
        &ws,
        &sheet.sheet_id,
        vec![
            CellEditInput {
                view_row: 0,
                col_id: "c1".into(),
                value: Some("999".into()),
            },
            CellEditInput {
                view_row: 1,
                col_id: "c1".into(),
                value: Some("not_a_number".into()),
            },
        ],
    )
    .unwrap_err();
    assert!(matches!(err, GridError::TypeValidation(_)));

    let vp = view::get_viewport(&ws, &sheet.sheet_id, 0, 5, 0, 2).unwrap();
    assert_eq!(vp.cells[0][1].as_deref(), Some("10"));
    assert!(!vp.delta_flags[0][1]);

    // 粘贴超出末尾且第 3 行类型非法 -> 既不能修改旧数据，也不能残留追加空行
    let paste_err =
        structure::paste_tsv(&ws, &sheet.sheet_id, 0, 1, "111\n222\ninvalid_int\n").unwrap_err();
    assert!(matches!(paste_err, GridError::TypeValidation(_)));
    let sheets_after = ws.list_sheets().unwrap();
    assert_eq!(sheets_after[0].total_rows, 2);
    let vp2 = view::get_viewport(&ws, &sheet.sheet_id, 0, 5, 0, 2).unwrap();
    assert_eq!(vp2.cells[0][1].as_deref(), Some("10"));

    // 合法粘贴：验证空行保留与带引号多行文本
    structure::paste_tsv(&ws, &sheet.sheet_id, 0, 0, "\"line1\nline2\"\t30\n\t40\n3\t50\n").unwrap();
    let vp3 = view::get_viewport(&ws, &sheet.sheet_id, 0, 5, 0, 2).unwrap();
    assert_eq!(vp3.total_visible_rows, 3);
    assert_eq!(vp3.cells[0][0].as_deref(), Some("line1\nline2"));
    assert_eq!(vp3.cells[1][0], None);
    assert_eq!(vp3.cells[1][1].as_deref(), Some("40"));
    assert_eq!(vp3.cells[2][0].as_deref(), Some("3"));

    // 验证复制含换行单元格时按 RFC 4180 转义而非篡改为空格
    let copied = view::copy_selection_tsv(&ws, &sheet.sheet_id, 0, 0, 0, 0).unwrap();
    assert_eq!(copied, "\"line1\nline2\"");

    ws.shutdown_cleanup();
}

#[test]
fn test_delta_undo_redo_filter_view_and_magic_null_string() {
    let (dir, ws) = make_test_ws();
    let csv_path = dir.path().join("items.csv");
    fs::write(
        &csv_path,
        "id,name,city\n1,A,Beijing\n2,B,__GRID21_NULL__\n3,C,Beijing\n4,D,\n",
    )
    .unwrap();

    let sheet = io_import::import_file(&ws, csv_path.to_str().unwrap(), |_, _, _| {}).unwrap()[0]
        .clone();

    // 验证字面值 "__GRID21_NULL__" 不会被误判为 NULL
    let lit_filtered = view::apply_sort_filter(
        &ws,
        &sheet.sheet_id,
        vec![],
        vec![FilterSpec {
            col_id: "c2".into(),
            kind: FilterKind::ValuesIn,
            values: vec!["__GRID21_NULL__".into()],
            include_null: false,
            value: None,
            value2: None,
        }],
    )
    .unwrap();
    assert_eq!(lit_filtered.visible_rows, 1);
    let lit_vp = view::get_viewport(&ws, &sheet.sheet_id, 0, 5, 0, 3).unwrap();
    assert_eq!(lit_vp.cells[0][0].as_deref(), Some("2"));
    assert_eq!(lit_vp.cells[0][2].as_deref(), Some("__GRID21_NULL__"));

    // 验证 include_null=true 精确筛选出真正的 NULL 行
    let null_filtered = view::apply_sort_filter(
        &ws,
        &sheet.sheet_id,
        vec![],
        vec![FilterSpec {
            col_id: "c2".into(),
            kind: FilterKind::ValuesIn,
            values: vec![],
            include_null: true,
            value: None,
            value2: None,
        }],
    )
    .unwrap();
    assert_eq!(null_filtered.visible_rows, 1);
    let null_vp = view::get_viewport(&ws, &sheet.sheet_id, 0, 5, 0, 3).unwrap();
    assert_eq!(null_vp.cells[0][0].as_deref(), Some("4"));

    // 激活筛选+倒序：Beijing (orig_rid 2, 0)
    let filtered = view::apply_sort_filter(
        &ws,
        &sheet.sheet_id,
        vec![SortSpec {
            col_id: "c0".into(),
            direction: "DESC".into(),
        }],
        vec![FilterSpec {
            col_id: "c2".into(),
            kind: FilterKind::Equals,
            values: vec![],
            include_null: false,
            value: Some("Beijing".into()),
            value2: None,
        }],
    )
    .unwrap();
    assert!(filtered.has_active_view);
    assert_eq!(filtered.visible_rows, 2);

    structure::edit_cells(
        &ws,
        &sheet.sheet_id,
        vec![CellEditInput {
            view_row: 0,
            col_id: "c1".into(),
            value: Some("C_Edited".into()),
        }],
    )
    .unwrap();
    let vp = view::get_viewport(&ws, &sheet.sheet_id, 0, 5, 0, 3).unwrap();
    assert_eq!(vp.cells[0][1].as_deref(), Some("C_Edited"));

    let blocked = join_dedup::preview_dedup(&ws, &sheet.sheet_id, &["c2".into()]).unwrap_err();
    assert!(matches!(blocked, GridError::ActiveViewBlocked(_)));

    structure::undo(&ws, &sheet.sheet_id).unwrap();
    let vp_after_undo = view::get_viewport(&ws, &sheet.sheet_id, 0, 5, 0, 3).unwrap();
    assert_eq!(vp_after_undo.cells[0][1].as_deref(), Some("C"));

    structure::redo(&ws, &sheet.sheet_id).unwrap();
    let mat = view::materialize_view(&ws, &sheet.sheet_id).unwrap();
    assert_eq!(mat.total_rows, 2);
    let mat_vp = view::get_viewport(&ws, &mat.sheet_id, 0, 5, 0, 3).unwrap();
    assert_eq!(mat_vp.cells[0][1].as_deref(), Some("C_Edited"));

    view::clear_view(&ws, &sheet.sheet_id).unwrap();
    ws.shutdown_cleanup();
}

#[test]
fn test_vlookup_dedup_and_sql_console_security_hardening() {
    let (dir, ws) = make_test_ws();
    let left_csv = dir.path().join("orders.csv");
    let right_csv = dir.path().join("users.csv");
    fs::write(&left_csv, "oid,uid,qty,price\nO1,U1,2,10\nO2,U2,3,20\nO3,U9,1,5\n").unwrap();
    fs::write(&right_csv, "uid,uname\nU1,Alice\nU1,Alice_Dup\nU2,Bob\n").unwrap();

    let left = io_import::import_file(&ws, left_csv.to_str().unwrap(), |_, _, _| {}).unwrap()[0]
        .clone();
    let right = io_import::import_file(&ws, right_csv.to_str().unwrap(), |_, _, _| {}).unwrap()[0]
        .clone();

    // 收紧校验：append_left 必须拒绝标准 LEFT JOIN（会因右表重复键导致主表膨胀）
    let reject_left = join_dedup::run_vlookup_join(
        &ws,
        JoinRequest {
            left_sheet_id: left.sheet_id.clone(),
            right_sheet_id: right.sheet_id.clone(),
            keys: vec![JoinKeyPair {
                left_col_id: "c1".into(),
                right_col_id: "c0".into(),
            }],
            bring_cols: vec![JoinBringCol {
                right_col_id: "c1".into(),
                output_name: "客户名".into(),
            }],
            mode: "left".into(),
            cast_keys_as_text: false,
            output_mode: "append_left".into(),
            output_sheet_name: None,
        },
    )
    .unwrap_err();
    assert!(matches!(reject_left, GridError::InvalidArgument(_)));

    // VLOOKUP 严格去重模式允许输出新表与追加当前表
    let join_res = join_dedup::run_vlookup_join(
        &ws,
        JoinRequest {
            left_sheet_id: left.sheet_id.clone(),
            right_sheet_id: right.sheet_id.clone(),
            keys: vec![JoinKeyPair {
                left_col_id: "c1".into(),
                right_col_id: "c0".into(),
            }],
            bring_cols: vec![JoinBringCol {
                right_col_id: "c1".into(),
                output_name: "客户名".into(),
            }],
            mode: "vlookup".into(),
            cast_keys_as_text: false,
            output_mode: "new_sheet".into(),
            output_sheet_name: Some("orders_enriched".into()),
        },
    )
    .unwrap();
    assert_eq!(join_res.total_rows, 3);
    assert_eq!(join_res.matched_rows, 2);
    assert_eq!(join_res.unmatched_rows, 1);

    let vp = view::get_viewport(&ws, &join_res.sheet.sheet_id, 0, 5, 0, 6).unwrap();
    assert_eq!(vp.cells[0][4].as_deref(), Some("Alice"));
    assert_eq!(vp.cells[1][4].as_deref(), Some("Bob"));
    assert_eq!(vp.cells[2][4].as_deref(), None);

    // 批量去重（replace_current + export_duplicates_sheet）
    let prev = join_dedup::preview_dedup(&ws, &right.sheet_id, &["c0".into()]).unwrap();
    assert_eq!(prev.duplicate_rows, 1);
    let dedup_res = join_dedup::run_dedup(
        &ws,
        DedupRequest {
            sheet_id: right.sheet_id.clone(),
            key_col_ids: vec!["c0".into()],
            keep_strategy: "first".into(),
            output_mode: "replace_current".into(),
            export_duplicates_sheet: true,
        },
    )
    .unwrap();
    assert_eq!(dedup_res.remaining_rows, 2);
    assert_eq!(dedup_res.removed_rows, 1);
    assert_eq!(dedup_res.duplicates_sheet.unwrap().total_rows, 1);

    // SQL 控制台安全防线渗透测试（必须全部拦截）
    let attack_sqls = [
        "DROP TABLE orders;",
        "SELECT * FROM orders; DROP TABLE orders;",
        "WITH t AS (SELECT 1) INSERT\nINTO orders VALUES (1,2,3,4)",
        "SELECT * FROM read_text('C:/Windows/win.ini')",
        "SELECT * FROM read_csv_auto('orders.csv')",
        "SELECT * FROM glob('*')",
        "SELECT * FROM 'orders.csv'",
        "SELECT * FROM duckdb_secrets()",
        "SELECT * FROM information_schema.tables",
        "SELECT * FROM \"__phys_s_12345\"",
        "/* outer /* nested */ */ DROP TABLE orders",
        "EXPLAIN SELECT * FROM orders",
    ];
    for sql in attack_sqls {
        let err = sql_console::execute_sql_query(&ws, sql, None).unwrap_err();
        assert!(
            matches!(err, GridError::SqlReadOnlyViolation(_)),
            "SQL 应当被只读防线拦截却放行了: {} -> {:?}",
            sql,
            err
        );
    }

    // 不得误杀合法字符串字面量与 Dollar-quoted 字符串
    let safe_lit = sql_console::execute_sql_query(
        &ws,
        "SELECT 'please update & delete this note' AS msg, $$drop table safely$$ AS d FROM orders LIMIT 1",
        Some("safe_literals"),
    )
    .unwrap();
    assert_eq!(safe_lit.row_count, 1);
    let lit_vp = view::get_viewport(&ws, &safe_lit.sheet.sheet_id, 0, 2, 0, 2).unwrap();
    assert_eq!(
        lit_vp.cells[0][0].as_deref(),
        Some("please update & delete this note")
    );
    assert_eq!(lit_vp.cells[0][1].as_deref(), Some("drop table safely"));

    // 正常只读查询物化且不泄露 __rid
    let sql_res = sql_console::execute_sql_query(
        &ws,
        "SELECT oid, \"客户名\" FROM orders_enriched WHERE \"客户名\" IS NOT NULL",
        Some("valid_orders"),
    )
    .unwrap();
    assert_eq!(sql_res.row_count, 2);
    assert_eq!(sql_res.sheet.columns.len(), 2);

    ws.shutdown_cleanup();
}

#[test]
fn test_formula_ast_security_and_vectorized_autofill_no_lpad_truncation() {
    let (dir, ws) = make_test_ws();
    let csv_path = dir.path().join("fill_big.csv");
    let mut csv_data = String::from("code,price,qty,total\nORD-098,10.5,2,\nORD-099,20.0,3,\n");
    for _ in 0..5_100 {
        csv_data.push_str(",30.0,4,\n");
    }
    fs::write(&csv_path, &csv_data).unwrap();

    let sheet = io_import::import_file(&ws, csv_path.to_str().unwrap(), |_, _, _| {}).unwrap()[0]
        .clone();
    assert_eq!(sheet.total_rows, 5_102);

    // 1. 公式 AST 注入拦截测试
    let bad_formulas = [
        "=1) AS VARCHAR), c0 = 'pwned' WHERE 1=1 --",
        "=(SELECT 1)",
        "=read_text('C:/Windows/win.ini')",
        "=1; DROP TABLE fill_big",
        "=1 /* comment */ + 2",
    ];
    for expr in bad_formulas {
        assert!(
            formula::translate_column_formula(expr, &sheet.columns).is_err(),
            "恶意公式本应被 AST 解析器拦截: {}",
            expr
        );
    }

    // 2. 超过 5,000 行走 DuckDB 向量化路径的 PrefixNumber 填充：ORD-098, ORD-099 -> ORD-100 ... ORD-1000 ... ORD-5199
    let fill_code = autofill::run_autofill(
        &ws,
        AutofillRequest {
            sheet_id: sheet.sheet_id.clone(),
            col_id: "c0".into(),
            source_start_row: 0,
            source_end_row: 1,
            target_end_row: None,
            force_increment: false,
            formula_expr: None,
        },
    )
    .unwrap();
    assert!(fill_code.used_vectorized_sql);
    assert_eq!(fill_code.filled_rows, 5_100);

    // 关键断言：跨越 3 位位宽到 4 位时绝不能被 lpad 截断成 ORD-100！
    let vp_100 = view::get_viewport(&ws, &sheet.sheet_id, 2, 1, 0, 1).unwrap();
    assert_eq!(vp_100.cells[0][0].as_deref(), Some("ORD-100"));
    let vp_1000 = view::get_viewport(&ws, &sheet.sheet_id, 902, 1, 0, 1).unwrap();
    assert_eq!(vp_1000.cells[0][0].as_deref(), Some("ORD-1000"));
    let vp_tail = view::get_viewport(&ws, &sheet.sheet_id, 5_101, 1, 0, 1).unwrap();
    assert_eq!(vp_tail.cells[0][0].as_deref(), Some("ORD-5199"));

    // 3. 合法复杂公式（ROUND + CASE WHEN）求值与整列填充
    structure::cast_column_apply(&ws, &sheet.sheet_id, "c1", ColumnType::Double, false).unwrap();
    structure::cast_column_apply(&ws, &sheet.sheet_id, "c2", ColumnType::Double, false).unwrap();
    structure::cast_column_apply(&ws, &sheet.sheet_id, "c3", ColumnType::Double, true).unwrap();

    let edit_res = structure::edit_cells(
        &ws,
        &sheet.sheet_id,
        vec![CellEditInput {
            view_row: 0,
            col_id: "c3".into(),
            value: Some("=ROUND(CASE WHEN [qty] > 2 THEN [price] * [qty] ELSE [price] * 2 END, 2)".into()),
        }],
    )
    .unwrap();
    assert_eq!(edit_res.resolved_values[0].as_deref(), Some("21.0"));

    autofill::run_autofill(
        &ws,
        AutofillRequest {
            sheet_id: sheet.sheet_id.clone(),
            col_id: "c3".into(),
            source_start_row: 0,
            source_end_row: 0,
            target_end_row: None,
            force_increment: false,
            formula_expr: edit_res.formula_hint,
        },
    )
    .unwrap();
    let vp_calc = view::get_viewport(&ws, &sheet.sheet_id, 5_101, 1, 3, 1).unwrap();
    assert_eq!(vp_calc.cells[0][0].as_deref(), Some("120.0"));

    ws.shutdown_cleanup();
}

#[test]
fn test_exports_verify_real_content_decimals_and_18digit_bigint_precision() {
    let (dir, ws) = make_test_ws();
    let csv_path = dir.path().join("export_src.csv");
    fs::write(
        &csv_path,
        "snowflake_id,price,note\n1234567890123456789,21,普通\n1234567890123456791,35.5,\"含,逗号和\"\"引号\"\"\"\n",
    )
    .unwrap();

    let sheet = io_import::import_file(&ws, csv_path.to_str().unwrap(), |_, _, _| {}).unwrap()[0]
        .clone();
    structure::cast_column_apply(&ws, &sheet.sheet_id, "c0", ColumnType::BigInt, false).unwrap();
    structure::cast_column_apply(&ws, &sheet.sheet_id, "c1", ColumnType::Double, false).unwrap();

    let fields = vec![
        ExportFieldConfig {
            col_id: "c0".into(),
            output_name: "snowflake_id".into(),
            included: true,
            force_text: false, // 故意不勾 force_text，验证超 2^53 的 BIGINT 在 XLSX 中自动以文本保精度
            date_format: None,
            decimal_places: None,
        },
        ExportFieldConfig {
            col_id: "c1".into(),
            output_name: "price".into(),
            included: true,
            force_text: false,
            date_format: None,
            decimal_places: Some(2),
        },
        ExportFieldConfig {
            col_id: "c2".into(),
            output_name: "note".into(),
            included: true,
            force_text: false,
            date_format: None,
            decimal_places: None,
        },
    ];

    // 1. CSV 导出：验证 UTF-8 BOM、保留 2 位尾随零 "21.00" 与引号转义
    let csv_out = dir.path().join("out.csv");
    io_export::run_export(
        &ws,
        &ExportConfig {
            sheet_id: sheet.sheet_id.clone(),
            target_path: csv_out.to_string_lossy().into_owned(),
            format: "csv".into(),
            use_active_view: false,
            delimiter: ",".into(),
            encoding: "utf8-bom".into(),
            quote_all: false,
            null_repr: "".into(),
            xlsx_split_mode: "sheets".into(),
            xlsx_chunk_rows: 1_000_000,
            parquet_compression: "snappy".into(),
            fields: fields.clone(),
        },
        |_, _, _| {},
    )
    .unwrap();
    let raw_bytes = fs::read(&csv_out).unwrap();
    assert!(raw_bytes.starts_with(&[0xEF, 0xBB, 0xBF]));
    let text = std::str::from_utf8(&raw_bytes[3..]).unwrap();
    assert!(
        text.contains("1234567890123456789,21.00,普通"),
        "CSV 导出内容不符合预期:\n{}",
        text
    );
    assert!(
        text.contains("1234567890123456791,35.50,\"含,逗号和\"\"引号\"\"\""),
        "CSV 导出内容不符合预期:\n{}",
        text
    );

    // 2. XLSX 导出后回读：验证 19 位雪花 ID 一字不差无 f64 低位精度截断
    let xlsx_out = dir.path().join("out.xlsx");
    io_export::run_export(
        &ws,
        &ExportConfig {
            sheet_id: sheet.sheet_id.clone(),
            target_path: xlsx_out.to_string_lossy().into_owned(),
            format: "xlsx".into(),
            use_active_view: false,
            delimiter: ",".into(),
            encoding: "utf8".into(),
            quote_all: false,
            null_repr: "".into(),
            xlsx_split_mode: "sheets".into(),
            xlsx_chunk_rows: 1_000_000,
            parquet_compression: "snappy".into(),
            fields: fields.clone(),
        },
        |_, _, _| {},
    )
    .unwrap();
    let reimported_xlsx =
        io_import::import_file(&ws, xlsx_out.to_str().unwrap(), |_, _, _| {}).unwrap();
    let vp_xlsx = view::get_viewport(&ws, &reimported_xlsx[0].sheet_id, 0, 5, 0, 3).unwrap();
    assert_eq!(vp_xlsx.cells[0][0].as_deref(), Some("1234567890123456789"));
    assert_eq!(vp_xlsx.cells[1][0].as_deref(), Some("1234567890123456791"));
    assert_eq!(vp_xlsx.cells[1][2].as_deref(), Some("含,逗号和\"引号\""));

    // 3. Parquet 导出后回读：验证真实数据完整性
    let pq_out = dir.path().join("out.parquet");
    io_export::run_export(
        &ws,
        &ExportConfig {
            sheet_id: sheet.sheet_id.clone(),
            target_path: pq_out.to_string_lossy().into_owned(),
            format: "parquet".into(),
            use_active_view: false,
            delimiter: ",".into(),
            encoding: "utf8".into(),
            quote_all: false,
            null_repr: "".into(),
            xlsx_split_mode: "sheets".into(),
            xlsx_chunk_rows: 1_000_000,
            parquet_compression: "zstd".into(),
            fields,
        },
        |_, _, _| {},
    )
    .unwrap();
    let reimported_pq =
        io_import::import_file(&ws, pq_out.to_str().unwrap(), |_, _, _| {}).unwrap();
    assert_eq!(reimported_pq[0].total_rows, 2);
    let vp_pq = view::get_viewport(&ws, &reimported_pq[0].sheet_id, 0, 5, 0, 3).unwrap();
    assert_eq!(vp_pq.cells[0][0].as_deref(), Some("1234567890123456789"));
    assert_eq!(vp_pq.cells[1][2].as_deref(), Some("含,逗号和\"引号\""));

    ws.shutdown_cleanup();
}

#[test]
fn test_dirty_pipe_erp_csv_reports_exact_skipped_rows_warning() {
    let (dir, ws) = make_test_ws();
    let csv_path = dir.path().join("POList_dirty.txt");
    let raw_text = "Org|Vendor|Desc|Amount|Flag|Note\r\n\
         Hosp|1010027462|上海嘉定光电仪器有限公司 15\"显示器|3500.00|否|正常\r\n\
         Hosp|1010027463|医学、研究与实验|1200.00|是|\0|extra_tail\r\n\
         Hosp|1010027464|缺少末尾两列|500.00\r\n\
         Hosp|1010027465|#井号开头字段|888.00|否|尾部正常\r\n";
    assert!(raw_text.as_bytes().contains(&0u8));
    let (encoded, _, _) = GB18030.encode(raw_text);
    fs::write(&csv_path, &encoded).unwrap();

    let sheets = io_import::import_file(&ws, csv_path.to_str().unwrap(), |_, _, _| {}).unwrap();
    assert_eq!(sheets.len(), 1);
    let sheet = &sheets[0];
    assert_eq!(sheet.columns.len(), 6);
    // 精确断言全部 4 行数据（不再使用放水的 >= 3）
    assert_eq!(sheet.total_rows, 4);

    let vp = view::get_viewport(&ws, &sheet.sheet_id, 0, 10, 0, 6).unwrap();
    assert_eq!(
        vp.cells[0][2].as_deref(),
        Some("上海嘉定光电仪器有限公司 15\"显示器")
    );
    assert_eq!(vp.cells[0][3].as_deref(), Some("3500.00"));
    assert_eq!(vp.cells[1][1].as_deref(), Some("1010027463"));
    assert_eq!(vp.cells[1][4].as_deref(), Some("是"));
    assert_eq!(vp.cells[2][1].as_deref(), Some("1010027464"));
    assert_eq!(vp.cells[2][4], None);
    assert_eq!(vp.cells[3][2].as_deref(), Some("#井号开头字段"));
    assert_eq!(vp.cells[3][5].as_deref(), Some("尾部正常"));

    // 额外测试：构造超长损坏行触发 Stage 4 容错模式，验证 import_warnings 强制上报警告不静默吞错
    let corrupt_path = dir.path().join("corrupt_line.csv");
    let huge_bad_line = format!("bad,{}", "x".repeat(11 * 1024 * 1024));
    let corrupt_content = format!("a,b\n1,ok1\n{}\n2,ok2\n", huge_bad_line);
    fs::write(&corrupt_path, corrupt_content).unwrap();
    let corrupt_sheets =
        io_import::import_file(&ws, corrupt_path.to_str().unwrap(), |_, _, _| {}).unwrap();
    let cs = &corrupt_sheets[0];
    assert_eq!(cs.total_rows, 2);
    assert!(
        cs.import_warnings
            .iter()
            .any(|w| w.contains("已跳过 1 行") || w.contains("容错导入")),
        "触发 Stage 4 容错导入时必须产生显式警告，实际 warnings: {:?}",
        cs.import_warnings
    );

    ws.shutdown_cleanup();
}

#[test]
fn test_structure_ops_ordering_find_replace_reload_and_config_atomicity() {
    let (dir, ws) = make_test_ws();
    let csv_path = dir.path().join("big_order.csv");
    let mut content = String::from("seq,tag,path\n");
    for i in 0..10_000u64 {
        let tag = if i == 0 {
            "target_col1"
        } else if i < 250 {
            "HIT"
        } else {
            "normal"
        };
        let path_col = if i == 0 { "HIT_in_col2" } else { "foo_bar" };
        content.push_str(&format!("{},{},{}\n", i, tag, path_col));
    }
    fs::write(&csv_path, &content).unwrap();

    let sheet = io_import::import_file(&ws, csv_path.to_str().unwrap(), |_, _, _| {}).unwrap()[0]
        .clone();
    assert_eq!(sheet.total_rows, 10_000);

    // 1. 验证 find_matches 按行优先：即使第 1 列有 249 条 HIT，第 2 列第 0 行的 HIT_in_col2 必须排在第 1 位！
    let hits = structure::find_matches(&ws, &sheet.sheet_id, "HIT", None, false, 10).unwrap();
    assert_eq!(hits.len(), 10);
    assert_eq!(hits[0].view_row, 0);
    assert_eq!(hits[0].col_index, 2);
    assert_eq!(hits[0].value, "HIT_in_col2");

    // 2. 验证 replace_all 不区分大小写替换为含 \1 反斜杠的 Windows 路径不被 regexp_replace 破坏
    let rep = structure::replace_all(
        &ws,
        &sheet.sheet_id,
        "FOO",
        r"C:\1\test",
        Some("c2"),
        false,
    )
    .unwrap();
    assert_eq!(rep.replaced_count, 9_999);
    let vp_rep = view::get_viewport(&ws, &sheet.sheet_id, 1, 2, 2, 1).unwrap();
    assert_eq!(vp_rep.cells[0][0].as_deref(), Some(r"C:\1\test_bar"));

    // 3. 验证 10,000 行 delete_rows 与 apply_sort_filter 在 preserve_insertion_order=false 下严格保序
    structure::cast_column_apply(&ws, &sheet.sheet_id, "c0", ColumnType::BigInt, false).unwrap();
    let after_del = structure::delete_rows(&ws, &sheet.sheet_id, 100, 199).unwrap();
    assert_eq!(after_del.total_rows, 9_900);
    let vp_del = view::get_viewport(&ws, &sheet.sheet_id, 98, 5, 0, 1).unwrap();
    assert_eq!(vp_del.cells[0][0].as_deref(), Some("98"));
    assert_eq!(vp_del.cells[1][0].as_deref(), Some("99"));
    assert_eq!(vp_del.cells[2][0].as_deref(), Some("200"));
    assert_eq!(vp_del.cells[3][0].as_deref(), Some("201"));

    let sorted = view::apply_sort_filter(
        &ws,
        &sheet.sheet_id,
        vec![SortSpec {
            col_id: "c0".into(),
            direction: "DESC".into(),
        }],
        vec![],
    )
    .unwrap();
    assert_eq!(sorted.visible_rows, 9_900);
    let vp_top = view::get_viewport(&ws, &sheet.sheet_id, 0, 5, 0, 1).unwrap();
    assert_eq!(vp_top.cells[0][0].as_deref(), Some("9999"));
    assert_eq!(vp_top.cells[1][0].as_deref(), Some("9998"));
    assert_eq!(vp_top.cells[4][0].as_deref(), Some("9995"));
    view::clear_view(&ws, &sheet.sheet_id).unwrap();

    // 4. 列管理与非法 reorder_columns 拦截
    let added = structure::add_column(&ws, &sheet.sheet_id, "extra", None).unwrap();
    assert_eq!(added.columns.len(), 4);
    let bad_reorder = structure::reorder_columns(
        &ws,
        &sheet.sheet_id,
        vec!["c0".into(), "c0".into(), "c1".into(), "c2".into()],
    )
    .unwrap_err();
    assert!(matches!(bad_reorder, GridError::InvalidArgument(_)));

    let renamed_col = structure::rename_column(&ws, &sheet.sheet_id, "c3", "extra_new").unwrap();
    assert_eq!(renamed_col.columns[3].name, "extra_new");
    let undone_col = structure::undo(&ws, &sheet.sheet_id).unwrap();
    assert_eq!(undone_col.columns[3].name, "extra");
    let dropped = structure::drop_column(&ws, &sheet.sheet_id, "c3").unwrap();
    assert_eq!(dropped.columns.len(), 3);

    // 5. reload_sheet 指向不存在文件失败时，原表数据必须毫发无损
    let reload_err = io_import::reload_sheet(
        &ws,
        &sheet.sheet_id,
        &ImportSpec {
            source_path: dir.path().join("missing_file.csv").to_string_lossy().into_owned(),
            format: "csv".into(),
            encoding: "utf8".into(),
            delimiter: ",".into(),
            has_header: true,
            skip_rows: 0,
            ignore_errors: false,
            sheet_name: None,
        },
        |_, _, _| {},
    )
    .unwrap_err();
    assert!(matches!(reload_err, GridError::DuckDb(_) | GridError::Io(_)));
    let still_intact = view::get_viewport(&ws, &sheet.sheet_id, 0, 2, 0, 1).unwrap();
    assert_eq!(still_intact.total_visible_rows, 9_900);
    assert_eq!(still_intact.cells[0][0].as_deref(), Some("0"));

    // 6. 原子配置读写与锁文件孤儿清理测试
    let saved_tpls = ws
        .save_export_template(ExportTemplate {
            id: "t1".into(),
            name: "测试模板".into(),
            format: "csv".into(),
            delimiter: ",".into(),
            encoding: "utf8-bom".into(),
            quote_all: false,
            null_repr: "".into(),
            xlsx_split_mode: "files".into(),
            xlsx_chunk_rows: 1_000_000,
            parquet_compression: "snappy".into(),
            fields: vec![],
        })
        .unwrap();
    assert_eq!(saved_tpls.len(), 1);
    assert_eq!(ws.delete_export_template("t1").unwrap().len(), 0);

    let saved_snips = ws
        .save_sql_snippet(SqlSnippet {
            id: "s1".into(),
            name: "常用".into(),
            sql: "SELECT 1".into(),
            updated_at: "2026-12-01".into(),
        })
        .unwrap();
    assert_eq!(saved_snips.len(), 1);
    assert_eq!(ws.delete_sql_snippet("s1").unwrap().len(), 0);

    // 模拟孤儿会话目录 vs 存活会话目录
    let orphan_root = dir.path().join("orphan_test");
    let alive_sess = SessionContext::create_in_root(&orphan_root).unwrap();
    let dead_dir = orphan_root.join("99999_deaddeaddead");
    fs::create_dir_all(&dead_dir).unwrap();
    fs::write(dead_dir.join("session.lock"), b"").unwrap();

    let cleaned = SessionContext::cleanup_orphan_sessions(&orphan_root);
    assert_eq!(cleaned, 1);
    assert!(!dead_dir.exists(), "孤儿会话目录必须被清理");
    assert!(alive_sess.session_dir.exists(), "持锁存活会话目录绝不可误删");
    alive_sess.cleanup().unwrap();

    ws.shutdown_cleanup();
}
