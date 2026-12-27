use std::fs;

use encoding_rs::GB18030;
use grid21_lib::domain::core::delta::flush_sheet_delta;
use grid21_lib::domain::core::error::GridError;
use grid21_lib::domain::core::session::SessionContext;
use grid21_lib::domain::core::types::{
    ColumnType, ExportConfig, ExportFieldConfig, FilterKind, FilterSpec, ImportSpec, SortSpec,
    SqlSnippet,
};
use grid21_lib::domain::core::workspace::{CloseSheetResult, WorkspaceManager};
use grid21_lib::domain::ops::{
    autofill::{self, AutofillRequest},
    formula, io_export, io_import,
    join_dedup::{self, DedupRequest, JoinBringCol, JoinKeyPair, JoinRequest, MergeRequest},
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

fn revision(ws: &WorkspaceManager, id: &str) -> u64 {
    ws.inner.lock().unwrap().sheet_revision(id)
}

#[test]
fn stale_delete_and_tail_paste_history() {
    let (_dir, ws) = make_test_ws();
    let id = ws
        .create_blank_sheet(None, Some(2), Some(1))
        .unwrap()
        .sheet_id;
    let old = revision(&ws, &id);
    structure::paste_tsv(&ws, &id, old, 1, 0, "old", false).unwrap();
    assert!(structure::delete_rows(&ws, &id, old, 0, 1).is_err());
    assert!(ws.inner.lock().unwrap().deltas[&id].has_pending());
    structure::paste_tsv(&ws, &id, revision(&ws, &id), 1, 0, "new\na\nb", false).unwrap();
    WorkspaceManager::flush_sheet_inner(&mut ws.inner.lock().unwrap(), &id).unwrap();
    assert_eq!(structure::undo(&ws, &id).unwrap().total_rows, 2);
    assert_eq!(
        view::get_viewport(&ws, &id, 1, 3, 0, 1).unwrap().cells,
        vec![vec![Some("old".to_string())]]
    );
    assert_eq!(structure::redo(&ws, &id).unwrap().visible_rows, 4);
    assert_eq!(
        view::copy_selection_tsv(&ws, &id, 1, 3, 0, 0)
            .unwrap()
            .trim(),
        "new\na\nb"
    );
    // Inject a missing physical column to fail the old-value read after append.
    let mut inner = ws.inner.lock().unwrap();
    inner.sheets[0].columns[0].col_id = "missing".into();
    drop(inner);
    assert!(structure::paste_tsv(&ws, &id, revision(&ws, &id), 3, 0, "x\ny", false).is_err());
    let inner = ws.inner.lock().unwrap();
    let count: u64 = inner
        .conn
        .query_row(
            &format!(
                "SELECT COUNT(*) FROM {}",
                WorkspaceManager::phys_table_name(&id)
            ),
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 4);
    assert_eq!(inner.sheets[0].total_rows, 4);
}

#[test]
fn long_cycles_and_scientific_steps() {
    let (_dir, ws) = make_test_ws();
    for end in [2005, 7000] {
        let id = ws
            .create_blank_sheet(None, Some(end + 1), Some(3))
            .unwrap()
            .sheet_id;
        let source = (0..1001)
            .map(|i| {
                if i == 1000 {
                    "tail"
                } else if i % 2 == 0 {
                    "A"
                } else {
                    "B"
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        for (col, src, source_end_row) in [
            (0, source.as_str(), 1000),
            (1, "1e-3\n2e-3", 1),
            (2, "1.2e-3\n2.4e-3", 1),
        ] {
            structure::paste_tsv(&ws, &id, revision(&ws, &id), 0, col, src, false).unwrap();
            let result = autofill::run_autofill(
                &ws,
                AutofillRequest {
                    sheet_id: id.clone(),
                    expected_revision: revision(&ws, &id),
                    col_id: format!("c{col}"),
                    source_start_row: 0,
                    source_end_row,
                    target_end_row: Some(end),
                    force_increment: false,
                    formula_expr: None,
                },
            )
            .unwrap();
            assert_eq!(result.used_vectorized_sql, end == 7000);
        }
        let vp = view::get_viewport(&ws, &id, 2001, 2, 0, 1).unwrap();
        assert_eq!(vp.cells[0][0].as_deref(), Some("tail"));
        assert_eq!(vp.cells[1][0].as_deref(), Some("A"));
        let vp = view::get_viewport(&ws, &id, 2, 1, 1, 2).unwrap();
        assert_eq!(vp.cells[0][0].as_deref(), Some("0.003"));
        assert_eq!(vp.cells[0][1].as_deref(), Some("0.0036"));
    }
}

#[test]
fn exact_types_in_sql_and_parquet() {
    let (dir, ws) = make_test_ws();
    let sql = "SELECT 18446744073709551615::UBIGINT AS u,
                      18446744073709551616::HUGEINT AS h,
                      123456789012345678.123456789::DECIMAL(27,9) AS d";
    let result = sql_console::execute_sql_query(&ws, sql, None).unwrap();
    let path = dir.path().join("wide.parquet");
    ws.inner
        .lock()
        .unwrap()
        .conn
        .execute_batch(&format!(
            "COPY (SELECT u, h::DECIMAL(38,0) AS h, d FROM ({sql})) TO '{}' (FORMAT PARQUET)",
            path.display().to_string().replace('\'', "''")
        ))
        .unwrap();
    let parquet = io_import::import_file(&ws, path.to_str().unwrap(), |_, _, _| {})
        .unwrap()
        .remove(0);
    for sheet in [result.sheet, parquet] {
        let vp = view::get_viewport(&ws, &sheet.sheet_id, 0, 1, 0, 3).unwrap();
        assert_eq!(vp.cells[0][0].as_deref(), Some("18446744073709551615"));
        assert_eq!(
            vp.cells[0][2].as_deref(),
            Some("123456789012345678.123456789")
        );
        assert_eq!(vp.cells[0][1].as_deref(), Some("18446744073709551616"));
    }
    assert_eq!(
        ColumnType::from_duckdb_str("INTEGER[]"),
        ColumnType::Varchar
    );
}

#[test]
fn outer_join_counts_only_pairs() {
    let (_dir, ws) = make_test_ws();
    let left = ws.create_blank_sheet(None, Some(2), Some(1)).unwrap();
    let right = ws.create_blank_sheet(None, Some(2), Some(2)).unwrap();
    for (id, src) in [(&left.sheet_id, "a\nb"), (&right.sheet_id, "b\nc")] {
        structure::paste_tsv(&ws, id, revision(&ws, id), 0, 0, src, false).unwrap();
    }
    for (mode, unmatched) in [("right", 1), ("full", 2)] {
        let res = join_dedup::run_vlookup_join(
            &ws,
            JoinRequest {
                left_sheet_id: left.sheet_id.clone(),
                right_sheet_id: right.sheet_id.clone(),
                keys: vec![JoinKeyPair {
                    left_col_id: "c0".into(),
                    right_col_id: "c0".into(),
                }],
                bring_cols: vec![JoinBringCol {
                    right_col_id: "c1".into(),
                    output_name: "extra".into(),
                }],
                mode: mode.into(),
                cast_keys_as_text: false,
                output_mode: "new_sheet".into(),
                output_sheet_name: None,
            },
        )
        .unwrap();
        assert_eq!((res.matched_rows, res.unmatched_rows), (1, unmatched));
    }
}

#[test]
fn preview_after_large_csv_prefix() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("skip.csv");
    let content = format!("{}名称,值\n\"跨\n行\",42\n", "示例,12345\n".repeat(30000));
    let utf16: Vec<u8> = content.encode_utf16().flat_map(u16::to_le_bytes).collect();
    for (encoding, bytes) in [("utf8", content.as_bytes()), ("utf16le", utf16.as_slice())] {
        fs::write(&path, bytes).unwrap();
        let mut spec = ImportSpec {
            source_path: path.to_string_lossy().into_owned(),
            format: "csv".into(),
            encoding: encoding.into(),
            delimiter: ",".into(),
            has_header: true,
            skip_rows: 30000,
            ignore_errors: false,
            sheet_name: None,
        };
        let preview = io_import::preview_reload(&spec).unwrap();
        assert_eq!(preview.headers, ["名称", "值"]);
        assert_eq!(preview.rows[0][0].as_deref(), Some("跨\n行"));
        spec.skip_rows += 2;
        assert!(io_import::preview_reload(&spec).unwrap().headers.is_empty());
    }
}

#[test]
fn stale_autofill_after_undo_keeps_redo_history() {
    let (_dir, ws) = make_test_ws();
    let id = ws
        .create_blank_sheet(None, Some(4), Some(1))
        .unwrap()
        .sheet_id;
    let edit = structure::edit_cells(
        &ws,
        &id,
        revision(&ws, &id),
        vec![CellEditInput {
            view_row: 0,
            col_id: "c0".into(),
            value: Some("=1+1".into()),
        }],
    )
    .unwrap();
    assert!(edit.formula_hint.is_some());
    structure::undo(&ws, &id).unwrap();
    let before = revision(&ws, &id);
    let result = autofill::run_autofill(
        &ws,
        AutofillRequest {
            expected_revision: edit.revision,
            sheet_id: id.clone(),
            col_id: "c0".into(),
            source_start_row: 0,
            source_end_row: 0,
            target_end_row: Some(1),
            force_increment: false,
            formula_expr: edit.formula_hint,
        },
    );
    assert!(matches!(result, Err(GridError::Conflict(_))));
    assert_eq!(revision(&ws, &id), before);
    assert!(ws.list_sheets().unwrap()[0].can_redo);
    structure::redo(&ws, &id).unwrap();
}

#[test]
fn large_paste_requires_confirmation_before_append_or_history_change() {
    let (_dir, ws) = make_test_ws();
    let id = ws
        .create_blank_sheet(None, Some(2), Some(1))
        .unwrap()
        .sheet_id;
    let rev = || revision(&ws, &id);
    assert!(structure::paste_tsv(&ws, &id, rev(), 2, 0, "bad", false).is_err());
    structure::paste_tsv(&ws, &id, rev(), 0, 0, "first", false).unwrap();
    let before = rev();
    let text = "x\n".repeat(5001);
    assert!(matches!(
        structure::paste_tsv(&ws, &id, before, 0, 0, &text, false),
        Err(GridError::PasteConfirmationRequired(5001))
    ));
    assert_eq!(rev(), before);
    let sheet = &ws.list_sheets().unwrap()[0];
    assert_eq!(sheet.total_rows, 2);
    assert!(sheet.can_undo);
    structure::undo(&ws, &id).unwrap();
    assert!(structure::paste_tsv(&ws, &id, before, 0, 0, &text, true).is_err());
    let done = structure::paste_tsv(&ws, &id, rev(), 0, 0, &text, true).unwrap();
    assert_eq!(done.total_rows, 5001);
    assert!(!done.can_undo && !done.can_redo);
    let clipped = "1\t".repeat(5000);
    assert!(
        structure::paste_tsv(&ws, &id, rev(), 0, 0, &clipped, false)
            .unwrap()
            .can_undo
    );
}

#[test]
fn close_sheet_requires_confirmation_for_the_current_revision() {
    let (_dir, ws) = make_test_ws();
    let clean = ws.create_blank_sheet(None, None, None).unwrap();
    assert!(matches!(
        ws.close_sheet(&clean.sheet_id, None).unwrap(),
        CloseSheetResult::Closed
    ));

    let id = ws.create_blank_sheet(None, None, None).unwrap().sheet_id;
    let request = || match ws.close_sheet(&id, None).unwrap() {
        CloseSheetResult::NeedsConfirmation { revision, .. } => revision,
        CloseSheetResult::Closed => panic!("dirty sheet was discarded"),
    };
    structure::paste_tsv(&ws, &id, revision(&ws, &id), 0, 0, "first", false).unwrap();
    let first = request();
    structure::paste_tsv(&ws, &id, revision(&ws, &id), 0, 0, "second", false).unwrap();
    assert!(ws.close_sheet(&id, Some(first)).is_err());
    let vp = view::get_viewport(&ws, &id, 0, 1, 0, 1).unwrap();
    assert_eq!(vp.cells[0][0].as_deref(), Some("second"));
    assert!(matches!(
        ws.close_sheet(&id, Some(request())).unwrap(),
        CloseSheetResult::Closed
    ));
    assert!(ws.list_sheets().unwrap().is_empty());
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
    assert!(sheet
        .columns
        .iter()
        .all(|c| c.data_type == ColumnType::Varchar));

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
        view::get_viewport(&ws, &sheet.sheet_id, 0, 1, 0, 1)
            .unwrap()
            .revision,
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
    let sheet =
        io_import::import_file(&ws, csv_path.to_str().unwrap(), |_, _, _| {}).unwrap()[0].clone();
    structure::cast_column_apply(&ws, &sheet.sheet_id, "c1", ColumnType::BigInt, false).unwrap();

    // 1. 编辑一格后调用只读统计与复制：delta.pending 不应被刷空，delta_flags 必须仍为 true，且统计反映最新编辑
    structure::edit_cells(
        &ws,
        &sheet.sheet_id,
        view::get_viewport(&ws, &sheet.sheet_id, 0, 1, 0, 1)
            .unwrap()
            .revision,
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
    assert!(
        vp.delta_flags[0][1],
        "只读统计/复制绝不应清空未落盘编辑角标"
    );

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
    let sheet =
        io_import::import_file(&ws, csv_path.to_str().unwrap(), |_, _, _| {}).unwrap()[0].clone();
    structure::cast_column_apply(&ws, &sheet.sheet_id, "c1", ColumnType::BigInt, false).unwrap();

    // 批量编辑第 2 格失败 -> 第 1 格绝不能被写入 delta.pending
    let err = structure::edit_cells(
        &ws,
        &sheet.sheet_id,
        view::get_viewport(&ws, &sheet.sheet_id, 0, 1, 0, 1)
            .unwrap()
            .revision,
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
    let paste_err = structure::paste_tsv(
        &ws,
        &sheet.sheet_id,
        revision(&ws, &sheet.sheet_id),
        0,
        1,
        "111\n222\ninvalid_int\n",
        false,
    )
    .unwrap_err();
    assert!(matches!(paste_err, GridError::TypeValidation(_)));
    let sheets_after = ws.list_sheets().unwrap();
    assert_eq!(sheets_after[0].total_rows, 2);
    let vp2 = view::get_viewport(&ws, &sheet.sheet_id, 0, 5, 0, 2).unwrap();
    assert_eq!(vp2.cells[0][1].as_deref(), Some("10"));

    // 合法粘贴：验证空行保留与带引号多行文本
    structure::paste_tsv(
        &ws,
        &sheet.sheet_id,
        revision(&ws, &sheet.sheet_id),
        0,
        0,
        "\"line1\nline2\"\t30\n\t40\n3\t50\n",
        false,
    )
    .unwrap();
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

    let sheet =
        io_import::import_file(&ws, csv_path.to_str().unwrap(), |_, _, _| {}).unwrap()[0].clone();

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

    let sorted = view::get_viewport(&ws, &sheet.sheet_id, 0, 2, 0, 3).unwrap();
    assert_ne!(null_vp.row_ids[0], sorted.row_ids[0]);
    let stale = structure::edit_cells(
        &ws,
        &sheet.sheet_id,
        null_vp.revision,
        vec![CellEditInput {
            view_row: 0,
            col_id: "c1".into(),
            value: Some("wrong row".into()),
        }],
    );
    assert!(matches!(stale, Err(GridError::Conflict(_))));
    assert!(matches!(
        structure::paste_tsv(&ws, &sheet.sheet_id, null_vp.revision, 0, 0, "wrong", false),
        Err(GridError::Conflict(_))
    ));
    assert!(
        structure::clear_column_range(&ws, &sheet.sheet_id, "c1", 0, 0, null_vp.revision).is_err()
    );
    assert!(structure::clear_column_range(
        &ws,
        &sheet.sheet_id,
        "c1",
        0,
        sorted.total_visible_rows,
        sorted.revision
    )
    .is_err());
    let after = view::get_viewport(&ws, &sheet.sheet_id, 0, 2, 0, 3).unwrap();
    assert_eq!(after.cells, sorted.cells);
    assert_eq!(after.revision, sorted.revision);

    structure::edit_cells(
        &ws,
        &sheet.sheet_id,
        sorted.revision,
        vec![CellEditInput {
            view_row: 0,
            col_id: "c1".into(),
            value: Some("C_Edited".into()),
        }],
    )
    .unwrap();
    let vp = view::get_viewport(&ws, &sheet.sheet_id, 0, 5, 0, 3).unwrap();
    assert_eq!(vp.cells[0][1].as_deref(), Some("C_Edited"));

    let blocked = join_dedup::run_dedup(
        &ws,
        DedupRequest {
            sheet_id: sheet.sheet_id.clone(),
            key_col_ids: vec!["c2".into()],
            keep_strategy: "first".into(),
            output_mode: "new_sheet".into(),
            export_duplicates_sheet: false,
        },
    )
    .unwrap_err();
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
    fs::write(
        &left_csv,
        "oid,uid,qty,price\nO1,U1,2,10\nO2,U2,3,20\nO3,U9,1,5\n",
    )
    .unwrap();
    fs::write(&right_csv, "uid,uname\nU1,Alice\nU1,Alice_Dup\nU2,Bob\n").unwrap();

    let left =
        io_import::import_file(&ws, left_csv.to_str().unwrap(), |_, _, _| {}).unwrap()[0].clone();
    let right =
        io_import::import_file(&ws, right_csv.to_str().unwrap(), |_, _, _| {}).unwrap()[0].clone();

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

    let sheet =
        io_import::import_file(&ws, csv_path.to_str().unwrap(), |_, _, _| {}).unwrap()[0].clone();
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
            expected_revision: revision(&ws, &sheet.sheet_id),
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
        view::get_viewport(&ws, &sheet.sheet_id, 0, 1, 0, 1)
            .unwrap()
            .revision,
        vec![CellEditInput {
            view_row: 0,
            col_id: "c3".into(),
            value: Some(
                "=ROUND(CASE WHEN [qty] > 2 THEN [price] * [qty] ELSE [price] * 2 END, 2)".into(),
            ),
        }],
    )
    .unwrap();
    assert_eq!(edit_res.resolved_values[0].as_deref(), Some("21.0"));

    autofill::run_autofill(
        &ws,
        AutofillRequest {
            expected_revision: revision(&ws, &sheet.sheet_id),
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
fn reload_rejects_edits_during_staging_and_preserves_undo() {
    let (dir, ws) = make_test_ws();
    let source = dir.path().join("reload.csv");
    fs::write(&source, "id,label\n1,old\n2,other\n").unwrap();
    let sheets = io_import::import_file(&ws, source.to_str().unwrap(), |_, _, _| {}).unwrap();
    let id = &sheets[0].sheet_id;
    let spec = sheets[0].import_spec.as_ref().unwrap();
    fs::write(&source, "id,label\n1,reloaded\n2,other\n").unwrap();
    let mut edited = false;
    let result = io_import::reload_sheet(&ws, id, spec, |stage, _, _| {
        if stage == "finalize" && !edited {
            structure::paste_tsv(&ws, id, revision(&ws, id), 0, 1, "new edit", false).unwrap();
            edited = true;
        }
    });
    assert!(edited);
    assert!(matches!(result, Err(GridError::Conflict(_))));
    let cell = || view::get_viewport(&ws, id, 0, 1, 0, 2).unwrap().cells[0][1].clone();
    assert_eq!(cell().as_deref(), Some("new edit"));
    structure::undo(&ws, id).unwrap();
    assert_eq!(cell().as_deref(), Some("old"));
    io_import::reload_sheet(&ws, id, spec, |_, _, _| {}).unwrap();
    assert_eq!(cell().as_deref(), Some("reloaded"));
}

#[test]
fn bigint_decimal_export_preserves_all_digits_and_types() {
    use calamine::{Data, Reader};
    let (dir, ws) = make_test_ws();
    let source = dir.path().join("input.csv");
    let values = [
        "9007199254740993",
        "-9223372036854775808",
        "9223372036854775807",
        "42",
    ];
    fs::write(&source, format!("id\n{}\n", values.join("\n"))).unwrap();
    let sheet = io_import::import_file(&ws, source.to_str().unwrap(), |_, _, _| {}).unwrap();
    let id = &sheet[0].sheet_id;
    structure::cast_column_apply(&ws, id, "c0", ColumnType::BigInt, false).unwrap();
    let mut cfg = ExportConfig {
        sheet_id: id.clone(),
        target_path: String::new(),
        format: String::new(),
        use_active_view: false,
        delimiter: String::new(),
        encoding: "utf8".into(),
        quote_all: false,
        null_repr: "NULL".into(),
        xlsx_split_mode: "files".into(),
        xlsx_chunk_rows: 100,
        parquet_compression: "snappy".into(),
        fields: vec![ExportFieldConfig {
            col_id: "c0".into(),
            output_name: "id".into(),
            included: true,
            force_text: false,
            date_format: None,
            decimal_places: Some(2),
        }],
    };
    for format in ["csv", "tsv", "xlsx", "parquet"] {
        let out = dir.path().join(format!("ids.{format}"));
        cfg.format = format.into();
        cfg.target_path = out.to_string_lossy().into_owned();
        io_export::run_export(&ws, &cfg, |_, _, _| {}).unwrap();
        match format {
            "csv" | "tsv" => {
                let text = fs::read_to_string(out).unwrap();
                assert_eq!(
                    text.lines().skip(1).collect::<Vec<_>>(),
                    values.map(|v| format!("{v}.00"))
                );
            }
            "xlsx" => {
                let mut wb: calamine::Xlsx<_> = calamine::open_workbook(out).unwrap();
                let cells = wb.worksheet_range("Sheet1").unwrap();
                for (row, v) in values[..3].iter().enumerate() {
                    assert_eq!(cells.get((row + 1, 0)), Some(&Data::String(v.to_string())));
                }
                assert_eq!(cells.get((4, 0)), Some(&Data::Float(42.0)));
                let styles = wb.worksheet_style("Sheet1").unwrap();
                assert_eq!(
                    styles
                        .get((4, 0))
                        .unwrap()
                        .number_format
                        .as_ref()
                        .unwrap()
                        .format_code,
                    "0.00"
                );
            }
            _ => {
                let result = io_import::import_file(&ws, &cfg.target_path, |_, _, _| {}).unwrap();
                assert_eq!(result[0].columns[0].data_type, ColumnType::BigInt);
                let vp = view::get_viewport(&ws, &result[0].sheet_id, 0, 4, 0, 1).unwrap();
                for (row, v) in values.iter().enumerate() {
                    assert_eq!(vp.cells[row][0].as_deref(), Some(*v));
                }
            }
        }
    }

    cfg.format = "xlsx".into();
    cfg.xlsx_chunk_rows = 2;
    cfg.target_path = dir.path().join("split.xlsx").to_string_lossy().into_owned();
    let old = dir.path().join("split_part2.xlsx");
    fs::write(&old, b"keep").unwrap();
    let err = io_export::run_export(&ws, &cfg, |_, _, _| {}).unwrap_err();
    assert!(err.to_string().contains("第 2 个分片"));
    assert_eq!(fs::read(old).unwrap(), b"keep");
    assert!(!dir.path().join("split_part1.xlsx").exists());

    // 文本导入的前导零和超长标识符不参与数值舍入。
    let raw = "000900719925474099312345";
    fs::write(&source, format!("id\n{raw}\n42\n")).unwrap();
    let strings = io_import::import_file(&ws, source.to_str().unwrap(), |_, _, _| {}).unwrap();
    cfg.sheet_id = strings[0].sheet_id.clone();
    for format in ["csv", "tsv", "parquet", "xlsx"] {
        let out = dir.path().join(format!("text.{format}"));
        cfg.target_path = out.to_string_lossy().into_owned();
        cfg.format = format.into();
        io_export::run_export(&ws, &cfg, |_, _, _| {}).unwrap();
        if matches!(format, "csv" | "tsv") {
            assert_eq!(fs::read_to_string(out).unwrap().lines().nth(1), Some(raw));
        } else {
            let re = io_import::import_file(&ws, &cfg.target_path, |_, _, _| {}).unwrap();
            let vp = view::get_viewport(&ws, &re[0].sheet_id, 0, 1, 0, 1).unwrap();
            assert_eq!(vp.cells[0][0].as_deref(), Some(raw));
        }
    }
    cfg.sheet_id = id.clone();
    cfg.xlsx_chunk_rows = 100;
    cfg.fields[0].force_text = true;
    cfg.fields[0].date_format = Some("%Y".into());
    cfg.target_path = dir
        .path()
        .join("forced.xlsx")
        .to_string_lossy()
        .into_owned();
    io_export::run_export(&ws, &cfg, |_, _, _| {}).unwrap();
    let mut wb: calamine::Xlsx<_> = calamine::open_workbook(&cfg.target_path).unwrap();
    let cells = wb.worksheet_range("Sheet1").unwrap();
    assert_eq!(cells.get((4, 0)), Some(&Data::String("42".into())));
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

    let sheet =
        io_import::import_file(&ws, csv_path.to_str().unwrap(), |_, _, _| {}).unwrap()[0].clone();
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

    let sheet =
        io_import::import_file(&ws, csv_path.to_str().unwrap(), |_, _, _| {}).unwrap()[0].clone();
    assert_eq!(sheet.total_rows, 10_000);

    // 1. 验证 find_matches 按行优先：即使第 1 列有 249 条 HIT，第 2 列第 0 行的 HIT_in_col2 必须排在第 1 位！
    let hits = structure::find_matches(&ws, &sheet.sheet_id, "HIT", None, false, 10).unwrap();
    assert_eq!(hits.len(), 10);
    assert_eq!(hits[0].view_row, 0);
    assert_eq!(hits[0].col_index, 2);
    assert_eq!(hits[0].value, "HIT_in_col2");

    // 2. 验证 replace_all 不区分大小写替换为含 \1 反斜杠的 Windows 路径不被 regexp_replace 破坏
    let rep = structure::replace_all(&ws, &sheet.sheet_id, "FOO", r"C:\1\test", Some("c2"), false)
        .unwrap();
    assert_eq!(rep.replaced_count, 9_999);
    let vp_rep = view::get_viewport(&ws, &sheet.sheet_id, 1, 2, 2, 1).unwrap();
    assert_eq!(vp_rep.cells[0][0].as_deref(), Some(r"C:\1\test_bar"));

    // 3. 验证 10,000 行 delete_rows 与 apply_sort_filter 在 preserve_insertion_order=false 下严格保序
    structure::cast_column_apply(&ws, &sheet.sheet_id, "c0", ColumnType::BigInt, false).unwrap();
    let after_del = structure::delete_rows(
        &ws,
        &sheet.sheet_id,
        revision(&ws, &sheet.sheet_id),
        100,
        199,
    )
    .unwrap();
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
            source_path: dir
                .path()
                .join("missing_file.csv")
                .to_string_lossy()
                .into_owned(),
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
    assert!(matches!(
        reload_err,
        GridError::DuckDb(_) | GridError::Io(_)
    ));
    let still_intact = view::get_viewport(&ws, &sheet.sheet_id, 0, 2, 0, 1).unwrap();
    assert_eq!(still_intact.total_visible_rows, 9_900);
    assert_eq!(still_intact.cells[0][0].as_deref(), Some("0"));

    // 6. 原子配置读写与锁文件孤儿清理测试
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
    assert!(
        alive_sess.session_dir.exists(),
        "持锁存活会话目录绝不可误删"
    );
    alive_sess.cleanup().unwrap();

    ws.shutdown_cleanup();
}

#[test]
fn test_xlsx_excel_serial_dates_and_common_date_formats_cast() {
    let (dir, ws) = make_test_ws();
    let xlsx_path = dir.path().join("excel_dates.xlsx");

    // 构造真实 .xlsx：包含常规文本/数值型 Excel 序列号（46240 = 2026-08-06）、带时间序列号、1900 闰年边界、常见日期文本与脏值
    {
        let mut wb = rust_xlsxwriter::Workbook::new();
        let ws_sheet = wb.add_worksheet();
        let date_fmt = rust_xlsxwriter::Format::new().set_num_format("yyyy-mm-dd");
        ws_sheet.write_string(0, 0, "serial_date").unwrap();
        ws_sheet.write_string(0, 1, "serial_ts").unwrap();
        ws_sheet.write_string(0, 2, "styled_date").unwrap();
        ws_sheet.write_string(0, 3, "dirty_col").unwrap();

        // Row 1: 46240 -> 2026-08-06, 46240.5 -> 2026-08-06 12:00:00
        ws_sheet.write_number(1, 0, 46240.0).unwrap();
        ws_sheet.write_string(1, 1, "46240.5").unwrap();
        ws_sheet
            .write_number_with_format(1, 2, 46240.0, &date_fmt)
            .unwrap();
        ws_sheet.write_string(1, 3, "46240").unwrap();

        // Row 2: 1900 闰年边界前 (59 -> 1900-02-28) & 常见斜杠格式
        ws_sheet.write_string(2, 0, "59").unwrap();
        ws_sheet.write_string(2, 1, "2026/8/6 09:30:00").unwrap();
        ws_sheet
            .write_number_with_format(2, 2, 61.0, &date_fmt)
            .unwrap();
        ws_sheet.write_string(2, 3, "0").unwrap();

        // Row 3: 1900-03-01 (61) & 中文日期格式
        ws_sheet.write_string(3, 0, "61").unwrap();
        ws_sheet
            .write_string(3, 1, "2026年8月6日 18:45:00")
            .unwrap();
        ws_sheet.write_string(3, 2, "2026/08/06").unwrap();
        ws_sheet.write_string(3, 3, "not_a_date").unwrap();

        // Row 4: 紧凑 8 位日期 & 点分日期
        ws_sheet.write_string(4, 0, "20260806").unwrap();
        ws_sheet.write_string(4, 1, "46240").unwrap();
        ws_sheet.write_string(4, 2, "2026.8.6").unwrap();
        ws_sheet.write_string(4, 3, "99999999").unwrap();

        wb.save(&xlsx_path).unwrap();
    }

    let metas = io_import::import_file(&ws, xlsx_path.to_str().unwrap(), |_, _, _| {}).unwrap();
    assert_eq!(metas.len(), 1);
    let sheet = &metas[0];

    // 验证带日期格式的单元格导入时已直接解析为 YYYY-MM-DD，未带格式的 46240 导入为文本 "46240"
    let vp_raw = view::get_viewport(&ws, &sheet.sheet_id, 0, 10, 0, 4).unwrap();
    assert_eq!(vp_raw.cells[0][0].as_deref(), Some("46240"));
    assert_eq!(vp_raw.cells[0][2].as_deref(), Some("2026-08-06"));
    assert_eq!(vp_raw.cells[1][2].as_deref(), Some("1900-03-01"));

    // 1. serial_date 列转 DATE：预检应 0 脏值，且转换结果全部精准匹配
    let preview_date =
        structure::cast_column_preview(&ws, &sheet.sheet_id, "c0", ColumnType::Date).unwrap();
    assert_eq!(preview_date.total_non_null, 4);
    assert_eq!(preview_date.invalid_count, 0);
    structure::cast_column_apply(&ws, &sheet.sheet_id, "c0", ColumnType::Date, false).unwrap();

    // 2. serial_ts 列转 TIMESTAMP：预检应 0 脏值，且带小数时间的序列号精准转到毫秒/秒
    let preview_ts =
        structure::cast_column_preview(&ws, &sheet.sheet_id, "c1", ColumnType::Timestamp).unwrap();
    assert_eq!(preview_ts.total_non_null, 4);
    assert_eq!(preview_ts.invalid_count, 0);
    structure::cast_column_apply(&ws, &sheet.sheet_id, "c1", ColumnType::Timestamp, false).unwrap();

    // 3. styled_date 列（混合 ISO + 斜杠 + 点分）转 DATE
    let preview_mixed =
        structure::cast_column_preview(&ws, &sheet.sheet_id, "c2", ColumnType::Date).unwrap();
    assert_eq!(preview_mixed.invalid_count, 0);
    structure::cast_column_apply(&ws, &sheet.sheet_id, "c2", ColumnType::Date, false).unwrap();

    let vp_casted = view::get_viewport(&ws, &sheet.sheet_id, 0, 10, 0, 3).unwrap();
    assert_eq!(vp_casted.cells[0][0].as_deref(), Some("2026-08-06"));
    assert_eq!(vp_casted.cells[1][0].as_deref(), Some("1900-02-28"));
    assert_eq!(vp_casted.cells[2][0].as_deref(), Some("1900-03-01"));
    assert_eq!(vp_casted.cells[3][0].as_deref(), Some("2026-08-06"));

    assert_eq!(
        vp_casted.cells[0][1].as_deref(),
        Some("2026-08-06 12:00:00")
    );
    assert_eq!(
        vp_casted.cells[1][1].as_deref(),
        Some("2026-08-06 09:30:00")
    );
    assert_eq!(
        vp_casted.cells[2][1].as_deref(),
        Some("2026-08-06 18:45:00")
    );
    assert_eq!(
        vp_casted.cells[3][1].as_deref(),
        Some("2026-08-06 00:00:00")
    );

    assert_eq!(vp_casted.cells[0][2].as_deref(), Some("2026-08-06"));
    assert_eq!(vp_casted.cells[1][2].as_deref(), Some("1900-03-01"));
    assert_eq!(vp_casted.cells[2][2].as_deref(), Some("2026-08-06"));
    assert_eq!(vp_casted.cells[3][2].as_deref(), Some("2026-08-06"));

    // 4. dirty_col 中 "0"、"not_a_date"、"99999999" 必须被识别为 3 个脏值，严格模式拦截
    let preview_dirty =
        structure::cast_column_preview(&ws, &sheet.sheet_id, "c3", ColumnType::Date).unwrap();
    assert_eq!(preview_dirty.total_non_null, 4);
    assert_eq!(preview_dirty.invalid_count, 3);
    assert!(
        structure::cast_column_apply(&ws, &sheet.sheet_id, "c3", ColumnType::Date, false).is_err()
    );

    ws.shutdown_cleanup();
}

#[test]
fn test_xlsx_time_only_import_and_small_chunk_export_with_dengxian_font() {
    let (dir, ws) = make_test_ws();
    let time_xlsx = dir.path().join("time_only.xlsx");

    // 1. 构造含纯时间（19:03:11 与 00:00:00）及完整日期时间的 .xlsx
    {
        let mut wb = rust_xlsxwriter::Workbook::new();
        let ws_sheet = wb.add_worksheet();
        let time_fmt = rust_xlsxwriter::Format::new().set_num_format("hh:mm:ss");
        let dt_fmt = rust_xlsxwriter::Format::new().set_num_format("yyyy-mm-dd hh:mm:ss");
        ws_sheet.write_string(0, 0, "clock_time").unwrap();
        ws_sheet.write_string(0, 1, "full_dt").unwrap();

        // 19:03:11 = (19*3600 + 3*60 + 11) / 86400
        let t_190311 = (19.0 * 3600.0 + 3.0 * 60.0 + 11.0) / 86400.0;
        ws_sheet
            .write_number_with_format(1, 0, t_190311, &time_fmt)
            .unwrap();
        ws_sheet
            .write_number_with_format(1, 1, 46240.0 + t_190311, &dt_fmt)
            .unwrap();

        ws_sheet
            .write_number_with_format(2, 0, 0.0, &time_fmt)
            .unwrap();
        ws_sheet
            .write_number_with_format(2, 1, 46240.0, &dt_fmt)
            .unwrap();

        wb.save(&time_xlsx).unwrap();
    }

    let metas = io_import::import_file(&ws, time_xlsx.to_str().unwrap(), |_, _, _| {}).unwrap();
    let vp = view::get_viewport(&ws, &metas[0].sheet_id, 0, 5, 0, 2).unwrap();
    assert_eq!(vp.cells[0][0].as_deref(), Some("19:03:11"));
    assert_eq!(vp.cells[0][1].as_deref(), Some("2026-08-06 19:03:11"));
    assert_eq!(vp.cells[1][0].as_deref(), Some("00:00:00"));
    assert_eq!(vp.cells[1][1].as_deref(), Some("2026-08-06"));

    // 2. 验证单分片 1000 行拆分为多个文件（2,500 行 -> 3 个分片：1000 + 1000 + 500）且默认字体为 DengXian
    let csv_2500 = dir.path().join("rows_2500.csv");
    let mut csv_buf = String::from("id,label\n");
    for i in 0..2500 {
        csv_buf.push_str(&format!("{},item_{}\n", i, i));
    }
    fs::write(&csv_2500, csv_buf).unwrap();
    let s2500 =
        io_import::import_file(&ws, csv_2500.to_str().unwrap(), |_, _, _| {}).unwrap()[0].clone();

    let out_xlsx = dir.path().join("split_out.xlsx");
    let export_res = io_export::run_export(
        &ws,
        &ExportConfig {
            sheet_id: s2500.sheet_id.clone(),
            target_path: out_xlsx.to_string_lossy().into_owned(),
            format: "xlsx".into(),
            use_active_view: false,
            delimiter: ",".into(),
            encoding: "utf8".into(),
            quote_all: false,
            null_repr: "".into(),
            xlsx_split_mode: "files".into(),
            xlsx_chunk_rows: 1000,
            parquet_compression: "snappy".into(),
            fields: vec![
                ExportFieldConfig {
                    col_id: "c0".into(),
                    output_name: "id".into(),
                    included: true,
                    force_text: false,
                    date_format: None,
                    decimal_places: None,
                },
                ExportFieldConfig {
                    col_id: "c1".into(),
                    output_name: "label".into(),
                    included: true,
                    force_text: false,
                    date_format: None,
                    decimal_places: None,
                },
            ],
        },
        |_, _, _| {},
    )
    .unwrap();

    assert_eq!(export_res.exported_rows, 2500);
    assert_eq!(export_res.output_files.len(), 3);

    // 逐个回读分片验证准确行数：1000 / 1000 / 500
    let p1 = io_import::import_file(&ws, &export_res.output_files[0], |_, _, _| {}).unwrap();
    let p2 = io_import::import_file(&ws, &export_res.output_files[1], |_, _, _| {}).unwrap();
    let p3 = io_import::import_file(&ws, &export_res.output_files[2], |_, _, _| {}).unwrap();
    assert_eq!(p1[0].total_rows, 1000);
    assert_eq!(p2[0].total_rows, 1000);
    assert_eq!(p3[0].total_rows, 500);

    // 验证 xlsx 样式表内确已写入 DengXian 11pt 字体
    let mut wb_check: calamine::Xlsx<_> =
        calamine::open_workbook(&export_res.output_files[0]).unwrap();
    let style_range = wb_check.worksheet_style("Sheet1").unwrap();
    let header_font = style_range
        .get((0, 0))
        .and_then(|s| s.font.as_ref())
        .and_then(|f| f.name.as_deref());
    let cell_font = style_range
        .get((1, 0))
        .and_then(|s| s.font.as_ref())
        .and_then(|f| f.name.as_deref());
    assert_eq!(header_font, Some("DengXian"));
    assert_eq!(cell_font, Some("DengXian"));

    ws.shutdown_cleanup();
}

#[test]
fn test_merge_sheets_intersection_and_single_column_clear_range() {
    let (dir, ws) = make_test_ws();

    // 1. 多表合并测试（按交集列、类型冲突自动转 VARCHAR、附加 _source）
    let csv_a = dir.path().join("jan.csv");
    let csv_b = dir.path().join("feb.csv");
    fs::write(&csv_a, "id,amount,only_a,code\n1,100,x,10\n2,200,y,20\n").unwrap();
    fs::write(
        &csv_b,
        "id,amount,only_b,code\n3,300,z,A-30\n4,400,w,B-40\n",
    )
    .unwrap();

    let sa = io_import::import_file(&ws, csv_a.to_str().unwrap(), |_, _, _| {}).unwrap()[0].clone();
    let sb = io_import::import_file(&ws, csv_b.to_str().unwrap(), |_, _, _| {}).unwrap()[0].clone();

    // id / amount 两表均为 BIGINT（合并保留 BIGINT）；code 在表 A 为 BIGINT、表 B 为 VARCHAR（合并统一 VARCHAR）
    structure::cast_column_apply(&ws, &sa.sheet_id, "c0", ColumnType::BigInt, false).unwrap();
    structure::cast_column_apply(&ws, &sa.sheet_id, "c1", ColumnType::BigInt, false).unwrap();
    structure::cast_column_apply(&ws, &sa.sheet_id, "c3", ColumnType::BigInt, false).unwrap();
    structure::cast_column_apply(&ws, &sb.sheet_id, "c0", ColumnType::BigInt, false).unwrap();
    structure::cast_column_apply(&ws, &sb.sheet_id, "c1", ColumnType::BigInt, false).unwrap();

    // 非交集列必须报错
    assert!(join_dedup::run_merge_sheets(
        &ws,
        MergeRequest {
            sheet_ids: vec![sa.sheet_id.clone(), sb.sheet_id.clone()],
            output_columns: vec!["id".into(), "only_a".into()],
            include_source_column: false,
            output_sheet_name: None,
        }
    )
    .is_err());

    // 合法合并（故意按 sb 在前、sa 在后验证顺序保留 + _source 溯源）
    let merged = join_dedup::run_merge_sheets(
        &ws,
        MergeRequest {
            sheet_ids: vec![sb.sheet_id.clone(), sa.sheet_id.clone()],
            output_columns: vec!["id".into(), "amount".into(), "code".into()],
            include_source_column: true,
            output_sheet_name: Some("Q1_merged".into()),
        },
    )
    .unwrap();
    assert_eq!(merged.total_rows, 4);
    assert_eq!(merged.source_sheets_count, 2);
    assert_eq!(merged.sheet.alias, "Q1_merged");
    assert_eq!(merged.sheet.columns.len(), 4);
    assert_eq!(merged.sheet.columns[0].data_type, ColumnType::BigInt);
    assert_eq!(merged.sheet.columns[1].data_type, ColumnType::BigInt);
    assert_eq!(merged.sheet.columns[2].data_type, ColumnType::Varchar);
    assert_eq!(merged.sheet.columns[3].name, "_source");

    let vp_m = view::get_viewport(&ws, &merged.sheet.sheet_id, 0, 10, 0, 4).unwrap();
    assert_eq!(vp_m.cells[0][0].as_deref(), Some("3"));
    assert_eq!(vp_m.cells[0][2].as_deref(), Some("A-30"));
    assert_eq!(vp_m.cells[0][3].as_deref(), Some(sb.alias.as_str()));
    assert_eq!(vp_m.cells[2][0].as_deref(), Some("1"));
    assert_eq!(vp_m.cells[2][2].as_deref(), Some("10"));
    assert_eq!(vp_m.cells[2][3].as_deref(), Some(sa.alias.as_str()));

    // 2. 单列选区清空测试：小选区（≤ 5,000 行）可撤销，大选区（> 5,000 行）走向量化且仅清可见行
    let clr_small = structure::clear_column_range(
        &ws,
        &merged.sheet.sheet_id,
        "c2",
        1,
        2,
        revision(&ws, &merged.sheet.sheet_id),
    )
    .unwrap();
    assert!(!clr_small.used_vectorized_sql);
    assert_eq!(clr_small.cleared_rows, 2);
    assert!(clr_small.sheet.can_undo);
    let vp_after_small = view::get_viewport(&ws, &merged.sheet.sheet_id, 0, 4, 2, 1).unwrap();
    assert_eq!(vp_after_small.cells[0][0].as_deref(), Some("A-30"));
    assert_eq!(vp_after_small.cells[1][0], None);
    assert_eq!(vp_after_small.cells[2][0], None);
    assert_eq!(vp_after_small.cells[3][0].as_deref(), Some("20"));

    // Undo 必须完整恢复这两格，Redo 再次清空
    structure::undo(&ws, &merged.sheet.sheet_id).unwrap();
    let vp_undone = view::get_viewport(&ws, &merged.sheet.sheet_id, 0, 4, 2, 1).unwrap();
    assert_eq!(vp_undone.cells[1][0].as_deref(), Some("B-40"));
    assert_eq!(vp_undone.cells[2][0].as_deref(), Some("10"));
    structure::redo(&ws, &merged.sheet.sheet_id).unwrap();
    let vp_redone = view::get_viewport(&ws, &merged.sheet.sheet_id, 0, 4, 2, 1).unwrap();
    assert_eq!(vp_redone.cells[1][0], None);
    assert_eq!(vp_redone.cells[2][0], None);

    // 构造 6,000 行表，筛选出 grp='A' (5,500 行) 并向量化清空整列 val，验证 grp='B' (500 行) 毫发无损
    let csv_6k = dir.path().join("big_clear.csv");
    let mut big_buf = String::from("grp,val\n");
    for i in 0..6000 {
        let g = if i < 5500 { "A" } else { "B" };
        big_buf.push_str(&format!("{},v_{}\n", g, i));
    }
    fs::write(&csv_6k, big_buf).unwrap();
    let s6k =
        io_import::import_file(&ws, csv_6k.to_str().unwrap(), |_, _, _| {}).unwrap()[0].clone();
    let filtered = view::apply_sort_filter(
        &ws,
        &s6k.sheet_id,
        vec![],
        vec![FilterSpec {
            col_id: "c0".into(),
            kind: FilterKind::Equals,
            values: vec![],
            include_null: false,
            value: Some("A".into()),
            value2: None,
        }],
    )
    .unwrap();
    assert_eq!(filtered.visible_rows, 5500);

    let clr_big = structure::clear_column_range(
        &ws,
        &s6k.sheet_id,
        "c1",
        0,
        5499,
        revision(&ws, &s6k.sheet_id),
    )
    .unwrap();
    assert!(clr_big.used_vectorized_sql);
    assert_eq!(clr_big.cleared_rows, 5500);

    view::clear_view(&ws, &s6k.sheet_id).unwrap();
    let vp_a = view::get_viewport(&ws, &s6k.sheet_id, 0, 3, 1, 1).unwrap();
    assert_eq!(vp_a.cells[0][0], None);
    assert_eq!(vp_a.cells[2][0], None);
    let vp_b = view::get_viewport(&ws, &s6k.sheet_id, 5500, 3, 1, 1).unwrap();
    assert_eq!(vp_b.cells[0][0].as_deref(), Some("v_5500"));
    assert_eq!(vp_b.cells[1][0].as_deref(), Some("v_5501"));

    ws.shutdown_cleanup();
}

#[test]
fn test_security_audit_regressions_sql_bypass_i64_min_parquet_preview_and_revisions() {
    let (dir, ws) = make_test_ws();

    // 1. 准备测试 CSV 与 Parquet
    let csv_path = dir.path().join("audit_orders.csv");
    fs::write(
        &csv_path,
        format!(
            "id,tag,amount\n{},alpha,21\n{},beta,35.5\n",
            i64::MIN,
            i64::MAX
        ),
    )
    .unwrap();
    let sheet =
        io_import::import_file(&ws, csv_path.to_str().unwrap(), |_, _, _| {}).unwrap()[0].clone();
    structure::cast_column_apply(&ws, &sheet.sheet_id, "c0", ColumnType::BigInt, false).unwrap();
    structure::cast_column_apply(&ws, &sheet.sheet_id, "c2", ColumnType::Double, false).unwrap();

    // 2. SQL 沙箱绕过渗透回归：逗号隐式扫表、括号隐式扫表、派生表/ON 后逗号逃逸、query/query_table/pragma_*、DESCRIBE/SUMMARIZE 读文件、SHOW ALL TABLES、括号逃逸、*_scan
    let normalized_csv = csv_path.to_string_lossy().replace('\\', "/");
    let phys_name = WorkspaceManager::phys_table_name(&sheet.sheet_id);
    let bypass_sqls = vec![
        format!("SELECT * FROM audit_orders, '{}'", normalized_csv),
        format!("SELECT * FROM ('{}')", normalized_csv),
        format!("SELECT * FROM (SELECT 1) t, '{}'", normalized_csv),
        format!("SELECT * FROM (VALUES ('ok')) t, '{}'", normalized_csv),
        format!(
            "SELECT * FROM audit_orders a JOIN audit_orders b ON a.tag = 'alpha', '{}'",
            normalized_csv
        ),
        format!(
            "SELECT * FROM audit_orders a JOIN audit_orders b ON a.tag IN ('alpha', 'beta'), '{}'",
            normalized_csv
        ),
        format!(
            "SELECT * FROM query('SELECT * FROM read_csv(''{}'')')",
            normalized_csv
        ),
        format!("SELECT * FROM query_table('{}')", phys_name),
        format!("SELECT * FROM \"query_table\"('{}')", phys_name),
        format!(
            "SELECT * FROM parquet_bloom_probe('{}', 'id', 1)",
            normalized_csv
        ),
        "SELECT * FROM pragma_database_list()".to_string(),
        format!("DESCRIBE '{}'", normalized_csv),
        format!("SUMMARIZE '{}'", normalized_csv),
        format!("SELECT * FROM csv_scan('{}')", normalized_csv),
        format!(
            "SELECT * FROM range((SELECT COUNT(*) FROM '{}'))",
            normalized_csv
        ),
        format!(
            "SELECT * FROM unnest([(SELECT COUNT(*) FROM '{}')]) t(c)",
            normalized_csv
        ),
        "SHOW".to_string(),
        "SHOW;".to_string(),
        "SHOW VARIABLES".to_string(),
        "SHOW ALL TABLES".to_string(),
        "SHOW TABLES".to_string(),
        "SELECT * FROM audit_orders) AS a UNION ALL (SELECT 1, 'x', 2.0".to_string(),
    ];
    for bad_sql in bypass_sqls {
        let err = sql_console::execute_sql_query(&ws, &bad_sql, None).unwrap_err();
        assert!(
            matches!(err, GridError::SqlReadOnlyViolation(_)),
            "绕过 SQL 必须被只读沙箱拦截: {} -> {:?}",
            bad_sql,
            err
        );
    }

    // 合法含字符串字面量、JOIN ON 字符串/IN 比较与表函数的 SQL 不得误杀
    let ok_where = sql_console::execute_sql_query(
        &ws,
        "SELECT id, tag FROM audit_orders WHERE tag = 'alpha'",
        Some("ok_where"),
    )
    .unwrap();
    assert_eq!(ok_where.row_count, 1);

    let ok_join_on = sql_console::execute_sql_query(
        &ws,
        "SELECT a.id FROM audit_orders a JOIN audit_orders b ON a.id = b.id AND a.tag IN ('alpha', 'beta') AND b.tag = 'alpha'",
        Some("ok_join_on"),
    )
    .unwrap();
    assert_eq!(ok_join_on.row_count, 1);

    let ok_range =
        sql_console::execute_sql_query(&ws, "SELECT i FROM range(3) t(i)", Some("ok_range"))
            .unwrap();
    assert_eq!(ok_range.row_count, 3);

    let ok_unnest_str = sql_console::execute_sql_query(
        &ws,
        "SELECT v FROM unnest(['alpha', 'beta']) t(v)",
        Some("ok_unnest_str"),
    )
    .unwrap();
    assert_eq!(ok_unnest_str.row_count, 2);

    let ok_show_single =
        sql_console::execute_sql_query(&ws, "SHOW \"audit_orders\"", Some("ok_show_single"))
            .unwrap();
    assert!(ok_show_single.row_count >= 3);

    // 3. XLSX 导出 i64::MIN / i64::MAX 零溢出回读 + decimal_places 数字格式保留
    let xlsx_out = dir.path().join("i64_min_bounds.xlsx");
    let export_fields = vec![
        ExportFieldConfig {
            col_id: "c0".into(),
            output_name: "id".into(),
            included: true,
            force_text: false,
            date_format: None,
            decimal_places: None,
        },
        ExportFieldConfig {
            col_id: "c2".into(),
            output_name: "amount".into(),
            included: true,
            force_text: false,
            date_format: None,
            decimal_places: Some(2),
        },
    ];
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
            fields: export_fields.clone(),
        },
        |_, _, _| {},
    )
    .unwrap();

    let re_xlsx = io_import::import_file(&ws, xlsx_out.to_str().unwrap(), |_, _, _| {}).unwrap();
    let vp_xlsx = view::get_viewport(&ws, &re_xlsx[0].sheet_id, 0, 5, 0, 2).unwrap();
    assert_eq!(vp_xlsx.cells[0][0].as_deref(), Some("-9223372036854775808"));
    assert_eq!(vp_xlsx.cells[1][0].as_deref(), Some("9223372036854775807"));

    // 验证 XLSX 金额列样式已写入 0.00 数字格式
    let mut wb_check: calamine::Xlsx<_> = calamine::open_workbook(&xlsx_out).unwrap();
    let style_range = wb_check.worksheet_style("Sheet1").unwrap();
    let num_fmt = style_range
        .get((1, 1))
        .and_then(|s| s.number_format.as_ref())
        .map(|nf| nf.format_code.as_str());
    assert_eq!(num_fmt, Some("0.00"));

    // 4. Parquet 导出重名列拦截 + Parquet preview_reload 返回真实列名与数据（非乱码）
    let pq_out = dir.path().join("audit_out.parquet");
    let dup_pq_err = io_export::run_export(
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
            parquet_compression: "snappy".into(),
            fields: vec![
                ExportFieldConfig {
                    col_id: "c0".into(),
                    output_name: "dup".into(),
                    included: true,
                    force_text: false,
                    date_format: None,
                    decimal_places: None,
                },
                ExportFieldConfig {
                    col_id: "c1".into(),
                    output_name: "dup".into(),
                    included: true,
                    force_text: false,
                    date_format: None,
                    decimal_places: None,
                },
            ],
        },
        |_, _, _| {},
    )
    .unwrap_err();
    assert!(matches!(dup_pq_err, GridError::InvalidArgument(_)));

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
            parquet_compression: "snappy".into(),
            fields: export_fields,
        },
        |_, _, _| {},
    )
    .unwrap();

    let pq_prev = io_import::preview_reload(&ImportSpec {
        source_path: pq_out.to_string_lossy().into_owned(),
        format: "parquet".into(),
        encoding: "utf8".into(),
        delimiter: ",".into(),
        has_header: true,
        skip_rows: 0,
        ignore_errors: false,
        sheet_name: None,
    })
    .unwrap();
    assert_eq!(
        pq_prev.headers,
        vec!["id".to_string(), "amount".to_string()]
    );
    assert_eq!(pq_prev.rows.len(), 2);
    assert_eq!(pq_prev.rows[0][0].as_deref(), Some("-9223372036854775808"));

    // 5. 乐观并发修订号校验与 TypeValidation 内部表名脱敏校验
    let rev_before = {
        let inner = ws.inner.lock().unwrap();
        inner.sheet_revision(&sheet.sheet_id)
    };
    structure::edit_cells(
        &ws,
        &sheet.sheet_id,
        view::get_viewport(&ws, &sheet.sheet_id, 0, 1, 0, 1)
            .unwrap()
            .revision,
        vec![CellEditInput {
            view_row: 0,
            col_id: "c1".into(),
            value: Some("alpha_v2".into()),
        }],
    )
    .unwrap();
    {
        let inner = ws.inner.lock().unwrap();
        assert!(inner.verify_revision(&sheet.sheet_id, rev_before).is_err());
        assert!(inner
            .verify_revision(&sheet.sheet_id, inner.sheet_revision(&sheet.sheet_id))
            .is_ok());
    }

    let leaked_err = GridError::TypeValidation("无法更新表 \"__phys_s_abc123\" 中的列".into());
    let json = serde_json::to_value(&leaked_err).unwrap();
    assert!(
        !json["message"].as_str().unwrap().contains("__phys_"),
        "TypeValidation 序列化必须脱敏内部表名，实际: {}",
        json
    );

    // 6. reload_sheet 目标不存在时必须报错而非静默创建新表
    let missing_reload = io_import::reload_sheet(
        &ws,
        "s_nonexistent_sheet",
        &ImportSpec {
            source_path: csv_path.to_string_lossy().into_owned(),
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
    assert!(matches!(missing_reload, GridError::SheetNotFound(_)));

    ws.shutdown_cleanup();
}

#[test]
fn profile_and_top_values_preserve_visible_pending_edits() {
    use grid21_lib::domain::ops::profile::{get_column_profile, ProfileSlot};
    let (_dir, ws) = make_test_ws();
    let id = ws
        .create_blank_sheet(None, Some(5), Some(2))
        .unwrap()
        .sheet_id;
    let phys = WorkspaceManager::phys_table_name(&id);
    ws.inner.lock().unwrap().conn.execute_batch(&format!(
        "UPDATE {phys} SET c0 = CASE __rid WHEN 0 THEN 'old' WHEN 1 THEN '' WHEN 2 THEN 'a' WHEN 3 THEN 'b' ELSE 'hidden' END, c1 = CASE WHEN __rid < 4 THEN 'keep' ELSE 'hide' END"
    )).unwrap();
    view::apply_sort_filter(
        &ws,
        &id,
        vec![],
        vec![FilterSpec {
            col_id: "c1".into(),
            kind: FilterKind::ValuesIn,
            values: vec!["keep".into()],
            include_null: false,
            value: None,
            value2: None,
        }],
    )
    .unwrap();
    structure::edit_cells(
        &ws,
        &id,
        revision(&ws, &id),
        vec![
            CellEditInput {
                view_row: 0,
                col_id: "c0".into(),
                value: None,
            },
            CellEditInput {
                view_row: 2,
                col_id: "c0".into(),
                value: Some("New值".into()),
            },
        ],
    )
    .unwrap();
    let rev = revision(&ws, &id);
    let menu = view::get_column_top_values(&ws, &id, "c0", None, 100).unwrap();
    assert_eq!(menu.len(), 4);
    assert!(menu.iter().any(|v| v.value.is_none()));
    assert!(menu.iter().any(|v| v.value.as_deref() == Some("")));
    let found = view::get_column_top_values(&ws, &id, "c0", Some("NEW"), 100).unwrap();
    assert_eq!(found[0].value.as_deref(), Some("New值"));
    // 列头候选值应排除本列自身筛选条件，便于追加或切换本列筛选值
    let self_menu = view::get_column_top_values(&ws, &id, "c1", None, 100).unwrap();
    assert!(self_menu.iter().any(|v| v.value.as_deref() == Some("keep")));
    assert!(self_menu.iter().any(|v| v.value.as_deref() == Some("hide")));
    let p = get_column_profile(&ws, &id, "c0", ProfileSlot::default().begin()).unwrap();
    assert!(p.is_active_view);
    assert_eq!(
        (
            p.revision,
            p.total_rows,
            p.null_count,
            p.empty_string_count,
            p.non_empty_count
        ),
        (rev, 4, 1, 1, 2)
    );
    assert_eq!(
        (p.min_length, p.max_length, p.distinct_approx),
        (Some(1), Some(4), 2)
    );
    assert_eq!(
        (p.top_values[0].value.as_ref(), p.top_values[0].count),
        (None, 2)
    );
    assert_eq!(ws.inner.lock().unwrap().deltas[&id].pending_cell_count(), 2);
    let viewport = view::get_viewport(&ws, &id, 0, 4, 0, 1).unwrap();
    assert!(viewport.delta_flags[0][0] && viewport.delta_flags[2][0]);
    let physical: String = ws
        .inner
        .lock()
        .unwrap()
        .conn
        .query_row(&format!("SELECT c0 FROM {phys} WHERE __rid=0"), [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(physical, "old");
}

#[test]
fn profile_numeric_nulls_precision_and_cancellation() {
    use grid21_lib::domain::ops::profile::{get_column_profile, ProfileSlot};
    let (_dir, ws) = make_test_ws();
    let id = ws
        .create_blank_sheet(None, Some(3), Some(1))
        .unwrap()
        .sheet_id;
    structure::cast_column_apply(&ws, &id, "c0", ColumnType::BigInt, false).unwrap();
    let slot = ProfileSlot::default();
    let stale = slot.begin();
    let p = get_column_profile(&ws, &id, "c0", slot.begin()).unwrap();
    assert!(matches!(
        get_column_profile(&ws, &id, "c0", stale),
        Err(GridError::QueryInterrupted)
    ));
    assert_eq!(
        (p.avg_value, p.p50_approx, p.min_value, p.null_count),
        (None, None, None, 3)
    );
    structure::paste_tsv(
        &ws,
        &id,
        revision(&ws, &id),
        0,
        0,
        "9007199254740993\n2\n1",
        false,
    )
    .unwrap();
    let p = get_column_profile(&ws, &id, "c0", slot.begin()).unwrap();
    assert_eq!(p.max_value.as_deref(), Some("9007199254740993"));
    assert_eq!(p.min_value.as_deref(), Some("1"));
    assert_eq!(p.p50_approx, Some(2.0));
    assert!(p.avg_value.unwrap().is_finite());
    assert_eq!(
        (p.empty_string_count, p.min_length, p.max_length),
        (0, None, None)
    );
    assert_eq!(ws.inner.lock().unwrap().deltas[&id].pending_cell_count(), 3);
}

mod transforms {
    use super::*;
    use grid21_lib::domain::{
        core::operation::{OperationGuard, OperationRegistry},
        ops::{shared::snapshot::Snapshot, transform::*},
    };

    fn guard() -> OperationGuard {
        OperationRegistry::default().register(None).unwrap()
    }
    fn quiet(_: &str, _: f64, _: &str) {}
    fn setup(values: &[Option<&str>]) -> (tempfile::TempDir, WorkspaceManager, String) {
        let (dir, ws) = make_test_ws();
        let id = ws
            .create_blank_sheet(None, Some(values.len() as u64), Some(2))
            .unwrap()
            .sheet_id;
        for (i, v) in values.iter().enumerate() {
            ws.inner
                .lock()
                .unwrap()
                .conn
                .execute(
                    &format!(
                        "UPDATE {} SET c0=? WHERE __rid={i}",
                        WorkspaceManager::phys_table_name(&id)
                    ),
                    [v],
                )
                .unwrap();
        }
        (dir, ws, id)
    }
    fn cells(ws: &WorkspaceManager, id: &str, index: usize) -> Vec<Option<String>> {
        view::get_viewport(ws, id, 0, 20, index, 1)
            .unwrap()
            .cells
            .into_iter()
            .map(|mut r| r.remove(0))
            .collect()
    }
    fn values<const N: usize>(a: [Option<&str>; N]) -> Vec<Option<String>> {
        a.map(|s| s.map(str::to_owned)).to_vec()
    }
    fn req(id: &str, kind: &str) -> ColumnTransformRequest {
        ColumnTransformRequest {
            operation_id: None,
            sheet_id: id.into(),
            col_id: "c0".into(),
            kind: kind.into(),
            fill_value: None,
            include_empty_strings: None,
        }
    }
    fn split(id: &str, mode: &str) -> SplitColumnRequest {
        SplitColumnRequest {
            operation_id: None,
            sheet_id: id.into(),
            col_id: "c0".into(),
            delimiter: "::".into(),
            max_parts: 3,
            overflow_mode: mode.into(),
        }
    }
    fn concat(id: &str, skip_empty: bool) -> ConcatColumnsRequest {
        ConcatColumnsRequest {
            operation_id: None,
            sheet_id: id.into(),
            col_ids: vec!["c1".into(), "c0".into()],
            delimiter: "'|".into(),
            skip_empty,
            output_name: "Name".into(),
            insert_at: Some(1),
        }
    }

    #[test]
    fn unicode_trim_and_controls() {
        let (_dir, ws, id) = setup(&[
            Some("\t \r\n\u{3000}aB\u{a0} "),
            Some("👩‍💻\u{200c}\u{200b}\u{feff}\x00\x08\x0b\x0c\x1f\x7f\t \r\n\u{a0}\u{3000}中"),
            None,
        ]);
        apply_column_transform(&ws, &guard(), req(&id, "trim"), &quiet).unwrap();
        assert_eq!(cells(&ws, &id, 0)[0].as_deref(), Some("aB"));
        let result =
            apply_column_transform(&ws, &guard(), req(&id, "strip_controls"), &quiet).unwrap();
        assert_eq!(result.affected_rows, 1);
        assert_eq!(
            cells(&ws, &id, 0),
            values([Some("aB"), Some("👩‍💻\u{200c} 中"), None])
        );
        for (kind, want) in [("upper", "AB"), ("lower", "ab")] {
            apply_column_transform(&ws, &guard(), req(&id, kind), &quiet).unwrap();
            assert_eq!(cells(&ws, &id, 0)[0].as_deref(), Some(want));
        }
    }

    #[test]
    fn forward_fill_preserves_leading_gaps() {
        let (_dir, ws, id) = setup(&[
            None,
            Some(""),
            None,
            Some("a"),
            Some(""),
            None,
            Some("b"),
            None,
        ]);
        let r = apply_column_transform(&ws, &guard(), req(&id, "forward_fill"), &quiet).unwrap();
        assert_eq!(r.affected_rows, 3);
        assert_eq!(
            cells(&ws, &id, 0),
            values([
                None,
                Some(""),
                None,
                Some("a"),
                Some("a"),
                Some("a"),
                Some("b"),
                Some("b")
            ])
        );
    }

    #[test]
    fn unchanged_preserves_history_and_revision() {
        let (_dir, ws, id) = setup(&[None]);
        let rev = revision(&ws, &id);
        let r = apply_column_transform(&ws, &guard(), req(&id, "trim"), &quiet).unwrap();
        assert!(r.skipped_no_change && !r.sheet.is_dirty);
        assert_eq!(revision(&ws, &id), rev);
        structure::paste_tsv(&ws, &id, rev, 0, 0, "abc", false).unwrap();
        let rev = revision(&ws, &id);
        let r = apply_column_transform(&ws, &guard(), req(&id, "trim"), &quiet).unwrap();
        assert!(r.sheet.can_undo && r.skipped_no_change);
        assert_eq!(r.affected_rows, 0);
        assert_eq!(revision(&ws, &id), rev);
        structure::undo(&ws, &id).unwrap();
        assert_eq!(cells(&ws, &id, 0), vec![None]);
        structure::redo(&ws, &id).unwrap();
        let rev = revision(&ws, &id);
        let r = apply_column_transform(&ws, &guard(), req(&id, "upper"), &quiet).unwrap();
        assert!(!r.sheet.can_undo && !r.sheet.can_redo && r.sheet.is_dirty);
        assert_eq!(revision(&ws, &id), rev + 1);
        assert_eq!(cells(&ws, &id, 0), values([Some("ABC")]));
    }

    #[test]
    fn fill_null_validates_and_preserves_text() {
        let (_dir, ws, id) = setup(&[None, Some(""), Some("A")]);
        let mut q = req(&id, "fill_null");
        for raw in ["", "  ", "'"] {
            q.fill_value = Some(raw.into());
            apply_column_transform(&ws, &guard(), q.clone(), &quiet).unwrap();
            let expected = if raw == "'" { "  " } else { raw };
            assert_eq!(
                cells(&ws, &id, 0),
                values([Some(expected), Some(expected), Some("A")])
            );
        }
        structure::cast_column_apply(&ws, &id, "c1", ColumnType::BigInt, false).unwrap();
        q.col_id = "c1".into();
        for raw in ["", " ", "bad", "1.2"] {
            q.fill_value = Some(raw.into());
            assert!(matches!(
                apply_column_transform(&ws, &guard(), q.clone(), &quiet),
                Err(GridError::TypeValidation(_))
            ));
        }
        q.fill_value = Some(" 42 ".into());
        apply_column_transform(&ws, &guard(), q, &quiet).unwrap();
        assert_eq!(cells(&ws, &id, 1), vec![Some("42".to_string()); 3]);
    }

    #[test]
    fn split_literal_and_merge() {
        for (mode, last) in [("merge_last", "c::d::"), ("drop", "c")] {
            let (_dir, ws, id) = setup(&[
                None,
                Some("a::::c::d::"),
                Some("b::"),
                Some("a::b::"),
                Some(""),
            ]);
            let r = split_column(&ws, &guard(), split(&id, mode), &quiet).unwrap();
            assert_eq!(r.new_col_ids, ["c2", "c3", "c4"]);
            assert_eq!(r.sheet.columns[3].name, "1_3");
            assert_eq!(
                cells(&ws, &id, 1),
                values([None, Some("a"), Some("b"), Some("a"), Some("")])
            );
            assert_eq!(
                cells(&ws, &id, 2),
                values([None, Some(""), Some(""), Some("b"), None])
            );
            assert_eq!(
                cells(&ws, &id, 3),
                values([None, Some(last), None, Some(""), None])
            );
        }
    }
    #[test]
    fn concatenate_order_types_and_gaps() {
        for skip in [true, false] {
            let (_dir, ws, id) = setup(&[None, Some(""), Some("x"), Some("z")]);
            structure::rename_column(&ws, &id, "c0", "nAME").unwrap();
            ws.inner
                .lock()
                .unwrap()
                .conn
                .execute_batch(&format!(
                    "UPDATE {} SET c1='12' WHERE __rid IN (1,2)",
                    WorkspaceManager::phys_table_name(&id)
                ))
                .unwrap();
            structure::cast_column_apply(&ws, &id, "c1", ColumnType::BigInt, false).unwrap();
            let r = concat_columns(&ws, &guard(), concat(&id, skip), &quiet).unwrap();
            assert_eq!(r.sheet.columns[1].name, "Name_2");
            let want = if skip {
                ["", "12", "12'|x", "z"]
            } else {
                ["'|", "12'|", "12'|x", "'|z"]
            };
            assert_eq!(cells(&ws, &id, 1), values(want.map(Some)));
        }
    }

    #[test]
    fn cancelled_swap_rolls_back_table_and_view() {
        use grid21_lib::domain::{
            core::workspace::TempTableGuard, ops::shared::materialize::publish_in_place,
        };
        let (_dir, ws, id) = setup(&[Some("original")]);
        let snapshot = Snapshot::capture(&ws, &[&id], Some("test")).unwrap();
        let sheet = snapshot.sheets[0].clone();
        let registry = OperationRegistry::default();
        let op = registry.register(None).unwrap();
        let mut stage = TempTableGuard::new(&snapshot.conn, "__g21_rollback_test".into());
        snapshot
            .conn
            .execute_batch(
                "CREATE TABLE __g21_rollback_test AS SELECT 0 AS __rid,'changed' AS c0, '' AS c1",
            )
            .unwrap();
        assert!(registry.cancel(op.id()));
        let mut inner = ws.inner.lock().unwrap();
        let rev = inner.sheet_revision(&id);
        assert!(matches!(
            publish_in_place(&mut inner, sheet.clone(), &mut stage, &op),
            Err(GridError::QueryInterrupted)
        ));
        assert_eq!(inner.sheet_revision(&id), rev);
        let value: String = inner
            .conn
            .query_row(&format!("SELECT * FROM {}", sheet.alias), [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(value, "original");
        drop(inner);
        assert_eq!(cells(&ws, &id, 0), values([Some("original")]));
    }

    #[test]
    fn validate_limits_and_literal_space() {
        let (_dir, ws, id) = setup(&[Some("a  b")]);
        for n in [1, 21] {
            let mut s = split(&id, "drop");
            s.max_parts = n;
            assert!(matches!(
                split_column(&ws, &guard(), s, &quiet),
                Err(GridError::InvalidArgument(_))
            ));
            let mut c = concat(&id, false);
            c.col_ids = vec!["c0".into(); n];
            assert!(matches!(
                concat_columns(&ws, &guard(), c, &quiet),
                Err(GridError::InvalidArgument(_))
            ));
        }
        let mut s = split(&id, "drop");
        s.delimiter.clear();
        assert!(split_column(&ws, &guard(), s.clone(), &quiet).is_err());
        s.delimiter = " ".into();
        split_column(&ws, &guard(), s, &quiet).unwrap();
        assert_eq!(cells(&ws, &id, 2), values([Some("")]));
        assert_eq!(cells(&ws, &id, 3), values([Some("b")]));
    }

    #[test]
    fn empty_strings_can_be_values() {
        let (_dir, ws, id) = setup(&[Some("x"), Some(""), None]);
        let mut q = req(&id, "forward_fill");
        q.include_empty_strings = Some(false);
        apply_column_transform(&ws, &guard(), q.clone(), &quiet).unwrap();
        assert_eq!(cells(&ws, &id, 0), values([Some("x"), Some(""), Some("")]));
        q.kind = "fill_null".into();
        q.fill_value = Some("other".into());
        assert!(
            apply_column_transform(&ws, &guard(), q, &quiet)
                .unwrap()
                .skipped_no_change
        );
    }

    #[test]
    fn active_view_blocks_all() {
        let (_dir, ws, id) = setup(&[Some("x")]);
        view::apply_sort_filter(
            &ws,
            &id,
            vec![SortSpec {
                col_id: "c0".into(),
                direction: "ASC".into(),
            }],
            vec![],
        )
        .unwrap();
        for r in [
            apply_column_transform(&ws, &guard(), req(&id, "trim"), &quiet),
            split_column(&ws, &guard(), split(&id, "drop"), &quiet),
            concat_columns(&ws, &guard(), concat(&id, true), &quiet),
        ] {
            assert!(matches!(r, Err(GridError::ActiveViewBlocked(_))));
        }
    }

    #[test]
    fn cancel_before_publish_and_verify_all_sources() {
        let (_dir, ws, id) = setup(&[Some(" x ")]);
        let registry = OperationRegistry::default();
        let op = registry.register(None).unwrap();
        let rev = revision(&ws, &id);
        let result = apply_column_transform(&ws, &op, req(&id, "trim"), &|stage, _, _| {
            if stage == "verify" {
                assert!(registry.cancel(op.id()));
            }
        });
        assert!(matches!(result, Err(GridError::QueryInterrupted)));
        assert_eq!(revision(&ws, &id), rev);
        assert_eq!(cells(&ws, &id, 0), values([Some(" x ")]));
        let other = ws
            .create_blank_sheet(None, Some(1), Some(1))
            .unwrap()
            .sheet_id;
        let snapshot = Snapshot::capture(&ws, &[&id, &other], None).unwrap();
        ws.rename_sheet(&other, "changed").unwrap();
        assert!(matches!(
            snapshot.verify(&ws.inner.lock().unwrap()),
            Err(GridError::Conflict(_))
        ));
    }
}

mod sheet_diff {
    use super::*;
    use grid21_lib::domain::{
        core::{error::GridResult, operation::OperationRegistry},
        ops::sheet_diff::*,
    };

    fn key(a: &str, b: &str) -> DiffKeyPair {
        DiffKeyPair {
            left_col_id: a.into(),
            right_col_id: b.into(),
        }
    }
    fn pair(id: &str) -> DiffCompareCol {
        DiffCompareCol {
            left_col_id: id.into(),
            right_col_id: id.into(),
            label: None,
        }
    }
    fn setup(left: &str, right: &str) -> (tempfile::TempDir, WorkspaceManager, SheetDiffRequest) {
        let (dir, ws) = make_test_ws();
        let create = |name: &str, values: &str| {
            let id = ws
                .create_blank_sheet(Some(name), Some(1), Some(4))
                .unwrap()
                .sheet_id;
            let phys = WorkspaceManager::phys_table_name(&id);
            let mut inner = ws.inner.lock().unwrap();
            inner
                .conn
                .execute_batch(&format!(
                    "CREATE OR REPLACE TABLE {phys} AS SELECT
                (row_number() OVER ()-1)::BIGINT AS __rid, k::VARCHAR c0, n::BIGINT c1,
                x::DOUBLE c2, v::VARCHAR c3 FROM (VALUES {values}) t(k,n,x,v)"
                ))
                .unwrap();
            let rows = inner
                .conn
                .query_row(&format!("SELECT count(*) FROM {phys}"), [], |r| r.get(0))
                .unwrap();
            let s = inner.sheets.last_mut().unwrap();
            s.total_rows = rows;
            s.visible_rows = rows;
            s.columns[0].name = "对账状态".into();
            s.columns[1].name = "数量".into();
            s.columns[1].data_type = ColumnType::BigInt;
            s.columns[2].data_type = ColumnType::Double;
            s.columns[3].name = "备注".into();
            WorkspaceManager::sync_sheet_view(&inner.conn, inner.sheets.last().unwrap()).unwrap();
            id
        };
        let q = SheetDiffRequest {
            operation_id: None,
            left_sheet_id: create("old", left),
            right_sheet_id: create("new", right),
            keys: vec![key("c0", "c0")],
            compare_cols: vec![],
            cast_keys_as_text: false,
            trim_keys: false,
            trim_values: false,
            empty_as_null: false,
            only_differences: false,
            float_abs_tolerance: None,
            float_rel_tolerance: None,
            output_sheet_name: None,
        };
        (dir, ws, q)
    }
    fn run(ws: &WorkspaceManager, q: &SheetDiffRequest) -> GridResult<SheetDiffResult> {
        let guard = OperationRegistry::default().register(q.operation_id.clone())?;
        run_sheet_diff(ws, &guard, q.clone(), &|_, _, _| {})
    }
    fn cells(ws: &WorkspaceManager, r: &SheetDiffResult) -> Vec<Vec<Option<String>>> {
        let v = view::get_viewport(ws, &r.sheet.sheet_id, 0, 50, 0, r.sheet.columns.len()).unwrap();
        assert_eq!(v.row_ids, (0..r.output_rows).collect::<Vec<_>>());
        v.cells
    }
    fn clean(ws: &WorkspaceManager) {
        let inner = ws.inner.lock().unwrap();
        assert_eq!(inner.sheets.len(), 2);
        let leaked: u64 = inner
            .conn
            .query_row(
                "SELECT count(*) FROM duckdb_tables() WHERE starts_with(table_name,'__g21_stage_')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(leaked, 0);
    }

    #[test]
    fn counts_order_native_values_and_labels() {
        let (_dir,ws,mut q)=setup("('d',3,1,''),('z',9007199254740993,1,'A'),('same',NULL,NULL,NULL),('a',0,1,'')",
            "('b',2,1,''),('a',1,1,''),('same',NULL,NULL,NULL),('z',9007199254740992,1,'B'),('c',0,1,'')");
        q.compare_cols = vec![pair("c1"), pair("c3"), pair("c2")];
        q.compare_cols[1].label = Some("O'Brien".into());
        q.float_abs_tolerance = Some(10.);
        let r = run(&ws, &q).unwrap();
        assert_eq!(
            (
                r.left_rows,
                r.right_rows,
                r.changed_rows,
                r.added_rows,
                r.removed_rows,
                r.unchanged_rows,
                r.output_rows
            ),
            (4, 5, 2, 2, 1, 1, 6)
        );
        assert_eq!(r.sheet.alias, "old_vs_new");
        let cols = &r.sheet.columns;
        assert_eq!(
            cols.iter()
                .map(|c| c.name.as_str())
                .take(7)
                .collect::<Vec<_>>(),
            [
                "对账状态",
                "对账状态_2",
                "变更字段",
                "数量_左",
                "数量_右",
                "O'Brien_左",
                "O'Brien_右"
            ]
        );
        for (i, ty) in [
            (3, ColumnType::BigInt),
            (5, ColumnType::Varchar),
            (7, ColumnType::Double),
        ] {
            assert_eq!((cols[i].data_type, cols[i + 1].data_type), (ty, ty));
        }
        let rows = cells(&ws, &r);
        assert_eq!(
            rows.iter().map(|v| v[1].as_deref()).collect::<Vec<_>>(),
            ["z", "a", "b", "c", "d", "same"].map(Some)
        );
        assert_eq!(
            rows.iter().map(|v| v[0].as_deref()).collect::<Vec<_>>(),
            [
                "有变更",
                "有变更",
                "仅右表(新增)",
                "仅右表(新增)",
                "仅左表(删除)",
                "一致"
            ]
            .map(Some)
        );
        assert_eq!(
            rows[0][2..5],
            ["数量, O'Brien", "9007199254740993", "9007199254740992"].map(|x| Some(x.into()))
        );
        assert_eq!(rows[2][3], None);
        assert_eq!(rows[4][4], None);
        assert!(rows[2..].iter().all(|v| v[2].as_deref() == Some("")));
        q.only_differences = true;
        let d = run(&ws, &q).unwrap();
        assert_eq!(d.sheet.alias, "old_vs_new_2");
        assert_eq!((d.output_rows, d.unchanged_rows), (5, 1));
        assert_eq!(cells(&ws, &d), rows[..5]);
    }

    #[test]
    fn preflight_composite_trim_and_empty() {
        for (left, right, composite, expected) in [
            (
                "('a',1,0,''),('a',1,0,'')",
                "('a',1,0,'')",
                true,
                "左表「old」 存在重复主键 [\"a\", \"1\"] (2 次)",
            ),
            (
                "('a',1,0,'')",
                "('a',1,0,''),('　a ',2,0,'')",
                false,
                "右表「new」 存在重复主键 [\"a\"] (2 次)",
            ),
            (
                "('a',NULL,0,'')",
                "('a',1,0,'')",
                true,
                "左表「old」 有 1 行空主键",
            ),
            (
                "('a',1,0,'')",
                "('',1,0,''),(NULL,1,0,''),('　',1,0,'')",
                false,
                "右表「new」 有 3 行空主键",
            ),
        ] {
            let (_dir, ws, mut q) = setup(left, right);
            if composite {
                q.keys.push(key("c1", "c1"));
            }
            q.trim_keys = true;
            let e = run(&ws, &q).unwrap_err();
            assert!(
                matches!(&e,GridError::InvalidArgument(s) if s.contains(expected)),
                "{e:?}"
            );
            clean(&ws);
        }
    }

    #[test]
    fn text_key_cast_only_and_leading_zero() {
        let (_dir, ws, mut q) = setup("('01',1,1,''),('2',2,2,'')", "('x',1,1,''),('y',2,2,'')");
        q.keys = vec![key("c0", "c1")];
        assert!(matches!(run(&ws, &q), Err(GridError::TypeValidation(_))));
        q.cast_keys_as_text = true;
        let r = run(&ws, &q).unwrap();
        assert_eq!((r.added_rows, r.removed_rows, r.unchanged_rows), (1, 1, 1));
        assert_eq!(r.sheet.columns[1].data_type, ColumnType::Varchar);
        assert_eq!(cells(&ws, &r)[1][1].as_deref(), Some("01"));
        q.compare_cols = vec![pair("c2")];
        q.compare_cols[0].left_col_id = "c1".into();
        assert!(matches!(run(&ws, &q), Err(GridError::TypeValidation(_))));
    }

    #[test]
    fn independent_normalization_and_original_output() {
        let (_dir, ws, mut q) = setup(
            "(' a',1,1,'　x '),('b',1,1,''),('c',1,1,' ')",
            "('a',1,1,'x'),('b',1,1,NULL),('c',1,1,NULL)",
        );
        q.compare_cols = vec![pair("c3")];
        q.trim_values = true;
        let r = run(&ws, &q).unwrap();
        assert_eq!((r.added_rows, r.removed_rows, r.changed_rows), (1, 1, 2));
        q.trim_keys = true;
        for (trim, empty, n) in [
            (false, false, 3),
            (true, false, 2),
            (false, true, 2),
            (true, true, 0),
        ] {
            q.trim_values = trim;
            q.empty_as_null = empty;
            let r = run(&ws, &q).unwrap();
            assert_eq!(r.changed_rows, n);
            if n == 0 {
                let rows = cells(&ws, &r);
                assert_eq!(rows[0][1].as_deref(), Some("a"));
                assert_eq!(rows[0][3].as_deref(), Some("　x "));
            }
        }
    }

    #[test]
    fn tolerance_and_nonfinite() {
        let (_dir,ws,mut q)=setup(
            "('a',0,0.1::DOUBLE+0.2::DOUBLE,''),('b',0,10000,''),('c',0,'NaN'::DOUBLE,''),('d',0,'Inf'::DOUBLE,''),('e',0,'-Inf'::DOUBLE,''),('f',0,NULL,''),('g',0,NULL,'')",
            "('a',0,0.3::DOUBLE,''),('b',0,10001,''),('c',0,'NaN'::DOUBLE,''),('d',0,'Inf'::DOUBLE,''),('e',0,'Inf'::DOUBLE,''),('f',0,'NaN'::DOUBLE,''),('g',0,NULL,'')");
        q.compare_cols = vec![pair("c2")];
        assert_eq!(run(&ws, &q).unwrap().changed_rows, 4);
        q.float_abs_tolerance = Some(1e-14);
        assert_eq!(run(&ws, &q).unwrap().changed_rows, 3);
        q.float_abs_tolerance = None;
        q.float_rel_tolerance = Some(0.0001);
        let r = run(&ws, &q).unwrap();
        assert_eq!((r.changed_rows, r.unchanged_rows), (2, 5));
    }

    #[test]
    fn preflight_join_and_output_share_snapshot() {
        let (_dir, ws, mut q) = setup("('a',1,1,'x')", "('a',1,1,'y')");
        q.compare_cols = vec![pair("c3")];
        let table = WorkspaceManager::phys_table_name(&q.right_sheet_id);
        let guard = OperationRegistry::default().register(None).unwrap();
        // Bypass revision tracking here to isolate DuckDB snapshot semantics.
        let result = run_sheet_diff(&ws, &guard, q, &|stage, _, _| {
            let sql = match stage {
                "compare" => format!("UPDATE {table} SET c0='b'"),
                "materialize" => format!("UPDATE {table} SET c3='z'"),
                _ => return,
            };
            ws.inner.lock().unwrap().conn.execute_batch(&sql).unwrap();
        })
        .unwrap();
        assert_eq!(result.changed_rows, 1);
        assert_eq!(cells(&ws, &result)[0][4].as_deref(), Some("y"));
    }

    #[test]
    fn conflicts_cancel_and_gate() {
        let (_dir, ws, q) = setup("('a',1,1,'')", "('a',1,1,'')");
        let registry = OperationRegistry::default();
        for phase in [
            "snapshot",
            "preflight_left",
            "preflight_right",
            "compare",
            "materialize",
            "verify",
        ] {
            let guard = registry.register(Some("diff".into())).unwrap();
            let result = run_sheet_diff(&ws, &guard, q.clone(), &|s, _, _| {
                if s == phase {
                    assert!(matches!(
                        registry.register(None),
                        Err(GridError::Conflict(_))
                    ));
                    assert!(!registry.cancel("unrelated"));
                    assert!(registry.cancel("diff"));
                }
            });
            assert!(matches!(result, Err(GridError::QueryInterrupted)));
            clean(&ws);
        }
        for (id, name) in [(&q.left_sheet_id, "left2"), (&q.right_sheet_id, "right2")] {
            let guard = registry.register(None).unwrap();
            let result = run_sheet_diff(&ws, &guard, q.clone(), &|s, _, _| {
                if s == "verify" {
                    ws.rename_sheet(id, name).unwrap();
                }
            });
            assert!(matches!(result, Err(GridError::Conflict(_))));
            clean(&ws);
        }
    }

    #[test]
    fn both_pending_edits_visible_and_undoable() {
        let (_dir, ws, mut q) = setup("('a',1,1,'')", "('b',1,1,'')");
        for id in [&q.left_sheet_id, &q.right_sheet_id] {
            structure::edit_cells(
                &ws,
                id,
                revision(&ws, id),
                vec![CellEditInput {
                    view_row: 0,
                    col_id: "c0".into(),
                    value: Some("match".into()),
                }],
            )
            .unwrap();
        }
        q.only_differences = true;
        let r = run(&ws, &q).unwrap();
        assert_eq!((r.unchanged_rows, r.output_rows), (1, 0));
        for id in [&q.left_sheet_id, &q.right_sheet_id] {
            structure::undo(&ws, id).unwrap();
        }
        assert_eq!(run(&ws, &q).unwrap().output_rows, 2);
    }

    #[test]
    fn fifty_pairs_and_name_collisions() {
        let (_dir, ws, mut q) = setup("('a',1,1,'x')", "('a',1,1,'y')");
        q.compare_cols = vec![pair("c1"); 49];
        q.compare_cols.push(pair("c3"));
        let r = run(&ws, &q).unwrap();
        assert_eq!(r.sheet.columns[99].name, "数量_49_左");
        assert_eq!(cells(&ws, &r)[0][2].as_deref(), Some("备注"));
    }
}

mod group_by {
    use super::*;
    use grid21_lib::domain::{
        core::{error::GridResult, operation::OperationRegistry},
        ops::aggregate::*,
    };

    fn setup(values: &str) -> (tempfile::TempDir, WorkspaceManager, String) {
        let (dir, ws) = make_test_ws();
        let id = ws
            .create_blank_sheet(Some("data"), Some(1), Some(3))
            .unwrap()
            .sheet_id;
        let phys = WorkspaceManager::phys_table_name(&id);
        {
            let mut inner = ws.inner.lock().unwrap();
            inner.conn.execute_batch(&format!("CREATE OR REPLACE TABLE {phys} AS
                SELECT (row_number() OVER ()-1)::BIGINT AS __rid, k::VARCHAR c0, n::BIGINT c1, x::DOUBLE c2
                FROM (VALUES {values}) t(k,n,x)")).unwrap();
            let rows = inner
                .conn
                .query_row(&format!("SELECT COUNT(*) FROM {phys}"), [], |r| r.get(0))
                .unwrap();
            let sheet = &mut inner.sheets[0];
            sheet.total_rows = rows;
            sheet.visible_rows = rows;
            sheet.columns[0].name = "Key".into();
            sheet.columns[1].data_type = ColumnType::BigInt;
            sheet.columns[2].data_type = ColumnType::Double;
            WorkspaceManager::sync_sheet_view(&inner.conn, &inner.sheets[0]).unwrap();
        }
        (dir, ws, id)
    }
    fn request(id: &str, specs: &[(&str, &str)]) -> GroupByRequest {
        GroupByRequest {
            operation_id: None,
            sheet_id: id.into(),
            use_active_view: false,
            group_by_col_ids: vec!["c0".into()],
            aggregations: specs
                .iter()
                .map(|(func, col)| GroupByAggSpec {
                    func: func.to_string(),
                    col_id: (!col.is_empty()).then(|| col.to_string()),
                    output_name: None,
                })
                .collect(),
            sort_mode: "group_asc".into(),
            output_sheet_name: Some("data".into()),
        }
    }
    fn run(ws: &WorkspaceManager, q: GroupByRequest) -> GridResult<GroupByResult> {
        let guard = OperationRegistry::default().register(None)?;
        run_group_by(ws, &guard, q, &|_, _, _| {})
    }
    fn cells(ws: &WorkspaceManager, r: &GroupByResult) -> Vec<Vec<Option<String>>> {
        let view =
            view::get_viewport(ws, &r.sheet.sheet_id, 0, 50, 0, r.sheet.columns.len()).unwrap();
        assert_eq!(view.row_ids, (0..r.output_rows).collect::<Vec<_>>());
        view.cells
    }
    fn clean(ws: &WorkspaceManager) {
        let inner = ws.inner.lock().unwrap();
        assert_eq!(inner.sheets.len(), 1);
        let count: i64 = inner
            .conn
            .query_row(
                "SELECT COUNT(*) FROM duckdb_tables() WHERE starts_with(table_name,'__g21_')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 0);
    }

    #[test]
    fn hugeint_fallback_preserves_order_names_and_digits() {
        let (_dir,ws,id)=setup("('lo',-9223372036854775808,1),('lo',-1,1),('hi',9223372036854775807,1),('hi',1,1),('mid',99,1),('safe',9007199254740993,1),('nil',NULL,1)");
        let mut q = request(&id, &[("sum", "c1"), ("sum", "c1")]);
        q.sort_mode = "first_agg_desc".into();
        q.aggregations[0].output_name = Some("key".into());
        q.aggregations[1].output_name = Some("KEY".into());
        let r = run(&ws, q).unwrap();
        assert_eq!(r.precision_fallback_cols, ["key_2", "KEY_3"]);
        assert_eq!(r.sheet.columns[1].data_type, ColumnType::Varchar);
        assert_eq!(r.sheet.alias, "data_2");
        let rows = cells(&ws, &r);
        assert_eq!(
            rows.iter().map(|v| v[1].as_deref()).collect::<Vec<_>>(),
            [
                Some("9223372036854775808"),
                Some("9007199254740993"),
                Some("99"),
                Some("-9223372036854775809"),
                None
            ]
        );
    }

    #[test]
    fn safe_sum_counts_min_max_avg_and_tie_breaks() {
        let (_dir, ws, id) = setup(
            "('b',9007199254740993,1.5),('a',2,2),('a',2,4),('a',NULL,3),(NULL,3,3),('c',1,1)",
        );
        let mut q = request(
            &id,
            &[
                ("count_all", "ignored"),
                ("count_non_null", "c1"),
                ("count_distinct", "c1"),
                ("sum", "c1"),
                ("avg", "c2"),
                ("min", "c0"),
                ("max", "c1"),
                ("sum", "c2"),
            ],
        );
        let r = run(&ws, q.clone()).unwrap();
        assert!(r.precision_fallback_cols.is_empty());
        assert_eq!(r.sheet.columns[1].name, "行数");
        assert_eq!(r.sheet.columns[4].data_type, ColumnType::BigInt);
        assert_eq!(r.sheet.columns[5].data_type, ColumnType::Double);
        assert_eq!(r.sheet.columns[6].data_type, ColumnType::Varchar);
        let rows = cells(&ws, &r);
        assert_eq!(rows[1][4].as_deref(), Some("9007199254740993"));
        assert_eq!(
            rows[0][..5],
            ["a", "3", "2", "1", "4"].map(|s| Some(s.into()))
        );
        assert_eq!(rows[0][5].as_ref().unwrap().parse::<f64>().unwrap(), 3.0);
        assert_eq!(rows[0][6..8], [Some("a".into()), Some("2".into())]);
        assert_eq!(rows[0][8].as_ref().unwrap().parse::<f64>().unwrap(), 9.0);
        assert_eq!(rows[3][0], None);
        q.sort_mode = "first_agg_desc".into();
        q.aggregations.swap(0, 3);
        let r = run(&ws, q).unwrap();
        assert_eq!(
            cells(&ws, &r)
                .iter()
                .map(|v| v[0].as_deref())
                .collect::<Vec<_>>(),
            [Some("b"), Some("a"), None, Some("c")]
        );
    }

    #[test]
    fn nonfinite_fails_with_metric_name() {
        for values in [
            "('a',1,1e308),('a',1,1e308)",
            "('a',1,'NaN')",
            "('a',1,'-Infinity')",
        ] {
            let (_dir, ws, id) = setup(values);
            for func in ["sum", "avg"] {
                let mut q = request(&id, &[(func, "c2")]);
                q.aggregations[0].output_name = Some("异常值".into());
                assert!(
                    matches!(run(&ws,q),Err(GridError::TypeValidation(s)) if s.contains("异常值"))
                );
                clean(&ws);
            }
        }
    }

    #[test]
    fn empty_and_active_view_membership() {
        let (_dir, ws, id) = setup("('a',1,1),('b',3,2),('a',4,1)");
        let mut q = request(
            &id,
            &[
                ("count_all", ""),
                ("sum", "c1"),
                ("avg", "c1"),
                ("min", "c0"),
            ],
        );
        q.use_active_view = true;
        assert!(
            matches!(run(&ws,q.clone()),Err(GridError::InvalidArgument(s)) if s=="当前表未处于筛选/排序视图，无法按视图汇总")
        );
        let filter = |s: &str| {
            view::apply_sort_filter(
                &ws,
                &id,
                vec![],
                vec![FilterSpec {
                    col_id: "c0".into(),
                    kind: FilterKind::Equals,
                    values: vec![],
                    include_null: false,
                    value: Some(s.into()),
                    value2: None,
                }],
            )
            .unwrap()
        };
        filter("a");
        let r = run(&ws, q.clone()).unwrap();
        assert_eq!((r.source_rows, r.output_rows), (2, 1));
        assert_eq!(cells(&ws, &r)[0][2].as_deref(), Some("5"));
        q.use_active_view = false;
        assert_eq!(run(&ws, q.clone()).unwrap().source_rows, 3);
        filter("missing");
        q.use_active_view = true;
        let r = run(&ws, q.clone()).unwrap();
        assert_eq!((r.source_rows, r.output_rows), (0, 0));
        q.group_by_col_ids.clear();
        let r = run(&ws, q).unwrap();
        assert_eq!(r.output_rows, 1);
        assert_eq!(
            cells(&ws, &r),
            vec![vec![Some("0".into()), None, None, None]]
        );
    }

    #[test]
    fn physical_empty_and_materialization_limit() {
        let (_dir, ws, id) = setup("('a',1,1)");
        let phys = WorkspaceManager::phys_table_name(&id);
        let resize = |rows: u64| {
            let mut inner = ws.inner.lock().unwrap();
            inner.conn.execute_batch(&format!("CREATE OR REPLACE TABLE {phys} AS SELECT i __rid, NULL::VARCHAR c0, i c1, NULL::DOUBLE c2 FROM range({rows}) t(i)")).unwrap();
            inner.sheets[0].total_rows = rows;
            inner.sheets[0].visible_rows = rows;
            inner.bump_revision(&id);
        };
        resize(5_000_001);
        let mut q = request(&id, &[("count_all", "")]);
        q.group_by_col_ids = vec!["c1".into()];
        assert!(
            matches!(run(&ws,q.clone()),Err(GridError::InvalidArgument(s)) if s.contains("5000000"))
        );
        clean(&ws);
        resize(0);
        q.aggregations = request(
            &id,
            &[
                ("count_all", ""),
                ("count_non_null", "c1"),
                ("count_distinct", "c1"),
                ("sum", "c1"),
                ("avg", "c2"),
                ("min", "c0"),
                ("max", "c1"),
            ],
        )
        .aggregations;
        assert_eq!(run(&ws, q.clone()).unwrap().output_rows, 0);
        q.group_by_col_ids.clear();
        let r = run(&ws, q).unwrap();
        assert_eq!((r.source_rows, r.output_rows), (0, 1));
        assert_eq!(
            cells(&ws, &r),
            vec![vec![
                Some("0".into()),
                Some("0".into()),
                Some("0".into()),
                None,
                None,
                None,
                None
            ]]
        );
    }

    #[test]
    fn multi_key_order_and_negative_overflow_only() {
        let (_dir, ws, id) = setup(
            "('z',-9223372036854775808,1),('z',-1,1),('z',8,2),('a',8,2),(NULL,8,2),('a',8,1)",
        );
        let mut q = request(&id, &[("sum", "c1")]);
        q.group_by_col_ids = vec!["c2".into(), "c0".into()];
        q.sort_mode = "first_agg_desc".into();
        let r = run(&ws, q).unwrap();
        assert_eq!(r.precision_fallback_cols, ["2_SUM"]);
        let rows = cells(&ws, &r);
        assert_eq!(
            rows.iter().map(|v| v[1].as_deref()).collect::<Vec<_>>(),
            [Some("a"), Some("a"), Some("z"), None, Some("z")]
        );
        assert_eq!(rows[4][2].as_deref(), Some("-9223372036854775809"));
    }

    #[test]
    fn source_history_and_revision_survive_flush() {
        let (_dir, ws, id) = setup("('a',1,1)");
        for s in ["b", "c"] {
            structure::paste_tsv(&ws, &id, revision(&ws, &id), 0, 0, s, false).unwrap();
        }
        structure::undo(&ws, &id).unwrap();
        let rev = revision(&ws, &id);
        let r = run(&ws, request(&id, &[("count_all", "")])).unwrap();
        assert_eq!(cells(&ws, &r)[0][0].as_deref(), Some("b"));
        assert_eq!(revision(&ws, &id), rev);
        let source = ws.inner.lock().unwrap().sheets[0].clone();
        assert!(source.can_undo && source.can_redo);
        structure::redo(&ws, &id).unwrap();
        assert_eq!(
            view::get_viewport(&ws, &id, 0, 1, 0, 1).unwrap().cells[0][0].as_deref(),
            Some("c")
        );
        structure::undo(&ws, &id).unwrap();
    }

    #[test]
    fn validation_gate_cancel_and_conflict() {
        let (_dir, ws, id) = setup("('a',1,1)");
        for specs in [
            vec![],
            vec![("sum", "c0")],
            vec![("avg", "c0")],
            vec![("min", "")],
            vec![("max", "missing")],
            vec![("sum", "c1"); 21],
            vec![("SUM", "c1")],
        ] {
            assert!(run(&ws, request(&id, &specs)).is_err());
        }
        let q = request(&id, &[("sum", "c1")]);
        for groups in [vec!["c1", "c1"], vec!["missing"], vec!["c0"; 11]] {
            let mut bad = q.clone();
            bad.group_by_col_ids = groups.into_iter().map(String::from).collect();
            assert!(run(&ws, bad).is_err());
        }
        let mut bad = q.clone();
        bad.sort_mode = "desc".into();
        assert!(run(&ws, bad).is_err());
        let registry = OperationRegistry::default();
        for phase in ["validate", "materialize", "verify"] {
            let guard = registry.register(Some("group".into())).unwrap();
            let result = run_group_by(&ws, &guard, q.clone(), &|stage, _, _| {
                if stage == phase {
                    assert!(matches!(
                        registry.register(None),
                        Err(GridError::Conflict(_))
                    ));
                    assert!(registry.cancel("group"));
                }
            });
            assert!(matches!(result, Err(GridError::QueryInterrupted)));
            clean(&ws);
        }
        let guard = registry.register(None).unwrap();
        let result = run_group_by(&ws, &guard, q, &|stage, _, _| {
            if stage == "verify" {
                ws.rename_sheet(&id, "renamed").unwrap();
            }
        });
        assert!(matches!(result, Err(GridError::Conflict(_))));
        clean(&ws);
    }
}
