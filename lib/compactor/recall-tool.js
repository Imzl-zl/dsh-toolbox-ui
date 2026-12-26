import { defineTool } from '@deepseek-ai/dsh-tools'
import { estimateTextTokens } from './audit.js'
import { getFilterSpec } from './registry.js'
import { selectFromSidecar } from './sidecar.js'

export const RECALL_TOOL_NAME = 'output_recall'

function selectorAuditKind(selector) {
  const raw = typeof selector === 'string' && selector.trim().length > 0 ? selector.trim() : 'tail:80'
  if (raw === 'full') return 'selector:full'
  const colon = raw.indexOf(':')
  if (colon <= 0) return 'selector:other'
  const prefix = raw.slice(0, colon)
  if (['test', 'file', 'hunk', 'commit', 'lines', 'grep', 'tail', 'page'].includes(prefix)) {
    return `selector:${prefix}`
  }
  return 'selector:other'
}

export function createRecallToolManager(ctx, runtime) {
  let disposeTool = null
  let expiryTimer = null

  function hasActiveLossy(config) {
    return config.mode === 'active'
      && Array.isArray(config.filters)
      && config.filters.some(id => {
        const spec = getFilterSpec(id)
        return !spec || (spec.reversible !== true && spec.lossless !== true)
      })
  }

  function shouldRegister(config) {
    if (config.mode === 'off' || config.recall?.enabled !== true || !Array.isArray(config.filters)) return false
    return hasActiveLossy(config) || runtime.sidecar.hasLiveEntries()
  }

  function sync() {
    if (expiryTimer !== null) {
      clearTimeout(expiryTimer)
      expiryTimer = null
    }
    const needed = shouldRegister(runtime.getConfig())
    if (needed && disposeTool === null) {
      disposeTool = ctx.tools.register(defineTool({
        name: RECALL_TOOL_NAME,
        description:
          'Read a targeted slice of the original uncompressed command output stored for this session. '
          + 'Prefer narrow selectors ("test:<nodeid>", "lines:<start>:<count>", "grep:<text>", "tail:<n>") over "full".',
        parameters: {
          id: {
            type: 'string',
            required: true,
            description: '16-hex recovery id printed in the [compacted ...] hint.',
          },
          selector: {
            type: 'string',
            description: 'Targeted slice selector: "test:<name>", "file:<path>", "hunk:<path>:<n>", "commit:<hash>", "lines:<start>:<count>", "grep:<text>", "tail:<n>", or "full". Defaults to "tail:80". Continue a long slice with the page selector shown in [next: ...].',
          },
        },
        output: {
          schema: { type: 'string' },
          render: (_args, value) => [{ type: 'text', text: value }],
        },
        async execute(args, exec) {
          const sessionId = exec.agent?.session?.id
          const { record, reason } = await runtime.sidecar.lookup(args.id, sessionId)
          const selected = record ? selectFromSidecar(record, args.selector) : {
            ok: false,
            text: 'Original output is unavailable in this session cache. Re-run the original command only if its side effects are safe.',
          }
          const original = record?.originalContent ?? ''
          runtime.audit.record({
            sessionId,
            callId: exec.callId,
            tool: record?.tool ?? RECALL_TOOL_NAME,
            templateId: record?.templateId,
            filter: record?.filter,
            mode: runtime.getConfig().mode,
            decision: 'recall',
            reason: reason ?? selected.reason ?? (selected.ok ? selectorAuditKind(args.selector) : 'selector-miss'),
            rawBytes: Buffer.byteLength(original, 'utf8'),
            afterBytes: Buffer.byteLength(selected.text, 'utf8'),
            rawTokens: estimateTextTokens(original),
            afterTokens: estimateTextTokens(selected.text),
            requestBytes: Buffer.byteLength(JSON.stringify({ id: args.id, selector: args.selector ?? null })),
            recalled: true,
          })
          return selected.text
        },
      }))
    } else if (!needed && disposeTool !== null) {
      const dispose = disposeTool
      disposeTool = null
      dispose()
    }
    if (needed && !hasActiveLossy(runtime.getConfig())) {
      expiryTimer = setTimeout(() => {
        expiryTimer = null
        sync()
      }, 60_000)
      expiryTimer.unref?.()
    }
  }

  function dispose() {
    if (expiryTimer !== null) {
      clearTimeout(expiryTimer)
      expiryTimer = null
    }
    if (disposeTool === null) return
    const current = disposeTool
    disposeTool = null
    current()
  }

  return { sync, dispose, isRegistered: () => disposeTool !== null }
}
