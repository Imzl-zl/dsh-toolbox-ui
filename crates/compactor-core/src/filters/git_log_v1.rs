use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::text::finish_replace;
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

#[derive(Debug)]
struct CommitEntry {
    short_hash: String,
    author: String,
    date: String,
    subject: String,
    body_lines: usize,
    stat_files: usize,
    stat_summary: Option<String>,
}

fn is_hex_hash(token: &str) -> bool {
    token.len() >= 7 && token.len() <= 40 && token.bytes().all(|b| b.is_ascii_hexdigit())
}

fn compact_author(raw: &str) -> String {
    if let Some((name, _)) = raw.split_once(" <") {
        let trimmed = name.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    raw.trim().to_string()
}

fn compact_date(raw: &str) -> String {
    let trimmed = raw.trim();
    let parts: Vec<&str> = trimmed.split_whitespace().collect();
    // Standard git date: "Mon Dec 21 19:48:45 2026 +0800" -> "2026 Dec 21"
    if parts.len() >= 5 && parts[4].len() == 4 && parts[4].bytes().all(|b| b.is_ascii_digit()) {
        return format!("{} {} {}", parts[4], parts[1], parts[2]);
    }
    // ISO date: "2026-12-21 19:48:45 +0800" -> "2026-12-21"
    if let Some(first) = parts.first() {
    if first.len() >= 10
        && first.is_char_boundary(10)
        && first.as_bytes()[4] == b'-'
        && first.as_bytes()[7] == b'-'
    {
            return first[..10].to_string();
        }
    }
    trimmed.to_string()
}

fn is_stat_summary_line(trimmed: &str) -> bool {
    (trimmed.contains(" file changed") || trimmed.contains(" files changed"))
        && (trimmed.contains("insertion") || trimmed.contains("deletion") || trimmed.ends_with("changed"))
}

fn is_stat_file_line(line: &str) -> bool {
    line.starts_with(' ') && line.contains(" | ")
}

fn parse_commit(block: &[&str]) -> Option<CommitEntry> {
    let first = block.first()?;
    let rest = first.strip_prefix("commit ")?;
    let mut fields = rest.split_whitespace();
    let hash = fields.next()?;
    if fields.next().is_some() {
        return None;
    }
    if !is_hex_hash(hash) {
        return None;
    }

    let mut author = String::new();
    let mut date = String::new();
    let mut subject = String::new();
    let mut body_lines = 0usize;
    let mut stat_files = 0usize;
    let mut stat_summary: Option<String> = None;
    let mut in_headers = true;

    for &line in &block[1..] {
        if in_headers {
            if line.trim().is_empty() {
                in_headers = false;
                continue;
            }
            if let Some(val) = line.strip_prefix("Author:") {
                author = compact_author(val);
            } else if let Some(val) = line.strip_prefix("Date:") {
                date = compact_date(val);
            }
            continue;
        }

        if line.starts_with("    ") {
            let msg = line.trim();
            if !msg.is_empty() {
                if subject.is_empty() {
                    subject = msg.to_string();
                } else {
                    body_lines += 1;
                }
            }
            continue;
        }

        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if is_stat_summary_line(trimmed) {
            stat_summary = Some(trimmed.to_string());
        } else if is_stat_file_line(line) {
            stat_files += 1;
        }
    }

    if subject.is_empty() {
        return None;
    }

    Some(CommitEntry {
        short_hash: hash[..hash.len().min(8)].to_string(),
        author,
        date,
        subject,
        body_lines,
        stat_files,
        stat_summary,
    })
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    if request.stdout.trim().is_empty() {
        return TransformResponse::keep(&request.filter, "empty-stdout");
    }
    let clean = clean_terminal_text(&request.stdout);
    if clean.contains("\ndiff --git ") || clean.starts_with("diff --git ") {
        return TransformResponse::keep(&request.filter, "git-log-patch-preserved");
    }

    let lines: Vec<&str> = clean.lines().collect();
    let mut starts = Vec::new();
    for (idx, line) in lines.iter().enumerate() {
        if let Some(rest) = line.strip_prefix("commit ") {
            if let Some(hash) = rest.split_whitespace().next() {
                if is_hex_hash(hash) {
                    starts.push(idx);
                }
            }
        }
    }
    if starts.len() < 2 || starts[0] != 0 {
        return TransformResponse::keep(&request.filter, "not-multi-commit-git-log");
    }

    let mut entries = Vec::with_capacity(starts.len());
    for (pos, &start) in starts.iter().enumerate() {
        let end = starts.get(pos + 1).copied().unwrap_or(lines.len());
        let Some(entry) = parse_commit(&lines[start..end]) else {
            return TransformResponse::keep(&request.filter, "malformed-commit-block");
        };
        entries.push(entry);
    }

    let mut out = String::new();
    out.push_str(&format!("git-log: {} commits\n", entries.len()));
    let mut hashes = Vec::with_capacity(entries.len());
    let mut omitted = 0usize;

    for entry in &entries {
        hashes.push(entry.short_hash.clone());
        omitted += entry.body_lines + entry.stat_files;
        out.push_str(&format!("{} {} [{}] {}", entry.short_hash, entry.date, entry.author, entry.subject));
        if entry.body_lines > 0 {
            out.push_str(&format!(" (+{} body lines)", entry.body_lines));
        }
        if let Some(stat) = &entry.stat_summary {
            out.push_str(&format!(" | {stat}"));
        }
        out.push('\n');
    }

    let losses = vec![LossItem {
        kind: "commit-body-and-stat-bars".to_string(),
        count: omitted.max(entries.len()),
        selector_hint: "commit:<hash>".to_string(),
    }];

    finish_replace(
        request,
        out,
        request.stderr.clone(),
        json!({
            "commitCount": entries.len(),
            "hashes": hashes,
        }),
        losses,
    )
}

#[cfg(test)]
mod tests {
    use super::apply;
    use crate::protocol::{Decision, PROTOCOL_VERSION, TransformRequest};

    fn req(stdout: &str) -> TransformRequest {
        TransformRequest {
            protocol: PROTOCOL_VERSION,
            filter: "git-log-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: stdout.to_string(),
            stderr: String::new(),
            exit_code: Some(0),
        }
    }

    #[test]
    fn compacts_git_log_stat_preserving_all_commits_and_subjects() {
        let raw = concat!(
            "commit ab8a38fe89be0a5b35a34071661c50c70071e732\n",
            "Merge: 6a414d6 482fe6b\n",
            "Author: Alice <alice@example.com>\n",
            "Date:   Mon Dec 21 19:48:45 2026 +0800\n",
            "\n",
            "    Merge pull request #42 from org/migrate-adrs\n",
            "    \n",
            "    docs: migrate collaboration records to ADRs\n",
            "\n",
            "commit 482fe6bf1a38152a099bd1b3047f26b1f4e71a9f\n",
            "Author: Bob <bob@example.com>\n",
            "Date:   Mon Dec 21 16:46:39 2026 +0800\n",
            "\n",
            "    docs: migrate collaboration records to ADRs\n",
            "\n",
            " .agents/notes/AGENTS.md         | 11 ----\n",
            " .agents/notes/a.md              | 39 +------------\n",
            " .agents/notes/b.md              | 32 +----------\n",
            " 3 files changed, 5 insertions(+), 77 deletions(-)\n"
        );
        let res = apply(&req(raw));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("git-log: 2 commits"));
        assert!(out.contains("ab8a38fe 2026 Dec 21 [Alice] Merge pull request #42 from org/migrate-adrs"));
        assert!(out.contains("482fe6bf 2026 Dec 21 [Bob] docs: migrate collaboration records to ADRs | 3 files changed, 5 insertions(+), 77 deletions(-)"));
        assert!(out.len() < raw.len());
    }

    #[test]
    fn keeps_raw_when_patch_diff_is_present() {
        let raw = "commit ab8a38fe89be0a5b35a34071661c50c70071e732\nAuthor: A <a@b>\nDate: Mon Dec 21 19:48:45 2026 +0800\n\n    msg\n\ndiff --git a/x b/x\n";
        let res = apply(&req(raw));
        assert_eq!(res.decision, Decision::Keep);
    }

    #[test]
    fn keeps_raw_when_commit_headers_contain_branch_or_tag_decorations() {
        let raw = "\
commit ab8a38fe89be0a5b35a34071661c50c70071e732 (HEAD -> main, tag: v1)\n\
Author: Alice <alice@example.com>\n\
Date:   Mon Dec 21 19:48:45 2026 +0800\n\
\n\
    decorated subject\n\
    body one\n\
    body two\n\
\n\
commit 482fe6bf1a38152a099bd1b3047f26b1f4e71a9f\n\
Author: Bob <bob@example.com>\n\
Date:   Mon Dec 21 16:46:39 2026 +0800\n\
\n\
    plain subject\n\
    body three\n\
    body four\n";
        let res = apply(&req(raw));
        assert_eq!(res.decision, Decision::Keep);
        assert_eq!(res.diagnostics, vec!["malformed-commit-block"]);
    }
}
