use serde_json::json;

use crate::ansi::clean_terminal_text;
use crate::primitives::text::finish_replace;
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

const SMALL_DIFF_KEEP_THRESHOLD: usize = 2048;
const MAX_FULL_HUNK_LINES: usize = 24;
const LONG_HUNK_HEAD_LINES: usize = 10;
const LONG_HUNK_TAIL_LINES: usize = 4;

#[derive(Debug)]
struct DiffHunk<'a> {
    header: &'a str,
    lines: Vec<&'a str>,
    added: usize,
    removed: usize,
}

#[derive(Debug)]
struct DiffFile<'a> {
    path: String,
    status: String,
    is_lockfile: bool,
    is_binary: bool,
    added: usize,
    removed: usize,
    hunks: Vec<DiffHunk<'a>>,
}

fn is_lockfile_path(path: &str) -> bool {
    let base = path.rsplit(['/', '\\']).next().unwrap_or(path);
    matches!(
        base,
        "package-lock.json"
            | "pnpm-lock.yaml"
            | "yarn.lock"
            | "Cargo.lock"
            | "go.sum"
            | "poetry.lock"
            | "uv.lock"
            | "composer.lock"
            | "Gemfile.lock"
            | "Pipfile.lock"
            | "flake.lock"
            | "bun.lock"
            | "bun.lockb"
    )
}

fn parse_quoted_git_token(input: &str, start: usize) -> Option<(String, usize)> {
    let bytes = input.as_bytes();
    if bytes.get(start) != Some(&b'"') {
        return None;
    }
    let mut out = Vec::new();
    let mut index = start + 1;
    while index < bytes.len() {
        match bytes[index] {
            b'"' => return String::from_utf8(out).ok().map(|path| (path, index + 1)),
            b'\\' => {
                index += 1;
                let escaped = *bytes.get(index)?;
                match escaped {
                    b'\\' | b'"' => out.push(escaped),
                    b't' => out.push(b'\t'),
                    b'n' => out.push(b'\n'),
                    b'r' => out.push(b'\r'),
                    b'b' => out.push(8),
                    b'f' => out.push(12),
                    b'v' => out.push(11),
                    b'0'..=b'7' => {
                        let mut value = 0u32;
                        let mut digits = 0usize;
                        while digits < 3 && index < bytes.len() && matches!(bytes[index], b'0'..=b'7') {
                            value = value * 8 + u32::from(bytes[index] - b'0');
                            index += 1;
                            digits += 1;
                        }
                        if value > 255 {
                            return None;
                        }
                        out.push(value as u8);
                        continue;
                    }
                    _ => return None,
                }
                index += 1;
            }
            byte => {
                out.push(byte);
                index += 1;
            }
        }
    }
    None
}

fn parse_git_path_value(raw: &str) -> Option<String> {
    if raw.starts_with('"') {
        let (value, end) = parse_quoted_git_token(raw, 0)?;
        return (end == raw.len()).then_some(value);
    }
    (!raw.is_empty()).then_some(raw.to_string())
}

fn parse_diff_git_path(line: &str) -> Option<String> {
    let rest = line.strip_prefix("diff --git ")?;
    if rest.starts_with('"') {
        let (old, old_end) = parse_quoted_git_token(rest, 0)?;
        if rest.as_bytes().get(old_end) != Some(&b' ') {
            return None;
        }
        let (new, new_end) = parse_quoted_git_token(rest, old_end + 1)?;
        if new_end != rest.len() || !old.starts_with("a/") || !new.starts_with("b/") {
            return None;
        }
        return Some(new[2..].to_string());
    }

    let rest = rest.strip_prefix("a/")?;
    let mut candidates = Vec::new();
    let mut search_from = 0usize;
    while let Some(relative) = rest[search_from..].find(" b/") {
        let split = search_from + relative;
        let left = &rest[..split];
        let right = &rest[split + 3..];
        if !left.is_empty() && !right.is_empty() {
            candidates.push((left, right));
        }
        search_from = split + 1;
    }
    let equal: Vec<&str> = candidates
        .iter()
        .filter_map(|(left, right)| (left == right).then_some(*left))
        .collect();
    if equal.len() == 1 {
        return Some(equal[0].to_string());
    }
    if candidates.len() == 1 {
        return Some(candidates[0].1.to_string());
    }
    None
}

fn parse_diff_files<'a>(lines: &[&'a str]) -> Option<Vec<DiffFile<'a>>> {
    let mut files: Vec<DiffFile<'a>> = Vec::new();
    let mut current: Option<DiffFile<'a>> = None;
    let mut current_hunk: Option<DiffHunk<'a>> = None;
    let mut rename_from: Option<String> = None;

    let finish_hunk = |file: &mut DiffFile<'a>, hunk_slot: &mut Option<DiffHunk<'a>>| {
        if let Some(hunk) = hunk_slot.take() {
            file.added += hunk.added;
            file.removed += hunk.removed;
            file.hunks.push(hunk);
        }
    };

    for &line in lines {
        if line.starts_with("diff --git ") {
            if let Some(mut prev) = current.take() {
                finish_hunk(&mut prev, &mut current_hunk);
                files.push(prev);
            }
            rename_from = None;
            let path = parse_diff_git_path(line)?;
            let is_lockfile = is_lockfile_path(&path);
            current = Some(DiffFile {
                path,
                status: "modified".to_string(),
                is_lockfile,
                is_binary: false,
                added: 0,
                removed: 0,
                hunks: Vec::new(),
            });
            continue;
        }

        let Some(file) = current.as_mut() else {
            if !line.trim().is_empty() {
                return None;
            }
            continue;
        };

        if line.starts_with("@@ ") && line.contains(" @@") {
            finish_hunk(file, &mut current_hunk);
            current_hunk = Some(DiffHunk {
                header: line,
                lines: Vec::new(),
                added: 0,
                removed: 0,
            });
            continue;
        }

        if let Some(hunk) = current_hunk.as_mut() {
            if line.starts_with('+') && !line.starts_with("+++ ") {
                hunk.added += 1;
            } else if line.starts_with('-') && !line.starts_with("--- ") {
                hunk.removed += 1;
            }
            hunk.lines.push(line);
            continue;
        }

        if line.starts_with("new file mode ") {
            file.status = "new".to_string();
        } else if line.starts_with("deleted file mode ") {
            file.status = "deleted".to_string();
        } else if let Some(from) = line.strip_prefix("rename from ") {
            rename_from = Some(parse_git_path_value(from)?);
        } else if let Some(to) = line.strip_prefix("rename to ") {
            let to_str = parse_git_path_value(to)?;
            file.path = to_str.clone();
            file.is_lockfile = is_lockfile_path(&file.path);
            if let Some(from) = rename_from.take() {
                file.status = format!("renamed from {from}");
            } else {
                file.status = "renamed".to_string();
            }
        } else if line.starts_with("Binary files ") || line == "GIT binary patch" {
            file.is_binary = true;
        } else if line.starts_with("copy from ") || line.starts_with("copy to ") {
            return None;
        }
    }

    if let Some(mut prev) = current.take() {
        finish_hunk(&mut prev, &mut current_hunk);
        files.push(prev);
    }

    if files.is_empty() { None } else { Some(files) }
}

fn render_compact_hunk(out: &mut String, file_index: usize, hunk_index: usize, hunk: &DiffHunk<'_>) -> usize {
    out.push_str(hunk.header);
    out.push('\n');

    if hunk.lines.len() > MAX_FULL_HUNK_LINES {
        for &line in &hunk.lines[..LONG_HUNK_HEAD_LINES] {
            out.push_str(line);
            out.push('\n');
        }
        let omitted = hunk.lines.len() - LONG_HUNK_HEAD_LINES - LONG_HUNK_TAIL_LINES;
        out.push_str(&format!(
            "... ({omitted} lines omitted in hunk #{hunk_index}, +{}/-{}; recall: hunk:#{file_index}:{hunk_index})\n",
            hunk.added, hunk.removed
        ));
        for &line in &hunk.lines[hunk.lines.len() - LONG_HUNK_TAIL_LINES..] {
            out.push_str(line);
            out.push('\n');
        }
        return omitted;
    }

    let mut omitted = 0usize;
    let mut idx = 0usize;
    while idx < hunk.lines.len() {
        if hunk.lines[idx].starts_with(' ') {
            let run_start = idx;
            while idx < hunk.lines.len() && hunk.lines[idx].starts_with(' ') {
                idx += 1;
            }
            let run_len = idx - run_start;
            if run_len > 3 {
                out.push_str(hunk.lines[run_start]);
                out.push('\n');
                let mid_omitted = run_len - 2;
                omitted += mid_omitted;
                out.push_str(&format!("... ({mid_omitted} unchanged context lines)\n"));
                out.push_str(hunk.lines[idx - 1]);
                out.push('\n');
            } else {
                for &line in &hunk.lines[run_start..idx] {
                    out.push_str(line);
                    out.push('\n');
                }
            }
        } else {
            out.push_str(hunk.lines[idx]);
            out.push('\n');
            idx += 1;
        }
    }
    omitted
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    if request.stdout.trim().is_empty() {
        return TransformResponse::keep(&request.filter, "empty-stdout");
    }
    let clean = clean_terminal_text(&request.stdout);
    let lines: Vec<&str> = clean.lines().collect();
    let Some(files) = parse_diff_files(&lines) else {
        return TransformResponse::keep(&request.filter, "not-unified-git-diff");
    };

    let has_lockfile = files.iter().any(|f| f.is_lockfile);
    if request.stdout.len() <= SMALL_DIFF_KEEP_THRESHOLD && !has_lockfile {
        return TransformResponse::keep(&request.filter, "small-diff-preserved");
    }

    let total_added: usize = files.iter().map(|f| f.added).sum();
    let total_removed: usize = files.iter().map(|f| f.removed).sum();
    let total_hunks: usize = files.iter().map(|f| f.hunks.len()).sum();

    let mut out = String::new();
    out.push_str(&format!(
        "git-diff: {} files (+{}/-{}, {} hunks)\n",
        files.len(),
        total_added,
        total_removed,
        total_hunks
    ));

    let mut total_omitted = 0usize;
    let mut lockfiles_folded = 0usize;
    let mut file_paths = Vec::with_capacity(files.len());
    let mut first_loss_selector: Option<String> = None;

    for (file_offset, file) in files.iter().enumerate() {
        let file_index = file_offset + 1;
        file_paths.push(file.path.clone());
        if file.is_lockfile {
            lockfiles_folded += 1;
            let hunk_lines: usize = file.hunks.iter().map(|h| h.lines.len()).sum();
            total_omitted += hunk_lines;
            if hunk_lines > 0 && first_loss_selector.is_none() {
                first_loss_selector = Some(format!("file:#{file_index}"));
            }
            out.push_str(&format!(
                "--- {} [lockfile, {}]: +{}/-{}, {} hunks (folded; recall: file:#{})\n",
                file.path,
                file.status,
                file.added,
                file.removed,
                file.hunks.len(),
                file_index
            ));
            continue;
        }
        if file.is_binary {
            out.push_str(&format!("--- {} [binary, {}]\n", file.path, file.status));
            continue;
        }
        out.push_str(&format!(
            "--- {} [{}]: +{}/-{}, {} hunks\n",
            file.path,
            file.status,
            file.added,
            file.removed,
            file.hunks.len()
        ));
        for (hunk_idx, hunk) in file.hunks.iter().enumerate() {
            let omitted = render_compact_hunk(&mut out, file_index, hunk_idx + 1, hunk);
            total_omitted += omitted;
            if omitted > 0 && first_loss_selector.is_none() {
                first_loss_selector = Some(format!("hunk:#{file_index}:{}", hunk_idx + 1));
            }
        }
    }

    let losses = if total_omitted > 0 {
        vec![LossItem {
            kind: "diff-context-and-lockfiles".to_string(),
            count: total_omitted,
            selector_hint: first_loss_selector.unwrap_or_else(|| "lines:1:120".to_string()),
        }]
    } else {
        Vec::new()
    };

    finish_replace(
        request,
        out,
        request.stderr.clone(),
        json!({
            "files": file_paths,
            "fileCount": files.len(),
            "added": total_added,
            "removed": total_removed,
            "hunks": total_hunks,
            "lockfilesFolded": lockfiles_folded,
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
            filter: "git-diff-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: stdout.to_string(),
            stderr: String::new(),
            exit_code: Some(0),
        }
    }

    #[test]
    fn keeps_small_code_diff_intact() {
        let small = "\
diff --git a/src/a.js b/src/a.js\n\
index 111..222 100644\n\
--- a/src/a.js\n\
+++ b/src/a.js\n\
@@ -1,3 +1,3 @@\n\
 const a = 1;\n\
-const b = 2;\n\
+const b = 3;\n";
        let res = apply(&req(small));
        assert_eq!(res.decision, Decision::Keep);
        assert_eq!(res.diagnostics, vec!["small-diff-preserved"]);
    }

    #[test]
    fn folds_lockfile_and_long_hunk_while_preserving_all_paths_hunk_headers_and_counts() {
        let mut raw = String::from(
            "diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml\n\
             index aaa..bbb 100644\n\
             --- a/pnpm-lock.yaml\n\
             +++ b/pnpm-lock.yaml\n\
             @@ -1,40 +1,40 @@\n",
        );
        for i in 0..40 {
            raw.push_str(&format!("-  pkg-{i}: 1.0.0\n+  pkg-{i}: 1.0.1\n"));
        }
        raw.push_str(
            "diff --git a/src/core.ts b/src/core.ts\n\
             index ccc..ddd 100644\n\
             --- a/src/core.ts\n\
             +++ b/src/core.ts\n\
             @@ -10,5 +10,35 @@ export function run() {\n",
        );
        for i in 0..35 {
            raw.push_str(&format!("+  const line_{i} = computeValue({i});\n"));
        }
        let res = apply(&req(&raw));
        assert_eq!(res.decision, Decision::Replace);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("git-diff: 2 files (+75/-40, 2 hunks)"));
        assert!(out.contains("pnpm-lock.yaml [lockfile, modified]: +40/-40, 1 hunks"));
        assert!(out.contains("src/core.ts [modified]: +35/-0, 1 hunks"));
        assert!(out.contains("@@ -10,5 +10,35 @@ export function run() {"));
        assert!(out.contains("recall: hunk:#2:1"));
        assert!(out.len() < raw.len());
    }

    #[test]
    fn keeps_copy_detection_metadata_instead_of_mislabelling_the_target() {
        let mut raw = String::from(
            "diff --git a/src/source.txt b/src/copy.txt\n\
             similarity index 71%\n\
             copy from src/source.txt\n\
             copy to src/copy.txt\n\
             index aaa..bbb 100644\n\
             --- a/src/source.txt\n\
             +++ b/src/copy.txt\n\
             @@ -1,60 +1,60 @@\n",
        );
        for i in 0..60 {
            raw.push_str(&format!("-source line {i} {}\n+copy line {i} {}\n", "a".repeat(24), "b".repeat(24)));
        }
        assert!(raw.len() > super::SMALL_DIFF_KEEP_THRESHOLD);
        let res = apply(&req(&raw));
        assert_eq!(res.decision, Decision::Keep);
        assert_eq!(res.diagnostics, vec!["not-unified-git-diff"]);
    }
}
