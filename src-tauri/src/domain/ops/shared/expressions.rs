use crate::domain::core::types::quote_str;

pub fn trim(expr: &str) -> String {
    format!("trim({expr}, {})", quote_str(" \t\r\n\u{3000}\u{00a0}"))
}

pub fn strip_controls(expr: &str) -> String {
    let spaced = format!(r"regexp_replace({expr}, '[\r\n\t]', ' ', 'g')");
    let clean = format!(
        r"regexp_replace({spaced}, '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\x{{200B}}\x{{FEFF}}]', '', 'g')"
    );
    trim(&format!(
        r"regexp_replace({clean}, '[\s\p{{Z}}]+', ' ', 'g')"
    ))
}
