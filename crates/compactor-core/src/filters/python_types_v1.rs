use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::diagnostics::{
    DiagnosticItem, parse_colon_severity_diag, render_diagnostics_report,
};
use crate::primitives::text::{combine_streams, finish_replace, parse_usize_prefix};
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

fn parse_mypy_found(line: &str) -> Option<usize> {
    let rest = line.trim().strip_prefix("Found ")?;
    let (n, after) = parse_usize_prefix(rest)?;
    if after.trim_start().starts_with("error") {
        Some(n)
    } else {
        None
    }
}

fn parse_pyright_summary(line: &str) -> Option<(usize, usize)> {
    // 4 errors, 1 warning, 0 informations
    let trimmed = line.trim();
    let (errs, after_err) = parse_usize_prefix(trimmed)?;
    let after_err = after_err.trim_start();
    let after_word = after_err
        .strip_prefix("errors,")
        .or_else(|| after_err.strip_prefix("error,"))?;
    let (warns, after_warn) = parse_usize_prefix(after_word)?;
    let after_warn = after_warn.trim_start();
    if after_warn.starts_with("warning") {
        Some((errs, warns))
    } else {
        None
    }
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    let Some(combined) = combine_streams(request) else {
        return TransformResponse::keep(&request.filter, "empty-output");
    };
    let clean = clean_terminal_text(&combined);
    let lines: Vec<&str> = clean.lines().collect();

    let mut items: Vec<DiagnosticItem> = Vec::new();
    let mut declared_errors: Option<usize> = None;
    let mut declared_warnings: Option<usize> = None;
    let mut tool_label = "python-types";

    for &line in &lines {
        if let Some(n) = parse_mypy_found(line) {
            declared_errors = Some(n);
            tool_label = "mypy";
            continue;
        }
        if let Some((e, w)) = parse_pyright_summary(line) {
            declared_errors = Some(e);
            declared_warnings = Some(w);
            tool_label = "pyright";
            continue;
        }
        if let Some(diag) = parse_colon_severity_diag(line) {
            if diag.severity != "note" {
                items.push(diag);
            }
        }
    }

    if items.is_empty() {
        return TransformResponse::keep(&request.filter, "no-python-type-diagnostics");
    }

    let errors = items.iter().filter(|d| d.severity == "error").count();
    let warnings = items.iter().filter(|d| d.severity == "warning").count();

    if let Some(exp_err) = declared_errors {
        if exp_err != errors {
            return TransformResponse::keep(
                &request.filter,
                format!("python-types-error-count-mismatch:declared={exp_err},parsed={errors}"),
            );
        }
    }
    if let Some(exp_warn) = declared_warnings {
        if exp_warn != warnings {
            return TransformResponse::keep(
                &request.filter,
                format!("python-types-warning-count-mismatch:declared={exp_warn},parsed={warnings}"),
            );
        }
    }

    let header = if warnings > 0 {
        format!("{tool_label}: {errors} errors, {warnings} warnings")
    } else {
        format!("{tool_label}: {errors} errors")
    };
    let rendered = render_diagnostics_report(&header, &items);
    let omitted = lines.len().saturating_sub(items.len());

    finish_replace(
        request,
        rendered,
        String::new(),
        json!({
            "tool": tool_label,
            "diagnostics": items.len(),
            "errors": errors,
            "warnings": warnings,
        }),
        vec![LossItem {
            kind: "typecheck-notes-and-codeframes".to_string(),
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
            filter: "python-types-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: stdout.to_string(),
            stderr: String::new(),
            exit_code: Some(1),
        }
    }

    #[test]
    fn compacts_mypy_with_notes_and_pretty_snippets() {
        let mut raw = String::new();
        for i in 1..=6 {
            raw.push_str(&format!(
                "src/service/auth.py:{}:12: error: Incompatible types in assignment (expression has type \"str\", variable has type \"int\")  [assignment]\n\
                 src/service/auth.py:{}:12: note: See https://mypy.readthedocs.io/en/stable/error_code_list.html\n\
                     value_{i}: int = \"bad_{i}\"\n\
                                  ^~~~~~~~~\n",
                i * 5,
                i * 5
            ));
        }
        raw.push_str("Found 6 errors in 1 file (checked 42 source files)\n");
        let res = apply(&req(&raw));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("mypy: 6 errors"));
        assert!(out.contains("5:12 error assignment:"));
        assert!(out.contains("30:12 error assignment:"));
    }

    #[test]
    fn compacts_pyright_diagnostics_with_exact_counts() {
        let raw = "\
Loading configuration file at D:\\repo\\pyrightconfig.json\n\
Assuming Python version 3.12\n\
  D:\\repo\\src\\api.py:12:9 - error: Argument of type \"str\" cannot be assigned to parameter \"count\" of type \"int\" (reportArgumentType)\n\
  D:\\repo\\src\\api.py:24:5 - error: \"None\" is not iterable (reportOptionalIterable)\n\
  D:\\repo\\src\\api.py:30:1 - warning: Import \"os\" is not accessed (reportUnusedImport)\n\
2 errors, 1 warning, 0 informations\n";
        let res = apply(&req(raw));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("pyright: 2 errors, 1 warnings"));
        assert!(out.contains("12:9 error:"));
        assert!(out.contains("30:1 warning:"));
    }
}
