import { performance } from 'node:perf_hooks'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

function moduleUrl(root, relativePath, label) {
  const url = pathToFileURL(join(root, ...relativePath.split('/')))
  url.searchParams.set('release-evaluation', label)
  return url.href
}

function displayText(decision) {
  if (!Array.isArray(decision?.content) || decision.content.length !== 1
    || decision.content[0]?.type !== 'text' || typeof decision.content[0].text !== 'string') {
    throw new Error('compactor callback returned a non-text display')
  }
  return decision.content[0].text
}

export async function createVersionAdapter({
  root,
  label,
  mode,
  filters,
  admissionContext,
  recallEnabled = false,
  sidecarDirectory,
}) {
  if (recallEnabled && typeof sidecarDirectory !== 'string') {
    throw new Error(`${label} requires an isolated sidecar directory`)
  }
  const [postExecute, wasmHost, registry, configModule, sidecarModule] = await Promise.all([
    import(moduleUrl(root, 'lib/compactor/post-execute.js', label)),
    import(moduleUrl(root, 'lib/compactor/wasm-host.js', label)),
    import(moduleUrl(root, 'lib/compactor/registry.js', label)),
    import(moduleUrl(root, 'lib/compactor/config.js', label)),
    recallEnabled ? import(moduleUrl(root, 'lib/compactor/sidecar.js', label)) : Promise.resolve(null),
  ])
  if (typeof postExecute.installCompactorHook !== 'function') {
    throw new Error(`${label} has no installCompactorHook entry`)
  }
  if (typeof wasmHost.createWasmCompactor !== 'function') {
    throw new Error(`${label} has no createWasmCompactor entry`)
  }
  const wasm = wasmHost.createWasmCompactor()
  const config = {
    mode,
    filters: [...filters],
    recall: {
      ...structuredClone(configModule.DEFAULT_COMPACTOR_CONFIG.recall),
      enabled: recallEnabled,
    },
  }
  let lastAudit = null
  let hook = null
  const unexpectedSidecar = async () => {
    throw new Error(`${label} attempted sidecar recovery for a navigation-only evaluation`)
  }
  const sidecar = recallEnabled
    ? new sidecarModule.CompactorSidecarStore({
      directory: sidecarDirectory,
      getPolicy: () => config.recall,
    })
    : {
      inspectCapacity: unexpectedSidecar,
      save: unexpectedSidecar,
      savePrepared: unexpectedSidecar,
      discard: unexpectedSidecar,
    }
  const runtime = {
    getConfig: () => config,
    wasm,
    audit: {
      record(entry) {
        lastAudit = structuredClone(entry)
      },
    },
    sidecar,
    recallAvailable: () => recallEnabled,
    reportDiagnostic() {},
    ...(admissionContext === undefined ? {} : { admissionContext }),
  }
  postExecute.installCompactorHook({
    on(event, handler) {
      if (event === 'tools/post-execute') hook = handler
      return () => {}
    },
  }, runtime)
  if (hook === null) throw new Error(`${label} did not register tools/post-execute`)

  return {
    label,
    root,
    supportedFilters: [...registry.SUPPORTED_FILTERS],
    async run({ exec, result, decision }) {
      lastAudit = null
      let nextCalls = 0
      const started = performance.now()
      const finalDecision = await hook(
        structuredClone(exec),
        structuredClone(result),
        async () => {
          nextCalls += 1
          return structuredClone(decision)
        },
      )
      const durationMs = performance.now() - started
      return {
        display: displayText(finalDecision),
        decision: finalDecision,
        audit: lastAudit,
        nextCalls,
        durationMs,
      }
    },
    dispose() {
      wasm.dispose()
    },
  }
}
