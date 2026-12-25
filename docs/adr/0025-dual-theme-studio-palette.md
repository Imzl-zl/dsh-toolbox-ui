# Dual-theme studio palette synced with DSH light and dark modes

Status: accepted

## Problem

Earlier versions mapped every surface and divider straight onto DSH's flat neutral `--dsw-alias-bg-layer-*` / `--dsw-alias-card-fill` tokens. In practice:

- In DSH Dark mode, `--dsw-alias-card-fill` (`#212123`) is darker than `--dsw-alias-bg-layer-1` (`#232324`), causing cards to read as recessed instead of elevated, while monochrome `--dsw-alias-brand-primary` (`#f9fafb`) removes chromatic focus cues.
- In DSH Light mode, `--dsw-specific-sidebar-fill` (`#f9fafb`), `--dsw-alias-bg-layer-1` (`#ffffff`), and `--dsw-alias-card-fill` (`#fafafa`) sit within a few RGB steps of each other with faint borders, flattening the sidebar rail, canvas, and cards into one plane.
- Because `scripts/theme-spec.mjs` banned color values even inside the token declaration layer, the Extension Center could not establish a distinct, tactile studio depth hierarchy (Linear / Raycast / Apple Settings grade) while still following DSH's dark/light toggle.

## Decision

- Introduce a dedicated dual-theme studio token layer (`--tb-*`) hosted strictly on `body` (Porcelain Light Studio) and `body[data-ds-dark-theme]` (Midnight Obsidian Studio), automatically tracking DSH's native light/dark attribute without adding a separate theme toggle.
- Keep the existing DSH contract anchors unchanged:
  - Radius scale stays on `--dsw-radius-*` (`xs / sm / md / lg / xl / panel`).
  - Full-round shapes continue pairing `corner-shape: round`.
  - Elevated overlays/modals/panels keep `border: 0` with `--dsw-elevation-prominent` and translucent `--dsw-alias-bg-mask-1` masks without backdrop filters.
  - Monospace typography stays on `--ds-font-family-code`.
  - All `--mcp-*` compatibility aliases still reside on `body` and point only to real tokens in `DSH_THEME_TOKENS` or declared `--tb-*` studio tokens.
- Keep component CSS 100% free of literal colors: `scripts/theme-spec.mjs` and `test/theme-contract.test.mjs` enforce that:
  1. No rule outside the `body` / `body[data-ds-dark-theme]` token layer may contain literal hex/rgb/hsl colors;
  2. `body` and `body[data-ds-dark-theme]` declare the exact same set of `--tb-*` studio tokens (guaranteed Light/Dark parity);
  3. Every `--tb-*` and `--mcp-*` token referenced by component rules is declared, and every `--dsw-*` / `--ds-*` token exists in `DSH_THEME_TOKENS`.

## Alternatives considered

1. **Stay strictly within `--dsw-alias-*` + `color-mix()` only**:
   - Strongest case: zero custom color literals anywhere in the bundle.
   - Why rejected: live browser testing confirmed DSH's flat neutral grays still limit dark/light contrast depth, specular highlights, and studio craftsmanship, producing a flat "toy" look.
2. **Force Dark-only hardcoded palette ignoring DSH's theme switcher**:
   - Strongest case: single palette to tune.
   - Why rejected: breaks visual harmony whenever the user selects Light mode in DSH Settings.

## Consequences

- Both Light and Dark modes get an intentional, high-craft 4-tier surface hierarchy (rail / sub-column / canvas / raised satin cards), machined specular top highlights, crisp borders, and a restrained sapphire/emerald/amber semantic signal palette.
- Adding a new `--tb-*` studio token requires defining both its Light (`body`) and Dark (`body[data-ds-dark-theme]`) values; missing either fails `test/theme-contract.test.mjs`.
