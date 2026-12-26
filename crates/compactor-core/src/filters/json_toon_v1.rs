use serde_json::{Value, json};

use crate::primitives::text::finish_replace;
use crate::primitives::toon::encode_toon;
use crate::protocol::{TransformRequest, TransformResponse};

const MIN_SAVED_BYTES: usize = 80;
const MAX_AFTER_PERCENT: usize = 85;

// For syntactically valid JSON every ':' outside a string introduces exactly
// one member. Deserializing into Value can only *lose* members, never create
// them. Compare both totals so even nested and escape-equivalent duplicate
// keys bypass compaction, without a second parser or a lossy numeric visitor.
fn source_members(valid_json: &str) -> usize {
    let mut count = 0;
    let mut quoted = false;
    let mut bytes = valid_json.bytes();
    while let Some(b) = bytes.next() {
        match b {
            b'\\' if quoted => {
                bytes.next();
            }
            b'"' => quoted = !quoted,
            b':' if !quoted => count += 1,
            _ => {}
        }
    }
    count
}

fn parsed_members(value: &Value) -> usize {
    match value {
        Value::Object(map) => map.len() + map.values().map(parsed_members).sum::<usize>(),
        Value::Array(array) => array.iter().map(parsed_members).sum(),
        _ => 0,
    }
}

pub fn apply(request: &TransformRequest) -> TransformResponse {
    let trimmed = request.stdout.trim();
    if trimmed.is_empty() {
        return TransformResponse::keep(&request.filter, "empty-stdout");
    }
    let first = trimmed.as_bytes()[0];
    if first != b'{' && first != b'[' {
        return TransformResponse::keep(&request.filter, "not-json");
    }
    let value: Value = match serde_json::from_str(trimmed) {
        Ok(v) => v,
        Err(_) => return TransformResponse::keep(&request.filter, "invalid-json"),
    };
    if source_members(trimmed) != parsed_members(&value) {
        return TransformResponse::keep(&request.filter, "duplicate-json-key");
    }
    let Some((encoded, stats)) = encode_toon(&value) else {
        return TransformResponse::keep(&request.filter, "no-uniform-table");
    };
    let before = request.stdout.len();
    let after = encoded.len();
    if after >= before
        || before.saturating_sub(after) < MIN_SAVED_BYTES
        || after * 100 > before * MAX_AFTER_PERCENT
    {
        return TransformResponse::keep(&request.filter, "insufficient-toon-gain");
    }
    finish_replace(
        request,
        encoded,
        request.stderr.clone(),
        json!({
            "lossless": true,
            "format": "toon-v1",
            "tables": stats.tables_encoded,
            "rows": stats.total_table_rows,
            "columns": stats.total_table_cols,
        }),
        Vec::new(),
    )
}

#[cfg(test)]
mod tests {
    use super::apply;
    use crate::primitives::toon::decode_toon;
    use crate::protocol::{Decision, PROTOCOL_VERSION, TransformRequest};
    use serde_json::{Value, json};

    fn req(stdout: &str) -> TransformRequest {
        TransformRequest {
            protocol: PROTOCOL_VERSION,
            filter: "json-toon-v1".to_string(),
            tool: "mcp__github__list_pull_requests".to_string(),
            stdout: stdout.to_string(),
            stderr: String::new(),
            exit_code: Some(0),
        }
    }

    #[test]
    fn converts_uniform_mcp_json_response_losslessly_and_roundtrips() {
        let mut rows = Vec::new();
        for i in 1..=12 {
            rows.push(json!({
                "number": 100 + i,
                "title": format!("feat: item {i}, with \"quotes\""),
                "state": if i % 2 == 0 { "open" } else { "closed" },
                "author": format!("dev_{i}"),
                "updatedAt": "2026-12-24T08:30:00Z",
                "draft": i % 3 == 0,
                "milestone": Value::Null,
            }));
        }
        let original = json!({ "totalCount": 12, "hasNextPage": false, "items": rows });
        let raw = serde_json::to_string(&original).unwrap();
        let res = apply(&req(&raw));
        assert_eq!(res.decision, Decision::Replace);
        assert_eq!(res.facts.as_ref().unwrap()["lossless"], true);
        assert!(res.losses.is_empty());
        let encoded = res.streams.unwrap().stdout;
        assert!(encoded.len() < raw.len());
        let decoded = decode_toon(&encoded).expect("roundtrip decode");
        assert_eq!(decoded, original);
    }

    #[test]
    fn rejects_duplicate_keys_without_touching_big_numbers_or_quoted_colons() {
        let rows = (0..12)
            .map(|_| r#"{"row_id":18446744073709551617,"event_name":"a:\"quoted\":value","is_active":true}"#)
            .collect::<Vec<_>>()
            .join(",");
        let valid = format!(r#"{{"meta":{{"state":"ok"}},"items":[{rows}]}}"#);
        let response = apply(&req(&valid));
        let text = response.streams.expect("valid input should compact").stdout;
        assert_eq!(
            decode_toon(&text).unwrap(),
            serde_json::from_str::<Value>(&valid).unwrap()
        );
        assert!(text.contains("18446744073709551617"));
        let duplicate = valid.replace(r#""state":"ok""#, r#""state":"failed","st\u0061te":"ok""#);
        let refused = apply(&req(&duplicate));
        assert_eq!(refused.decision, Decision::Keep);
        assert_eq!(refused.diagnostics, ["duplicate-json-key"]);
    }

    #[test]
    fn keeps_non_json_and_heterogeneous_json() {
        assert_eq!(apply(&req("plain text output\n")).decision, Decision::Keep);
        let hetero = serde_json::to_string(&json!([
            { "a": 1, "b": 2 },
            { "a": 1, "c": 3 },
            { "a": 1, "b": 4 }
        ]))
        .unwrap();
        assert_eq!(apply(&req(&hetero)).decision, Decision::Keep);
    }
}
