# Single-package super-plugin composition root and built-in Rust/WASM output compactor

Status: accepted

## Problem

`dsh-toolbox-ui` already ships MCP management, ToolSearch, Skills management, and Context observability inside one package (`cordis.patch.yml` mounts a single entry). Adding command output compaction (`输出精简` / Output Compactor) exposed two structural pressures:

1. **Entry-point coupling**: `lib/index.js` exported `McpManagerGateway` directly as `default`, and `McpManagerGateway` mounted `SkillsManagerGateway` inside its own constructor. Putting a third major capability into `McpManagerGateway` would conflate composition with MCP business logic and couple unrelated services' failure domains.
2. **Command-output compaction mechanics in DSH**: Real-host verification on DSH `0.3.0-rc.4` (and contract inspection on `0.2.2-rc.4`) established that `tools/pre-execute` explicitly excludes argument rewriting (`PreToolDecision`), `tools/execute` receives deep-frozen arguments, and `ToolExecutionSuccess.value` is not persisted into Session logs. Meanwhile, upstream `rtk 1.4.0` carries external binary distribution, per-call subprocess overhead (53–83 ms), BUSL-1.1 components, and silent fact loss (e.g., `pytest` reporting 10 of 12 failures with an erroneous `+14 more failures` footer; full-text recall reversing real provider token savings from 15,589 to 23,488).

## Decision

1. **Thin composition root inside the single package**:
   - Keep one npm package and one `cordis.patch.yml` entry (`dsh-toolbox-ui`).
   - Export a thin `ToolboxPlugin` (`default`) from `lib/index.js` with `Config = ToolboxConfigSchema` and no heavy `static inject`. It mounts `McpManagerGateway`, `SkillsManagerGateway`, and `OutputCompactorGateway` as sibling Cordis sub-plugins with independent `inject` sets and isolated fault domains.
   - Keep named exports (`McpManagerGateway`, `SkillsManagerGateway`, `checkForUpdate`, `summarizeWorkspaceRow`) for compatibility, and add `OutputCompactorGateway` and `ToolboxPlugin`.
   - Extend `lib/rpc-contract.js` and `scripts/rpc-contract.mjs` with a parameterized invocation factory supporting independent per-capability namespaces (`toolboxMcp`, `skillsManager`, `outputCompactor`).

2. **Post-execute only, pure Rust/WASM core, default off**:
   - Output Compactor hooks only `tools/post-execute` (preserving permissions, approvals, sandboxing, shell semantics, exit codes, and side effects).
   - Command classification runs in the thin TypeScript adapter (`lib/compactor/matcher.js`) via strict whitelist templates that bypass shell control operators, pipes, redirections, subexpressions, truncated streams, errors, timeouts, and unknown shapes.
   - The deterministic text-compaction core lives in `crates/compactor-core` (pure Rust, zero DSH/Cordis/FS/network dependencies, compiled to `wasm32-unknown-unknown` without WASI or `wasm-bindgen`) and ships precompiled as `lib/compactor/core.wasm`, guarded by `scripts/build-wasm.mjs --check`.
   - Default mode is `off`; supported modes are `off | shadow | active`. `output_recall` is registered only when `mode === 'active'` and at least one filter is enabled, and supports bounded selectors (`test:<nodeid>`, `lines:<start>:<count>`, `grep:<pattern>`, `tail:<n>`, bounded `full`) over session-scoped `0o600` sidecars in `~/.dsh/cache/dsh-toolbox-ui/compactor/`.
   - UI tab naming is `精简` (`Slim`) / `输出精简` (`Output Slim`), positioned between `工具` and `上下文`; it does not adopt the upstream `RTK` product name.

## Alternatives considered

1. **Separate npm/Cordis plugin package (`dsh-output-compactor`)**:
   - Strongest case: complete release-cycle and dependency separation.
   - Why rejected: product goal is a single-install super-plugin (`dsh-toolbox-ui`); capability isolation is achievable inside one package through sibling Cordis fibers and strict module boundaries without forcing users to manage multiple plugins.
2. **Bundle or shell out to upstream `rtk` binary**:
   - Strongest case: immediate access to 100+ existing filters.
   - Why rejected: external binary distribution & licensing (BUSL-1.1), 50–80 ms per-call subprocess overhead, external SQLite/config state, and verified silent fact loss on `pytest`, `git log`, logs, and JSON.
3. **Pre-execute command rewriting or transparent wrapper tool (`pwsh_rtk_pre`)**:
   - Strongest case: matches RTK's native hook architecture.
   - Why rejected: DSH explicitly forbids input rewriting in `tools/pre-execute`, freezes arguments in `tools/execute`, and a rewriting wrapper diverges policy/audit commands from Session `tool/call` logs.
4. **Pure TypeScript compaction filters without Rust/WASM**:
   - Strongest case: zero Rust toolchain in CI.
   - Why rejected: a zero-dependency Rust/WASM core enforces a hard sandbox boundary (no accidental FS/env/host coupling), provides deterministic panic containment, and can be reused independently of JS/TS host layers.

## Consequences

- Benefit: single-install super-plugin keeps independent fault domains for MCP, Skills, and Output Compactor; missing `skills` or a broken WASM module cannot take down sibling capabilities.
- Benefit: zero per-call subprocess overhead, zero external CLI requirement, zero schema tax when `mode` is `off` or `shadow`.
- Benefit: `pytest-v1` preserves 100% of failure node IDs and verified failure counts, rejecting ambiguous or mismatched outputs back to raw text.
- Cost: contributors rebuilding `lib/compactor/core.wasm` need Rust stable with `wasm32-unknown-unknown` (regular users and JS-only tests consume the precompiled `.wasm` checked by `npm run wasm:check`).
- Cost: lossy compaction still relies on local cache sidecars for same-session recall; Session logs persist only the final `tool/result.message`.

## Later evolution

[0026-output-compactor-evidence-and-rollout.md](0026-output-compactor-evidence-and-rollout.md) evolves this decision in the uncommitted v2.4.0 worktree: `output_recall` is registered only when an enabled lossy rule exists or unexpired sidecars still need recall (reversible and always-lossless rules register nothing), sidecars store a single copy (`version: 2`), `job_output` is fully protected, and two byte-reversible navigation filters join the registry. The rest of this record still applies.
