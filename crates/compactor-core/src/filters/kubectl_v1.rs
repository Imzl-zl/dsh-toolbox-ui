use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::column_table::{parse_column_table, render_compact_table};
use crate::primitives::text::finish_replace;
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

pub fn apply(request: &TransformRequest) -> TransformResponse {
    if request.stdout.trim().is_empty() {
        return TransformResponse::keep(&request.filter, "empty-stdout");
    }
    let clean = clean_terminal_text(&request.stdout);
    let lines: Vec<&str> = clean.lines().collect();

    let Some(table) = parse_column_table(&lines, &["NAMESPACE", "NAME", "LAST SEEN", "TYPE"]) else {
        return TransformResponse::keep(&request.filter, "unrecognized-k8s-table");
    };
    let prefix = if table.headers.iter().any(|h| h.eq_ignore_ascii_case("REVISION") || h.eq_ignore_ascii_case("CHART")) {
        "helm-list"
    } else if table.headers.iter().any(|h| h.eq_ignore_ascii_case("LAST SEEN") || h.eq_ignore_ascii_case("REASON")) {
        "kubectl-events"
    } else {
        "kubectl-get"
    };

    let rendered = render_compact_table(prefix, &table);
    finish_replace(
        request,
        rendered,
        request.stderr.clone(),
        json!({
            "kind": prefix,
            "rows": table.rows.len(),
            "columns": table.headers.len(),
            "lossless": false,
        }),
        vec![LossItem {
            kind: "table-format-and-cell-ambiguity".to_string(),
            count: table.rows.len(),
            selector_hint: "lines:1:120".to_string(),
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
            filter: "kubectl-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: stdout.to_string(),
            stderr: String::new(),
            exit_code: Some(0),
        }
    }

    #[test]
    fn compacts_kubectl_get_pods_preserving_every_row() {
        let raw = "\
Warning: API version v1beta1 is deprecated\n\
NAMESPACE     NAME                                      READY   STATUS             RESTARTS      AGE\n\
production    api-gateway-7c9d8f6b54-k2m9p              1/1     Running            0             4d\n\
production    worker-billing-6b8f5c4d21-x7q3z           0/1     CrashLoopBackOff   7 (2m ago)    18m\n\
staging       web-frontend-5a7c4b3e19-p4n8r             1/1     Running            0             12d\n";
        let res = apply(&req(raw));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("Warning: API version v1beta1 is deprecated"));
        assert!(out.contains("kubectl-get (3 rows):"));
        assert!(out.contains("worker-billing-6b8f5c4d21-x7q3z | 0/1 | CrashLoopBackOff"));
    }

    #[test]
    fn compacts_helm_list_table() {
        let raw = "\
NAME                NAMESPACE       REVISION    UPDATED                                 STATUS      CHART                   APP VERSION\n\
ingress-nginx       ingress         4           2026-12-20 09:12:00.123456 +0000 UTC    deployed    ingress-nginx-4.11.3    1.11.3\n\
prometheus          monitoring      2           2026-12-21 14:40:10.654321 +0000 UTC    deployed    kube-prometheus-65.1.0  v0.77.1\n";
        let res = apply(&req(raw));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("helm-list (2 rows):"));
        assert!(out.contains("ingress-nginx | ingress | 4"));
        assert!(out.contains("prometheus | monitoring | 2"));
    }
}
