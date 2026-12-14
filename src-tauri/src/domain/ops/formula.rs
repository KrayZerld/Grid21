use crate::domain::core::error::{GridError, GridResult};
use crate::domain::core::types::{quote_ident, quote_str, ColumnMeta};

const MAX_EXPR_DEPTH: usize = 64;
const MAX_EXPR_TOKENS: usize = 512;

#[derive(Debug, Clone, PartialEq)]
enum Token {
    ColRef(String),
    Number(String),
    Str(String),
    Ident(String),
    Plus,
    Minus,
    Star,
    Slash,
    Percent,
    Concat, // ||
    Eq,
    Neq,
    Lt,
    Lte,
    Gt,
    Gte,
    LParen,
    RParen,
    Comma,
}

fn tokenize_formula(input: &str) -> GridResult<Vec<Token>> {
    let chars: Vec<char> = input.chars().collect();
    let len = chars.len();
    let mut i = 0usize;
    let mut tokens = Vec::new();

    while i < len {
        let ch = chars[i];
        if ch.is_whitespace() {
            i += 1;
            continue;
        }
        if tokens.len() >= MAX_EXPR_TOKENS {
            return Err(GridError::InvalidArgument(
                "列级表达式过于复杂（超过最大语法单元限制）".into(),
            ));
        }

        // 明确拒绝注释和分号
        if ch == ';' {
            return Err(GridError::InvalidArgument(
                "列级表达式不允许包含分号".into(),
            ));
        }
        if (ch == '-' && i + 1 < len && chars[i + 1] == '-')
            || (ch == '/' && i + 1 < len && chars[i + 1] == '*')
        {
            return Err(GridError::InvalidArgument(
                "列级表达式不允许包含 SQL 注释".into(),
            ));
        }

        // [列名] 引用
        if ch == '[' {
            i += 1;
            let start = i;
            while i < len && chars[i] != ']' {
                if chars[i] == '[' {
                    return Err(GridError::InvalidArgument("列引用中不允许嵌套 '['".into()));
                }
                i += 1;
            }
            if i >= len || chars[i] != ']' {
                return Err(GridError::InvalidArgument("列引用缺少闭合 ']'".into()));
            }
            let name: String = chars[start..i].iter().collect();
            let trimmed = name.trim();
            if trimmed.is_empty() {
                return Err(GridError::InvalidArgument("列引用 [] 不能为空".into()));
            }
            tokens.push(Token::ColRef(trimmed.to_string()));
            i += 1;
            continue;
        }

        // 单引号字符串字面量
        if ch == '\'' {
            i += 1;
            let mut s = String::new();
            let mut closed = false;
            while i < len {
                if chars[i] == '\'' {
                    if i + 1 < len && chars[i + 1] == '\'' {
                        s.push('\'');
                        i += 2;
                        continue;
                    }
                    closed = true;
                    i += 1;
                    break;
                }
                s.push(chars[i]);
                i += 1;
            }
            if !closed {
                return Err(GridError::InvalidArgument(
                    "字符串字面量缺少闭合单引号".into(),
                ));
            }
            tokens.push(Token::Str(s));
            continue;
        }

        // 数字字面量
        if ch.is_ascii_digit() || (ch == '.' && i + 1 < len && chars[i + 1].is_ascii_digit()) {
            let start = i;
            let mut saw_dot = false;
            while i < len {
                if chars[i].is_ascii_digit() {
                    i += 1;
                } else if chars[i] == '.' && !saw_dot {
                    saw_dot = true;
                    i += 1;
                } else {
                    break;
                }
            }
            // 可选科学计数法 e/E[+-]digits
            if i < len && (chars[i] == 'e' || chars[i] == 'E') {
                let exp_pos = i;
                i += 1;
                if i < len && (chars[i] == '+' || chars[i] == '-') {
                    i += 1;
                }
                let d_start = i;
                while i < len && chars[i].is_ascii_digit() {
                    i += 1;
                }
                if i == d_start {
                    return Err(GridError::InvalidArgument(format!(
                        "数字科学计数法格式无效（位置 {}）",
                        exp_pos
                    )));
                }
            }
            let num_str: String = chars[start..i].iter().collect();
            let parsed = num_str
                .parse::<f64>()
                .map_err(|_| GridError::InvalidArgument(format!("无效数字字面量: {}", num_str)))?;
            if !parsed.is_finite() {
                return Err(GridError::InvalidArgument("不支持无穷大数字字面量".into()));
            }
            tokens.push(Token::Number(num_str));
            continue;
        }

        // 标识符 / 关键词 / 函数名
        if ch.is_ascii_alphabetic() || ch == '_' {
            let start = i;
            while i < len && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') {
                i += 1;
            }
            let ident: String = chars[start..i].iter().collect();
            tokens.push(Token::Ident(ident.to_ascii_uppercase()));
            continue;
        }

        // 双字符运算符
        if i + 1 < len {
            let two = (ch, chars[i + 1]);
            let tok = match two {
                ('|', '|') => Some(Token::Concat),
                ('<', '>') | ('!', '=') => Some(Token::Neq),
                ('<', '=') => Some(Token::Lte),
                ('>', '=') => Some(Token::Gte),
                _ => None,
            };
            if let Some(t) = tok {
                tokens.push(t);
                i += 2;
                continue;
            }
        }

        // 单字符运算符与分隔符
        let tok = match ch {
            '+' => Token::Plus,
            '-' => Token::Minus,
            '*' => Token::Star,
            '/' => Token::Slash,
            '%' => Token::Percent,
            '=' => Token::Eq,
            '<' => Token::Lt,
            '>' => Token::Gt,
            '(' => Token::LParen,
            ')' => Token::RParen,
            ',' => Token::Comma,
            _ => {
                return Err(GridError::InvalidArgument(format!(
                    "列级表达式包含不允许的字符: '{}'",
                    ch
                )));
            }
        };
        tokens.push(tok);
        i += 1;
    }

    if tokens.is_empty() {
        return Err(GridError::InvalidArgument("表达式不能为空".into()));
    }
    Ok(tokens)
}

fn is_allowed_scalar_function(name: &str) -> bool {
    matches!(
        name,
        "ROUND"
            | "ABS"
            | "CEIL"
            | "CEILING"
            | "FLOOR"
            | "POWER"
            | "POW"
            | "SQRT"
            | "MOD"
            | "GREATEST"
            | "LEAST"
            | "COALESCE"
            | "IFNULL"
            | "NULLIF"
            | "LOWER"
            | "UPPER"
            | "TRIM"
            | "LTRIM"
            | "RTRIM"
            | "LENGTH"
            | "CHAR_LENGTH"
            | "SUBSTR"
            | "SUBSTRING"
            | "LEFT"
            | "RIGHT"
            | "REPLACE"
            | "CONCAT"
            | "CONCAT_WS"
            | "STRPOS"
            | "LPAD"
            | "RPAD"
            | "STRFTIME"
            | "DATEDIFF"
            | "DATE_PART"
            | "YEAR"
            | "MONTH"
            | "DAY"
            | "IF"
    )
}

fn map_allowed_cast_type(name: &str) -> Option<&'static str> {
    match name {
        "VARCHAR" | "TEXT" | "STRING" => Some("VARCHAR"),
        "BIGINT" | "INT" | "INTEGER" | "INT64" => Some("BIGINT"),
        "DOUBLE" | "FLOAT" | "REAL" | "NUMERIC" => Some("DOUBLE"),
        "DATE" => Some("DATE"),
        "TIMESTAMP" | "DATETIME" => Some("TIMESTAMP"),
        "BOOLEAN" | "BOOL" => Some("BOOLEAN"),
        _ => None,
    }
}

struct Parser<'a> {
    tokens: &'a [Token],
    pos: usize,
    columns: &'a [ColumnMeta],
    depth: usize,
}

impl<'a> Parser<'a> {
    fn peek(&self) -> Option<&'a Token> {
        self.tokens.get(self.pos)
    }

    fn next(&mut self) -> Option<&'a Token> {
        let tok = self.tokens.get(self.pos);
        if tok.is_some() {
            self.pos += 1;
        }
        tok
    }

    fn peek_keyword(&self, kw: &str) -> bool {
        matches!(self.peek(), Some(Token::Ident(s)) if s == kw)
    }

    fn consume_keyword(&mut self, kw: &str) -> bool {
        if self.peek_keyword(kw) {
            self.pos += 1;
            true
        } else {
            false
        }
    }

    fn expect_token(&mut self, expected: &Token, msg: &str) -> GridResult<()> {
        if self.peek() == Some(expected) {
            self.pos += 1;
            Ok(())
        } else {
            Err(GridError::InvalidArgument(msg.into()))
        }
    }

    fn parse_expr(&mut self) -> GridResult<String> {
        if self.depth >= MAX_EXPR_DEPTH {
            return Err(GridError::InvalidArgument("表达式嵌套层级过深".into()));
        }
        self.depth += 1;
        let res = self.parse_or();
        self.depth -= 1;
        res
    }

    fn parse_or(&mut self) -> GridResult<String> {
        let mut left = self.parse_and()?;
        while self.consume_keyword("OR") {
            let right = self.parse_and()?;
            left = format!("({} OR {})", left, right);
        }
        Ok(left)
    }

    fn parse_and(&mut self) -> GridResult<String> {
        let mut left = self.parse_not()?;
        while self.consume_keyword("AND") {
            let right = self.parse_not()?;
            left = format!("({} AND {})", left, right);
        }
        Ok(left)
    }

    fn parse_not(&mut self) -> GridResult<String> {
        if self.consume_keyword("NOT") {
            let operand = self.parse_not()?;
            return Ok(format!("(NOT {})", operand));
        }
        self.parse_cmp()
    }

    fn parse_cmp(&mut self) -> GridResult<String> {
        let mut left = self.parse_add()?;
        loop {
            if self.consume_keyword("IS") {
                let negated = self.consume_keyword("NOT");
                if !self.consume_keyword("NULL") {
                    return Err(GridError::InvalidArgument(
                        "IS 运算符后仅支持 NULL / NOT NULL".into(),
                    ));
                }
                left = if negated {
                    format!("({} IS NOT NULL)", left)
                } else {
                    format!("({} IS NULL)", left)
                };
                continue;
            }
            let op = match self.peek() {
                Some(Token::Eq) => "=",
                Some(Token::Neq) => "<>",
                Some(Token::Lt) => "<",
                Some(Token::Lte) => "<=",
                Some(Token::Gt) => ">",
                Some(Token::Gte) => ">=",
                _ => break,
            };
            self.pos += 1;
            let right = self.parse_add()?;
            left = format!("({} {} {})", left, op, right);
        }
        Ok(left)
    }

    fn parse_add(&mut self) -> GridResult<String> {
        let mut left = self.parse_mul()?;
        loop {
            let op = match self.peek() {
                Some(Token::Plus) => "+",
                Some(Token::Minus) => "-",
                Some(Token::Concat) => "||",
                _ => break,
            };
            self.pos += 1;
            let right = self.parse_mul()?;
            left = format!("({} {} {})", left, op, right);
        }
        Ok(left)
    }

    fn parse_mul(&mut self) -> GridResult<String> {
        let mut left = self.parse_unary()?;
        loop {
            let op = match self.peek() {
                Some(Token::Star) => "*",
                Some(Token::Slash) => "/",
                Some(Token::Percent) => "%",
                _ => break,
            };
            self.pos += 1;
            let right = self.parse_unary()?;
            left = format!("({} {} {})", left, op, right);
        }
        Ok(left)
    }

    fn parse_unary(&mut self) -> GridResult<String> {
        match self.peek() {
            Some(Token::Plus) => {
                self.pos += 1;
                let inner = self.parse_unary()?;
                Ok(format!("(+{})", inner))
            }
            Some(Token::Minus) => {
                self.pos += 1;
                let inner = self.parse_unary()?;
                Ok(format!("(-{})", inner))
            }
            _ => self.parse_primary(),
        }
    }

    fn parse_primary(&mut self) -> GridResult<String> {
        let Some(tok) = self.next().cloned() else {
            return Err(GridError::InvalidArgument("表达式意外提前结束".into()));
        };
        match tok {
            Token::ColRef(name) => {
                let col = self
                    .columns
                    .iter()
                    .find(|c| c.name == name)
                    .ok_or_else(|| {
                        GridError::ColumnNotFound(format!("表达式引用了不存在的列: {}", name))
                    })?;
                Ok(quote_ident(&col.col_id))
            }
            Token::Number(n) => Ok(n),
            Token::Str(s) => Ok(quote_str(&s)),
            Token::LParen => {
                let inner = self.parse_expr()?;
                self.expect_token(&Token::RParen, "表达式缺少闭合右括号 ')'")?;
                Ok(format!("({})", inner))
            }
            Token::Ident(ident) => match ident.as_str() {
                "TRUE" => Ok("TRUE".to_string()),
                "FALSE" => Ok("FALSE".to_string()),
                "NULL" => Ok("NULL".to_string()),
                "CASE" => self.parse_case(),
                "CAST" | "TRY_CAST" => self.parse_cast(&ident),
                fn_name => {
                    if self.peek() != Some(&Token::LParen) {
                        return Err(GridError::InvalidArgument(format!(
                            "不允许的标识符 \"{}\"（引用列请使用 [列名] 语法）",
                            fn_name
                        )));
                    }
                    if !is_allowed_scalar_function(fn_name) {
                        return Err(GridError::InvalidArgument(format!(
                            "列级表达式不支持调用函数 \"{}\"",
                            fn_name
                        )));
                    }
                    self.pos += 1; // consume '('
                    let mut args = Vec::new();
                    if self.peek() != Some(&Token::RParen) {
                        loop {
                            args.push(self.parse_expr()?);
                            if self.peek() == Some(&Token::Comma) {
                                self.pos += 1;
                            } else {
                                break;
                            }
                        }
                    }
                    self.expect_token(&Token::RParen, &format!("函数 {} 缺少闭合 ')'", fn_name))?;
                    Ok(format!("{}({})", fn_name, args.join(", ")))
                }
            },
            other => Err(GridError::InvalidArgument(format!(
                "表达式中出现意外符号: {:?}",
                other
            ))),
        }
    }

    fn parse_cast(&mut self, fn_name: &str) -> GridResult<String> {
        self.expect_token(&Token::LParen, &format!("{} 后必须跟 '('", fn_name))?;
        let inner = self.parse_expr()?;
        if !self.consume_keyword("AS") {
            return Err(GridError::InvalidArgument(format!(
                "{} 语法错误，缺少 AS 关键字",
                fn_name
            )));
        }
        let Some(Token::Ident(ty_raw)) = self.next() else {
            return Err(GridError::InvalidArgument("CAST 目标类型无效".into()));
        };
        let target_ty = map_allowed_cast_type(ty_raw).ok_or_else(|| {
            GridError::InvalidArgument(format!("CAST 不支持目标类型: {}", ty_raw))
        })?;
        self.expect_token(&Token::RParen, &format!("{} 缺少闭合 ')'", fn_name))?;
        Ok(format!("{}({} AS {})", fn_name, inner, target_ty))
    }

    fn parse_case(&mut self) -> GridResult<String> {
        let mut out = String::from("(CASE");
        // 支持简单 CASE expr WHEN ... 或搜索型 CASE WHEN ...
        if !self.peek_keyword("WHEN") {
            let base = self.parse_expr()?;
            out.push(' ');
            out.push_str(&base);
        }
        let mut branch_count = 0usize;
        while self.consume_keyword("WHEN") {
            let cond = self.parse_expr()?;
            if !self.consume_keyword("THEN") {
                return Err(GridError::InvalidArgument("CASE WHEN 缺少 THEN".into()));
            }
            let val = self.parse_expr()?;
            out.push_str(&format!(" WHEN {} THEN {}", cond, val));
            branch_count += 1;
        }
        if branch_count == 0 {
            return Err(GridError::InvalidArgument(
                "CASE 至少需要一个 WHEN 分支".into(),
            ));
        }
        if self.consume_keyword("ELSE") {
            let else_val = self.parse_expr()?;
            out.push_str(&format!(" ELSE {}", else_val));
        }
        if !self.consume_keyword("END") {
            return Err(GridError::InvalidArgument("CASE 缺少 END".into()));
        }
        out.push_str(" END)");
        Ok(out)
    }
}

/// 将用户输入的列级表达式（如 =[单价] * [数量] 或 =ROUND([单价]*[数量], 2)）
/// 通过严格白名单递归下降 AST 解析器安全翻译为规范化 DuckDB SQL 表达式，彻底杜绝 SQL 注入。
pub fn translate_column_formula(raw: &str, columns: &[ColumnMeta]) -> GridResult<String> {
    let body = raw.trim().strip_prefix('=').unwrap_or(raw).trim();
    if body.is_empty() {
        return Err(GridError::InvalidArgument("表达式不能为空".into()));
    }
    let tokens = tokenize_formula(body)?;
    let mut parser = Parser {
        tokens: &tokens,
        pos: 0,
        columns,
        depth: 0,
    };
    let sql = parser.parse_expr()?;
    if parser.pos < tokens.len() {
        return Err(GridError::InvalidArgument(
            "列级表达式末尾存在多余或非法内容".into(),
        ));
    }
    Ok(sql)
}
