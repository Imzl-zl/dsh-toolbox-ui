use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::test_report::{TestFailure, render_failures_section};
use crate::primitives::text::{combine_streams, finish_replace, parse_usize_prefix};
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

fn try_playwright(request: &TransformRequest, lines: &[&str]) -> Option<TransformResponse> {
    let has_pw_banner = lines.iter().any(|l| {
        let t = l.trim();
        (t.starts_with("Running ") && t.contains(" test") && t.contains(" worker"))
            || (t.contains("] › ") && t.contains(':'))
    });
    if !has_pw_banner {
        return None;
    }

    let mut failed = 0usize;
    let mut passed = 0usize;
    let mut skipped = 0usize;
    let mut flaky = 0usize;
    let mut saw_summary = false;
    let mut in_tail_summary = false;

    for &line in lines.iter().rev() {
        let t = line.trim();
        if t.is_empty() {
            if in_tail_summary {
                break;
            }
            continue;
        }
        if let Some((num, after)) = parse_usize_prefix(t) {
            let mut words = after.split_whitespace();
            let word = words.next().unwrap_or("");
            let tail_ok = match words.next() {
                None => true,
                Some(next_w) => next_w.starts_with('(') && next_w.ends_with(')'),
            };
            if !tail_ok {
                if in_tail_summary {
                    break;
                }
                continue;
            }
            match word {
                "failed" => {
                    failed = num;
                    saw_summary = true;
                    in_tail_summary = true;
                }
                "passed" => {
                    passed = num;
                    saw_summary = true;
                    in_tail_summary = true;
                }
                "skipped" => {
                    skipped = num;
                    saw_summary = true;
                    in_tail_summary = true;
                }
                "flaky" => {
                    flaky = num;
                    saw_summary = true;
                    in_tail_summary = true;
                }
                _ => {
                    if in_tail_summary {
                        break;
                    }
                }
            }
        } else if in_tail_summary {
            break;
        }
    }
    if !saw_summary {
        return None;
    }

    let mut parts = Vec::new();
    if failed > 0 {
        parts.push(format!("{failed} failed"));
    }
    parts.push(format!("{passed} passed"));
    if flaky > 0 {
        parts.push(format!("{flaky} flaky"));
    }
    if skipped > 0 {
        parts.push(format!("{skipped} skipped"));
    }
    let header = format!("playwright: {}", parts.join(", "));

    if failed == 0 {
        return Some(finish_replace(
            request,
            format!("{header}\n"),
            String::new(),
            json!({ "runner": "playwright", "passed": passed, "failed": 0, "skipped": skipped, "flaky": flaky }),
            vec![LossItem {
                kind: "playwright-passing-lines".to_string(),
                count: passed,
                selector_hint: "lines:1:120".to_string(),
            }],
        ));
    }

    let mut failures: Vec<TestFailure> = Vec::new();
    let mut idx = 0usize;
    while idx < lines.len() {
        let t = lines[idx].trim();
        if let Some((_, after_num)) = parse_usize_prefix(t) {
            if let Some(rest) = after_num.strip_prefix(") ") {
                if rest.contains("›") && rest.starts_with('[') {
                    let name = rest.trim().to_string();
                    let mut details = Vec::new();
                    let mut omitted = 0usize;
                    let mut cursor = idx + 1;
                    while cursor < lines.len() {
                        let nt = lines[cursor].trim();
                        if let Some((_, af)) = parse_usize_prefix(nt) {
                            if af.starts_with(") [") || af.trim_start().starts_with("failed") || af.trim_start().starts_with("passed") {
                                break;
                            }
                        }
                        if nt.is_empty() || nt.starts_with("at ") && nt.contains("node_modules") {
                            omitted += 1;
                            cursor += 1;
                            continue;
                        }
                        if nt.starts_with("Error:")
                            || nt.starts_with("TimeoutError:")
                            || nt.starts_with("Expected:")
                            || nt.starts_with("Received:")
                            || nt.starts_with("Locator:")
                            || nt.starts_with("Call log:")
                            || nt.starts_with("attachment #")
                            || nt.starts_with("npx playwright show-trace")
                        {
                            if details.len() < 4 {
                                details.push(nt.to_string());
                            } else {
                                omitted += 1;
                            }
                        } else {
                            omitted += 1;
                        }
                        cursor += 1;
                    }
                    failures.push(TestFailure {
                        name,
                        location: None,
                        details,
                        omitted_lines: omitted,
                    });
                    idx = cursor;
                    continue;
                }
            }
        }
        idx += 1;
    }

    if failures.len() != failed {
        return Some(TransformResponse::keep(
            &request.filter,
            format!("playwright-failure-count-mismatch:summary={failed},parsed={}", failures.len()),
        ));
    }

    let out = render_failures_section(&header, failed, &failures);
    let names: Vec<String> = failures.iter().map(|f| f.name.clone()).collect();
    Some(finish_replace(
        request,
        out,
        String::new(),
        json!({ "runner": "playwright", "passed": passed, "failed": failed, "skipped": skipped, "failureNames": names }),
        vec![LossItem {
            kind: "playwright-codeframes-and-progress".to_string(),
            count: passed,
            selector_hint: "test:<name>".to_string(),
        }],
    ))
}

fn try_mocha(request: &TransformRequest, lines: &[&str]) -> Option<TransformResponse> {
    let mut passing = 0usize;
    let mut failing = 0usize;
    let mut pending = 0usize;
    let mut saw_passing = false;
    let mut fail_section_start: Option<usize> = None;

    for (idx, &line) in lines.iter().enumerate() {
        let t = line.trim();
        if let Some((num, after)) = parse_usize_prefix(t) {
            let mut words = after.split_whitespace();
            let word = words.next().unwrap_or("");
            let rest_ok = match words.next() {
                None => true,
                Some(w) => w.starts_with('(') && w.ends_with(')') && words.next().is_none(),
            };
            if !rest_ok {
                continue;
            }
            match word {
                "passing" => {
                    passing = num;
                    saw_passing = true;
                }
                "failing" => {
                    failing = num;
                    fail_section_start = Some(idx + 1);
                }
                "pending" => pending = num,
                _ => {}
            }
        }
    }
    if !saw_passing {
        return None;
    }

    let mut parts = Vec::new();
    if failing > 0 {
        parts.push(format!("{failing} failing"));
    }
    parts.push(format!("{passing} passing"));
    if pending > 0 {
        parts.push(format!("{pending} pending"));
    }
    let header = format!("mocha: {}", parts.join(", "));

    if failing == 0 {
        return Some(finish_replace(
            request,
            format!("{header}\n"),
            String::new(),
            json!({ "runner": "mocha", "passed": passing, "failed": 0, "pending": pending }),
            vec![LossItem {
                kind: "mocha-passing-spec-tree".to_string(),
                count: passing,
                selector_hint: "lines:1:120".to_string(),
            }],
        ));
    }

    let start = fail_section_start?;
    let mut failures: Vec<TestFailure> = Vec::new();
    let mut idx = start;
    while idx < lines.len() {
        let t = lines[idx].trim();
        if let Some((_, after)) = parse_usize_prefix(t) {
            if let Some(title) = after.strip_prefix(") ") {
                let mut name = title.trim().to_string();
                let mut location = None;
                let mut details = Vec::new();
                let mut omitted = 0usize;
                let mut cursor = idx + 1;
                if cursor < lines.len() {
                    let next_t = lines[cursor].trim();
                    if next_t.ends_with(':') && !next_t.contains("Error:") {
                        name = format!("{name} > {}", next_t.trim_end_matches(':'));
                        cursor += 1;
                    }
                }
                while cursor < lines.len() {
                    let nt = lines[cursor].trim();
                    if let Some((_, af)) = parse_usize_prefix(nt) {
                        if af.starts_with(") ") {
                            break;
                        }
                    }
                    if nt.is_empty() {
                        cursor += 1;
                        continue;
                    }
                    if let Some(rest) = nt.strip_prefix("at ") {
                        if !rest.contains("node_modules") && !rest.contains("node:internal") && location.is_none() {
                            location = Some(rest.to_string());
                        } else {
                            omitted += 1;
                        }
                    } else if details.len() < 3 {
                        details.push(nt.to_string());
                    } else {
                        omitted += 1;
                    }
                    cursor += 1;
                }
                failures.push(TestFailure {
                    name,
                    location,
                    details,
                    omitted_lines: omitted,
                });
                idx = cursor;
                continue;
            }
        }
        idx += 1;
    }

    if failures.len() != failing {
        return Some(TransformResponse::keep(
            &request.filter,
            format!("mocha-failure-count-mismatch:summary={failing},parsed={}", failures.len()),
        ));
    }

    let out = render_failures_section(&header, failing, &failures);
    let names: Vec<String> = failures.iter().map(|f| f.name.clone()).collect();
    Some(finish_replace(
        request,
        out,
        String::new(),
        json!({ "runner": "mocha", "passed": passing, "failed": failing, "pending": pending, "failureNames": names }),
        vec![LossItem {
            kind: "mocha-stack-and-passing-tree".to_string(),
            count: passing,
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

    if let Some(res) = try_playwright(request, &lines) {
        return res;
    }
    if let Some(res) = try_mocha(request, &lines) {
        return res;
    }
    TransformResponse::keep(&request.filter, "unrecognized-e2e-test-output")
}

#[cfg(test)]
mod tests {
    use super::apply;
    use crate::protocol::{Decision, PROTOCOL_VERSION, TransformRequest};

    fn req(stdout: &str) -> TransformRequest {
        TransformRequest {
            protocol: PROTOCOL_VERSION,
            filter: "js-e2e-test-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: stdout.to_string(),
            stderr: String::new(),
            exit_code: Some(1),
        }
    }

    #[test]
    fn compacts_playwright_failures_and_preserves_every_case() {
        let mut raw = String::from("Running 14 tests using 4 workers\n");
        for i in 0..12 {
            raw.push_str(&format!("  ✓  {i} [chromium] › e2e/home.spec.ts:10:5 › loads card {i} (120ms)\n"));
        }
        raw.push_str(
            "  1) [chromium] › e2e/login.spec.ts:14:5 › redirects after login ─────────\n\n\
                Error: expect(page).toHaveURL(expected)\n\
                Expected: \"https://app.local/dashboard\"\n\
                Received: \"https://app.local/login\"\n\
                  12 |   await page.click('button')\n\
                  13 |   await expect(page).toHaveURL('/dashboard')\n\
                at node_modules/@playwright/test/lib/index.js:12:3\n\n\
              2) [chromium] › e2e/cart.spec.ts:31:5 › updates total ─────────\n\n\
                TimeoutError: locator.click: Timeout 5000ms exceeded.\n\
                Locator: getByRole('button', { name: 'Checkout' })\n\n\
              2 failed\n\
              12 passed (4.2s)\n",
        );
        let res = apply(&req(&raw));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("playwright: 2 failed, 12 passed"));
        assert!(out.contains("[chromium] › e2e/login.spec.ts:14:5 › redirects after login"));
        assert!(out.contains("[chromium] › e2e/cart.spec.ts:31:5 › updates total"));
    }

    #[test]
    fn compacts_mocha_failures_and_passing_tree() {
        let mut raw = String::from("  API suite\n");
        for i in 0..12 {
            raw.push_str(&format!("    ✔ handles endpoint {i} (4ms)\n"));
        }
        raw.push_str(
            "    1) rejects invalid token\n\n\
              12 passing (94ms)\n\
              1 failing\n\n\
              1) API suite\n\
                   rejects invalid token:\n\
                 AssertionError: expected 200 to equal 401\n\
                  at Context.<anonymous> (test/api.spec.js:42:14)\n\
                  at processImmediate (node:internal/timers:483:21)\n",
        );
        let res = apply(&req(&raw));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("mocha: 1 failing, 12 passing"));
        assert!(out.contains("API suite > rejects invalid token"));
        assert!(out.contains("AssertionError: expected 200 to equal 401"));
    }
}
