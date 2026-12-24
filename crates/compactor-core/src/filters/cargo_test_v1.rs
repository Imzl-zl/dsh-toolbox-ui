use std::collections::HashMap;

use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::test_report::{TestFailure, render_failures_section};
use crate::primitives::text::finish_replace;
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

#[derive(Debug, Default)]
struct CargoTestTotals {
    suites: usize,
    passed: usize,
    failed: usize,
    ignored: usize,
    measured: usize,
    filtered: usize,
}

fn parse_result_line(line: &str) -> Option<(usize, usize, usize, usize, usize)> {
    let trimmed = line.trim();
    let rest = trimmed
        .strip_prefix("test result: ok.")
        .or_else(|| trimmed.strip_prefix("test result: FAILED."))?;
    let mut passed = None;
    let mut failed = None;
    let mut ignored = 0usize;
    let mut measured = 0usize;
    let mut filtered = 0usize;

    for seg in rest.split(';') {
        let mut parts = seg.split_whitespace();
        let Some(first) = parts.next() else { continue };
        let Ok(num) = first.parse::<usize>() else { continue };
        let Some(label) = parts.next() else { continue };
        match label {
            "passed" => passed = Some(num),
            "failed" => failed = Some(num),
            "ignored" => ignored = num,
            "measured" => measured = num,
            "filtered" => filtered = num,
            _ => {}
        }
    }
    Some((passed?, failed?, ignored, measured, filtered))
}

fn parse_stdout_blocks(lines: &[&str]) -> HashMap<String, (Option<String>, Vec<String>, usize)> {
    let mut map = HashMap::new();
    let mut current_name: Option<String> = None;
    let mut current_body: Vec<&str> = Vec::new();

    let flush = |name: String, body: &[&str], out: &mut HashMap<String, (Option<String>, Vec<String>, usize)>| {
        let mut location: Option<String> = None;
        let mut details: Vec<String> = Vec::new();
        let mut total_non_empty = 0usize;
        for &line in body {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            total_non_empty += 1;
            if trimmed.starts_with("note: run with `RUST_BACKTRACE=1`") {
                continue;
            }
            if let Some(pos) = trimmed.find("panicked at ") {
                let after = trimmed[pos + "panicked at ".len()..].trim_end_matches(':').trim();
                if !after.is_empty() && location.is_none() {
                    location = Some(after.to_string());
                }
                continue;
            }
            if details.len() < 4 {
                details.push(trimmed.to_string());
            }
        }
        let kept = details.len() + usize::from(location.is_some());
        out.insert(name, (location, details, total_non_empty.saturating_sub(kept)));
    };

    for &line in lines {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("---- ") {
            if let Some(name) = rest.strip_suffix(" stdout ----") {
                if let Some(prev) = current_name.take() {
                    flush(prev, &current_body, &mut map);
                    current_body.clear();
                }
                current_name = Some(name.trim().to_string());
                continue;
            }
        }
        if trimmed == "failures:" || trimmed.starts_with("test result:") {
            if let Some(prev) = current_name.take() {
                flush(prev, &current_body, &mut map);
                current_body.clear();
            }
            continue;
        }
        if current_name.is_some() {
            current_body.push(line);
        }
    }
    if let Some(prev) = current_name.take() {
        flush(prev, &current_body, &mut map);
    }
    map
}

fn is_cargo_progress_line(trimmed: &str) -> bool {
    if trimmed.is_empty() {
        return true;
    }
    for prefix in [
        "Compiling ",
        "Checking ",
        "Downloading ",
        "Downloaded ",
        "Updating ",
        "Locking ",
        "Fresh ",
        "Blocking waiting for file lock",
        "Finished ",
        "Running ",
        "Doc-tests ",
        "error: test failed",
    ] {
        if trimmed.starts_with(prefix) {
            return true;
        }
    }
    false
}

fn compact_cargo_stderr(raw_stderr: &str) -> (String, usize) {
    let clean = clean_terminal_text(raw_stderr);
    if clean.trim().is_empty() {
        return (String::new(), 0);
    }
    let lines: Vec<&str> = clean.lines().collect();
    let has_diagnostics = lines.iter().any(|l| {
        let t = l.trim();
        t.starts_with("warning:") || t.starts_with("warning[") || t.starts_with("error[") || (t.starts_with("error:") && !t.starts_with("error: test failed"))
    });
    if has_diagnostics {
        // Never drop compiler warnings or errors.
        return (raw_stderr.to_string(), 0);
    }
    if !lines.iter().all(|l| is_cargo_progress_line(l.trim())) {
        return (raw_stderr.to_string(), 0);
    }
    let omitted = lines.iter().filter(|l| !l.trim().is_empty()).count();
    let finished = lines.iter().rev().find(|l| l.trim().starts_with("Finished ")).map(|l| l.trim());
    match finished {
        Some(line) => (format!("{line}\n"), omitted.saturating_sub(1)),
        None => (String::new(), omitted),
    }
}

fn format_header(totals: &CargoTestTotals) -> String {
    let mut parts = Vec::new();
    if totals.failed > 0 {
        parts.push(format!("{} failed", totals.failed));
    }
    if totals.passed > 0 || parts.is_empty() {
        parts.push(format!("{} passed", totals.passed));
    }
    if totals.ignored > 0 {
        parts.push(format!("{} ignored", totals.ignored));
    }
    if totals.filtered > 0 {
        parts.push(format!("{} filtered", totals.filtered));
    }
    format!("cargo-test: {} ({} suites)", parts.join(", "), totals.suites)
}

fn parse_nextest_summary(line: &str) -> Option<(usize, usize, usize, usize)> {
    // Summary [   0.412s] 48 tests run: 46 passed, 2 failed, 1 skipped
    let trimmed = line.trim();
    let rest = trimmed.strip_prefix("Summary [")?;
    let (_, after_bracket) = rest.split_once(']')?;
    let (run_part, counts_part) = after_bracket.split_once("tests run:")
        .or_else(|| after_bracket.split_once("test run:"))?;
    let total_run = run_part.trim().parse::<usize>().ok()?;
    let mut passed = 0usize;
    let mut failed = 0usize;
    let mut skipped = 0usize;
    for seg in counts_part.split(',') {
        let mut words = seg.split_whitespace();
        let Some(num_s) = words.next() else { continue };
        let Ok(num) = num_s.parse::<usize>() else { continue };
        let Some(label) = words.next() else { continue };
        match label {
            "passed" => passed = num,
            "failed" => failed = num,
            "skipped" => skipped = num,
            _ => {}
        }
    }
    Some((total_run, passed, failed, skipped))
}

fn try_apply_nextest(request: &TransformRequest, clean_out: &str, clean_err: &str) -> Option<TransformResponse> {
    let combined_lines: Vec<&str> = clean_err
        .lines()
        .chain(clean_out.lines())
        .collect();
    let summary = combined_lines
        .iter()
        .rev()
        .find_map(|line| parse_nextest_summary(line))?;
    let (total_run, passed, failed, skipped) = summary;
    let has_compiler_warnings = clean_err.lines().any(|l| {
        let t = l.trim();
        t.starts_with("warning:") || t.starts_with("warning[")
    });
    if has_compiler_warnings {
        return Some(TransformResponse::keep(&request.filter, "nextest-compiler-warnings-preserved"));
    }

    let mut header_parts = Vec::new();
    if failed > 0 {
        header_parts.push(format!("{failed} failed"));
    }
    header_parts.push(format!("{passed} passed"));
    if skipped > 0 {
        header_parts.push(format!("{skipped} skipped"));
    }
    let header = format!("cargo-nextest: {} ({total_run} run)", header_parts.join(", "));

    if failed == 0 {
        return Some(finish_replace(
            request,
            format!("{header}\n"),
            String::new(),
            json!({
                "runner": "nextest",
                "run": total_run,
                "passed": passed,
                "failed": 0,
                "skipped": skipped,
            }),
            vec![LossItem {
                kind: "nextest-passing-lines".to_string(),
                count: passed,
                selector_hint: "lines:1:200".to_string(),
            }],
        ));
    }

    let mut failures: Vec<TestFailure> = Vec::new();
    let mut idx = 0usize;
    while idx < combined_lines.len() {
        let trimmed = combined_lines[idx].trim();
        if let Some(after_fail) = trimmed.strip_prefix("FAIL [") {
            if let Some((_, name_raw)) = after_fail.split_once(']') {
                let name = name_raw.trim().to_string();
                if !name.is_empty() && !failures.iter().any(|f| f.name == name) {
                    let mut location = None;
                    let mut details = Vec::new();
                    let mut omitted = 0usize;
                    let mut cursor = idx + 1;
                    while cursor < combined_lines.len() {
                        let next_t = combined_lines[cursor].trim();
                        if next_t.starts_with("PASS [")
                            || next_t.starts_with("FAIL [")
                            || next_t.starts_with("SKIP [")
                            || next_t.starts_with("Summary [")
                            || next_t.starts_with("Cancelling")
                            || next_t.starts_with("error: test run failed")
                        {
                            break;
                        }
                        if !next_t.is_empty()
                            && !next_t.starts_with("--- STDOUT:")
                            && !next_t.starts_with("--- STDERR:")
                            && !next_t.starts_with("note: run with `RUST_BACKTRACE=1`")
                        {
                            if let Some(pos) = next_t.find("panicked at ") {
                                let loc = next_t[pos + "panicked at ".len()..].trim_end_matches(':').trim();
                                if !loc.is_empty() && location.is_none() {
                                    location = Some(loc.to_string());
                                }
                            } else if details.len() < 4 {
                                details.push(next_t.to_string());
                            } else {
                                omitted += 1;
                            }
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
        }
        idx += 1;
    }

    if failures.len() != failed {
        return Some(TransformResponse::keep(
            &request.filter,
            format!("nextest-failure-count-mismatch:summary={failed},parsed={}", failures.len()),
        ));
    }

    let out = render_failures_section(&header, failed, &failures);
    let names: Vec<String> = failures.iter().map(|f| f.name.clone()).collect();
    Some(finish_replace(
        request,
        out,
        String::new(),
        json!({
            "runner": "nextest",
            "run": total_run,
            "passed": passed,
            "failed": failed,
            "skipped": skipped,
            "failureNames": names,
        }),
        vec![LossItem {
            kind: "nextest-stdout-and-progress".to_string(),
            count: passed,
            selector_hint: "test:<name>".to_string(),
        }],
    ))
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    if request.stdout.trim().is_empty() && request.stderr.trim().is_empty() {
        return TransformResponse::keep(&request.filter, "empty-output");
    }
    let clean_out = clean_terminal_text(&request.stdout);
    let clean_err = clean_terminal_text(&request.stderr);
    if let Some(nextest_res) = try_apply_nextest(request, &clean_out, &clean_err) {
        return nextest_res;
    }
    if clean_out.trim().is_empty() {
        return TransformResponse::keep(&request.filter, "empty-stdout");
    }
    let lines: Vec<&str> = clean_out.lines().collect();

    let mut totals = CargoTestTotals::default();
    let mut failed_names: Vec<String> = Vec::new();

    for &line in &lines {
        let trimmed = line.trim();
        if let Some((p, f, ig, m, flt)) = parse_result_line(trimmed) {
            totals.suites += 1;
            totals.passed += p;
            totals.failed += f;
            totals.ignored += ig;
            totals.measured += m;
            totals.filtered += flt;
        } else if let Some(rest) = trimmed.strip_prefix("test ") {
            if let Some(name) = rest.strip_suffix(" ... FAILED") {
                let clean_name = name.trim();
                if !clean_name.is_empty() {
                    failed_names.push(clean_name.to_string());
                }
            }
        }
    }

    if totals.suites == 0 {
        return TransformResponse::keep(&request.filter, "missing-cargo-test-result");
    }

    let (new_stderr, stderr_omitted) = compact_cargo_stderr(&request.stderr);

    if totals.failed == 0 {
        let rendered = format!("{}\n", format_header(&totals));
        return finish_replace(
            request,
            rendered,
            new_stderr,
            json!({
                "suites": totals.suites,
                "passed": totals.passed,
                "failed": 0,
                "ignored": totals.ignored,
                "filtered": totals.filtered,
            }),
            vec![LossItem {
                kind: "passing-test-and-compile-progress".to_string(),
                count: totals.passed + stderr_omitted,
                selector_hint: "lines:1:200".to_string(),
            }],
        );
    }

    if failed_names.len() != totals.failed {
        return TransformResponse::keep(
            &request.filter,
            format!(
                "failure-count-mismatch:summary={},listed={}",
                totals.failed,
                failed_names.len()
            ),
        );
    }

    let stdout_blocks = parse_stdout_blocks(&lines);
    let mut failures = Vec::with_capacity(failed_names.len());
    let mut total_omitted = stderr_omitted;
    for name in &failed_names {
        if let Some((loc, details, omitted)) = stdout_blocks.get(name) {
            total_omitted += *omitted;
            failures.push(TestFailure {
                name: name.clone(),
                location: loc.clone(),
                details: details.clone(),
                omitted_lines: *omitted,
            });
        } else {
            failures.push(TestFailure {
                name: name.clone(),
                location: None,
                details: Vec::new(),
                omitted_lines: 0,
            });
        }
    }

    let out = render_failures_section(&format_header(&totals), totals.failed, &failures);
    finish_replace(
        request,
        out,
        new_stderr,
        json!({
            "suites": totals.suites,
            "passed": totals.passed,
            "failed": totals.failed,
            "ignored": totals.ignored,
            "filtered": totals.filtered,
            "failureNames": failed_names,
        }),
        vec![LossItem {
            kind: "test-stdout-and-compile-progress".to_string(),
            count: total_omitted.max(totals.passed),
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
            filter: "cargo-test-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: stdout.to_string(),
            stderr: stderr.to_string(),
            exit_code: Some(exit_code),
        }
    }

    #[test]
    fn compacts_real_cargo_test_failures_and_compile_progress() {
        let mut stdout = String::from("\nrunning 12 tests\n");
        for i in 0..10 {
            stdout.push_str(&format!("test tests::pass_{i} ... ok\n"));
        }
        stdout.push_str(
            "test tests::fail_alpha ... FAILED\n\
            test tests::fail_beta ... FAILED\n\n\
            failures:\n\n\
            ---- tests::fail_alpha stdout ----\n\
            thread 'tests::fail_alpha' (47124) panicked at src\\lib.rs:11:31:\n\
            assertion `left == right` failed: alpha mismatch\n\
              left: 3\n\
             right: 4\n\
            note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace\n\n\
            ---- tests::fail_beta stdout ----\n\
            thread 'tests::fail_beta' (2784) panicked at src\\lib.rs:12:30:\n\
            beta boom\n\n\
            failures:\n\
                tests::fail_alpha\n\
                tests::fail_beta\n\n\
            test result: FAILED. 10 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n",
        );
        let stderr = "\
   Compiling serde v1.0.200\n\
   Compiling sample v0.1.0 (/tmp/sample)\n\
    Finished `test` profile [unoptimized + debuginfo] target(s) in 0.94s\n\
     Running unittests src\\lib.rs (target\\debug\\deps\\sample.exe)\n\
error: test failed, to rerun pass `--lib`\n";

        let res = apply(&req(&stdout, stderr, 101));
        assert_eq!(res.decision, Decision::Replace);
        let streams = res.streams.expect("streams");
        assert!(streams.stdout.contains("cargo-test: 2 failed, 10 passed (1 suites)"));
        assert!(streams.stdout.contains("tests::fail_alpha (src\\lib.rs:11:31)"));
        assert!(streams.stdout.contains("tests::fail_beta (src\\lib.rs:12:30)"));
        assert!(streams.stdout.contains("beta boom"));
        assert_eq!(streams.stderr, "Finished `test` profile [unoptimized + debuginfo] target(s) in 0.94s\n");
    }

    #[test]
    fn preserves_compiler_warnings_in_stderr() {
        let mut stdout = String::from("\nrunning 8 tests\n");
        for i in 0..8 {
            stdout.push_str(&format!("test tests::case_{i} ... ok\n"));
        }
        stdout.push_str("test result: ok. 8 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s\n");
        let stderr = "warning: unused variable: `x`\n --> src/lib.rs:3:9\n";
        let res = apply(&req(&stdout, stderr, 0));
        assert_eq!(res.decision, Decision::Replace);
        assert_eq!(res.streams.unwrap().stderr, stderr);
    }

    #[test]
    fn keeps_raw_on_compile_error_without_test_result() {
        let res = apply(&req("", "error[E0308]: mismatched types\n", 101));
        assert_eq!(res.decision, Decision::Keep);
    }

    #[test]
    fn compacts_cargo_nextest_failures_and_preserves_every_name() {
        let mut stderr = String::from("    Finished `test` profile [unoptimized + debuginfo] target(s) in 0.42s\n    Starting 12 tests across 1 binary\n");
        for i in 0..10 {
            stderr.push_str(&format!("        PASS [   0.004s] my-crate tests::pass_{i}\n"));
        }
        stderr.push_str(
            "        FAIL [   0.011s] my-crate tests::fail_one\n\
             --- STDERR:              my-crate tests::fail_one ---\n\
             thread 'tests::fail_one' panicked at src/lib.rs:21:9:\n\
             assertion `left == right` failed\n\
               left: 1\n\
              right: 2\n\
             note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace\n\
                     FAIL [   0.009s] my-crate tests::fail_two\n\
             --- STDERR:              my-crate tests::fail_two ---\n\
             thread 'tests::fail_two' panicked at src/lib.rs:44:5:\n\
             kaboom\n\
             ------------\n\
                  Summary [   0.088s] 12 tests run: 10 passed, 2 failed, 0 skipped\n\
             error: test run failed\n",
        );
        let res = apply(&req("", &stderr, 100));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("cargo-nextest: 2 failed, 10 passed (12 run)"));
        assert!(out.contains("my-crate tests::fail_one (src/lib.rs:21:9)"));
        assert!(out.contains("my-crate tests::fail_two (src/lib.rs:44:5)"));
        assert!(out.contains("kaboom"));
    }
}
