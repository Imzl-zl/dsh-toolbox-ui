use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::test_report::{TestFailure, render_failures_section};
use crate::primitives::text::{finish_replace, is_file_line_location, looks_like_duration};
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

#[derive(Debug, Default, PartialEq, Eq)]
struct SummaryCounts {
    failed: usize,
    passed: usize,
    skipped: usize,
    errors: usize,
    xfailed: usize,
    xpassed: usize,
    warnings: usize,
    deselected: usize,
    duration: String,
    raw_inner: String,
}

#[derive(Debug)]
struct FailureBlock {
    header: String,
    location: Option<String>,
    error_lines: Vec<String>,
    omitted_lines: usize,
}

fn is_section_banner(line: &str, title: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.len() < title.len() + 6 {
        return false;
    }
    if !trimmed.starts_with("===") || !trimmed.ends_with("===") {
        return false;
    }
    let inner = trimmed.trim_matches('=').trim();
    inner.eq_ignore_ascii_case(title)
}

fn parse_underscore_header(line: &str) -> Option<String> {
    let trimmed = line.trim();
    if trimmed.len() < 7 || !trimmed.starts_with("___") || !trimmed.ends_with("___") {
        return None;
    }
    let inner = trimmed.trim_matches('_').trim();
    if inner.is_empty() {
        return None;
    }
    Some(inner.to_string())
}

fn is_any_equals_banner(line: &str) -> bool {
    let trimmed = line.trim();
    trimmed.len() >= 8 && trimmed.starts_with("===") && trimmed.ends_with("===")
}

fn parse_summary_line(line: &str) -> Option<SummaryCounts> {
    let trimmed = line.trim();
    let inner = trimmed.trim_matches('=').trim();
    if inner.is_empty() {
        return None;
    }

    let (counts_part, duration_part) = inner.rsplit_once(" in ")?;
    let duration_token = duration_part.split_whitespace().next()?;
    if !looks_like_duration(duration_token) {
        return None;
    }

    let mut counts = SummaryCounts {
        duration: duration_token.to_string(),
        raw_inner: inner.to_string(),
        ..SummaryCounts::default()
    };
    let mut recognized = 0usize;

    for segment in counts_part.split(',') {
        let mut parts = segment.split_whitespace();
        let number = parts.next()?.parse::<usize>().ok()?;
        let label = parts.next()?;
        if parts.next().is_some() {
            return None;
        }
        match label {
            "failed" => counts.failed = number,
            "passed" => counts.passed = number,
            "skipped" => counts.skipped = number,
            "error" | "errors" => counts.errors = number,
            "xfailed" => counts.xfailed = number,
            "xpassed" => counts.xpassed = number,
            "warning" | "warnings" => counts.warnings = number,
            "deselected" => counts.deselected = number,
            _ => return None,
        }
        recognized += 1;
    }

    if recognized == 0 {
        return None;
    }
    Some(counts)
}

fn find_summary(lines: &[&str]) -> Option<(usize, SummaryCounts)> {
    let mut checked = 0usize;
    for (idx, line) in lines.iter().enumerate().rev() {
        if line.trim().is_empty() {
            continue;
        }
        checked += 1;
        if let Some(summary) = parse_summary_line(line) {
            return Some((idx, summary));
        }
        if checked >= 8 {
            break;
        }
    }
    None
}

fn parse_failure_block(header: String, body: &[&str]) -> FailureBlock {
    let mut location: Option<String> = None;
    let mut error_lines: Vec<String> = Vec::new();
    let mut kept_indices = 0usize;
    let mut non_empty_total = 0usize;

    for line in body {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        non_empty_total += 1;
        if trimmed.starts_with("E   ") || trimmed.starts_with("E\t") {
            if error_lines.len() < 3 {
                let normalized = trimmed[1..].trim();
                error_lines.push(format!("E {normalized}"));
                kept_indices += 1;
            }
            continue;
        }
        if is_file_line_location(trimmed) {
            location = Some(trimmed.to_string());
        }
    }
    if location.is_some() {
        kept_indices += 1;
    }

    FailureBlock {
        header,
        location,
        error_lines,
        omitted_lines: non_empty_total.saturating_sub(kept_indices),
    }
}

fn parse_failure_blocks(lines: &[&str], end_idx: usize) -> Vec<FailureBlock> {
    let Some(start_banner) = lines[..end_idx]
        .iter()
        .position(|line| is_section_banner(line, "FAILURES"))
    else {
        return Vec::new();
    };

    let mut blocks = Vec::new();
    let mut current_header: Option<String> = None;
    let mut current_body: Vec<&str> = Vec::new();

    for &line in &lines[(start_banner + 1)..end_idx] {
        if is_any_equals_banner(line) {
            break;
        }
        if let Some(header) = parse_underscore_header(line) {
            if let Some(prev_header) = current_header.take() {
                blocks.push(parse_failure_block(prev_header, &current_body));
                current_body.clear();
            }
            current_header = Some(header);
        } else if current_header.is_some() {
            current_body.push(line);
        }
    }

    if let Some(prev_header) = current_header.take() {
        blocks.push(parse_failure_block(prev_header, &current_body));
    }

    blocks
}

fn parse_short_summary_failed_nodes(lines: &[&str], end_idx: usize) -> Vec<String> {
    let Some(start_banner) = lines[..end_idx]
        .iter()
        .position(|line| is_section_banner(line, "short test summary info"))
    else {
        return Vec::new();
    };

    let mut nodes = Vec::new();
    for &line in &lines[(start_banner + 1)..end_idx] {
        if is_any_equals_banner(line) {
            break;
        }
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("FAILED ") {
            let node = rest
                .split_once(" - ")
                .map(|(left, _)| left.trim())
                .unwrap_or_else(|| rest.trim());
            if !node.is_empty() {
                nodes.push(node.to_string());
            }
        }
    }
    nodes
}

fn format_summary_header(summary: &SummaryCounts) -> String {
    let mut parts = Vec::new();
    if summary.failed > 0 {
        parts.push(format!("{} failed", summary.failed));
    }
    if summary.passed > 0 || parts.is_empty() {
        parts.push(format!("{} passed", summary.passed));
    }
    if summary.skipped > 0 {
        parts.push(format!("{} skipped", summary.skipped));
    }
    if summary.xfailed > 0 {
        parts.push(format!("{} xfailed", summary.xfailed));
    }
    if summary.xpassed > 0 {
        parts.push(format!("{} xpassed", summary.xpassed));
    }
    if summary.warnings > 0 {
        parts.push(format!("{} warnings", summary.warnings));
    }
    if summary.deselected > 0 {
        parts.push(format!("{} deselected", summary.deselected));
    }
    format!("pytest: {} in {}", parts.join(", "), summary.duration)
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    if request.stdout.trim().is_empty() {
        return TransformResponse::keep(&request.filter, "empty-stdout");
    }

    let clean = clean_terminal_text(&request.stdout);
    let lines: Vec<&str> = clean.lines().collect();

    if lines.iter().any(|line| {
        is_section_banner(line, "ERRORS")
            || line.contains("ERROR collecting")
            || line.contains("INTERNALERROR>")
            || line.contains("no tests ran")
    }) {
        return TransformResponse::keep(&request.filter, "collection-or-internal-error-preserved");
    }

    let Some((summary_idx, summary)) = find_summary(&lines) else {
        return TransformResponse::keep(&request.filter, "missing-pytest-summary");
    };

    if summary.errors > 0 {
        return TransformResponse::keep(&request.filter, "pytest-errors-present");
    }

    if summary.failed == 0 {
        if summary.passed == 0 {
            return TransformResponse::keep(&request.filter, "no-passed-or-failed-tests");
        }
        let rendered = format!("{}\n", format_summary_header(&summary));
        return finish_replace(
            request,
            rendered,
            request.stderr.clone(),
            json!({
                "failed": 0,
                "passed": summary.passed,
                "skipped": summary.skipped,
                "warnings": summary.warnings,
                "duration": summary.duration,
            }),
            vec![LossItem {
                kind: "passing-test-progress".to_string(),
                count: summary.passed,
                selector_hint: "lines:1:200".to_string(),
            }],
        );
    }

    let blocks = parse_failure_blocks(&lines, summary_idx);
    let short_nodes = parse_short_summary_failed_nodes(&lines, summary_idx);

    if blocks.len() != summary.failed {
        return TransformResponse::keep(
            &request.filter,
            format!(
                "failure-block-count-mismatch:summary={},blocks={}",
                summary.failed,
                blocks.len()
            ),
        );
    }
    if !short_nodes.is_empty() && short_nodes.len() != summary.failed {
        return TransformResponse::keep(
            &request.filter,
            format!(
                "short-summary-count-mismatch:summary={},short={}",
                summary.failed,
                short_nodes.len()
            ),
        );
    }

    let mut canonical_nodes = Vec::with_capacity(blocks.len());
    let mut failures = Vec::with_capacity(blocks.len());
    let mut total_omitted = 0usize;

    for (index, block) in blocks.iter().enumerate() {
        let node = short_nodes
            .get(index)
            .cloned()
            .unwrap_or_else(|| block.header.clone());
        canonical_nodes.push(node.clone());
        total_omitted += block.omitted_lines;
        failures.push(TestFailure {
            name: node,
            location: block.location.clone(),
            details: block.error_lines.clone(),
            omitted_lines: block.omitted_lines,
        });
    }

    let out = render_failures_section(&format_summary_header(&summary), summary.failed, &failures);
    let losses = if total_omitted > 0 {
        vec![LossItem {
            kind: "traceback-context".to_string(),
            count: total_omitted,
            selector_hint: "test:<nodeid>".to_string(),
        }]
    } else {
        Vec::new()
    };

    finish_replace(
        request,
        out,
        request.stderr.clone(),
        json!({
            "failed": summary.failed,
            "passed": summary.passed,
            "skipped": summary.skipped,
            "warnings": summary.warnings,
            "duration": summary.duration,
            "nodeCount": canonical_nodes.len(),
            "nodes": canonical_nodes,
        }),
        losses,
    )
}

#[cfg(test)]
mod tests {
    use super::apply;
    use crate::protocol::{Decision, PROTOCOL_VERSION, TransformRequest};

    fn make_request(stdout: &str, exit_code: Option<i32>) -> TransformRequest {
        TransformRequest {
            protocol: PROTOCOL_VERSION,
            filter: "pytest-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: stdout.to_string(),
            stderr: String::new(),
            exit_code,
        }
    }

    fn sample_twelve_failures() -> String {
        let mut text = String::from(
            "FFFFFFFFFFFF                                                             [100%]\r\n\
             ================================== FAILURES ===================================\r\n",
        );
        for index in 0..12 {
            text.push_str(&format!(
                "_______________________________ test_failure_{index:02} _______________________________\r\n\
                 \r\n\
                     def test_failure_{index:02}():\r\n\
                         expected = {index}\r\n\
                 >       assert expected == {next}, \"failure-{index:02} unique assertion\"\r\n\
                 E       AssertionError: failure-{index:02} unique assertion\r\n\
                 E       assert {index} == {next}\r\n\
                 \r\n\
                 tests\\test_failures.py:{line}: AssertionError\r\n",
                next = index + 1,
                line = index * 4 + 2,
            ));
        }
        text.push_str("=========================== short test summary info ===========================\r\n");
        for index in 0..12 {
            text.push_str(&format!(
                "FAILED tests/test_failures.py::test_failure_{index:02} - AssertionError: failure-{index:02} u...\r\n"
            ));
        }
        text.push_str("12 failed in 0.28s\r\n");
        text
    }

    #[test]
    fn preserves_all_twelve_failure_nodes_and_exact_count() {
        let raw = sample_twelve_failures();
        let response = apply(&make_request(&raw, Some(1)));
        assert_eq!(response.decision, Decision::Replace);
        let streams = response.streams.expect("streams");
        assert!(streams.stdout.len() < raw.len());
        assert!(streams.stdout.contains("pytest: 12 failed in 0.28s"));
        assert!(streams.stdout.contains("FAILURES (12/12):"));
        for index in 0..12 {
            let node = format!("tests/test_failures.py::test_failure_{index:02}");
            let assertion = format!("failure-{index:02} unique assertion");
            assert!(streams.stdout.contains(&node), "missing {node}");
            assert!(streams.stdout.contains(&assertion), "missing {assertion}");
        }
        assert!(!streams.stdout.contains("+14 more"));
        let facts = response.facts.expect("facts");
        assert_eq!(facts["failed"], 12);
        assert_eq!(facts["nodeCount"], 12);
    }

    #[test]
    fn keeps_raw_on_collection_errors() {
        let raw = "\r\n=================================== ERRORS ====================================\r\n\
                   ________________ ERROR collecting tests/test_broken.py ________________________\r\n\
                   SyntaxError: invalid syntax\r\n\
                   1 error in 0.12s\r\n";
        let response = apply(&make_request(raw, Some(2)));
        assert_eq!(response.decision, Decision::Keep);
        assert_eq!(response.diagnostics, vec!["collection-or-internal-error-preserved"]);
    }

    #[test]
    fn keeps_raw_when_failure_count_mismatches_blocks() {
        let raw = "================================== FAILURES ===================================\n\
                   _______________________________ test_only_one _________________________________\n\
                   E       AssertionError: boom\n\
                   tests/test_a.py:10: AssertionError\n\
                   3 failed in 0.15s\n";
        let response = apply(&make_request(raw, Some(1)));
        assert_eq!(response.decision, Decision::Keep);
        assert!(response.diagnostics[0].starts_with("failure-block-count-mismatch"));
    }

    #[test]
    fn compacts_verbose_all_passing_run() {
        let mut raw = String::from(
            "============================= test session starts =============================\n\
             collected 40 items\n\n",
        );
        for index in 0..40 {
            raw.push_str(&format!("tests/test_suite.py::test_case_{index:02} PASSED\n"));
        }
        raw.push_str("============================== 40 passed in 1.12s =============================\n");
        let response = apply(&make_request(&raw, Some(0)));
        assert_eq!(response.decision, Decision::Replace);
        let streams = response.streams.expect("streams");
        assert_eq!(streams.stdout, "pytest: 40 passed in 1.12s\n");
    }

    #[test]
    fn handles_ansi_colored_pytest_output() {
        let raw = "\x1b[31mF\x1b[0m\n\
                   \x1b[31m================================== FAILURES ===================================\x1b[0m\n\
                   \x1b[31m_________________________________ test_color __________________________________\x1b[0m\n\
                       def test_color():\n\
                           a = 1\n\
                           b = 2\n\
                           c = 3\n\
                           d = 4\n\
                   >       assert a == b\n\
                   \x1b[1;31mE       assert 1 == 2\x1b[0m\n\
                   tests/test_color.py:8: AssertionError\n\
                   \x1b[36m=========================== short test summary info ===========================\x1b[0m\n\
                   FAILED tests/test_color.py::test_color - assert 1 == 2\n\
                   \x1b[31m1 failed in 0.09s\x1b[0m\n";
        let response = apply(&make_request(raw, Some(1)));
        assert_eq!(response.decision, Decision::Replace);
        let stdout = response.streams.expect("streams").stdout;
        assert!(stdout.contains("tests/test_color.py::test_color"));
        assert!(stdout.contains("E assert 1 == 2"));
        assert!(!stdout.contains('\x1b'));
    }

    #[test]
    fn keeps_unrecognized_text_untouched() {
        let raw = "not pytest output at all\njust random log lines\n";
        let response = apply(&make_request(raw, Some(0)));
        assert_eq!(response.decision, Decision::Keep);
        assert_eq!(response.diagnostics, vec!["missing-pytest-summary"]);
    }
}
