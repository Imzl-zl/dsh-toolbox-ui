use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::column_table::{parse_column_table, render_compact_table};
use crate::primitives::pkg_build::is_important_diag_line;
use crate::primitives::text::{combine_streams, finish_replace};
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

fn is_buildkit_line(trimmed: &str) -> bool {
    if let Some(rest) = trimmed.strip_prefix('#') {
        let digits = rest.bytes().take_while(|b| b.is_ascii_digit()).count();
        return digits > 0 && rest.as_bytes().get(digits) == Some(&b' ');
    }
    false
}

fn try_docker_build(request: &TransformRequest, lines: &[&str]) -> Option<TransformResponse> {
    let buildkit_count = lines.iter().filter(|l| is_buildkit_line(l.trim())).count();
    if buildkit_count < 4 {
        return None;
    }
    let mut kept: Vec<String> = Vec::new();
    let mut omitted = 0usize;
    let mut cached_steps = 0usize;
    let mut done_steps = 0usize;

    for &raw in lines {
        let t = raw.trim();
        if t.is_empty() {
            continue;
        }
        if is_important_diag_line(t)
            || t.contains("writing image sha256:")
            || t.contains("naming to ")
            || t.starts_with("------")
            || t.starts_with("Dockerfile:")
        {
            kept.push(t.to_string());
            continue;
        }
        if is_buildkit_line(t) {
            if t.ends_with(" CACHED") {
                cached_steps += 1;
                omitted += 1;
                continue;
            }
            if t.contains(" DONE ") {
                done_steps += 1;
                omitted += 1;
                continue;
            }
            if t.contains(" transferring ")
                || t.contains(" load metadata ")
                || t.contains(" load build ")
                || t.contains(" resolve image config ")
                || t.contains(" sha256:")
                || t.contains(" exporting ")
                || t.contains(" [internal] ")
            {
                omitted += 1;
                continue;
            }
        }
        kept.push(t.to_string());
    }

    if omitted == 0 {
        return None;
    }
    let mut out = format!(
        "docker-build: {} done, {} cached ({} progress lines omitted)\n",
        done_steps, cached_steps, omitted
    );
    for line in &kept {
        out.push_str(line);
        out.push('\n');
    }
    Some(finish_replace(
        request,
        out,
        String::new(),
        json!({ "kind": "build", "doneSteps": done_steps, "cachedSteps": cached_steps, "omittedLines": omitted }),
        vec![LossItem {
            kind: "docker-buildkit-progress".to_string(),
            count: omitted,
            selector_hint: "tail:80".to_string(),
        }],
    ))
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    let Some(combined) = combine_streams(request) else {
        return TransformResponse::keep(&request.filter, "empty-output");
    };

    if !request.stdout.trim().is_empty() {
        let clean_stdout = clean_terminal_text(&request.stdout);
        let stdout_lines: Vec<&str> = clean_stdout.lines().collect();
        if let Some(table) = parse_column_table(&stdout_lines, &["CONTAINER ID", "REPOSITORY", "NAME"]) {
            let first_upper = table.headers[0].to_ascii_uppercase();
            let prefix = if first_upper == "REPOSITORY" {
                "docker-images"
            } else {
                "docker-ps"
            };
            let rendered = render_compact_table(prefix, &table);
            return finish_replace(
                request,
                rendered,
                request.stderr.clone(),
                json!({ "kind": prefix, "rows": table.rows.len(), "columns": table.headers.len(), "lossless": false }),
                vec![LossItem {
                    kind: "table-format-and-cell-ambiguity".to_string(),
                    count: table.rows.len(),
                    selector_hint: "lines:1:120".to_string(),
                }],
            );
        }
    }

    let clean = clean_terminal_text(&combined);
    let lines: Vec<&str> = clean.lines().collect();

    if let Some(res) = try_docker_build(request, &lines) {
        return res;
    }
    TransformResponse::keep(&request.filter, "unrecognized-docker-output")
}

#[cfg(test)]
mod tests {
    use super::apply;
    use crate::protocol::{Decision, PROTOCOL_VERSION, TransformRequest};

    fn req(stdout: &str, stderr: &str) -> TransformRequest {
        TransformRequest {
            protocol: PROTOCOL_VERSION,
            filter: "docker-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: stdout.to_string(),
            stderr: stderr.to_string(),
            exit_code: Some(0),
        }
    }

    #[test]
    fn compacts_docker_ps_table_without_dropping_any_row_or_field() {
        let raw = "\
CONTAINER ID   IMAGE                      COMMAND                  CREATED          STATUS          PORTS                                       NAMES\n\
a1b2c3d4e5f6   postgres:16-alpine         \"docker-entrypoint.s…\"   2 hours ago      Up 2 hours      0.0.0.0:5432->5432/tcp                      dev-postgres\n\
b2c3d4e5f6a1   redis:7-alpine             \"docker-entrypoint.s…\"   2 hours ago      Up 2 hours      0.0.0.0:6379->6379/tcp                      dev-redis\n\
c3d4e5f6a1b2   nginx:1.27-alpine          \"/docker-entrypoint.…\"   3 days ago       Up 3 days       0.0.0.0:8080->80/tcp                        dev-proxy\n";
        let res = apply(&req(raw, ""));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("docker-ps (3 rows): CONTAINER ID | IMAGE"));
        assert!(out.contains("dev-postgres"));
        assert!(out.contains("dev-redis"));
        assert!(out.contains("dev-proxy"));
    }

    #[test]
    fn compacts_docker_buildkit_progress_preserving_errors_and_image_tag() {
        let raw = "\
#1 [internal] load build definition from Dockerfile\n\
#1 transferring dockerfile: 412B done\n\
#1 DONE 0.0s\n\
#2 [internal] load metadata for docker.io/library/node:22-alpine\n\
#2 DONE 0.4s\n\
#3 [1/4] FROM docker.io/library/node:22-alpine@sha256:abcdef\n\
#3 resolve image config for docker.io/library/node:22-alpine\n\
#3 CACHED\n\
#4 [2/4] WORKDIR /app\n\
#4 CACHED\n\
#5 [3/4] RUN npm ci\n\
#5 DONE 4.2s\n\
#6 exporting to image\n\
#6 writing image sha256:9876543210abcdef done\n\
#6 naming to docker.io/library/myapp:latest done\n\
#6 DONE 0.3s\n";
        let res = apply(&req("", raw));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("docker-build: 4 done, 2 cached"));
        assert!(out.contains("writing image sha256:9876543210abcdef"));
        assert!(out.contains("naming to docker.io/library/myapp:latest"));
    }
}
