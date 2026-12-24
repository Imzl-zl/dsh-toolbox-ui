use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::diagnostics::{DiagnosticItem, render_diagnostics_report};
use crate::primitives::text::{finish_replace, parse_usize_prefix};
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

fn parse_rustc_header(line: &str) -> Option<(String, Option<String>, String)> {
    if line.starts_with(' ') || line.starts_with('\t') {
        return None;
    }
    if let Some(rest) = line.strip_prefix("error[") {
        let (code, after) = rest.split_once("]: ")?;
        return Some(("error".to_string(), Some(code.to_string()), after.trim().to_string()));
    }
    if let Some(rest) = line.strip_prefix("error: ") {
        let msg = rest.trim();
        if msg.starts_with("could not compile ") || msg.starts_with("aborting due to ") {
            return None;
        }
        return Some(("error".to_string(), None, msg.to_string()));
    }
    if let Some(rest) = line.strip_prefix("warning: ") {
        let msg = rest.trim();
        if msg.contains(" generated ") && msg.contains(" warning") {
            return None;
        }
        return Some(("warning".to_string(), None, msg.to_string()));
    }
    if let Some(rest) = line.strip_prefix("warning[") {
        let (code, after) = rest.split_once("]: ")?;
        return Some(("warning".to_string(), Some(code.to_string()), after.trim().to_string()));
    }
    None
}

fn parse_arrow_loc(line: &str) -> Option<(String, usize, usize)> {
    let loc = line.trim().strip_prefix("--> ")?;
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

fn parse_due_to_errors(line: &str) -> Option<usize> {
    let idx = line.find("due to ")?;
    let after = &line[idx + "due to ".len()..];
    let (n, rest) = parse_usize_prefix(after)?;
    let r = rest.trim_start();
    if r.starts_with("previous error") || r.starts_with("error") {
        Some(n)
    } else {
        None
    }
}

fn is_cargo_activity_line(trimmed: &str) -> bool {
    for prefix in [
        "Compiling ",
        "Checking ",
        "Downloading ",
        "Downloaded ",
        "Updating ",
        "Locking ",
        "Fresh ",
        "Finished ",
        "Blocking waiting for file lock",
    ] {
        if trimmed.starts_with(prefix) {
            return true;
        }
    }
    false
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    if request.stderr.trim().is_empty() {
        return TransformResponse::keep(&request.filter, "empty-stderr");
    }
    let clean = clean_terminal_text(&request.stderr);
    let lines: Vec<&str> = clean.lines().collect();

    let mut has_cargo_signal = false;
    let mut items: Vec<DiagnosticItem> = Vec::new();
    let mut declared_errors: Option<usize> = None;
    let mut finished_line: Option<String> = None;
    let mut compile_summary_line: Option<String> = None;

    let mut idx = 0usize;
    while idx < lines.len() {
        let line = lines[idx];
        let trimmed = line.trim();
        if is_cargo_activity_line(trimmed) {
            has_cargo_signal = true;
            if trimmed.starts_with("Finished ") {
                finished_line = Some(trimmed.to_string());
            }
            idx += 1;
            continue;
        }
        if let Some(n) = parse_due_to_errors(trimmed) {
            has_cargo_signal = true;
            declared_errors = Some(n);
            compile_summary_line = Some(trimmed.to_string());
            idx += 1;
            continue;
        }
        if let Some((severity, code, message)) = parse_rustc_header(line) {
            has_cargo_signal = true;
            let mut file = "<cargo>".to_string();
            let mut line_no = None;
            let mut col = None;
            if let Some(&next) = lines.get(idx + 1) {
                if let Some((f, l, c)) = parse_arrow_loc(next) {
                    file = f;
                    line_no = Some(l);
                    col = Some(c);
                    idx += 1;
                }
            }
            items.push(DiagnosticItem {
                file,
                line: line_no,
                col,
                severity,
                code,
                message,
            });
        }
        idx += 1;
    }

    if !has_cargo_signal {
        return TransformResponse::keep(&request.filter, "missing-cargo-check-signal");
    }

    let error_count = items.iter().filter(|d| d.severity == "error").count();
    let warning_count = items.iter().filter(|d| d.severity == "warning").count();

    if let Some(expected) = declared_errors {
        if expected != error_count {
            return TransformResponse::keep(
                &request.filter,
                format!("cargo-error-count-mismatch:declared={expected},parsed={error_count}"),
            );
        }
    }

    let mut out = String::new();
    if items.is_empty() {
        if let Some(fin) = &finished_line {
            out.push_str(&format!("cargo: {fin}\n"));
        } else {
            return TransformResponse::keep(&request.filter, "no-diagnostics-or-finished");
        }
    } else {
        let header = format!(
            "cargo: {} errors, {} warnings",
            error_count, warning_count
        );
        out.push_str(&render_diagnostics_report(&header, &items));
        if let Some(summary) = &compile_summary_line {
            out.push_str(summary);
            out.push('\n');
        } else if let Some(fin) = &finished_line {
            out.push_str(fin);
            out.push('\n');
        }
    }

    let omitted = lines.len().saturating_sub(items.len());
    finish_replace(
        request,
        request.stdout.clone(),
        out,
        json!({
            "errors": error_count,
            "warnings": warning_count,
            "diagnostics": items.len(),
        }),
        vec![LossItem {
            kind: "cargo-progress-and-codeframes".to_string(),
            count: omitted,
            selector_hint: "file:<path>".to_string(),
        }],
    )
}

#[cfg(test)]
mod tests {
    use super::apply;
    use crate::protocol::{Decision, PROTOCOL_VERSION, TransformRequest};

    fn req(stderr: &str, exit_code: i32) -> TransformRequest {
        TransformRequest {
            protocol: PROTOCOL_VERSION,
            filter: "cargo-check-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: String::new(),
            stderr: stderr.to_string(),
            exit_code: Some(exit_code),
        }
    }

    #[test]
    fn compacts_real_cargo_check_errors_and_codeframes() {
        let stderr = "\
    Checking sample v0.1.0 (/tmp/sample)\n\
error[E0308]: mismatched types\n\
 --> src\\lib.rs:4:20\n\
  |\n\
4 |     let y: usize = \"hello\";\n\
  |            -----   ^^^^^^^ expected `usize`, found `&str`\n\
  |            |\n\
  |            expected due to this\n\n\
error[E0308]: mismatched types\n\
 --> src\\lib.rs:5:5\n\
  |\n\
2 | pub fn broken(x: i32) -> String {\n\
  |                          ------ expected `String` because of return type\n\
5 |     x + 1\n\
  |     ^^^^^ expected `String`, found `i32`\n\
  |\n\
help: try using a conversion method\n\
  |\n\
5 |     (x + 1).to_string()\n\
  |     +     +++++++++++++\n\n\
For more information about this error, try `rustc --explain E0308`.\n\
error: could not compile `sample` (lib) due to 2 previous errors\n";
        let res = apply(&req(stderr, 101));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stderr;
        assert!(out.contains("cargo: 2 errors, 0 warnings"));
        assert!(out.contains("src\\lib.rs:4:20 error E0308: mismatched types"));
        assert!(out.contains("src\\lib.rs:5:5 error E0308: mismatched types"));
        assert!(out.len() < stderr.len());
    }

    #[test]
    fn compacts_clean_cargo_build_progress_lines() {
        let mut stderr = String::new();
        for i in 0..20 {
            stderr.push_str(&format!("   Compiling crate_{i} v0.1.0\n"));
        }
        stderr.push_str("    Finished `dev` profile [unoptimized + debuginfo] target(s) in 3.21s\n");
        let res = apply(&req(&stderr, 0));
        assert_eq!(res.decision, Decision::Replace);
        assert_eq!(
            res.streams.unwrap().stderr,
            "cargo: Finished `dev` profile [unoptimized + debuginfo] target(s) in 3.21s\n"
        );
    }
}
