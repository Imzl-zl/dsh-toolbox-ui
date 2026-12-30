# Defer MCP server instructions with the server's own tool policy

Status: implemented

## Problem

DSH 0.3's MCP client registers each global server's `instructions` as a `mcp:<server>` prompt section (order 3100, `interpolate:false`, up to 32 KB per server). ToolSearch deferred the server's tool schemas but left that independent section in every prompt, so a deferred server still paid most of its prompt cost before the model had discovered any of its tools. Issue #37 is that gap, not a bug in schema deferral.

Three boundaries decide the shape of the fix:

1. Project connections register their section in the connection's sibling scope, so it never enters the Agent prompt. Only global/profile servers have anything to defer.
2. `system-prompt/assemble` is a waterfall over the final section list, but DSH's installed plugin practices forbid using it to add or remove text owned by another plugin. The Host also captures the result for `system/message` admission; mutating it would forge an admission fact.
3. The Host's `mcp-resource-servers` section lists **every** provider registered with `mcpResources` (the MCP client registers `connection.resources` unconditionally for each connection), so it cannot distinguish servers that actually expose resources. An "instructions stay resident when resources exist" exception built on that section would never fire in a real composition.

## Decision

On DSH 0.3 only, when `requireDiscovery` is on and the Session projection is ready, register an empty same-name `mcp:<server>` section through the Agent's own `systemPrompt` service for a global server whose **entire** currently available entry set is deferred and undiscovered. Dispose that override when any entry is discovered, the server gains a resident entry, the policy stops deferring it, or the Agent is disposed/reloaded; the Host then reveals its current original text verbatim. Admitted `mcp:<server>` sections are tracked as a monotonic fact in the Session projection (`activeSections`), so LRU eviction never re-hides or re-appends admitted instructions.

The section-shadow lifecycle is shared with first-party CUA guidance in `lib/prompt-shadow.js`: Agent-scoped records, reassertion after `system-prompt/change`, `agent/disposed`, and plugin-unload cleanup live there; the runtime owns only the policy plan (which servers/entries are eligible) and the pre-shadow capture of original instruction text for the catalog's one-line purpose summaries.

An exception is deliberately absent: the existing per-server/per-tool loading policy is the only switch. A server whose instructions must stay resident is marked resident, which also keeps its tools resident. No new config key, panel control, or second policy axis is introduced.

## Alternatives considered

1. Clear `mcp:<server>` text inside `system-prompt/assemble` whenever the server's tools are undiscovered.
   - The strongest reason: one per-request pass, no section registry, and it also covers project/global scopes uniformly.
   - Why rejected: it edits another plugin's owned text in a waterfall the Host uses to capture admission; installed plugin practices forbid that, and a second copy of the deferral decision would drift from the policy/discovery facts.
2. Copy or regenerate the server's instructions from tool descriptions and expose them through a ToolSearch section.
   - The strongest reason: no cross-plugin section identity or ordering would be needed.
   - Why rejected: instructions are server-authored operational and safety constraints. A copy goes stale on reconnect/upgrade and can silently drop constraints; the Host's original section must remain the authority.
3. Keep instructions resident for every server with a `resources` provider.
   - The strongest reason: resource reads may depend on server guidance.
   - Why rejected: the Host exposes no "has resources capability" fact, and `mcp-resource-servers` lists all providers, so the rule would either never apply or would require guessing from tool names.
4. Hide instructions for all deferred servers and re-show only after every tool is discovered.
   - The strongest reason: maximum context saving and a simple per-server rule.
   - Why rejected: a long session would re-hide instructions after eviction and append the original text again. Admission must be monotonic; re-appending the same section costs more than leaving it visible.
5. Add an explicit "defer instructions" checkbox per server.
   - The strongest reason: lets users keep guidance for resource-heavy servers without changing tool latency.
   - Why rejected: two switches for one decision invite "tools deferred but instructions resident" configurations that are hard to explain and test, and the evidence (issue #37) asks for a default, not another axis.

## Consequences

- Benefit: a 0.3 session that defers a global server omits its instructions until the model discovers one of its tools; the exact Host-generated text and reconnect behavior remain authoritative.
- Benefit: the catalog keeps the server name, tool count, and a one-line purpose summary from a pre-shadow assembly, so the model can still decide to search. The cache is display-only and best-effort; when it is unavailable the summary degrades to name plus tool count.
- Benefit: CUA and MCP deferral now share one shadow lifecycle (registration, provider replacement, disposal, hot unload), removing a duplicated 150-line implementation.
- Cost: in PTC, a program that discovers a tool and calls it in the same program runs before the next request admits the instructions. There is no MCP equivalent of the CUA guard, and adding one would reject calls that were already bound; the call is allowed and only the guidance appears one request later. This is recorded as a known asymmetry, not a silent guarantee.
- Cost: the projection state advances to version 6 and replays the Session log once to derive admitted `mcp:<server>` sections. Sessions that already admitted instructions keep them visible.
- Cost: no resource-capability exception exists. A server that must keep instructions resident has to be configured resident, which also keeps its tools resident.
- Cost: 0.2.2 is unchanged: the mechanism relies on 0.3's Agent-scoped scoped section shadow and is gated by the registry tools shape.

目录组头的“一行用途摘要”已由[只引用完整元数据并按确定证据加载](0034-toolsearch-evidence-loading-and-bounded-metadata.md)调整为预算内完整说明正文或省略；说明遮罩、单调准入与按需边界继续有效。

预遮罩原文的按 Agent 归属、宿主撤回识别，以及发现后能力段保持稳定的规则见[来源用途选择不随遮罩显隐改写](0035-toolsearch-stable-source-cues.md)。
