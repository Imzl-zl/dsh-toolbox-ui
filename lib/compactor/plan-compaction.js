import { estimateTextTokens } from './audit.js'
import { getFilterSpec } from './registry.js'
import { prepareSidecar } from './sidecar.js'

function hint(filter, rawBytes, compactBytes, id, selector) {
  return `[compacted ${filter}: ${rawBytes}B -> ${compactBytes}B; recall: output_recall id=${id} selector="${selector}"]`
}

// Same candidate, rendering and cache budget in shadow and active. Persist only after selection.
export function planCompaction({ wasm, config, match, source, original, render, context, recallAvailable }) {
  const rawBytes = Buffer.byteLength(original)
  const rawTokens = estimateTextTokens(original)
  const variant = match.variant ?? (match.templateId === 'pwsh:select-string' ? 'select-string' : undefined)
  const attempted = []
  let elapsedMs = 0
  let reason = 'core-kept-raw'
  let filter
  for (filter of match.filters ?? [match.filter]) {
    attempted.push(filter)
    const result = wasm.transform({ ...source, filter, ...(variant ? { variant } : {}) })
    elapsedMs += result.elapsedMs ?? 0
    if (result.decision !== 'replace' || !result.streams) {
      reason = result.diagnostics?.[0] ?? 'core-kept-raw'
      if (reason === 'duplicate-json-key' || reason.startsWith('wasm-') || reason.startsWith('input-exceeds')) break
      continue
    }
    const lossless = result.facts?.lossless === true && !result.losses?.length
    const reversible = getFilterSpec(filter)?.reversible === true
    if (!lossless && (reversible || !context)) {
      reason = 'unexpected-lossy-output'
      break
    }
    const { stdout, stderr } = result.streams
    const body = render(stdout, stderr)
    let text = body
    let prepared
    if (!lossless) {
      if (!config.recall.enabled || (config.mode === 'active' && !recallAvailable)) {
        reason = config.recall.enabled ? 'recall-unavailable' : 'recall-disabled'
        break
      }
      if (!context.sessionId || context.sessionId === 'standalone' || !context.callId) {
        reason = 'sidecar-session-required'
        break
      }
      try {
        prepared = prepareSidecar({
          ...context, filter, templateId: match.templateId, exitCode: source.exitCode,
          originalStdout: source.stdout, originalStderr: source.stderr, originalContent: original,
        }, config.recall)
      } catch (err) {
        if (!err.code?.startsWith('sidecar-')) throw err
        reason = err.code
        break
      }
      const selector = result.losses?.[0]?.selectorHint ?? 'lines:1:120'
      text = render(stdout, stderr, hint(filter, rawBytes, Buffer.byteLength(body), prepared.id, selector))
    }
    const afterBytes = Buffer.byteLength(text)
    const afterTokens = estimateTextTokens(text)
    if (afterBytes >= rawBytes || afterTokens >= rawTokens) {
      reason = afterBytes >= rawBytes ? 'not-smaller-with-hint' : 'no-token-gain'
      break
    }
    const fidelity = reversible ? 'byte-exact'
      : !lossless ? 'lossy' : filter === 'terminal-clean-v1' ? 'presentation' : 'semantic'
    return { filter, attempted, elapsedMs, text, prepared, fidelity, afterBytes, afterTokens }
  }
  return { filter, attempted, elapsedMs, reason }
}
