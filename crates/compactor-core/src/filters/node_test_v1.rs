use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::test_report::{TestFailure, render_failures_section};
use crate::primitives::text::finish_replace;
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

#[derive(Debug, Default)]
struct NodeTestSummary {
    tests: Option<usize>,
    suites: Option<usize>,
    pass: Option<usize>,
    fail: Option<usize>,
    cancelled: usize,
    skipped: usize,
    todo: usize,
    duration_ms: Option<String>,
    first_summary_idx: Option<usize>,
}

fn strip_summary_prefix(line: &str) -> Option<&str> {
    let trimmed = line.trim();
    if let Some(rest) = trimmed.strip_prefix("ℹ ") {
        return Some(rest.trim());
    }
    if let Some(rest) = trimmed.strip_prefix("# ") {
        return Some(rest.trim());
    }
    None
}

fn parse_summary(lines: &[&str]) -> Option<NodeTestSummary> {
    let mut summary = NodeTestSummary::default();
    for (idx, line) in lines.iter().enumerate() {
        let Some(rest) = strip_summary_prefix(line) else {
            continue;
        };
        let mut parts = rest.split_whitespace();
        let Some(key) = parts.next() else { continue };
        let Some(val) = parts.next() else { continue };
        if parts.next().is_some() {
            continue;
        }
        match key {
            "tests" => {
                if let Ok(n) = val.parse::<usize>() {
                    summary.tests = Some(n);
                    summary.first_summary_idx.get_or_insert(idx);
                }
            }
            "suites" => {
                if let Ok(n) = val.parse::<usize>() {
                    summary.suites = Some(n);
                }
            }
            "pass" => {
                if let Ok(n) = val.parse::<usize>() {
                    summary.pass = Some(n);
                }
            }
            "fail" => {
                if let Ok(n) = val.parse::<usize>() {
                    summary.fail = Some(n);
                }
            }
            "cancelled" => {
                if let Ok(n) = val.parse::<usize>() {
                    summary.cancelled = n;
                }
            }
            "skipped" => {
                if let Ok(n) = val.parse::<usize>() {
                    summary.skipped = n;
                }
            }
            "todo" => {
                if let Ok(n) = val.parse::<usize>() {
                    summary.todo = n;
                }
            }
            "duration_ms" => {
                if val.bytes().all(|b| b.is_ascii_digit() || b == b'.') && !val.is_empty() {
                    summary.duration_ms = Some(val.to_string());
                }
            }
            _ => {}
        }
    }
    if summary.tests.is_some() && summary.pass.is_some() && summary.fail.is_some() {
        Some(summary)
    } else {
        None
    }
}

fn strip_trailing_duration(title: &str) -> String {
    let trimmed = title.trim();
    if let Some(open) = trimmed.rfind(" (") {
        if trimmed.ends_with("ms)") || trimmed.ends_with("s)") {
            let inner = &trimmed[open + 2..trimmed.len() - 1];
            let num = inner.strip_suffix("ms").or_else(|| inner.strip_suffix('s')).unwrap_or("");
            if !num.is_empty() && num.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
                return trimmed[..open].trim().to_string();
            }
        }
    }
    trimmed.to_string()
}

fn parse_tree_failures(lines: &[&str], end_idx: usize) -> Vec<String> {
    let mut out = Vec::new();
    for &line in &lines[..end_idx] {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("✖ ") {
            if rest.trim() == "failing tests:" {
                break;
            }
            let name = strip_trailing_duration(rest);
            if !name.is_empty() {
                out.push(name);
            }
        } else if let Some(rest) = trimmed.strip_prefix("not ok ") {
            if let Some((_, after_num)) = rest.split_once(" - ") {
                let name = after_num.trim();
                if !name.is_empty() {
                    out.push(name.to_string());
                }
            }
        }
    }
    out
}

fn is_stack_frame(trimmed: &str) -> bool {
    trimmed.starts_with("at ") && (trimmed.contains('(') || trimmed.contains(':'))
}

fn parse_failing_details(lines: &[&str]) -> Option<Vec<TestFailure>> {
    let section_idx = lines
        .iter()
        .position(|line| line.trim() == "✖ failing tests:")?;
    let mut blocks: Vec<TestFailure> = Vec::new();
    let mut current_loc: Option<String> = None;
    let mut current_name: Option<String> = None;
    let mut current_body: Vec<&str> = Vec::new();

    let flush = |name: String, loc: Option<String>, body: &[&str], out: &mut Vec<TestFailure>| {
        let mut details = Vec::new();
        let mut total_non_empty = 0usize;
        for &line in body {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            total_non_empty += 1;
            if is_stack_frame(trimmed)
                || trimmed == "{"
                || trimmed == "}"
                || trimmed.starts_with("generatedMessage:")
                || trimmed.starts_with("diff:")
            {
                continue;
            }
            if details.len() < 4 {
                details.push(trimmed.to_string());
            }
        }
        let omitted = total_non_empty.saturating_sub(details.len());
        out.push(TestFailure {
            name,
            location: loc,
            details,
            omitted_lines: omitted,
        });
    };

    for &line in &lines[section_idx + 1..] {
        let trimmed = line.trim();
        if let Some(loc) = trimmed.strip_prefix("test at ") {
            if let Some(prev_name) = current_name.take() {
                flush(prev_name, current_loc.take(), &current_body, &mut blocks);
                current_body.clear();
            }
            current_loc = Some(loc.trim().to_string());
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("✖ ") {
            if let Some(prev_name) = current_name.take() {
                flush(prev_name, current_loc.take(), &current_body, &mut blocks);
                current_body.clear();
            }
            current_name = Some(strip_trailing_duration(rest));
            continue;
        }
        if current_name.is_some() {
            current_body.push(line);
        }
    }
    if let Some(prev_name) = current_name.take() {
        flush(prev_name, current_loc.take(), &current_body, &mut blocks);
    }
    Some(blocks)
}

fn format_header(summary: &NodeTestSummary) -> String {
    let pass = summary.pass.unwrap_or(0);
    let fail = summary.fail.unwrap_or(0);
    let mut parts = Vec::new();
    if fail > 0 {
        parts.push(format!("{fail} failed"));
    }
    if pass > 0 || parts.is_empty() {
        parts.push(format!("{pass} passed"));
    }
    if summary.skipped > 0 {
        parts.push(format!("{} skipped", summary.skipped));
    }
    if summary.todo > 0 {
        parts.push(format!("{} todo", summary.todo));
    }
    if let Some(dur) = &summary.duration_ms {
        format!("node-test: {} in {}ms", parts.join(", "), dur)
    } else {
        format!("node-test: {}", parts.join(", "))
    }
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    if request.stdout.trim().is_empty() {
        return TransformResponse::keep(&request.filter, "empty-stdout");
    }
    let clean = clean_terminal_text(&request.stdout);
    let lines: Vec<&str> = clean.lines().collect();
    let Some(summary) = parse_summary(&lines) else {
        return TransformResponse::keep(&request.filter, "missing-node-test-summary");
    };
    if summary.cancelled > 0 {
        return TransformResponse::keep(&request.filter, "cancelled-tests-preserved");
    }
    let tests = summary.tests.unwrap_or(0);
    let pass = summary.pass.unwrap_or(0);
    let fail = summary.fail.unwrap_or(0);
    if tests == 0 {
        return TransformResponse::keep(&request.filter, "zero-tests");
    }

    if fail == 0 {
        let rendered = format!("{}\n", format_header(&summary));
        return finish_replace(
            request,
            rendered,
            request.stderr.clone(),
            json!({
                "tests": tests,
                "passed": pass,
                "failed": 0,
                "skipped": summary.skipped,
                "todo": summary.todo,
                "durationMs": summary.duration_ms,
            }),
            vec![LossItem {
                kind: "passing-test-progress".to_string(),
                count: pass,
                selector_hint: "lines:1:200".to_string(),
            }],
        );
    }

    let summary_idx = summary.first_summary_idx.unwrap_or(lines.len());
    let tree_failures = parse_tree_failures(&lines, summary_idx);
    let detail_blocks = parse_failing_details(&lines).unwrap_or_default();

    let mut failures: Vec<TestFailure> = Vec::new();
    if detail_blocks.len() == fail {
        failures = detail_blocks;
    } else if !detail_blocks.is_empty() && tree_failures.len() == fail {
        // Node counts failing parent suites in `fail`, while `✖ failing tests:` lists leaf failures.
        let mut remaining_leaf_names: Vec<String> = detail_blocks.iter().map(|b| b.name.clone()).collect();
        failures.extend(detail_blocks);
        for tree_name in &tree_failures {
            if let Some(pos) = remaining_leaf_names.iter().position(|n| n == tree_name) {
                remaining_leaf_names.remove(pos);
            } else {
                failures.push(TestFailure {
                    name: tree_name.clone(),
                    location: None,
                    details: vec!["(failing parent suite)".to_string()],
                    omitted_lines: 0,
                });
            }
        }
    } else {
        return TransformResponse::keep(
            &request.filter,
            format!(
                "failure-count-mismatch:summary={},tree={},details={}",
                fail,
                tree_failures.len(),
                detail_blocks.len()
            ),
        );
    }

    if failures.len() != fail {
        return TransformResponse::keep(
            &request.filter,
            format!("failure-count-mismatch:summary={},final={}", fail, failures.len()),
        );
    }

    let total_omitted: usize = failures.iter().map(|f| f.omitted_lines).sum();
    let names: Vec<String> = failures.iter().map(|f| f.name.clone()).collect();
    let out = render_failures_section(&format_header(&summary), fail, &failures);
    let losses = vec![LossItem {
        kind: "stacktrace-and-passing-progress".to_string(),
        count: total_omitted.max(pass),
        selector_hint: "test:<name>".to_string(),
    }];

    finish_replace(
        request,
        out,
        request.stderr.clone(),
        json!({
            "tests": tests,
            "passed": pass,
            "failed": fail,
            "skipped": summary.skipped,
            "todo": summary.todo,
            "durationMs": summary.duration_ms,
            "failureNames": names,
        }),
        losses,
    )
}

#[cfg(test)]
mod tests {
    use super::apply;
    use crate::protocol::{Decision, PROTOCOL_VERSION, TransformRequest};

    fn req(stdout: &str, exit_code: i32) -> TransformRequest {
        TransformRequest {
            protocol: PROTOCOL_VERSION,
            filter: "node-test-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: stdout.to_string(),
            stderr: String::new(),
            exit_code: Some(exit_code),
        }
    }

    #[test]
    fn compacts_real_node_test_with_nested_suite_and_leaf_failures() {
        let mut raw = String::new();
        for i in 0..20 {
            raw.push_str(&format!("✔ passing case {i} (0.05ms)\r\n"));
        }
        raw.push_str(
            "▶ suite alpha\r\n\
              ✖ fails with mismatch (0.48ms)\r\n\
              ﹣ skipped case (0.02ms) # wip\r\n\
            ✖ suite alpha (0.74ms)\r\n\
            ✖ top level failure (0.63ms)\r\n\
            ℹ tests 24\r\n\
            ℹ suites 0\r\n\
            ℹ pass 20\r\n\
            ℹ fail 3\r\n\
            ℹ cancelled 0\r\n\
            ℹ skipped 1\r\n\
            ℹ todo 0\r\n\
            ℹ duration_ms 88.87\r\n\r\n\
            ✖ failing tests:\r\n\r\n\
            test at sample.test.mjs:8:11\r\n\
            ✖ fails with mismatch (0.48ms)\r\n\
              AssertionError [ERR_ASSERTION]: math broke\r\n\
              2 !== 3\r\n\
                  at TestContext.<anonymous> (file:///tmp/sample.test.mjs:8:54)\r\n\
                  at Test.runInAsyncScope (node:internal/test_runner/test:897:14)\r\n\
                  at Test.run (node:internal/test_runner/test:1447:25)\r\n\r\n\
            test at sample.test.mjs:11:1\r\n\
            ✖ top level failure (0.63ms)\r\n\
              AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:\r\n\
                  at TestContext.<anonymous> (file:///tmp/sample.test.mjs:11:42)\r\n\
                  at Test.run (node:internal/test_runner/test:1512:12)\r\n",
        );
        let res = apply(&req(&raw, 1));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.expect("streams").stdout;
        assert!(out.contains("node-test: 3 failed, 20 passed, 1 skipped in 88.87ms"));
        assert!(out.contains("FAILURES (3/3):"));
        assert!(out.contains("fails with mismatch (sample.test.mjs:8:11)"));
        assert!(out.contains("top level failure (sample.test.mjs:11:1)"));
        assert!(out.contains("suite alpha"));
        assert!(out.contains("AssertionError [ERR_ASSERTION]: math broke"));
        assert!(out.len() < raw.len());
    }

    #[test]
    fn compacts_all_passing_node_test_run() {
        let mut raw = String::new();
        for i in 0..30 {
            raw.push_str(&format!("✔ test number {i} (0.12ms)\n"));
        }
        raw.push_str("ℹ tests 30\nℹ suites 0\nℹ pass 30\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 42.5\n");
        let res = apply(&req(&raw, 0));
        assert_eq!(res.decision, Decision::Replace);
        assert_eq!(res.streams.unwrap().stdout, "node-test: 30 passed in 42.5ms\n");
    }

    #[test]
    fn keeps_raw_when_failure_count_mismatches() {
        let raw = "✖ only one (1ms)\nℹ tests 2\nℹ pass 0\nℹ fail 2\nℹ duration_ms 5\n";
        let res = apply(&req(raw, 1));
        assert_eq!(res.decision, Decision::Keep);
        assert!(res.diagnostics[0].starts_with("failure-count-mismatch"));
    }
}
