import * as monaco from "monaco-editor/editor";
import "monaco-editor/editor/browser/coreCommands.js";
import "monaco-editor/editor/common/standaloneStrings.js";
import "monaco-editor/editor/contrib/suggest/browser/suggestController.js";
import "monaco-editor/features/register.all.js";
import "monaco-editor/languages/definitions/sql/register.js";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";

import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import type { SheetMeta } from "../../types/grid";

export const GRID21_LIGHT_THEME = "grid21-light";
export const GRID21_DARK_THEME = "grid21-dark";
const SQL_MARKER_OWNER = "grid21-duckdb-sql";

let initialized = false;

const DUCKDB_KEYWORDS = [
  "SELECT",
  "FROM",
  "WHERE",
  "GROUP BY",
  "HAVING",
  "ORDER BY",
  "QUALIFY",
  "LIMIT",
  "OFFSET",
  "WITH",
  "RECURSIVE",
  "AS",
  "DISTINCT",
  "DISTINCT ON",
  "ALL",
  "UNION",
  "UNION ALL",
  "INTERSECT",
  "EXCEPT",
  "JOIN",
  "INNER JOIN",
  "LEFT JOIN",
  "RIGHT JOIN",
  "FULL OUTER JOIN",
  "CROSS JOIN",
  "SEMI JOIN",
  "ANTI JOIN",
  "ON",
  "USING",
  "AND",
  "OR",
  "NOT",
  "IN",
  "NOT IN",
  "EXISTS",
  "BETWEEN",
  "LIKE",
  "ILIKE",
  "IS NULL",
  "IS NOT NULL",
  "CASE",
  "WHEN",
  "THEN",
  "ELSE",
  "END",
  "ASC",
  "DESC",
  "NULLS FIRST",
  "NULLS LAST",
  "OVER",
  "PARTITION BY",
  "WINDOW",
  "FILTER",
  "EXCLUDE",
  "REPLACE",
  "PIVOT",
  "UNPIVOT",
  "SUMMARIZE",
  "DESCRIBE",
  "VALUES",
  "TRUE",
  "FALSE",
  "NULL",
];

interface DuckDbFnSpec {
  name: string;
  insertText: string;
  detail: string;
  doc: string;
}

const DUCKDB_FUNCTIONS: DuckDbFnSpec[] = [
  {
    name: "COUNT",
    insertText: "COUNT(${1:*})",
    detail: "聚合函数",
    doc: "统计非空行数或总行数",
  },
  {
    name: "SUM",
    insertText: "SUM(${1:col})",
    detail: "聚合函数",
    doc: "对数值列求和",
  },
  {
    name: "AVG",
    insertText: "AVG(${1:col})",
    detail: "聚合函数",
    doc: "计算数值列均值",
  },
  {
    name: "MIN",
    insertText: "MIN(${1:col})",
    detail: "聚合函数",
    doc: "返回列最小值",
  },
  {
    name: "MAX",
    insertText: "MAX(${1:col})",
    detail: "聚合函数",
    doc: "返回列最大值",
  },
  {
    name: "MEDIAN",
    insertText: "MEDIAN(${1:col})",
    detail: "DuckDB 聚合",
    doc: "计算数值列中位数",
  },
  {
    name: "QUANTILE_CONT",
    insertText: "QUANTILE_CONT(${1:col}, ${2:0.5})",
    detail: "DuckDB 聚合",
    doc: "计算连续分位数（如 0.5 / 0.95）",
  },
  {
    name: "STRING_AGG",
    insertText: "STRING_AGG(${1:col}, '${2:, }')",
    detail: "聚合函数",
    doc: "按指定分隔符拼接分组字符串",
  },
  {
    name: "LIST",
    insertText: "LIST(${1:col})",
    detail: "DuckDB 聚合",
    doc: "将分组内的值聚合成列表",
  },
  {
    name: "ROW_NUMBER",
    insertText: "ROW_NUMBER() OVER (PARTITION BY ${1:col} ORDER BY ${2:col})",
    detail: "窗口函数",
    doc: "按分组与排序生成连续行号（可配合 QUALIFY 过滤）",
  },
  {
    name: "RANK",
    insertText: "RANK() OVER (PARTITION BY ${1:col} ORDER BY ${2:col})",
    detail: "窗口函数",
    doc: "按分组计算并列跳号排名",
  },
  {
    name: "DENSE_RANK",
    insertText: "DENSE_RANK() OVER (PARTITION BY ${1:col} ORDER BY ${2:col})",
    detail: "窗口函数",
    doc: "按分组计算并列连续排名",
  },
  {
    name: "LAG",
    insertText: "LAG(${1:col}, ${2:1}) OVER (ORDER BY ${3:col})",
    detail: "窗口函数",
    doc: "访问当前行之前第 N 行的值",
  },
  {
    name: "LEAD",
    insertText: "LEAD(${1:col}, ${2:1}) OVER (ORDER BY ${3:col})",
    detail: "窗口函数",
    doc: "访问当前行之后第 N 行的值",
  },
  {
    name: "COALESCE",
    insertText: "COALESCE(${1:expr}, ${2:fallback})",
    detail: "空值函数",
    doc: "返回首个非 NULL 参数",
  },
  {
    name: "NULLIF",
    insertText: "NULLIF(${1:a}, ${2:b})",
    detail: "空值函数",
    doc: "两值相等时返回 NULL，常用于防除零",
  },
  {
    name: "CAST",
    insertText: "CAST(${1:expr} AS ${2:DOUBLE})",
    detail: "类型转换",
    doc: "严格转换数据类型",
  },
  {
    name: "TRY_CAST",
    insertText: "TRY_CAST(${1:expr} AS ${2:DOUBLE})",
    detail: "DuckDB 安全转换",
    doc: "转换失败时返回 NULL 而非报错",
  },
  {
    name: "ROUND",
    insertText: "ROUND(${1:val}, ${2:2})",
    detail: "数学函数",
    doc: "四舍五入保留指定小数位",
  },
  {
    name: "STRFTIME",
    insertText: "STRFTIME(${1:date_col}, '${2:%Y-%m-%d}')",
    detail: "DuckDB 日期",
    doc: "按格式串格式化日期/时间",
  },
  {
    name: "STRPTIME",
    insertText: "STRPTIME(${1:str_col}, '${2:%Y-%m-%d}')",
    detail: "DuckDB 日期",
    doc: "按格式串解析字符串为时间戳",
  },
  {
    name: "DATE_TRUNC",
    insertText: "DATE_TRUNC('${1:month}', ${2:date_col})",
    detail: "日期函数",
    doc: "截断日期到年/月/周/日等粒度",
  },
  {
    name: "DATEDIFF",
    insertText: "DATEDIFF('${1:day}', ${2:start_date}, ${3:end_date})",
    detail: "日期函数",
    doc: "计算两个日期之间的差值",
  },
  {
    name: "REGEXP_MATCHES",
    insertText: "REGEXP_MATCHES(${1:col}, '${2:pattern}')",
    detail: "DuckDB 正则",
    doc: "判断字符串是否匹配正则表达式",
  },
  {
    name: "REGEXP_EXTRACT",
    insertText: "REGEXP_EXTRACT(${1:col}, '${2:(pattern)}', ${3:1})",
    detail: "DuckDB 正则",
    doc: "按正则表达式提取子串或捕获组",
  },
  {
    name: "REGEXP_REPLACE",
    insertText: "REGEXP_REPLACE(${1:col}, '${2:pattern}', '${3:replacement}', 'g')",
    detail: "DuckDB 正则",
    doc: "按正则表达式替换文本",
  },
  {
    name: "CONCAT_WS",
    insertText: "CONCAT_WS('${1:-}', ${2:col1}, ${3:col2})",
    detail: "文本函数",
    doc: "以指定分隔符拼接多个非空字符串",
  },
  {
    name: "TRIM",
    insertText: "TRIM(${1:col})",
    detail: "文本函数",
    doc: "移除字符串首尾空白",
  },
  {
    name: "SUBSTR",
    insertText: "SUBSTR(${1:col}, ${2:1}, ${3:10})",
    detail: "文本函数",
    doc: "截取子字符串（起始索引为 1）",
  },
  {
    name: "RANGE",
    insertText: "RANGE(${1:10})",
    detail: "DuckDB 表函数",
    doc: "生成 0..N-1 内存序列行",
  },
];

const SIMPLE_ASCII_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function formatSqlIdentifier(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function smartQuoteIdentifier(name: string): string {
  if (SIMPLE_ASCII_IDENT.test(name) && !DUCKDB_KEYWORDS.includes(name.toUpperCase())) {
    return name;
  }
  return formatSqlIdentifier(name);
}

/** 从完整 SQL 文本中提取 FROM/JOIN 出现的表别名 -> SheetMeta 映射 */
function extractTableAliasMap(fullSql: string, sheets: SheetMeta[]): Map<string, SheetMeta> {
  const byAliasLower = new Map<string, SheetMeta>();
  for (const s of sheets) {
    byAliasLower.set(s.alias.toLowerCase(), s);
  }

  const map = new Map<string, SheetMeta>(byAliasLower);
  const relRegex =
    /\b(?:FROM|JOIN)\s+(?:"((?:""|[^"])+)"|([A-Za-z_\u4e00-\u9fff][\w\u4e00-\u9fff]*))(?:\s+(?:AS\s+)?(?:"((?:""|[^"])+)"|([A-Za-z_][A-Za-z0-9_]*)))?/gi;
  const skipAliases = new Set([
    "WHERE",
    "ON",
    "USING",
    "JOIN",
    "LEFT",
    "RIGHT",
    "INNER",
    "FULL",
    "OUTER",
    "CROSS",
    "GROUP",
    "ORDER",
    "HAVING",
    "LIMIT",
    "OFFSET",
    "UNION",
    "QUALIFY",
    "SET",
  ]);

  let m: RegExpExecArray | null;
  while ((m = relRegex.exec(fullSql)) !== null) {
    const rawTable = (m[1]?.replace(/""/g, '"') ?? m[2] ?? "").toLowerCase();
    const sheet = byAliasLower.get(rawTable);
    if (!sheet) continue;
    const rawAlias = (m[3]?.replace(/""/g, '"') ?? m[4] ?? "").trim();
    if (rawAlias && !skipAliases.has(rawAlias.toUpperCase())) {
      map.set(rawAlias.toLowerCase(), sheet);
    }
  }
  return map;
}

function defineGrid21Themes(): void {
  monaco.editor.defineTheme(GRID21_LIGHT_THEME, {
    base: "vs",
    inherit: true,
    rules: [
      { token: "keyword", foreground: "b94a34", fontStyle: "bold" },
      { token: "operator", foreground: "655f55" },
      { token: "string", foreground: "9a5b13" },
      { token: "string.sql", foreground: "9a5b13" },
      { token: "number", foreground: "2b5e50" },
      { token: "comment", foreground: "9c9487", fontStyle: "italic" },
      { token: "predefined", foreground: "6b456d" },
      { token: "identifier.quote", foreground: "1c1a17" },
    ],
    colors: {
      "editor.background": "#fffdf9",
      "editor.foreground": "#1c1a17",
      "editor.lineHighlightBackground": "#f6f2ea",
      "editor.selectionBackground": "#f3d8cf",
      "editor.inactiveSelectionBackground": "#eee9df",
      "editorCursor.foreground": "#b94a34",
      "editorLineNumber.foreground": "#aba396",
      "editorLineNumber.activeForeground": "#b94a34",
      "editorGutter.background": "#f4f0e8",
      "editorIndentGuide.background1": "#eae3d7",
      "editorIndentGuide.activeBackground1": "#cfc6b6",
      "editorWidget.background": "#f7f3ec",
      "editorWidget.foreground": "#1c1a17",
      "editorWidget.border": "#d8d0c2",
      "editorSuggestWidget.background": "#f7f3ec",
      "editorSuggestWidget.border": "#d8d0c2",
      "editorSuggestWidget.foreground": "#1c1a17",
      "editorSuggestWidget.selectedBackground": "#f2e2dc",
      "editorSuggestWidget.selectedForeground": "#1c1a17",
      "editorSuggestWidget.selectedIconForeground": "#b94a34",
      "editorSuggestWidget.highlightForeground": "#b94a34",
      "editorSuggestWidget.focusHighlightForeground": "#8f3422",
      "list.highlightForeground": "#b94a34",
      "list.focusHighlightForeground": "#8f3422",
      "list.hoverBackground": "#ede7dc",
      "list.activeSelectionBackground": "#f2e2dc",
      "list.activeSelectionForeground": "#1c1a17",
      "editorHoverWidget.background": "#f7f3ec",
      "editorHoverWidget.foreground": "#1c1a17",
      "editorHoverWidget.border": "#d8d0c2",
    },
  });

  monaco.editor.defineTheme(GRID21_DARK_THEME, {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "keyword", foreground: "e0755d", fontStyle: "bold" },
      { token: "operator", foreground: "a29a8e" },
      { token: "string", foreground: "e2a856" },
      { token: "string.sql", foreground: "e2a856" },
      { token: "number", foreground: "7cc0aa" },
      { token: "comment", foreground: "686055", fontStyle: "italic" },
      { token: "predefined", foreground: "cfa8d1" },
      { token: "identifier.quote", foreground: "ece8e1" },
    ],
    colors: {
      "editor.background": "#191815",
      "editor.foreground": "#ece8e1",
      "editor.lineHighlightBackground": "#211f1b",
      "editor.selectionBackground": "#4a2a23",
      "editor.inactiveSelectionBackground": "#2a2722",
      "editorCursor.foreground": "#de6f57",
      "editorLineNumber.foreground": "#686055",
      "editorLineNumber.activeForeground": "#de6f57",
      "editorGutter.background": "#1d1b18",
      "editorIndentGuide.background1": "#2a2722",
      "editorIndentGuide.activeBackground1": "#443e36",
      "editorWidget.background": "#1d1b18",
      "editorWidget.foreground": "#ece8e1",
      "editorWidget.border": "#34302a",
      "editorSuggestWidget.background": "#1d1b18",
      "editorSuggestWidget.border": "#34302a",
      "editorSuggestWidget.foreground": "#ece8e1",
      "editorSuggestWidget.selectedBackground": "#3a2520",
      "editorSuggestWidget.selectedForeground": "#fffaf5",
      "editorSuggestWidget.selectedIconForeground": "#f09c88",
      "editorSuggestWidget.highlightForeground": "#e57a62",
      "editorSuggestWidget.focusHighlightForeground": "#ffb5a3",
      "list.highlightForeground": "#e57a62",
      "list.focusHighlightForeground": "#ffb5a3",
      "list.hoverBackground": "#272420",
      "list.activeSelectionBackground": "#3a2520",
      "list.activeSelectionForeground": "#fffaf5",
      "editorHoverWidget.background": "#1d1b18",
      "editorHoverWidget.foreground": "#ece8e1",
      "editorHoverWidget.border": "#34302a",
    },
  });
}

function registerDuckDbProviders(): void {
  monaco.languages.registerCompletionItemProvider("sql", {
    triggerCharacters: [".", "\"", " "],
    provideCompletionItems(model, position) {
      const sheets = useWorkspaceStore.getState().sheets;
      const linePrefix = model.getValueInRange({
        startLineNumber: position.lineNumber,
        startColumn: 1,
        endLineNumber: position.lineNumber,
        endColumn: position.column,
      });

      const wordInfo = model.getWordUntilPosition(position);
      const quoteStartOffset = linePrefix.endsWith('"') ? 1 : 0;
      const range: monaco.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: Math.max(1, wordInfo.startColumn - quoteStartOffset),
        endColumn: wordInfo.endColumn,
      };

      // 1. 表限定符后补全该表字段：支持 "表名". / alias.
      const qualifierMatch = linePrefix.match(
        /(?:"((?:""|[^"])+)"|([A-Za-z_\u4e00-\u9fff][\w\u4e00-\u9fff]*))\.\s*"?[\w\u4e00-\u9fff]*$/
      );
      if (qualifierMatch) {
        const rawQualifier = (qualifierMatch[1]?.replace(/""/g, '"') ?? qualifierMatch[2] ?? "").toLowerCase();
        const aliasMap = extractTableAliasMap(model.getValue(), sheets);
        const targetSheet = aliasMap.get(rawQualifier);
        if (targetSheet) {
          const suggestions: monaco.languages.CompletionItem[] = targetSheet.columns.map(
            (col, idx) => ({
              label: col.name,
              kind: monaco.languages.CompletionItemKind.Field,
              detail: `${col.dataType} · ${targetSheet.alias}`,
              documentation: `列「${col.name}」(${col.dataType})，来自表「${targetSheet.alias}」`,
              insertText: smartQuoteIdentifier(col.name),
              sortText: `0_${String(idx).padStart(4, "0")}`,
              range,
            })
          );
          return { suggestions };
        }
      }

      const suggestions: monaco.languages.CompletionItem[] = [];
      const inTableContext =
        /\b(?:FROM|JOIN|DESCRIBE|SUMMARIZE|PIVOT|UNPIVOT)\s+(?:"[^"]*|[\w\u4e00-\u9fff]*)$/i.test(
          linePrefix
        );

      // 2. 工作区表名补全
      for (const s of sheets) {
        suggestions.push({
          label: s.alias,
          kind: monaco.languages.CompletionItemKind.Struct,
          detail: `表 · ${s.totalRows.toLocaleString()} 行 · ${s.columns.length} 列`,
          documentation: `工作区表「${s.alias}」\n字段：${s.columns
            .slice(0, 8)
            .map((c) => `${c.name}(${c.dataType})`)
            .join(", ")}${s.columns.length > 8 ? " ..." : ""}`,
          insertText: formatSqlIdentifier(s.alias),
          sortText: `${inTableContext ? "0" : "1"}_${s.alias}`,
          range,
        });
      }

      if (inTableContext) {
        suggestions.push({
          label: "RANGE",
          kind: monaco.languages.CompletionItemKind.Function,
          detail: "DuckDB 表函数",
          insertText: "RANGE(${1:10})",
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          sortText: "1_RANGE",
          range,
        });
        return { suggestions };
      }

      // 3. 工作区全部列名补全（合并同名列来源提示）
      const colOwners = new Map<string, { types: Set<string>; tables: string[] }>();
      for (const s of sheets) {
        for (const c of s.columns) {
          const entry = colOwners.get(c.name) ?? { types: new Set<string>(), tables: [] };
          entry.types.add(c.dataType);
          entry.tables.push(s.alias);
          colOwners.set(c.name, entry);
        }
      }
      for (const [colName, info] of colOwners) {
        const typeDesc = Array.from(info.types).join("/");
        const tableList = info.tables.slice(0, 3).join(", ");
        suggestions.push({
          label: colName,
          kind: monaco.languages.CompletionItemKind.Field,
          detail: `${typeDesc} · ${tableList}${info.tables.length > 3 ? "…" : ""}`,
          insertText: formatSqlIdentifier(colName),
          sortText: `2_${colName}`,
          range,
        });
      }

      // 4. DuckDB 常用函数片段
      for (const fn of DUCKDB_FUNCTIONS) {
        suggestions.push({
          label: fn.name,
          kind: monaco.languages.CompletionItemKind.Function,
          detail: fn.detail,
          documentation: fn.doc,
          insertText: fn.insertText,
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          sortText: `3_${fn.name}`,
          range,
        });
      }

      // 5. DuckDB 关键字
      for (const kw of DUCKDB_KEYWORDS) {
        suggestions.push({
          label: kw,
          kind: monaco.languages.CompletionItemKind.Keyword,
          detail: "SQL 关键字",
          insertText: kw,
          sortText: `4_${kw}`,
          range,
        });
      }

      return { suggestions };
    },
  });

  monaco.languages.registerHoverProvider("sql", {
    provideHover(model, position) {
      const sheets = useWorkspaceStore.getState().sheets;
      if (sheets.length === 0) return null;

      const line = model.getLineContent(position.lineNumber);
      // 优先提取双引号包裹的标识符，否则提取光标处普通词
      let tokenText = "";
      let startCol = position.column;
      let endCol = position.column;

      const quoteRegex = /"((?:""|[^"])+)"/g;
      let qm: RegExpExecArray | null;
      while ((qm = quoteRegex.exec(line)) !== null) {
        const s = qm.index + 1;
        const e = qm.index + qm[0].length + 1;
        if (position.column >= s && position.column <= e) {
          tokenText = qm[1].replace(/""/g, '"');
          startCol = s;
          endCol = e;
          break;
        }
      }

      if (!tokenText) {
        const word = model.getWordAtPosition(position);
        if (!word) return null;
        tokenText = word.word;
        startCol = word.startColumn;
        endCol = word.endColumn;
      }

      const range = new monaco.Range(position.lineNumber, startCol, position.lineNumber, endCol);

      // 匹配表名或 SQL 别名
      const aliasMap = extractTableAliasMap(model.getValue(), sheets);
      const matchedSheet = aliasMap.get(tokenText.toLowerCase());
      if (matchedSheet) {
        const colLines = matchedSheet.columns
          .slice(0, 10)
          .map((c) => `- \`${c.name}\` : **${c.dataType}**`)
          .join("\n");
        const more =
          matchedSheet.columns.length > 10
            ? `\n- *… 共 ${matchedSheet.columns.length} 列*`
            : "";
        return {
          range,
          contents: [
            {
              value: `**工作区表 \`${matchedSheet.alias}\`**（${matchedSheet.totalRows.toLocaleString()} 行 · ${matchedSheet.columns.length} 列）`,
            },
            { value: `${colLines}${more}` },
          ],
        };
      }

      // 匹配列名
      const hits: string[] = [];
      for (const s of sheets) {
        for (const c of s.columns) {
          if (c.name === tokenText || c.name.toLowerCase() === tokenText.toLowerCase()) {
            hits.push(`- 表 \`${s.alias}\` · **${c.dataType}**`);
          }
        }
      }
      if (hits.length > 0) {
        return {
          range,
          contents: [
            { value: `**列 \`${tokenText}\`**` },
            { value: hits.slice(0, 6).join("\n") },
          ],
        };
      }

      return null;
    },
  });
}

export function ensureMonacoSqlReady(): void {
  if (initialized) return;
  initialized = true;

  const g = globalThis as typeof globalThis & {
    MonacoEnvironment?: {
      getWorker?: (_workerId: string, _label: string) => Worker;
    };
  };
  if (!g.MonacoEnvironment) {
    g.MonacoEnvironment = {
      getWorker() {
        return new EditorWorker();
      },
    };
  }

  defineGrid21Themes();
  registerDuckDbProviders();
}

/** 解析 DuckDB 错误信息中的 LINE N 位置并同步 Monaco 红波浪线诊断标记 */
export function setSqlErrorMarker(
  model: monaco.editor.ITextModel | null,
  errorMessage: string | null,
  lineOffset = 0
): void {
  if (!model) return;
  if (!errorMessage) {
    monaco.editor.setModelMarkers(model, SQL_MARKER_OWNER, []);
    return;
  }

  const lineMatch = errorMessage.match(/\bLINE\s+(\d+)\s*:/i);
  if (!lineMatch) {
    monaco.editor.setModelMarkers(model, SQL_MARKER_OWNER, []);
    return;
  }

  const parsedLine = Number(lineMatch[1]);
  if (!Number.isFinite(parsedLine) || parsedLine < 1) return;

  const lineCount = model.getLineCount();
  const targetLine = Math.max(1, Math.min(lineCount, parsedLine + lineOffset));
  const lineLen = model.getLineLength(targetLine);

  // 尝试从 DuckDB 的 caret 行（如 "    ^"）推导更精准的列起点
  const lines = errorMessage.split(/\r?\n/);
  let startCol = 1;
  for (let i = 0; i < lines.length; i++) {
    if (/\bLINE\s+\d+\s*:/i.test(lines[i]) && i + 1 < lines.length) {
      const caretIdx = lines[i + 1].indexOf("^");
      const prefixLen = lines[i].indexOf(":") + 2;
      if (caretIdx >= prefixLen) {
        startCol = Math.max(1, Math.min(lineLen + 1, caretIdx - prefixLen + 1));
      }
      break;
    }
  }

  monaco.editor.setModelMarkers(model, SQL_MARKER_OWNER, [
    {
      severity: monaco.MarkerSeverity.Error,
      message: errorMessage,
      startLineNumber: targetLine,
      startColumn: startCol,
      endLineNumber: targetLine,
      endColumn: Math.max(startCol + 1, lineLen + 1),
    },
  ]);
}
