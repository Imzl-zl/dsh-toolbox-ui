use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::diagnostics::{
    DiagnosticItem, extract_trailing_code, render_diagnostics_report, split_path_line_col,
};
use crate::primitives::text::{combine_streams, finish_replace};
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

fn parse_go_diag_line(line: &str) -> Option<DiagnosticItem> {
    let trimmed = line.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('#')
        || trimmed.starts_with("level=")
        || trimmed.starts_with('^')
        || line.starts_with('\t')
        || line.starts_with("  ")
    {
        return None;
    }
    let (left, msg_raw) = trimmed.split_once(": ")?;
    let (file, line_no, col_no) = split_path_line_col(left)?;
    if !file.ends_with(".go") {
        return None;
    }
    let (msg, code) = extract_trailing_code(msg_raw, '(', ')');
    Some(DiagnosticItem {
        file: file.to_string(),
        line: Some(line_no),
        col: col_no,
        severity: if code.is_some() { "issue" } else { "error" }.to_string(),
        code,
        message: msg,
    })
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    let Some(combined) = combine_streams(request) else {
        return TransformResponse::keep(&request.filter, "empty-output");
    };
    let clean = clean_terminal_text(&combined);
    let lines: Vec<&str> = clean.lines().collect();

    let mut items: Vec<DiagnosticItem> = Vec::new();
    for &line in &lines {
        if let Some(diag) = parse_go_diag_line(line) {
            items.push(diag);
            continue;
        }
        let t = line.trim();
        if t.starts_with("go: ")
            || t.starts_with("FAIL\t")
            || t.contains("undefined reference")
            || t.starts_with("cgo:")
        {
            return TransformResponse::keep(&request.filter, "unparsed-go-build-error");
        }
    }

    if items.is_empty() {
        return TransformResponse::keep(&request.filter, "no-go-diagnostics");
    }

    let header = format!("go-diag: {} diagnostics", items.len());
    let rendered = render_diagnostics_report(&header, &items);
    let omitted = lines.len().saturating_sub(items.len());

    finish_replace(
        request,
        rendered,
        String::new(),
        json!({ "diagnostics": items.len() }),
        vec![LossItem {
            kind: "go-code-snippets-and-headers".to_string(),
            count: omitted,
            selector_hint: "file:<path>".to_string(),
        }],
    )
}

#[cfg(test)]
mod tests {
    use super::apply;
    use crate::protocol::{Decision, PROTOCOL_VERSION, TransformRequest};

    #[test]
    fn compacts_golangci_lint_with_code_snippets() {
        let mut raw = String::from("level=info msg=\"Running linters\"\n");
        for i in 1..=6 {
            raw.push_str(&format!(
                "internal/server/handler.go:{}:9: Error return value of `conn.Close` is not checked (errcheck)\n\
                 \tconn.Close()\n\
                 \t^\n",
                i * 10
            ));
        }
        let req = TransformRequest {
            protocol: PROTOCOL_VERSION,
            filter: "go-diag-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: raw,
            stderr: String::new(),
            exit_code: Some(1),
        };
        let res = apply(&req);
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("go-diag: 6 diagnostics"));
        assert!(out.contains("10:9 issue errcheck:"));
        assert!(out.contains("60:9 issue errcheck:"));
    }
}
