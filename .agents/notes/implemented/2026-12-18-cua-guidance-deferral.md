# Defer first-party CUA guidance through its Agent-owned section

Status: implemented

## Problem

DSH 0.3 registers the Computer Use tool entry and the long `computer-use:dsh-cua` instructions as separate scoped contributions. ToolSearch already deferred `cua_run_code`, but the independent instructions remained in every initial prompt. Hiding the text in `system-prompt/assemble` would technically work, but DSH's installed plugin practices explicitly forbid using that event to add or remove tools or text.

## Decision

On DSH 0.3, when the first-party `dsh-cua` provider is active, the Session projection proves the full `computer-use:dsh-cua` instructions have not yet been admitted, and every CUA entry available to an Agent is deferred and undiscovered, register an empty same-name prompt section through `agent.ctx.get('systemPrompt')` in that Agent's own scope (no second scope). Dispose only that override when policy, discovery, provider state or projection admission changes; DSH then reveals the provider's current original text. The admission state is read only from the Session projection's current `activeSections` list (no separate loaded flag) for presentation and shadow decisions, so LRU eviction cannot re-hide or duplicate admitted guidance, and a rebuild/withdrawal that omits the section removes admission for the current request. Gate CUA execution for both Native and PTC (with mode-specific wait text) until the full CUA section has entered the model request; an unknown projection read never counts as unloaded or admitted. CUA-related sync stays in the shared workspace-runtime sync helper. The section-shadow lifecycle itself now lives in `lib/prompt-shadow.js`, shared with per-server MCP instruction deferral; the runtime owns only the policy plan and the CUA-specific guard.

## Alternatives considered

1. Rewrite the CUA section in `system-prompt/assemble`.
   - The strongest reason: the waterfall runs per request and directly yields the final prompt presentation.
   - Why rejected: DSH's installed plugin practices prohibit using that event to add/remove text or tools, and a duplicate CUA policy would bypass the section registry's ownership semantics.
2. Copy the 17K CUA manual into ToolSearch or rebuild it from method signatures.
   - The strongest reason: the text would be available to the plugin without Host registry ordering.
   - Why rejected: the manual is provider/runtime/platform-config dependent and contains safety and disruption guidance. A copy can silently omit or stale those rules, so the plugin must reveal the Host's original section instead.
3. Add a general Host tool-to-guidance association API.
   - The strongest reason: a stable cross-plugin contract would avoid knowing the first-party section identity.
   - Why rejected for this issue: no such API exists in the supported Host window and only one consumer is evidenced; the Agent-scoped named section mechanism already supplies exact ownership and disposal.

## Consequences

- Benefit: DSH 0.3 sessions that defer all CUA entry tools omit the long manual until the model has discovered CUA; the exact Host-generated text and permission behavior remain authoritative.
- Benefit: a PTC program cannot use a freshly discovered CUA entry before a subsequent request has actually admitted the instructions. Policy changes made after request assembly cannot race the guard.
- Cost: the integration is intentionally scoped to the first-party DSH 0.3 `dsh-cua` provider and its `computer-use:dsh-cua` section; other Computer Use providers retain their own behavior.
- Cost: the internal projection state advances to version 4 and replays the Session log once to derive whether the current head has admitted CUA guidance. A Host prompt rebuild that omits CUA resets this admission fact. Previously committed prompt text remains in historical Session messages until normal Host compaction; this change does not erase it retroactively.
