use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::test_report::{TestFailure, render_failures_section};
use crate::primitives::text::finish_replace;
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

fn parse_dotnet_summary(line: &str) -> Option<(usize, usize, usize, usize)> {
    // Failed!  - Failed:     2, Passed:    18, Skipped:     1, Total:    21, Duration: 142 ms
    let trimmed = line.trim();
    if !trimmed.starts_with("Failed!") && !trimmed.starts_with("Passed!") {
        return None;
    }
    let (_, rest) = trimmed.split_once(" - ")?;
    let mut failed = None;
    let mut passed = None;
    let mut skipped = 0usize;
    let mut total = 0usize;
    for seg in rest.split(',') {
        let Some((k, v)) = seg.split_once(':') else { continue };
        let key = k.trim();
        let val = v.trim().split_whitespace().next().unwrap_or("");
        let Ok(num) = val.parse::<usize>() else { continue };
        match key {
            "Failed" => failed = Some(num),
            "Passed" => passed = Some(num),
            "Skipped" => skipped = num,
            "Total" => total = num,
            _ => {}
        }
    }
    Some((failed?, passed?, skipped, total))
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    if request.stdout.trim().is_empty() {
        return TransformResponse::keep(&request.filter, "empty-stdout");
    }
    let clean = clean_terminal_text(&request.stdout);
    let lines: Vec<&str> = clean.lines().collect();

    let mut total_failed = 0usize;
    let mut total_passed = 0usize;
    let mut total_skipped = 0usize;
    let mut total_tests = 0usize;
    let mut assemblies = 0usize;

    for &line in &lines {
        if let Some((f, p, s, t)) = parse_dotnet_summary(line) {
            assemblies += 1;
            total_failed += f;
            total_passed += p;
            total_skipped += s;
            total_tests += t;
        }
    }

    if assemblies == 0 {
        return TransformResponse::keep(&request.filter, "missing-dotnet-test-summary");
    }

    let mut parts = Vec::new();
    if total_failed > 0 {
        parts.push(format!("{total_failed} failed"));
    }
    parts.push(format!("{total_passed} passed"));
    if total_skipped > 0 {
        parts.push(format!("{total_skipped} skipped"));
    }
    let header = format!(
        "dotnet-test: {} ({total_tests} total, {assemblies} assemblies)",
        parts.join(", ")
    );

    if total_failed == 0 {
        return finish_replace(
            request,
            format!("{header}\n"),
            request.stderr.clone(),
            json!({ "assemblies": assemblies, "passed": total_passed, "failed": 0, "skipped": total_skipped, "total": total_tests }),
            vec![LossItem {
                kind: "dotnet-build-and-passing-tests".to_string(),
                count: total_passed.max(1),
                selector_hint: "lines:1:120".to_string(),
            }],
        );
    }

    let mut failures: Vec<TestFailure> = Vec::new();
    let mut idx = 0usize;
    while idx < lines.len() {
        let trimmed = lines[idx].trim();
        if let Some(rest) = trimmed.strip_prefix("Failed ") {
            if rest.contains('[') && rest.ends_with(']') {
                let name = rest.split('[').next().unwrap_or("").trim().to_string();
                if !name.is_empty() {
                    let mut location = None;
                    let mut details = Vec::new();
                    let mut omitted = 0usize;
                    let mut cursor = idx + 1;
                    while cursor < lines.len() {
                        let nt = lines[cursor].trim();
                        if nt.starts_with("Failed ")
                            || nt.starts_with("Passed ")
                            || nt.starts_with("Skipped ")
                            || nt.starts_with("Failed!")
                            || nt.starts_with("Passed!")
                        {
                            break;
                        }
                        if nt.is_empty() || nt == "Error Message:" || nt == "Stack Trace:" {
                            cursor += 1;
                            continue;
                        }
                        if let Some(in_pos) = nt.find(" in ") {
                            if nt.contains(":line ") && location.is_none() {
                                location = Some(nt[in_pos + 4..].trim().to_string());
                                cursor += 1;
                                continue;
                            }
                        }
                        if nt.starts_with("at ") {
                            omitted += 1;
                        } else if details.len() < 4 {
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
        }
        idx += 1;
    }

    if failures.len() != total_failed {
        return TransformResponse::keep(
            &request.filter,
            format!(
                "dotnet-failure-count-mismatch:summary={total_failed},parsed={}",
                failures.len()
            ),
        );
    }

    let out = render_failures_section(&header, total_failed, &failures);
    let names: Vec<String> = failures.iter().map(|f| f.name.clone()).collect();
    finish_replace(
        request,
        out,
        request.stderr.clone(),
        json!({ "assemblies": assemblies, "passed": total_passed, "failed": total_failed, "skipped": total_skipped, "failureNames": names }),
        vec![LossItem {
            kind: "dotnet-stack-and-build-progress".to_string(),
            count: total_passed.max(failures.len()),
            selector_hint: "test:<name>".to_string(),
        }],
    )
}

#[cfg(test)]
mod tests {
    use super::apply;
    use crate::protocol::{Decision, PROTOCOL_VERSION, TransformRequest};

    #[test]
    fn compacts_dotnet_test_failures_and_preserves_counts() {
        let raw = "\
  Determining projects to restore...\n\
  All projects are up-to-date for restore.\n\
  App -> C:\\repo\\App\\bin\\Debug\\net8.0\\App.dll\n\
  App.Tests -> C:\\repo\\App.Tests\\bin\\Debug\\net8.0\\App.Tests.dll\n\
Test run for C:\\repo\\App.Tests\\bin\\Debug\\net8.0\\App.Tests.dll (.NETCoreApp,Version=v8.0)\n\
Microsoft (R) Test Execution Command Line Tool Version 17.9.0\n\
Starting test execution, please wait...\n\
A total of 1 test files matched the specified name.\n\
  Failed App.Tests.MathTests.Adds [14 ms]\n\
  Error Message:\n\
   Assert.Equal() Failure: Values differ\n\
   Expected: 5\n\
   Actual:   4\n\
  Stack Trace:\n\
     at App.Tests.MathTests.Adds() in C:\\repo\\App.Tests\\MathTests.cs:line 18\n\
     at System.RuntimeMethodHandle.InvokeMethod(Object target)\n\
  Failed App.Tests.MathTests.Divides [3 ms]\n\
  Error Message:\n\
   System.DivideByZeroException : Attempted to divide by zero.\n\
  Stack Trace:\n\
     at App.Tests.MathTests.Divides() in C:\\repo\\App.Tests\\MathTests.cs:line 29\n\
Failed!  - Failed:     2, Passed:    18, Skipped:     0, Total:    20, Duration: 112 ms - App.Tests.dll (net8.0)\n";
        let req = TransformRequest {
            protocol: PROTOCOL_VERSION,
            filter: "dotnet-test-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: raw.to_string(),
            stderr: String::new(),
            exit_code: Some(1),
        };
        let res = apply(&req);
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("dotnet-test: 2 failed, 18 passed (20 total, 1 assemblies)"));
        assert!(out.contains("App.Tests.MathTests.Adds (C:\\repo\\App.Tests\\MathTests.cs:line 18)"));
        assert!(out.contains("App.Tests.MathTests.Divides (C:\\repo\\App.Tests\\MathTests.cs:line 29)"));
    }
}
