use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::diagnostics::{DiagnosticItem, render_diagnostics_report};
use crate::primitives::text::{finish_replace, parse_usize_prefix};
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

fn is_ruff_code(token: &str) -> bool {
    if token.len() < 2 || token.len() > 10 {
        return false;
    }
    let bytes = token.as_bytes();
    if !bytes[0].is_ascii_uppercase() {
        return false;
    }
    let has_digit = bytes.iter().any(|b| b.is_ascii_digit());
    has_digit && bytes.iter().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}

fn parse_found_errors(line: &str) -> Option<usize> {
    let rest = line.trim().strip_prefix("Found ")?;
    let (count, after) = parse_usize_prefix(rest)?;
    if after.trim_start().starts_with("error") {
        Some(count)
    } else {
        None
    }
}

fn parse_arrow_location(line: &str) -> Option<(String, usize, usize)> {
    let trimmed = line.trim();
    let loc = trimmed.strip_prefix("--> ")?;
    let last_colon = loc.rfind(':')?;
    let col = loc[last_colon + 1..].parse::<usize>().ok()?;
    let before_col = &loc[..last_colon];
    let prev_colon = before_col.rfind(':')?;
    let line_no = before_col[prev_colon + 1..].parse::<usize>().ok()?;
    let file = before_col[..prev_colon].trim();
    if file.is_empty() {
        return None;
    }
    Some((file.to_string(), line_no, col))
}

fn parse_modern_header(line: &str) -> Option<(String, String)> {
    // Format: F401 [*] `os` imported but unused
    if line.starts_with(' ') || line.starts_with('\t') {
        return None;
    }
    let (code, rest) = line.split_once(' ')?;
    if !is_ruff_code(code) {
        return None;
    }
    let msg = rest.trim().strip_prefix("[*] ").unwrap_or_else(|| rest.trim());
    if msg.is_empty() {
        return None;
    }
    Some((code.to_string(), msg.to_string()))
}

fn parse_concise_line(line: &str) -> Option<DiagnosticItem> {
    // Format: bad.py:1:8: F401 [*] `os` imported but unused
    let (loc_part, msg_part) = line.split_once(": ")?;
    let last_colon = loc_part.rfind(':')?;
    let col = loc_part[last_colon + 1..].parse::<usize>().ok()?;
    let before_col = &loc_part[..last_colon];
    let prev_colon = before_col.rfind(':')?;
    let line_no = before_col[prev_colon + 1..].parse::<usize>().ok()?;
    let file = before_col[..prev_colon].trim();
    if file.is_empty() {
        return None;
    }
    let (code, rest) = msg_part.trim().split_once(' ')?;
    if !is_ruff_code(code) {
        return None;
    }
    let msg = rest.trim().strip_prefix("[*] ").unwrap_or_else(|| rest.trim());
    Some(DiagnosticItem {
        file: file.to_string(),
        line: Some(line_no),
        col: Some(col),
        severity: "error".to_string(),
        code: Some(code.to_string()),
        message: msg.to_string(),
    })
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    if request.stdout.trim().is_empty() {
        return TransformResponse::keep(&request.filter, "empty-stdout");
    }
    let clean = clean_terminal_text(&request.stdout);
    let lines: Vec<&str> = clean.lines().collect();

    let mut items: Vec<DiagnosticItem> = Vec::new();
    let mut declared_errors: Option<usize> = None;
    let mut idx = 0usize;

    while idx < lines.len() {
        let line = lines[idx];
        if let Some(n) = parse_found_errors(line) {
            declared_errors = Some(n);
            idx += 1;
            continue;
        }
        if let Some((code, msg)) = parse_modern_header(line) {
            if let Some(&next_line) = lines.get(idx + 1) {
                if let Some((file, line_no, col)) = parse_arrow_location(next_line) {
                    items.push(DiagnosticItem {
                        file,
                        line: Some(line_no),
                        col: Some(col),
                        severity: "error".to_string(),
                        code: Some(code),
                        message: msg,
                    });
                    idx += 2;
                    continue;
                }
            }
        }
        if let Some(item) = parse_concise_line(line) {
            items.push(item);
        }
        idx += 1;
    }

    let Some(expected) = declared_errors else {
        return TransformResponse::keep(&request.filter, "missing-ruff-summary");
    };
    if expected == 0 {
        return TransformResponse::keep(&request.filter, "zero-errors");
    }
    if items.len() != expected {
        return TransformResponse::keep(
            &request.filter,
            format!("ruff-count-mismatch:declared={expected},parsed={}", items.len()),
        );
    }

    let header = format!("ruff: {} errors", items.len());
    let rendered = render_diagnostics_report(&header, &items);
    let omitted = lines.len().saturating_sub(items.len());

    finish_replace(
        request,
        rendered,
        request.stderr.clone(),
        json!({
            "errors": items.len(),
        }),
        vec![LossItem {
            kind: "ruff-codeframes-and-hints".to_string(),
            count: omitted,
            selector_hint: "file:<path>".to_string(),
        }],
    )
}

#[cfg(test)]
mod tests {
    use super::apply;
    use crate::protocol::{Decision, PROTOCOL_VERSION, TransformRequest};

    fn req(stdout: &str) -> TransformRequest {
        TransformRequest {
            protocol: PROTOCOL_VERSION,
            filter: "ruff-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: stdout.to_string(),
            stderr: String::new(),
            exit_code: Some(1),
        }
    }

    #[test]
    fn compacts_real_modern_ruff_output_preserving_every_diagnostic() {
        let raw = "\
F401 [*] `os` imported but unused\n\
 --> bad.py:1:8\n\
  |\n\
1 | import os\n\
  |        ^^\n\
2 | import sys\n\
  |\n\
help: Remove unused import: `os`\n\n\
F821 Undefined name `undefined_var`\n\
 --> bad.py:7:12\n\
  |\n\
5 |     y = 1\n\
6 |     z = 2\n\
7 |     return undefined_var + x\n\
  |            ^^^^^^^^^^^^^\n\
  |\n\n\
Found 2 errors.\n\
[*] 1 fixable with the `--fix` option.\n";
        let res = apply(&req(raw));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("ruff: 2 errors"));
        assert!(out.contains("bad.py:1:8 error F401: `os` imported but unused"));
        assert!(out.contains("bad.py:7:12 error F821: Undefined name `undefined_var`"));
        assert!(out.len() < raw.len());
    }

    #[test]
    fn keeps_raw_when_ruff_count_mismatches() {
        let raw = "F401 `os` unused\n --> bad.py:1:8\nFound 4 errors.\n";
        let res = apply(&req(raw));
        assert_eq!(res.decision, Decision::Keep);
        assert!(res.diagnostics[0].starts_with("ruff-count-mismatch"));
    }
}
