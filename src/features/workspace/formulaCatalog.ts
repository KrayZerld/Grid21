import type { ColumnMeta, ColumnType } from "../../types/grid";

export type FormulaFunctionCategory = "math" | "logic" | "text" | "date" | "cast";

export interface FormulaFunctionSpec {
  name: string;
  signature: string;
  description: string;
  category: FormulaFunctionCategory;
  insertText: string;
  /** Offset from start of insertText where the caret should land */
  cursorOffset: number;
}

export interface FormulaTemplateSpec {
  id: string;
  label: string;
  preview: string;
  description: string;
  insertText: string;
  cursorOffset: number;
}

export type FormulaSuggestion =
  | {
      kind: "column";
      key: string;
      name: string;
      dataType: ColumnType;
      disabled?: boolean;
    }
  | {
      kind: "function";
      key: string;
      spec: FormulaFunctionSpec;
    };

export interface FormulaCursorContext {
  mode: "column" | "ident" | "trigger";
  query: string;
  replaceStart: number;
  replaceEnd: number;
}

/**
 * Complete whitelist synced with `src-tauri/src/domain/ops/formula.rs`.
 */
export const FORMULA_FUNCTIONS: FormulaFunctionSpec[] = [
  // Math
  { name: "ROUND", signature: "ROUND(x, n)", description: "四舍五入保留 n 位小数", category: "math", insertText: "ROUND()", cursorOffset: 6 },
  { name: "ABS", signature: "ABS(x)", description: "绝对值", category: "math", insertText: "ABS()", cursorOffset: 4 },
  { name: "CEIL", signature: "CEIL(x)", description: "向上取整", category: "math", insertText: "CEIL()", cursorOffset: 5 },
  { name: "CEILING", signature: "CEILING(x)", description: "向上取整（CEIL 别名）", category: "math", insertText: "CEILING()", cursorOffset: 8 },
  { name: "FLOOR", signature: "FLOOR(x)", description: "向下取整", category: "math", insertText: "FLOOR()", cursorOffset: 6 },
  { name: "POWER", signature: "POWER(x, y)", description: "幂运算 x^y", category: "math", insertText: "POWER()", cursorOffset: 6 },
  { name: "POW", signature: "POW(x, y)", description: "幂运算（POWER 别名）", category: "math", insertText: "POW()", cursorOffset: 4 },
  { name: "SQRT", signature: "SQRT(x)", description: "平方根", category: "math", insertText: "SQRT()", cursorOffset: 5 },
  { name: "MOD", signature: "MOD(x, y)", description: "取余数", category: "math", insertText: "MOD()", cursorOffset: 4 },
  { name: "GREATEST", signature: "GREATEST(a, b, ...)", description: "返回多个值中的最大值", category: "math", insertText: "GREATEST()", cursorOffset: 9 },
  { name: "LEAST", signature: "LEAST(a, b, ...)", description: "返回多个值中的最小值", category: "math", insertText: "LEAST()", cursorOffset: 6 },

  // Logic & Null
  { name: "IF", signature: "IF(cond, a, b)", description: "条件判断：成立返回 a，否则返回 b", category: "logic", insertText: "IF()", cursorOffset: 3 },
  { name: "COALESCE", signature: "COALESCE(a, b, ...)", description: "返回首个非空 (NOT NULL) 值", category: "logic", insertText: "COALESCE()", cursorOffset: 9 },
  { name: "IFNULL", signature: "IFNULL(a, fallback)", description: "若为空则返回默认值", category: "logic", insertText: "IFNULL()", cursorOffset: 7 },
  { name: "NULLIF", signature: "NULLIF(a, b)", description: "若 a = b 则返回 NULL，否则返回 a", category: "logic", insertText: "NULLIF()", cursorOffset: 7 },
  {
    name: "CASE",
    signature: "CASE WHEN ... THEN ... ELSE ... END",
    description: "多分支条件表达式",
    category: "logic",
    insertText: "CASE WHEN  THEN  ELSE  END",
    cursorOffset: 10,
  },

  // Text
  { name: "CONCAT", signature: "CONCAT(a, b, ...)", description: "拼接多个文本", category: "text", insertText: "CONCAT()", cursorOffset: 7 },
  { name: "CONCAT_WS", signature: "CONCAT_WS(sep, a, b)", description: "按分隔符拼接文本（忽略 NULL）", category: "text", insertText: "CONCAT_WS()", cursorOffset: 10 },
  { name: "TRIM", signature: "TRIM(s)", description: "去除首尾空白", category: "text", insertText: "TRIM()", cursorOffset: 5 },
  { name: "LTRIM", signature: "LTRIM(s)", description: "去除左侧空白", category: "text", insertText: "LTRIM()", cursorOffset: 6 },
  { name: "RTRIM", signature: "RTRIM(s)", description: "去除右侧空白", category: "text", insertText: "RTRIM()", cursorOffset: 6 },
  { name: "UPPER", signature: "UPPER(s)", description: "转为全大写", category: "text", insertText: "UPPER()", cursorOffset: 6 },
  { name: "LOWER", signature: "LOWER(s)", description: "转为全小写", category: "text", insertText: "LOWER()", cursorOffset: 6 },
  { name: "LENGTH", signature: "LENGTH(s)", description: "文本字符长度", category: "text", insertText: "LENGTH()", cursorOffset: 7 },
  { name: "CHAR_LENGTH", signature: "CHAR_LENGTH(s)", description: "文本字符长度", category: "text", insertText: "CHAR_LENGTH()", cursorOffset: 12 },
  { name: "SUBSTR", signature: "SUBSTR(s, start, len)", description: "截取子串（1-based）", category: "text", insertText: "SUBSTR()", cursorOffset: 7 },
  { name: "SUBSTRING", signature: "SUBSTRING(s, start, len)", description: "截取子串（1-based）", category: "text", insertText: "SUBSTRING()", cursorOffset: 10 },
  { name: "LEFT", signature: "LEFT(s, n)", description: "截取左侧 n 个字符", category: "text", insertText: "LEFT()", cursorOffset: 5 },
  { name: "RIGHT", signature: "RIGHT(s, n)", description: "截取右侧 n 个字符", category: "text", insertText: "RIGHT()", cursorOffset: 6 },
  { name: "REPLACE", signature: "REPLACE(s, from, to)", description: "替换文本中的子串", category: "text", insertText: "REPLACE()", cursorOffset: 8 },
  { name: "STRPOS", signature: "STRPOS(s, sub)", description: "查找子串首次出现位置", category: "text", insertText: "STRPOS()", cursorOffset: 7 },
  { name: "LPAD", signature: "LPAD(s, len, pad)", description: "左侧补齐到指定长度", category: "text", insertText: "LPAD()", cursorOffset: 5 },
  { name: "RPAD", signature: "RPAD(s, len, pad)", description: "右侧补齐到指定长度", category: "text", insertText: "RPAD()", cursorOffset: 5 },

  // Date
  { name: "STRFTIME", signature: "STRFTIME(date, '%Y-%m')", description: "格式化日期为文本", category: "date", insertText: "STRFTIME()", cursorOffset: 9 },
  { name: "DATEDIFF", signature: "DATEDIFF('day', a, b)", description: "计算两个日期差值", category: "date", insertText: "DATEDIFF('day', )", cursorOffset: 16 },
  { name: "DATE_PART", signature: "DATE_PART('year', d)", description: "提取日期字段（year/month/day）", category: "date", insertText: "DATE_PART('year', )", cursorOffset: 18 },
  { name: "YEAR", signature: "YEAR(d)", description: "提取年份", category: "date", insertText: "YEAR()", cursorOffset: 5 },
  { name: "MONTH", signature: "MONTH(d)", description: "提取月份 (1-12)", category: "date", insertText: "MONTH()", cursorOffset: 6 },
  { name: "DAY", signature: "DAY(d)", description: "提取日期 (1-31)", category: "date", insertText: "DAY()", cursorOffset: 4 },

  // Cast
  { name: "CAST", signature: "CAST(x AS DOUBLE)", description: "显式类型转换", category: "cast", insertText: "CAST( AS DOUBLE)", cursorOffset: 5 },
  { name: "TRY_CAST", signature: "TRY_CAST(x AS DOUBLE)", description: "安全类型转换（失败返回 NULL）", category: "cast", insertText: "TRY_CAST( AS DOUBLE)", cursorOffset: 9 },
];

export const FORMULA_TEMPLATES: FormulaTemplateSpec[] = [
  {
    id: "mul",
    label: "两列相乘",
    preview: "=[列A] * [列B]",
    description: "如单价 × 数量",
    insertText: "=[",
    cursorOffset: 2,
  },
  {
    id: "round2",
    label: "四舍五入（2位）",
    preview: "=ROUND([列], 2)",
    description: "金额/比率保留两位小数",
    insertText: "=ROUND([, 2)",
    cursorOffset: 8,
  },
  {
    id: "coalesce",
    label: "空值兜底默认值",
    preview: "=COALESCE([列], '')",
    description: "将 NULL 替换为指定默认值",
    insertText: "=COALESCE([, '')",
    cursorOffset: 11,
  },
  {
    id: "if",
    label: "二元条件判断",
    preview: "=IF([列] > 0, '是', '否')",
    description: "按条件生成标签或数值",
    insertText: "=IF([ > 0, '是', '否')",
    cursorOffset: 5,
  },
  {
    id: "case",
    label: "多分支分档",
    preview: "=CASE WHEN [列] >= 60 THEN '及格' ELSE '不及格' END",
    description: "区间评级与多条件映射",
    insertText: "=CASE WHEN [ >= 60 THEN '及格' ELSE '不及格' END",
    cursorOffset: 12,
  },
  {
    id: "concat_ws",
    label: "多列文本拼接",
    preview: "=CONCAT_WS('-', [列A], [列B])",
    description: "自动跳过空值并用分隔符拼接",
    insertText: "=CONCAT_WS('-', [)",
    cursorOffset: 17,
  },
  {
    id: "trim",
    label: "去除首尾空格",
    preview: "=TRIM([列])",
    description: "清洗文本前后多余空白",
    insertText: "=TRIM([)",
    cursorOffset: 7,
  },
  {
    id: "ym",
    label: "提取日期年月",
    preview: "=STRFTIME([日期], '%Y-%m')",
    description: "将日期格式化为 YYYY-MM",
    insertText: "=STRFTIME([, '%Y-%m')",
    cursorOffset: 11,
  },
  {
    id: "try_cast",
    label: "安全转为小数",
    preview: "=TRY_CAST([列] AS DOUBLE)",
    description: "文本转数值，非法值自动置空",
    insertText: "=TRY_CAST([ AS DOUBLE)",
    cursorOffset: 11,
  },
];

const TRIGGER_CHARS = new Set(["=", "(", ",", "+", "-", "*", "/", "%", "|", "<", ">", "!"]);

function isInsideSingleQuotes(text: string): boolean {
  let inQuote = false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "'") {
      if (inQuote && text[i + 1] === "'") {
        i += 1;
        continue;
      }
      inQuote = !inQuote;
    }
  }
  return inQuote;
}

/**
 * Analyze the formula string around the caret to decide whether and how to show completions.
 */
export function analyzeFormulaCursor(
  value: string,
  cursor: number
): FormulaCursorContext | null {
  const leadSpaces = value.length - value.trimStart().length;
  if (value[leadSpaces] !== "=" || cursor <= leadSpaces) {
    return null;
  }

  const before = value.slice(0, cursor);
  const bodyBefore = before.slice(leadSpaces + 1);
  if (isInsideSingleQuotes(bodyBefore)) {
    return null;
  }

  // 1. Inside an unclosed `[column` reference
  const lastOpenBracket = before.lastIndexOf("[");
  const lastCloseBracket = before.lastIndexOf("]");
  if (lastOpenBracket > leadSpaces && lastOpenBracket > lastCloseBracket) {
    const query = before.slice(lastOpenBracket + 1);
    const hasTrailingClose = value[cursor] === "]";
    return {
      mode: "column",
      query,
      replaceStart: lastOpenBracket,
      replaceEnd: hasTrailingClose ? cursor + 1 : cursor,
    };
  }

  // 2. Typing an identifier (function name or column keyword)
  const identMatch = before.match(/[A-Za-z_][A-Za-z0-9_]*$/);
  if (identMatch && identMatch.index !== undefined && identMatch.index > leadSpaces) {
    return {
      mode: "ident",
      query: identMatch[0],
      replaceStart: identMatch.index,
      replaceEnd: cursor,
    };
  }

  // 3. Right after `=` or operator / delimiter (ignoring trailing whitespace)
  const trimmedBefore = before.trimEnd();
  if (trimmedBefore.length > leadSpaces) {
    const lastCh = trimmedBefore[trimmedBefore.length - 1];
    if (TRIGGER_CHARS.has(lastCh)) {
      return {
        mode: "trigger",
        query: "",
        replaceStart: cursor,
        replaceEnd: cursor,
      };
    }
  }

  return null;
}

/**
 * Filter and rank column + function suggestions (columns prioritized).
 */
export function getFormulaSuggestions(
  context: FormulaCursorContext,
  columns: ColumnMeta[]
): FormulaSuggestion[] {
  const q = context.query.trim().toLowerCase();

  const matchedColumns: FormulaSuggestion[] = columns
    .filter((col) => {
      if (!q) return true;
      return (
        col.name.toLowerCase().includes(q) ||
        col.dataType.toLowerCase().includes(q)
      );
    })
    .sort((a, b) => {
      if (!q) return 0;
      const aStarts = a.name.toLowerCase().startsWith(q) ? 0 : 1;
      const bStarts = b.name.toLowerCase().startsWith(q) ? 0 : 1;
      return aStarts - bStarts;
    })
    .map((col) => ({
      kind: "column",
      key: `col:${col.colId}`,
      name: col.name,
      dataType: col.dataType,
      disabled: col.name.includes("[") || col.name.includes("]"),
    }));

  if (context.mode === "column") {
    return matchedColumns;
  }

  const matchedFunctions: FormulaSuggestion[] = FORMULA_FUNCTIONS.filter((fn) => {
    if (!q) return true;
    return (
      fn.name.toLowerCase().includes(q) ||
      fn.description.toLowerCase().includes(q)
    );
  })
    .sort((a, b) => {
      if (!q) return 0;
      const aStarts = a.name.toLowerCase().startsWith(q) ? 0 : 1;
      const bStarts = b.name.toLowerCase().startsWith(q) ? 0 : 1;
      return aStarts - bStarts;
    })
    .map((spec) => ({
      kind: "function",
      key: `fn:${spec.name}`,
      spec,
    }));

  return [...matchedColumns, ...matchedFunctions];
}

export function nextSuggestionIndex(items: FormulaSuggestion[], index: number, step: 1 | -1) {
  for (let offset = 1; offset <= items.length; offset++) {
    const next = (index + offset * step + items.length) % items.length;
    const item = items[next];
    if (item.kind !== "column" || !item.disabled) return next;
  }
  return -1;
}

/**
 * Apply a chosen completion item into the formula input and return the next value + caret.
 */
export function applyFormulaSuggestion(
  value: string,
  context: FormulaCursorContext,
  item: FormulaSuggestion
): { nextValue: string; nextCursor: number } {
  const prefix = value.slice(0, context.replaceStart);
  const suffix = value.slice(context.replaceEnd);

  if (item.kind === "column") {
    if (item.disabled) return { nextValue: value, nextCursor: context.replaceEnd };
    const inserted = `[${item.name}]`;
    return {
      nextValue: `${prefix}${inserted}${suffix}`,
      nextCursor: prefix.length + inserted.length,
    };
  }

  const inserted = item.spec.insertText;
  return {
    nextValue: `${prefix}${inserted}${suffix}`,
    nextCursor: prefix.length + item.spec.cursorOffset,
  };
}
