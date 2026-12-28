# Release evaluation

This directory freezes the navigation comparison used by the v2.4.0 release
gate. It is test support only and is not part of the npm package.

The task set and thresholds live in `manifest.json`; each source snapshot is
pinned by commit, tag and license. Prepare the three clean snapshots once:

```powershell
$snapshots = Join-Path $env:TEMP "dsh-toolbox-release-snapshots"
New-Item -ItemType Directory -Force -Path $snapshots | Out-Null
git clone https://github.com/encode/httpx.git "$snapshots\httpx"
git -C "$snapshots\httpx" checkout 26d48e0634e6ee9cdc0533996db289ce4b430177
git clone https://github.com/prometheus/client_golang.git "$snapshots\client_golang"
git -C "$snapshots\client_golang" checkout 8179a560819f2c64ef6ade70e6ae4c73aecaca3c
git clone https://github.com/pmndrs/zustand.git "$snapshots\zustand"
git -C "$snapshots\zustand" checkout 0ea8be27db13019819fc1c0492e5b672dd7b6f4b
```

The runner verifies every commit and rejects dirty trees. It extracts the
v2.3.0 `lib` tree from the manifest commit with `git archive`, links the
repository's installed dependency tree so sibling imports resolve, runs each
command through the installed DSH `pwsh` or `bash` tool, then sends the same
native result through both versions' `tools/post-execute` callbacks and their
own `core.wasm`. Results go into a new output directory and contain no model
calls or private sessions.

```powershell
$out = Join-Path $env:TEMP ("dsh-release-eval-" + [guid]::NewGuid())
node test-support/release-evaluation/run.mjs `
  --snapshots $snapshots `
  --candidate-root . `
  --platform win32 `
  --output $out `
  --perf-repeats 10
```

Pass `--candidate-artifact <tgz>` instead of `--candidate-root` for the final
package. Run once per platform; one invocation deliberately reports only that
platform and never claims a three-platform pass by itself.

`rtk-manifest.json` fixes 39 comparable grep, find and git-log tasks against
RTK 1.4.0. After the candidate pass, run `rtk-compare.mjs` with the same
snapshot directory, candidate and platform:

```powershell
node test-support/release-evaluation/rtk-compare.mjs `
  --snapshots $snapshots `
  --candidate-root . `
  --platform win32 `
  --output (Join-Path $env:TEMP ("dsh-rtk-eval-" + [guid]::NewGuid()))
```
