use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::test_report::{TestFailure, render_failures_section};
use crate::primitives::text::finish_replace;
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

fn parse_status_test_name(rest: &str) -> Option<String> {
    let name = rest.split_whitespace().next()?;
    if name.is_empty() { None } else { Some(name.to_string()) }
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    if request.stdout.trim().is_empty() {
        return TransformResponse::keep(&request.filter, "empty-stdout");
    }
    let clean = clean_terminal_text(&request.stdout);
    let lines: Vec<&str> = clean.lines().collect();

    if lines.iter().any(|line| {
        let t = line.trim();
        t.contains("[build failed]") || t.contains("[setup failed]") || t.starts_with("panic:")
    }) {
        return TransformResponse::keep(&request.filter, "go-build-or-panic-preserved");
    }

    let mut ok_pkgs = 0usize;
    let mut no_test_pkgs = 0usize;
    let mut failed_pkgs: Vec<String> = Vec::new();
    let mut passed_tests = 0usize;
    let mut skipped_tests = 0usize;
    let mut failures: Vec<TestFailure> = Vec::new();

    let mut active_run_name: Option<String> = None;
    let mut pending_logs: Vec<String> = Vec::new();
    let mut attach_to_last_failure = false;

    for &line in &lines {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("=== RUN") {
            active_run_name = parse_status_test_name(rest.trim());
            pending_logs.clear();
            attach_to_last_failure = false;
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("--- PASS:") {
            if parse_status_test_name(rest.trim()).is_some() {
                passed_tests += 1;
            }
            active_run_name = None;
            pending_logs.clear();
            attach_to_last_failure = false;
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("--- SKIP:") {
            if parse_status_test_name(rest.trim()).is_some() {
                skipped_tests += 1;
            }
            active_run_name = None;
            pending_logs.clear();
            attach_to_last_failure = false;
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("--- FAIL:") {
            if let Some(name) = parse_status_test_name(rest.trim()) {
                let mut details = Vec::new();
                let mut omitted = 0usize;
                if active_run_name.as_deref() == Some(name.as_str()) {
                    for log in &pending_logs {
                        if details.len() < 3 {
                            details.push(log.clone());
                        } else {
                            omitted += 1;
                        }
                    }
                }
                failures.push(TestFailure {
                    name,
                    location: None,
                    details,
                    omitted_lines: omitted,
                });
                attach_to_last_failure = true;
            }
            active_run_name = None;
            pending_logs.clear();
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("ok\t").or_else(|| trimmed.strip_prefix("ok  \t")) {
            if rest.split_whitespace().next().is_some() {
                ok_pkgs += 1;
            }
            attach_to_last_failure = false;
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("?\t").or_else(|| trimmed.strip_prefix("?   \t")) {
            if rest.split_whitespace().next().is_some() {
                no_test_pkgs += 1;
            }
            attach_to_last_failure = false;
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("FAIL\t") {
            if let Some(pkg) = rest.split_whitespace().next() {
                failed_pkgs.push(pkg.to_string());
            }
            attach_to_last_failure = false;
            continue;
        }
        if trimmed == "PASS" || trimmed == "FAIL" || trimmed.is_empty() {
            attach_to_last_failure = false;
            continue;
        }
        if line.starts_with("    ") || line.starts_with('\t') {
            if attach_to_last_failure {
                if let Some(last) = failures.last_mut() {
                    if last.details.len() < 3 {
                        last.details.push(trimmed.to_string());
                    } else {
                        last.omitted_lines += 1;
                    }
                }
            } else if active_run_name.is_some() {
                pending_logs.push(trimmed.to_string());
            }
        }
    }

    let total_pkgs = ok_pkgs + no_test_pkgs + failed_pkgs.len();
    if total_pkgs == 0 {
        return TransformResponse::keep(&request.filter, "missing-go-test-package-summary");
    }

    if failed_pkgs.is_empty() && failures.is_empty() {
        let mut parts = vec![format!("{ok_pkgs} packages passed")];
        if passed_tests > 0 {
            parts.push(format!("{passed_tests} tests passed"));
        }
        if skipped_tests > 0 {
            parts.push(format!("{skipped_tests} skipped"));
        }
        if no_test_pkgs > 0 {
            parts.push(format!("{no_test_pkgs} no-test"));
        }
        let rendered = format!("go-test: {}\n", parts.join(", "));
        return finish_replace(
            request,
            rendered,
            request.stderr.clone(),
            json!({
                "okPackages": ok_pkgs,
                "failedPackages": 0,
                "noTestPackages": no_test_pkgs,
                "passedTests": passed_tests,
                "skippedTests": skipped_tests,
            }),
            vec![LossItem {
                kind: "passing-test-progress".to_string(),
                count: passed_tests.max(ok_pkgs),
                selector_hint: "lines:1:200".to_string(),
            }],
        );
    }

    if !failed_pkgs.is_empty() && failures.is_empty() {
        return TransformResponse::keep(&request.filter, "package-failure-without-test-cases");
    }

    let header = format!(
        "go-test: {} failed ({} failed / {} passed packages)",
        failures.len(),
        failed_pkgs.len(),
        ok_pkgs
    );
    let mut out = render_failures_section(&header, failures.len(), &failures);
    if !failed_pkgs.is_empty() {
        out.push_str(&format!("FAILED PACKAGES: {}\n", failed_pkgs.join(", ")));
    }
    let names: Vec<String> = failures.iter().map(|f| f.name.clone()).collect();
    let total_omitted: usize = failures.iter().map(|f| f.omitted_lines).sum();

    finish_replace(
        request,
        out,
        request.stderr.clone(),
        json!({
            "okPackages": ok_pkgs,
            "failedPackages": failed_pkgs,
            "passedTests": passed_tests,
            "failedTests": failures.len(),
            "failureNames": names,
        }),
        vec![LossItem {
            kind: "passing-test-and-verbose-logs".to_string(),
            count: total_omitted.max(passed_tests),
            selector_hint: "test:<name>".to_string(),
        }],
    )
}

#[cfg(test)]
mod tests {
    use super::apply;
    use crate::protocol::{Decision, PROTOCOL_VERSION, TransformRequest};

    fn req(stdout: &str, exit_code: i32) -> TransformRequest {
        TransformRequest {
            protocol: PROTOCOL_VERSION,
            filter: "go-test-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: stdout.to_string(),
            stderr: String::new(),
            exit_code: Some(exit_code),
        }
    }

    #[test]
    fn compacts_verbose_go_test_with_failures() {
        let mut raw = String::new();
        for i in 0..15 {
            raw.push_str(&format!("=== RUN   TestPass{i}\n--- PASS: TestPass{i} (0.00s)\n"));
        }
        raw.push_str(
            concat!(
                "=== RUN   TestFailAlpha\n",
                "    sample_test.go:5: expected 42 got 7\n",
                "--- FAIL: TestFailAlpha (0.00s)\n",
                "=== RUN   TestFailBeta\n",
                "    sample_test.go:6: boom in beta\n",
                "--- FAIL: TestFailBeta (0.00s)\n",
                "FAIL\n",
                "FAIL\texample.com/sample\t0.554s\n",
                "FAIL\n"
            ),
        );
        let res = apply(&req(&raw, 1));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("TestFailAlpha"));
        assert!(out.contains("expected 42 got 7"));
        assert!(out.contains("TestFailBeta"));
        assert!(out.contains("boom in beta"));
        assert!(out.contains("example.com/sample"));
        assert!(out.len() < raw.len());
    }

    #[test]
    fn keeps_raw_on_build_failed() {
        let raw = "# example.com/sample\n./main.go:4:2: undefined: x\nFAIL\texample.com/sample [build failed]\n";
        let res = apply(&req(raw, 1));
        assert_eq!(res.decision, Decision::Keep);
    }
}
