use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::test_report::{TestFailure, render_failures_section};
use crate::primitives::text::{combine_streams, finish_replace, parse_usize_prefix};
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

fn parse_maven_results_line(line: &str) -> Option<(usize, usize, usize, usize)> {
    // [ERROR] Tests run: 24, Failures: 2, Errors: 1, Skipped: 1
    let trimmed = line.trim();
    let body = trimmed
        .strip_prefix("[INFO]")
        .or_else(|| trimmed.strip_prefix("[ERROR]"))
        .or_else(|| trimmed.strip_prefix("[WARNING]"))
        .unwrap_or(trimmed)
        .trim();
    if !body.starts_with("Tests run:") {
        return None;
    }
    if body.contains("-- in ") {
        // Per-class line, not final summary
        return None;
    }
    let mut run = None;
    let mut failures = 0usize;
    let mut errors = 0usize;
    let mut skipped = 0usize;
    for seg in body.split(',') {
        let Some((k, v)) = seg.split_once(':') else { continue };
        let Ok(num) = v.trim().split_whitespace().next().unwrap_or("").parse::<usize>() else { continue };
        match k.trim() {
            "Tests run" => run = Some(num),
            "Failures" => failures = num,
            "Errors" => errors = num,
            "Skipped" => skipped = num,
            _ => {}
        }
    }
    Some((run?, failures, errors, skipped))
}

fn try_maven(request: &TransformRequest, lines: &[&str]) -> Option<TransformResponse> {
    let mut result_starts: Vec<usize> = Vec::new();
    for (idx, &line) in lines.iter().enumerate() {
        let t = line.trim();
        if t == "[INFO] Results:" || t == "Results:" {
            result_starts.push(idx);
        }
    }
    if result_starts.is_empty() {
        return None;
    }
    let mut run = 0usize;
    let mut fail_cnt = 0usize;
    let mut err_cnt = 0usize;
    let mut skipped = 0usize;
    let mut parsed_sections = 0usize;
    let mut failures: Vec<TestFailure> = Vec::new();

    for (sec_i, &start) in result_starts.iter().enumerate() {
        let end = result_starts.get(sec_i + 1).copied().unwrap_or(lines.len());
        let mut section_summary = None;
        let mut in_section = false;
        for &line in &lines[start..end] {
            if let Some(parsed) = parse_maven_results_line(line) {
                section_summary = Some(parsed);
                in_section = false;
                continue;
            }
            let t = line.trim();
            let body = t
                .strip_prefix("[ERROR]")
                .or_else(|| t.strip_prefix("[INFO]"))
                .unwrap_or(t)
                .trim();
            if body == "Failures:" || body == "Errors:" {
                in_section = true;
                continue;
            }
            if body.is_empty() || body.starts_with("Tests run:") || body.starts_with("BUILD ") || body.starts_with("---") {
                in_section = false;
                continue;
            }
            if in_section {
                let (name, detail) = match body.split_once(' ') {
                    Some((n, d)) => (n.trim().to_string(), vec![d.trim().to_string()]),
                    None => (body.to_string(), Vec::new()),
                };
                failures.push(TestFailure {
                    name,
                    location: None,
                    details: detail,
                    omitted_lines: 0,
                });
            }
        }
        if let Some((r, f, e, s)) = section_summary {
            parsed_sections += 1;
            run += r;
            fail_cnt += f;
            err_cnt += e;
            skipped += s;
        }
    }
    if parsed_sections == 0 {
        return None;
    }
    let total_bad = fail_cnt + err_cnt;
    let passed = run.saturating_sub(total_bad + skipped);
    let header = format!(
        "maven-test: {total_bad} failed ({fail_cnt} failures, {err_cnt} errors), {passed} passed, {skipped} skipped ({run} run)"
    );

    if total_bad == 0 {
        return Some(finish_replace(
            request,
            format!("maven-test: {passed} passed, {skipped} skipped ({run} run)\n"),
            request.stderr.clone(),
            json!({ "runner": "maven", "run": run, "passed": passed, "failed": 0, "skipped": skipped }),
            vec![LossItem {
                kind: "maven-build-and-passing-classes".to_string(),
                count: run.max(1),
                selector_hint: "lines:1:120".to_string(),
            }],
        ));
    }

    if failures.len() != total_bad {
        return Some(TransformResponse::keep(
            &request.filter,
            format!("maven-failure-count-mismatch:summary={total_bad},parsed={}", failures.len()),
        ));
    }

    let out = render_failures_section(&header, total_bad, &failures);
    let names: Vec<String> = failures.iter().map(|f| f.name.clone()).collect();
    Some(finish_replace(
        request,
        out,
        request.stderr.clone(),
        json!({ "runner": "maven", "run": run, "passed": passed, "failed": total_bad, "skipped": skipped, "failureNames": names }),
        vec![LossItem {
            kind: "maven-logs-and-stacktraces".to_string(),
            count: lines.len().saturating_sub(failures.len()),
            selector_hint: "test:<name>".to_string(),
        }],
    ))
}

fn try_gradle(request: &TransformRequest, lines: &[&str]) -> Option<TransformResponse> {
    let has_gradle = lines.iter().any(|l| {
        let t = l.trim();
        t.starts_with("> Task :") || t.starts_with("BUILD SUCCESSFUL in ") || t.starts_with("BUILD FAILED in ")
    });
    if !has_gradle {
        return None;
    }

    let mut total_completed: Option<usize> = None;
    let mut total_failed: Option<usize> = None;
    let mut build_line: Option<String> = None;
    let mut failures: Vec<TestFailure> = Vec::new();

    let mut idx = 0usize;
    while idx < lines.len() {
        let t = lines[idx].trim();
        if t.starts_with("BUILD SUCCESSFUL") || t.starts_with("BUILD FAILED") {
            build_line = Some(t.to_string());
        }
        if let Some((completed, after)) = parse_usize_prefix(t) {
            if let Some(rest) = after
                .trim_start()
                .strip_prefix("tests completed,")
                .or_else(|| after.trim_start().strip_prefix("test completed,"))
            {
                if let Some((f, after_f)) = parse_usize_prefix(rest) {
                    if after_f.trim_start().starts_with("failed") {
                        total_completed = Some(total_completed.unwrap_or(0) + completed);
                        total_failed = Some(total_failed.unwrap_or(0) + f);
                    }
                }
            }
        }
        if t.contains(" > ") && t.ends_with(" FAILED") {
            let name = t.trim_end_matches(" FAILED").trim().to_string();
            let mut details = Vec::new();
            let mut cursor = idx + 1;
            while cursor < lines.len() {
                let nt = lines[cursor].trim();
                if nt.is_empty()
                    || (nt.contains(" > ") && nt.ends_with(" FAILED"))
                    || nt.starts_with("> Task :")
                    || nt.starts_with("FAILURE:")
                    || nt.contains("tests completed,")
                {
                    break;
                }
                if details.len() < 3 {
                    details.push(nt.to_string());
                }
                cursor += 1;
            }
            failures.push(TestFailure {
                name,
                location: None,
                details,
                omitted_lines: 0,
            });
            idx = cursor;
            continue;
        }
        idx += 1;
    }

    let build = build_line?;
    if build.starts_with("BUILD SUCCESSFUL") && failures.is_empty() {
        let task_count = lines.iter().filter(|l| l.trim().starts_with("> Task :")).count();
        if task_count < 2 {
            return None;
        }
        return Some(finish_replace(
            request,
            format!("gradle: {build} ({task_count} tasks)\n"),
            request.stderr.clone(),
            json!({ "runner": "gradle", "tasks": task_count, "failed": 0 }),
            vec![LossItem {
                kind: "gradle-task-progress".to_string(),
                count: task_count,
                selector_hint: "lines:1:120".to_string(),
            }],
        ));
    }

    if failures.is_empty() {
        return None;
    }
    let Some(expected_failed) = total_failed else {
        return Some(TransformResponse::keep(&request.filter, "missing-gradle-failure-count"));
    };
    if expected_failed != failures.len() {
        return Some(TransformResponse::keep(
            &request.filter,
            format!("gradle-failure-count-mismatch:summary={expected_failed},parsed={}", failures.len()),
        ));
    }
    let header = match total_completed {
        Some(c) => format!("gradle-test: {expected_failed} failed ({c} completed) — {build}"),
        None => format!("gradle-test: {expected_failed} failed — {build}"),
    };
    let out = render_failures_section(&header, expected_failed, &failures);
    let names: Vec<String> = failures.iter().map(|f| f.name.clone()).collect();
    Some(finish_replace(
        request,
        out,
        request.stderr.clone(),
        json!({ "runner": "gradle", "completed": total_completed, "failed": expected_failed, "failureNames": names }),
        vec![LossItem {
            kind: "gradle-task-logs".to_string(),
            count: lines.len().saturating_sub(failures.len()),
            selector_hint: "test:<name>".to_string(),
        }],
    ))
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    let Some(combined) = combine_streams(request) else {
        return TransformResponse::keep(&request.filter, "empty-output");
    };
    let clean = clean_terminal_text(&combined);
    let lines: Vec<&str> = clean.lines().collect();

    if let Some(res) = try_maven(request, &lines) {
        return res;
    }
    if let Some(res) = try_gradle(request, &lines) {
        return res;
    }
    TransformResponse::keep(&request.filter, "unrecognized-jvm-test-output")
}

#[cfg(test)]
mod tests {
    use super::apply;
    use crate::protocol::{Decision, PROTOCOL_VERSION, TransformRequest};

    fn req(stdout: &str) -> TransformRequest {
        TransformRequest {
            protocol: PROTOCOL_VERSION,
            filter: "jvm-test-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: stdout.to_string(),
            stderr: String::new(),
            exit_code: Some(1),
        }
    }

    #[test]
    fn compacts_maven_surefire_results_preserving_failures_and_errors() {
        let mut raw = String::from("[INFO] Scanning for projects...\n[INFO] --- surefire:3.2.5:test ---\n");
        for i in 0..8 {
            raw.push_str(&format!("[INFO] Running com.acme.Service{i}Test\n[INFO] Tests run: 4, Failures: 0, Errors: 0, Skipped: 0 -- in com.acme.Service{i}Test\n"));
        }
        raw.push_str(
            "[INFO] Results:\n\
             [ERROR] Failures:\n\
             [ERROR]   MathTest.adds:19 expected: <5> but was: <4>\n\
             [ERROR] Errors:\n\
             [ERROR]   AuthTest.token:42 NullPointerException: missing key\n\
             [ERROR] Tests run: 34, Failures: 1, Errors: 1, Skipped: 0\n\
             [INFO] BUILD FAILURE\n",
        );
        let res = apply(&req(&raw));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("maven-test: 2 failed (1 failures, 1 errors), 32 passed, 0 skipped (34 run)"));
        assert!(out.contains("MathTest.adds:19"));
        assert!(out.contains("AuthTest.token:42"));
    }

    #[test]
    fn compacts_gradle_test_failures() {
        let raw = "\
> Task :compileJava UP-TO-DATE\n\
> Task :processResources NO-SOURCE\n\
> Task :classes UP-TO-DATE\n\
> Task :compileTestJava UP-TO-DATE\n\
> Task :test\n\n\
com.acme.OrderTest > calculatesTotal() FAILED\n\
    org.opentest4j.AssertionFailedError at OrderTest.java:28\n\n\
com.acme.OrderTest > appliesCoupon() FAILED\n\
    java.lang.IllegalArgumentException at OrderTest.java:41\n\n\
18 tests completed, 2 failed\n\
> Task :test FAILED\n\
BUILD FAILED in 3s\n";
        let res = apply(&req(raw));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("gradle-test: 2 failed (18 completed)"));
        assert!(out.contains("com.acme.OrderTest > calculatesTotal()"));
        assert!(out.contains("com.acme.OrderTest > appliesCoupon()"));
    }
}
