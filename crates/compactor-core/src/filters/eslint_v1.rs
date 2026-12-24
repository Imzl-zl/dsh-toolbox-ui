use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::diagnostics::{DiagnosticItem, render_diagnostics_report};
use crate::primitives::text::{finish_replace, parse_usize_prefix};
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

fn parse_eslint_summary(line: &str) -> Option<(usize, usize, usize)> {
    // Format: ✖ 7 problems (3 errors, 4 warnings)
    let trimmed = line.trim();
    let rest = trimmed
        .strip_prefix("✖ ")
        .or_else(|| trimmed.strip_prefix("x "))
        .unwrap_or(trimmed);
    let (total, after_total) = parse_usize_prefix(rest)?;
    let after_word = after_total
        .trim_start()
        .strip_prefix("problems")
        .or_else(|| after_total.trim_start().strip_prefix("problem"))?;
    let paren = after_word.trim_start().strip_prefix('(')?;
    let (errors, after_err) = parse_usize_prefix(paren)?;
    let after_err_word = after_err
        .trim_start()
        .strip_prefix("errors")
        .or_else(|| after_err.trim_start().strip_prefix("error"))?;
    let after_comma = after_err_word.trim_start().strip_prefix(',')?;
    let (warnings, after_warn) = parse_usize_prefix(after_comma)?;
    let after_warn_word = after_warn.trim_start();
    if !after_warn_word.starts_with("warning") {
        return None;
    }
    Some((total, errors, warnings))
}

fn parse_eslint_row(line: &str, current_file: &str) -> Option<DiagnosticItem> {
    // Format: "  1:7   warning  'unused' is assigned a value but never used  no-unused-vars"
    if !line.starts_with(' ') && !line.starts_with('\t') {
        return None;
    }
    let trimmed = line.trim();
    let mut first_split = trimmed.splitn(2, char::is_whitespace);
    let coords = first_split.next()?;
    let rest = first_split.next()?.trim_start();
    let (line_s, col_s) = coords.split_once(':')?;
    let line_no = line_s.parse::<usize>().ok()?;
    let col = col_s.parse::<usize>().ok()?;

    let (severity, after_sev) = if let Some(r) = rest.strip_prefix("error") {
        ("error", r)
    } else if let Some(r) = rest.strip_prefix("warning") {
        ("warning", r)
    } else {
        return None;
    };
    if !after_sev.starts_with(char::is_whitespace) {
        return None;
    }
    let msg_and_rule = after_sev.trim();
    if msg_and_rule.is_empty() {
        return None;
    }
    // Rule id is separated by 2+ spaces at the end when present.
    let (message, code) = if let Some(split_pos) = msg_and_rule.rfind("  ") {
        let candidate_rule = msg_and_rule[split_pos..].trim();
        let msg_part = msg_and_rule[..split_pos].trim();
        if !candidate_rule.is_empty()
            && !candidate_rule.contains(' ')
            && !msg_part.is_empty()
        {
            (msg_part.to_string(), Some(candidate_rule.to_string()))
        } else {
            (msg_and_rule.to_string(), None)
        }
    } else {
        (msg_and_rule.to_string(), None)
    };

    Some(DiagnosticItem {
        file: current_file.to_string(),
        line: Some(line_no),
        col: Some(col),
        severity: severity.to_string(),
        code,
        message,
    })
}

fn looks_like_file_header(line: &str) -> bool {
    if line.is_empty() || line.starts_with(' ') || line.starts_with('\t') {
        return false;
    }
    let trimmed = line.trim();
    if trimmed.starts_with('✖') || trimmed.starts_with("Oops!") {
        return false;
    }
    trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains('.')
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    if request.stdout.trim().is_empty() {
        return TransformResponse::keep(&request.filter, "empty-stdout");
    }
    let clean = clean_terminal_text(&request.stdout);
    let lines: Vec<&str> = clean.lines().collect();

    let mut current_file: Option<String> = None;
    let mut items: Vec<DiagnosticItem> = Vec::new();
    let mut summary: Option<(usize, usize, usize)> = None;

    for &line in &lines {
        if let Some(parsed_summary) = parse_eslint_summary(line) {
            summary = Some(parsed_summary);
            continue;
        }
        if let Some(file) = current_file.as_deref() {
            if let Some(item) = parse_eslint_row(line, file) {
                items.push(item);
                continue;
            }
        }
        if looks_like_file_header(line) {
            current_file = Some(line.trim().to_string());
        }
    }

    let Some((total, expected_err, expected_warn)) = summary else {
        return TransformResponse::keep(&request.filter, "missing-eslint-summary");
    };
    if total == 0 {
        return TransformResponse::keep(&request.filter, "zero-problems");
    }

    let actual_err = items.iter().filter(|d| d.severity == "error").count();
    let actual_warn = items.iter().filter(|d| d.severity == "warning").count();
    if items.len() != total || actual_err != expected_err || actual_warn != expected_warn {
        return TransformResponse::keep(
            &request.filter,
            format!(
                "eslint-count-mismatch:expected=({total},{expected_err},{expected_warn}),parsed=({},{actual_err},{actual_warn})",
                items.len()
            ),
        );
    }

    let header = format!(
        "eslint: {} problems ({} errors, {} warnings)",
        total, actual_err, actual_warn
    );
    let rendered = render_diagnostics_report(&header, &items);
    let omitted = lines.len().saturating_sub(items.len());

    finish_replace(
        request,
        rendered,
        request.stderr.clone(),
        json!({
            "problems": total,
            "errors": actual_err,
            "warnings": actual_warn,
        }),
        vec![LossItem {
            kind: "eslint-formatting-and-fix-hints".to_string(),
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
            filter: "eslint-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: stdout.to_string(),
            stderr: String::new(),
            exit_code: Some(1),
        }
    }

    #[test]
    fn compacts_real_eslint_stylish_output_with_exact_count_check() {
        let raw = concat!(
            "\n",
            "\x1b[4mC:\\repo\\src\\lintme.js\x1b[24m\n",
            "  \x1b[2m1:7\x1b[22m   \x1b[33mwarning\x1b[39m  'unused' is assigned a value but never used  \x1b[2mno-unused-vars\x1b[22m\n",
            "  \x1b[2m1:17\x1b[22m  \x1b[33mwarning\x1b[39m  Missing semicolon                            \x1b[2msemi\x1b[22m\n",
            "  \x1b[2m2:11\x1b[22m  \x1b[31merror\x1b[39m    'missingVar' is not defined                  \x1b[2mno-undef\x1b[22m\n",
            "  \x1b[2m2:25\x1b[22m  \x1b[33mwarning\x1b[39m  Missing semicolon                            \x1b[2msemi\x1b[22m\n",
            "  \x1b[2m3:7\x1b[22m   \x1b[31merror\x1b[39m    Expected '===' and instead saw '=='          \x1b[2meqeqeq\x1b[22m\n",
            "  \x1b[2m3:15\x1b[22m  \x1b[31merror\x1b[39m    Unexpected 'debugger' statement              \x1b[2mno-debugger\x1b[22m\n",
            "  \x1b[2m3:23\x1b[22m  \x1b[33mwarning\x1b[39m  Missing semicolon                            \x1b[2msemi\x1b[22m\n",
            "\n",
            "\x1b[31m\x1b[1m✖ 7 problems (3 errors, 4 warnings)\x1b[22m\x1b[39m\n",
            "\x1b[31m\x1b[1m  0 errors and 3 warnings potentially fixable with the `--fix` option.\x1b[22m\x1b[39m\n\n"
        );
        let res = apply(&req(raw));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("eslint: 7 problems (3 errors, 4 warnings)"));
        assert!(out.contains("C:\\repo\\src\\lintme.js"));
        assert!(out.contains("2:11 error no-undef: 'missingVar' is not defined"));
        assert!(out.contains("3:15 error no-debugger: Unexpected 'debugger' statement"));
        assert!(!out.contains('\x1b'));
        assert!(out.len() < raw.len());
    }

    #[test]
    fn keeps_raw_when_eslint_counts_do_not_match() {
        let raw = "a.js\n  1:1  error  bad  no-undef\n\n✖ 4 problems (4 errors, 0 warnings)\n";
        let res = apply(&req(raw));
        assert_eq!(res.decision, Decision::Keep);
        assert!(res.diagnostics[0].starts_with("eslint-count-mismatch"));
    }
}
