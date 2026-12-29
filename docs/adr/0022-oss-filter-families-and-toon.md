# Family-level OSS filter convergence, scalable Slim UI, and lossless TOON for MCP/JSON

Status: accepted

Extends [0020-output-compactor-architecture.md](0020-output-compactor-architecture.md).

## Problem

Expanding Output Compactor from 13 initial filters to broad open-source developer toolchains (JS/TS, Python, Rust, Go, .NET, JVM, C/C++, package managers, web bundlers, Docker, Kubernetes/Helm, GitHub CLI, Terraform) plus Phase 2 structured JSON/MCP compaction created three scaling pressures:

1. **Parser & WASM bloat**: Writing one standalone parser per CLI subcommand would duplicate column-table, `file:line:col` diagnostic, and progress-stripping logic across 40+ Rust files and bloat `lib/compactor/core.wasm`.
2. **Configuration & UI sprawl**: Exposing 40+ flat per-subcommand toggles inside a two-column split panel would bloat `cordis.patch.yml`, double trilingual dictionary maintenance, and leave large empty vertical space next to the stats column.
3. **MCP & JSON structured outputs**: Plain JSON minification saves ~3%, whereas uniform object arrays in `mcp__*` tool responses and `--json` CLI outputs repeat column keys hundreds of times; meanwhile, image blocks in `mcp__*` responses and `read`/file-reader outputs must never be corrupted.

## Decision

1. **Five parameterized pure-Rust primitives (`crates/compactor-core/src/primitives/`)**:
   - Extend `test_report.rs` and `diagnostics.rs` (generic `file:line:col` and MSBuild parsing) and add `column_table.rs`, `pkg_build.rs`, and `toon.rs` — zero `regex` crate, linear-time scanning, fail-closed on count/format ambiguity.
   - Converge filter IDs by coherent ecosystem/format family: **28 versioned filter IDs across 7 categories** (`test`, `git`, `diagnostics`, `build`, `cloud`, `data`, `generic`) covering 45+ CLI commands while preserving all 13 existing IDs unchanged (`cargo-test-v1` also handles `cargo nextest`). Fine-grained command observability stays in audit `templateId`.
2. **Full-width KPI strip + collapsible categorized whitelist UI (`lib/client/85-compactor-face.js`)**:
   - Move runtime stats to a full-width 4-column KPI strip above a full-width filter whitelist.
   - Add instant search (auto-expanding matching groups), collapsible category accordions, expand/collapse all, and per-category one-click `Toggle` controls.
3. **Lossless TOON tabularization (`json-toon-v1`) on `mcp__*` and non-file-read Shell JSON**:
   - In `tools/post-execute` (verified against `deepseek-harness/packages/mcp/mcp-client/src/tools.ts` and `packages/core/tools/src/pipeline.ts`), intercept `mcp__*` text blocks while preserving every `{ type: 'image' }` block verbatim and skipping `isError` / non-JSON payloads; also accept non-file-read shell JSON (`--json` / `-o json` / API CLIs) while strictly excluding `read` and shell file readers (`cat`, `Get-Content`, `head`, `tail`, etc.).
   - Trigger only on valid JSON with homogeneous object arrays (`>= 3` rows, `>= 2` columns, identical key sets) and `>= 15%` (`>= 80 B`) net reduction; enforce 100% semantic reversibility via independent Rust and JS TOON→JSON roundtrip oracle tests.
   - Mark `lossless: true` with zero losses so strictly reversible TOON skips sidecar writes and `[compacted ... recall: ...]` suffix overhead.

## Alternatives considered

1. **Per-tool granular filter IDs (~40+ IDs)**:
   - Strongest case: toggling `mypy` independently of `pyright` or `docker ps` independently of `docker images`.
   - Why rejected: doubles config surface, UI rows, and trilingual i18n copy with low practical user value compared to ecosystem-family IDs plus `templateId` audit attribution.
2. **Append sidecar recall hints to lossless TOON outputs**:
   - Strongest case: allows models to request original JSON syntax via `output_recall`.
   - Why rejected: adds ~35–40 tokens of recall hint per tool call even though TOON is mathematically 100% lossless and reversible.

## Consequences

- Benefit: 28 filters cover 45+ OSS CLIs + MCP/JSON TOON inside a ~315 KB precompiled `core.wasm` with zero external runtime dependencies.
- Benefit: UI stays compact and searchable across 7 categories with one-click category enablement.
- Benefit: Real MCP JSON payloads achieve 30%–55%+ net token reduction under `@deepseek-ai/dsh-token-meter` with verified exact JSON roundtrip fidelity and zero sidecar churn.
- Cost: Users wanting to disable one CLI inside a family (e.g., `mypy` only while keeping `pyright`) toggle the family ID (`python-types-v1`); fine-grained overrides can be added later if real demand emerges.

## Later evolution

[ADR 0026](0026-output-compactor-evidence-and-rollout.md) adds two reversible navigation rules to the original 28. The [fidelity review](../history/output-compactor-follow-up.md#spec) found that a Kubernetes table can lose information. The [registry](../../lib/compactor/registry.js) now requires recovery for `kubectl-v1`. TOON promises structural equivalence for supported JSON, while the navigation rules preserve the original bytes.

[ADR 0030](0030-compactor-mode-owns-builtins.md) supersedes the category controls in decision 2. The Rust primitives and format requirements remain in effect.
