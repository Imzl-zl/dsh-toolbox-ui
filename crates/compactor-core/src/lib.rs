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
                    filters::dispatch(&request)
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
    fn exports_filter_manifest_matching_supported_filters() {
        let out: Value = serde_json::from_slice(&manifest_bytes()).unwrap();
        assert_eq!(out["protocol"], PROTOCOL_VERSION);
        let filters = out["filters"].as_array().expect("filters array");
        assert_eq!(filters.len(), crate::filters::SUPPORTED_FILTERS.len());
        for (item, expected_id) in filters.iter().zip(crate::filters::SUPPORTED_FILTERS.iter()) {
            assert_eq!(item["id"].as_str(), Some(*expected_id));
            assert!(!item["category"].as_str().unwrap_or("").is_empty());
            assert!(!item["defaultSelector"].as_str().unwrap_or("").is_empty());
            assert!(!item["selectors"].as_array().unwrap().is_empty());
        }
    }
}
