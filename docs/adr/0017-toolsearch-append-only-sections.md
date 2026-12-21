# ToolSearch prompt sections follow append-only stability and per-tool SDK deltas

Status: implemented

## Problem

DSH 0.3 admits system prompt updates at section granularity via an append-only log (`@deepseek-ai/dsh-system-prompt/src/admission.ts`): whenever any section's rendered text or order changes, the host appends a new `system/message` containing that entire section and retains all earlier `system/message` entries until compaction to preserve KV cache prefixes. Furthermore, omitting a previously admitted section does not withdraw it; only emitting empty text (`text: ''`) withdraws earlier instructions.

Previously, ToolSearch modeled presentation as a stateless per-step snapshot over the remaining deferred set `D = managed - discovered`:
- In PTC mode, `tools:sdk` was re-rendered as one monolithic ~80–96k section on every discovery or eviction, causing linear prompt bloat (Issue #28: 4 discoveries produced ~514k chars across 5 system messages).
- In both Native and PTC modes, `tool-search:catalog` and `tool-search:capabilities` filtered out discovered tools on each step, re-emitting the entire ~9–30k catalog on every discovery (and on DSH 0.2.2 `in-history` routes, re-emitting the entire flattened system prompt).
- When `D` became empty (all deferred tools discovered), `presentAssembly` cleared `tool-search:guidance`, omitted `tool-search:catalog` / `tool-search:capabilities`, and removed `tool_search` from `tools:sdk`—causing both unnecessary base-SDK churn on full discovery / LRU eviction and silent retention of omitted dynamic sections on DSH 0.3.

## Decision

Separate ToolSearch prompt contributions by change frequency and track explicit withdrawal via the session projection:

1. **Session-stable baseline sections (`hasManaged = managed.size > 0`)**:
   - `tool-search:guidance`, `tool-search:catalog`, and `tool-search:capabilities` are driven by the full `view.managed` set rather than `managed - discovered`, matching DSH's own `McpToolLoader.catalog()`. Their bytes stay constant across discoveries and evictions (0 bytes appended in Native mode on both 0.3 and 0.2.2, and 0 catalog churn in PTC mode).
   - In PTC mode, the base `tools:sdk` section renders only non-managed tools (`drop = managed` when `managed.size > 0`; `drop = { toolName }` when `managed.size === 0`). Because `tool_search` is never managed, the base `tools:sdk` stays byte-identical across discoveries, full discovery, and LRU evictions.
2. **Per-tool incremental SDK sections on DSH 0.3 PTC (`tools:sdk:discovered:<name>`)**:
   - On DSH 0.3 (`TOOLS_SHAPE.REGISTRY`), each currently discovered managed tool is emitted as its own section (`order = (sdkOrder ?? 5000) + 1`) containing only its `ToolArgsMap` and `ToolOutputMap` TypeScript declaration-merging blocks extracted from the host renderer's `render([schema], programFormat)` output.
   - If snippet extraction is unsupported (e.g. non-TS or altered host format), fall back cleanly to single-section `trimSdkText` with an `SDK_SPLIT_UNSUPPORTED` diagnostic.
   - On DSH 0.2.2 (`TOOLS_SHAPE.DEFINITIONS`), keep single-section `trimSdkText` because 0.2.2 flattens all sections into one string via `renderPrompt` and supports Python renderers, so splitting yields no incremental savings there.
3. **Explicit withdrawal via `discoveryProjection` (v3)**:
   - Extend `discoveryProjection` (`stateVersion: 2 -> 3`) to fold `activeSections` for ToolSearch-owned dynamic sections (`tool-search:catalog`, `tool-search:capabilities`, `tools:sdk:discovered:*`) from committed `system/message` events.
   - Whenever an active dynamic section is no longer needed (LRU eviction, MCP disconnect, tool changed to resident, or `managed.size === 0`), emit one explicit `text: ''` section (with a targeted `replacement` notice for withdrawn SDK bindings) so DSH 0.3 records withdrawal cleanly, then stop emitting it on subsequent steps so compaction rebuilds carry no empty tombstones.
4. **Unified stale-withdrawal closure, reason-specific notices, and steady-state caches**:
   - The pure protocol prefix `SDK_DISCOVERED_PREFIX` lives in zero-dependency `tool-search-state.js`; `tool-search-sdk.js` imports and re-exports it, so the state layer no longer imports the SDK renderer layer.
   - `discoveredSdkWithdrawalNotice` is the single source for withdrawal wording, split by `'evicted'`, `'merged-to-base'`, `'removed'`, and `'non-ptc'` facts. `splitSdkSections` and `presentAssembly` share the same reason rule; `withdrawStaleDiscoveredSdkSections` performs difference-based stale withdrawal after `trimSdk` unconditionally (covering skipped split, single-section fallback, premise mismatch, thrown trim, `requireDiscovery: false`, and PTC-to-Native switches), returning the original array reference when no active discovered section is stale.
   - Non-empty `tool-search:catalog` / `tool-search:capabilities` and restored `tool-search:guidance` carry `replacement: ''` for silent realignment; withdrawal sections omit `replacement` so the host writes its default withdrawal notice instead of a spurious "The following replaces..." on reopen.
   - Runtime caches the base SDK render as `{ fullText, baseText }` (32-entry FIFO keyed by revision/mode/language/programFormat/toolName), each final discovered section text or `null` extraction failure (512-entry FIFO keyed by revision/mode/language/actual format/name), and the fallback single-section text per agent (16-entry FIFO keyed by revision/mode/language/programFormat/toolName/state.version). Premise mismatches and split failures backfill the normalized full/base render into the base cache, `trimSdkText` reuses a verified `cachedFullText` to skip the full re-render, and steady-state assemblies—including persistent premise mismatch and split-unsupported fallback paths—perform zero host `render` calls; each newly discovered tool or changed fallback text renders once, and a revision change rebuilds the caches immediately.
   - Removed the production-unreferenced `deferredWorkFor`; `nativeDeferralFor` is the real native deferral contract covered by the pending/restored projection tests.

## Alternatives considered

### A. Keep filtering `tool-search:catalog` by `deferred`, split catalog per MCP server
- **Strongest case**: Each server's catalog section is smaller (~1–3k chars), so removing a discovered tool from its server section costs less than re-emitting the whole catalog, and the catalog strictly reflects only still-unloaded names.
- **Why rejected**: Even split per server, discovering tools from a large server (e.g. 30–100 tools) still re-emits that server's section on every discovery, multiplies section count by server count, and still triggers full-prompt re-emission on DSH 0.2.2 `in-history` routes. Keeping one catalog over `view.managed` achieves strict 0-byte churn on discovery across both generations and matches DSH's first-party `McpToolLoader.catalog()`.

### B. Omit `tools:sdk:discovered:<name>` completely and rely solely on `tool_search` return values in PTC
- **Strongest case**: Zero `system/message` growth in PTC mode at all, since `tool_search` already returns `parameters` and a compact `signature` inside the program.
- **Why rejected**: In PTC mode, `tool_search` runs inside `run_code` (`tool/ptc-dispatch`), not as a surface `tool/result` message. The model may inspect only a subset of the search result (or chain calls in one program), and after compaction the earlier `run_code` output is summarized away while `discoveryProjection` still treats those tools as discovered. Per-tool `tools:sdk:discovered:<name>` sections keep discovered bindings durable across turns and compaction at O(single tool) cost.

### C. Track emitted sections in an in-memory `WeakMap<agent, Set<string>>` or read `session.snapshotEvents()`
- **Strongest case**: Avoids bumping `discoveryProjection` `stateVersion` from 2 to 3.
- **Why rejected**: An in-memory `WeakMap` loses state across process restarts and session resumes (causing leaked unwithdrawn sections after resume), and `session.eventAt()` / `session.snapshotEvents()` are deprecated in DSH 0.3 with new call sites prohibited. Folding `activeSections` in `discoveryProjection` is synchronous, pure, durable across resume/fork/compaction, and costs zero work on unrelated events.

## Consequences

### Benefits
- Eliminates O(N × BaseSize) linear system prompt bloat in DSH 0.3 PTC mode (~97% reduction in per-discovery incremental prompt size in Issue #28's scenario).
- Eliminates all discovery-induced system prompt re-emission (0 bytes) in Native mode on both DSH 0.3 and DSH 0.2.2 `in-history` routes.
- Fixes silent section retention on DSH 0.3 when defer is disabled or tools are evicted/disconnected, while keeping compaction rebuilds free of empty section tombstones.
- Eliminates the `hasManaged` vs `deferred.size === 0` split between `execute` and `presentAssembly`, and eliminates `discoveryTextFor` cache invalidation on every discovery.
- Prevents stale single-tool sections from surviving any transition path (tool becomes resident, disconnect, `requireDiscovery: false`, fallback single section, premise mismatch, PTC-to-Native) and gives each reason factually accurate wording.
- Restores strict one-way module dependencies and steady-state O(1) SDK rendering cost per assembly.

### Costs
- **Contract change**: Already-discovered tools remain listed in `tool-search:catalog` and `tool-search:capabilities` until removed from `managed`, and `tool-search:guidance` / `tool_search` stay present when `managed.size > 0` even if `deferred.size === 0`. Existing unit tests asserting the old `D`-filtered catalog / `D = ∅` disappearance must be updated alongside `docs/mcp-tool-search-design.md`.
- **Format coupling**: Extracting `ToolArgsMap` and `ToolOutputMap` from host `render([schema])` relies on DSH 0.3's 0-indented `interface ToolArgsMap {` / `interface ToolOutputMap {` / `type ToolName = keyof ToolOutputMap` layout; mitigated by strict anchor verification and automatic fallback to `trimSdkText`.
- **Projection version bump**: Bumping `discoveryProjection` `stateVersion` from 2 to 3 causes existing sessions to re-fold once on next open (fast, automatic per DSH's projection contract).
- **Cache state**: Base, per-tool, and per-agent fallback SDK caches are bounded (32 and 512 entries, 16 entries per agent); entries are keyed by view revision plus mode/language/format and discovery membership so schema revisions or discovery changes rebuild immediately instead of serving stale declarations.
