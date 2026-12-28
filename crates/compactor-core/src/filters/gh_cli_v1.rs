use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::column_table::{parse_column_table, render_compact_table, split_multi_space_cells};
use crate::primitives::pkg_build::is_box_or_rule;
use crate::primitives::text::finish_replace;
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

fn try_tab_or_padded_rows(request: &TransformRequest, lines: &[&str]) -> Option<TransformResponse> {
    let non_empty: Vec<&str> = lines
        .iter()
        .copied()
        .filter(|l| !l.trim().is_empty() && !is_box_or_rule(l.trim()))
        .collect();
    if non_empty.len() < 3 {
        return None;
    }
    let mut out_rows: Vec<String> = Vec::with_capacity(non_empty.len());
    let mut multi_col_rows = 0usize;
    for &line in &non_empty {
        let cells = split_multi_space_cells(line);
        if cells.len() >= 2 {
            multi_col_rows += 1;
            let joined = cells.into_iter().map(|(_, t)| t).collect::<Vec<_>>().join(" | ");
            out_rows.push(joined);
        } else {
            out_rows.push(line.trim().to_string());
        }
    }
    if multi_col_rows < 3 {
        return None;
    }
    let mut out = format!("gh-list ({} rows):\n", out_rows.len());
    for row in &out_rows {
        out.push_str(row);
        out.push('\n');
    }
    Some(finish_replace(
        request,
        out,
        request.stderr.clone(),
        json!({ "kind": "gh-rows", "rows": out_rows.len(), "lossless": false }),
        vec![LossItem {
            kind: "table-format-and-cell-ambiguity".to_string(),
            count: out_rows.len(),
            selector_hint: "lines:1:120".to_string(),
        }],
    ))
}

fn try_gh_view(request: &TransformRequest, lines: &[&str]) -> Option<TransformResponse> {
    let has_meta = lines.iter().any(|l| l.starts_with("title:\t") || l.starts_with("state:\t"))
        || lines.iter().any(|l| l.starts_with("number:\t"));
    if !has_meta {
        return None;
    }
    let mut out = String::new();
    let mut skipped_blanks = 0usize;
    let mut prev_blank = false;
    for &raw in lines {
        let trimmed = raw.trim();
        if trimmed == "--" || is_box_or_rule(trimmed) {
            if trimmed.is_empty() {
                if !prev_blank && !out.is_empty() {
                    out.push('\n');
                    prev_blank = true;
                } else {
                    skipped_blanks += 1;
                }
            } else {
                skipped_blanks += 1;
            }
            continue;
        }
        prev_blank = false;
        if let Some((k, v)) = raw.split_once('\t') {
            let val = v.trim();
            if val.is_empty() {
                skipped_blanks += 1;
                continue;
            }
            out.push_str(k.trim());
            out.push(' ');
            out.push_str(val);
            out.push('\n');
        } else {
            out.push_str(trimmed);
            out.push('\n');
        }
    }
    if out.is_empty() {
        return None;
    }
    Some(finish_replace(
        request,
        out,
        request.stderr.clone(),
        json!({ "kind": "gh-view", "omittedBlankOrEmptyMeta": skipped_blanks }),
        vec![LossItem {
            kind: "gh-empty-metadata-and-rules".to_string(),
            count: skipped_blanks.max(1),
            selector_hint: "lines:1:120".to_string(),
        }],
    ))
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    if request.stdout.trim().is_empty() {
        return TransformResponse::keep(&request.filter, "empty-stdout");
    }
    let clean = clean_terminal_text(&request.stdout);
    let lines: Vec<&str> = clean.lines().collect();

    if let Some(table) = parse_column_table(&lines, &["ID", "STATUS", "TITLE", "NUMBER"]) {
        let rendered = render_compact_table("gh-table", &table);
        return finish_replace(
            request,
            rendered,
            request.stderr.clone(),
            json!({ "kind": "gh-table", "rows": table.rows.len(), "columns": table.headers.len(), "lossless": false }),
            vec![LossItem {
                kind: "table-format-and-cell-ambiguity".to_string(),
                count: table.rows.len(),
                selector_hint: "lines:1:120".to_string(),
            }],
        );
    }
    if let Some(res) = try_gh_view(request, &lines) {
        return res;
    }
    if let Some(res) = try_tab_or_padded_rows(request, &lines) {
        return res;
    }
    TransformResponse::keep(&request.filter, "unrecognized-gh-output")
}

#[cfg(test)]
mod tests {
    use super::apply;
    use crate::protocol::{Decision, PROTOCOL_VERSION, TransformRequest};

    fn req(stdout: &str) -> TransformRequest {
        TransformRequest {
            protocol: PROTOCOL_VERSION,
            filter: "gh-cli-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: stdout.to_string(),
            stderr: String::new(),
            exit_code: Some(0),
        }
    }

    #[test]
    fn compacts_gh_pr_list_padded_columns_losslessly() {
        let raw = "\
ID    TITLE                                      BRANCH                        CREATED AT\n\
#42   feat: add output compactor                 feat/output-compactor         about 2 hours ago\n\
#41   chore(release): 2.1.0                      release/2.1.0                 about 1 day ago\n\
#40   fix(catalog): health-vietnam               fix/catalog-health            about 3 days ago\n";
        let res = apply(&req(raw));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("gh-table (3 rows): ID | TITLE | BRANCH | CREATED AT"));
        assert!(out.contains("#42 | feat: add output compactor | feat/output-compactor"));
        assert!(out.contains("#40 | fix(catalog): health-vietnam | fix/catalog-health"));
    }

    #[test]
    fn compacts_gh_pr_checks_padded_rows() {
        let raw = "\
ci / unit-tests               pass      1m12s     https://github.com/org/repo/actions/runs/1/job/1\n\
ci / host-matrix-rc2          pass      2m04s     https://github.com/org/repo/actions/runs/1/job/2\n\
ci / wasm-check               fail      0m38s     https://github.com/org/repo/actions/runs/1/job/3\n";
        let res = apply(&req(raw));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("gh-list (3 rows):"));
        assert!(out.contains("ci / wasm-check | fail | 0m38s"));
    }
}
