<p align="center">
  <img src="docs/images/logo.svg" width="104" height="104" alt="dsh-toolbox-ui">
</p>

<h1 align="center">dsh-toolbox-ui</h1>

<p align="center">One toolbox for DeepSeek Harness<br><b>MCP</b> · <b>Skills</b> · <b>Tool loading</b> · <b>Output Slim</b> · <b>Context</b> · <b>Call log</b></p>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-toolbox-ui"><img src="https://img.shields.io/npm/v/dsh-toolbox-ui" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/dsh-toolbox-ui"><img src="https://img.shields.io/npm/dm/dsh-toolbox-ui" alt="npm downloads"></a>
  <a href="https://github.com/Imzl-zl/dsh-toolbox-ui/actions/workflows/ci.yml"><img src="https://github.com/Imzl-zl/dsh-toolbox-ui/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/npm/l/dsh-toolbox-ui" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/DSH-3%20verified%20hosts-blue" alt="DSH: 3 verified hosts">
</p>

<p align="center"><a href="README.md">中文</a> | <b>English</b> | <a href="README.ru.md">Русский</a></p>

<p align="center">
  <img src="docs/images/overview.png" width="920" alt="dsh-toolbox-ui open on the Tools page in DeepSeek Harness">
</p>

<p align="center"><sub>The same plugin works in both DeepSeek Harness Web and Desktop. One overlay for configuration, tools, skills, context and request history without interrupting the conversation.</sub></p>

> Configuration files, tool registries, context accounting and runtime logs, collected into one panel you can open whenever you need it.

## Why use it

- **One entry, six work areas.** MCP, Skills, Tools, Output Slim, Context and Call log share one panel, so you do not have to jump between plugin pages.
- **Built around real usage.** Global and project scopes are separate, project writes take effect immediately, and connections follow configuration instead of individual sessions. Credentials stay masked, imports are previewed, and missing data is never shown as zero.
- **Light by default.** Call-log details render only when expanded, idle polling backs off, and the log page does not query the tool inventory. ToolSearch and Output Slim run in the Host without an extra model or service.
- **Follows the Host.** Language, light/dark theme, permissions and connection state come from DSH. The plugin does not create a second language switch or change commands, approvals or sandbox behavior.

## Screenshots

### Tools and ToolSearch

![Tools page](docs/images/tools-overview.png)

Search settings stay at the top: results per search, base retention, extra protection and catalog limit. Built-ins are grouped by purpose, MCP tools by server, and each tool can be set to resident or on-demand loading.

### MCP market

![MCP market](docs/images/mcp-market.png)

48 services verified against first-party sources, grouped by purpose and searchable with a keyless-only filter and sorting. Every entry states its free tier and required key or arguments; already-configured services are recognised and skipped.

### Call log

<p align="center">
  <img src="docs/images/call-log.png" width="420" alt="Call log for the current session">
</p>

The icon beside the input bar opens live requests and tool calls for the current session. The first screen shows the latest request's first text, first token, total time, cache hit, input, output and speed. Filter to requests, expand details, or inspect tool occupancy from the hover preview.

### Output Slim

![Output Slim](docs/images/compactor-slim.png)

The top control has three modes: Off, Observe only and Turn on slimming. Enabled modes use the full built-in capability set automatically. Observe only estimates savings without changing model-visible output; original read-back and cache clearing live on the same page.

## Core capabilities

| Area | What you can do |
|---|---|
| **MCP** | Inspect status, transport, arguments and registered tools; enable, disable, reconnect, add, edit and remove; import from other local clients with a preview; move servers between global and project scopes; install from the market. |
| **ToolSearch** | Let the model see a name-only catalog first, then load full parameter schemas after searching. Supports keywords, `select:<name>` and read-only `browse`; base retention defaults to 20 and extra protection to 4, with 0 disabling the reserve. |
| **Skills** | See real scopes and cross-scope shadowing; enable, disable, remove, read the body and inspect diagnostics; toggle model auto-invocation; browse and install skills from skillhub.cn. |
| **Output Slim** | Compactly represent search results, file lists, test and build output; convert uniform JSON to TOON; read originals back by range; separate actual savings from Observe-only estimates. |
| **Context** | See total usage, cache and tool share first; break usage into system prompt, tool definitions, tool results, attachments and conversation; inspect per-turn trends, per-tool totals and search history. |
| **Call log** | Keep live requests, tool calls, tool searches, protected reuse, slimming and read-back in one timeline; latest request first, expandable details and a requests-only filter. |

## Install

```sh
# Recommended: install from npm; `dsh plugin update` upgrades within ^2.x
dsh plugin --profile web add dsh-toolbox-ui@^2.6.0

# Or pin a GitHub release tag
dsh plugin --profile web add github:Imzl-zl/dsh-toolbox-ui#v2.6.0
```

Restart `dsh web` after installing. To uninstall:

```sh
dsh plugin --profile web remove dsh-toolbox-ui
```

Upgrade to the latest 2.x:

```sh
dsh plugin --profile web update dsh-toolbox-ui
```

> Do not add `mcp-manager-ui` by hand to the profile's `cordis.patch.yml`, an Agent preset or an extra `--patch` file. The plugin command performs the assembly, and duplicate assembly fails loudly. See [Install & upgrade](docs/installation.en.md) for migration and full upgrade details.

## Quick start

1. Open the floating button at the bottom right, or click **Toolbox** at the bottom of the sidebar.
2. Pick **MCP / Skills / Tools / Slim / Context** at the top. Press Esc or click Close to hide the panel.
3. For project configuration, switch the MCP page to the project scope. Saving immediately aligns the current session.

**Two scopes**

| Scope | Stored in | Visible to | When it takes effect |
|---|---|---|---|
| Global | the current DSH profile's `cordis.patch.yml` | every project | DSH hot reload, usually immediately |
| Project | the project's `.dsh/mcp.json` | only that project's sessions | **on write**, without reopening the session or restarting the Host |

`serverName` is unique per scope: different projects, and global vs. project, may use the same name and connect independently. Connections follow configuration, not sessions; after the last session ends a connection becomes idle and the next session reuses it.

## Results

Same MCP servers, only ToolSearch toggled:

| Scenario | Tool definitions | Context used |
|---|---:|---:|
| ToolSearch off | 89.9K | 115K |
| ToolSearch on | 9.4K | 21.3K |

Tool definitions drop by **80.5K (-89.5%)** and context use by **93.7K (-81.5%)**. This is a Host measurement on a fixed tool set; it does not claim a billing change for every task.

In a DSH session with 11 call-log records, the collapsed panel drops from **413 to 237 DOM nodes**, folded detail bodies from **11 to 0**, and idle polling backs off from **1 to 3 seconds**. The idle delta response falls from **326 to 199 characters**.

## Compatibility

| Item | Supported and verified scope |
|---|---|
| DeepSeek Harness | Admission `>=0.3.0-rc.5 <0.4.0-0 || >=0.4.0-rc.1`; the release matrix verifies `0.3.0-rc.5`, `0.4.0-rc.1` and `0.4.0-rc.2`. The current development baseline is `0.4.0-rc.1`. |
| Cordis / Loader | `@deepseek-ai/cordis` `>=4.2.1`; `@deepseek-ai/cordis-plugin-loader` `>=1.2.1` |
| Node.js | The runtime supplied or explicitly supported by DSH |
| Platforms | Windows, Linux and macOS; the three-platform CLI and real-shell checks use the same release artifact |

`engines.dsh` and the DSH peers share the same admission range. Later versions are not declared incompatible in advance; runtime capability checks and weekly drift tests keep validating them. Known-incompatible older versions remain available on npm.

## Development

```sh
npm test        # Full suite, including real Cordis / Host / MCP integration and stdio child processes
dsh web         # Start Web for real interaction checks

npm run client:write      # Build lib/client.js from lib/client/*.js
npm run contract:write    # Generate contract artifacts from lib/rpc-contract.js
npm run client:check      # Check client artifacts
npm run contract:check    # Check the RPC contract
```

Do not edit `lib/client.js` or `lib/typert.js` directly; edit their sources and regenerate. See [tools.md](tools.md) for generated-artifact boundaries.

## Documentation

- [Install & upgrade](docs/installation.en.md) · [中文](docs/installation.md)
- [Skill management](docs/skills.en.md) · [中文](docs/skills.md)
- [JSON import](docs/json-import.en.md) · [中文](docs/json-import.md)
- [Project MCP lifecycle](docs/project-mcp-lifecycle.en.md) · [中文](docs/project-mcp-lifecycle.md)
- [Design & limits](docs/design.en.md) · [中文](docs/design.md)
- [Output Slim design](docs/output-compactor-design.md)
- [ToolSearch design](docs/mcp-tool-search-design.md)

## Friends

<p align="center">
  <a href="https://linux.do/" title="LINUX DO"><img src="docs/images/linux-do-logo.svg" alt="LINUX DO" width="44" height="44"></a><br>
  <a href="https://linux.do/">LINUX DO</a>
</p>

## Known limits

- Native `read`, unrecognised reader wrappers, explicit Git formats and environment overrides stay raw. Output Slim does not change commands, permissions, approvals or the sandbox.
- When an adapter omits cache reads/writes, only known token buckets are shown; missing values are never treated as zero. Historical requests without complete start/end times keep first-text, first-token and total time unknown.
- Original read-back needs a valid local sidecar. Older lossy filters without a sidecar cannot be restored. Sidecars are local plaintext and can be cleared on the Slim page.
- Call log reads only live sessions in the current Cordis root. It does not restore ended sessions or reuse data across sessions.

## License

[MIT](LICENSE)
