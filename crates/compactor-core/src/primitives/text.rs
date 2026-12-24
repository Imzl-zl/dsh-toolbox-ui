use serde_json::Value;

use crate::protocol::{Decision, LossItem, PROTOCOL_VERSION, Streams, TransformRequest, TransformResponse};

pub fn combine_streams(request: &TransformRequest) -> Option<String> {
    let out_empty = request.stdout.trim().is_empty();
    let err_empty = request.stderr.trim().is_empty();
    if out_empty && err_empty {
        return None;
    }
    if err_empty {
        Some(request.stdout.clone())
    } else if out_empty {
        Some(request.stderr.clone())
    } else {
        Some(format!("{}\n{}", request.stdout, request.stderr))
    }
}

pub fn finish_replace(
    request: &TransformRequest,
    stdout: String,
    stderr: String,
    facts: Value,
    losses: Vec<LossItem>,
) -> TransformResponse {
    let before_bytes = request.stdout.len() + request.stderr.len();
    let after_bytes = stdout.len() + stderr.len();
    if after_bytes >= before_bytes {
        return TransformResponse::keep(&request.filter, "not-smaller");
    }
    TransformResponse {
        protocol: PROTOCOL_VERSION,
        filter: request.filter.clone(),
        decision: Decision::Replace,
        streams: Some(Streams { stdout, stderr }),
        facts: Some(facts),
        losses,
        diagnostics: Vec::new(),
    }
}

pub fn looks_like_duration(token: &str) -> bool {
    if token.len() < 2 {
        return false;
    }
    let num = if let Some(stripped) = token.strip_suffix("ms") {
        stripped
    } else if let Some(stripped) = token.strip_suffix('s') {
        stripped
    } else {
        return false;
    };
    !num.is_empty()
        && num.bytes().all(|byte| byte.is_ascii_digit() || byte == b'.')
        && num.bytes().any(|byte| byte.is_ascii_digit())
}

pub fn is_file_line_location(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with('E') || trimmed.starts_with('>') {
        return false;
    }
    let search_start = if trimmed.len() >= 3
        && trimmed.as_bytes()[0].is_ascii_alphabetic()
        && trimmed.as_bytes()[1] == b':'
        && (trimmed.as_bytes()[2] == b'\\' || trimmed.as_bytes()[2] == b'/')
    {
        2
    } else {
        0
    };
    let Some(rel_colon) = trimmed[search_start..].find(':') else {
        return false;
    };
    let colon = search_start + rel_colon;
    let file = &trimmed[..colon];
    if file.is_empty() || file.contains(' ') {
        return false;
    }
    let rest = &trimmed[colon + 1..];
    let (line_no, tail) = match rest.split_once(':') {
        Some((num, after)) => (num, Some(after.trim())),
        None => (rest, None),
    };
    if line_no.is_empty() || !line_no.bytes().all(|byte| byte.is_ascii_digit()) {
        return false;
    }
    tail.is_none_or(|after| !after.is_empty())
}

pub fn parse_usize_prefix(input: &str) -> Option<(usize, &str)> {
    let trimmed = input.trim_start();
    let end = trimmed
        .bytes()
        .take_while(|byte| byte.is_ascii_digit())
        .count();
    if end == 0 {
        return None;
    }
    let value = trimmed[..end].parse::<usize>().ok()?;
    Some((value, &trimmed[end..]))
}
