import { matchCommandTemplate } from './matcher.js'
import { planCompaction } from './plan-compaction.js'
import { estimateTextTokens } from './audit.js'

function contentText(content) {
  if (!Array.isArray(content) || content.length !== 1 || content[0]?.type !== 'text') return undefined
  return content[0].text
}

function isTransformableForegroundValue(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  if (value.kind !== 'foreground') return false
  if (value.timedOut === true || value.aborted === true) return false
  if (value.signal !== null && value.signal !== undefined) return false
  if (value.stopped !== undefined) return false
  if (value.sandbox?.denied === true || value.sandbox?.runnerFailed === true) return false
  if (value.sandbox?.remote === true) return false
  if (typeof value.stdout?.text !== 'string' || typeof value.stderr?.text !== 'string') return false
  if (value.stdout.truncated === true || value.stderr.truncated === true) return false
  return true
}

function outputProtectionReason(value, blocks) {
  if (value?.truncated === true
    || value?.textTruncated === true
    || value?.stdout?.truncated === true
    || value?.stderr?.truncated === true
    || value?.job?.truncated === true
    || blocks.some(block => block?.truncated === true)) {
    return 'truncated-output'
  }
  if (value?.spillPath
    || value?.stdout?.spillPath
    || value?.stderr?.spillPath
    || value?.job?.spillPath) {
    return 'spill-reference'
  }
  return null
}

const RUNNING_JOB_STATUSES = new Set(['queued', 'pending', 'running', 'starting', 'stopping'])

export function renderForegroundText(value, stdoutText, stderrText, recoveryHint = null) {
  let body = stdoutText
  if (stderrText.length > 0) {
    if (body.length > 0 && !body.endsWith('\n')) body += '\n'
    body += `[stderr]\n${stderrText}`
  }
  if (body.length === 0) body = '(no output)'

  if (recoveryHint) {
    if (!body.endsWith('\n')) body += '\n'
    body += recoveryHint
  }

  const markers = []
  if (value.timedOut) markers.push(`[timed out after ${value.timeoutMs}ms]`)
  if (value.stopped !== undefined) markers.push(`[stopped: ${value.stopped}]`)
  if (value.signal !== null && value.signal !== undefined) {
    markers.push(`[killed by signal: ${value.signal}]`)
  } else if (value.exitCode !== 0 && value.exitCode !== undefined) {
    markers.push(`[exit code: ${value.exitCode}]`)
  }
  if (markers.length === 0) return body
  if (!body.endsWith('\n')) body += '\n'
  return body + markers.join('\n')
}

function measureBlocks(blocks) {
  let bytes = 0
  let tokens = 0
  for (const block of blocks) {
    if (block?.type !== 'text' || typeof block.text !== 'string') continue
    bytes += Buffer.byteLength(block.text)
    tokens += estimateTextTokens(block.text)
  }
  return { bytes, tokens }
}

function planMcp(blocks, tool, match, config, wasm) {
  let reason = 'not-json'
  let elapsedMs = 0
  let changed = false
  const attempted = new Set()
  const content = blocks.map(block => {
    if (block?.type !== 'text' || typeof block.text !== 'string' || !/^\s*[\[{]/.test(block.text)) return block
    const plan = planCompaction({
      wasm, config, match, original: block.text, render: stdout => stdout,
      source: { tool, stdout: block.text, stderr: '', exitCode: 0 },
    })
    for (const id of plan.attempted) attempted.add(id)
    elapsedMs += plan.elapsedMs
    if (plan.reason) {
      reason = plan.reason
      return block
    }
    changed = true
    return { ...block, text: plan.text }
  })
  const meta = { filter: match.filter, attempted: [...attempted], elapsedMs }
  if (!changed) return { ...meta, reason }
  const after = measureBlocks(content)
  return { ...meta, content, fidelity: 'semantic', afterBytes: after.bytes, afterTokens: after.tokens }
}

export function installCompactorHook(ctx, runtime) {
  return ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    const config = runtime.getConfig()
    if (config.mode === 'off' || decision.kind === 'block' || decision.value !== undefined) return decision
    const tool = exec.name
    const mcp = typeof tool === 'string' && tool.startsWith('mcp__')
    const job = tool === 'job_output'
    if (!mcp && !job && tool !== 'pwsh' && tool !== 'bash') return decision

    const blocks = decision.content ?? result.content
    const { bytes: rawBytes, tokens: rawTokens } = measureBlocks(Array.isArray(blocks) ? blocks : [])
    const context = { sessionId: exec.agent?.session?.id, callId: exec.callId, tool }
    const audit = { ...context, rawBytes, rawTokens, mode: config.mode }
    const bypass = reason => {
      runtime.audit.record({ ...audit, decision: 'bypass', reason, afterBytes: rawBytes, afterTokens: rawTokens })
      return decision
    }
    if (result.isError) return bypass('tool-error')
    if (!Array.isArray(blocks) || !blocks.length) return bypass('non-transformable-outcome')
    const protectedOutput = outputProtectionReason(result.value, blocks)
    if (protectedOutput) return bypass(protectedOutput)
    if (job && RUNNING_JOB_STATUSES.has(String(result.value?.job?.status ?? '').toLowerCase())) {
      return bypass('job-incomplete')
    }
    if (!mcp && (exec.host !== undefined || result.value?.sandbox?.remote === true)) return bypass('remote-exec-host')

    const match = matchCommandTemplate(tool, exec.arguments?.command, config.filters)
    audit.templateId = match.templateId
    audit.filter = match.candidateFilter ?? match.filter
    if (job) return bypass(match.reason ?? 'job-output-protected')
    if (!match.matched) return bypass(match.reason)

    let plan
    if (mcp) {
      plan = planMcp(blocks, tool, match, config, runtime.wasm)
    } else {
      const value = result.value
      const original = contentText(blocks)
      if (original === undefined || !isTransformableForegroundValue(value)) {
        return bypass('non-transformable-outcome')
      }
      const source = {
        tool,
        stdout: value.stdout.text,
        stderr: value.stderr.text,
        exitCode: value.exitCode ?? null,
      }
      const render = (stdout, stderr, recoveryHint) => renderForegroundText(value, stdout, stderr, recoveryHint)
      if (render(source.stdout, source.stderr) !== original) {
        return bypass('renderer-roundtrip-mismatch')
      }
      plan = planCompaction({
        wasm: runtime.wasm, config, match, context, original, source, render,
        recallAvailable: runtime.recallAvailable?.() === true,
      })
    }

    audit.filter = plan.filter
    audit.attempted = plan.attempted
    audit.elapsedMs = plan.elapsedMs
    if (plan.reason) return bypass(plan.reason)

    const shadow = config.mode === 'shadow'
    if (!shadow && plan.prepared) {
      try {
        await runtime.sidecar.savePrepared(plan.prepared)
      } catch (err) {
        return bypass(err.code?.startsWith('sidecar-') ? err.code : 'sidecar-save-failed')
      }
      if (config !== runtime.getConfig() || !runtime.recallAvailable()) {
        await runtime.sidecar.discard(plan.prepared.id).catch(() => {})
        return bypass('recovery-settings-changed')
      }
    }
    runtime.audit.record({
      ...audit,
      decision: shadow ? 'shadow-replace' : 'replace',
      reason: shadow ? 'shadow-mode' : null,
      fidelity: plan.fidelity,
      afterBytes: plan.afterBytes,
      afterTokens: plan.afterTokens,
    })
    if (shadow) return decision
    return { ...decision, kind: 'accept', content: plan.content ?? [{ ...blocks[0], text: plan.text }] }
  })
}
