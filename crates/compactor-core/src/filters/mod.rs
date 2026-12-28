pub mod cargo_check_v1;
pub mod cargo_test_v1;
pub mod docker_v1;
pub mod dotnet_test_v1;
pub mod eslint_v1;
pub mod gh_cli_v1;
pub mod git_diff_v1;
pub mod git_log_v1;
pub mod git_status_v1;
pub mod go_diag_v1;
pub mod go_test_v1;
pub mod jest_v1;
pub mod js_e2e_test_v1;
pub mod js_lint_v1;
pub mod json_toon_v1;
pub mod jvm_test_v1;
pub mod kubectl_v1;
pub mod native_build_v1;
pub mod navigation_v1;
pub mod node_test_v1;
pub mod pkg_manager_v1;
pub mod pytest_v1;
pub mod python_types_v1;
pub mod ruff_v1;
pub mod terminal_clean_v1;
pub mod terraform_v1;
pub mod tsc_v1;
pub mod vitest_v1;
pub mod web_build_v1;

use crate::protocol::{CoreManifest, FilterManifestItem, PROTOCOL_VERSION, TransformRequest, TransformResponse};

pub const SUPPORTED_FILTERS: &[&str] = &[
    "pytest-v1",
    "node-test-v1",
    "vitest-v1",
    "cargo-test-v1",
    "go-test-v1",
    "jest-v1",
    "js-e2e-test-v1",
    "dotnet-test-v1",
    "jvm-test-v1",
    "git-diff-v1",
    "git-log-v1",
    "git-status-v1",
    "tsc-v1",
    "eslint-v1",
    "ruff-v1",
    "cargo-check-v1",
    "python-types-v1",
    "js-lint-v1",
    "go-diag-v1",
    "native-build-v1",
    "pkg-manager-v1",
    "web-build-v1",
    "docker-v1",
    "kubectl-v1",
    "gh-cli-v1",
    "terraform-v1",
    "json-toon-v1",
    "terminal-clean-v1",
    "search-paths-v1",
    "file-list-v1",
];

const TEST_SELECTORS: &[&str] = &["test:<name>", "lines:<start>:<count>", "grep:<text>", "tail:<n>"];
const DIFF_SELECTORS: &[&str] = &[
    "file:<path>",
    "file:#<n>",
    "hunk:<path>:<n>",
    "hunk:#<n>:<m>",
    "lines:<start>:<count>",
    "grep:<text>",
    "tail:<n>",
];
const LOG_SELECTORS: &[&str] = &["commit:<hash>", "lines:<start>:<count>", "grep:<text>", "tail:<n>"];
const STATUS_SELECTORS: &[&str] = &["lines:<start>:<count>", "grep:<text>", "tail:<n>"];
const DIAG_SELECTORS: &[&str] = &["file:<path>", "lines:<start>:<count>", "grep:<text>", "tail:<n>"];
const GENERIC_SELECTORS: &[&str] = &["lines:<start>:<count>", "grep:<text>", "tail:<n>"];

pub fn manifest() -> CoreManifest {
    CoreManifest {
        protocol: PROTOCOL_VERSION,
        filters: vec![
            FilterManifestItem { id: "pytest-v1", category: "test", default_selector: "test:<nodeid>", selectors: TEST_SELECTORS },
            FilterManifestItem { id: "node-test-v1", category: "test", default_selector: "test:<name>", selectors: TEST_SELECTORS },
            FilterManifestItem { id: "vitest-v1", category: "test", default_selector: "test:<name>", selectors: TEST_SELECTORS },
            FilterManifestItem { id: "cargo-test-v1", category: "test", default_selector: "test:<name>", selectors: TEST_SELECTORS },
            FilterManifestItem { id: "go-test-v1", category: "test", default_selector: "test:<name>", selectors: TEST_SELECTORS },
            FilterManifestItem { id: "jest-v1", category: "test", default_selector: "test:<name>", selectors: TEST_SELECTORS },
            FilterManifestItem { id: "js-e2e-test-v1", category: "test", default_selector: "test:<name>", selectors: TEST_SELECTORS },
            FilterManifestItem { id: "dotnet-test-v1", category: "test", default_selector: "test:<name>", selectors: TEST_SELECTORS },
            FilterManifestItem { id: "jvm-test-v1", category: "test", default_selector: "test:<name>", selectors: TEST_SELECTORS },
            FilterManifestItem { id: "git-diff-v1", category: "git", default_selector: "file:<path>", selectors: DIFF_SELECTORS },
            FilterManifestItem { id: "git-log-v1", category: "git", default_selector: "commit:<hash>", selectors: LOG_SELECTORS },
            FilterManifestItem { id: "git-status-v1", category: "git", default_selector: "lines:1:120", selectors: STATUS_SELECTORS },
            FilterManifestItem { id: "tsc-v1", category: "diagnostics", default_selector: "file:<path>", selectors: DIAG_SELECTORS },
            FilterManifestItem { id: "eslint-v1", category: "diagnostics", default_selector: "file:<path>", selectors: DIAG_SELECTORS },
            FilterManifestItem { id: "ruff-v1", category: "diagnostics", default_selector: "file:<path>", selectors: DIAG_SELECTORS },
            FilterManifestItem { id: "cargo-check-v1", category: "diagnostics", default_selector: "file:<path>", selectors: DIAG_SELECTORS },
            FilterManifestItem { id: "python-types-v1", category: "diagnostics", default_selector: "file:<path>", selectors: DIAG_SELECTORS },
            FilterManifestItem { id: "js-lint-v1", category: "diagnostics", default_selector: "file:<path>", selectors: DIAG_SELECTORS },
            FilterManifestItem { id: "go-diag-v1", category: "diagnostics", default_selector: "file:<path>", selectors: DIAG_SELECTORS },
            FilterManifestItem { id: "native-build-v1", category: "diagnostics", default_selector: "file:<path>", selectors: DIAG_SELECTORS },
            FilterManifestItem { id: "pkg-manager-v1", category: "build", default_selector: "tail:80", selectors: GENERIC_SELECTORS },
            FilterManifestItem { id: "web-build-v1", category: "build", default_selector: "lines:1:120", selectors: GENERIC_SELECTORS },
            FilterManifestItem { id: "docker-v1", category: "cloud", default_selector: "tail:80", selectors: GENERIC_SELECTORS },
            FilterManifestItem { id: "kubectl-v1", category: "cloud", default_selector: "lines:1:120", selectors: GENERIC_SELECTORS },
            FilterManifestItem { id: "gh-cli-v1", category: "cloud", default_selector: "lines:1:120", selectors: GENERIC_SELECTORS },
            FilterManifestItem { id: "terraform-v1", category: "cloud", default_selector: "grep:# ", selectors: GENERIC_SELECTORS },
            FilterManifestItem { id: "json-toon-v1", category: "data", default_selector: "lines:1:120", selectors: GENERIC_SELECTORS },
            FilterManifestItem { id: "terminal-clean-v1", category: "generic", default_selector: "tail:80", selectors: GENERIC_SELECTORS },
            FilterManifestItem { id: "search-paths-v1", category: "navigation", default_selector: "", selectors: &[] },
            FilterManifestItem { id: "file-list-v1", category: "navigation", default_selector: "", selectors: &[] },
        ],
    }
}

pub fn dispatch(request: &TransformRequest) -> TransformResponse {
    dispatch_with_variant(request, None)
}

pub fn dispatch_with_variant(request: &TransformRequest, variant: Option<&str>) -> TransformResponse {
    match request.filter.as_str() {
        "pytest-v1" => pytest_v1::apply(request),
        "node-test-v1" => node_test_v1::apply(request),
        "vitest-v1" => vitest_v1::apply(request),
        "cargo-test-v1" => cargo_test_v1::apply(request),
        "go-test-v1" => go_test_v1::apply(request),
        "jest-v1" => jest_v1::apply(request),
        "js-e2e-test-v1" => js_e2e_test_v1::apply(request),
        "dotnet-test-v1" => dotnet_test_v1::apply(request),
        "jvm-test-v1" => jvm_test_v1::apply(request),
        "git-diff-v1" => git_diff_v1::apply(request),
        "git-log-v1" => git_log_v1::apply(request),
        "git-status-v1" => git_status_v1::apply(request),
        "tsc-v1" => tsc_v1::apply(request),
        "eslint-v1" => eslint_v1::apply(request),
        "ruff-v1" => ruff_v1::apply(request),
        "cargo-check-v1" => cargo_check_v1::apply(request),
        "python-types-v1" => python_types_v1::apply(request),
        "js-lint-v1" => js_lint_v1::apply(request),
        "go-diag-v1" => go_diag_v1::apply(request),
        "native-build-v1" => native_build_v1::apply(request),
        "pkg-manager-v1" => pkg_manager_v1::apply(request),
        "web-build-v1" => web_build_v1::apply(request),
        "docker-v1" => docker_v1::apply(request),
        "kubectl-v1" => kubectl_v1::apply(request),
        "gh-cli-v1" => gh_cli_v1::apply(request),
        "terraform-v1" => terraform_v1::apply(request),
        "json-toon-v1" => json_toon_v1::apply(request),
        "terminal-clean-v1" => terminal_clean_v1::apply(request),
        "search-paths-v1" => navigation_v1::apply(
            request,
            if variant == Some("select-string") {
                navigation_v1::Format::SelectString
            } else if variant == Some("column") {
                navigation_v1::Format::SearchColumn
            } else {
                navigation_v1::Format::Search
            },
        ),
        "file-list-v1" => navigation_v1::apply(request, navigation_v1::Format::Files),
        other => TransformResponse::keep(other, format!("unknown-filter:{other}")),
    }
}
