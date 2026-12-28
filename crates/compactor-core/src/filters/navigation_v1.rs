pub use crate::primitives::path_runs::Format;
use crate::primitives::text::finish_replace;
use crate::protocol::{TransformRequest, TransformResponse};
use serde_json::json;

pub fn apply(request: &TransformRequest, format: Format) -> TransformResponse {
    if request.exit_code != Some(0) || !request.stderr.is_empty() {
        return TransformResponse::keep(&request.filter, "non-clean-output");
    }
    let Some(packed) = format.compact(&request.stdout) else {
        return TransformResponse::keep(&request.filter, "ambiguous-path-output");
    };
    let before = request.stdout.len();
    let saved = before.saturating_sub(packed.len());
    if saved < 80 || saved * 100 < before * 15 {
        return TransformResponse::keep(&request.filter, "insufficient-path-gain");
    }
    finish_replace(
        request,
        packed,
        String::new(),
        json!({ "lossless": true, "format": request.filter }),
        Vec::new(),
    )
}
