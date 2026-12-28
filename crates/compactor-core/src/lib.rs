pub mod ansi;
pub mod filters;
pub mod primitives;
pub mod protocol;

use protocol::{MAX_INPUT_BYTES, PROTOCOL_VERSION, TransformRequest, TransformResponse};

pub fn transform_bytes(input: &[u8]) -> Vec<u8> {
    let response = if input.len() > MAX_INPUT_BYTES {
        TransformResponse::keep("", format!("input-exceeds-limit:{}", MAX_INPUT_BYTES))
    } else {
        match serde_json::from_slice::<TransformRequest>(input) {
            Ok(request) => {
                if request.protocol != PROTOCOL_VERSION {
                    TransformResponse::keep(
                        request.filter,
                        format!(
                            "unsupported-protocol:got={},expected={}",
                            request.protocol, PROTOCOL_VERSION
                        ),
                    )
                } else {
                    let variant = if matches!(
                        request.filter.as_str(),
                        "search-paths-v1" | "file-list-v1"
                    ) {
                        serde_json::from_slice::<serde_json::Value>(input)
                            .ok()
                            .and_then(|value| value.get("variant").and_then(|v| v.as_str()).map(str::to_owned))
                    } else {
                        None
                    };
                    filters::dispatch_with_variant(&request, variant.as_deref())
                }
            }
            Err(error) => TransformResponse::keep("", format!("invalid-request-json:{error}")),
        }
    };
    serde_json::to_vec(&response).unwrap_or_else(|_| {
        br#"{"protocol":1,"filter":"","decision":"keep","diagnostics":["serialize-failed"]}"#.to_vec()
    })
}

pub fn manifest_bytes() -> Vec<u8> {
    serde_json::to_vec(&filters::manifest()).unwrap_or_else(|_| {
        br#"{"protocol":1,"filters":[]}"#.to_vec()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut buffer = Vec::<u8>::with_capacity(len);
    let ptr = buffer.as_mut_ptr();
    std::mem::forget(buffer);
    ptr
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn transform(ptr: *mut u8, len: usize) -> u64 {
    let input = unsafe { Vec::from_raw_parts(ptr, len, len) };
    let output = transform_bytes(&input).into_boxed_slice();
    let out_ptr = output.as_ptr() as u32;
    let out_len = output.len() as u32;
    std::mem::forget(output);
    ((out_ptr as u64) << 32) | (out_len as u64)
}

#[unsafe(no_mangle)]
pub extern "C" fn manifest() -> u64 {
    let output = manifest_bytes().into_boxed_slice();
    let out_ptr = output.as_ptr() as u32;
    let out_len = output.len() as u32;
    std::mem::forget(output);
    ((out_ptr as u64) << 32) | (out_len as u64)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    drop(unsafe { Vec::from_raw_parts(ptr, len, len) });
}

#[cfg(test)]
mod tests {
    use super::{manifest_bytes, transform_bytes};
    use crate::protocol::{MAX_INPUT_BYTES, PROTOCOL_VERSION};
    use serde_json::{Value, json};

    #[test]
    fn rejects_unsupported_protocol_version() {
        let payload = serde_json::to_vec(&json!({
            "protocol": PROTOCOL_VERSION + 1,
            "filter": "pytest-v1",
            "tool": "pwsh",
            "stdout": "1 passed in 0.01s\n",
            "stderr": "",
            "exitCode": 0
        }))
        .unwrap();
        let out: Value = serde_json::from_slice(&transform_bytes(&payload)).unwrap();
        assert_eq!(out["decision"], "keep");
        assert!(out["diagnostics"][0].as_str().unwrap().starts_with("unsupported-protocol"));
    }

    #[test]
    fn rejects_oversized_input() {
        let payload = vec![b'a'; MAX_INPUT_BYTES + 1];
        let out: Value = serde_json::from_slice(&transform_bytes(&payload)).unwrap();
        assert_eq!(out["decision"], "keep");
        assert!(out["diagnostics"][0].as_str().unwrap().starts_with("input-exceeds-limit"));
    }

    #[test]
    fn rejects_malformed_json_without_panicking() {
        let out: Value = serde_json::from_slice(&transform_bytes(b"{not-json")).unwrap();
        assert_eq!(out["decision"], "keep");
        assert!(out["diagnostics"][0].as_str().unwrap().starts_with("invalid-request-json"));
    }

    #[test]
    fn reversible_navigation_preserves_eols_markers_and_block_boundaries() {
        let mut request = json!({
            "protocol": PROTOCOL_VERSION, "tool": "pwsh", "filter": "search-paths-v1",
            "stderr": "", "exitCode": 0,
        });
        let response = |r: &Value| -> Value {
            serde_json::from_slice(&transform_bytes(&serde_json::to_vec(r).unwrap())).unwrap()
        };
        let path = r#"C:\src\含 空格\a.long-name.rs"#;
        let pair = format!("{path}:21:x:y\r\n{path}:22:  indented\r\n");
        let search = format!("a:2:first\r\n\r\n{}b:3:last", pair.repeat(12));
        request["stdout"] = json!(search);
        let result = response(&request);
        assert_eq!(result["decision"], "replace");
        assert_eq!(result["facts"]["lossless"], true);
        let encoded = result["streams"]["stdout"].as_str().unwrap();
        assert_eq!(
            encoded.split_once("\r\n").unwrap().1,
            format!("a:2:first\r\n\r\n@file {path}\r\n{}@end\r\nb:3:last", "21:x:y\r\n22:  indented\r\n".repeat(12))
        );
        for suffix in ["@end", "bad-format", "broken:row:text", "src/a:42:\x1b[32mhi", "src/a:8:hello\n"] {
            request["stdout"] = json!(format!("{search}\r\n{suffix}"));
            assert_eq!(response(&request)["decision"], "keep");
        }
        request["filter"] = json!("file-list-v1");
        let files = "lib/settings/views/A.ts\nlib/settings/views/b.ts\n".repeat(20);
        request["stdout"] = json!(files);
        let result = response(&request);
        assert_eq!(result["decision"], "replace");
        let encoded = result["streams"]["stdout"].as_str().unwrap();
        assert_eq!(
            encoded.split_once('\n').unwrap().1,
            format!("@dir lib/settings/views/\n{}@end\n", "A.ts\nb.ts\n".repeat(20))
        );
        for suffix in ["@file a", "lib/settings/views/@end", "bad\0name", "\"git\\123\""] {
            request["stdout"] = json!(format!("{files}{suffix}"));
            assert_eq!(response(&request)["decision"], "keep");
        }
        request["stdout"] = json!(files);
        request["exitCode"] = json!(1);
        assert_eq!(response(&request)["decision"], "keep");
        request["exitCode"] = json!(0);
        request["stderr"] = json!("partial results\n");
        assert_eq!(response(&request)["decision"], "keep");
    }

    #[test]
    fn navigation_rejects_ambiguous_path_colons_and_requires_select_string_variant() {
        let mut request = json!({
            "protocol": PROTOCOL_VERSION, "tool": "pwsh", "filter": "search-paths-v1",
            "stderr": "", "exitCode": 0,
        });
        let response = |r: &Value| -> Value {
            serde_json::from_slice(&transform_bytes(&serde_json::to_vec(r).unwrap())).unwrap()
        };
        request["stdout"] = json!("dir/foo:1:2:text\n".repeat(20));
        assert_eq!(response(&request)["decision"], "keep");
        request["variant"] = json!("column");
        let path = r#"C:\src\含 空格\a.long-name.rs"#;
        request["stdout"] = json!(format!("{path}:21:7:x:y\n").repeat(20));
        let column = response(&request);
        assert_eq!(column["decision"], "replace");
        let column_output = column["streams"]["stdout"].as_str().unwrap();
        assert!(
            column_output.starts_with("[search:")
                && column_output.contains("@file C:\\src\\含 空格\\a.long-name.rs\n21:7:x:y\n")
                && column_output.ends_with("@end\n"),
            "{column_output}"
        );

        let select_string = "> src/a.ts:1:one\n  src/a.ts:2:two\n".repeat(20);
        request["variant"] = json!(null);
        request["stdout"] = json!(select_string);
        assert_eq!(response(&request)["decision"], "keep");
        request["variant"] = json!("select-string");
        let result = response(&request);
        assert_eq!(result["decision"], "replace");
        let encoded = result["streams"]["stdout"].as_str().unwrap();
        assert!(
            encoded.contains("@file src/a.ts\n> 1:one\n  2:two\n")
                && encoded.ends_with("@end\n"),
            "{encoded}"
        );
        request["stdout"] = json!(format!("src/a.ts:1:one\n").repeat(20));
        let plain_select = response(&request);
        assert_eq!(plain_select["decision"], "replace");
        assert!(plain_select["streams"]["stdout"].as_str().unwrap().contains("@file src/a.ts\n"));

        request["filter"] = json!("file-list-v1");
        request["variant"] = json!("select-string");
        request["stdout"] = json!("src/a.ts\n".repeat(20));
        assert_eq!(response(&request)["decision"], "keep");
    }

    #[test]
    fn exports_filter_manifest_matching_supported_filters() {
        let out: Value = serde_json::from_slice(&manifest_bytes()).unwrap();
        assert_eq!(out["protocol"], PROTOCOL_VERSION);
        let filters = out["filters"].as_array().expect("filters array");
        assert_eq!(filters.len(), crate::filters::SUPPORTED_FILTERS.len());
        for (item, expected_id) in filters.iter().zip(crate::filters::SUPPORTED_FILTERS.iter()) {
            assert_eq!(item["id"].as_str(), Some(*expected_id));
            assert!(!item["category"].as_str().unwrap_or("").is_empty());
            if matches!(*expected_id, "search-paths-v1" | "file-list-v1") {
                assert_eq!(item["defaultSelector"], "");
                assert_eq!(item["selectors"], json!([]));
            } else {
                assert!(!item["defaultSelector"].as_str().unwrap_or("").is_empty());
                assert!(!item["selectors"].as_array().unwrap().is_empty());
            }
        }
    }
}
