use std::time::Instant;

use serde::{Deserialize, Serialize};

use crate::domain::core::error::{GridError, GridResult};
use crate::domain::core::types::{quote_ident, ColumnMeta, ColumnType, SheetMeta};
use crate::domain::core::workspace::{TempTableGuard, WorkspaceManager};

pub const MAX_SQL_RESULT_ROWS: u64 = 50_000_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SqlQueryResult {
    pub sheet: SheetMeta,
    pub row_count: u64,
    pub elapsed_ms: f64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum SqlToken {
    Word(String),        // 未加引号的关键词/标识符（已转大写）
    QuotedIdent(String), // 双引号标识符（原始名称）
    StringLit,           // 单引号或 $tag$...$tag$ 字符串字面量
    Symbol(char),        // 其他标点符号
}

struct SqlInterruptGuard<'a> {
    ws: &'a WorkspaceManager,
    id: u64,
}

impl Drop for SqlInterruptGuard<'_> {
    fn drop(&mut self) {
        self.ws.unregister_sql_interrupt(self.id);
    }
}

fn is_internal_object_name(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    upper.starts_with("__PHYS_")
        || upper.starts_with("__VIEW_")
        || upper.starts_with("__G21_")
        || upper.starts_with("__SQL_STAGE_")
        || upper.starts_with("__STAGE_")
}

fn is_forbidden_keyword(word: &str) -> bool {
    matches!(
        word,
        "INSERT"
            | "UPDATE"
            | "DELETE"
            | "DROP"
            | "ALTER"
            | "CREATE"
            | "TRUNCATE"
            | "COPY"
            | "ATTACH"
            | "DETACH"
            | "PRAGMA"
            | "CALL"
            | "SET"
            | "RESET"
            | "LOAD"
            | "INSTALL"
            | "EXPORT"
            | "IMPORT"
            | "VACUUM"
            | "CHECKPOINT"
            | "USE"
            | "MERGE"
            | "UPSERT"
            | "SECRET"
            | "FORCE"
            | "BEGIN"
            | "COMMIT"
            | "ROLLBACK"
            | "TRANSACTION"
            | "PREPARE"
            | "EXECUTE"
            | "DEALLOCATE"
            | "EXPLAIN"
    )
}

fn is_forbidden_function_or_catalog(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    if upper.starts_with("READ_")
        || upper.starts_with("DUCKDB_")
        || upper.starts_with("SNIFF_")
        || upper.starts_with("PRAGMA_")
        || upper.ends_with("_SCAN")
        || upper.ends_with("_SCAN_AUTO")
        || upper.ends_with("_METADATA")
    {
        return true;
    }
    matches!(
        upper.as_str(),
        "QUERY"
            | "QUERY_TABLE"
            | "PARQUET_BLOOM_PROBE"
            | "GLOB"
            | "PARQUET_SCHEMA"
            | "CURRENT_SETTING"
            | "GETENV"
            | "ICEBERG_SNAPSHOTS"
            | "SQLITE_ATTACH"
            | "WHICH_SECRET"
            | "PG_CATALOG"
            | "INFORMATION_SCHEMA"
            | "SQLITE_MASTER"
            | "SQLITE_TEMP_MASTER"
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ClauseState {
    Other,
    RelationSource,
    JoinPredicate,
}

fn is_relation_clause_entry(word: &str) -> bool {
    matches!(
        word,
        "FROM" | "JOIN" | "DESCRIBE" | "SUMMARIZE" | "PIVOT" | "UNPIVOT" | "SHOW" | "TABLE"
    )
}

fn is_join_predicate_entry(word: &str) -> bool {
    matches!(word, "ON" | "USING")
}

fn is_relation_clause_exit(word: &str) -> bool {
    matches!(
        word,
        "WHERE"
            | "GROUP"
            | "HAVING"
            | "ORDER"
            | "LIMIT"
            | "OFFSET"
            | "QUALIFY"
            | "WINDOW"
            | "UNION"
            | "INTERSECT"
            | "EXCEPT"
            | "SELECT"
            | "VALUES"
            | "SET"
            | "INTO"
            | "FOR"
    )
}

fn is_relation_modifier_word(word: &str) -> bool {
    matches!(
        word,
        "FROM"
            | "JOIN"
            | "DESCRIBE"
            | "SUMMARIZE"
            | "PIVOT"
            | "UNPIVOT"
            | "SHOW"
            | "TABLE"
            | "LATERAL"
            | "NATURAL"
            | "INNER"
            | "LEFT"
            | "RIGHT"
            | "FULL"
            | "OUTER"
            | "CROSS"
            | "SEMI"
            | "ANTI"
            | "ASOF"
            | "POSITIONAL"
            | "AS"
    )
}

/// 词法级 SQL 扫描：支持 -- 单行注释、嵌套 /* /* */ */ 块注释、'...' 字符串、"..." 标识符、$tag$...$tag$ 字符串，
/// 并精确剥离注释与校验多语句分号。
fn lex_and_strip_sql(input: &str) -> GridResult<(String, Vec<SqlToken>)> {
    let chars: Vec<char> = input.chars().collect();
    let len = chars.len();
    let mut i = 0usize;
    let mut out = String::with_capacity(input.len());
    let mut tokens = Vec::new();
    let mut saw_semicolon = false;

    while i < len {
        let ch = chars[i];

        // 空白
        if ch.is_whitespace() {
            out.push(ch);
            i += 1;
            continue;
        }

        // 单行注释 --
        if ch == '-' && i + 1 < len && chars[i + 1] == '-' {
            i += 2;
            while i < len && chars[i] != '\n' {
                i += 1;
            }
            out.push('\n');
            continue;
        }

        // 嵌套块注释 /* ... /* ... */ ... */（与 DuckDB 词法保持严格一致）
        if ch == '/' && i + 1 < len && chars[i + 1] == '*' {
            let mut depth = 1usize;
            i += 2;
            while i < len && depth > 0 {
                if chars[i] == '/' && i + 1 < len && chars[i + 1] == '*' {
                    depth += 1;
                    i += 2;
                } else if chars[i] == '*' && i + 1 < len && chars[i + 1] == '/' {
                    depth -= 1;
                    i += 2;
                } else {
                    i += 1;
                }
            }
            if depth > 0 {
                return Err(GridError::SqlReadOnlyViolation(
                    "检测到未闭合的块注释 /* ... */".into(),
                ));
            }
            out.push(' ');
            continue;
        }

        // 分号校验（仅允许末尾可选单分号）
        if ch == ';' {
            saw_semicolon = true;
            i += 1;
            continue;
        }

        if saw_semicolon {
            return Err(GridError::SqlReadOnlyViolation(
                "仅允许单条只读查询语句，不支持使用分号拼接多条 SQL".into(),
            ));
        }

        // 单引号字符串字面量 '...'
        if ch == '\'' {
            out.push(ch);
            i += 1;
            let mut closed = false;
            while i < len {
                let c = chars[i];
                out.push(c);
                if c == '\'' {
                    if i + 1 < len && chars[i + 1] == '\'' {
                        out.push('\'');
                        i += 2;
                        continue;
                    }
                    closed = true;
                    i += 1;
                    break;
                }
                i += 1;
            }
            if !closed {
                return Err(GridError::SqlReadOnlyViolation(
                    "SQL 中存在未闭合的单引号字符串".into(),
                ));
            }
            tokens.push(SqlToken::StringLit);
            continue;
        }

        // 双引号标识符 "..."
        if ch == '"' {
            out.push(ch);
            i += 1;
            let mut ident = String::new();
            let mut closed = false;
            while i < len {
                let c = chars[i];
                out.push(c);
                if c == '"' {
                    if i + 1 < len && chars[i + 1] == '"' {
                        out.push('"');
                        ident.push('"');
                        i += 2;
                        continue;
                    }
                    closed = true;
                    i += 1;
                    break;
                }
                ident.push(c);
                i += 1;
            }
            if !closed {
                return Err(GridError::SqlReadOnlyViolation(
                    "SQL 中存在未闭合的双引号标识符".into(),
                ));
            }
            tokens.push(SqlToken::QuotedIdent(ident));
            continue;
        }

        // Dollar-quoted 字符串 $tag$...$tag$
        if ch == '$' {
            let mut j = i + 1;
            while j < len && (chars[j].is_ascii_alphanumeric() || chars[j] == '_') {
                j += 1;
            }
            if j < len && chars[j] == '$' {
                let tag: String = chars[i..=j].iter().collect();
                let tag_chars: Vec<char> = tag.chars().collect();
                out.push_str(&tag);
                i = j + 1;
                let mut closed = false;
                while i < len {
                    if i + tag_chars.len() <= len && chars[i..i + tag_chars.len()] == tag_chars[..]
                    {
                        out.push_str(&tag);
                        i += tag_chars.len();
                        closed = true;
                        break;
                    }
                    out.push(chars[i]);
                    i += 1;
                }
                if !closed {
                    return Err(GridError::SqlReadOnlyViolation(
                        "SQL 中存在未闭合的 Dollar-quoted 字符串".into(),
                    ));
                }
                tokens.push(SqlToken::StringLit);
                continue;
            }
        }

        // 单词/关键词/非引号标识符
        if ch.is_alphabetic() || ch == '_' {
            let start = i;
            while i < len && (chars[i].is_alphanumeric() || chars[i] == '_') {
                out.push(chars[i]);
                i += 1;
            }
            let word: String = chars[start..i].iter().collect();
            tokens.push(SqlToken::Word(word.to_ascii_uppercase()));
            continue;
        }

        // 其他符号与数字
        out.push(ch);
        tokens.push(SqlToken::Symbol(ch));
        i += 1;
    }

    Ok((out, tokens))
}

/// 词法级只读 SQL 校验：严格拦截写操作、多语句、外部文件表函数/隐式文件路径、系统内省和内部物理表引用，
/// 同时不误杀字符串字面量中的普通文本（如 SELECT 'please update'）。
pub fn validate_readonly_sql(raw_sql: &str) -> GridResult<String> {
    let (cleaned, tokens) = lex_and_strip_sql(raw_sql)?;
    let trimmed = cleaned.trim();
    if trimmed.is_empty() || tokens.is_empty() {
        return Err(GridError::InvalidArgument("SQL 语句不能为空".into()));
    }

    let first_word = match &tokens[0] {
        SqlToken::Word(w) => w.as_str(),
        _ => {
            return Err(GridError::SqlReadOnlyViolation(
                "SQL 语句必须以允许的只读查询关键字开头（SELECT / WITH / FROM / VALUES / PIVOT / UNPIVOT / SUMMARIZE / DESCRIBE / SHOW）".into(),
            ));
        }
    };

    let allowed_start = matches!(
        first_word,
        "SELECT"
            | "WITH"
            | "FROM"
            | "VALUES"
            | "PIVOT"
            | "UNPIVOT"
            | "SUMMARIZE"
            | "DESCRIBE"
            | "SHOW"
    );
    if !allowed_start {
        return Err(GridError::SqlReadOnlyViolation(format!(
            "不允许执行 \"{}\" 语句；SQL 控制台仅支持只读查询并自动物化为新表",
            first_word
        )));
    }

    if first_word == "SHOW" {
        let allow_show_table = tokens.len() == 2
            && match &tokens[1] {
                SqlToken::QuotedIdent(_) => true,
                SqlToken::Word(w) => !matches!(
                    w.as_str(),
                    "ALL" | "TABLES" | "DATABASES" | "VARIABLES" | "SETTINGS"
                ),
                _ => false,
            };
        if !allow_show_table {
            return Err(GridError::SqlReadOnlyViolation(
                "安全限制：SHOW 仅支持查看单张表结构（如 SHOW \"表名\"），禁止枚举系统与内部物理表"
                    .into(),
            ));
        }
    }

    let mut paren_depth: i32 = 0;
    let mut clause_stack: Vec<ClauseState> = vec![ClauseState::Other];

    for (idx, tok) in tokens.iter().enumerate() {
        match tok {
            SqlToken::Word(w) => {
                if is_forbidden_keyword(w) {
                    return Err(GridError::SqlReadOnlyViolation(format!(
                        "检测到禁止的写操作或系统管理关键字: {}",
                        w
                    )));
                }
                if is_forbidden_function_or_catalog(w) {
                    return Err(GridError::SqlReadOnlyViolation(format!(
                        "安全限制：禁止调用外部文件或系统内省对象 \"{}\"",
                        w
                    )));
                }
                if is_internal_object_name(w) {
                    return Err(GridError::SqlReadOnlyViolation(
                        "禁止直接访问 Grid21 内部系统表".into(),
                    ));
                }
                if let Some(top) = clause_stack.last_mut() {
                    if is_relation_clause_entry(w) {
                        *top = ClauseState::RelationSource;
                    } else if is_join_predicate_entry(w) && *top == ClauseState::RelationSource {
                        *top = ClauseState::JoinPredicate;
                    } else if is_relation_clause_exit(w) {
                        *top = ClauseState::Other;
                    }
                }
            }
            SqlToken::QuotedIdent(ident) => {
                if is_internal_object_name(ident) {
                    return Err(GridError::SqlReadOnlyViolation(
                        "禁止直接访问 Grid21 内部系统表".into(),
                    ));
                }
                if is_forbidden_function_or_catalog(ident) {
                    return Err(GridError::SqlReadOnlyViolation(format!(
                        "安全限制：禁止访问系统对象 \"{}\"",
                        ident
                    )));
                }
            }
            SqlToken::StringLit => {
                // 拦截所有表关系源上下文中的隐式本地文件扫描（含表函数参数内嵌套子查询 FROM 'a.csv'）
                let cur_state = clause_stack.last().copied().unwrap_or(ClauseState::Other);
                if cur_state == ClauseState::RelationSource {
                    return Err(GridError::SqlReadOnlyViolation(
                        "安全限制：禁止在查询中直接读取本地文件路径，请通过文件导入功能加载数据"
                            .into(),
                    ));
                }
            }
            SqlToken::Symbol(',') => {
                if let Some(top) = clause_stack.last_mut() {
                    if *top == ClauseState::JoinPredicate {
                        *top = ClauseState::RelationSource;
                    }
                }
            }
            SqlToken::Symbol('(') => {
                let cur_state = clause_stack.last().copied().unwrap_or(ClauseState::Other);
                let is_table_fn_call = cur_state == ClauseState::RelationSource
                    && idx > 0
                    && matches!(
                        &tokens[idx - 1],
                        SqlToken::Word(prev) if !is_relation_modifier_word(prev)
                    );
                // 表函数直接实参压入 Other（放行普通字符串实参，同时内部子查询遇到 FROM/JOIN 仍会切回 RelationSource 并拦截路径）；
                // 普通关系源括号继承 RelationSource（拦截 FROM ('a.csv')）。
                let next_state = match cur_state {
                    ClauseState::RelationSource if is_table_fn_call => ClauseState::Other,
                    ClauseState::RelationSource => ClauseState::RelationSource,
                    ClauseState::JoinPredicate | ClauseState::Other => ClauseState::Other,
                };
                clause_stack.push(next_state);
                paren_depth += 1;
            }
            SqlToken::Symbol(')') => {
                paren_depth -= 1;
                if paren_depth < 0 {
                    return Err(GridError::SqlReadOnlyViolation(
                        "SQL 语法错误：存在多余的闭合右括号 ')'".into(),
                    ));
                }
                clause_stack.pop();
            }
            SqlToken::Symbol(_) => {}
        }
    }

    if paren_depth != 0 {
        return Err(GridError::SqlReadOnlyViolation(
            "SQL 语法错误：存在未闭合的括号 '('".into(),
        ));
    }

    Ok(trimmed.to_string())
}

/// 功能 5：在独立克隆连接上异步执行只读 SQL，支持多查询独立中断与 50,000,000 行上限保护，结果物化为新 Sheet
pub fn execute_sql_query(
    ws: &WorkspaceManager,
    raw_sql: &str,
    result_name: Option<&str>,
) -> GridResult<SqlQueryResult> {
    let t0 = Instant::now();
    let clean_sql = validate_readonly_sql(raw_sql)?;
    let first_word = clean_sql
        .split_whitespace()
        .next()
        .unwrap_or("")
        .to_ascii_uppercase();

    // 1. 短锁内完成 Commit-before-Heavy-Op 并克隆独立连接释放主锁
    let query_conn = {
        let mut inner = ws
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        WorkspaceManager::flush_all_inner(&mut inner)?;
        inner.conn.try_clone()?
    };

    // 注册独立中断句柄并通过 RAII 保证退出时精准注销，杜绝多查询覆盖竞态
    let handle = query_conn.interrupt_handle();
    let interrupt_id = ws.register_sql_interrupt(handle)?;
    let _interrupt_guard = SqlInterruptGuard {
        ws,
        id: interrupt_id,
    };

    let new_sheet_id = WorkspaceManager::next_sheet_id();
    let stage_table = format!("__sql_stage_{}", new_sheet_id);
    let target_phys = WorkspaceManager::phys_table_name(&new_sheet_id);

    let stage_guard = TempTableGuard::new(&query_conn, stage_table.clone());
    let mut phys_guard = TempTableGuard::new(&query_conn, target_phys.clone());

    // 2. 在无主锁阻塞状态下执行耗时查询，严格保留查询顺序并应用 50,000,000 行防写爆上限
    let exec_res = (|| -> GridResult<(Vec<ColumnMeta>, u64)> {
        query_conn.execute_batch("SET preserve_insertion_order=true;")?;

        let probe_limit = MAX_SQL_RESULT_ROWS + 1;
        if matches!(first_word.as_str(), "DESCRIBE" | "SHOW" | "SUMMARIZE") {
            query_conn.execute_batch(&format!(
                "CREATE TABLE {stage} AS {sql};",
                stage = quote_ident(stage_guard.name()),
                sql = clean_sql
            ))?;
        } else {
            query_conn.execute_batch(&format!(
                "CREATE TABLE {stage} AS SELECT * FROM ({sql}) AS __g21_q LIMIT {lim};",
                stage = quote_ident(stage_guard.name()),
                sql = clean_sql,
                lim = probe_limit
            ))?;
        }

        let stage_rows: u64 = query_conn.query_row(
            &format!(
                "SELECT COUNT(*)::UBIGINT FROM {}",
                quote_ident(stage_guard.name())
            ),
            [],
            |r| r.get(0),
        )?;
        if stage_rows > MAX_SQL_RESULT_ROWS {
            return Err(GridError::InvalidArgument(format!(
                "SQL 查询结果超过最大上限 {} 行，请添加 LIMIT 子句或缩小筛选条件",
                MAX_SQL_RESULT_ROWS
            )));
        }

        let mut stmt =
            query_conn.prepare(&format!("DESCRIBE {}", quote_ident(stage_guard.name())))?;
        let mut raw_cols: Vec<(String, ColumnType)> = Vec::new();
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            let name: String = r.get(0)?;
            let ty: String = r.get(1)?;
            raw_cols.push((name, ColumnType::from_duckdb_str(&ty)));
        }
        drop(rows);
        drop(stmt);

        if raw_cols.is_empty() {
            return Err(GridError::InvalidArgument("SQL 查询未返回任何列".into()));
        }

        let mut columns = Vec::with_capacity(raw_cols.len());
        let mut select_exprs = Vec::with_capacity(raw_cols.len() + 1);
        select_exprs.push("(row_number() OVER () - 1)::BIGINT AS __rid".to_string());

        let mut seen = std::collections::HashMap::<String, usize>::new();
        for (idx, (orig_name, col_ty)) in raw_cols.iter().enumerate() {
            let col_id = format!("c{}", idx);
            let base = if orig_name.trim().is_empty() {
                format!("col_{}", idx + 1)
            } else {
                orig_name.trim().to_string()
            };
            let cnt = seen.entry(base.clone()).or_insert(0);
            *cnt += 1;
            let disp_name = if *cnt == 1 {
                base
            } else {
                format!("{}_{}", base, *cnt)
            };

            select_exprs.push(format!(
                "CAST({} AS {}) AS {}",
                quote_ident(orig_name),
                col_ty.to_duckdb_sql(),
                quote_ident(&col_id)
            ));
            columns.push(ColumnMeta {
                col_id,
                name: disp_name,
                data_type: *col_ty,
                width: 140.0,
            });
        }

        query_conn.execute_batch(&format!(
            "CREATE TABLE {phys} AS SELECT {cols} FROM {stage};",
            phys = quote_ident(phys_guard.name()),
            cols = select_exprs.join(", "),
            stage = quote_ident(stage_guard.name())
        ))?;

        // 立刻清理中间阶段表释放磁盘
        drop(stage_guard);

        let total_rows: u64 = query_conn.query_row(
            &format!(
                "SELECT COUNT(*)::UBIGINT FROM {}",
                quote_ident(phys_guard.name())
            ),
            [],
            |r| r.get(0),
        )?;

        Ok((columns, total_rows))
    })();

    let (columns, total_rows) = match exec_res {
        Ok(v) => v,
        Err(GridError::DuckDb(err)) => {
            let msg = err.to_string();
            if msg.to_ascii_lowercase().contains("interrupt") {
                return Err(GridError::QueryInterrupted);
            }
            return Err(GridError::DuckDb(err));
        }
        Err(other) => return Err(other),
    };

    // 3. 短锁注册为新的工作区 Sheet 并同步对外只读视图
    let mut inner = ws
        .inner
        .lock()
        .map_err(|e| GridError::Internal(e.to_string()))?;

    let desired = result_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("SQL_Result");
    let alias = WorkspaceManager::ensure_unique_alias(&inner.sheets, desired);
    let meta = SheetMeta {
        sheet_id: new_sheet_id.clone(),
        alias,
        columns,
        total_rows,
        visible_rows: total_rows,
        is_dirty: true,
        has_active_view: false,
        sort_specs: Vec::new(),
        filter_specs: Vec::new(),
        import_spec: None,
        can_undo: false,
        can_redo: false,
        import_warnings: Vec::new(),
    };
    WorkspaceManager::sync_sheet_view(&inner.conn, &meta)?;
    // 视图同步成功后正式移交物理表所有权
    phys_guard.disarm();
    inner.sheets.push(meta.clone());
    inner.deltas.entry(new_sheet_id).or_default();

    Ok(SqlQueryResult {
        sheet: meta,
        row_count: total_rows,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    })
}

pub fn cancel_sql_query(ws: &WorkspaceManager) -> GridResult<bool> {
    ws.cancel_all_sql_queries()
}
