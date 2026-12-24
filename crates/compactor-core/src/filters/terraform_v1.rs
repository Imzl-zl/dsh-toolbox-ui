use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::pkg_build::is_box_or_rule;
use crate::primitives::text::finish_replace;
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

fn is_refresh_noise(trimmed: &str) -> bool {
    trimmed.contains(": Refreshing state...")
        || trimmed.contains(": Reading...")
        || trimmed.contains(": Read complete after ")
        || trimmed.starts_with("Acquiring state lock.")
        || trimmed.starts_with("Releasing state lock.")
        || trimmed.starts_with("Terraform used the selected providers")
        || trimmed.starts_with("Resource actions are indicated with the following symbols:")
        || trimmed.starts_with("Note: You didn't use the -out option")
        || trimmed.starts_with("Terraform can't guarantee to take exactly these actions")
        || trimmed.starts_with("To perform exactly these actions, run the following command")
        || trimmed.starts_with("terraform apply ")
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    if request.stdout.trim().is_empty() && request.stderr.trim().is_empty() {
        return TransformResponse::keep(&request.filter, "empty-output");
    }
    let clean = clean_terminal_text(&request.stdout);
    let lines: Vec<&str> = clean.lines().collect();

    let has_tf_marker = lines.iter().any(|l| {
        let t = l.trim();
        t.starts_with("Plan: ")
            || t.starts_with("No changes.")
            || t.starts_with("Terraform will perform the following actions:")
            || t.contains(": Refreshing state...")
    });
    if !has_tf_marker {
        return TransformResponse::keep(&request.filter, "missing-terraform-plan-marker");
    }

    let mut actions: Vec<String> = Vec::new();
    let mut summary_lines: Vec<String> = Vec::new();
    let mut diag_lines: Vec<String> = Vec::new();
    let mut omitted = 0usize;
    let mut in_diag = false;

    for &raw in &lines {
        let t = raw.trim();
        if in_diag {
            if t.is_empty() {
                in_diag = false;
                continue;
            }
            diag_lines.push(t.to_string());
            if t.starts_with("╵") {
                in_diag = false;
            }
            continue;
        }
        if t.starts_with("Error:") || t.starts_with("Warning:") || t.starts_with("╷") || t.starts_with("│ Error:") || t.starts_with("│ Warning:") {
            in_diag = true;
            diag_lines.push(t.to_string());
            continue;
        }
        if t.is_empty() || is_box_or_rule(t) {
            continue;
        }
        if t.starts_with("Changes to Outputs:") {
            return TransformResponse::keep(&request.filter, "terraform-output-changes-preserved");
        }
        if t.starts_with("Plan: ") || t.starts_with("No changes.") {
            summary_lines.push(t.to_string());
            continue;
        }
        if t.starts_with("# ")
            && (t.contains(" will be ")
                || t.contains(" must be ")
                || t.contains(" has changed")
                || t.contains(" has been ")
                || t.contains(" will be read"))
        {
            actions.push(t.to_string());
            continue;
        }
        if is_refresh_noise(t) {
            omitted += 1;
            continue;
        }
        omitted += 1;
    }

    if summary_lines.is_empty() && actions.is_empty() && diag_lines.is_empty() {
        return TransformResponse::keep(&request.filter, "no-terraform-summary");
    }
    if summary_lines.iter().any(|s| s.starts_with("Plan: ") && !s.starts_with("Plan: 0 to add, 0 to change, 0 to destroy")) && actions.is_empty() {
        return TransformResponse::keep(&request.filter, "terraform-plan-missing-actions");
    }

    let mut out = String::new();
    out.push_str(&format!("terraform-plan: {} resource actions\n", actions.len()));
    for action in &actions {
        out.push_str(action);
        out.push('\n');
    }
    for summary in &summary_lines {
        out.push_str(summary);
        out.push('\n');
    }
    for diag in &diag_lines {
        out.push_str(diag);
        out.push('\n');
    }

    finish_replace(
        request,
        out,
        request.stderr.clone(),
        json!({
            "actions": actions.len(),
            "summaries": summary_lines.len(),
            "diagnostics": diag_lines.len(),
            "omittedLines": omitted,
        }),
        vec![LossItem {
            kind: "terraform-refresh-and-attribute-diffs".to_string(),
            count: omitted,
            selector_hint: "grep:# ".to_string(),
        }],
    )
}

#[cfg(test)]
mod tests {
    use super::apply;
    use crate::protocol::{Decision, PROTOCOL_VERSION, TransformRequest};

    #[test]
    fn compacts_terraform_plan_preserving_all_actions_and_plan_summary() {
        let mut raw = String::new();
        for i in 0..10 {
            raw.push_str(&format!("aws_s3_bucket.bucket_{i}: Refreshing state... [id=b-{i}]\n"));
        }
        raw.push_str(
            "Terraform used the selected providers to generate the following execution plan.\n\
             Resource actions are indicated with the following symbols:\n\
               + create\n\
               ~ update in-place\n\
               - destroy\n\n\
             Terraform will perform the following actions:\n\n\
               # aws_instance.web will be created\n\
               + resource \"aws_instance\" \"web\" {\n\
                   + ami           = \"ami-123456\"\n\
                   + instance_type = \"t3.micro\"\n\
                 }\n\n\
               # aws_s3_bucket.logs will be updated in-place\n\
               ~ resource \"aws_s3_bucket\" \"logs\" {\n\
                   ~ tags = { \"env\" = \"prod\" }\n\
                 }\n\n\
             Plan: 1 to add, 1 to change, 0 to destroy.\n\n\
             ─────────────────────────────────────────────────────────────────────────────\n\
             Note: You didn't use the -out option to save this plan.\n",
        );
        let req = TransformRequest {
            protocol: PROTOCOL_VERSION,
            filter: "terraform-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: raw,
            stderr: String::new(),
            exit_code: Some(0),
        };
        let res = apply(&req);
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("terraform-plan: 2 resource actions"));
        assert!(out.contains("# aws_instance.web will be created"));
        assert!(out.contains("# aws_s3_bucket.logs will be updated in-place"));
        assert!(out.contains("Plan: 1 to add, 1 to change, 0 to destroy."));
        assert!(!out.contains("Refreshing state"));
    }
}
