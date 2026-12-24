use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::diagnostics::{
    DiagnosticItem, render_diagnostics_report, split_path_line_col,
};
use crate::primitives::text::{combine_streams, finish_replace, parse_usize_prefix};
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

fn try_biome(request: &TransformRequest, lines: &[&str]) -> Option<TransformResponse> {
    let mut items: Vec<DiagnosticItem> = Vec::new();
    let mut declared_errors: Option<usize> = None;
    let mut declared_warnings: Option<usize> = None;

    let mut idx = 0usize;
    while idx < lines.len() {
        let t = lines[idx].trim();
        if let Some(rest) = t.strip_prefix("Found ") {
            if let Some((n, after)) = parse_usize_prefix(rest) {
                let w = after.trim_start();
                if w.starts_with("error") {
                    declared_errors = Some(n);
                } else if w.starts_with("warning") {
                    declared_warnings = Some(n);
                }
            }
            idx += 1;
            continue;
        }
        if t.contains(" ━━") {
            let before_rule = t.split(" ━━").next().unwrap_or("").trim();
            let mut parts = before_rule.split_whitespace();
            if let Some(loc_part) = parts.next() {
                if let Some((file, line_no, col_no)) = split_path_line_col(loc_part) {
                    let code = parts.next().map(|s| s.to_string());
                    let mut severity = "error".to_string();
                    let mut message = String::new();
                    let mut cursor = idx + 1;
                    while cursor < lines.len() && cursor <= idx + 6 {
                        let nt = lines[cursor].trim();
                        if let Some(msg) = nt.strip_prefix("× ").or_else(|| nt.strip_prefix("x ")) {
                            severity = "error".to_string();
                            message = msg.trim().to_string();
                            break;
                        }
                        if let Some(msg) = nt.strip_prefix("! ").or_else(|| nt.strip_prefix("⚠ ")) {
                            severity = "warning".to_string();
                            message = msg.trim().to_string();
                            break;
                        }
                        cursor += 1;
                    }
                    if !message.is_empty() {
                        items.push(DiagnosticItem {
                            file: file.to_string(),
                            line: Some(line_no),
                            col: col_no,
                            severity,
                            code,
                            message,
                        });
                    }
                }
            }
        }
        idx += 1;
    }

    if items.is_empty() {
        return None;
    }
    let errors = items.iter().filter(|d| d.severity == "error").count();
    let warnings = items.iter().filter(|d| d.severity == "warning").count();
    if let Some(exp) = declared_errors {
        if exp != errors {
            return Some(TransformResponse::keep(
                &request.filter,
                format!("biome-error-count-mismatch:declared={exp},parsed={errors}"),
            ));
        }
    }
    if let Some(exp) = declared_warnings {
        if exp != warnings {
            return Some(TransformResponse::keep(
                &request.filter,
                format!("biome-warning-count-mismatch:declared={exp},parsed={warnings}"),
            ));
        }
    }
    let header = format!("biome: {errors} errors, {warnings} warnings");
    let rendered = render_diagnostics_report(&header, &items);
    Some(finish_replace(
        request,
        rendered,
        String::new(),
        json!({ "tool": "biome", "diagnostics": items.len(), "errors": errors, "warnings": warnings }),
        vec![LossItem {
            kind: "biome-codeframes".to_string(),
            count: lines.len().saturating_sub(items.len()),
            selector_hint: "file:<path>".to_string(),
        }],
    ))
}

fn try_oxlint(request: &TransformRequest, lines: &[&str]) -> Option<TransformResponse> {
    let mut items: Vec<DiagnosticItem> = Vec::new();
    let mut declared_warnings: Option<usize> = None;
    let mut declared_errors: Option<usize> = None;

    let mut idx = 0usize;
    while idx < lines.len() {
        let t = lines[idx].trim();
        if let Some(rest) = t.strip_prefix("Found ") {
            if rest.contains("warning") && rest.contains("error") {
                if let Some((w, after_w)) = parse_usize_prefix(rest) {
                    if let Some(and_pos) = after_w.find("and ") {
                        if let Some((e, _)) = parse_usize_prefix(&after_w[and_pos + 4..]) {
                            declared_warnings = Some(w);
                            declared_errors = Some(e);
                        }
                    }
                }
            }
            idx += 1;
            continue;
        }
        let sev_and_rest = if let Some(r) = t.strip_prefix("× ") {
            Some(("error", r))
        } else if let Some(r) = t.strip_prefix("! ") {
            Some(("warning", r))
        } else {
            None
        };
        if let Some((severity, rest)) = sev_and_rest {
            if let Some((rule, msg)) = rest.split_once(": ") {
                let mut loc_found = None;
                let mut cursor = idx + 1;
                while cursor < lines.len() && cursor <= idx + 4 {
                    let nt = lines[cursor].trim();
                    if let Some(start) = nt.find("[") {
                        if let Some(end) = nt.rfind(']') {
                            if start < end {
                                if let Some(parsed) = split_path_line_col(&nt[start + 1..end]) {
                                    loc_found = Some(parsed);
                                    break;
                                }
                            }
                        }
                    }
                    cursor += 1;
                }
                if let Some((file, line_no, col_no)) = loc_found {
                    items.push(DiagnosticItem {
                        file: file.to_string(),
                        line: Some(line_no),
                        col: col_no,
                        severity: severity.to_string(),
                        code: Some(rule.trim().to_string()),
                        message: msg.trim().to_string(),
                    });
                }
            }
        }
        idx += 1;
    }

    if items.is_empty() {
        return None;
    }
    let errors = items.iter().filter(|d| d.severity == "error").count();
    let warnings = items.iter().filter(|d| d.severity == "warning").count();
    if let Some(exp) = declared_errors {
        if exp != errors {
            return Some(TransformResponse::keep(
                &request.filter,
                format!("oxlint-error-count-mismatch:declared={exp},parsed={errors}"),
            ));
        }
    }
    if let Some(exp) = declared_warnings {
        if exp != warnings {
            return Some(TransformResponse::keep(
                &request.filter,
                format!("oxlint-warning-count-mismatch:declared={exp},parsed={warnings}"),
            ));
        }
    }
    let header = format!("oxlint: {errors} errors, {warnings} warnings");
    let rendered = render_diagnostics_report(&header, &items);
    Some(finish_replace(
        request,
        rendered,
        String::new(),
        json!({ "tool": "oxlint", "diagnostics": items.len(), "errors": errors, "warnings": warnings }),
        vec![LossItem {
            kind: "oxlint-codeframes".to_string(),
            count: lines.len().saturating_sub(items.len()),
            selector_hint: "file:<path>".to_string(),
        }],
    ))
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    let Some(combined) = combine_streams(request) else {
        return TransformResponse::keep(&request.filter, "empty-output");
    };
    let clean = clean_terminal_text(&combined);
    let lines: Vec<&str> = clean.lines().collect();

    if let Some(res) = try_biome(request, &lines) {
        return res;
    }
    if let Some(res) = try_oxlint(request, &lines) {
        return res;
    }
    TransformResponse::keep(&request.filter, "no-js-lint-diagnostics")
}

#[cfg(test)]
mod tests {
    use super::apply;
    use crate::protocol::{Decision, PROTOCOL_VERSION, TransformRequest};

    fn req(stdout: &str) -> TransformRequest {
        TransformRequest {
            protocol: PROTOCOL_VERSION,
            filter: "js-lint-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: stdout.to_string(),
            stderr: String::new(),
            exit_code: Some(1),
        }
    }

    #[test]
    fn compacts_biome_diagnostics() {
        let raw = "\
src/utils/format.ts:14:7 lint/correctness/noUnusedVariables ━━━━━━━━━━━━━━━━━━━\n\n\
  × This variable foo is unused.\n\n\
    13 │ export function run() {\n\
  > 14 │   const foo = 1;\n\
       │         ^^^\n\
    15 │ }\n\n\
src/utils/format.ts:22:3 lint/suspicious/noDebugger ━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n\
  ! This is an unexpected use of the debugger statement.\n\n\
    21 │ export function dbg() {\n\
  > 22 │   debugger;\n\
       │   ^^^^^^^^^\n\
    23 │ }\n\n\
Found 1 error.\n\
Found 1 warning.\n";
        let res = apply(&req(raw));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("biome: 1 errors, 1 warnings"));
        assert!(out.contains("14:7 error lint/correctness/noUnusedVariables:"));
        assert!(out.contains("22:3 warning lint/suspicious/noDebugger:"));
    }

    #[test]
    fn compacts_oxlint_diagnostics() {
        let raw = "\
  ! eslint(no-unused-vars): Variable 'unused' is declared but never used.\n\
   ╭─[src/app.ts:8:7]\n\
 7 │ export function main() {\n\
 8 │   const unused = 123\n\
   ·         ──────\n\
   ╰────\n\
  help: Remove unused variable.\n\n\
  × eslint(no-const-assign): Cannot reassign to constant 'limit'.\n\
   ╭─[src/app.ts:12:3]\n\
12 │   limit = 10\n\
   ·   ─────\n\
   ╰────\n\n\
Found 1 warning and 1 error.\n";
        let res = apply(&req(raw));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("oxlint: 1 errors, 1 warnings"));
        assert!(out.contains("8:7 warning eslint(no-unused-vars):"));
        assert!(out.contains("12:3 error eslint(no-const-assign):"));
    }
}
