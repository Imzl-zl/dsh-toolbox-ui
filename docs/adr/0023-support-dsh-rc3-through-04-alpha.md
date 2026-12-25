# Support DSH 0.3.0-rc.3 through 0.4.0-alpha.1

Status: superseded by [0024-raise-dsh-floor-to-rc4.md](0024-raise-dsh-floor-to-rc4.md)

Supersedes the host and Cordis/Loader version window in [0021-narrow-support-window-to-dsh-03.md](0021-narrow-support-window-to-dsh-03.md).

## Problem

DSH `0.3.0-rc.2` predates the native registry's root `allow` filter, which arrived in `0.3.0-rc.3`. Keeping rc.2 in the active window left six admission tests gated behind capability skips instead of exercising the same supported surface on every leg.

DSH `0.4.0-alpha.1` keeps the registry, MCP, Skills, Scope, home-paths, and post-execute contracts, but moves Cordis to `4.2.2-alpha.3` and Loader/Include to `1.2.2-alpha.3`. Its compatibility gate calls `semver.satisfies(runtime, "engines.dsh", { includePrerelease: true })`, so a plain `<0.4.0` or `<0.5.0` upper bound also admits prereleases of the next tuple. npm's default peer rule is stricter: a prerelease version only matches when the same `major.minor.patch` tuple has an explicit prerelease comparator. A single `>=0.3.0-rc.3 <0.5.0-0` range therefore works in DSH but rejects `0.4.0-alpha.1` during npm peer resolution.

## Decision

- Use `>=0.3.0-rc.3 <0.4.0-0 || >=0.4.0-alpha.1 <0.5.0-0` for `engines.dsh` and every `@deepseek-ai/dsh-*` peer.
- Use `>=4.2.1 <4.3.0-0 || >=4.2.2-alpha.3 <4.3.0-0` for the Cordis peer, and `>=1.2.1 <1.3.0-0 || >=1.2.2-alpha.3 <1.3.0-0` for the Loader peer. The `4.2.0` / `1.2.0` lower bounds belonged to `0.3.0-rc.2`; `rc.3` and `rc.5` declare `4.2.1` / `1.2.1`.
- Pin the development baseline to `0.4.0-alpha.1` with Cordis `4.2.2-alpha.3` and Loader/Include `1.2.2-alpha.3`.
- Run CI and `scripts/host-matrix.mjs` across `0.3.0-rc.3`, `0.3.0-rc.5`, and `0.4.0-alpha.1`.
- Keep `0.3.0-rc.2` and earlier outside this release's admission window. Remove the six rc.2 capability-skip branches so the root-allow admission tests run on every supported leg.
- Adapt to host contracts by capability rather than by version string: prefer `tools.getRegistration()` and fall back to `tools.registered()`; consume `renderToolsSdk`'s actual declaration-map or per-tool-section layout, taking 0.4 base/sections/signatures from the host-rendered text instead of recreating private schema projection; fold `assistant/attempt` usage with the same finish-closed rule as token-meter.
- Keep historical tool-name evidence, including `ralph` and `workflow`, because `0.3.0-rc.3` and `0.3.0-rc.5` still ship them even though `0.4.0-alpha.1` removed them.

The range explicitly admits the current `0.4.0-alpha.1` prerelease and stable 0.4 patch versions. Because `0.4.0` already carries an explicit prerelease comparator, npm's default rule also accepts later prereleases on the same `0.4.0` tuple (`alpha.2`, `beta`, `rc`); those are range consequences, not individually verified releases. DSH's `includePrerelease` path is wider and accepts later prereleases on the 0.4 line. A future unlisted tuple such as `0.4.1-alpha.1`, `4.2.3-alpha.1`, or `1.2.3-alpha.1` needs an explicit range entry for npm's default peer rule; no finite static npm range can anticipate every future prerelease tuple.

### Contract audit

- `tools`: `0.4.0-alpha.1` promotes the registered-definition read to `getRegistration()` and changes `renderToolsSdk()` from declaration maps to per-tool fenced sections; confined PTC runs also strip canonical escalation fields through an internal, non-exported projection. The implementation reads both registration names and consumes the host's actual SDK text and signatures, so it does not depend on that private helper.
- `mcp-*`: no naming, lifecycle, status, or tool-sync contract change; `mcp__<server>__<name>` and `tools/post-execute` remain unchanged.
- `skills`: `SkillLookupOptions.hostIsOnlyMachine` is additive. The toolbox queries local skills without a remote `host`, so existing calls retain their meaning.
- `token-meter`: `tokenUsage` state version 3 counts a finish-closed `assistant/attempt` before a retried/recovered request without a retry event. `measure()`, `contextPressure`, and `contextBreakdown` shapes are unchanged; Context Report now follows the same usage fold.
- `typert/*`: loader semantics and manifest validation shape are unchanged (the diff is comments and generator analysis maintenance).
- `scope` and `home-paths`: no API change.
- Built-in tool catalog: `0.4.0-alpha.1` removes `ralph`, `workflow`, and `structured_output`, and moves `change_host` / `list_host` to `@deepseek-ai/dsh-exec-host-policy`. `0.3.0-rc.3` and `0.3.0-rc.5` still ship the removed names, so the UI catalog keeps the historical union while the evidence snapshot records the per-release drift.
- Output Compactor: `tools/post-execute`, shell tool names, structured output `value`, and MCP text-block shapes are unchanged; no Compactor core or filter changes are required.
- Cordis association names: `4.2.2-alpha.3` canonicalizes associated services from `remote.ns` to `remote:ns` while normalizing legacy names; the client probes the canonical name first and falls back to the legacy dot form for `4.2.1`.

## Alternatives considered

1. **Use one open-ended range `>=0.3.0-rc.3 <0.5.0-0`**:
   - Strongest case: simplest expression and DSH accepts the target alpha.
   - Why rejected: npm's default peer resolution rejects `0.4.0-alpha.1`, so installation would report an unmet peer for the primary target.
2. **Keep `<0.4.0` and rely on DSH's `includePrerelease` behavior**:
   - Strongest case: no manifest change is needed for DSH itself.
   - Why rejected: DSH would also accept `0.4.0-alpha.0`, npm rejects `0.4.0-alpha.1`, and the declaration would hide the compatibility boundary instead of expressing it.
3. **Support only the exact `0.4.0-alpha.1` prerelease and no later 0.4 releases**:
   - Strongest case: smallest tested promise.
   - Why rejected: the source audit found no separate stable-0.4 contract needing a different manifest, and an exact prerelease pin would unnecessarily block compatible 0.4 patch releases.
4. **Keep `0.3.0-rc.2` and retain the six skips**:
   - Strongest case: one more early 0.3 user group remains admitted.
   - Why rejected: the requested floor is rc.3, and keeping rc.2 preserves a capability hole that prevents the admission tests from running uniformly.

## Consequences

- npm, pnpm, and DSH accept the three verified host endpoints, while `<0.4.0-0`, `<0.5.0-0`, and `<4.3.0-0` / `<1.3.0-0` prevent prereleases of the next unsupported line from slipping through DSH's inclusive-prerelease comparison.
- Future unlisted 0.4.x prerelease tuples need a deliberate manifest update for npm, even though DSH's runtime gate is wider. This maintenance cost is explicit rather than hidden by a permissive range.
- CI pays for three full isolated host legs instead of two, and the development environment runs on the alpha Cordis/Loader line while compatibility with rc.3/rc.5 remains capability-tested.
