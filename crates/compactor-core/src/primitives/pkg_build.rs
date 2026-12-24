pub fn is_important_diag_line(trimmed: &str) -> bool {
    let lower = trimmed.to_ascii_lowercase();
    lower.contains("error")
        || lower.contains("err!")
        || lower.contains("failed")
        || lower.contains("fatal")
        || lower.contains("warn")
        || lower.contains("deprecated")
        || lower.contains("vulnerabilit")
        || lower.contains("critical")
        || lower.contains("high ")
        || lower.contains("moderate ")
        || lower.contains("conflict")
        || lower.contains("peer dep")
}

pub fn is_box_or_rule(trimmed: &str) -> bool {
    if trimmed.is_empty() {
        return true;
    }
    trimmed
        .chars()
        .all(|ch| matches!(ch, '-' | '=' | '─' | '━' | '┌' | '┬' | '┐' | '├' | '┼' | '┤' | '└' | '┴' | '┘' | '+' | '|' | '│' | ' '))
}
