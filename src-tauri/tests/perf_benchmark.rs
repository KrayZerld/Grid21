use std::time::Instant;

use grid21_lib::domain::core::session::SessionContext;
use grid21_lib::domain::core::types::{quote_ident, ColumnMeta, ColumnType, SheetMeta};
use grid21_lib::domain::core::workspace::WorkspaceManager;
use grid21_lib::domain::ops::{
    autofill::{self, AutofillRequest},
    join_dedup::{self, DedupRequest},
    view,
};
use tempfile::tempdir;

/// 5,000,000 行全链路性能基准压测：
/// 运行命令: cargo test --release --test perf_benchmark -- --ignored --nocapture
#[test]
#[ignore]
fn benchmark_5m_rows_viewport_autofill_and_dedup() {
    let dir = tempdir().unwrap();
    let sess = SessionContext::create_in_root(&dir.path().join("sessions")).unwrap();
    let ws = WorkspaceManager::new_with_paths(sess, dir.path().join("cfg")).unwrap();

    const N: u64 = 5_000_000;
    let sheet_id = WorkspaceManager::next_sheet_id();
    let phys = WorkspaceManager::phys_table_name(&sheet_id);

    let t_gen = Instant::now();
    {
        let mut inner = ws.inner.lock().unwrap();
        inner
            .conn
            .execute_batch(&format!(
                "CREATE TABLE {phys} AS
                 SELECT
                   i::BIGINT AS __rid,
                   ('ORD-' || lpad(CAST((i % 2500000) AS VARCHAR), 7, '0')) AS c0,
                   CAST((i % 1000) AS BIGINT) AS c1,
                   CAST((i % 500) * 1.5 AS DOUBLE) AS c2,
                   CAST(NULL AS BIGINT) AS c3,
                   'REGION_' || CAST((i % 10) AS VARCHAR) AS c4
                 FROM range({n}) t(i);",
                phys = quote_ident(&phys),
                n = N
            ))
            .unwrap();

        let meta = SheetMeta {
            sheet_id: sheet_id.clone(),
            alias: "bench_5m".into(),
            columns: vec![
                ColumnMeta {
                    col_id: "c0".into(),
                    name: "订单号".into(),
                    data_type: ColumnType::Varchar,
                    width: 140.0,
                },
                ColumnMeta {
                    col_id: "c1".into(),
                    name: "数量".into(),
                    data_type: ColumnType::BigInt,
                    width: 100.0,
                },
                ColumnMeta {
                    col_id: "c2".into(),
                    name: "单价".into(),
                    data_type: ColumnType::Double,
                    width: 100.0,
                },
                ColumnMeta {
                    col_id: "c3".into(),
                    name: "序号".into(),
                    data_type: ColumnType::BigInt,
                    width: 100.0,
                },
                ColumnMeta {
                    col_id: "c4".into(),
                    name: "大区".into(),
                    data_type: ColumnType::Varchar,
                    width: 120.0,
                },
            ],
            total_rows: N,
            visible_rows: N,
            is_dirty: false,
            has_active_view: false,
            sort_specs: vec![],
            filter_specs: vec![],
            import_spec: None,
            can_undo: false,
            can_redo: false,
            import_warnings: vec![],
        };
        WorkspaceManager::sync_sheet_view(&inner.conn, &meta).unwrap();
        inner.sheets.push(meta);
        inner.deltas.entry(sheet_id.clone()).or_default();
    }
    println!(
        "[BENCH] 生成 5,000,000 行测试表耗时: {:.1} ms",
        t_gen.elapsed().as_secs_f64() * 1000.0
    );

    // 1. 视口渲染压测：头 / 中 / 尾 (第 4,999,940 行)
    for &start in &[0u64, 2_500_000, 4_999_940] {
        let vp = view::get_viewport(&ws, &sheet_id, start, 60, 0, 5).unwrap();
        assert_eq!(vp.cells.len(), 60);
        println!(
            "[BENCH] get_viewport(start={}, 60行) 耗时: {:.2} ms",
            start, vp.elapsed_ms
        );
    }

    // 2. 5,000,000 行全列向量化下拉自动填充
    {
        let inner = ws.inner.lock().unwrap();
        inner
            .conn
            .execute_batch(&format!(
                "UPDATE {} SET c3 = 1 WHERE __rid = 0; UPDATE {} SET c3 = 2 WHERE __rid = 1;",
                quote_ident(&phys),
                quote_ident(&phys)
            ))
            .unwrap();
    }
    let expected_revision = ws.inner.lock().unwrap().sheet_revision(&sheet_id);
    let fill_res = autofill::run_autofill(
        &ws,
        AutofillRequest {
            expected_revision,
            sheet_id: sheet_id.clone(),
            col_id: "c3".into(),
            source_start_row: 0,
            source_end_row: 1,
            target_end_row: None,
            force_increment: false,
            formula_expr: None,
        },
    )
    .unwrap();
    assert_eq!(fill_res.filled_rows, N - 2);
    assert!(fill_res.used_vectorized_sql);
    println!(
        "[BENCH] 5,000,000 行全列向量化填充耗时: {:.1} ms ({})",
        fill_res.elapsed_ms, fill_res.pattern_desc
    );

    // 校验第 5,000,000 行填充值正确
    let tail_vp = view::get_viewport(&ws, &sheet_id, N - 1, 1, 3, 1).unwrap();
    assert_eq!(tail_vp.cells[0][0].as_deref(), Some("5000000"));

    // 3. 5,000,000 行批量去重压测（500万 -> 250万）
    let dedup_res = join_dedup::run_dedup(
        &ws,
        DedupRequest {
            sheet_id: sheet_id.clone(),
            key_col_ids: vec!["c0".into()],
            keep_strategy: "first".into(),
            output_mode: "new_sheet".into(),
            export_duplicates_sheet: false,
            output_sheet_name: None,
        },
    )
    .unwrap();
    assert_eq!(dedup_res.remaining_rows, 2_500_000);
    println!(
        "[BENCH] 5,000,000 行去重至 2,500,000 行耗时: {:.1} ms",
        dedup_res.elapsed_ms
    );

    ws.shutdown_cleanup();
}
