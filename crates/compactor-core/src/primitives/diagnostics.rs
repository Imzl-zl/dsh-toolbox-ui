#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiagnosticItem {
    pub file: String,
    pub line: Option<usize>,
    pub col: Option<usize>,
    pub severity: String,
    pub code: Option<String>,
    pub message: String,
}

pub fn split_path_line_col(prefix: &str) -> Option<(&str, usize, Option<usize>)> {
    let trimmed = prefix.trim();
    if trimmed.is_empty() {
        return None;
    }
    let drive_skip = if trimmed.len() >= 3
        && trimmed.as_bytes()[0].is_ascii_alphabetic()
        && trimmed.as_bytes()[1] == b':'
        && (trimmed.as_bytes()[2] == b'\\' || trimmed.as_bytes()[2] == b'/')
    {
        2
    } else {
        0
    };
    let last_colon = trimmed[drive_skip..].rfind(':')? + drive_skip;
    let last_num = trimmed[last_colon + 1..].trim().parse::<usize>().ok()?;
    let before_last = &trimmed[..last_colon];
    if let Some(rel_prev) = before_last[drive_skip..].rfind(':') {
        let prev_colon = rel_prev + drive_skip;
        if let Ok(line_no) = before_last[prev_colon + 1..].trim().parse::<usize>() {
            let file = before_last[..prev_colon].trim();
            if !file.is_empty() {
                return Some((file, line_no, Some(last_num)));
            }
        }
    }
    let file = before_last.trim();
    if file.is_empty() {
        return None;
    }
    Some((file, last_num, None))
}

pub fn extract_trailing_code(message: &str, open: char, close: char) -> (String, Option<String>) {
    let trimmed = message.trim();
    if !trimmed.ends_with(close) {
        return (trimmed.to_string(), None);
    }
    let Some(start) = trimmed.rfind(open) else {
        return (trimmed.to_string(), None);
    };
    let candidate = trimmed[start + open.len_utf8()..trimmed.len() - close.len_utf8()].trim();
    if candidate.is_empty()
        || candidate.len() > 64
        || candidate.contains(' ')
        || candidate.contains('\t')
    {
        return (trimmed.to_string(), None);
    }
    let head = trimmed[..start].trim_end();
    if head.is_empty() {
        return (trimmed.to_string(), None);
    }
    (head.to_string(), Some(candidate.to_string()))
}

pub fn parse_colon_severity_diag(line: &str) -> Option<DiagnosticItem> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    let drive_skip = if trimmed.len() >= 3
        && trimmed.as_bytes()[0].is_ascii_alphabetic()
        && trimmed.as_bytes()[1] == b':'
        && (trimmed.as_bytes()[2] == b'\\' || trimmed.as_bytes()[2] == b'/')
    {
        2
    } else {
        0
    };
    for marker in [
        ": fatal error:",
        ": error:",
        ": warning:",
        ": note:",
        ": info:",
        ": error ",
        ": warning ",
        " - error:",
        " - warning:",
        " - information:",
    ] {
        let Some(rel_pos) = trimmed[drive_skip..].find(marker) else {
            continue;
        };
        let pos = drive_skip + rel_pos;
        let left = &trimmed[..pos];
        let (file, line_no, col_no) = split_path_line_col(left)?;
        if file.contains("  ") {
            continue;
        }
        let after_marker = &trimmed[pos + marker.len()..];
        let severity = if marker.contains("error") {
            "error"
        } else if marker.contains("warning") {
            "warning"
        } else if marker.contains("note") {
            "note"
        } else {
            "info"
        };
        let (code, raw_msg) = if marker.ends_with(' ') {
            if let Some((c, rest)) = after_marker.split_once(':') {
                let code_clean = c.trim();
                if !code_clean.is_empty() && !code_clean.contains(' ') {
                    (Some(code_clean.to_string()), rest.trim())
                } else {
                    (None, after_marker.trim())
                }
            } else {
                (None, after_marker.trim())
            }
        } else {
            (None, after_marker.trim())
        };
        if raw_msg.is_empty() {
            return None;
        }
        let (msg, trailing_code) = if code.is_none() {
            extract_trailing_code(raw_msg, '[', ']')
        } else {
            (raw_msg.to_string(), code)
        };
        return Some(DiagnosticItem {
            file: file.to_string(),
            line: Some(line_no),
            col: col_no,
            severity: severity.to_string(),
            code: trailing_code,
            message: msg,
        });
    }
    None
}

pub fn parse_msbuild_diag(line: &str) -> Option<DiagnosticItem> {
    // Format: path\File.cs(14,9): error CS1002: ; expected [path\App.csproj]
    let trimmed = line.trim();
    let (left, right) = trimmed.split_once("): ")?;
    let (file, coords) = left.rsplit_once('(')?;
    let file_clean = file.trim();
    if file_clean.is_empty() {
        return None;
    }
    let mut parts = coords.split(',');
    let line_no = parts.next()?.trim().parse::<usize>().ok()?;
    let col_no = parts.next().and_then(|s| s.trim().parse::<usize>().ok());
    let (sev_and_code, msg_raw) = right.split_once(": ")?;
    let mut sc = sev_and_code.split_whitespace();
    let sev = sc.next()?.to_ascii_lowercase();
    if sev != "error" && sev != "warning" {
        return None;
    }
    let code = sc.next().map(|s| s.to_string());
    let msg = if let Some(idx) = msg_raw.rfind(" [") {
        if msg_raw.ends_with(']') {
            msg_raw[..idx].trim()
        } else {
            msg_raw.trim()
        }
    } else {
        msg_raw.trim()
    };
    if msg.is_empty() {
        return None;
    }
    Some(DiagnosticItem {
        file: file_clean.to_string(),
        line: Some(line_no),
        col: col_no,
        severity: sev,
        code,
        message: msg.to_string(),
    })
}

pub fn render_diagnostics_report(header: &str, items: &[DiagnosticItem]) -> String {
    let mut out = String::new();
    out.push_str(header);
    out.push('\n');
    let mut idx = 0usize;
    while idx < items.len() {
        let file = &items[idx].file;
        let mut run_end = idx + 1;
        while run_end < items.len() && &items[run_end].file == file {
            run_end += 1;
        }
        let run_len = run_end - idx;
        if run_len >= 2 && file.len() >= 12 {
            out.push_str(file);
            out.push('\n');
            for item in &items[idx..run_end] {
                out.push_str("  ");
                match (item.line, item.col) {
                    (Some(line), Some(col)) => out.push_str(&format!("{line}:{col}")),
                    (Some(line), None) => out.push_str(&format!("{line}")),
                    _ => out.push('-'),
                }
                out.push(' ');
                out.push_str(&item.severity);
                if let Some(code) = &item.code {
                    if !code.is_empty() {
                        out.push(' ');
                        out.push_str(code);
                    }
                }
                if !item.message.is_empty() {
                    out.push_str(": ");
                    out.push_str(&item.message);
                }
                out.push('\n');
            }
        } else {
            for item in &items[idx..run_end] {
                match (item.line, item.col) {
                    (Some(line), Some(col)) => out.push_str(&format!("{}:{}:{}", item.file, line, col)),
                    (Some(line), None) => out.push_str(&format!("{}:{}", item.file, line)),
                    _ => out.push_str(&item.file),
                }
                out.push(' ');
                out.push_str(&item.severity);
                if let Some(code) = &item.code {
                    if !code.is_empty() {
                        out.push(' ');
                        out.push_str(code);
                    }
                }
                if !item.message.is_empty() {
                    out.push_str(": ");
                    out.push_str(&item.message);
                }
                out.push('\n');
            }
        }
        idx = run_end;
    }
    out
}
