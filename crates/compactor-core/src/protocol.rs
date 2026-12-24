use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const PROTOCOL_VERSION: u32 = 1;
pub const MAX_INPUT_BYTES: usize = 262_144;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransformRequest {
    pub protocol: u32,
    pub filter: String,
    pub tool: String,
    pub stdout: String,
    pub stderr: String,
    pub exit_code: Option<i32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Decision {
    Replace,
    Keep,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Streams {
    pub stdout: String,
    pub stderr: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LossItem {
    pub kind: String,
    pub count: usize,
    pub selector_hint: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilterManifestItem {
    pub id: &'static str,
    pub category: &'static str,
    pub default_selector: &'static str,
    pub selectors: &'static [&'static str],
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoreManifest {
    pub protocol: u32,
    pub filters: Vec<FilterManifestItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransformResponse {
    pub protocol: u32,
    pub filter: String,
    pub decision: Decision,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub streams: Option<Streams>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub facts: Option<Value>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub losses: Vec<LossItem>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub diagnostics: Vec<String>,
}

impl TransformResponse {
    pub fn keep(filter: impl Into<String>, diagnostic: impl Into<String>) -> Self {
        Self {
            protocol: PROTOCOL_VERSION,
            filter: filter.into(),
            decision: Decision::Keep,
            streams: None,
            facts: None,
            losses: Vec::new(),
            diagnostics: vec![diagnostic.into()],
        }
    }
}
