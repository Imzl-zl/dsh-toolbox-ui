use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::text::finish_replace;
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Section {
    Header,
    Staged,
    Unstaged,
    Unmerged,
    Untracked,
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    if request.stdout.trim().is_empty() {
        return TransformResponse::keep(&request.filter, "empty-stdout");
    }
    let clean = clean_terminal_text(&request.stdout);
    let lines: Vec<&str> = clean.lines().collect();
    let Some(first) = lines.first().map(|l| l.trim()) else {
        return TransformResponse::keep(&request.filter, "empty-stdout");
    };
    if !(first.starts_with("On branch ")
        || first.starts_with("HEAD detached ")
        || first.starts_with("Not currently on any branch")
        || first.starts_with("interactive rebase in progress")
        || first.starts_with("rebase in progress"))
    {
        return TransformResponse::keep(&request.filter, "not-long-git-status");
    }

    let mut section = Section::Header;
    let mut header_lines: Vec<String> = Vec::new();
    let mut staged: Vec<String> = Vec::new();
    let mut unstaged: Vec<String> = Vec::new();
    let mut unmerged: Vec<String> = Vec::new();
    let mut untracked: Vec<String> = Vec::new();
    let mut hint_lines_removed = 0usize;

    for &line in &lines {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.starts_with("(use \"git ") || trimmed.starts_with("  (use \"git ") {
            hint_lines_removed += 1;
            continue;
        }
        if trimmed == "Changes to be committed:" {
            section = Section::Staged;
            continue;
        }
        if trimmed == "Changes not staged for commit:" {
            section = Section::Unstaged;
            continue;
        }
        if trimmed == "Unmerged paths:" {
            section = Section::Unmerged;
            continue;
        }
        if trimmed == "Untracked files:" {
            section = Section::Untracked;
            continue;
        }
        if trimmed.starts_with("no changes added to commit")
            || trimmed.starts_with("nothing added to commit")
            || trimmed.starts_with("nothing to commit")
        {
            hint_lines_removed += 1;
            continue;
        }

        match section {
            Section::Header => header_lines.push(trimmed.to_string()),
            Section::Staged => {
                if line.starts_with('\t') {
                    staged.push(trimmed.to_string());
                } else {
                    return TransformResponse::keep(&request.filter, "unexpected-staged-line");
                }
            }
            Section::Unstaged => {
                if line.starts_with('\t') {
                    unstaged.push(trimmed.to_string());
                } else {
                    return TransformResponse::keep(&request.filter, "unexpected-unstaged-line");
                }
            }
            Section::Unmerged => {
                if line.starts_with('\t') {
                    unmerged.push(trimmed.to_string());
                } else {
                    return TransformResponse::keep(&request.filter, "unexpected-unmerged-line");
                }
            }
            Section::Untracked => {
                if line.starts_with('\t') {
                    untracked.push(trimmed.to_string());
                } else {
                    return TransformResponse::keep(&request.filter, "unexpected-untracked-line");
                }
            }
        }
    }

    if hint_lines_removed == 0 {
        return TransformResponse::keep(&request.filter, "no-boilerplate-to-compact");
    }

    let mut out = String::new();
    for h in &header_lines {
        out.push_str(h);
        out.push('\n');
    }
    if !unmerged.is_empty() {
        out.push_str(&format!("unmerged ({}):\n", unmerged.len()));
        for item in &unmerged {
            out.push_str(&format!("  {item}\n"));
        }
    }
    if !staged.is_empty() {
        out.push_str(&format!("staged ({}):\n", staged.len()));
        for item in &staged {
            out.push_str(&format!("  {item}\n"));
        }
    }
    if !unstaged.is_empty() {
        out.push_str(&format!("unstaged ({}):\n", unstaged.len()));
        for item in &unstaged {
            out.push_str(&format!("  {item}\n"));
        }
    }
    if !untracked.is_empty() {
        out.push_str(&format!("untracked ({}):\n", untracked.len()));
        for item in &untracked {
            out.push_str(&format!("  {item}\n"));
        }
    }
    if unmerged.is_empty() && staged.is_empty() && unstaged.is_empty() && untracked.is_empty() {
        out.push_str("clean\n");
    }

    finish_replace(
        request,
        out,
        request.stderr.clone(),
        json!({
            "branch": header_lines.first().cloned().unwrap_or_default(),
            "unmerged": unmerged.len(),
            "staged": staged.len(),
            "unstaged": unstaged.len(),
            "untracked": untracked.len(),
        }),
        vec![LossItem {
            kind: "git-status-usage-hints".to_string(),
            count: hint_lines_removed,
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
            filter: "git-status-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: stdout.to_string(),
            stderr: String::new(),
            exit_code: Some(0),
        }
    }

    #[test]
    fn compacts_long_git_status_keeping_every_single_file_path() {
        let mut raw = String::from(
            "On branch feat/output-compactor\n\
             Your branch is ahead of 'origin/main' by 2 commits.\n\
               (use \"git push\" to publish your local commits)\n\n\
             Changes to be committed:\n\
               (use \"git restore --staged <file>...\" to unstage)\n\
             \tnew file:   crates/compactor-core/src/lib.rs\n\n\
             Changes not staged for commit:\n\
               (use \"git add <file>...\" to update what will be committed)\n\
               (use \"git restore <file>...\" to discard changes in working directory)\n",
        );
        for i in 0..25 {
            raw.push_str(&format!("\tmodified:   lib/file_{i:02}.js\n"));
        }
        raw.push_str(
            "\nUntracked files:\n\
               (use \"git add <file>...\" to include in what will be committed)\n\
             \tdocs/new.md\n\n\
             no changes added to commit (use \"git add\" and/or \"git commit -a\")\n",
        );
        let res = apply(&req(&raw));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("On branch feat/output-compactor"));
        assert!(out.contains("staged (1):"));
        assert!(out.contains("unstaged (25):"));
        assert!(out.contains("untracked (1):"));
        for i in 0..25 {
            assert!(out.contains(&format!("lib/file_{i:02}.js")));
        }
        assert!(!out.contains("use \"git "));
        assert!(out.len() < raw.len());
    }
}
