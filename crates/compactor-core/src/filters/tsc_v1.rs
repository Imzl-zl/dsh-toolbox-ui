use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::diagnostics::{DiagnosticItem, render_diagnostics_report};
use crate::primitives::text::{finish_replace, parse_usize_prefix};
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

fn parse_pretty_diag(line: &str) -> Option<DiagnosticItem> {
    // Format: path/to/file.ts:3:9 - error TS2322: Message...
    let (left, right) = line.split_once(" - ")?;
    let (sev_code, msg) = right.split_once(": ")?;
    let mut sc_parts = sev_code.split_whitespace();
    let severity = sc_parts.next()?;
    if severity != "error" && severity != "warning" {
        return None;
    }
    let code = sc_parts.next()?;
    if !code.starts_with("TS") || !code[2..].bytes().all(|b| b.is_ascii_digit()) || code.len() < 3 {
        return None;
    }
    let last_colon = left.rfind(':')?;
    let col = left[last_colon + 1..].parse::<usize>().ok()?;
    let before_col = &left[..last_colon];
    let prev_colon = before_col.rfind(':')?;
    let line_no = before_col[prev_colon + 1..].parse::<usize>().ok()?;
    let file = before_col[..prev_colon].trim();
    if file.is_empty() {
        return None;
    }
    Some(DiagnosticItem {
        file: file.to_string(),
        line: Some(line_no),
        col: Some(col),
        severity: severity.to_string(),
        code: Some(code.to_string()),
        message: msg.trim().to_string(),
    })
}

fn parse_plain_diag(line: &str) -> Option<DiagnosticItem> {
    // Format: path/to/file.ts(3,9): error TS2322: Message...
    let (left, right) = line.split_once("): ")?;
    let (file, coords) = left.rsplit_once('(')?;
    let (line_s, col_s) = coords.split_once(',')?;
    let line_no = line_s.parse::<usize>().ok()?;
    let col = col_s.parse::<usize>().ok()?;
    let (sev_code, msg) = right.split_once(": ")?;
    let mut sc_parts = sev_code.split_whitespace();
    let severity = sc_parts.next()?;
    if severity != "error" && severity != "warning" {
        return None;
    }
    let code = sc_parts.next()?;
    if !code.starts_with("TS") || !code[2..].bytes().all(|b| b.is_ascii_digit()) || code.len() < 3 {
        return None;
    }
    let file_trimmed = file.trim();
    if file_trimmed.is_empty() {
        return None;
    }
    Some(DiagnosticItem {
        file: file_trimmed.to_string(),
        line: Some(line_no),
        col: Some(col),
        severity: severity.to_string(),
        code: Some(code.to_string()),
        message: msg.trim().to_string(),
    })
}

fn parse_found_errors(line: &str) -> Option<usize> {
    let rest = line.trim().strip_prefix("Found ")?;
    let (count, after) = parse_usize_prefix(rest)?;
    let after = after.trim_start();
    if after.starts_with("error") {
        Some(count)
    } else {
        None
    }
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    if request.stdout.trim().is_empty() {
        return TransformResponse::keep(&request.filter, "empty-stdout");
    }
    let clean = clean_terminal_text(&request.stdout);
    let lines: Vec<&str> = clean.lines().collect();

    let mut items: Vec<DiagnosticItem> = Vec::new();
    let mut declared_errors: Option<usize> = None;

    for &line in &lines {
        if let Some(item) = parse_pretty_diag(line).or_else(|| parse_plain_diag(line)) {
            items.push(item);
        } else if let Some(n) = parse_found_errors(line) {
            declared_errors = Some(n);
        }
    }

    if items.is_empty() {
        return TransformResponse::keep(&request.filter, "no-tsc-diagnostics");
    }

    let error_count = items.iter().filter(|d| d.severity == "error").count();
    if let Some(expected) = declared_errors {
        if expected != error_count {
            return TransformResponse::keep(
                &request.filter,
                format!("tsc-error-count-mismatch:declared={expected},parsed={error_count}"),
            );
        }
    }

    let header = format!("tsc: {} diagnostics ({} errors)", items.len(), error_count);
    let rendered = render_diagnostics_report(&header, &items);
    let omitted = lines.len().saturating_sub(items.len());

    finish_replace(
        request,
        rendered,
        request.stderr.clone(),
        json!({
            "diagnostics": items.len(),
            "errors": error_count,
        }),
        vec![LossItem {
            kind: "tsc-codeframes-and-ansi".to_string(),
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
            filter: "tsc-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: stdout.to_string(),
            stderr: String::new(),
            exit_code: Some(2),
        }
    }

    #[test]
    fn compacts_real_tsc_pretty_output_preserving_all_diagnostics() {
        let raw = "\
\x1b[96mbad.ts\x1b[0m:\x1b[93m3\x1b[0m:\x1b[93m9\x1b[0m - \x1b[91merror\x1b[0m\x1b[90m TS2322: \x1b[0mType 'string' is not assignable to type 'number'.\r\n\
\r\n\
\x1b[7m3\x1b[0m   const x: number = \"nope\";\r\n\
\x1b[7m \x1b[0m \x1b[91m        ~\x1b[0m\r\n\
\r\n\
\x1b[96mbad.ts\x1b[0m:\x1b[93m4\x1b[0m:\x1b[93m13\x1b[0m - \x1b[91merror\x1b[0m\x1b[90m TS2304: \x1b[0mCannot find name 'missingVar'.\r\n\
\r\n\
\x1b[7m4\x1b[0m   const y = missingVar + a;\r\n\
\x1b[7m \x1b[0m \x1b[91m            ~~~~~~~~~~\x1b[0m\r\n\
\r\n\
\x1b[96mbad.ts\x1b[0m:\x1b[93m5\x1b[0m:\x1b[93m3\x1b[0m - \x1b[91merror\x1b[0m\x1b[90m TS2322: \x1b[0mType 'number' is not assignable to type 'string'.\r\n\
\r\n\
\x1b[7m5\x1b[0m   return a + b;\r\n\
\x1b[7m \x1b[0m \x1b[91m  ~~~~~~\x1b[0m\r\n\
\r\n\
Found 3 errors in the same file, starting at: bad.ts\x1b[90m:3\x1b[0m\r\n";
        let res = apply(&req(raw));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("bad.ts:3:9 error TS2322: Type 'string' is not assignable to type 'number'."));
        assert!(out.contains("bad.ts:4:13 error TS2304: Cannot find name 'missingVar'."));
        assert!(out.contains("bad.ts:5:3 error TS2322: Type 'number' is not assignable to type 'string'."));
        assert!(out.len() < raw.len());
    }

    #[test]
    fn keeps_raw_on_declared_count_mismatch() {
        let raw = "bad.ts:3:9 - error TS2322: Type mismatch.\n\nFound 5 errors in 2 files.\n";
        let res = apply(&req(raw));
        assert_eq!(res.decision, Decision::Keep);
        assert!(res.diagnostics[0].starts_with("tsc-error-count-mismatch"));
    }
}
