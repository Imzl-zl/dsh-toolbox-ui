use serde_json::json;

use crate::primitives::text::finish_replace;
use crate::protocol::{LossItem, TransformRequest, TransformResponse};

const MIN_DATA_URI_BASE64_LEN: usize = 256;
const MIN_RAW_BASE64_LEN: usize = 512;

#[derive(Default)]
struct CleanStats {
    ansi_removed: usize,
    progress_overwrites: usize,
    deduped_lines: usize,
    base64_elided: usize,
    blank_lines_collapsed: usize,
}

fn strip_ansi_preserving_cr(input: &str, stats: &mut CleanStats) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut idx = 0usize;
    while idx < bytes.len() {
        if bytes[idx] == 0x1b {
            let start = idx;
            idx += 1;
            if idx >= bytes.len() {
                stats.ansi_removed += idx - start;
                break;
            }
            match bytes[idx] {
                b'[' => {
                    idx += 1;
                    while idx < bytes.len() {
                        let b = bytes[idx];
                        idx += 1;
                        if (0x40..=0x7e).contains(&b) {
                            break;
                        }
                    }
                }
                b']' => {
                    idx += 1;
                    while idx < bytes.len() {
                        let b = bytes[idx];
                        idx += 1;
                        if b == 0x07 {
                            break;
                        }
                        if b == 0x1b && idx < bytes.len() && bytes[idx] == b'\\' {
                            idx += 1;
                            break;
                        }
                    }
                }
                _ => {
                    idx += 1;
                }
            }
            stats.ansi_removed += idx - start;
            continue;
        }
        let ch = input[idx..].chars().next().unwrap();
        out.push(ch);
        idx += ch.len_utf8();
    }
    out
}

fn is_base64_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'='
}

fn elide_base64_in_line(line: &str, stats: &mut CleanStats) -> String {
    if line.len() < MIN_DATA_URI_BASE64_LEN {
        return line.to_string();
    }
    let bytes = line.as_bytes();
    let mut out = String::with_capacity(line.len());
    let mut idx = 0usize;
    while idx < bytes.len() {
        // Check data:<mime>;base64,<payload>
        if line[idx..].starts_with("data:") {
            if let Some(rel) = line[idx..].find(";base64,") {
                if rel <= 80 {
                    let payload_start = idx + rel + ";base64,".len();
                    let mut payload_end = payload_start;
                    while payload_end < bytes.len() && is_base64_byte(bytes[payload_end]) {
                        payload_end += 1;
                    }
                    let payload_len = payload_end - payload_start;
                    if payload_len >= MIN_DATA_URI_BASE64_LEN {
                        let total_len = payload_end - idx;
                        out.push_str(&format!("[elided data-uri base64: {total_len} chars]"));
                        stats.base64_elided += 1;
                        idx = payload_end;
                        continue;
                    }
                }
            }
        }

        // Check long standalone raw base64 token (>= 512 chars)
        if is_base64_byte(bytes[idx]) {
            let prev_ok = idx == 0 || !is_base64_byte(bytes[idx - 1]);
            if prev_ok {
                let mut end = idx;
                let mut has_upper = false;
                let mut has_lower = false;
                let mut has_digit = false;
                while end < bytes.len() && is_base64_byte(bytes[end]) {
                    let b = bytes[end];
                    if b.is_ascii_uppercase() {
                        has_upper = true;
                    } else if b.is_ascii_lowercase() {
                        has_lower = true;
                    } else if b.is_ascii_digit() {
                        has_digit = true;
                    }
                    end += 1;
                }
                let len = end - idx;
                if len >= MIN_RAW_BASE64_LEN && has_upper && has_lower && has_digit {
                    out.push_str(&format!("[elided base64: {len} chars]"));
                    stats.base64_elided += 1;
                    idx = end;
                    continue;
                }
                out.push_str(&line[idx..end]);
                idx = end;
                continue;
            }
        }

        let ch = line[idx..].chars().next().unwrap();
        out.push(ch);
        idx += ch.len_utf8();
    }
    out
}

fn clean_stream(raw: &str, stats: &mut CleanStats) -> String {
    if raw.is_empty() {
        return String::new();
    }
    let trailing_newline = raw.ends_with('\n');
    let no_ansi = strip_ansi_preserving_cr(raw, stats);
    let crlf_fixed = no_ansi.replace("\r\n", "\n");

    let mut logical_lines: Vec<String> = Vec::new();
    for segment in crlf_fixed.split('\n') {
        let resolved = if segment.contains('\r') {
            let parts: Vec<&str> = segment.split('\r').collect();
            if parts.len() > 1 {
                stats.progress_overwrites += parts.len() - 1;
            }
            parts
                .iter()
                .rev()
                .find(|part| !part.trim().is_empty())
                .copied()
                .unwrap_or("")
        } else {
            segment
        };
        let trimmed_end = resolved.trim_end_matches([' ', '\t']);
        let line = elide_base64_in_line(trimmed_end, stats);
        logical_lines.push(line);
    }

    if trailing_newline && logical_lines.last().is_some_and(|l| l.is_empty()) {
        logical_lines.pop();
    }

    let mut out_lines: Vec<String> = Vec::with_capacity(logical_lines.len());
    let mut idx = 0usize;
    while idx < logical_lines.len() {
        let mut end = idx + 1;
        while end < logical_lines.len() && logical_lines[end] == logical_lines[idx] {
            end += 1;
        }
        let count = end - idx;
        let current = &logical_lines[idx];
        if current.is_empty() {
            out_lines.push(String::new());
            if count > 1 {
                stats.blank_lines_collapsed += count - 1;
            }
        } else if count >= 3 {
            out_lines.push(format!("{current} [×{count}]"));
            stats.deduped_lines += count - 1;
        } else {
            for _ in 0..count {
                out_lines.push(current.clone());
            }
        }
        idx = end;
    }

    let mut result = out_lines.join("\n");
    if trailing_newline && !result.is_empty() {
        result.push('\n');
    }
    result
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    if request.stdout.is_empty() && request.stderr.is_empty() {
        return TransformResponse::keep(&request.filter, "empty-output");
    }

    let mut stats = CleanStats::default();
    let cleaned_out = clean_stream(&request.stdout, &mut stats);
    let cleaned_err = clean_stream(&request.stderr, &mut stats);

    let before_bytes = request.stdout.len() + request.stderr.len();
    let after_bytes = cleaned_out.len() + cleaned_err.len();
    if after_bytes >= before_bytes {
        return TransformResponse::keep(&request.filter, "no-cleaning-gain");
    }

    let mut losses = Vec::new();
    if stats.progress_overwrites > 0 {
        losses.push(LossItem {
            kind: "progress-overwrites".to_string(),
            count: stats.progress_overwrites,
            selector_hint: "tail:80".to_string(),
        });
    }
    if stats.deduped_lines > 0 {
        losses.push(LossItem {
            kind: "repeated-lines".to_string(),
            count: stats.deduped_lines,
            selector_hint: "lines:1:120".to_string(),
        });
    }
    if stats.base64_elided > 0 {
        losses.push(LossItem {
            kind: "base64-blobs".to_string(),
            count: stats.base64_elided,
            selector_hint: "grep:base64".to_string(),
        });
    }

    let lossless = losses.is_empty();
    finish_replace(
        request,
        cleaned_out,
        cleaned_err,
        json!({
            "lossless": lossless,
            "ansiRemovedBytes": stats.ansi_removed,
            "progressOverwrites": stats.progress_overwrites,
            "dedupedLines": stats.deduped_lines,
            "base64Elided": stats.base64_elided,
            "blankLinesCollapsed": stats.blank_lines_collapsed,
        }),
        losses,
    )
}

#[cfg(test)]
mod tests {
    use super::apply;
    use crate::protocol::{Decision, PROTOCOL_VERSION, TransformRequest};

    fn req(stdout: &str, stderr: &str) -> TransformRequest {
        TransformRequest {
            protocol: PROTOCOL_VERSION,
            filter: "terminal-clean-v1".to_string(),
            tool: "pwsh".to_string(),
            stdout: stdout.to_string(),
            stderr: stderr.to_string(),
            exit_code: Some(0),
        }
    }

    #[test]
    fn strips_ansi_and_blank_runs_as_lossless() {
        let raw = "\x1b[32mStep 1\x1b[0m   \r\n\r\n\r\n\r\n\x1b[33mStep 2\x1b[0m\t\r\n";
        let res = apply(&req(raw, ""));
        assert_eq!(res.decision, Decision::Replace);
        assert_eq!(res.facts.as_ref().unwrap()["lossless"], true);
        assert!(res.losses.is_empty());
        assert_eq!(res.streams.unwrap().stdout, "Step 1\n\nStep 2\n");
    }

    #[test]
    fn collapses_cr_progress_repeated_lines_and_base64_with_losses() {
        let b64 = "AbCdEfGh01234567".repeat(40);
        let raw = format!(
            "Downloading 10%\rDownloading 50%\rDownloading 100% done\n\
             retrying connection...\n\
             retrying connection...\n\
             retrying connection...\n\
             retrying connection...\n\
             retrying connection...\n\
             image: data:image/png;base64,{b64}\n"
        );
        let res = apply(&req(&raw, ""));
        assert_eq!(res.decision, Decision::Replace);
        assert_eq!(res.facts.as_ref().unwrap()["lossless"], false);
        assert_eq!(res.losses.len(), 3);
        let out = res.streams.unwrap().stdout;
        assert!(out.contains("Downloading 100% done"));
        assert!(!out.contains("Downloading 10%"));
        assert!(out.contains("retrying connection... [×5]"));
        assert!(out.contains("[elided data-uri base64:"));
        assert!(out.len() < raw.len());
    }

    #[test]
    fn keeps_clean_plain_text_untouched() {
        let raw = "line one\nline two\nline three\n";
        let res = apply(&req(raw, ""));
        assert_eq!(res.decision, Decision::Keep);
        assert_eq!(res.diagnostics, vec!["no-cleaning-gain"]);
    }
}
