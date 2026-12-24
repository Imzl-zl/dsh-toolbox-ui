import { matchCommandTemplate } from './matcher.js'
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

function isTransformableJobOutputValue(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  if (typeof value.text !== 'string' || value.text.length === 0) return false
  if (value.job === null || typeof value.job !== 'object' || Array.isArray(value.job)) return false
  return typeof value.job.id === 'string' && typeof value.job.status === 'string'
}

function formatCompactionHint({ filter, rawBytes, compactBytes, id, selectorHint }) {
  return `[compacted ${filter}: ${rawBytes}B -> ${compactBytes}B; recall: output_recall id=${id} selector="${selectorHint}"]`
}

function renderJobOutputText(bodyText, statusSuffix, recoveryHint = null) {
  let out = bodyText.length > 0 ? bodyText : '(no new output)'
  if (recoveryHint) {
    if (!out.endsWith('\n')) out += '\n'
    out += recoveryHint
  }
  if (statusSuffix.length === 0) return out
  if (statusSuffix.startsWith('\n') && out.endsWith('\n')) {
    return out + statusSuffix.slice(1)
  }
  if (!statusSuffix.startsWith('\n') && !out.endsWith('\n')) {
    return `${out}\n${statusSuffix}`
  }
  return out + statusSuffix
}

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

function handleMcpPostExecute(exec, result, decision, config, runtime) {
  const sessionId = exec.agent?.session?.id ?? 'standalone'
  const baseContent = decision.content ?? result.content
  const textBlocksBytes = Array.isArray(baseContent)
    ? baseContent.reduce((sum, block) => sum + (block?.type === 'text' && typeof block.text === 'string' ? Buffer.byteLength(block.text, 'utf8') : 0), 0)
    : 0
  const textBlocksTokens = Array.isArray(baseContent)
    ? baseContent.reduce((sum, block) => sum + (block?.type === 'text' && typeof block.text === 'string' ? estimateTextTokens(block.text) : 0), 0)
    : 0

  if (result.isError || result.value?.truncated === true || !Array.isArray(baseContent) || baseContent.length === 0) {
    runtime.audit.record({
      sessionId,
      callId: exec.callId,
      tool: exec.name,
      templateId: 'mcp:json-toon',
      filter: 'json-toon-v1',
      mode: config.mode,
      decision: 'bypass',
      reason: result.isError ? 'tool-error' : (result.value?.truncated === true ? 'truncated-output' : 'non-transformable-outcome'),
      rawBytes: textBlocksBytes,
      afterBytes: textBlocksBytes,
    })
    return decision
  }

  if (!config.filters.includes('json-toon-v1')) {
    runtime.audit.record({
      sessionId,
      callId: exec.callId,
      tool: exec.name,
      templateId: 'mcp:json-toon',
      filter: 'json-toon-v1',
      mode: config.mode,
      decision: 'bypass',
      reason: 'filter-disabled:json-toon-v1',
      rawBytes: textBlocksBytes,
      afterBytes: textBlocksBytes,
    })
    return decision
  }

  let replacedAny = false
  let firstReason = 'not-json'
  let totalElapsedMs = 0
  let afterBytes = 0
  let afterTokens = 0
  const nextBlocks = baseContent.map((block) => {
    if (!block || block.type !== 'text' || typeof block.text !== 'string') {
      // Preserve image attachments and any non-text blocks verbatim.
      return block
    }
    const rawBlockBytes = Buffer.byteLength(block.text, 'utf8')
    const rawBlockTokens = estimateTextTokens(block.text)
    const trimmed = block.text.trim()
    if (trimmed.length === 0 || (trimmed[0] !== '{' && trimmed[0] !== '[')) {
      afterBytes += rawBlockBytes
      afterTokens += rawBlockTokens
      return block
    }
    const attempt = runtime.wasm.transform({
      filter: 'json-toon-v1',
      tool: exec.name,
      stdout: block.text,
      stderr: '',
      exitCode: 0,
    })
    totalElapsedMs += attempt.elapsedMs ?? 0
    if (attempt.decision === 'replace' && attempt.streams && typeof attempt.streams.stdout === 'string') {
      const compactBytes = Buffer.byteLength(attempt.streams.stdout, 'utf8')
      if (compactBytes < rawBlockBytes) {
        replacedAny = true
        afterBytes += compactBytes
        afterTokens += estimateTextTokens(attempt.streams.stdout)
        return { ...block, text: attempt.streams.stdout }
      }
      firstReason = 'not-smaller'
    } else if (attempt.diagnostics?.[0]) {
      firstReason = attempt.diagnostics[0]
    }
    afterBytes += rawBlockBytes
    afterTokens += rawBlockTokens
    return block
  })

  if (!replacedAny || afterBytes >= textBlocksBytes) {
    runtime.audit.record({
      sessionId,
      callId: exec.callId,
      tool: exec.name,
      templateId: 'mcp:json-toon',
      filter: 'json-toon-v1',
      mode: config.mode,
      decision: 'bypass',
      reason: firstReason,
      rawBytes: textBlocksBytes,
      afterBytes: textBlocksBytes,
      elapsedMs: totalElapsedMs,
    })
    return decision
  }

  if (config.mode === 'shadow') {
    runtime.audit.record({
      sessionId,
      callId: exec.callId,
      tool: exec.name,
      templateId: 'mcp:json-toon',
      filter: 'json-toon-v1',
      mode: 'shadow',
      decision: 'shadow-replace',
      reason: 'shadow-mode',
      rawBytes: textBlocksBytes,
      afterBytes,
      rawTokens: textBlocksTokens,
      afterTokens,
      elapsedMs: totalElapsedMs,
    })
    return decision
  }

  runtime.audit.record({
    sessionId,
    callId: exec.callId,
    tool: exec.name,
    templateId: 'mcp:json-toon',
    filter: 'json-toon-v1',
    mode: 'active',
    decision: 'replace',
    reason: null,
    rawBytes: textBlocksBytes,
    afterBytes,
    rawTokens: textBlocksTokens,
    afterTokens,
    elapsedMs: totalElapsedMs,
  })

  return {
    kind: 'accept',
    content: nextBlocks,
    ...(decision.additionalContexts === undefined ? {} : { additionalContexts: decision.additionalContexts }),
  }
}

export function installCompactorHook(ctx, runtime) {
  return ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    const config = runtime.getConfig()
    if (config.mode === 'off') return decision
    if (decision.kind === 'block' || decision.value !== undefined) return decision
    if (typeof exec.name === 'string' && exec.name.startsWith('mcp__')) {
      return handleMcpPostExecute(exec, result, decision, config, runtime)
    }
    const isShellTool = exec.name === 'pwsh' || exec.name === 'bash'
    const isJobOutputTool = exec.name === 'job_output'
    if (!isShellTool && !isJobOutputTool) return decision

    const sessionId = exec.agent?.session?.id ?? 'standalone'
    const command = exec.arguments && typeof exec.arguments === 'object' ? exec.arguments.command : undefined
    const baseContent = decision.content ?? result.content
    const originalText = contentText(baseContent)
    const rawBytes = originalText === undefined ? 0 : Buffer.byteLength(originalText, 'utf8')
    const rawTokens = originalText === undefined ? 0 : estimateTextTokens(originalText)

    if (exec.host !== undefined || result.value?.sandbox?.remote === true) {
      runtime.audit.record({
        sessionId,
        callId: exec.callId,
        tool: exec.name,
        mode: config.mode,
        decision: 'bypass',
        reason: 'remote-exec-host',
        rawBytes,
        afterBytes: rawBytes,
      })
      return decision
    }

    const transformable = isJobOutputTool
      ? isTransformableJobOutputValue(result.value)
      : isTransformableForegroundValue(result.value)
    if (result.isError || originalText === undefined || !transformable) {
      runtime.audit.record({
        sessionId,
        callId: exec.callId,
        tool: exec.name,
        mode: config.mode,
        decision: 'bypass',
        reason: result.isError ? 'tool-error' : 'non-transformable-outcome',
        rawBytes,
        afterBytes: rawBytes,
      })
      return decision
    }

    let inputStdout = ''
    let inputStderr = ''
    let inputExitCode = null
    let jobStatusSuffix = ''
    if (isJobOutputTool) {
      if (!originalText.startsWith(result.value.text)) {
        runtime.audit.record({
          sessionId,
          callId: exec.callId,
          tool: exec.name,
          mode: config.mode,
          decision: 'bypass',
          reason: 'renderer-roundtrip-mismatch',
          rawBytes,
          afterBytes: rawBytes,
        })
        return decision
      }
      inputStdout = result.value.text
      jobStatusSuffix = originalText.slice(result.value.text.length)
    } else {
      const roundtrip = renderForegroundText(result.value, result.value.stdout.text, result.value.stderr.text)
      if (roundtrip !== originalText) {
        runtime.audit.record({
          sessionId,
          callId: exec.callId,
          tool: exec.name,
          mode: config.mode,
          decision: 'bypass',
          reason: 'renderer-roundtrip-mismatch',
          rawBytes,
          afterBytes: rawBytes,
        })
        return decision
      }
      inputStdout = result.value.stdout.text
      inputStderr = result.value.stderr.text
      inputExitCode = result.value.exitCode ?? null
    }

    const match = matchCommandTemplate(exec.name, command, config.filters)
    if (!match.matched) {
      runtime.audit.record({
        sessionId,
        callId: exec.callId,
        tool: exec.name,
        templateId: match.templateId ?? null,
        filter: match.candidateFilter ?? null,
        mode: config.mode,
        decision: 'bypass',
        reason: match.reason,
        rawBytes,
        afterBytes: rawBytes,
      })
      return decision
    }

    const candidateFilters = Array.isArray(match.filters) && match.filters.length > 0
      ? match.filters
      : [match.filter]
    let activeFilter = candidateFilters[0]
    let transformed = null
    let totalElapsedMs = 0
    for (const candidateFilter of candidateFilters) {
      const attempt = runtime.wasm.transform({
        filter: candidateFilter,
        tool: exec.name,
        stdout: inputStdout,
        stderr: inputStderr,
        exitCode: inputExitCode,
      })
      totalElapsedMs += attempt.elapsedMs ?? 0
      transformed = attempt
      activeFilter = candidateFilter
      if (attempt.decision === 'replace' && attempt.streams) break
    }

    if (transformed.decision !== 'replace' || !transformed.streams) {
      runtime.audit.record({
        sessionId,
        callId: exec.callId,
        tool: exec.name,
        templateId: match.templateId,
        filter: activeFilter,
        mode: config.mode,
        decision: 'bypass',
        reason: transformed.diagnostics?.[0] ?? 'core-kept-raw',
        rawBytes,
        afterBytes: rawBytes,
        elapsedMs: totalElapsedMs,
      })
      return decision
    }

    const selectorHint = transformed.losses?.[0]?.selectorHint ?? 'lines:1:120'
    const isLossless = transformed.facts?.lossless === true
      && (!Array.isArray(transformed.losses) || transformed.losses.length === 0)
    const renderOutput = (stdoutText, stderrText, recoveryHint = null) => (
      isJobOutputTool
        ? renderJobOutputText(stdoutText, jobStatusSuffix, recoveryHint)
        : renderForegroundText(result.value, stdoutText, stderrText, recoveryHint)
    )
    const compactWithoutHint = renderOutput(transformed.streams.stdout, transformed.streams.stderr)
    const compactBodyBytes = Buffer.byteLength(compactWithoutHint, 'utf8')
    const needsRecallHint = config.recall.enabled && !isLossless
    const placeholderHint = needsRecallHint
      ? formatCompactionHint({
        filter: activeFilter,
        rawBytes,
        compactBytes: compactBodyBytes,
        id: '0000000000000000',
        selectorHint,
      })
      : null
    const estimatedText = renderOutput(
      transformed.streams.stdout,
      transformed.streams.stderr,
      placeholderHint,
    )
    const estimatedBytes = Buffer.byteLength(estimatedText, 'utf8')
    if (estimatedBytes >= rawBytes) {
      runtime.audit.record({
        sessionId,
        callId: exec.callId,
        tool: exec.name,
        templateId: match.templateId,
        filter: activeFilter,
        mode: config.mode,
        decision: 'bypass',
        reason: 'not-smaller-with-hint',
        rawBytes,
        afterBytes: rawBytes,
        elapsedMs: totalElapsedMs,
      })
      return decision
    }

    if (config.mode === 'shadow') {
      runtime.audit.record({
        sessionId,
        callId: exec.callId,
        tool: exec.name,
        templateId: match.templateId,
        filter: activeFilter,
        mode: 'shadow',
        decision: 'shadow-replace',
        reason: 'shadow-mode',
        rawBytes,
        afterBytes: estimatedBytes,
        rawTokens,
        afterTokens: estimateTextTokens(estimatedText),
        elapsedMs: totalElapsedMs,
      })
      return decision
    }

    let hint = null
    if (needsRecallHint) {
      try {
        const saved = await runtime.sidecar.save({
          sessionId,
          callId: exec.callId,
          tool: exec.name,
          filter: activeFilter,
          templateId: match.templateId,
          exitCode: inputExitCode,
          originalStdout: inputStdout,
          originalStderr: inputStderr,
          originalContent: originalText,
        })
        hint = formatCompactionHint({
          filter: activeFilter,
          rawBytes,
          compactBytes: compactBodyBytes,
          id: saved.id,
          selectorHint,
        })
      } catch {
        runtime.audit.record({
          sessionId,
          callId: exec.callId,
          tool: exec.name,
          templateId: match.templateId,
          filter: activeFilter,
          mode: 'active',
          decision: 'bypass',
          reason: 'sidecar-save-failed',
          rawBytes,
          afterBytes: rawBytes,
          elapsedMs: totalElapsedMs,
        })
        return decision
      }
    }

    const finalText = renderOutput(
      transformed.streams.stdout,
      transformed.streams.stderr,
      hint,
    )
    const finalBytes = Buffer.byteLength(finalText, 'utf8')
    if (finalBytes >= rawBytes) {
      runtime.audit.record({
        sessionId,
        callId: exec.callId,
        tool: exec.name,
        templateId: match.templateId,
        filter: activeFilter,
        mode: 'active',
        decision: 'bypass',
        reason: 'not-smaller-with-hint',
        rawBytes,
        afterBytes: rawBytes,
        elapsedMs: totalElapsedMs,
      })
      return decision
    }

    runtime.audit.record({
      sessionId,
      callId: exec.callId,
      tool: exec.name,
      templateId: match.templateId,
      filter: activeFilter,
      mode: 'active',
      decision: 'replace',
      reason: null,
      rawBytes,
      afterBytes: finalBytes,
      rawTokens,
      afterTokens: estimateTextTokens(finalText),
      elapsedMs: totalElapsedMs,
    })

    return {
      kind: 'accept',
      content: [{ type: 'text', text: finalText }],
      ...(decision.additionalContexts === undefined ? {} : { additionalContexts: decision.additionalContexts }),
    }
  })
}
