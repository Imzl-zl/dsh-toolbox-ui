use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::test_report::{TestFailure, render_failures_section};
use crate::primitives::text::finish_replace;
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

#[derive(Debug, Default)]
struct JestCounts {
    suites_failed: usize,
    suites_passed: usize,
    suites_total: usize,
    tests_failed: usize,
    tests_passed: usize,
    tests_skipped: usize,
    tests_total: usize,
    time: Option<String>,
}

fn parse_jest_count_line(rest: &str) -> (usize, usize, usize, usize) {
    let mut failed = 0usize;
    let mut passed = 0usize;
    let mut skipped = 0usize;
    let mut total = 0usize;
    for seg in rest.split(',') {
        let mut words = seg.split_whitespace();
        let Some(num_s) = words.next() else { continue };
        let Ok(num) = num_s.parse::<usize>() else { continue };
        let Some(label) = words.next() else { continue };
        match label {
            "failed" => failed = num,
            "passed" => passed = num,
            "skipped" | "pending" | "todo" => skipped += num,
            "total" => total = num,
            _ => {}
        }
    }
    (failed, passed, skipped, total)
}

fn is_jest_codeframe_line(trimmed: &str) -> bool {
    if trimmed.is_empty() || trimmed == "|" {
        return true;
    }
    let candidate = trimmed.strip_prefix('>').unwrap_or(trimmed).trim_start();
    if let Some((num_s, _)) = candidate.split_once(" | ") {
        if !num_s.trim().is_empty() && num_s.trim().bytes().all(|b| b.is_ascii_digit()) {
            return true;
        }
    }
    if let Some((num_s, rest)) = candidate.split_once('|') {
        let n = num_s.trim();
        if n.is_empty() && rest.trim().chars().all(|c| c == '^' || c == '~') {
            return true;
        }
    }
    false
}

fn extract_at_location(trimmed: &str) -> Option<String> {
    let rest = trimmed.strip_prefix("at ")?;
    if rest.contains("node_modules") || rest.contains("node:internal") {
        return None;
    }
    if let Some(open) = rest.rfind('(') {
        if let Some(inner) = rest[open + 1..].strip_suffix(')') {
            if !inner.is_empty() {
                return Some(inner.to_string());
            }
        }
    }
    Some(rest.trim().to_string())
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    let combined = if request.stderr.contains("Test Suites:") {
        if request.stdout.trim().is_empty() {
            request.stderr.clone()
        } else {
            format!("{}\n{}", request.stdout, request.stderr)
        }
    } else if request.stdout.contains("Test Suites:") {
        request.stdout.clone()
    } else {
        return TransformResponse::keep(&request.filter, "missing-jest-summary");
    };

    let clean = clean_terminal_text(&combined);
    let lines: Vec<&str> = clean.lines().collect();
    let mut counts = JestCounts::default();
    let mut saw_suites = false;
    let mut saw_tests = false;

    for &line in &lines {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("Test Suites:") {
            let (f, p, _, t) = parse_jest_count_line(rest);
            counts.suites_failed = f;
            counts.suites_passed = p;
            counts.suites_total = t;
            saw_suites = true;
        } else if let Some(rest) = trimmed.strip_prefix("Tests:") {
            let (f, p, s, t) = parse_jest_count_line(rest);
            counts.tests_failed = f;
            counts.tests_passed = p;
            counts.tests_skipped = s;
            counts.tests_total = t;
            saw_tests = true;
        } else if let Some(rest) = trimmed.strip_prefix("Time:") {
            let t = rest.split(',').next().unwrap_or("").trim();
            if !t.is_empty() {
                counts.time = Some(t.to_string());
            }
        }
    }

    if !saw_suites || !saw_tests {
        return TransformResponse::keep(&request.filter, "incomplete-jest-summary");
    }

    let mut header_parts = Vec::new();
    if counts.tests_failed > 0 {
        header_parts.push(format!("{} failed", counts.tests_failed));
    }
    header_parts.push(format!("{} passed", counts.tests_passed));
    if counts.tests_skipped > 0 {
        header_parts.push(format!("{} skipped", counts.tests_skipped));
    }
    let time_suffix = counts
        .time
        .as_deref()
        .map(|t| format!(" in {t}"))
        .unwrap_or_default();
    let header = format!(
        "jest: {} ({} suites){}",
        header_parts.join(", "),
        counts.suites_total,
        time_suffix
    );

    if counts.tests_failed == 0 && counts.suites_failed == 0 {
        return finish_replace(
            request,
            format!("{header}\n"),
            String::new(),
            json!({
                "suitesPassed": counts.suites_passed,
                "suitesTotal": counts.suites_total,
                "passed": counts.tests_passed,
                "failed": 0,
                "skipped": counts.tests_skipped,
            }),
            vec![LossItem {
                kind: "jest-passing-suites".to_string(),
                count: counts.suites_passed.max(1),
                selector_hint: "lines:1:120".to_string(),
            }],
        );
    }

    if counts.tests_failed == 0 && counts.suites_failed > 0 {
        return TransformResponse::keep(&request.filter, "jest-suite-level-crash");
    }

    let mut failures: Vec<TestFailure> = Vec::new();
    let mut current_file: Option<String> = None;
    let mut idx = 0usize;
    while idx < lines.len() {
        let trimmed = lines[idx].trim();
        if let Some(file) = trimmed.strip_prefix("FAIL ") {
            let f = file.split_whitespace().next().unwrap_or("").trim();
            if !f.is_empty() {
                current_file = Some(f.to_string());
            }
            idx += 1;
            continue;
        }
        if let Some(test_name) = trimmed.strip_prefix("● ") {
            let full_name = match &current_file {
                Some(file) => format!("{file} > {}", test_name.trim()),
                None => test_name.trim().to_string(),
            };
            let mut location: Option<String> = None;
            let mut details: Vec<String> = Vec::new();
            let mut omitted = 0usize;
            let mut cursor = idx + 1;
            while cursor < lines.len() {
                let nt = lines[cursor].trim();
                if nt.starts_with("● ")
                    || nt.starts_with("FAIL ")
                    || nt.starts_with("PASS ")
                    || nt.starts_with("Test Suites:")
                    || nt.starts_with("Summary of all failing tests")
                {
                    break;
                }
                if nt.is_empty() || is_jest_codeframe_line(nt) {
                    omitted += 1;
                    cursor += 1;
                    continue;
                }
                if let Some(loc) = extract_at_location(nt) {
                    if location.is_none() {
                        location = Some(loc);
                    } else {
                        omitted += 1;
                    }
                    cursor += 1;
                    continue;
                }
                if nt.starts_with("at ") {
                    omitted += 1;
                    cursor += 1;
                    continue;
                }
                if details.len() < 4 {
                    details.push(nt.to_string());
                } else {
                    omitted += 1;
                }
                cursor += 1;
            }
            failures.push(TestFailure {
                name: full_name,
                location,
                details,
                omitted_lines: omitted,
            });
            idx = cursor;
            continue;
        }
        if trimmed.starts_with("Summary of all failing tests") {
            break;
        }
        idx += 1;
    }

    if failures.len() != counts.tests_failed {
        return TransformResponse::keep(
            &request.filter,
            format!(
                "jest-failure-count-mismatch:summary={},parsed={}",
                counts.tests_failed,
                failures.len()
            ),
        );
    }

    let out = render_failures_section(&header, counts.tests_failed, &failures);
    let names: Vec<String> = failures.iter().map(|f| f.name.clone()).collect();
    let omitted_total: usize = failures.iter().map(|f| f.omitted_lines).sum();
    finish_replace(
        request,
        out,
        String::new(),
        json!({
            "suitesFailed": counts.suites_failed,
            "suitesTotal": counts.suites_total,
            "passed": counts.tests_passed,
            "failed": counts.tests_failed,
            "skipped": counts.tests_skipped,
            "failureNames": names,
        }),
        vec![LossItem {
            kind: "jest-codeframes-and-passing-suites".to_string(),
            count: omitted_total.max(counts.suites_passed),
            selector_hint: "test:<name>".to_string(),
        }],
    )
}

#[cfg(test)]
mod tests {
    use super::apply;
    use crate::protocol::{Decision, PROTOCOL_VERSION, TransformRequest};

    fn req(stderr: &str) -> TransformRequest {
        TransformRequest {
            protocol: PROTOCOL_VERSION,
            filter: "jest-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: String::new(),
            stderr: stderr.to_string(),
            exit_code: Some(1),
        }
    }

    #[test]
    fn compacts_jest_failures_preserving_all_names_and_assertions() {
        let mut raw = String::new();
        for i in 0..10 {
            raw.push_str(&format!("PASS src/mod_{i}.test.ts\n"));
        }
        raw.push_str(
            "FAIL src/math.test.ts\n\
              ● math › adds numbers\n\n\
                expect(received).toBe(expected)\n\
                Expected: 5\n\
                Received: 4\n\n\
                  10 | test('adds numbers', () => {\n\
                > 11 |   expect(2 + 2).toBe(5)\n\
                     |                 ^\n\
                  12 | })\n\n\
                  at Object.<anonymous> (src/math.test.ts:11:17)\n\
                  at Promise.then.completed (node_modules/jest-circus/build/utils.js:298:28)\n\n\
              ● math › divides safely\n\n\
                Error: division by zero\n\
                  at Object.<anonymous> (src/math.test.ts:24:11)\n\n\
            Test Suites: 1 failed, 10 passed, 11 total\n\
            Tests:       2 failed, 48 passed, 50 total\n\
            Snapshots:   0 total\n\
            Time:        1.842 s\n",
        );
        let res = apply(&req(&raw));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("jest: 2 failed, 48 passed (11 suites) in 1.842 s"));
        assert!(out.contains("src/math.test.ts > math › adds numbers (src/math.test.ts:11:17)"));
        assert!(out.contains("src/math.test.ts > math › divides safely (src/math.test.ts:24:11)"));
        assert!(out.contains("Expected: 5"));
    }
}
