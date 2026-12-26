export const FILTER_CATEGORIES = Object.freeze(['navigation', 'test', 'git', 'diagnostics', 'build', 'cloud', 'data', 'generic'])

const TEST_SELECTORS = Object.freeze(['test:<name>', 'lines:<start>:<count>', 'grep:<text>', 'tail:<n>'])
const DIFF_SELECTORS = Object.freeze(['file:<path>', 'hunk:<path>:<n>', 'lines:<start>:<count>', 'grep:<text>', 'tail:<n>'])
const LOG_SELECTORS = Object.freeze(['commit:<hash>', 'lines:<start>:<count>', 'grep:<text>', 'tail:<n>'])
const STATUS_SELECTORS = Object.freeze(['lines:<start>:<count>', 'grep:<text>', 'tail:<n>'])
const DIAG_SELECTORS = Object.freeze(['file:<path>', 'lines:<start>:<count>', 'grep:<text>', 'tail:<n>'])
const GENERIC_SELECTORS = Object.freeze(['lines:<start>:<count>', 'grep:<text>', 'tail:<n>'])

export const FILTER_SPECS = Object.freeze([
  Object.freeze({ id: 'pytest-v1', category: 'test', defaultSelector: 'test:<nodeid>', selectors: TEST_SELECTORS }),
  Object.freeze({ id: 'node-test-v1', category: 'test', defaultSelector: 'test:<name>', selectors: TEST_SELECTORS }),
  Object.freeze({ id: 'vitest-v1', category: 'test', defaultSelector: 'test:<name>', selectors: TEST_SELECTORS }),
  Object.freeze({ id: 'cargo-test-v1', category: 'test', defaultSelector: 'test:<name>', selectors: TEST_SELECTORS }),
  Object.freeze({ id: 'go-test-v1', category: 'test', defaultSelector: 'test:<name>', selectors: TEST_SELECTORS }),
  Object.freeze({ id: 'jest-v1', category: 'test', defaultSelector: 'test:<name>', selectors: TEST_SELECTORS }),
  Object.freeze({ id: 'js-e2e-test-v1', category: 'test', defaultSelector: 'test:<name>', selectors: TEST_SELECTORS }),
  Object.freeze({ id: 'dotnet-test-v1', category: 'test', defaultSelector: 'test:<name>', selectors: TEST_SELECTORS }),
  Object.freeze({ id: 'jvm-test-v1', category: 'test', defaultSelector: 'test:<name>', selectors: TEST_SELECTORS }),
  Object.freeze({ id: 'git-diff-v1', category: 'git', defaultSelector: 'file:<path>', selectors: DIFF_SELECTORS }),
  Object.freeze({ id: 'git-log-v1', category: 'git', defaultSelector: 'commit:<hash>', selectors: LOG_SELECTORS }),
  Object.freeze({ id: 'git-status-v1', category: 'git', defaultSelector: 'lines:1:120', selectors: STATUS_SELECTORS }),
  Object.freeze({ id: 'tsc-v1', category: 'diagnostics', defaultSelector: 'file:<path>', selectors: DIAG_SELECTORS }),
  Object.freeze({ id: 'eslint-v1', category: 'diagnostics', defaultSelector: 'file:<path>', selectors: DIAG_SELECTORS }),
  Object.freeze({ id: 'ruff-v1', category: 'diagnostics', defaultSelector: 'file:<path>', selectors: DIAG_SELECTORS }),
  Object.freeze({ id: 'cargo-check-v1', category: 'diagnostics', defaultSelector: 'file:<path>', selectors: DIAG_SELECTORS }),
  Object.freeze({ id: 'python-types-v1', category: 'diagnostics', defaultSelector: 'file:<path>', selectors: DIAG_SELECTORS }),
  Object.freeze({ id: 'js-lint-v1', category: 'diagnostics', defaultSelector: 'file:<path>', selectors: DIAG_SELECTORS }),
  Object.freeze({ id: 'go-diag-v1', category: 'diagnostics', defaultSelector: 'file:<path>', selectors: DIAG_SELECTORS }),
  Object.freeze({ id: 'native-build-v1', category: 'diagnostics', defaultSelector: 'file:<path>', selectors: DIAG_SELECTORS }),
  Object.freeze({ id: 'pkg-manager-v1', category: 'build', defaultSelector: 'tail:80', selectors: GENERIC_SELECTORS }),
  Object.freeze({ id: 'web-build-v1', category: 'build', defaultSelector: 'lines:1:120', selectors: GENERIC_SELECTORS }),
  Object.freeze({ id: 'docker-v1', category: 'cloud', defaultSelector: 'tail:80', selectors: GENERIC_SELECTORS }),
  Object.freeze({ id: 'kubectl-v1', category: 'cloud', defaultSelector: 'lines:1:120', selectors: GENERIC_SELECTORS, lossless: true }),
  Object.freeze({ id: 'gh-cli-v1', category: 'cloud', defaultSelector: 'lines:1:120', selectors: GENERIC_SELECTORS }),
  Object.freeze({ id: 'terraform-v1', category: 'cloud', defaultSelector: 'grep:# ', selectors: GENERIC_SELECTORS }),
  Object.freeze({ id: 'json-toon-v1', category: 'data', defaultSelector: 'lines:1:120', selectors: GENERIC_SELECTORS, lossless: true }),
  Object.freeze({ id: 'terminal-clean-v1', category: 'generic', defaultSelector: 'tail:80', selectors: GENERIC_SELECTORS }),
  Object.freeze({ id: 'search-paths-v1', category: 'navigation', defaultSelector: '', selectors: Object.freeze([]), reversible: true }),
  Object.freeze({ id: 'file-list-v1', category: 'navigation', defaultSelector: '', selectors: Object.freeze([]), reversible: true }),
])

export const SUPPORTED_FILTERS = Object.freeze(FILTER_SPECS.map((spec) => spec.id))

export const FILTER_SPEC_BY_ID = Object.freeze(
  Object.fromEntries(FILTER_SPECS.map((spec) => [spec.id, spec])),
)

export function getFilterSpec(filterId) {
  return FILTER_SPEC_BY_ID[filterId] ?? null
}
