use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::test_report::{TestFailure, render_failures_section};
use crate::primitives::text::finish_replace;
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

#[derive(Debug, Default)]
struct CountRow {
    failed: usize,
    passed: usize,
    skipped: usize,
    todo: usize,
    total: Option<usize>,
}

#[derive(Debug, Default)]
struct VitestSummary {
    files: Option<CountRow>,
    tests: Option<CountRow>,
    duration: Option<String>,
    has_unhandled_errors: bool,
}

fn parse_count_row(rest: &str) -> Option<CountRow> {
    let mut row = CountRow::default();
    let main_part = if let Some((left, right)) = rest.split_once('(') {
        let total_str = right.trim_end_matches(')').trim();
        if let Ok(total) = total_str.parse::<usize>() {
            row.total = Some(total);
        }
        left
    } else {
        rest
    };

    let mut recognized = 0usize;
    for segment in main_part.split('|') {
        let mut parts = segment.split_whitespace();
        let Some(num_str) = parts.next() else { continue };
        let Ok(num) = num_str.parse::<usize>() else { return None };
        let Some(label) = parts.next() else { return None };
        match label {
            "failed" => row.failed = num,
            "passed" => row.passed = num,
            "skipped" => row.skipped = num,
            "todo" => row.todo = num,
            _ => return None,
        }
        recognized += 1;
    }
    if recognized == 0 { None } else { Some(row) }
}

fn parse_summary(lines: &[&str]) -> VitestSummary {
    let mut summary = VitestSummary::default();
    for &line in lines {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("Test Files ") {
            if let Some(row) = parse_count_row(rest.trim()) {
                summary.files = Some(row);
            }
        } else if let Some(rest) = trimmed.strip_prefix("Tests ") {
            if let Some(row) = parse_count_row(rest.trim()) {
                summary.tests = Some(row);
            }
        } else if let Some(rest) = trimmed.strip_prefix("Duration ") {
            let tok = rest.split_whitespace().next().unwrap_or("");
            if !tok.is_empty() {
                summary.duration = Some(tok.to_string());
            }
        } else if trimmed.starts_with("Errors ")
            || trimmed.starts_with("Type Errors ")
            || trimmed.starts_with("Leaks ")
        {
            if !trimmed.contains("no errors") {
                summary.has_unhandled_errors = true;
            }
        }
    }
    summary
}

fn parse_failed_tests_banner(line: &str) -> Option<usize> {
    let trimmed = line.trim();
    let idx = trimmed.find("Failed Tests ")?;
    let after = &trimmed[idx + "Failed Tests ".len()..];
    let num_end = after.bytes().take_while(|b| b.is_ascii_digit()).count();
    if num_end == 0 {
        return None;
    }
    after[..num_end].parse::<usize>().ok()
}

fn is_vitest_divider(trimmed: &str) -> bool {
    trimmed.starts_with("⎯⎯") || trimmed.starts_with("---") || trimmed.starts_with("───")
}

fn parse_fail_header(trimmed: &str) -> Option<String> {
    if let Some(rest) = trimmed.strip_prefix("FAIL ") {
        let name = rest.trim();
        if !name.is_empty() {
            return Some(name.to_string());
        }
    }
    None
}

fn parse_failure_blocks(lines: &[&str]) -> (Option<usize>, Vec<TestFailure>, bool) {
    let mut banner_count = None;
    let mut start_idx = 0usize;
    let mut has_failed_suites = false;

    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        if trimmed.contains("Failed Suites ") {
            has_failed_suites = true;
        }
        if let Some(n) = parse_failed_tests_banner(trimmed) {
            banner_count = Some(n);
            start_idx = idx + 1;
            break;
        }
    }

    let mut blocks = Vec::new();
    let mut current_name: Option<String> = None;
    let mut current_body: Vec<&str> = Vec::new();

    let flush = |name: String, body: &[&str], out: &mut Vec<TestFailure>| {
        let mut location: Option<String> = None;
        let mut details: Vec<String> = Vec::new();
        let mut total_non_empty = 0usize;
        for &line in body {
            let trimmed = line.trim();
            if trimmed.is_empty() || is_vitest_divider(trimmed) {
                continue;
            }
            total_non_empty += 1;
            if let Some(loc_rest) = trimmed.strip_prefix("❯ ") {
                if location.is_none() {
                    location = Some(loc_rest.trim().to_string());
                }
                continue;
            }
            if trimmed.starts_with("Serialized Error:") || trimmed.starts_with("at ") {
                continue;
            }
            if details.len() < 4
                && (trimmed.contains("Error:")
                    || trimmed.starts_with("AssertionError")
                    || trimmed.starts_with("Expected")
                    || trimmed.starts_with("Received")
                    || trimmed.starts_with("- Expected")
                    || trimmed.starts_with("+ Received")
                    || details.is_empty())
            {
                details.push(trimmed.to_string());
            }
        }
        let kept = details.len() + usize::from(location.is_some());
        out.push(TestFailure {
            name,
            location,
            details,
            omitted_lines: total_non_empty.saturating_sub(kept),
        });
    };

    for &line in &lines[start_idx..] {
        let trimmed = line.trim();
        if trimmed.starts_with("Test Files ") || trimmed.starts_with("Tests ") {
            break;
        }
        if let Some(name) = parse_fail_header(trimmed) {
            if let Some(prev) = current_name.take() {
                flush(prev, &current_body, &mut blocks);
                current_body.clear();
            }
            current_name = Some(name);
        } else if current_name.is_some() {
            current_body.push(line);
        }
    }
    if let Some(prev) = current_name.take() {
        flush(prev, &current_body, &mut blocks);
    }
    (banner_count, blocks, has_failed_suites)
}

fn format_header(files: &CountRow, tests: &CountRow, duration: Option<&str>) -> String {
    let mut parts = Vec::new();
    if tests.failed > 0 {
        parts.push(format!("{} failed", tests.failed));
    }
    if tests.passed > 0 || parts.is_empty() {
        parts.push(format!("{} passed", tests.passed));
    }
    if tests.skipped > 0 {
        parts.push(format!("{} skipped", tests.skipped));
    }
    if tests.todo > 0 {
        parts.push(format!("{} todo", tests.todo));
    }
    let file_part = if files.failed > 0 {
        format!("{} failed / {} passed files", files.failed, files.passed)
    } else {
        format!("{} files", files.passed)
    };
    if let Some(dur) = duration {
        format!("vitest: {} ({}) in {}", parts.join(", "), file_part, dur)
    } else {
        format!("vitest: {} ({})", parts.join(", "), file_part)
    }
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    if request.stdout.trim().is_empty() {
        return TransformResponse::keep(&request.filter, "empty-stdout");
    }
    let clean_out = clean_terminal_text(&request.stdout);
    let clean_err = clean_terminal_text(&request.stderr);
    let out_lines: Vec<&str> = clean_out.lines().collect();
    let err_lines: Vec<&str> = clean_err.lines().collect();

    let summary = parse_summary(&out_lines);
    if summary.has_unhandled_errors {
        return TransformResponse::keep(&request.filter, "unhandled-vitest-errors-preserved");
    }
    let (Some(files), Some(tests)) = (summary.files, summary.tests) else {
        return TransformResponse::keep(&request.filter, "missing-vitest-summary");
    };

    if tests.failed == 0 && files.failed == 0 {
        if tests.passed == 0 {
            return TransformResponse::keep(&request.filter, "no-passed-or-failed-tests");
        }
        let rendered = format!(
            "{}\n",
            format_header(&files, &tests, summary.duration.as_deref())
        );
        return finish_replace(
            request,
            rendered,
            request.stderr.clone(),
            json!({
                "filesPassed": files.passed,
                "filesFailed": 0,
                "passed": tests.passed,
                "failed": 0,
                "skipped": tests.skipped,
                "duration": summary.duration,
            }),
            vec![LossItem {
                kind: "passing-test-progress".to_string(),
                count: tests.passed,
                selector_hint: "lines:1:200".to_string(),
            }],
        );
    }

    if tests.failed == 0 && files.failed > 0 {
        return TransformResponse::keep(&request.filter, "suite-load-failure-preserved");
    }

    let (err_banner, err_blocks, err_suites) = parse_failure_blocks(&err_lines);
    let (out_banner, out_blocks, out_suites) = parse_failure_blocks(&out_lines);
    if err_suites || out_suites {
        return TransformResponse::keep(&request.filter, "failed-suites-preserved");
    }

    let (from_stderr, banner_count, failures) = if !err_blocks.is_empty() {
        (true, err_banner, err_blocks)
    } else {
        (false, out_banner, out_blocks)
    };

    if let Some(n) = banner_count {
        if n != tests.failed {
            return TransformResponse::keep(
                &request.filter,
                format!("banner-count-mismatch:summary={},banner={}", tests.failed, n),
            );
        }
    }
    if failures.len() != tests.failed {
        return TransformResponse::keep(
            &request.filter,
            format!(
                "failure-block-count-mismatch:summary={},blocks={}",
                tests.failed,
                failures.len()
            ),
        );
    }

    let header = format_header(&files, &tests, summary.duration.as_deref());
    let rendered_out = render_failures_section(&header, tests.failed, &failures);
    let rendered_err = if from_stderr {
        String::new()
    } else {
        request.stderr.clone()
    };
    let total_omitted: usize = failures.iter().map(|f| f.omitted_lines).sum();
    let names: Vec<String> = failures.iter().map(|f| f.name.clone()).collect();

    finish_replace(
        request,
        rendered_out,
        rendered_err,
        json!({
            "filesPassed": files.passed,
            "filesFailed": files.failed,
            "passed": tests.passed,
            "failed": tests.failed,
            "skipped": tests.skipped,
            "duration": summary.duration,
            "failureNames": names,
        }),
        vec![LossItem {
            kind: "traceback-and-codeframe".to_string(),
            count: total_omitted.max(tests.passed),
            selector_hint: "test:<name>".to_string(),
        }],
    )
}

#[cfg(test)]
mod tests {
    use super::apply;
    use crate::protocol::{Decision, PROTOCOL_VERSION, TransformRequest};

    fn req(stdout: &str, stderr: &str, exit_code: i32) -> TransformRequest {
        TransformRequest {
            protocol: PROTOCOL_VERSION,
            filter: "vitest-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: stdout.to_string(),
            stderr: stderr.to_string(),
            exit_code: Some(exit_code),
        }
    }

    #[test]
    fn compacts_vitest_failures_from_stderr_and_stdout_summary() {
        let mut stdout = String::from("\x1b[32m RUN \x1b[0m v4.1.8\n");
        for i in 0..12 {
            stdout.push_str(&format!(" \x1b[32m✓\x1b[0m test/mod_{i}.test.ts (5 tests) 14ms\n"));
        }
        stdout.push_str(
            " \x1b[31m❯\x1b[0m test/math.test.ts (17 tests | 2 failed) 22ms\n\
              Test Files  1 failed | 12 passed (13)\n\
                   Tests  2 failed | 75 passed (77)\n\
                Start at  12:00:00\n\
                Duration  1.42s (transform 110ms, setup 0ms, collect 300ms, tests 210ms)\n",
        );
        let stderr = "\
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯\n\
 FAIL  test/math.test.ts > math > fails equality\n\
AssertionError: expected 2 to be 3 // Object.is equality\n\
- Expected\n\
+ Received\n\
- 3\n\
+ 2\n\
 ❯ test/math.test.ts:9:19\n\
      7|   it('fails equality', () => {\n\
      8|     expect(1 + 1).toBe(3);\n\
      9|   });\n\
⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯\n\
 FAIL  test/math.test.ts > math > fails object\n\
AssertionError: expected { a: 1 } to deeply equal { a: 2 }\n\
 ❯ test/math.test.ts:10:25\n\
     10|     expect({ a: 1 }).toEqual({ a: 2 });\n\
⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯\n";

        let res = apply(&req(&stdout, stderr, 1));
        assert_eq!(res.decision, Decision::Replace);
        let streams = res.streams.expect("streams");
        assert_eq!(streams.stderr, "");
        assert!(streams.stdout.contains("vitest: 2 failed, 75 passed (1 failed / 12 passed files) in 1.42s"));
        assert!(streams.stdout.contains("FAILURES (2/2):"));
        assert!(streams.stdout.contains("test/math.test.ts > math > fails equality (test/math.test.ts:9:19)"));
        assert!(streams.stdout.contains("test/math.test.ts > math > fails object (test/math.test.ts:10:25)"));
        assert!(streams.stdout.len() < stdout.len() + stderr.len());
    }

    #[test]
    fn compacts_all_passing_vitest_run() {
        let mut stdout = String::from(" RUN  v4.1.8\n");
        for i in 0..15 {
            stdout.push_str(&format!(" ✓ test/suite_{i}.test.ts (8 tests) 10ms\n"));
        }
        stdout.push_str(" Test Files  15 passed (15)\n      Tests  120 passed (120)\n   Duration  0.95s\n");
        let res = apply(&req(&stdout, "", 0));
        assert_eq!(res.decision, Decision::Replace);
        assert_eq!(res.streams.unwrap().stdout, "vitest: 120 passed (15 files) in 0.95s\n");
    }

    #[test]
    fn keeps_raw_when_failed_blocks_mismatch_summary() {
        let stdout = " Test Files  1 failed (1)\n Tests  3 failed | 1 passed (4)\n Duration  0.2s\n";
        let stderr = "⎯⎯ Failed Tests 3 ⎯⎯\n FAIL  a.test.ts > one\nAssertionError: x\n";
        let res = apply(&req(stdout, stderr, 1));
        assert_eq!(res.decision, Decision::Keep);
        assert!(res.diagnostics[0].starts_with("failure-block-count-mismatch"));
    }
}
