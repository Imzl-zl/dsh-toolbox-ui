use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::pkg_build::{is_box_or_rule, is_important_diag_line};
use crate::primitives::text::{combine_streams, finish_replace};
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

fn is_bundler_progress_noise(trimmed: &str) -> bool {
    if trimmed.is_empty() || is_box_or_rule(trimmed) {
        return true;
    }
    for prefix in [
        "transforming",
        "rendering chunks",
        "computing gzip size",
        "Creating an optimized production build",
        "Compiling ",
        "Linting and checking validity of types",
        "Collecting page data",
        "Generating static pages",
        "Finalizing page optimization",
        "Collecting build traces",
        "CLI Building entry:",
        "CLI Using tsconfig:",
        "CLI tsup v",
        "CLI Target:",
        "CJS Build start",
        "ESM Build start",
        "DTS Build start",
        "asset ",
        "orphan modules",
        "runtime modules",
        "cacheable modules",
        "modules by path ",
    ] {
        if trimmed.starts_with(prefix) {
            return true;
        }
    }
    false
}

fn collapse_inner_padding(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut space_run = 0usize;
    for ch in line.trim().chars() {
        if ch == ' ' || ch == '\t' {
            space_run += 1;
            if space_run == 1 {
                out.push(' ');
            }
        } else {
            space_run = 0;
            out.push(ch);
        }
    }
    out
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    let Some(combined) = combine_streams(request) else {
        return TransformResponse::keep(&request.filter, "empty-output");
    };
    let clean = clean_terminal_text(&combined);
    let lines: Vec<&str> = clean.lines().collect();

    let has_bundler_marker = lines.iter().any(|l| {
        let t = l.trim();
        t.contains("built in ")
            || t.starts_with("vite v")
            || t.starts_with("▲ Next.js")
            || t.starts_with("Route (app)")
            || t.starts_with("Route (pages)")
            || t.contains("webpack ")
            || t.starts_with("CLI tsup v")
            || t.contains("Build success in ")
    });
    if !has_bundler_marker {
        return TransformResponse::keep(&request.filter, "missing-web-build-marker");
    }

    let mut kept: Vec<String> = Vec::new();
    let mut omitted = 0usize;
    for &raw in &lines {
        let trimmed = raw.trim();
        if is_important_diag_line(trimmed) {
            kept.push(collapse_inner_padding(trimmed));
            continue;
        }
        if is_bundler_progress_noise(trimmed) {
            if !trimmed.is_empty() {
                omitted += 1;
            }
            continue;
        }
        kept.push(collapse_inner_padding(trimmed));
    }

    if kept.is_empty() {
        return TransformResponse::keep(&request.filter, "no-web-build-content");
    }

    let mut out = String::new();
    for line in &kept {
        out.push_str(line);
        out.push('\n');
    }

    finish_replace(
        request,
        out,
        String::new(),
        json!({ "keptLines": kept.len(), "omittedLines": omitted }),
        vec![LossItem {
            kind: "bundler-progress-and-padding".to_string(),
            count: omitted.max(1),
            selector_hint: "lines:1:120".to_string(),
        }],
    )
}

#[cfg(test)]
mod tests {
    use super::apply;
    use crate::protocol::{Decision, PROTOCOL_VERSION, TransformRequest};

    #[test]
    fn compacts_vite_build_output_preserving_chunks_and_warnings() {
        let raw = "\
\x1b[36mvite v6.0.3 building for production...\x1b[0m\n\
transforming (1) index.html\n\
transforming (48) src/components/Table.tsx\n\
transforming (124) node_modules/react/index.js\n\
✓ 186 modules transformed.\n\
rendering chunks (1)\n\
computing gzip size (4)\n\
dist/index.html                        0.46 kB │ gzip:  0.30 kB\n\
dist/assets/index-D1a2b3c4.css        18.24 kB │ gzip:  4.12 kB\n\
dist/assets/vendor-F9e8d7c6.js       142.80 kB │ gzip: 45.91 kB\n\
dist/assets/app-A1b2c3d4.js           38.12 kB │ gzip: 11.04 kB\n\
(!) Some chunks are larger than 500 kB after minification.\n\
✓ built in 2.41s\n";
        let req = TransformRequest {
            protocol: PROTOCOL_VERSION,
            filter: "web-build-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: raw.to_string(),
            stderr: String::new(),
            exit_code: Some(0),
        };
        let res = apply(&req);
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("dist/assets/vendor-F9e8d7c6.js 142.80 kB"));
        assert!(out.contains("✓ built in 2.41s"));
        assert!(!out.contains("transforming (48)"));
    }
}
