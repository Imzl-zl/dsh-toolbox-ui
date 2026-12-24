use std::collections::HashSet;

use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::diagnostics::{
    DiagnosticItem, parse_colon_severity_diag, parse_msbuild_diag, render_diagnostics_report,
};
use crate::primitives::text::{combine_streams, finish_replace, parse_usize_prefix};
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

fn parse_msbuild_summary_count(line: &str, suffix: &str) -> Option<usize> {
    let (n, rest) = parse_usize_prefix(line.trim())?;
    if rest.trim() == suffix {
        Some(n)
    } else {
        None
    }
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    let Some(combined) = combine_streams(request) else {
        return TransformResponse::keep(&request.filter, "empty-output");
    };
    let clean = clean_terminal_text(&combined);
    let lines: Vec<&str> = clean.lines().collect();

    let mut msbuild_items: Vec<DiagnosticItem> = Vec::new();
    let mut msbuild_seen: HashSet<(String, Option<usize>, Option<usize>, String, Option<String>, String)> = HashSet::new();
    let mut msbuild_warnings: Option<usize> = None;
    let mut msbuild_errors: Option<usize> = None;
    let mut saw_msbuild_result = false;

    for &line in &lines {
        let t = line.trim();
        if t == "Build succeeded." || t == "Build FAILED." {
            saw_msbuild_result = true;
        }
        if let Some(w) = parse_msbuild_summary_count(t, "Warning(s)") {
            msbuild_warnings = Some(w);
        } else if let Some(e) = parse_msbuild_summary_count(t, "Error(s)") {
            msbuild_errors = Some(e);
        } else if let Some(diag) = parse_msbuild_diag(line) {
            let key = (
                diag.file.clone(),
                diag.line,
                diag.col,
                diag.severity.clone(),
                diag.code.clone(),
                diag.message.clone(),
            );
            if msbuild_seen.insert(key) {
                msbuild_items.push(diag);
            }
        }
    }

    if saw_msbuild_result {
        let errors = msbuild_items.iter().filter(|d| d.severity == "error").count();
        let warnings = msbuild_items.iter().filter(|d| d.severity == "warning").count();
        if let Some(exp_e) = msbuild_errors {
            if exp_e != errors {
                return TransformResponse::keep(
                    &request.filter,
                    format!("msbuild-error-count-mismatch:declared={exp_e},parsed={errors}"),
                );
            }
        }
        if let Some(exp_w) = msbuild_warnings {
            if exp_w != warnings {
                return TransformResponse::keep(
                    &request.filter,
                    format!("msbuild-warning-count-mismatch:declared={exp_w},parsed={warnings}"),
                );
            }
        }
        let header = format!("dotnet-build: {errors} errors, {warnings} warnings");
        let rendered = if msbuild_items.is_empty() {
            format!("{header} (succeeded)\n")
        } else {
            render_diagnostics_report(&header, &msbuild_items)
        };
        let omitted = lines.len().saturating_sub(msbuild_items.len());
        return finish_replace(
            request,
            rendered,
            String::new(),
            json!({
                "tool": "dotnet-build",
                "errors": errors,
                "warnings": warnings,
                "declaredErrors": msbuild_errors,
                "declaredWarnings": msbuild_warnings,
            }),
            vec![LossItem {
                kind: "msbuild-progress-and-duplicates".to_string(),
                count: omitted,
                selector_hint: "file:<path>".to_string(),
            }],
        );
    }

    // GCC / Clang / CMake / Make diagnostics
    let mut items: Vec<DiagnosticItem> = Vec::new();
    for &line in &lines {
        if let Some(diag) = parse_colon_severity_diag(line) {
            if diag.severity == "error" || diag.severity == "warning" {
                items.push(diag);
            }
            continue;
        }
        let trimmed = line.trim();
        let lower = trimmed.to_ascii_lowercase();
        if lower.contains("undefined reference")
            || lower.starts_with("ld:")
            || lower.contains("collect2: error:")
            || lower.starts_with("cmake error")
            || lower.starts_with("make: ***")
            || lower.starts_with("ninja: build stopped")
            || lower.starts_with("clang: error:")
            || lower.starts_with("gcc: error:")
        {
            return TransformResponse::keep(&request.filter, "unparsed-linker-or-build-error");
        }
    }

    if items.is_empty() {
        return TransformResponse::keep(&request.filter, "no-native-build-diagnostics");
    }
    let errors = items.iter().filter(|d| d.severity == "error").count();
    let warnings = items.iter().filter(|d| d.severity == "warning").count();
    let header = format!("cc-diag: {errors} errors, {warnings} warnings");
    let rendered = render_diagnostics_report(&header, &items);
    let omitted = lines.len().saturating_sub(items.len());

    finish_replace(
        request,
        rendered,
        String::new(),
        json!({ "tool": "cc", "diagnostics": items.len(), "errors": errors, "warnings": warnings }),
        vec![LossItem {
            kind: "compiler-carets-and-notes".to_string(),
            count: omitted,
            selector_hint: "file:<path>".to_string(),
        }],
    )
}

#[cfg(test)]
mod tests {
    use super::apply;
    use crate::protocol::{Decision, PROTOCOL_VERSION, TransformRequest};

    fn req(stdout: &str, stderr: &str) -> TransformRequest {
        TransformRequest {
            protocol: PROTOCOL_VERSION,
            filter: "native-build-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: stdout.to_string(),
            stderr: stderr.to_string(),
            exit_code: Some(1),
        }
    }

    #[test]
    fn compacts_dotnet_build_and_dedups_repeated_msbuild_summary() {
        let raw = "\
MSBuild version 17.9.0+b8d7e1a for .NET\n\
  Determining projects to restore...\n\
  All projects are up-to-date for restore.\n\
C:\\repo\\src\\Program.cs(14,9): error CS1002: ; expected [C:\\repo\\App.csproj]\n\
C:\\repo\\src\\Program.cs(22,15): warning CS0219: The variable 'x' is assigned but its value is never used [C:\\repo\\App.csproj]\n\n\
Build FAILED.\n\n\
C:\\repo\\src\\Program.cs(14,9): error CS1002: ; expected [C:\\repo\\App.csproj]\n\
C:\\repo\\src\\Program.cs(22,15): warning CS0219: The variable 'x' is assigned but its value is never used [C:\\repo\\App.csproj]\n\
    1 Warning(s)\n\
    1 Error(s)\n\
Time Elapsed 00:00:01.82\n";
        let res = apply(&req(raw, ""));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("dotnet-build: 1 errors, 1 warnings"));
        assert!(out.contains("14:9 error CS1002: ; expected"));
        assert!(out.contains("22:15 warning CS0219:"));
    }

    #[test]
    fn compacts_gcc_clang_diagnostics_removing_source_carets() {
        let mut err = String::new();
        for i in 1..=5 {
            err.push_str(&format!(
                "src/engine/parser.cpp:{}:14: error: cannot convert 'const char*' to 'int' in initialization [-fpermissive]\n\
                   {} |   int count = \"bad\";\n\
                      |               ^~~~~\n\
                 src/engine/parser.cpp:{}:14: note: candidate constructor not viable\n",
                i * 10,
                i * 10,
                i * 10
            ));
        }
        let res = apply(&req("", &err));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("cc-diag: 5 errors, 0 warnings"));
        assert!(out.contains("10:14 error -fpermissive:"));
        assert!(out.contains("50:14 error -fpermissive:"));
    }
}
