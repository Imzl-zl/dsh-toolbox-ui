#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ColumnTable {
    pub preamble: Vec<String>,
    pub headers: Vec<String>,
    pub rows: Vec<Vec<String>>,
}

pub fn split_multi_space_cells(line: &str) -> Vec<(usize, String)> {
    if line.contains('\t') {
        let mut out = Vec::new();
        let mut char_offset = 0usize;
        for part in line.split('\t') {
            let trimmed = part.trim();
            if !trimmed.is_empty() {
                out.push((char_offset, trimmed.to_string()));
            }
            char_offset += part.chars().count() + 1;
        }
        return out;
    }
    let bytes = line.as_bytes();
    let mut out = Vec::new();
    let mut idx = 0usize;
    let mut char_col = 0usize;
    while idx < bytes.len() && bytes[idx] == b' ' {
        idx += 1;
        char_col += 1;
    }
    while idx < bytes.len() {
        let start = idx;
        let start_col = char_col;
        let mut end = idx;
        while end < bytes.len() {
            if bytes[end] == b' ' {
                let mut sp = end;
                while sp < bytes.len() && bytes[sp] == b' ' {
                    sp += 1;
                }
                if sp - end >= 2 || sp == bytes.len() {
                    break;
                }
                end = sp;
                continue;
            }
            let ch = line[end..].chars().next().unwrap();
            end += ch.len_utf8();
        }
        let cell = line[start..end].trim();
        if !cell.is_empty() {
            out.push((start_col, cell.to_string()));
        }
        char_col += line[start..end].chars().count();
        idx = end;
        while idx < bytes.len() && bytes[idx] == b' ' {
            idx += 1;
            char_col += 1;
        }
    }
    out
}

fn is_separator_line(trimmed: &str) -> bool {
    !trimmed.is_empty()
        && trimmed
            .chars()
            .all(|ch| matches!(ch, '-' | '=' | '─' | '━' | '┌' | '┬' | '┐' | '├' | '┼' | '┤' | '└' | '┴' | '┘' | '+' | '|' | ' '))
}

pub fn parse_column_table(lines: &[&str], expected_first_headers: &[&str]) -> Option<ColumnTable> {
    let mut header_idx: Option<usize> = None;
    let mut header_spans: Vec<(usize, String)> = Vec::new();
    let mut preamble: Vec<String> = Vec::new();

    for (idx, &raw) in lines.iter().enumerate() {
        let trimmed = raw.trim();
        if trimmed.is_empty() || is_separator_line(trimmed) {
            continue;
        }
        let cells = split_multi_space_cells(raw);
        if cells.len() >= 2 {
            let first_upper = cells[0].1.to_ascii_uppercase();
            if expected_first_headers
                .iter()
                .any(|expected| first_upper == *expected || first_upper.starts_with(expected))
            {
                header_idx = Some(idx);
                header_spans = cells;
                break;
            }
        }
        preamble.push(trimmed.to_string());
    }

    let start_idx = header_idx?;
    let col_count = header_spans.len();
    let header_is_tab = lines[start_idx].contains('\t');
    let mut rows: Vec<Vec<String>> = Vec::new();

    for &raw in &lines[start_idx + 1..] {
        let trimmed = raw.trim();
        if trimmed.is_empty() || is_separator_line(trimmed) {
            continue;
        }
        if header_is_tab && raw.contains('\t') {
            let mut row: Vec<String> = raw.split('\t').map(|s| s.trim().to_string()).collect();
            while row.len() < col_count {
                row.push(String::new());
            }
            if row.len() > col_count {
                let tail = row[col_count - 1..].join(" ");
                row.truncate(col_count - 1);
                row.push(tail.trim().to_string());
            }
            rows.push(row);
            continue;
        }

        let split_cells = split_multi_space_cells(raw);
        if split_cells.len() == col_count {
            rows.push(split_cells.into_iter().map(|(_, text)| text).collect());
            continue;
        }

        let mut row = vec![String::new(); col_count];
        if split_cells.is_empty() {
            continue;
        }
        for (cell_start, cell_text) in split_cells {
            let mut best_col = 0usize;
            for (col_idx, (h_start, _)) in header_spans.iter().enumerate() {
                if cell_start + 2 >= *h_start {
                    best_col = col_idx;
                } else {
                    break;
                }
            }
            if row[best_col].is_empty() {
                row[best_col] = cell_text;
            } else {
                row[best_col].push(' ');
                row[best_col].push_str(&cell_text);
            }
        }
        rows.push(row);
    }

    if rows.is_empty() {
        return None;
    }
    Some(ColumnTable {
        preamble,
        headers: header_spans.into_iter().map(|(_, text)| text).collect(),
        rows,
    })
}

pub fn render_compact_table(prefix: &str, table: &ColumnTable) -> String {
    let mut out = String::new();
    for line in &table.preamble {
        out.push_str(line);
        out.push('\n');
    }
    out.push_str(&format!("{prefix} ({} rows): {}\n", table.rows.len(), table.headers.join(" | ")));
    for row in &table.rows {
        let mut trimmed_end = row.len();
        while trimmed_end > 1 && row[trimmed_end - 1].is_empty() {
            trimmed_end -= 1;
        }
        let joined = row[..trimmed_end]
            .iter()
            .map(|cell| if cell.is_empty() { "-" } else { cell.as_str() })
            .collect::<Vec<_>>()
            .join(" | ");
        out.push_str(&joined);
        out.push('\n');
    }
    out
}
