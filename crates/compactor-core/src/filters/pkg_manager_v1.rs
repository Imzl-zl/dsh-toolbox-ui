use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::column_table::{parse_column_table, render_compact_table};
use crate::primitives::pkg_build::{is_box_or_rule, is_important_diag_line};
use crate::primitives::text::{combine_streams, finish_replace};
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

fn is_pkg_progress_noise(trimmed: &str) -> bool {
    if trimmed.is_empty() || is_box_or_rule(trimmed) {
        return true;
    }
    for prefix in [
        "Collecting ",
        "Downloading ",
        "Using cached ",
        "Requirement already satisfied:",
        "Installing build dependencies",
        "Getting requirements to build",
        "Preparing metadata",
        "Building wheel for ",
        "Created wheel for ",
        "Stored in directory:",
        "Progress: resolved ",
        "Packages: +",
        "Resolving ",
        "Resolved ",
        "Prepared ",
        "Fetching ",
        "Linking ",
        "Building fresh packages",
        "info ",
        "➤ YN0000: ┌",
        "➤ YN0000: └",
        "   ━━━━━━━━━━━━━━━━",
        "━━━",
        "|",
    ] {
        if trimmed.starts_with(prefix) {
            return true;
        }
    }
    false
}

fn is_pkg_summary_line(trimmed: &str) -> bool {
    let lower = trimmed.to_ascii_lowercase();
    lower.starts_with("added ")
        || lower.starts_with("removed ")
        || lower.starts_with("changed ")
        || lower.starts_with("up to date")
        || lower.starts_with("audited ")
        || lower.starts_with("found ")
        || lower.starts_with("done in ")
        || lower.starts_with("installed ")
        || lower.starts_with("uninstalled ")
        || lower.starts_with("successfully installed ")
        || lower.starts_with("dependencies:")
        || lower.starts_with("devdependencies:")
        || lower.starts_with("severity:")
        || trimmed.starts_with("+ ")
        || trimmed.starts_with("- ")
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    let Some(combined) = combine_streams(request) else {
        return TransformResponse::keep(&request.filter, "empty-output");
    };
    let clean = clean_terminal_text(&combined);
    let lines: Vec<&str> = clean.lines().collect();

    // 1. Outdated / table output (npm/pnpm/yarn/pip outdated)
    if let Some(table) = parse_column_table(&lines, &["PACKAGE", "NAME"]) {
        let rendered = render_compact_table("pkg-outdated", &table);
        return finish_replace(
            request,
            rendered,
            String::new(),
            json!({ "kind": "table", "rows": table.rows.len(), "columns": table.headers.len() }),
            vec![LossItem {
                kind: "table-padding-and-borders".to_string(),
                count: table.rows.len(),
                selector_hint: "lines:1:120".to_string(),
            }],
        );
    }

    // 2. Install / CI / Sync / Audit progress compaction
    let mut kept: Vec<String> = Vec::new();
    let mut omitted_progress = 0usize;
    let mut saw_progress = false;

    for &raw in &lines {
        let trimmed = raw.trim();
        if is_important_diag_line(trimmed) {
            kept.push(trimmed.to_string());
            continue;
        }
        if is_pkg_summary_line(trimmed) {
            kept.push(trimmed.to_string());
            continue;
        }
        if is_pkg_progress_noise(trimmed) {
            if !trimmed.is_empty() {
                saw_progress = true;
                omitted_progress += 1;
            }
            continue;
        }
        kept.push(trimmed.to_string());
    }

    if !saw_progress || kept.is_empty() {
        return TransformResponse::keep(&request.filter, "no-pkg-progress-to-compact");
    }

    let mut out = format!("pkg: {} lines ({} progress lines omitted)\n", kept.len(), omitted_progress);
    for line in &kept {
        out.push_str(line);
        out.push('\n');
    }

    finish_replace(
        request,
        out,
        String::new(),
        json!({ "kind": "install-summary", "keptLines": kept.len(), "omittedProgress": omitted_progress }),
        vec![LossItem {
            kind: "pkg-download-and-resolve-progress".to_string(),
            count: omitted_progress,
            selector_hint: "tail:80".to_string(),
        }],
    )
}

#[cfg(test)]
mod tests {
    use super::apply;
    use crate::protocol::{Decision, PROTOCOL_VERSION, TransformRequest};

    fn req(stdout: &str) -> TransformRequest {
        TransformRequest {
            protocol: PROTOCOL_VERSION,
            filter: "pkg-manager-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: stdout.to_string(),
            stderr: String::new(),
            exit_code: Some(0),
        }
    }

    #[test]
    fn compacts_pip_install_progress_keeping_summary_and_warnings() {
        let mut raw = String::new();
        for i in 0..12 {
            raw.push_str(&format!(
                "Collecting pkg-{i}>=1.0\n\
                 Downloading pkg_{i}-1.2.3-py3-none-any.whl (240 kB)\n\
                    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ 240.0/240.0 kB 8.2 MB/s eta 0:00:00\n"
            ));
        }
        raw.push_str(
            "WARNING: Running pip as the 'root' user can result in broken permissions.\n\
             Successfully installed pkg-0-1.2.3 pkg-1-1.2.3 pkg-2-1.2.3\n",
        );
        let res = apply(&req(&raw));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("WARNING: Running pip"));
        assert!(out.contains("Successfully installed pkg-0-1.2.3"));
        assert!(!out.contains("Downloading pkg_0"));
    }

    #[test]
    fn compacts_npm_outdated_table_preserving_all_rows() {
        let raw = "\
Package                       Current      Wanted      Latest  Location                      Depended by\n\
react                         18.2.0       18.3.1      19.0.0  node_modules/react            app\n\
typescript                    5.4.5        5.7.2       5.7.2   node_modules/typescript       app\n\
vitest                        2.1.0        2.1.8       3.0.1   node_modules/vitest           app\n\
eslint                        8.57.0       8.57.1      9.17.0  node_modules/eslint           app\n";
        let res = apply(&req(raw));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("pkg-outdated (4 rows):"));
        assert!(out.contains("react | 18.2.0 | 18.3.1 | 19.0.0"));
        assert!(out.contains("eslint | 8.57.0 | 8.57.1 | 9.17.0"));
    }
}
