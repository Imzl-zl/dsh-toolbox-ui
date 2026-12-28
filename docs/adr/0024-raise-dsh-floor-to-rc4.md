# Raise DSH support floor to 0.3.0-rc.4

Status: accepted

Supersedes the host version floor and matrix lower leg in [0023-support-dsh-rc3-through-04-alpha.md](0023-support-dsh-rc3-through-04-alpha.md).

## Problem

Under [ADR 0023](0023-support-dsh-rc3-through-04-alpha.md), the support window started at `0.3.0-rc.3` while the CI host matrix verified `0.3.0-rc.3`, `0.3.0-rc.5`, and `0.4.0-alpha.1`. That left `0.3.0-rc.4` unexercised directly in the matrix while paying a full matrix leg for `rc.3`, which predates the current 0.3 release line users actually run.

## Decision

- Raise the DSH host lower bound from `0.3.0-rc.3` to `0.3.0-rc.4`: `>=0.3.0-rc.4 <0.4.0-0 || >=0.4.0-alpha.1 <0.5.0-0` in `engines.dsh` and every `@deepseek-ai/dsh-*` peer dependency.
- Keep Cordis (`>=4.2.1 <4.3.0-0 || >=4.2.2-alpha.3 <4.3.0-0`) and Loader (`>=1.2.1 <1.3.0-0 || >=1.2.2-alpha.3 <1.3.0-0`) peers unchanged, because `0.3.0-rc.4` and `0.3.0-rc.5` declare `4.2.1` / `1.2.1` and `0.4.0-alpha.1` declares `4.2.2-alpha.3` / `1.2.2-alpha.3`.
- Replace the `0.3.0-rc.3` matrix leg with `0.3.0-rc.4` in `scripts/host-presets.mjs` and `.github/workflows/ci.yml`, so CI verifies `0.3.0-rc.4`, `0.3.0-rc.5`, and `0.4.0-alpha.1`.
- Keep `0.3.0-rc.3` and earlier outside the new release's admission window; users on `0.3.0-rc.3` can stay on `2.2.0`.

## Alternatives considered

1. **Add `0.3.0-rc.4` as a fourth CI matrix leg while keeping `0.3.0-rc.3`**:
   - Strongest case: keeps `rc.3` admitted alongside direct `rc.4` coverage.
   - Why rejected: adds a fourth full isolated install-and-test leg on every push/PR for an older prerelease (`rc.3`) that no longer warrants maintenance cost.
2. **Keep `0.3.0-rc.3` as the lower leg and rely on semver inclusion for `rc.4`**:
   - Strongest case: zero manifest change.
   - Why rejected: leaves `rc.4` without its own real-host matrix verification and creates confusion about why `rc.3` and `rc.5` are listed without `rc.4`.

## Consequences

- `engines.dsh`, `peerDependencies`, `scripts/host-presets.mjs`, and `.github/workflows/ci.yml` align cleanly on `0.3.0-rc.4`, `0.3.0-rc.5`, and `0.4.0-alpha.1` with the same three-leg CI budget.
- `0.3.0-rc.3` is rejected by `evaluatePluginCompatibility` and npm semver for releases built after this change.

The [five-version support decision](0027-pin-five-dsh-prereleases.md) supersedes this window, peer limits and matrix for the next release. The declarations above are retained as historical implementation evidence only.
