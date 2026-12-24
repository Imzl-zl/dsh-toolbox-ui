# Narrow supported DSH host window to >=0.3.0-rc.2 <0.4.0

Status: accepted

Supersedes [0016-single-package-two-host-generations.md](0016-single-package-two-host-generations.md) on the lower bound of the supported DSH host window.

## Problem

Keeping DSH `0.2.2` inside the active release support window (`>=0.2.2-rc.4 <0.4.0`) forced new capabilities built for DSH `0.3` (such as Output Compactor's categorized storage via `dshPath` / `dshCachePath` in `@deepseek-ai/dsh-home-paths` and `0.3`-era host contracts) to carry compatibility shims for `0.2.2` packages that lack those APIs, while CI still paid full isolated matrix runs for two legacy `0.2.2` legs.

The maintainer explicitly confirmed on 2026-12-23 to drop `0.2.x` support and narrow the window to `>=0.3.0-rc.2 <0.4.0`.

## Decision

- Narrow `engines.dsh` and all `@deepseek-ai/dsh-*` `peerDependencies` in `package.json` to `>=0.3.0-rc.2 <0.4.0`.
- Narrow `@deepseek-ai/cordis` peer to `>=4.2.0 <4.3.0` and `@deepseek-ai/cordis-plugin-loader` peer to `>=1.2.0 <1.3.0` (verified directly against `deepseek-harness` tags `dsh-v0.3.0-rc.2` and `dsh-v0.3.0-rc.4`).
- Replace the CI and `scripts/host-presets.mjs` host matrix legs with `0.3.0-rc.2` (lower bound, Cordis `4.2.0` / Loader `1.2.0`) and `0.3.0-rc.4` (current baseline, Cordis `4.2.1` / Loader `1.2.1`).
- Users staying on DSH `0.2.2` remain on the published `2.1.0` release on npm.

## Alternatives considered

1. **Keep `>=0.2.2-rc.4 <0.4.0` and add fallback shims for missing `0.3` exports (`dshPath` / `dshCachePath`)**:
   - Strongest case: `0.2.2` users could install future `2.2+` versions.
   - Why rejected: maintainer explicitly chose to drop `0.2.x` and focus architecture and testing on `>=0.3.0-rc.2`.
2. **Jump straight to `>=0.3.0-rc.4 <0.4.0`**:
   - Strongest case: single RC baseline.
   - Why rejected: `0.3.0-rc.2` already ships the full `0.3` registry, `dsh-home-paths` (`dshPath` / `dshCachePath`), and `post-execute` surface with identical source code to `0.3.0-rc.4`, so starting at `0.3.0-rc.2` keeps recent `0.3` users covered at zero extra complexity.

## Consequences

- Benefit: new capabilities (`lib/compactor/*`) directly consume `0.3` host primitives (`dshPath`, `dshCachePath`, `TypertRemoteService`, `dsh-tool-registry-*`) without legacy fallback branches.
- Benefit: CI host matrix verifies both ends of the `0.3` window (`0.3.0-rc.2` and `0.3.0-rc.4`) cleanly.
- Cost: DSH `0.2.x` hosts are rejected at install/compatibility check time and stay on `2.1.0`.

Superseded on the supported host and Cordis/Loader version window by [0023-support-dsh-rc3-through-04-alpha.md](0023-support-dsh-rc3-through-04-alpha.md).
